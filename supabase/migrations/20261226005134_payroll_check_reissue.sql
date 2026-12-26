-- Replace an unusable payroll original without issuing another payment.
-- Existing checks, payments, reservations and the number sequence stay untouched at deploy.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

alter table public.check_print_reservations
 add column reissue_source_request_id uuid references public.check_print_reservations(request_id),
 add column reissue_source_number integer,
 add column reissue_check_id uuid references public.payroll_checks(id),
 add column reissue_reason text,
 add constraint payroll_reissue_identity check (
   (reissue_source_request_id is null and reissue_source_number is null and reissue_check_id is null and reissue_reason is null)
   or (kind='payroll' and reissue_source_request_id is not null and reissue_source_request_id<>request_id
       and reissue_source_number is not null and reissue_source_number<>check_number and reissue_source_number>0
       and reissue_reason is not null and char_length(btrim(reissue_reason)) between 1 and 160)
 );
create unique index payroll_reissue_active_source on public.check_print_reservations(reissue_source_request_id)
 where reissue_source_request_id is not null and status<>'canceled';
create unique index payroll_reissue_active_check on public.check_print_reservations(reissue_check_id)
 where reissue_check_id is not null and status<>'canceled';
comment on column public.check_print_reservations.reissue_check_id is
 'The currently issued check to void on confirmation. NULL for a replacement before the first payroll posting.';

-- Verify the actual check and every existing employee payment against the original
-- receipt, including company checks. Never reconstruct from live pay rates.
create function farmplast_check_print_private.reissue_receipt(p_check_id uuid,p_payload jsonb)
 returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare original public.payroll_checks%rowtype; saved public.check_print_reservations%rowtype;
 component jsonb; payment public.employee_payments%rowtype;
begin
 select * into original from public.payroll_checks where id=p_check_id for update;
 if not found or original.status<>'printed' or original.voided_at is not null then
  raise exception 'Only a current printed payroll check can be replaced' using errcode='55000';
 end if;
 select * into saved from public.check_print_reservations
  where kind='payroll' and check_number=original.check_number and status='confirmed';
 if not found or saved.payload is distinct from p_payload or saved.receipt->'check' is distinct from to_jsonb(original)
    or jsonb_typeof(saved.receipt->'payments') is distinct from 'array'
    or jsonb_array_length(saved.receipt->'payments')<>jsonb_array_length(p_payload->'payments') then
  raise exception 'The saved payroll check no longer matches its receipt' using errcode='23514';
 end if;
 for component in select v from jsonb_array_elements(saved.receipt->'payments') v order by v->>'id' loop
  select * into payment from public.employee_payments where id=(component->>'id')::uuid for share;
  if not found or to_jsonb(payment) is distinct from component then
   raise exception 'A payroll payment changed. Review the payment before reissuing this check' using errcode='23514';
  end if;
 end loop;
 return saved.receipt;
end $$;

create function farmplast_check_print_private.check_reissue_transition() returns trigger
 language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
 if row(new.reissue_source_request_id,new.reissue_source_number,new.reissue_check_id,new.reissue_reason)
   is distinct from row(old.reissue_source_request_id,old.reissue_source_number,old.reissue_check_id,old.reissue_reason)
   and not (old.status='reserved' and new.status='printing') then
  raise exception 'Replacement check history is permanent' using errcode='23514';
 end if;
 if new.reissue_check_id is not null and old.original_print_attempt is null and new.original_print_attempt is not null then
  perform farmplast_check_print_private.reissue_receipt(new.reissue_check_id,new.payload);
 end if;
 return new;
end $$;
create trigger validate_payroll_reissue before update on public.check_print_reservations
 for each row execute function farmplast_check_print_private.check_reissue_transition();

-- The caller supplies an identity and a reason only, never replacement amounts,
-- a check number or a new beneficiary. A retry must reuse the identical UUID.
create function public.reissue_payroll_check(p_source_request_id uuid,p_request_id uuid,p_reason text)
 returns public.check_print_reservations language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 actor uuid:=farmplast_check_print_private.require_admin();
 src public.check_print_reservations%rowtype; replacement public.check_print_reservations%rowtype;
 predecessor uuid; reason text:=btrim(p_reason); busy_number integer; transferred integer;
begin
 if p_request_id is null or p_source_request_id is null or p_request_id=p_source_request_id
    or reason is null or char_length(reason) not between 1 and 160 or reason !~ '[^[:space:]]' then
  raise exception 'Choose a check and a replacement reason' using errcode='22023';
 end if;
 perform farmplast_check_print_private.lock_printing();
 select * into replacement from public.check_print_reservations where request_id=p_request_id for update;
 if found then
  if replacement.created_by<>actor or replacement.reissue_source_request_id is distinct from p_source_request_id
     or replacement.reissue_reason is distinct from reason then
   raise exception 'This request already belongs to another print attempt' using errcode='23514';
  end if;
  return replacement;
 end if;
 select * into src from public.check_print_reservations where request_id=p_source_request_id for update;
 if not found or src.kind<>'payroll' or src.status not in ('printing','confirmed')
    or jsonb_typeof(src.payload#>'{display,row}') is distinct from 'object' then
  raise exception 'This payroll check has no active frozen print to replace. Refresh Printed checks' using errcode='55000';
 end if;
 if src.payload is distinct from farmplast_check_print_private.canonical_payload('payroll',src.payload)
    or (src.payload#>>'{display,row,checkTotals,netPay}')::numeric is distinct from (src.payload->>'net_pay')::numeric
    or src.payload#>>'{display,row,paymentDate}' is distinct from src.payload->>'pay_date' then
  raise exception 'The saved payroll details failed verification' using errcode='23514';
 end if;
 if src.payload#>>'{display,row,grouped_company}'='true' then
  if (select jsonb_agg(item#>'{employee,id}' order by position)
       from jsonb_array_elements(src.payload#>'{display,row,grouped_items}') with ordinality as t(item,position))
     is distinct from
     (select jsonb_agg(item->'employee_id' order by position)
       from jsonb_array_elements(src.payload->'payments') with ordinality as t(item,position)) then
   raise exception 'The saved company payees failed verification' using errcode='23514';
  end if;
 elsif src.payload#>>'{display,row,employee,id}' is distinct from src.payload->>'employee_id'
    or jsonb_array_length(src.payload->'payments')<>1 then
  raise exception 'The saved payroll payee failed verification' using errcode='23514';
 end if;
 if src.status='printing' and src.created_by<>actor then
  raise exception 'Only the administrator who started the unfinished check can replace it' using errcode='42501';
 end if;
 predecessor:=case when src.status='confirmed' then (src.receipt#>>'{check,id}')::uuid else src.reissue_check_id end;
 if src.status='confirmed' and predecessor is null then raise exception 'Missing original payment receipt' using errcode='23514'; end if;
 if predecessor is not null then
  perform farmplast_check_print_private.reissue_receipt(predecessor,src.payload);
  select check_number into busy_number from public.check_print_reservations
   where reissue_check_id=predecessor and request_id<>src.request_id and status<>'canceled';
  if found then raise exception 'Replacement #% already exists. Open it in Printed checks',busy_number using errcode='55000'; end if;
 end if;

 replacement:=public.reserve_check_number(p_request_id,'payroll');
 if src.status='printing' then
  -- A jam before first confirmation transfers the entire exclusive period
  -- claim as one operation. A jam of a saved-check replacement owns no claims.
  if predecessor is null then
   update farmplast_check_print_private.payroll_claims c set request_id=p_request_id
    where c.request_id=src.request_id and c.period_start=(src.payload->>'pay_period_start')::date
     and c.period_end=(src.payload->>'pay_period_end')::date
     and exists(select 1 from jsonb_array_elements(src.payload->'payments') item join public.employees e on e.id=(item->>'employee_id')::uuid
                where e.id=c.employee_id and e.active is true);
   get diagnostics transferred=row_count;
   if transferred<>jsonb_array_length(src.payload->'payments') then
    raise exception 'The unfinished check no longer owns this payroll period' using errcode='23514';
   end if;
  end if;
  perform public.cancel_check_print(src.request_id);
 end if;
 update public.check_print_reservations set status='printing',payload=src.payload,staged_at=now(),
  reissue_source_request_id=src.request_id,reissue_source_number=src.check_number,reissue_check_id=predecessor,reissue_reason=reason
  where request_id=p_request_id returning * into replacement;
 return replacement;
end $$;

create or replace function farmplast_check_print_private.guard_payroll_claim() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare claim_request uuid; day_start date; day_end date; internal boolean;
begin
 perform farmplast_check_print_private.lock_printing();
 if tg_table_name='payroll_checks' then
  if new.status in ('void','voided') or new.voided_at is not null then return new; end if;
  -- Only the private finalizer may insert the exact replacement for a
  -- just-voided check. Never relax the guard on employee_payments.
  if tg_op='INSERT' and new.status='printed' and exists(
   select 1 from public.check_print_reservations r join public.payroll_checks prior on prior.id=r.reissue_check_id
   where r.check_number=new.check_number and r.kind='payroll' and r.status='confirming'
     and r.original_print_claimed_at is not null and farmplast_check_print_private.internal_confirmation(r.request_id)
     and prior.status='void' and prior.voided_at is not null
     and (to_jsonb(prior)-array['id','check_number','status','voided_at','created_at','printed_confirmed_at'])
       = (to_jsonb(new)-array['id','check_number','status','voided_at','created_at','printed_confirmed_at'])
  ) then return new; end if;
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

-- Keep every existing manual and first-posting check on the original finalizer.
alter function farmplast_check_print_private.finalize_print(uuid) rename to finalize_initial_print;
create function farmplast_check_print_private.finalize_print(p_request_id uuid) returns jsonb
 language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare
 actor uuid:=farmplast_check_print_private.require_admin();
 saved public.check_print_reservations%rowtype; previous_receipt jsonb; replacement public.payroll_checks%rowtype;
 result jsonb;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found or saved.reissue_check_id is null then
  return farmplast_check_print_private.finalize_initial_print(p_request_id);
 end if;
 if saved.status='confirmed' then return saved.receipt; end if;
 if saved.status<>'printing' or saved.kind<>'payroll' or saved.original_print_attempt is null
    or saved.original_print_claimed_at is null then
  raise exception 'A current replacement and its original print permission are required before confirmation' using errcode='55000';
 end if;
 previous_receipt:=farmplast_check_print_private.reissue_receipt(saved.reissue_check_id,saved.payload);
 update public.check_print_reservations set status='confirming',confirmed_by=actor,confirmed_at=now()
  where request_id=p_request_id;
 perform set_config('farmplast.check_print_request',p_request_id::text,true);
 update public.payroll_checks set status='void',voided_at=now() where id=saved.reissue_check_id;
 insert into public.payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,regular_hours,overtime_hours,
  regular_labor,overtime_labor,gross_pay,employee_tax,rent,electric,water,clean,transport,net_pay,status,tax_snapshot,printed_at,printed_confirmed_at)
 select saved.check_number,p.employee_id,p.pay_period_start,p.pay_period_end,p.regular_hours,p.overtime_hours,
  p.regular_labor,p.overtime_labor,p.gross_pay,p.employee_tax,p.rent,p.electric,p.water,p.clean,p.transport,p.net_pay,
  'printed',p.tax_snapshot,p.printed_at,now() from public.payroll_checks p where p.id=saved.reissue_check_id
 returning * into strict replacement;
 -- Preserve subsequent payroll runs and all payment, YTD and tax records.
 update public.employees e set last_check_number=saved.check_number
  where e.last_check_number=(previous_receipt#>>'{check,check_number}')::integer
    and e.id in (select (v->>'employee_id')::uuid from jsonb_array_elements(previous_receipt->'payments') v);
 result:=jsonb_build_object('kind','payroll','check',to_jsonb(replacement),'payments',previous_receipt->'payments');
 update public.check_print_reservations set status='confirmed',receipt=result,completed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request','',true);
 return result;
end $$;

revoke all on function farmplast_check_print_private.reissue_receipt(uuid,jsonb),
 farmplast_check_print_private.check_reissue_transition(),farmplast_check_print_private.finalize_print(uuid),
 farmplast_check_print_private.finalize_initial_print(uuid) from public,anon,authenticated,service_role;
revoke all on function public.reissue_payroll_check(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.reissue_payroll_check(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
