begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create table public.employee_tax_addresses (
 employee_id uuid primary key references public.employees(id) on delete cascade,
 address jsonb not null default '{}'::jsonb check(jsonb_typeof(address)='object'),
 version uuid not null default gen_random_uuid(),
 updated_at timestamptz not null default now()
);
alter table public.employee_tax_addresses enable row level security;
revoke all on public.employee_tax_addresses from public, anon;
grant select,insert,update,delete on public.employee_tax_addresses to authenticated,service_role;
create policy employee_tax_addresses_admin on public.employee_tax_addresses
 for all to authenticated using(public.employee_archive_admin()) with check(public.employee_archive_admin());

create function public.version_employee_tax_address() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
declare field text;
begin
 foreach field in array array['street','unit','city','state','zip'] loop
  if jsonb_typeof(new.address->field) is distinct from 'string' or length(new.address->>field)>160 then
   raise exception 'Home address requires string street, unit, city, state and ZIP fields' using errcode='23514';
  end if;
 end loop;
 if new.address - array['street','unit','city','state','zip'] <> '{}'::jsonb then
  raise exception 'Unexpected home address fields' using errcode='23514';
 end if;
 if tg_op='INSERT' then new.version:=gen_random_uuid();
 elsif new.address is distinct from old.address then new.version:=gen_random_uuid();
 else new.version:=old.version;
 end if;
 new.updated_at:=now(); return new;
end $$;

create function public.invalidate_employee_address_tax_verification() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
begin
 if tg_op='DELETE' then
  update public.employee_tax_profiles set pa_tax_settings=jsonb_set(jsonb_set(
    coalesce(pa_tax_settings,'{}'::jsonb),'{location_verified}','false'::jsonb),
    '{address_version}','""'::jsonb) where employee_id=old.employee_id;
  return old;
 end if;
 if tg_op='INSERT' or new.address is distinct from old.address then
  update public.employee_tax_profiles set pa_tax_settings=jsonb_set(jsonb_set(
    coalesce(pa_tax_settings,'{}'::jsonb),'{location_verified}','false'::jsonb),
    '{address_version}',to_jsonb(new.version::text)) where employee_id=new.employee_id;
 end if;
 return new;
end $$;

create function public.validate_employee_address_tax_verification() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
declare a public.employee_tax_addresses%rowtype;
begin
 if new.pa_tax_settings->'location_verified' is distinct from 'true'::jsonb then return new; end if;
 select * into a from public.employee_tax_addresses where employee_id=new.employee_id;
 if not found or a.version::text is distinct from new.pa_tax_settings->>'address_version'
  or a.address->>'state' not in ('PA','NJ')
  or nullif(btrim(a.address->>'street'),'') is null or nullif(btrim(a.address->>'city'),'') is null
  or a.address->>'zip' !~ '^[0-9]{5}(-[0-9]{4})?$'
  or a.address->>'state' is distinct from new.pa_tax_settings->>'residence_state'
  or (a.address->>'state'='PA') is distinct from (new.pa_tax_settings->'resident'='true'::jsonb)
  or nullif(new.pa_tax_settings->>'location_verified_at','') is null
  or coalesce(new.pa_tax_settings->>'address_effective_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 then raise exception 'Verify local taxes for the current saved home address before marking the profile ready' using errcode='23514';
 end if;
 perform (new.pa_tax_settings->>'address_effective_date')::date;
 return new;
end $$;

revoke all on function public.version_employee_tax_address() from public,anon,authenticated;
revoke all on function public.invalidate_employee_address_tax_verification() from public,anon,authenticated;
revoke all on function public.validate_employee_address_tax_verification() from public,anon,authenticated;
create trigger employee_tax_address_version before insert or update on public.employee_tax_addresses
 for each row execute function public.version_employee_tax_address();
create trigger employee_tax_address_invalidate after insert or update or delete on public.employee_tax_addresses
 for each row execute function public.invalidate_employee_address_tax_verification();
create trigger employee_tax_profile_address_verify before insert or update on public.employee_tax_profiles
 for each row execute function public.validate_employee_address_tax_verification();

-- A payroll preview opened before an address change must not be posted later.
-- Finalized checks/payments retain their original, immutable tax evidence.
create function public.guard_pa_address_snapshot() returns trigger language plpgsql
security invoker set search_path=pg_catalog,pg_temp as $$
declare
 a public.employee_tax_addresses%rowtype;
 p jsonb;
 m jsonb := new.tax_snapshot->'taxMeta';
 r jsonb := to_jsonb(new);
 old_row jsonb;
begin
 if new.tax_snapshot->>'jurisdiction' is distinct from 'PA' then return new; end if;
 if tg_op='UPDATE' then
  old_row:=to_jsonb(old);
  if old.tax_snapshot->>'jurisdiction'='PA' and
   (tg_table_name='employee_payments' or old_row->>'status'<>'draft'
    or old_row->>'printed_confirmed_at' is not null or old_row->>'voided_at' is not null)
  then return new; end if;
 end if;
 -- Recording payment of an already issued check uses that check's tax snapshot.
 if tg_table_name='employee_payments' and exists (
  select 1 from public.payroll_checks c where c.employee_id=new.employee_id
   and c.pay_period_start=(r->>'period_start')::date and c.pay_period_end=(r->>'period_end')::date
   and c.status in ('printed','paid') and c.voided_at is null and c.tax_snapshot=new.tax_snapshot
 ) then return new; end if;

 select * into a from public.employee_tax_addresses where employee_id=new.employee_id for share;
 select pa_tax_settings into p from public.employee_tax_profiles where employee_id=new.employee_id for share;
 if a.employee_id is null or p->'location_verified' is distinct from 'true'::jsonb
  or a.version::text is distinct from p->>'address_version'
  or m->>'addressVersion' is distinct from a.version::text
  or m->>'residenceState' is distinct from a.address->>'state'
  or m->>'addressEffectiveDate' is distinct from p->>'address_effective_date'
  or m->>'locationVerifiedAt' is distinct from p->>'location_verified_at'
  or m->>'residentPsd' is distinct from p->>'resident_psd'
  or m->>'workPsd' is distinct from p->>'work_psd'
  or m->'residentEitRate' is distinct from p->'resident_eit_rate'
  or m->'workEitRate' is distinct from p->'work_eit_rate'
  or m#>'{lst,annual}' is distinct from p->'lst_annual'
  or (p->>'address_effective_date')::date > (new.tax_snapshot->>'paymentDate')::date
 then raise exception 'Home address or local tax setup changed; reload payroll before issuing a new PA payment or check' using errcode='23514';
 end if;
 if a.address->>'state'='NJ' and (
   p->'nj_reciprocity_on_file' is distinct from 'true'::jsonb
   or p->>'nj_reciprocity_date' is distinct from m->>'njReciprocityCertificateDate'
   or m->>'stateIncomeJurisdiction' is distinct from 'NJ'
   or (p->>'nj_reciprocity_date')::date > (new.tax_snapshot->>'paymentDate')::date
 ) then raise exception 'Verify the NJ reciprocity certificate before issuing this PA payroll' using errcode='23514'; end if;
 return new;
end $$;
revoke all on function public.guard_pa_address_snapshot() from public,anon,authenticated;
create trigger guard_pa_address_snapshot before insert or update on public.employee_payments
 for each row execute function public.guard_pa_address_snapshot();
create trigger guard_pa_address_snapshot before insert or update on public.payroll_checks
 for each row execute function public.guard_pa_address_snapshot();

notify pgrst, 'reload schema';
commit;
