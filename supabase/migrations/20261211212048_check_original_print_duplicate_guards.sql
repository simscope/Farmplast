-- Every allocated number is permanently consumed, across both plants and every
-- ledger. An original is a one-time server permission, not a repeatable preview.
-- Historical financial rows, voids, employee metadata and sequence are untouched.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
select farmplast_check_print_private.lock_printing();

alter table public.check_print_reservations
 add column print_contract_version integer not null default 1 check(print_contract_version in (1,2)),
 add column original_print_attempt uuid,
 add column original_print_claimed_at timestamptz,
 add constraint check_print_original_claim_pair check((original_print_attempt is null)=(original_print_claimed_at is null));
create unique index check_print_original_attempt on public.check_print_reservations(original_print_attempt) where original_print_attempt is not null;

create table farmplast_check_print_private.number_registry(
 check_number integer primary key check(check_number>0),
 request_id uuid,
 allocated_at timestamptz not null default now(),
 origin text not null
);
create table farmplast_check_print_private.paid_period_registry(
 employee_id uuid not null,
 period_start date not null,
 period_end date not null,
 first_observed_at timestamptz not null default now(),
 origin text not null,
 primary key(employee_id,period_start,period_end),
 check(period_start<=period_end)
);
alter table farmplast_check_print_private.number_registry enable row level security;
alter table farmplast_check_print_private.paid_period_registry enable row level security;
create policy number_registry_internal_owner on farmplast_check_print_private.number_registry to postgres using(true) with check(true);
create policy paid_period_registry_internal_owner on farmplast_check_print_private.paid_period_registry to postgres using(true) with check(true);
revoke all on farmplast_check_print_private.number_registry,farmplast_check_print_private.paid_period_registry from public,anon,authenticated,service_role;

-- Include canceled reservations and the former free pool. An old cancellation
-- or deletion must never make its number eligible for a different check.
insert into farmplast_check_print_private.number_registry(check_number,request_id,origin)
 select n.check_number,r.request_id,'pre-cutover history'
 from (
  select check_number from public.payroll_checks union select check_number from public.manual_checks
  union select check_number from public.check_print_reservations
  union select check_number from farmplast_check_print_private.free_numbers
 ) n
 left join lateral(select request_id from public.check_print_reservations r where r.check_number=n.check_number
  order by (r.status<>'canceled') desc,r.created_at desc,r.request_id limit 1) r on true;

-- This is metadata only: keep even old paid components that could later be
-- deleted or moved by a legacy writer. Existing duplicate history is preserved.
insert into farmplast_check_print_private.paid_period_registry(employee_id,period_start,period_end,origin)
 select employee_id,period_start,period_end,'pre-cutover payment history' from public.employee_payments
 union select employee_id,pay_period_start,pay_period_end,'pre-cutover payment history' from public.payroll_checks
  where status in ('printed','paid','reprint') and voided_at is null
 union select (p->>'employee_id')::uuid,(r.payload->>'pay_period_start')::date,(r.payload->>'pay_period_end')::date,'pre-cutover payment history'
  from public.check_print_reservations r cross join lateral jsonb_array_elements(r.payload->'payments') p
  where r.kind='payroll' and r.status='confirmed'
 on conflict do nothing;

create function farmplast_check_print_private.protect_registry() returns trigger
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
 raise exception 'Check number and paid-period history is permanent and cannot be changed or removed' using errcode='23514';
end $$;
create trigger protect_number_registry before update or delete or truncate on farmplast_check_print_private.number_registry
 for each statement execute function farmplast_check_print_private.protect_registry();
create trigger protect_paid_period_registry before update or delete or truncate on farmplast_check_print_private.paid_period_registry
 for each statement execute function farmplast_check_print_private.protect_registry();

create function farmplast_check_print_private.register_reservation_number() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform farmplast_check_print_private.lock_printing();
 insert into farmplast_check_print_private.number_registry(check_number,request_id,origin)
  values(new.check_number,new.request_id,'print reservation');
 return new;
end $$;
create trigger register_check_reservation_number before insert on public.check_print_reservations
 for each row execute function farmplast_check_print_private.register_reservation_number();

create or replace function farmplast_check_print_private.protect_reservation() returns trigger
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare is_claim boolean;
begin
 if tg_op='DELETE' then raise exception 'Check reservation history cannot be deleted' using errcode='23514'; end if;
 is_claim:=coalesce(old.status='printing' and new.status='printing'
  and old.original_print_attempt is null and new.original_print_attempt is not null and new.original_print_claimed_at is not null
  and current_user=(select pg_catalog.pg_get_userbyid(c.relowner) from pg_catalog.pg_class c where c.oid='public.check_print_reservations'::regclass)
  and current_setting('farmplast.original_print_claim',true)=new.request_id::text
  and (to_jsonb(new)-'original_print_attempt'-'original_print_claimed_at')=(to_jsonb(old)-'original_print_attempt'-'original_print_claimed_at'),false);
 if row(new.request_id,new.kind,new.check_number,new.created_by,new.created_at) is distinct from row(old.request_id,old.kind,old.check_number,old.created_by,old.created_at)
  or old.status in ('confirmed','canceled')
  or (old.status='printing' and new.payload is distinct from old.payload)
  or (row(new.original_print_attempt,new.original_print_claimed_at) is distinct from row(old.original_print_attempt,old.original_print_claimed_at) and not is_claim)
  or (new.print_contract_version<>old.print_contract_version and not (old.status='reserved' and new.print_contract_version=2))
  or not (is_claim or (old.status='reserved' and new.status in ('printing','confirming','canceled'))
    or (old.status='printing' and new.status in ('confirming','canceled')) or (old.status='confirming' and new.status='confirmed')) then
  raise exception 'The check reservation or frozen print details cannot be changed' using errcode='23514';
 end if;
 return new;
end $$;

-- A browser using the old application may already hold these originals. Mark
-- them consumed without posting or canceling anything. They remain saveable in
-- the archive, while no upgraded browser can receive another original.
do $$ declare pending record; begin
 for pending in select request_id from public.check_print_reservations where status='printing' order by request_id loop
  perform set_config('farmplast.original_print_claim',pending.request_id::text,true);
  update public.check_print_reservations set original_print_attempt=gen_random_uuid(),original_print_claimed_at=coalesce(staged_at,now())
   where request_id=pending.request_id;
 end loop;
 perform set_config('farmplast.original_print_claim','',true);
end $$;

create or replace function farmplast_check_print_private.guard_check_number() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare held public.check_print_reservations%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 if tg_op='UPDATE' then
  if new.check_number is distinct from old.check_number then raise exception 'An issued check number cannot be changed' using errcode='23514'; end if;
  return new;
 end if;
 select r.* into held from public.check_print_reservations r join farmplast_check_print_private.number_registry n
  on n.check_number=r.check_number and n.request_id=r.request_id where r.check_number=new.check_number and r.status='confirming';
 if not found or not coalesce(farmplast_check_print_private.internal_confirmation(held.request_id),false)
   or (held.kind='payroll')<>(tg_table_name='payroll_checks') then
  raise exception 'New checks require the current reserved original-print workflow. Refresh the application' using errcode='23514';
 end if;
 if tg_table_name='manual_checks' then
  if new.request_id is distinct from held.request_id then raise exception 'The manual check request does not match its reserved original' using errcode='23514'; end if;
 end if;
 if exists(select 1 from public.manual_checks where check_number=new.check_number)
  or exists(select 1 from public.payroll_checks where check_number=new.check_number) then
  raise exception 'The check number has already been issued' using errcode='23505';
 end if;
 return new;
end $$;

create function farmplast_check_print_private.protect_payroll_check_history() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare request uuid;
begin
 perform farmplast_check_print_private.lock_printing();
 if tg_op='DELETE' then raise exception 'Issued check history cannot be deleted' using errcode='23514'; end if;
 if row(new.id,new.check_number,new.employee_id,new.pay_period_start,new.pay_period_end)
  is distinct from row(old.id,old.check_number,old.employee_id,old.pay_period_start,old.pay_period_end) then
  raise exception 'Issued check identity and number cannot be changed' using errcode='23514';
 end if;
 request:=nullif(current_setting('farmplast.check_print_request',true),'')::uuid;
 if not coalesce(farmplast_check_print_private.internal_confirmation(request),false) then
  if row(new.regular_hours,new.overtime_hours,new.regular_labor,new.overtime_labor,new.gross_pay,new.employee_tax,new.rent,new.electric,new.water,new.clean,new.transport,new.net_pay,new.tax_snapshot)
   is distinct from row(old.regular_hours,old.overtime_hours,old.regular_labor,old.overtime_labor,old.gross_pay,old.employee_tax,old.rent,old.electric,old.water,old.clean,old.transport,old.net_pay,old.tax_snapshot)
   or (new.status in ('printed','paid','reprint') and row(new.status,new.printed_confirmed_at) is distinct from row(old.status,old.printed_confirmed_at)) then
   raise exception 'Issued check details cannot be replaced or reissued by a legacy writer. Reopen its saved copy' using errcode='23514';
  end if;
 end if;
 return new;
end $$;
create trigger protect_payroll_check_history before update or delete on public.payroll_checks
 for each row execute function farmplast_check_print_private.protect_payroll_check_history();
create trigger protect_payroll_check_history_truncate before truncate on public.payroll_checks
 for each statement execute function farmplast_check_print_private.protect_registry();
create trigger protect_manual_check_history_truncate before truncate on public.manual_checks
 for each statement execute function farmplast_check_print_private.protect_registry();
create trigger protect_check_reservation_history_truncate before truncate on public.check_print_reservations
 for each statement execute function farmplast_check_print_private.protect_registry();

create or replace function farmplast_check_print_private.guard_payroll_claim() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare claim_request uuid; day_start date; day_end date; internal boolean;
begin
 perform farmplast_check_print_private.lock_printing();
 if tg_table_name='payroll_checks' then
  if new.status in ('void','voided') or new.voided_at is not null then return new; end if;
  day_start:=new.pay_period_start; day_end:=new.pay_period_end;
 else
  day_start:=new.period_start; day_end:=new.period_end;
  if tg_op='UPDATE' and row(new.id,new.employee_id,new.period_start,new.period_end) is distinct from row(old.id,old.employee_id,old.period_start,old.period_end) then
   raise exception 'A saved payment cannot be moved to another employee or payroll period' using errcode='23514';
  end if;
 end if;
 select request_id into claim_request from farmplast_check_print_private.payroll_claims
  where employee_id=new.employee_id and period_start=day_start and period_end=day_end;
 internal:=found and coalesce(farmplast_check_print_private.internal_confirmation(claim_request),false);
 if found and not internal then
  -- A historical draft may still be explicitly voided; it cannot be reissued.
  raise exception 'This payroll period belongs to a reserved or confirmed print. Reopen its saved check' using errcode='23514';
 end if;
 if tg_op='INSERT' then
  if exists(select 1 from farmplast_check_print_private.paid_period_registry where employee_id=new.employee_id and period_start=day_start and period_end=day_end) then
   raise exception 'This payroll period already has a saved payment. Reopen its original check' using errcode='23514';
  end if;
  if tg_table_name='employee_payments' then
   insert into farmplast_check_print_private.paid_period_registry(employee_id,period_start,period_end,origin)
    values(new.employee_id,day_start,day_end,case when internal then 'confirmed check component' else 'cash payment' end);
  end if;
 end if;
 return new;
end $$;

create or replace function public.reserve_check_number(p_request_id uuid,p_kind text) returns public.check_print_reservations
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype; number integer;
begin
 if p_request_id is null or p_kind not in ('manual','payroll') or p_kind is null then raise exception 'A valid check request and kind are required' using errcode='22023'; end if;
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if found then
  if saved.created_by<>actor or saved.kind<>p_kind then raise exception 'This check request belongs to another print session' using errcode='42501'; end if;
  return saved;
 end if;
 if exists(select 1 from public.manual_checks where request_id=p_request_id) then raise exception 'This request already belongs to an issued manual check' using errcode='23514'; end if;
 loop
  number:=pg_catalog.nextval('public.payroll_checks_check_number_seq'::regclass)::integer;
  exit when not exists(select 1 from farmplast_check_print_private.number_registry where check_number=number);
 end loop;
 insert into public.check_print_reservations(request_id,kind,check_number,created_by,print_contract_version)
  values(p_request_id,p_kind,number,actor,2) returning * into saved;
 return saved;
end $$;

create or replace function public.stage_check_print(p_request_id uuid,p_payload jsonb) returns public.check_print_reservations
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform farmplast_check_print_private.require_admin();
 perform farmplast_check_print_private.lock_printing();
 raise exception 'This check-printing version is no longer supported. Refresh the application before printing an original' using errcode='55000';
end $$;

create function public.stage_check_print_v2(p_request_id uuid,p_payload jsonb) returns public.check_print_reservations
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype; canonical jsonb;
 component jsonb; employee_record public.employees%rowtype; claim_request uuid; start_day date; end_day date;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.created_by<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
 canonical:=farmplast_check_print_private.canonical_payload(saved.kind,p_payload);
 if saved.status in ('printing','confirmed') then
  if saved.payload is distinct from canonical then raise exception 'The printed check details are already frozen. Recover or cancel this print first' using errcode='23514'; end if;
  return saved;
 end if;
 if saved.status<>'reserved' then raise exception 'This reservation was canceled and cannot be printed' using errcode='55000'; end if;
 if exists(select 1 from public.payroll_checks where check_number=saved.check_number) or exists(select 1 from public.manual_checks where check_number=saved.check_number) then
  raise exception 'This check number has already been issued' using errcode='23514';
 end if;
 if saved.kind='payroll' then
  start_day:=(canonical->>'pay_period_start')::date; end_day:=(canonical->>'pay_period_end')::date;
  for component in select item from jsonb_array_elements(canonical->'payments') item order by item->>'employee_id' loop
   select * into employee_record from public.employees where id=(component->>'employee_id')::uuid for share;
   if not found or employee_record.active is not true then raise exception 'This employee is not available for a new payroll check' using errcode='23514'; end if;
   if exists(select 1 from farmplast_check_print_private.paid_period_registry where employee_id=employee_record.id and period_start=start_day and period_end=end_day)
    or exists(select 1 from public.employee_payments where employee_id=employee_record.id and period_start=start_day and period_end=end_day)
    or exists(select 1 from public.payroll_checks where employee_id=employee_record.id and pay_period_start=start_day and pay_period_end=end_day and status in ('printed','paid','reprint') and voided_at is null) then
    raise exception 'This payroll period already has a saved payment. Reopen its original check' using errcode='23514';
   end if;
   select request_id into claim_request from farmplast_check_print_private.payroll_claims where employee_id=employee_record.id and period_start=start_day and period_end=end_day;
   if found and claim_request<>p_request_id then raise exception 'Another print session has already reserved this payroll period' using errcode='23514'; end if;
   insert into farmplast_check_print_private.payroll_claims(employee_id,period_start,period_end,request_id)
    values(employee_record.id,start_day,end_day,p_request_id) on conflict do nothing;
  end loop;
  -- Exercise the real PA/employment/financial guards in a rolled-back validation
  -- transaction before authorizing any original. No financial row is retained.
  begin
   update public.check_print_reservations set status='confirming',payload=canonical,print_contract_version=2 where request_id=p_request_id;
   perform set_config('farmplast.check_print_request',p_request_id::text,true);
   perform farmplast_check_print_private.write_payroll(saved.check_number,canonical,false);
   raise exception 'Validation completed' using errcode='PZ001';
  exception when sqlstate 'PZ001' then null;
  end;
 end if;
 update public.check_print_reservations set status='printing',payload=canonical,staged_at=now(),print_contract_version=2 where request_id=p_request_id returning * into saved;
 return saved;
end $$;

create function public.claim_check_original_print_batch(p_requests jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
 item jsonb; request uuid; attempt uuid; permits jsonb:='[]'; available boolean:=true;
begin
 perform farmplast_check_print_private.lock_printing();
 if jsonb_typeof(p_requests) is distinct from 'array' or jsonb_array_length(p_requests) not between 1 and 200 then
  raise exception 'One to 200 original-print requests are required' using errcode='22023';
 end if;
 if exists(select 1 from jsonb_array_elements(p_requests) v where jsonb_typeof(v) is distinct from 'object'
  or coalesce(v->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or coalesce(v->>'attempt_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  or (select count(distinct (v->>'request_id')::uuid) from jsonb_array_elements(p_requests) v)<>jsonb_array_length(p_requests)
  or (select count(distinct (v->>'attempt_id')::uuid) from jsonb_array_elements(p_requests) v)<>jsonb_array_length(p_requests) then
  raise exception 'Original-print request and attempt identifiers must be valid and unique' using errcode='22023';
 end if;
 -- Validate every row before consuming any permission. A conflict never burns
 -- the otherwise eligible members of an ordinary batch retry.
 for item in select v from jsonb_array_elements(p_requests) v order by v->>'request_id' loop
  request:=(item->>'request_id')::uuid; attempt:=(item->>'attempt_id')::uuid;
  select * into saved from public.check_print_reservations where request_id=request for update;
  if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
  if saved.created_by<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
  if saved.original_print_attempt is not null or saved.status in ('confirmed','canceled') or saved.print_contract_version<>2 then available:=false;
  elsif saved.status<>'printing' or saved.payload is null then raise exception 'Stage the current check details before requesting an original' using errcode='55000';
  elsif saved.payload is distinct from farmplast_check_print_private.canonical_payload(saved.kind,saved.payload) then
   raise exception 'The frozen check details failed verification' using errcode='23514';
  end if;
  if exists(select 1 from public.check_print_reservations r where r.original_print_attempt=attempt) then available:=false; end if;
 end loop;
 for item in select v from jsonb_array_elements(p_requests) v loop
  request:=(item->>'request_id')::uuid; attempt:=(item->>'attempt_id')::uuid;
  if available then
   perform set_config('farmplast.original_print_claim',request::text,true);
   update public.check_print_reservations set original_print_attempt=attempt,original_print_claimed_at=clock_timestamp()
    where request_id=request returning * into saved;
  else select * into saved from public.check_print_reservations where request_id=request;
  end if;
  permits:=permits||jsonb_build_array(jsonb_build_object('granted',available,'reservation',to_jsonb(saved),'attempt_id',attempt));
 end loop;
 perform set_config('farmplast.original_print_claim','',true);
 return jsonb_build_object('granted',available,'permits',permits);
end $$;

create function public.claim_check_original_print(p_request_id uuid,p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare result jsonb;
begin
 result:=public.claim_check_original_print_batch(jsonb_build_array(jsonb_build_object('request_id',p_request_id,'attempt_id',p_attempt_id)));
 return result->'permits'->0;
end $$;

create or replace function farmplast_check_print_private.finalize_print(p_request_id uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
 manual_row public.manual_checks%rowtype; result jsonb; component jsonb; claim_request uuid; employee_record public.employees%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.status='confirmed' then return saved.receipt; end if;
 if saved.status<>'printing' then raise exception 'Only a staged print can be confirmed. A canceled number cannot be reused by this request' using errcode='55000'; end if;
 if saved.original_print_attempt is null or saved.original_print_claimed_at is null then
  raise exception 'An original-print permission is required before confirming this check' using errcode='55000';
 end if;
 if saved.payload is distinct from farmplast_check_print_private.canonical_payload(saved.kind,saved.payload) then
  raise exception 'The frozen check details failed verification' using errcode='23514';
 end if;
 if saved.kind='payroll' then
  for component in select item from jsonb_array_elements(saved.payload->'payments') item order by item->>'employee_id' loop
   select * into employee_record from public.employees where id=(component->>'employee_id')::uuid for share;
   if not found or employee_record.active is not true then raise exception 'This employee is not available for a new payroll check' using errcode='23514'; end if;
   select request_id into claim_request from farmplast_check_print_private.payroll_claims
    where employee_id=(component->>'employee_id')::uuid and period_start=(saved.payload->>'pay_period_start')::date and period_end=(saved.payload->>'pay_period_end')::date;
   if not found or claim_request<>p_request_id then raise exception 'The payroll print claim could not be verified' using errcode='23514'; end if;
  end loop;
 end if;
 update public.check_print_reservations set status='confirming',confirmed_by=actor,confirmed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request',p_request_id::text,true);
 if saved.kind='manual' then
  insert into public.manual_checks(request_id,check_number,payee,pay_date,amount_cents,memo,created_by)
   values(p_request_id,saved.check_number,saved.payload->>'payee',(saved.payload->>'pay_date')::date,(saved.payload->>'amount_cents')::bigint,saved.payload->>'memo',saved.created_by)
   returning * into manual_row;
  result:=jsonb_build_object('kind','manual','check',to_jsonb(manual_row),'payments','[]'::jsonb);
 else result:=farmplast_check_print_private.write_payroll(saved.check_number,saved.payload,true);
 end if;
 update public.check_print_reservations set status='confirmed',receipt=result,completed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request','',true);
 return result;
end $$;

create or replace function public.cancel_check_print(p_request_id uuid) returns public.check_print_reservations
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.created_by<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
 if saved.status='canceled' then return saved; end if;
 if saved.status not in ('reserved','printing') then raise exception 'A confirmed check cannot be canceled. Use the saved check history' using errcode='55000'; end if;
 if exists(select 1 from public.payroll_checks where check_number=saved.check_number) or exists(select 1 from public.manual_checks where check_number=saved.check_number) then
  raise exception 'This check number has already been issued and cannot be canceled' using errcode='23514';
 end if;
 delete from farmplast_check_print_private.payroll_claims where request_id=p_request_id;
 update public.check_print_reservations set status='canceled',completed_at=now() where request_id=p_request_id returning * into saved;
 -- Deliberately do not add to free_numbers. The append-only registry retains
 -- every allocation, including an original whose print dialog was canceled.
 return saved;
end $$;

-- The archive offers save confirmation only after an original permission was
-- consumed. All existing identity/date/search/layout evidence remains exact.
CREATE OR REPLACE FUNCTION farmplast_check_print_private.archive_rows()
 RETURNS TABLE(archive_id text, kind text, source text, check_id uuid, request_id uuid, check_number integer, payee text, company text, pay_date date, period_start date, period_end date, amount numeric, created_at timestamp with time zone, status text, can_confirm boolean, created_by uuid, confirmed_by uuid, confirmed_at timestamp with time zone, search_names text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 with issued_payroll as (
  select p.*,r.request_id as print_request_id,r.created_by as preparer,r.confirmed_by,r.confirmed_at,r.payload,
   coalesce(case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
     case when r.payload#>>'{display,row,employee,employer_form}'='Other' then nullif(r.payload#>>'{display,row,employee,company_name}','') end,
     nullif(r.payload#>>'{display,row,fullName}',''),
     case when e.employer_form='Other' then coalesce(nullif(c.company_name,''),nullif(e.company_name,'')) end,
     nullif(btrim(concat_ws(' ',e.first_name,e.last_name)),''),'Unknown payee') as archived_payee,
   coalesce(nullif(r.payload#>>'{display,row,employee,company_name}',''),
     case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
     nullif(c.company_name,''),nullif(e.company_name,''),'') as archived_company,
   btrim(concat_ws(' ',e.first_name,e.last_name)) as employee_name,
   coalesce((r.payload->>'pay_date')::date,
    case when p.status='printed' and p.voided_at is null then (select (ep.paid_at at time zone 'America/New_York')::date from public.employee_payments ep
     where ep.employee_id=p.employee_id and ep.period_start=p.pay_period_start and ep.period_end=p.pay_period_end
      and ep.total_labor=p.gross_pay and ep.employee_tax=p.employee_tax and ep.net_pay=p.net_pay
      and ep.rent=p.rent and ep.electric=p.electric and ep.water=p.water and ep.clean=p.clean and ep.transport=p.transport
     order by ep.paid_at desc,ep.created_at desc,ep.id limit 1) end,
    (p.printed_at at time zone 'America/New_York')::date,(p.created_at at time zone 'America/New_York')::date) as archived_date
  from public.payroll_checks p
  left join public.employees e on e.id=p.employee_id
  left join public.employee_companies c on c.id=e.company_id
  left join public.check_print_reservations r on r.kind='payroll' and r.status='confirmed' and r.check_number=p.check_number and r.receipt#>>'{check,id}'=p.id::text
 ), combined as (
  select 'payroll:'||p.id::text as archive_id,'payroll'::text as kind,'issued'::text as source,p.id as check_id,p.print_request_id as request_id,p.check_number,
   p.archived_payee as payee,p.archived_company as company,p.archived_date as pay_date,p.pay_period_start as period_start,p.pay_period_end as period_end,p.net_pay as amount,
   p.created_at,case when p.voided_at is not null then 'void' else p.status end as status,false as can_confirm,p.preparer as created_by,p.confirmed_by,p.confirmed_at,
   concat_ws(' ',p.archived_payee,p.archived_company,p.employee_name,p.payload#>>'{display,row,fullName}',
    p.payload#>>'{display,row,employee,first_name}',p.payload#>>'{display,row,employee,last_name}',
    (select string_agg(concat_ws(' ',item->>'fullName',item#>>'{employee,first_name}',item#>>'{employee,last_name}'),' ')
     from jsonb_array_elements(case when jsonb_typeof(p.payload#>'{display,row,grouped_items}')='array' then p.payload#>'{display,row,grouped_items}' else '[]'::jsonb end) item)) as search_names
  from issued_payroll p
  union all
  select 'manual:'||m.id::text,'manual','issued',m.id,m.request_id,m.check_number,m.payee,''::text,m.pay_date,null::date,null::date,m.amount_cents::numeric/100,
   m.created_at,case when v.manual_check_id is not null then 'void' else 'printed' end,false,m.created_by,r.confirmed_by,r.confirmed_at,m.payee
  from public.manual_checks m left join public.manual_check_voids v on v.manual_check_id=m.id
   left join public.check_print_reservations r on r.request_id=m.request_id and r.kind='manual' and r.status='confirmed'
  union all
  select 'reservation:'||r.request_id::text,r.kind,'reservation',null::uuid,r.request_id,r.check_number,
   case when r.kind='manual' then r.payload->>'payee' else coalesce(
    case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
    case when r.payload#>>'{display,row,employee,employer_form}'='Other' then nullif(r.payload#>>'{display,row,employee,company_name}','') end,
    nullif(r.payload#>>'{display,row,fullName}',''),
    nullif(btrim(concat_ws(' ',r.payload#>>'{display,row,employee,first_name}',r.payload#>>'{display,row,employee,last_name}')),''),
    nullif(btrim(concat_ws(' ',e.first_name,e.last_name)),''),'Unknown payee') end,
   case when r.kind='manual' then '' else coalesce(nullif(r.payload#>>'{display,row,employee,company_name}',''),
    case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
    nullif(c.company_name,''),nullif(e.company_name,''),'') end,
   (r.payload->>'pay_date')::date,(r.payload->>'pay_period_start')::date,(r.payload->>'pay_period_end')::date,
   case when r.kind='manual' then (r.payload->>'amount_cents')::numeric/100 else (r.payload->>'net_pay')::numeric end,
   r.created_at,'printing',(r.original_print_attempt is not null and r.original_print_claimed_at is not null),r.created_by,null::uuid,null::timestamptz,
   concat_ws(' ',r.payload->>'payee',r.payload#>>'{display,row,fullName}',r.payload#>>'{display,row,employee,company_name}',
    r.payload#>>'{display,row,employee,first_name}',r.payload#>>'{display,row,employee,last_name}',e.first_name,e.last_name,c.company_name,e.company_name,
    (select string_agg(concat_ws(' ',item->>'fullName',item#>>'{employee,first_name}',item#>>'{employee,last_name}'),' ')
     from jsonb_array_elements(case when jsonb_typeof(r.payload#>'{display,row,grouped_items}')='array' then r.payload#>'{display,row,grouped_items}' else '[]'::jsonb end) item))
  from public.check_print_reservations r
   left join public.employees e on e.id::text=r.payload->>'employee_id'
   left join public.employee_companies c on c.id=e.company_id
  where r.status='printing'
 ) select * from combined
$function$;

-- Cached pre-reservation clients must fail before obtaining or posting a new
-- number. Trigger guards also reject REST/table writes and forged GUCs.
do $$ declare legacy record; begin
 for legacy in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('create_payroll_check','issue_manual_check','mark_payroll_check_printed') loop
  execute format('revoke all on function %s from public,anon,authenticated,service_role',legacy.signature);
 end loop;
end $$;
revoke all on all functions in schema farmplast_check_print_private from public,anon,authenticated,service_role;
revoke all on function public.stage_check_print_v2(uuid,jsonb),public.claim_check_original_print(uuid,uuid),public.claim_check_original_print_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.stage_check_print_v2(uuid,jsonb),public.claim_check_original_print(uuid,uuid),public.claim_check_original_print_batch(jsonb) to authenticated;
comment on table farmplast_check_print_private.number_registry is 'Permanent global check-number tombstones. No allocation is ever recycled, including cancellations, voids and deleted legacy history.';
comment on table public.check_print_reservations is 'Numbers are permanently allocated. Stage v2 freezes exact details; a first-wins server permission authorizes one original. Save confirmation posts financial rows. Cancellation never releases a number.';
comment on column public.check_print_reservations.original_print_attempt is 'Permanent one-time original permission nonce. A repeated request never grants another original, even with the same nonce.';
comment on column public.check_print_reservations.original_print_claimed_at is 'Original permission consumption time. Pre-cutover staged originals are marked consumed without posting any financial transaction.';
notify pgrst,'reload schema';
commit;
