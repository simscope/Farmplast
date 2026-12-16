-- Keep the existing PA and NJ routing triggers and RLS. Only dashboard
-- commands participate. Identity operations have their own durable job IDs.
create unique index zkt_one_active_manual_request
  on public.zkt_bridge_commands (command, (payload->>'plant_location'), (coalesce(payload->>'employee_id','')))
  where status in ('pending','pending_pa','pending_attendance','running')
    and command in ('test','pull_attendance','verify_employees','sync_employees',
                    'sync_one_employee','delete_employee_from_zkt');

-- Employee assignment and device reconciliation also enqueue single syncs.
-- Serialize those inserts with the dashboard so that a race cannot roll back
-- an employee save or an attendance import on the new unique index.
create function farmplast_zkt_private.coalesce_zkt_assignment_sync()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(736264, case when new.payload->>'plant_location' = 'PA' then 2 else 1 end);
  if exists (
    select 1 from public.zkt_bridge_commands q
    where q.command = new.command and q.payload->>'employee_id' = new.payload->>'employee_id'
      and q.payload->>'plant_location' = new.payload->>'plant_location'
      and q.status in ('pending','pending_pa','pending_attendance','running')
  ) then
    return null;
  end if;
  return new;
end
$$;
revoke all on function farmplast_zkt_private.coalesce_zkt_assignment_sync() from public, anon, authenticated, service_role;

create trigger coalesce_zkt_assignment_sync
before insert on public.zkt_bridge_commands
for each row when (new.command = 'sync_one_employee' and new.status in ('pending','pending_pa','pending_attendance','running'))
execute function farmplast_zkt_private.coalesce_zkt_assignment_sync();

create function public.enqueue_zkt_manual_command(p_command text, p_payload jsonb)
returns jsonb
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  plant text := p_payload->>'plant_location';
  employee text := p_payload->>'employee_id';
  request public.zkt_bridge_commands%rowtype;
  reused boolean;
begin
  if p_command is null or p_command not in ('test','pull_attendance','verify_employees',
      'sync_employees','sync_one_employee','delete_employee_from_zkt')
      or jsonb_typeof(p_payload) is distinct from 'object'
      or plant is null or plant not in ('NJ','PA')
      or p_payload - 'plant_location' - 'employee_id' <> '{}'::jsonb then
    raise exception 'Invalid ZKT command or plant' using errcode = '22023';
  end if;
  if p_payload ? 'employee_id' then
    if p_command not in ('sync_one_employee','delete_employee_from_zkt','verify_employees')
       or employee is null or employee !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
      raise exception 'Invalid employee for this ZKT command' using errcode = '22023';
    end if;
    employee := lower(employee);
    p_payload := jsonb_set(p_payload, '{employee_id}', to_jsonb(employee));
  elsif p_command in ('sync_one_employee','delete_employee_from_zkt') then
    raise exception 'Select an employee for this ZKT command' using errcode = '22023';
  end if;

  -- NJ uses separate workers for push and delete. Never silently reuse a
  -- sync across an intervening delete, or send conflicting changes together.
  perform pg_advisory_xact_lock(736264, case when plant = 'PA' then 2 else 1 end);
  if p_command in ('sync_one_employee','delete_employee_from_zkt','sync_employees') and exists (
    select 1 from public.zkt_bridge_commands q
    where q.payload->>'plant_location' = plant
      and q.status in ('pending','pending_pa','pending_attendance','running')
      and ((p_command = 'delete_employee_from_zkt' and q.command in ('sync_one_employee','sync_employees'))
        or (p_command in ('sync_one_employee','sync_employees') and q.command = 'delete_employee_from_zkt'))
      and (p_command = 'sync_employees' or q.command = 'sync_employees' or q.payload->>'employee_id' = employee)
  ) then
    raise exception 'A conflicting ZKT change is still pending. Wait for it to finish before retrying.';
  end if;

  for attempt in 1..3 loop
    -- Return the original ID even if its worker finishes during this call.
    select * into request from public.zkt_bridge_commands q
    where q.command = p_command and q.payload->>'plant_location' = plant
      and coalesce(q.payload->>'employee_id','') = coalesce(employee,'')
      and q.status in ('pending','pending_pa','pending_attendance','running');
    reused := found;
    if not reused then
      insert into public.zkt_bridge_commands(command, payload, status)
        values (p_command, p_payload, case when plant = 'PA' then 'pending_pa' else 'pending' end)
        on conflict do nothing returning * into request;
      -- An older client may have inserted directly. Look up its ID.
      if not found then continue; end if;
    end if;
    return jsonb_build_object('id',request.id,'command',request.command,'status',request.status,
                              'created_at',request.created_at,'reused',reused);
  end loop;
  raise exception 'ZKT queue changed while saving. Refresh the command status before retrying.' using errcode = '40001';
end
$$;
revoke all on function public.enqueue_zkt_manual_command(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.enqueue_zkt_manual_command(text,jsonb) to authenticated, service_role;
