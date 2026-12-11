-- Keep protected identity tables private. Workers receive only a server-derived
-- proof for their exact running claim, rechecked before and after SDK work.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $preflight$
declare original_metadata jsonb;
begin
  if md5(pg_get_functiondef('public.claim_employee_integration(uuid,text)'::regprocedure)) is distinct from '63c6d18cc4044b3065d1964ad5cbb5cb' then
    raise exception 'Unexpected integration claim baseline; inspect before applying';
  end if;
  if to_regprocedure('public.validate_zkt_integration_claim(uuid,uuid,text)') is not null then
    raise exception 'The integration validation helper already exists; inspect before replacing';
  end if;
  select jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)
    into original_metadata from pg_proc p where p.oid='public.claim_employee_integration(uuid,text)'::regprocedure;
  perform set_config('farmplast.zkt_validation_claim_acl',original_metadata::text,true);
end $preflight$;

create function public.validate_zkt_integration_claim(p_operation_id uuid,p_claim_token uuid,p_device_key text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $function$
declare
  job public.employee_integration_operations%rowtype;
  period public.employee_employment_periods%rowtype;
  person public.employees%rowtype;
  device public.zkt_identity_devices%rowtype;
  ownership_verified boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_operation_id is null or p_claim_token is null or p_device_key is null then
    raise exception 'An exact running integration claim is required';
  end if;
  select * into strict job from public.employee_integration_operations
    where id=p_operation_id and status='running' and claim_token=p_claim_token and device_key=p_device_key and target in('NJ','PA');
  select * into strict period from public.employee_employment_periods where id=job.period_id;
  select * into strict person from public.employees where id=job.employee_id;
  select * into strict device from public.zkt_identity_devices where device_key=job.device_key;
  if period.employee_id is distinct from job.employee_id or period.terminal_user_id::text is distinct from job.terminal_user_id
    or job.terminal_user_id!~'^[0-9]{1,9}$' or not device.verified or device.plant_location is distinct from job.target then
    raise exception 'Integration target or employment identity changed';
  end if;
  -- A system/reserved account is never an ordinary employee SDK-write target.
  if exists(select 1 from public.zkt_reserved_terminal_identifiers reserved
    where reserved.terminal_user_id=job.terminal_user_id
      or (reserved.terminal_user_id~'^[0-9]+$' and reserved.terminal_user_id::numeric=job.terminal_user_id::numeric)) then
    raise exception 'A reserved system identifier cannot be used for employee integration';
  end if;
  if not exists(select 1 from public.zkt_identity_principals principal where principal.employee_id=job.employee_id)
    or not exists(select 1 from public.employee_number_reservations reservation where reservation.period_id=period.id
      and reservation.employee_id=job.employee_id and reservation.employee_number=period.employee_number and reservation.released_at is null) then
    raise exception 'The immutable employee principal or retained number is no longer verified';
  end if;
  if exists(select 1 from public.zkt_identifier_history foreign_owner where foreign_owner.device_key=job.device_key
    and foreign_owner.terminal_user_id=job.terminal_user_id and foreign_owner.valid_to is null
    and (foreign_owner.employee_id<>job.employee_id or foreign_owner.period_id<>job.period_id)) then
    raise exception 'Another employment period owns the terminal identifier';
  end if;
  if job.action='disable' then
    perform public.employee_require_feature('employee_terminate');
    if period.termination_date is null or person.active is distinct from false
      or not exists(select 1 from public.zkt_identity_principals principal where principal.employee_id=job.employee_id and principal.terminal_user_id::text=job.terminal_user_id)
      or exists(select 1 from public.employees owner where owner.active is true and
        (owner.employee_number::text=job.terminal_user_id or owner.zkt_user_id::text=job.terminal_user_id))
      or exists(select 1 from public.employee_employment_periods open_period where open_period.terminal_user_id::text=job.terminal_user_id
        and open_period.termination_date is null and not open_period.legacy_inactive) then
      raise exception 'Stale deactivation would affect an active employee or employment period';
    end if;
    ownership_verified:=exists(select 1 from public.zkt_identifier_history proof
      where proof.device_key=job.device_key and proof.terminal_user_id=job.terminal_user_id
        and proof.employee_id=job.employee_id and proof.period_id=job.period_id and proof.processing_verified
        and proof.valid_from<((period.termination_date+1)::timestamp at time zone 'America/New_York'));
  elsif job.action='activate' then
    perform public.employee_require_feature('employee_rehire');
    -- The immutable principal retains the first identifier. A later engagement
    -- may use a newly allocated number; its current period/reservation is proof.
    if period.termination_date is not null or period.legacy_inactive or person.active is distinct from true
      or person.employee_number is distinct from period.employee_number or person.zkt_user_id::text is distinct from job.terminal_user_id
      or exists(select 1 from public.employees owner where owner.active is true and owner.id<>job.employee_id and
        (owner.employee_number::text=job.terminal_user_id or owner.zkt_user_id::text=job.terminal_user_id))
      or exists(select 1 from public.employee_employment_periods open_period where open_period.terminal_user_id::text=job.terminal_user_id
        and open_period.termination_date is null and not open_period.legacy_inactive
        and (open_period.id<>job.period_id or open_period.employee_id<>job.employee_id))
      or exists(select 1 from public.employee_integration_operations prior where prior.employee_id=job.employee_id and prior.device_key=job.device_key
        and prior.period_id<>job.period_id and prior.action='disable' and prior.status<>'succeeded') then
      raise exception 'Stale activation cannot run after termination or reassignment';
    end if;
  else
    raise exception 'Unsupported integration state';
  end if;
  return to_jsonb(job)||jsonb_build_object(
    'disableOwnershipVerified',ownership_verified,'disableAbsenceOnly',job.action='disable' and not ownership_verified,
    'sourcePeriodId',period.id,'sourceEmployeeInactive',person.active is false,'sourcePeriodClosed',period.termination_date is not null,
    'currentActivePeriodVerified',job.action='activate','reservedPrincipalVerified',true,'systemIdentifierAllowed',true,
    'desiredEnabled',job.action='activate','expectedSerialNumber',device.serial_number,'expectedTerminalName',null,
    -- This current configuration is an extra comparison, never ownership proof.
    'currentConfiguredTerminalName',left(btrim(coalesce(nullif(btrim(person.zkt_name),''),concat_ws(' ',person.first_name,person.last_name))),24));
end $function$;
revoke all on function public.validate_zkt_integration_claim(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.validate_zkt_integration_claim(uuid,uuid,text) to service_role;

do $replace_claim$
declare definition text; original_return text; replacement_return text;
begin
  definition:=pg_get_functiondef('public.claim_employee_integration(uuid,text)'::regprocedure);
  original_return:=$old$  if j.action='disable' and j.target<>'SACS' then
    return to_jsonb(j)||jsonb_build_object(
      'disableOwnershipVerified',ownership_verified,'disableAbsenceOnly',not ownership_verified,
      'sourcePeriodId',period.id,'sourceEmployeeInactive',true,'sourcePeriodClosed',true,
      'reservedPrincipalVerified',true,'desiredEnabled',false,'expectedSerialNumber',device.serial_number,
      'expectedTerminalName',null,
      -- This current configuration is an additional comparison, never identity proof.
      'currentConfiguredTerminalName',left(btrim(coalesce(nullif(btrim(person.zkt_name),''),concat_ws(' ',person.first_name,person.last_name))),24));
  end if;
  return to_jsonb(j);$old$;
  replacement_return:=$new$  if j.target<>'SACS' then
    -- Revalidation after UPDATE is atomic: a failed proof rolls back the nonce
    -- and attempt counter. This helper never grants direct identity-table access.
    return public.validate_zkt_integration_claim(j.id,j.claim_token,j.device_key);
  end if;
  return to_jsonb(j);$new$;
  if position(original_return in definition)=0 then raise exception 'Expected claim return block is missing'; end if;
  execute replace(definition,original_return,replacement_return);
end $replace_claim$;

do $verify_metadata$
declare actual_metadata jsonb;
begin
  select jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)
    into actual_metadata from pg_proc p where p.oid='public.claim_employee_integration(uuid,text)'::regprocedure;
  if actual_metadata is distinct from current_setting('farmplast.zkt_validation_claim_acl')::jsonb then
    raise exception 'Existing claim function security metadata changed';
  end if;
  if not has_function_privilege('service_role','public.validate_zkt_integration_claim(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.validate_zkt_integration_claim(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.validate_zkt_integration_claim(uuid,uuid,text)','EXECUTE') then
    raise exception 'Unexpected validation helper API permissions';
  end if;
end $verify_metadata$;
commit;
