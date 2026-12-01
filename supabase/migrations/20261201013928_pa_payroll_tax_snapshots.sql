-- Preserve the calculation used for PA payroll without recalculating history.
-- Existing nullable/legacy rows and NJ calculations keep their current behavior.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table public.employee_tax_profiles add column pa_tax_settings jsonb;
alter table public.employee_payments add column tax_snapshot jsonb;
alter table public.payroll_checks add column tax_snapshot jsonb;

alter table public.employee_tax_profiles add constraint employee_tax_profiles_pa_settings_object
  check (pa_tax_settings is null or jsonb_typeof(pa_tax_settings) = 'object');
alter table public.employee_payments add constraint employee_payments_tax_snapshot_object
  check (tax_snapshot is null or jsonb_typeof(tax_snapshot) = 'object');
alter table public.payroll_checks add constraint payroll_checks_tax_snapshot_object
  check (tax_snapshot is null or jsonb_typeof(tax_snapshot) = 'object');

-- The new column is NULL for all existing rows, so legacy/NJ duplicates are
-- unaffected. Concurrent new PA payments for one employee/period must not win twice.
create unique index employee_payments_pa_period_unique
  on public.employee_payments(employee_id, period_start, period_end)
  where tax_snapshot->>'jurisdiction' = 'PA';

create function public.guard_pa_payroll_tax_snapshot() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  snapshot jsonb := new.tax_snapshot;
  row_data jsonb := to_jsonb(new);
  previous_data jsonb;
  locked_fields text[];
  finalized boolean;
  field text;
  column_name text;
  tax_line jsonb;
  tax_keys text[] := array[]::text[];
  taxes numeric := 0;
  deductions numeric := 0;
  reimbursement numeric := 0;
  payment_day date;
begin
  if tg_op = 'UPDATE' and old.tax_snapshot->>'jurisdiction' = 'PA' then
    previous_data := to_jsonb(old);
    if tg_table_name = 'employee_payments' then
      -- A payment row is already a posted payment; only nonfinancial metadata
      -- may change. The full snapshot remains the evidence used for reprints.
      finalized := true;
      locked_fields := array['id', 'employee_id', 'period_start', 'period_end', 'paid_at',
        'total_labor', 'employee_tax', 'employer_tax', 'rent', 'electric', 'water',
        'clean', 'transport', 'net_pay', 'tax_snapshot'];
    else
      -- printed_at has a default even on drafts; confirmed printing/status
      -- and voiding are the reliable finalization markers.
      finalized := old.status <> 'draft' or old.printed_confirmed_at is not null or old.voided_at is not null;
      locked_fields := array['id', 'employee_id', 'check_number', 'pay_period_start', 'pay_period_end',
        'regular_hours', 'overtime_hours', 'regular_labor', 'overtime_labor', 'gross_pay',
        'employee_tax', 'rent', 'electric', 'water', 'clean', 'transport', 'net_pay', 'tax_snapshot'];
      if finalized and new.status = 'draft' and new.printed_confirmed_at is null and new.voided_at is null then
        raise exception 'A finalized PA check cannot be returned to an editable draft' using errcode = '23514';
      end if;
    end if;
    if finalized and exists (
      select 1 from unnest(locked_fields) as fields(name)
      where previous_data->fields.name is distinct from row_data->fields.name
    ) then
      raise exception 'The saved PA tax snapshot and payroll amounts are immutable after payment or printing'
        using errcode = '23514';
    end if;
  end if;

  if snapshot is null or snapshot->>'jurisdiction' is distinct from 'PA' then
    return new;
  end if;
  if jsonb_typeof(snapshot) is distinct from 'object'
    or snapshot->'version' is distinct from '1'::jsonb
    or jsonb_typeof(snapshot->'taxMeta') is distinct from 'object'
    or snapshot#>'{taxMeta,isReady}' is distinct from 'true'::jsonb
    or jsonb_typeof(snapshot->'employeeTaxes') is distinct from 'array'
    or jsonb_typeof(snapshot->'deductions') is distinct from 'object' then
    raise exception 'A ready PA tax snapshot version 1 with tax lines and deductions is required' using errcode = '23514';
  end if;
  if jsonb_typeof(snapshot->'paymentDate') is distinct from 'string'
    or snapshot->>'paymentDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'PA tax snapshot paymentDate must be YYYY-MM-DD' using errcode = '23514';
  end if;
  begin
    payment_day := (snapshot->>'paymentDate')::date;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'PA tax snapshot paymentDate is invalid' using errcode = '23514';
  end;
  if tg_table_name = 'employee_payments'
    and payment_day is distinct from ((row_data->>'paid_at')::timestamptz at time zone 'America/New_York')::date then
    raise exception 'PA tax snapshot paymentDate does not match the payment date in New York' using errcode = '23514';
  end if;

  foreach field in array array['grossPay', 'totalEmployeeTaxes', 'netPay'] loop
    if jsonb_typeof(snapshot->field) is distinct from 'number' then
      raise exception 'PA tax snapshot % must be a number', field using errcode = '23514';
    end if;
    if (snapshot->>field)::numeric <> round((snapshot->>field)::numeric, 2) then
      raise exception 'PA tax snapshot % must be rounded to cents', field using errcode = '23514';
    end if;
  end loop;
  if snapshot ? 'reimbursements' then
    if jsonb_typeof(snapshot->'reimbursements') is distinct from 'number' then
      raise exception 'PA tax snapshot reimbursements must be a number' using errcode = '23514';
    end if;
    reimbursement := (snapshot->>'reimbursements')::numeric;
    if reimbursement <> round(reimbursement, 2) then
      raise exception 'PA tax snapshot reimbursements must be rounded to cents' using errcode = '23514';
    end if;
  end if;

  for tax_line in select value from jsonb_array_elements(snapshot->'employeeTaxes') loop
    if jsonb_typeof(tax_line) is distinct from 'object'
      or jsonb_typeof(tax_line->'key') is distinct from 'string' or nullif(btrim(tax_line->>'key'), '') is null
      or jsonb_typeof(tax_line->'label') is distinct from 'string' or nullif(btrim(tax_line->>'label'), '') is null
      or jsonb_typeof(tax_line->'amount') is distinct from 'number' then
      raise exception 'Each PA employee tax line requires a key, label and numeric amount' using errcode = '23514';
    end if;
    if (tax_line->>'key') = any(tax_keys) then
      raise exception 'PA employee tax line keys must be unique' using errcode = '23514';
    end if;
    tax_keys := array_append(tax_keys, tax_line->>'key');
    if (tax_line->>'amount')::numeric <> round((tax_line->>'amount')::numeric, 2) then
      raise exception 'PA employee tax line amounts must be rounded to cents' using errcode = '23514';
    end if;
    taxes := taxes + (tax_line->>'amount')::numeric;
  end loop;
  if taxes <> (snapshot->>'totalEmployeeTaxes')::numeric then
    raise exception 'PA employee tax lines do not match totalEmployeeTaxes' using errcode = '23514';
  end if;

  foreach field in array array['rent', 'electric', 'water', 'clean', 'transport', 'total'] loop
    if jsonb_typeof(snapshot->'deductions'->field) is distinct from 'number' then
      raise exception 'PA tax snapshot deduction % must be a number', field using errcode = '23514';
    end if;
    if (snapshot->'deductions'->>field)::numeric <> round((snapshot->'deductions'->>field)::numeric, 2) then
      raise exception 'PA tax snapshot deduction % must be rounded to cents', field using errcode = '23514';
    end if;
    if field <> 'total' then
      deductions := deductions + (snapshot->'deductions'->>field)::numeric;
      if (snapshot->'deductions'->>field)::numeric is distinct from coalesce((row_data->>field)::numeric, 0) then
        raise exception 'PA tax snapshot deduction % does not match the payroll row', field using errcode = '23514';
      end if;
    end if;
  end loop;
  if deductions <> (snapshot#>>'{deductions,total}')::numeric then
    raise exception 'PA deductions do not match the deduction total' using errcode = '23514';
  end if;
  if (snapshot->>'netPay')::numeric <>
    (snapshot->>'grossPay')::numeric - taxes - deductions + reimbursement then
    raise exception 'PA net pay does not equal gross pay minus taxes and deductions plus reimbursements' using errcode = '23514';
  end if;

  column_name := case when tg_table_name = 'employee_payments' then 'total_labor' else 'gross_pay' end;
  if (snapshot->>'grossPay')::numeric is distinct from coalesce((row_data->>column_name)::numeric, 0)
    or taxes is distinct from coalesce((row_data->>'employee_tax')::numeric, 0)
    or (snapshot->>'netPay')::numeric is distinct from coalesce((row_data->>'net_pay')::numeric, 0) then
    raise exception 'PA tax snapshot gross, tax or net totals do not match the payroll row' using errcode = '23514';
  end if;

  foreach field in array array['mainHours', 'overtimeHours', 'regularRate', 'overtimeRate', 'mainLabor', 'overtimeLabor'] loop
    if snapshot ? field then
      if jsonb_typeof(snapshot->field) is distinct from 'number' then
        raise exception 'PA tax snapshot % must be a number', field using errcode = '23514';
      end if;
      if tg_table_name = 'payroll_checks' and field not in ('regularRate', 'overtimeRate') then
        column_name := case field when 'mainHours' then 'regular_hours' when 'overtimeHours' then 'overtime_hours'
          when 'mainLabor' then 'regular_labor' when 'overtimeLabor' then 'overtime_labor' end;
        if (snapshot->>field)::numeric is distinct from coalesce((row_data->>column_name)::numeric, 0) then
          raise exception 'PA tax snapshot % does not match the check', field using errcode = '23514';
        end if;
      end if;
    end if;
  end loop;
  return new;
end $$;

revoke all on function public.guard_pa_payroll_tax_snapshot() from public, anon, authenticated, service_role;
create trigger guard_pa_payroll_tax_snapshot before insert or update on public.employee_payments
  for each row execute function public.guard_pa_payroll_tax_snapshot();
create trigger guard_pa_payroll_tax_snapshot before insert or update on public.payroll_checks
  for each row execute function public.guard_pa_payroll_tax_snapshot();

comment on column public.employee_tax_profiles.pa_tax_settings is
  'Optional PA residency/local withholding settings; incomplete settings may be saved before payroll is ready.';
comment on column public.employee_payments.tax_snapshot is
  'Tax calculation at payment time; PA version 1 snapshots and financial fields are immutable once saved.';
comment on column public.payroll_checks.tax_snapshot is
  'Tax calculation for this check; PA version 1 snapshots and financial fields are immutable after printing/payment/voiding.';

notify pgrst, 'reload schema';
commit;
