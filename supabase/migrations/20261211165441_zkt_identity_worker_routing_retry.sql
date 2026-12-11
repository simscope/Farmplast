-- Route NJ identity actions to its verified common worker and retry orphaned
-- operations without resetting failed commands, changing HR or releasing numbers.
-- No worker/SDK action or retry/backfill is invoked by this migration.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $preflight$
declare original_metadata jsonb;
begin
  if md5(pg_get_functiondef('public.claim_employee_integration(uuid,text)'::regprocedure)) is distinct from '6bd5e764ecdc4bb12dc4dbff5a8d4480' then raise exception 'Unexpected claim_employee_integration baseline; inspect before applying'; end if;
  if md5(pg_get_functiondef('public.queue_employee_integrations(bigint,text)'::regprocedure)) is distinct from '16cdf57d7d9fe92d25ec0ef5302c70d5' then raise exception 'Unexpected queue_employee_integrations baseline; inspect before applying'; end if;
  if md5(pg_get_functiondef('public.retry_employee_integrations(uuid)'::regprocedure)) is distinct from 'ba4c1827d88ee5c1a1b8989e35cc531c' then raise exception 'Unexpected retry_employee_integrations baseline; inspect before applying'; end if;
  if not exists(select 1 from public.zkt_identity_devices where device_key='NJ:RNJ6261400035' and plant_location='NJ' and verified)
    or not exists(select 1 from public.zkt_identity_devices where device_key='PA:RNJ6261400029' and plant_location='PA' and verified) then
    raise exception 'Unexpected Farmplast terminal registry';
  end if;
  select jsonb_object_agg(p.proname,jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)) into original_metadata from pg_proc p where p.oid in ('public.claim_employee_integration(uuid,text)'::regprocedure,'public.queue_employee_integrations(bigint,text)'::regprocedure,'public.retry_employee_integrations(uuid)'::regprocedure);
  perform set_config('farmplast.zkt_identity_patch_acl',original_metadata::text,true);
end $preflight$;

CREATE OR REPLACE FUNCTION public.queue_employee_integrations(p_period_id bigint, p_action text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p public.employee_employment_periods%rowtype; e public.employees%rowtype; d record; jid uuid; body jsonb;
begin
  perform pg_advisory_xact_lock(736261,2);
  select * into strict p from public.employee_employment_periods where id=p_period_id for update;
  select * into strict e from public.employees where id=p.employee_id for share;
  if p_action is null or p_action not in ('disable','activate') then raise exception 'Invalid integration action'; end if;
  if p_action='disable' then
    if p.termination_date is null then raise exception 'An open employment period cannot request deactivation'; end if;
    -- A released or currently owned number must never receive a new disable.
    if e.active is distinct from false
      or not exists(select 1 from public.employee_number_reservations r where r.period_id=p.id and r.employee_id=e.id and r.released_at is null)
      or exists(select 1 from public.employees owner where owner.active is true and
        (owner.employee_number::text=p.terminal_user_id::text or owner.zkt_user_id::text=p.terminal_user_id::text)) then return; end if;
  elsif p.termination_date is not null or p.legacy_inactive or e.active is distinct from true or e.employee_number<>p.employee_number then
    raise exception 'Stale activation cannot be queued';
  end if;
  body:=jsonb_build_object('source_employee_id',e.id,'employee_number',p.employee_number::text,
    'full_name',trim(e.first_name||' '||e.last_name),'phone',e.phone,'email',e.email,'position',e.position,'is_active',p_action='activate');
  insert into public.employee_integration_operations(period_id,employee_id,action,target,payload)
    values(p.id,e.id,p_action,'SACS',body) on conflict do nothing;
  for d in select * from public.zkt_identity_devices where p_action='disable' or plant_location=e.plant_location loop
    insert into public.employee_integration_operations(period_id,employee_id,action,target,device_key,terminal_user_id,payload)
    values(p.id,e.id,p_action,d.plant_location,d.device_key,coalesce(p.terminal_user_id,p.employee_number)::text,jsonb_build_object('employee_id',e.id)) on conflict do nothing returning id into jid;
    if jid is null then continue; end if;
    insert into public.zkt_bridge_commands(command,payload,status)
      values('identity_'||p_action||'_employee',jsonb_build_object('operation_id',jid,'employee_id',e.id,'device_key',d.device_key,'plant_location',d.plant_location),
        case when d.plant_location='PA' then 'pending_pa' else 'pending_attendance' end);
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.retry_employee_integrations(p_employee_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p record; j record;
begin
  if not public.employee_archive_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if to_regclass('public.employee_feature_flags') is not null then
    perform public.employee_require_feature(case when (select active from public.employees where id=p_employee_id) is true then 'employee_rehire' else 'employee_terminate' end);
  end if;
  perform pg_advisory_xact_lock(736261,2);
  for p in select id from public.employee_employment_periods where employee_id=p_employee_id and termination_date is not null loop
    perform public.queue_employee_integrations(p.id,'disable');
  end loop;
  -- After an operator removes the old account/biometrics, the existing retry
  -- action requests a fresh SDK inventory proof. Never retry a released number:
  -- its current terminal account may already belong to another person.
  update public.employee_integration_operations op set status='failed'
    where employee_id=p_employee_id and action='disable' and target<>'SACS' and status='succeeded'
      and result->>'state' is distinct from 'absent'
      and exists(select 1 from public.employee_number_reservations r where r.period_id=op.period_id and r.released_at is null)
      and not exists(select 1 from public.employees e where e.active is true and
        (e.employee_number=op.terminal_user_id::integer or e.zkt_user_id=op.terminal_user_id::integer))
      and exists(select 1 from public.employee_employment_periods period join public.employees person on person.id=period.employee_id
        where period.id=op.period_id and period.employee_id=op.employee_id and period.termination_date is not null and person.active is false);
  -- Lock the operation row and serialize enqueue/retry with lifecycle claims.
  -- Old workers can reject a bridge command before ever claiming its operation.
  for j in select * from public.employee_integration_operations where employee_id=p_employee_id and target<>'SACS' and status in ('pending','failed') order by id for update loop
    if not exists(select 1 from public.zkt_identity_devices d where d.device_key=j.device_key and d.plant_location=j.target and d.verified) then continue; end if;
    if j.action='disable' then
      if not exists(select 1 from public.employee_employment_periods period
          join public.employees person on person.id=period.employee_id
          join public.zkt_identity_principals principal on principal.employee_id=person.id
          join public.employee_number_reservations reservation on reservation.period_id=period.id and reservation.employee_id=person.id
        where period.id=j.period_id and period.employee_id=j.employee_id and period.termination_date is not null and person.active is false
          and period.terminal_user_id::text=j.terminal_user_id and principal.terminal_user_id::text=j.terminal_user_id and reservation.released_at is null)
        or exists(select 1 from public.employees owner where owner.active is true and
          (owner.employee_number::text=j.terminal_user_id or owner.zkt_user_id::text=j.terminal_user_id)) then continue; end if;
    elsif not exists(select 1 from public.employee_employment_periods period join public.employees person on person.id=period.employee_id
      where period.id=j.period_id and period.employee_id=j.employee_id and period.termination_date is null and not period.legacy_inactive
        and person.active is true and person.employee_number=period.employee_number
        and period.terminal_user_id::text=j.terminal_user_id and coalesce(person.zkt_user_id,person.employee_number)::text=j.terminal_user_id) then continue;
    end if;
    if not exists(select 1 from public.zkt_bridge_commands where payload->>'operation_id'=j.id::text and status in ('pending','pending_pa','pending_attendance','running')) then
      insert into public.zkt_bridge_commands(command,payload,status) values('identity_'||j.action||'_employee',
        jsonb_build_object('operation_id',j.id,'employee_id',j.employee_id,'device_key',j.device_key,'plant_location',j.target),case when j.target='PA' then 'pending_pa' else 'pending_attendance' end);
    end if;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.claim_employee_integration(p_operation_id uuid, p_device_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.employee_integration_operations%rowtype; period public.employee_employment_periods%rowtype;
  person public.employees%rowtype; device public.zkt_identity_devices%rowtype; ownership_verified boolean:=false;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  -- If Phase 5 flags are installed, closed actions cannot start new deliveries.
  -- Finish remains available for an already claimed operation's truthful ACK.
  if to_regclass('public.employee_feature_flags') is not null then
    select * into strict j from public.employee_integration_operations where id=p_operation_id;
    perform public.employee_require_feature(case j.action when 'disable' then 'employee_terminate' else 'employee_rehire' end);
  end if;
  perform pg_advisory_xact_lock(736261,2);
  perform pg_advisory_xact_lock(736261,3);
  select * into strict j from public.employee_integration_operations where id=p_operation_id for update;
  if j.action='disable' and j.target<>'SACS' then
    select * into strict period from public.employee_employment_periods where id=j.period_id for share;
    select * into strict person from public.employees where id=j.employee_id for share;
    select * into strict device from public.zkt_identity_devices where device_key=j.device_key for share;
    if period.employee_id<>j.employee_id or period.termination_date is null or person.active is distinct from false
      or period.terminal_user_id::text is distinct from j.terminal_user_id
      or not exists(select 1 from public.zkt_identity_principals principal where principal.employee_id=j.employee_id and principal.terminal_user_id::text=j.terminal_user_id)
      or not exists(select 1 from public.employee_number_reservations reservation where reservation.period_id=period.id and reservation.employee_id=j.employee_id and reservation.employee_number=period.employee_number and reservation.released_at is null)
      or not device.verified or device.plant_location<>j.target
      or exists(select 1 from public.employees owner where owner.active is true and
        (owner.employee_number::text=j.terminal_user_id or owner.zkt_user_id::text=j.terminal_user_id))
      or exists(select 1 from public.zkt_identifier_history foreign_owner where foreign_owner.device_key=j.device_key
        and foreign_owner.terminal_user_id=j.terminal_user_id and foreign_owner.employee_id<>j.employee_id and foreign_owner.valid_to is null) then
      raise exception 'Stale or unreserved device deactivation cannot be claimed';
    end if;
    -- Identity on another device is not proof of ownership of this account.
    -- Unmapped cross-plant operations may only acknowledge complete absence.
    ownership_verified:=exists(select 1 from public.zkt_identifier_history proof
      where proof.device_key=j.device_key and proof.terminal_user_id=j.terminal_user_id
        and proof.employee_id=j.employee_id and proof.period_id=j.period_id and proof.processing_verified
        and proof.valid_from<((period.termination_date+1)::timestamp at time zone 'America/New_York'));
  end if;
  if exists(select 1 from public.employee_integration_operations op where op.id=p_operation_id and op.action='activate'
    and not exists(select 1 from public.employee_employment_periods p join public.employees e on e.id=p.employee_id
      where p.id=op.period_id and p.termination_date is null and not p.legacy_inactive and e.active is true and e.employee_number=p.employee_number)) then
    raise exception 'Stale activation cannot run after termination or rehire'; end if;
  -- Employment may close immediately; remote writes remain serialized per UUID.
  if exists(select 1 from public.employee_integration_operations requested
    join public.employee_integration_operations prior on prior.employee_id=requested.employee_id
      and prior.target='SACS' and prior.status='running' and prior.id<>requested.id
    where requested.id=p_operation_id and requested.target='SACS') then
    raise exception 'SACS delivery remains pending while an earlier operation is running';
  end if;
  if p_device_key is not null and exists(select 1 from public.employee_integration_operations where device_key=p_device_key and status='running') then
    raise exception 'Device already has an operation in progress'; end if;
  if exists(select 1 from public.employee_integration_operations op where op.id=p_operation_id and op.action='activate' and op.target<>'SACS'
    and exists(select 1 from public.employee_integration_operations prior where prior.employee_id=op.employee_id and prior.device_key=op.device_key
      and prior.period_id<>op.period_id and prior.action='disable' and prior.status<>'succeeded')) then
    raise exception 'Prior employment period requires device deactivation acknowledgement'; end if;
  update public.employee_integration_operations set status='running',claim_token=gen_random_uuid(),claimed_at=now(),attempts=attempts+1,error=null
    where id=p_operation_id and status in ('pending','failed') and device_key is not distinct from p_device_key returning * into j;
  if j.id is null then raise exception 'Operation unavailable or already claimed'; end if;
  if j.action='disable' and j.target<>'SACS' then
    return to_jsonb(j)||jsonb_build_object(
      'disableOwnershipVerified',ownership_verified,'disableAbsenceOnly',not ownership_verified,
      'sourcePeriodId',period.id,'sourceEmployeeInactive',true,'sourcePeriodClosed',true,
      'reservedPrincipalVerified',true,'desiredEnabled',false,'expectedSerialNumber',device.serial_number,
      'expectedTerminalName',null,
      -- This current configuration is an additional comparison, never identity proof.
      'currentConfiguredTerminalName',left(btrim(coalesce(nullif(btrim(person.zkt_name),''),concat_ws(' ',person.first_name,person.last_name))),24));
  end if;
  return to_jsonb(j);
end $function$;


do $verify_metadata$
declare actual_metadata jsonb;
begin
  select jsonb_object_agg(p.proname,jsonb_build_object('owner',p.proowner::text,'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef)) into actual_metadata from pg_proc p where p.oid in ('public.claim_employee_integration(uuid,text)'::regprocedure,'public.queue_employee_integrations(bigint,text)'::regprocedure,'public.retry_employee_integrations(uuid)'::regprocedure);
  if actual_metadata is distinct from current_setting('farmplast.zkt_identity_patch_acl')::jsonb then
    raise exception 'Function ownership, ACL or security metadata changed';
  end if;
end $verify_metadata$;
commit;
