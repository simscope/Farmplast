-- Read-only evidence for reconstructing a legacy paystub. These are current
-- saved program records, not an invented historical snapshot. Financial rows,
-- check numbers, payment dates and the shared sequence are never updated.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create function public.get_archived_check_reconstruction(p_check_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare saved public.payroll_checks%rowtype; archive_details jsonb; paid_day date; snapshot_day date;
 work_rows jsonb; payment_rows jsonb; check_rows jsonb; employee_identity jsonb; period_rows jsonb; historical_identity jsonb;
begin
 perform farmplast_check_print_private.require_admin();
 if p_check_id is null then raise exception 'Select a saved payroll check' using errcode='22023'; end if;
 select * into saved from public.payroll_checks where id=p_check_id;
 if not found then raise exception 'The saved payroll check was not found' using errcode='P0002'; end if;
 archive_details:=public.get_printed_check_details('payroll:'||saved.id::text);
 paid_day:=(archive_details#>>'{row,pay_date}')::date;
 -- Return candidate dates separately. Financial validation belongs to the
 -- restorer: a syntactically valid date in a corrupt snapshot must not silently
 -- replace the archive date or truncate evidence to the wrong payment year.
 if saved.tax_snapshot->>'jurisdiction'='PA' and jsonb_typeof(saved.tax_snapshot->'paymentDate')='string'
   and saved.tax_snapshot->>'paymentDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
  begin
   snapshot_day:=(saved.tax_snapshot->>'paymentDate')::date;
  exception when invalid_datetime_format or datetime_field_overflow then null;
  end;
 end if;

 select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'employee_id',w.employee_id,'work_date',w.work_date,'time_in',w.time_in,'time_out',w.time_out,
   'lunch_hours',w.lunch_hours,'downtime_hours',w.downtime_hours,'reg_hours',w.reg_hours,'labor_amount',w.labor_amount,'source',w.source,
   'manually_edited',w.manually_edited,'approved',w.approved,'manual_time_in',w.manual_time_in,'manual_time_out',w.manual_time_out,
   'auto_closed',w.auto_closed,'missed_punch',w.missed_punch,'auto_closed_reason',w.auto_closed_reason,'punch_error',w.punch_error,
   'created_at',w.created_at,'updated_at',w.updated_at,'is_deleted',w.is_deleted) order by w.work_date,w.created_at,w.id),'[]'::jsonb)
  into work_rows from public.employee_work_logs w
  where w.employee_id=saved.employee_id and w.work_date between saved.pay_period_start and saved.pay_period_end;

 -- Include later-dated/created rows within the whole payment year. The caller
 -- must see those conflicts instead of mistaking a truncated ledger for the
 -- original YTD. Other employees/company members are never guessed or joined.
 select coalesce(jsonb_agg(to_jsonb(p) order by p.paid_at,p.created_at,p.id),'[]'::jsonb) into payment_rows
  from public.employee_payments p where p.employee_id=saved.employee_id
   and (extract(year from p.paid_at at time zone 'America/New_York')=extract(year from paid_day)
    or extract(year from p.paid_at at time zone 'America/New_York')=extract(year from snapshot_day));
 select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.check_number,c.id),'[]'::jsonb) into check_rows
  from public.payroll_checks c where c.employee_id=saved.employee_id;
 select jsonb_build_object('id',e.id,'first_name',e.first_name,'last_name',e.last_name,'employee_number',e.employee_number)
  into employee_identity from public.employees e where e.id=saved.employee_id;

 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'employee_id',p.employee_id,'employee_number',p.employee_number,
   'hire_date',p.hire_date,'termination_date',p.termination_date,'position',p.position,'company_id',p.company_id,
   'plant_location',p.plant_location,'hourly_rate',p.hourly_rate,'legacy_inactive',p.legacy_inactive,'recorded_at',p.recorded_at,
   'work_started_at',p.work_started_at,'transferred_from_period_id',p.transferred_from_period_id) order by p.hire_date nulls first,p.id),'[]'::jsonb)
  into period_rows from public.employee_employment_periods p where p.employee_id=saved.employee_id
   and (p.hire_date is null or p.hire_date<=saved.pay_period_end)
   and (p.termination_date is null or p.termination_date>=saved.pay_period_start);
 -- An assignment record is not a tax/profile history. Expose a convenience
 -- candidate only when one known preexisting period covers the entire week.
 if jsonb_array_length(period_rows)=1 and (period_rows->0->>'hire_date')::date<=saved.pay_period_start
   and coalesce((period_rows->0->>'termination_date')::date,'infinity'::date)>=saved.pay_period_end
   and (period_rows->0->>'recorded_at')::timestamptz<=saved.created_at
   and period_rows->0->'legacy_inactive'='false'::jsonb then historical_identity:=period_rows->0; end if;

 return jsonb_build_object('check_id',saved.id,'employee_id',saved.employee_id,'period_start',saved.pay_period_start,'period_end',saved.pay_period_end,
  'as_of',saved.created_at,'pay_date',paid_day,'archive_pay_date',paid_day,'snapshot_pay_date',snapshot_day,'pay_date_source','archive','check',to_jsonb(saved),'work_logs',work_rows,
  'payments',payment_rows,'checks',check_rows,'employee',employee_identity,'employment_periods',period_rows,'historical_employee',historical_identity,
  'source','current_saved_program_records','original_snapshot',false);
end $$;

revoke all on function public.get_archived_check_reconstruction(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_archived_check_reconstruction(uuid) to authenticated;
comment on function public.get_archived_check_reconstruction(uuid) is 'Administrator-only read context for legacy paystub reconstruction. Current logs and payment ledger are evidence with timestamps, not claimed original copies; no financial writes or number allocation.';
notify pgrst,'reload schema';
commit;
