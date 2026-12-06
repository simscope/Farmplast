-- Preview numbers are reservations, not issued checks. Only an explicit printed
-- confirmation posts the frozen check and payments. Cancellation recycles only
-- an unused reservation; the legacy sequence never moves backwards.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create schema farmplast_check_print_private;
revoke all on schema farmplast_check_print_private from public,anon,authenticated,service_role;

create table public.check_print_reservations (
 request_id uuid primary key,
 kind text not null check(kind in ('manual','payroll')),
 check_number integer not null check(check_number>0),
 status text not null default 'reserved' check(status in ('reserved','printing','confirming','confirmed','canceled')),
 payload jsonb,
 receipt jsonb,
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now(),
 staged_at timestamptz,
 completed_at timestamptz,
 check((status='confirmed')=(receipt is not null)),
 check(status in ('reserved','canceled') or jsonb_typeof(payload)='object')
);
create unique index check_print_reservations_active_number on public.check_print_reservations(check_number) where status<>'canceled';
create index check_print_reservations_pending_owner on public.check_print_reservations(created_by,created_at) where status in ('reserved','printing');
alter table public.check_print_reservations enable row level security;
revoke all on public.check_print_reservations from public,anon,authenticated,service_role;
grant select on public.check_print_reservations to authenticated;
create policy check_print_reservations_own_admin_read on public.check_print_reservations for select to authenticated
 using(created_by=(select auth.uid()) and (select public.employee_archive_admin()));

create table farmplast_check_print_private.free_numbers (
 check_number integer primary key check(check_number>0), released_at timestamptz not null default now()
);
create table farmplast_check_print_private.payroll_claims (
 employee_id uuid not null references public.employees(id),
 period_start date not null,
 period_end date not null,
 request_id uuid not null references public.check_print_reservations(request_id),
 primary key(employee_id,period_start,period_end),
 check(period_start<=period_end)
);
create index payroll_claims_request on farmplast_check_print_private.payroll_claims(request_id);
alter table farmplast_check_print_private.free_numbers enable row level security;
alter table farmplast_check_print_private.payroll_claims enable row level security;
revoke all on all tables in schema farmplast_check_print_private from public,anon,authenticated,service_role;
create policy free_numbers_internal_owner on farmplast_check_print_private.free_numbers to postgres using(true) with check(true);
create policy payroll_claims_internal_owner on farmplast_check_print_private.payroll_claims to postgres using(true) with check(true);

create function farmplast_check_print_private.require_admin() returns uuid
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=auth.uid();
begin
 if actor is null or not coalesce(public.employee_archive_admin(),false) then
  raise exception 'Administrator access is required for check printing' using errcode='42501';
 end if;
 return actor;
end $$;

create function farmplast_check_print_private.lock_printing() returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
 -- Every reservation mutation and legacy write guard uses this lock first.
 perform pg_catalog.pg_advisory_xact_lock(734621,12770);
end $$;

create function farmplast_check_print_private.internal_confirmation(p_request_id uuid) returns boolean
language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 select current_user=(select pg_catalog.pg_get_userbyid(c.relowner) from pg_catalog.pg_class c where c.oid='public.check_print_reservations'::regclass)
  and current_setting('farmplast.check_print_request',true)=p_request_id::text
  and exists(select 1 from public.check_print_reservations r where r.request_id=p_request_id and r.status='confirming' and r.created_by=auth.uid())
$$;

create function farmplast_check_print_private.protect_reservation() returns trigger
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
 if tg_op='DELETE' then raise exception 'Check reservation history cannot be deleted' using errcode='23514'; end if;
 if row(new.request_id,new.kind,new.check_number,new.created_by,new.created_at) is distinct from row(old.request_id,old.kind,old.check_number,old.created_by,old.created_at)
  or old.status in ('confirmed','canceled')
  or (old.status='printing' and new.payload is distinct from old.payload)
  or not ((old.status='reserved' and new.status in ('printing','confirming','canceled'))
    or (old.status='printing' and new.status in ('confirming','canceled'))
    or (old.status='confirming' and new.status='confirmed')) then
  raise exception 'The check reservation or frozen print details cannot be changed' using errcode='23514';
 end if;
 return new;
end $$;
create trigger protect_check_print_reservation before update or delete on public.check_print_reservations
 for each row execute function farmplast_check_print_private.protect_reservation();

create function farmplast_check_print_private.guard_check_number() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare held public.check_print_reservations%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into held from public.check_print_reservations r where r.check_number=new.check_number and r.status<>'canceled';
 if found and not farmplast_check_print_private.internal_confirmation(held.request_id) then
  raise exception 'This check number is reserved or already confirmed. Reopen the check printing window' using errcode='23514';
 end if;
 if tg_table_name='payroll_checks' then
  if exists(select 1 from public.manual_checks where check_number=new.check_number) then
   raise exception 'The check number has already been issued' using errcode='23505';
  end if;
 else
  if exists(select 1 from public.payroll_checks where check_number=new.check_number) then
   raise exception 'The check number has already been issued' using errcode='23505';
  end if;
  select * into held from public.check_print_reservations r where r.request_id=new.request_id;
  if found and not farmplast_check_print_private.internal_confirmation(held.request_id) then
   raise exception 'This request belongs to a reserved check printing session' using errcode='23514';
  end if;
 end if;
 return new;
end $$;
create trigger guard_check_print_number before insert or update of check_number on public.payroll_checks for each row execute function farmplast_check_print_private.guard_check_number();
create trigger guard_check_print_number before insert on public.manual_checks for each row execute function farmplast_check_print_private.guard_check_number();

create function farmplast_check_print_private.guard_payroll_claim() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare claim_request uuid; day_start date; day_end date;
begin
 perform farmplast_check_print_private.lock_printing();
 if tg_table_name='payroll_checks' then
  if new.status in ('void','voided') or new.voided_at is not null then return new; end if;
  day_start:=new.pay_period_start; day_end:=new.pay_period_end;
 else
  day_start:=new.period_start; day_end:=new.period_end;
 end if;
 select request_id into claim_request from farmplast_check_print_private.payroll_claims
  where employee_id=new.employee_id and period_start=day_start and period_end=day_end;
 if found and not farmplast_check_print_private.internal_confirmation(claim_request) then
  raise exception 'This payroll period belongs to a reserved or confirmed print. Reopen its saved check' using errcode='23514';
 end if;
 return new;
end $$;
create trigger guard_check_print_payroll_claim before insert or update on public.payroll_checks for each row execute function farmplast_check_print_private.guard_payroll_claim();
create trigger guard_check_print_payroll_claim before insert or update on public.employee_payments for each row execute function farmplast_check_print_private.guard_payroll_claim();

create function farmplast_check_print_private.number_value(p_value jsonb,p_key text,p_money boolean default true) returns numeric
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare value numeric;
begin
 if jsonb_typeof(p_value->p_key) is distinct from 'number' then
  raise exception 'Check field % must be a number',p_key using errcode='22023';
 end if;
 value:=(p_value->>p_key)::numeric;
 if abs(value)>999999999.99 or (p_money and value<>round(value,2)) then
  raise exception 'Check field % must contain a valid amount',p_key using errcode='22023';
 end if;
 return value;
end $$;

create function farmplast_check_print_private.canonical_payload(p_kind text,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare result jsonb; component jsonb; components jsonb:='[]'; field text; value numeric;
 actor_employee uuid; component_employee uuid; employee_ids uuid[]:=array[]::uuid[];
 date_start date; date_end date; date_pay date;
 money_fields text[]:=array['regular_labor','overtime_labor','gross_pay','employee_tax','rent','electric','water','clean','transport','net_pay'];
 payment_fields text[]:=array['total_labor','employee_tax','rent','electric','water','clean','transport','net_pay'];
begin
 if jsonb_typeof(p_payload) is distinct from 'object' or pg_column_size(p_payload)>4194304
   or (p_payload ? 'display' and jsonb_typeof(p_payload->'display') is distinct from 'object') then
  raise exception 'A valid check print payload is required' using errcode='22023';
 end if;
 if coalesce(p_payload->>'pay_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  raise exception 'Choose a valid payment date' using errcode='22023';
 end if;
 date_pay:=(p_payload->>'pay_date')::date;
 if not isfinite(date_pay) then raise exception 'Choose a valid payment date' using errcode='22023'; end if;
 if p_kind='manual' then
  if jsonb_typeof(p_payload->'payee') is distinct from 'string' or length(btrim(p_payload->>'payee')) not between 1 and 100
    or btrim(p_payload->>'payee') ~ '^[[:space:]]*$' or (p_payload ? 'memo' and jsonb_typeof(p_payload->'memo') is distinct from 'string')
    or length(btrim(coalesce(p_payload->>'memo','')))>140 then
   raise exception 'Enter a valid payee and memo' using errcode='22023';
  end if;
  if jsonb_typeof(p_payload->'amount_cents') is distinct from 'number' then raise exception 'Enter a valid manual check amount' using errcode='22023'; end if;
  value:=(p_payload->>'amount_cents')::numeric;
  if value<>trunc(value) or value not between 1 and 99999999999 then raise exception 'Enter a valid manual check amount' using errcode='22023'; end if;
  result:=jsonb_build_object('payee',btrim(p_payload->>'payee'),'pay_date',date_pay::text,'amount_cents',value,'memo',btrim(coalesce(p_payload->>'memo','')));
 elsif p_kind='payroll' then
  actor_employee:=(p_payload->>'employee_id')::uuid;
  if actor_employee is null or coalesce(p_payload->>'pay_period_start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_payload->>'pay_period_end','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Choose a valid employee and payroll period' using errcode='22023'; end if;
  date_start:=(p_payload->>'pay_period_start')::date; date_end:=(p_payload->>'pay_period_end')::date;
  if not isfinite(date_start) or not isfinite(date_end) or date_start>date_end then raise exception 'Choose a valid payroll period' using errcode='22023'; end if;
  result:=jsonb_build_object('employee_id',actor_employee,'pay_period_start',date_start::text,'pay_period_end',date_end::text,'pay_date',date_pay::text);
  foreach field in array money_fields loop result:=result||jsonb_build_object(field,farmplast_check_print_private.number_value(p_payload,field)); end loop;
  foreach field in array array['regular_hours','overtime_hours'] loop
   value:=farmplast_check_print_private.number_value(p_payload,field,false);
   if value<0 then raise exception 'Check hours cannot be negative' using errcode='22023'; end if;
   result:=result||jsonb_build_object(field,value);
  end loop;
  if (result->>'gross_pay')::numeric<0 or (result->>'net_pay')::numeric<0 then raise exception 'Check amounts cannot be negative' using errcode='22023'; end if;
  if jsonb_typeof(p_payload->'payments') is distinct from 'array' or jsonb_array_length(p_payload->'payments') not between 1 and 200 then raise exception 'Payroll payment details are required' using errcode='22023'; end if;
  for component in select item from jsonb_array_elements(p_payload->'payments') item loop
   component_employee:=(component->>'employee_id')::uuid;
   if component_employee is null or component_employee=any(employee_ids) then raise exception 'Payment employees must be unique' using errcode='22023'; end if;
   if cardinality(employee_ids)=0 and component_employee<>actor_employee then raise exception 'The check employee must match its first payment' using errcode='22023'; end if;
   employee_ids:=array_append(employee_ids,component_employee);
   component:=jsonb_build_object('employee_id',component_employee)||component;
   foreach field in array payment_fields loop component:=component||jsonb_build_object(field,farmplast_check_print_private.number_value(component,field)); end loop;
   if (component->>'total_labor')::numeric<0 or (component->>'net_pay')::numeric<0 then raise exception 'Payment amounts cannot be negative' using errcode='22023'; end if;
   if component ? 'tax_snapshot' and jsonb_typeof(component->'tax_snapshot') not in ('object','null') then raise exception 'Invalid tax snapshot' using errcode='22023'; end if;
   component:=jsonb_build_object('employee_id',component_employee,'tax_snapshot',coalesce(component->'tax_snapshot','null'::jsonb))||
    (select jsonb_object_agg(parts.key,parts.value) from jsonb_each(component) parts where parts.key=any(payment_fields));
   components:=components||jsonb_build_array(component);
  end loop;
  foreach field in array payment_fields loop
   select sum((item->>field)::numeric) into value from jsonb_array_elements(components) item;
   if value is distinct from (result->>(case field when 'total_labor' then 'gross_pay' else field end))::numeric then
    raise exception 'The check total must match all employee payments' using errcode='23514';
   end if;
  end loop;
  if p_payload ? 'tax_snapshot' and jsonb_typeof(p_payload->'tax_snapshot') not in ('object','null') then raise exception 'Invalid tax snapshot' using errcode='22023'; end if;
  result:=result||jsonb_build_object('payments',components,'tax_snapshot',coalesce(p_payload->'tax_snapshot','null'::jsonb));
 else raise exception 'Invalid check kind' using errcode='22023';
 end if;
 if p_payload ? 'display' then result:=result||jsonb_build_object('display',p_payload->'display'); end if;
 return result;
end $$;

create function farmplast_check_print_private.write_payroll(p_number integer,p_payload jsonb,p_post boolean) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare saved public.payroll_checks%rowtype; payment_row public.employee_payments%rowtype; component jsonb;
 payment_rows jsonb:='[]'; paid_day date:=(p_payload->>'pay_date')::date; paid_at_time timestamptz;
begin
 paid_at_time:=(paid_day+time '12:00') at time zone 'America/New_York';
 insert into public.payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,regular_hours,overtime_hours,regular_labor,overtime_labor,
  gross_pay,employee_tax,rent,electric,water,clean,transport,net_pay,status,tax_snapshot)
 values(p_number,(p_payload->>'employee_id')::uuid,(p_payload->>'pay_period_start')::date,(p_payload->>'pay_period_end')::date,
  (p_payload->>'regular_hours')::numeric,(p_payload->>'overtime_hours')::numeric,(p_payload->>'regular_labor')::numeric,(p_payload->>'overtime_labor')::numeric,
  (p_payload->>'gross_pay')::numeric,(p_payload->>'employee_tax')::numeric,(p_payload->>'rent')::numeric,(p_payload->>'electric')::numeric,
  (p_payload->>'water')::numeric,(p_payload->>'clean')::numeric,(p_payload->>'transport')::numeric,(p_payload->>'net_pay')::numeric,
  'draft',nullif(p_payload->'tax_snapshot','null'::jsonb)) returning * into saved;
 if p_post then
  update public.payroll_checks set status='printed',printed_at=paid_at_time,printed_confirmed_at=now() where id=saved.id returning * into saved;
 end if;
 for component in select item from jsonb_array_elements(p_payload->'payments') item loop
  insert into public.employee_payments(employee_id,period_start,period_end,total_labor,employee_tax,rent,electric,water,clean,transport,net_pay,paid_at,tax_snapshot)
  values((component->>'employee_id')::uuid,(p_payload->>'pay_period_start')::date,(p_payload->>'pay_period_end')::date,
   (component->>'total_labor')::numeric,(component->>'employee_tax')::numeric,(component->>'rent')::numeric,(component->>'electric')::numeric,
   (component->>'water')::numeric,(component->>'clean')::numeric,(component->>'transport')::numeric,(component->>'net_pay')::numeric,paid_at_time,
   nullif(component->'tax_snapshot','null'::jsonb)) returning * into payment_row;
  payment_rows:=payment_rows||jsonb_build_array(to_jsonb(payment_row));
  if p_post then
   update public.employees set last_payment_date=paid_day,last_payment_amount=(component->>'net_pay')::numeric,last_check_number=p_number
    where id=(component->>'employee_id')::uuid;
  end if;
 end loop;
 return jsonb_build_object('kind','payroll','check',to_jsonb(saved),'payments',payment_rows);
end $$;

create function public.reserve_check_number(p_request_id uuid,p_kind text) returns public.check_print_reservations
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
  delete from farmplast_check_print_private.free_numbers where check_number=(select check_number from farmplast_check_print_private.free_numbers order by check_number limit 1 for update) returning check_number into number;
  if number is null then number:=pg_catalog.nextval('public.payroll_checks_check_number_seq'::regclass)::integer; end if;
  exit when not exists(select 1 from public.payroll_checks where check_number=number)
    and not exists(select 1 from public.manual_checks where check_number=number)
    and not exists(select 1 from public.check_print_reservations where check_number=number and status<>'canceled');
 end loop;
 insert into public.check_print_reservations(request_id,kind,check_number,created_by) values(p_request_id,p_kind,number,actor) returning * into saved;
 return saved;
end $$;

create function public.stage_check_print(p_request_id uuid,p_payload jsonb) returns public.check_print_reservations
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
   if exists(select 1 from public.employee_payments where employee_id=employee_record.id and period_start=start_day and period_end=end_day)
    or exists(select 1 from public.payroll_checks where employee_id=employee_record.id and pay_period_start=start_day and pay_period_end=end_day and status in ('printed','paid') and voided_at is null) then
    raise exception 'This payroll period already has a saved payment. Reopen its original check' using errcode='23514';
   end if;
   select request_id into claim_request from farmplast_check_print_private.payroll_claims where employee_id=employee_record.id and period_start=start_day and period_end=end_day;
   if found and claim_request<>p_request_id then raise exception 'Another print session has already reserved this payroll period' using errcode='23514'; end if;
   insert into farmplast_check_print_private.payroll_claims(employee_id,period_start,period_end,request_id)
    values(employee_record.id,start_day,end_day,p_request_id) on conflict do nothing;
  end loop;
  -- Run the real employment, PA snapshot, date and row constraints before a
  -- physical print. This subtransaction is always rolled back; no draft,
  -- payment or employee metadata becomes visible, and no nextval is called.
  begin
   update public.check_print_reservations set status='confirming',payload=canonical where request_id=p_request_id;
   perform set_config('farmplast.check_print_request',p_request_id::text,true);
   perform farmplast_check_print_private.write_payroll(saved.check_number,canonical,false);
   raise exception 'Validation completed' using errcode='PZ001';
  exception when sqlstate 'PZ001' then null;
  end;
 end if;
 update public.check_print_reservations set status='printing',payload=canonical,staged_at=now() where request_id=p_request_id returning * into saved;
 return saved;
end $$;

create function public.confirm_check_printed(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
 manual_row public.manual_checks%rowtype; result jsonb; component jsonb; claim_request uuid; employee_record public.employees%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.created_by<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
 if saved.status='confirmed' then return saved.receipt; end if;
 if saved.status<>'printing' then raise exception 'Only a staged print can be confirmed. A canceled number cannot be reused by this request' using errcode='55000'; end if;
 if saved.kind='payroll' then
  for component in select item from jsonb_array_elements(saved.payload->'payments') item order by item->>'employee_id' loop
   select * into employee_record from public.employees where id=(component->>'employee_id')::uuid for share;
   if not found or employee_record.active is not true then raise exception 'This employee is not available for a new payroll check' using errcode='23514'; end if;
   select request_id into claim_request from farmplast_check_print_private.payroll_claims
    where employee_id=(component->>'employee_id')::uuid and period_start=(saved.payload->>'pay_period_start')::date and period_end=(saved.payload->>'pay_period_end')::date;
   if not found or claim_request<>p_request_id then raise exception 'The payroll print claim could not be verified' using errcode='23514'; end if;
  end loop;
 end if;
 update public.check_print_reservations set status='confirming' where request_id=p_request_id;
 perform set_config('farmplast.check_print_request',p_request_id::text,true);
 if saved.kind='manual' then
  insert into public.manual_checks(request_id,check_number,payee,pay_date,amount_cents,memo,created_by)
   values(p_request_id,saved.check_number,saved.payload->>'payee',(saved.payload->>'pay_date')::date,(saved.payload->>'amount_cents')::bigint,saved.payload->>'memo',actor)
   returning * into manual_row;
  result:=jsonb_build_object('kind','manual','check',to_jsonb(manual_row),'payments','[]'::jsonb);
 else
  result:=farmplast_check_print_private.write_payroll(saved.check_number,saved.payload,true);
 end if;
 update public.check_print_reservations set status='confirmed',receipt=result,completed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request','',true);
 -- Confirmed payroll claims remain as tombstones, blocking stale legacy
 -- previews from posting another check for these already paid components.
 return result;
end $$;

create function public.cancel_check_print(p_request_id uuid) returns public.check_print_reservations
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.created_by<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
 if saved.status='canceled' then return saved; end if;
 if saved.status not in ('reserved','printing') then raise exception 'A confirmed check cannot be canceled or have its number released. Use the saved check history' using errcode='55000'; end if;
 if exists(select 1 from public.payroll_checks where check_number=saved.check_number) or exists(select 1 from public.manual_checks where check_number=saved.check_number) then
  raise exception 'This check number has already been issued and cannot be released' using errcode='23514';
 end if;
 delete from farmplast_check_print_private.payroll_claims where request_id=p_request_id;
 update public.check_print_reservations set status='canceled',completed_at=now() where request_id=p_request_id returning * into saved;
 insert into farmplast_check_print_private.free_numbers(check_number) values(saved.check_number) on conflict do nothing;
 return saved;
end $$;

revoke all on all functions in schema farmplast_check_print_private from public,anon,authenticated,service_role;
revoke all on function public.reserve_check_number(uuid,text),public.stage_check_print(uuid,jsonb),public.confirm_check_printed(uuid),public.cancel_check_print(uuid) from public,anon,authenticated,service_role;
grant execute on function public.reserve_check_number(uuid,text),public.stage_check_print(uuid,jsonb),public.confirm_check_printed(uuid),public.cancel_check_print(uuid) to authenticated;
comment on table public.check_print_reservations is 'Print reservations are not issued checks or paid payroll. Only explicit printed confirmation posts them; an explicit cancellation releases an unused number. Printing reservations never expire automatically.';
notify pgrst,'reload schema';
commit;
