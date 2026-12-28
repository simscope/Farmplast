-- The print archive already shows attempts across operators to payroll admins.
-- Share only the preview fields, never another operator's request or payload.
begin;
set local lock_timeout='5s';

create function farmplast_check_print_private.payroll_preview_history(p_employee_ids uuid[])
returns table (
 employee_id uuid, check_number integer, printed_at timestamptz,
 check_amount numeric, employee_amount numeric, period_start date, period_end date,
 is_grouped boolean, time_source text
)
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform farmplast_check_print_private.require_admin();
 if cardinality(p_employee_ids)>500 then
  raise exception 'Select up to 500 workers per history request' using errcode='22023';
 end if;
 return query
 with confirmed as materialized (
  select * from public.get_last_payroll_checks(p_employee_ids)
 ), attempts as (
  select distinct on (part.employee_id) part.employee_id,r.check_number,r.original_print_claimed_at,
   (r.payload->>'net_pay')::numeric,part.net_pay,
   (r.payload->>'pay_period_start')::date,(r.payload->>'pay_period_end')::date,
   jsonb_array_length(r.payload->'payments')>1,'attempted'::text
  from public.check_print_reservations r
  cross join lateral jsonb_to_recordset(r.payload->'payments') as part(employee_id uuid,net_pay numeric)
  left join confirmed c on c.employee_id=part.employee_id
  where r.kind='payroll' and r.status='printing'
   and r.original_print_attempt is not null and r.original_print_claimed_at is not null
   and part.employee_id=any(p_employee_ids)
   and (c.printed_at is null or r.original_print_claimed_at>c.printed_at)
  order by part.employee_id,r.original_print_claimed_at desc,r.check_number desc
 )
 select * from confirmed union all select * from attempts;
end $$;

-- Bind the lookup at creation time. No schema-wide grants on the private schema.
create function public.get_payroll_preview_history(p_employee_ids uuid[])
returns table (
 employee_id uuid, check_number integer, printed_at timestamptz,
 check_amount numeric, employee_amount numeric, period_start date, period_end date,
 is_grouped boolean, time_source text
)
language sql stable security invoker set search_path=pg_catalog,pg_temp
begin atomic
 select * from farmplast_check_print_private.payroll_preview_history(p_employee_ids);
end;

revoke all on function public.get_payroll_preview_history(uuid[]),
 farmplast_check_print_private.payroll_preview_history(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.get_payroll_preview_history(uuid[]),
 farmplast_check_print_private.payroll_preview_history(uuid[]) to authenticated;
notify pgrst,'reload schema';
commit;
