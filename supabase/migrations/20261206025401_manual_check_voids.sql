-- Voiding is an append-only audit event. Original check details and numbers stay
-- immutable, and neither voiding nor a retry ever advances or resets a sequence.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create table public.manual_check_voids (
 manual_check_id uuid primary key references public.manual_checks(id) on delete restrict,
 voided_at timestamptz not null default now(),
 voided_by uuid not null default auth.uid(),
 reason text not null default '' check(length(reason)<=140 and reason=btrim(reason))
);
alter table public.manual_check_voids enable row level security;
revoke all on public.manual_check_voids from public,anon,authenticated,service_role;
grant select on public.manual_check_voids to authenticated,service_role;
create policy manual_check_voids_admin_read on public.manual_check_voids for select to authenticated
 using((select public.employee_archive_admin()));

create function public.protect_manual_check_void() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
begin
 raise exception 'A manual check void record cannot be changed or deleted' using errcode='23514';
end $$;
revoke all on function public.protect_manual_check_void() from public,anon,authenticated,service_role;
create trigger protect_manual_check_void before update or delete on public.manual_check_voids
 for each row execute function public.protect_manual_check_void();

create function public.void_manual_check(p_check_id uuid,p_reason text default '')
returns public.manual_check_voids language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare saved public.manual_check_voids%rowtype;
 actor uuid:=auth.uid();
 clean_reason text:=btrim(coalesce(p_reason,''));
begin
 if actor is null or not coalesce(public.employee_archive_admin(),false) then
  raise exception 'Administrator access is required to void manual checks' using errcode='42501';
 end if;
 if p_check_id is null or length(clean_reason)>140 then
  raise exception 'Select a saved manual check and enter a reason of at most 140 characters' using errcode='22023';
 end if;
 -- Lock the original row so simultaneous requests agree on the first void.
 -- It also serializes against an existing issue_manual_check retry for this row.
 perform 1 from public.manual_checks where id=p_check_id for update;
 if not found then
  raise exception 'The saved manual check was not found' using errcode='P0002';
 end if;
 select * into saved from public.manual_check_voids where manual_check_id=p_check_id;
 if found then return saved; end if;
 insert into public.manual_check_voids(manual_check_id,voided_by,reason)
 values(p_check_id,actor,clean_reason) returning * into saved;
 return saved;
end $$;
revoke all on function public.void_manual_check(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.void_manual_check(uuid,text) to authenticated;

comment on table public.manual_check_voids is 'Append-only application record that a manual check is VOID; preserves its original number and financial details. This does not submit a bank stop-payment request.';
notify pgrst, 'reload schema';
commit;
