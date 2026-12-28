-- One read for the whole new-check preview. Return only the fields needed
-- for each worker's most recent confirmed, still-valid payroll original.
begin;
set local lock_timeout='5s';

create function public.get_last_payroll_checks(p_employee_ids uuid[])
returns table (
 employee_id uuid, check_number integer, printed_at timestamptz,
 check_amount numeric, employee_amount numeric, period_start date, period_end date,
 is_grouped boolean, time_source text
)
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
 -- The ordinary reservation policy only shows the current operator's rows.
 -- Authorized payroll admins must also see checks issued by another operator.
 perform farmplast_check_print_private.require_admin();
 if cardinality(p_employee_ids) > 500 then
  raise exception 'Select up to 500 workers per history request' using errcode='22023';
 end if;
 return query
 with history as (
  select coalesce(part.employee_id,p.employee_id) as worker, p.check_number as number,
   -- On current checks p.printed_at is the selected pay date at NY noon.
   -- A reissue keeps that date, but has a fresh claim and confirmation.
   coalesce(r.original_print_claimed_at,p.printed_confirmed_at,p.created_at) as print_time,
   p.net_pay as amount, coalesce(part.net_pay,p.net_pay) as share_amount,
   p.pay_period_start as start_day,p.pay_period_end as end_day,
   coalesce(jsonb_array_length(r.receipt->'payments')>1,false) as grouped,
   case when r.original_print_claimed_at is not null then 'printed'
        when p.printed_confirmed_at is not null then 'confirmed' else 'recorded' end as stamp
  from public.payroll_checks p
  left join public.check_print_reservations r on r.kind='payroll' and r.status='confirmed'
   and r.check_number=p.check_number and r.receipt#>>'{check,id}'=p.id::text
  -- A company check has one owner on payroll_checks and one receipt entry
  -- per worker. Older checks without a receipt belong to their recorded owner.
  left join lateral jsonb_to_recordset(r.receipt->'payments') as part(employee_id uuid,net_pay numeric) on true
  where p.status='printed' and p.voided_at is null
   and coalesce(part.employee_id,p.employee_id)=any(p_employee_ids)
 )
 select distinct on (h.worker) h.worker,h.number,h.print_time,h.amount,h.share_amount,
  h.start_day,h.end_day,h.grouped,h.stamp
 from history h
 order by h.worker,h.print_time desc nulls last,h.number desc;
end $$;

revoke all on function public.get_last_payroll_checks(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.get_last_payroll_checks(uuid[]) to authenticated;
notify pgrst,'reload schema';
commit;
