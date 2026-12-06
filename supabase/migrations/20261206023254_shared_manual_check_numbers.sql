-- Manual and employee checks use one server-assigned number sequence.
-- Existing financial rows and create_payroll_check itself remain untouched.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

lock table public.payroll_checks in access exclusive mode;
do $$
declare sequence_last bigint; sequence_called boolean; existing_max bigint; aligned bigint;
begin
 select last_value,is_called into sequence_last,sequence_called from public.payroll_checks_check_number_seq;
 select coalesce(max(check_number),10999) into existing_max from public.payroll_checks;
 aligned:=greatest(10999,sequence_last,existing_max);
 -- Never move the sequence backwards or issue a number already present.
 perform pg_catalog.setval('public.payroll_checks_check_number_seq'::regclass,
   aligned,sequence_called or existing_max>=aligned or 10999>=aligned);
end $$;

create or replace function public.next_payroll_check_number() returns integer
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 return pg_catalog.nextval('public.payroll_checks_check_number_seq'::regclass)::integer;
end $$;
revoke all on function public.next_payroll_check_number() from public,anon,authenticated,service_role;

create table public.manual_checks (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null unique,
 check_number integer not null unique default public.next_payroll_check_number(),
 payee text not null check(length(payee) between 1 and 100 and payee=btrim(payee) and payee !~ '^[[:space:]]*$'),
 pay_date date not null check(isfinite(pay_date)),
 amount_cents bigint not null check(amount_cents between 1 and 99999999999),
 memo text not null default '' check(length(memo)<=140),
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now()
);
alter table public.manual_checks enable row level security;
revoke all on public.manual_checks from public,anon,authenticated,service_role;
grant select on public.manual_checks to authenticated,service_role;
create policy manual_checks_admin_read on public.manual_checks for select to authenticated
 using(public.employee_archive_admin());

create function public.protect_issued_manual_check() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
begin
 raise exception 'An issued manual check cannot be changed or deleted' using errcode='23514';
end $$;
revoke all on function public.protect_issued_manual_check() from public,anon,authenticated,service_role;
create trigger protect_issued_manual_check before update or delete on public.manual_checks
 for each row execute function public.protect_issued_manual_check();

create function public.issue_manual_check(
 p_request_id uuid,p_payee text,p_pay_date date,p_amount_cents bigint,p_memo text
) returns public.manual_checks language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare saved public.manual_checks%rowtype;
 clean_payee text:=btrim(coalesce(p_payee,''));
 clean_memo text:=btrim(coalesce(p_memo,''));
 actor uuid:=auth.uid();
begin
 if actor is null or not coalesce(public.employee_archive_admin(),false) then
  raise exception 'Administrator access is required to issue manual checks' using errcode='42501';
 end if;
 if p_request_id is null or length(clean_payee) not between 1 and 100 or clean_payee ~ '^[[:space:]]*$'
  or p_pay_date is null or not isfinite(p_pay_date)
  or p_amount_cents is null or p_amount_cents not between 1 and 99999999999
  or length(clean_memo)>140 then
  raise exception 'Enter a valid payee, date, amount and memo for the manual check' using errcode='22023';
 end if;
 -- Check the idempotency key BEFORE nextval. ON CONFLICT alone burns another
 -- number even when it returns an existing row after a lost response.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text,746275));
 select * into saved from public.manual_checks where request_id=p_request_id for update;
 if found then
  if saved.payee is distinct from clean_payee or saved.pay_date is distinct from p_pay_date
   or saved.amount_cents is distinct from p_amount_cents or saved.memo is distinct from clean_memo then
   raise exception 'This manual check was already issued. Reprint the saved check or start a new check for different details' using errcode='23514';
  end if;
  return saved;
 end if;
 insert into public.manual_checks(request_id,payee,pay_date,amount_cents,memo,created_by)
 values(p_request_id,clean_payee,p_pay_date,p_amount_cents,clean_memo,actor)
 returning * into saved;
 return saved;
end $$;
revoke all on function public.issue_manual_check(uuid,text,date,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.issue_manual_check(uuid,text,date,bigint,text) to authenticated;

comment on table public.manual_checks is 'Immutable manually entered checks; check numbers share the existing employee payroll sequence.';
notify pgrst, 'reload schema';
commit;
