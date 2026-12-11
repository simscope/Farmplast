-- Correct only the SDK acknowledgement's mapping boundary. No SDK, employee,
-- event, ownership or work-log operation is invoked by this definition change.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $patch$
declare definition text; original_metadata jsonb; actual_metadata jsonb;
  original_close text:=$old$    update public.zkt_identifier_history set valid_to=(select (termination_date+1)::timestamp at time zone 'America/New_York' from public.employee_employment_periods where id=j.period_id)
      where device_key=j.device_key and employee_id=j.employee_id and period_id=j.period_id and valid_to is null;$old$;
  corrected_close text:=$new$    -- The overnight period belongs to its preceding work day until local noon.
    -- Use the mapping's historical shift, never today's mutable employee profile.
    update public.zkt_identifier_history h
      set valid_to=((p.termination_date+1)::timestamp
        +case when h.shift_type='night' then interval '12 hours' else interval '0 hours' end) at time zone 'America/New_York'
      from public.employee_employment_periods p
      where p.id=j.period_id and h.device_key=j.device_key and h.employee_id=j.employee_id
        and h.period_id=j.period_id and h.valid_to is null;$new$;
begin
  if md5(pg_get_functiondef('public.finish_employee_integration(uuid,uuid,jsonb)'::regprocedure)) is distinct from 'cf49efa23167b95779b2224da08504ec' then
    raise exception 'Unexpected finish integration baseline; inspect before applying';
  end if;
  if md5(pg_get_functiondef('public.protect_zkt_mapping()'::regprocedure)) is distinct from 'cefb77aeb83cbba33108a877ac3c4280'
    or not exists(select 1 from pg_trigger where tgrelid='public.zkt_identifier_history'::regclass
      and tgfoid='public.protect_zkt_mapping()'::regprocedure and not tgisinternal and tgenabled in('O','A')) then
    raise exception 'The permanent event ownership mapping guard is not unchanged and enabled';
  end if;
  select jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)
    into original_metadata from pg_proc p where p.oid='public.finish_employee_integration(uuid,uuid,jsonb)'::regprocedure;
  definition:=pg_get_functiondef('public.finish_employee_integration(uuid,uuid,jsonb)'::regprocedure);
  if position(original_close in definition)=0 then raise exception 'Expected mapping cutoff statement is missing'; end if;
  execute replace(definition,original_close,corrected_close);
  select jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)
    into actual_metadata from pg_proc p where p.oid='public.finish_employee_integration(uuid,uuid,jsonb)'::regprocedure;
  if actual_metadata is distinct from original_metadata
    or md5(pg_get_functiondef('public.protect_zkt_mapping()'::regprocedure)) is distinct from 'cefb77aeb83cbba33108a877ac3c4280' then
    raise exception 'Function permissions, security metadata or permanent ownership guard changed';
  end if;
end $patch$;
commit;
