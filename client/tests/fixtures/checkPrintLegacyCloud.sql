-- Exact read-only Cloud function definitions captured 2026-12-11 before cutover.
-- They exercise revocation/trigger protection against stale production clients.
-- create_payroll_check(uuid,date,date,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) md5 b550a71e9c74560d99277fd8eb699869
CREATE OR REPLACE FUNCTION public.create_payroll_check(p_employee_id uuid, p_pay_period_start date, p_pay_period_end date, p_regular_hours numeric, p_overtime_hours numeric, p_regular_labor numeric, p_overtime_labor numeric, p_gross_pay numeric, p_employee_tax numeric, p_rent numeric, p_electric numeric, p_water numeric, p_clean numeric, p_transport numeric, p_net_pay numeric)
 RETURNS payroll_checks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_check public.payroll_checks;
  v_check_number integer;
begin
  v_check_number := public.next_payroll_check_number();

  insert into public.payroll_checks (
    check_number,
    employee_id,
    pay_period_start,
    pay_period_end,
    regular_hours,
    overtime_hours,
    regular_labor,
    overtime_labor,
    gross_pay,
    employee_tax,
    rent,
    electric,
    water,
    clean,
    transport,
    net_pay,
    status,
    created_at
  )
  values (
    v_check_number,
    p_employee_id,
    p_pay_period_start,
    p_pay_period_end,
    coalesce(p_regular_hours, 0),
    coalesce(p_overtime_hours, 0),
    coalesce(p_regular_labor, 0),
    coalesce(p_overtime_labor, 0),
    coalesce(p_gross_pay, 0),
    coalesce(p_employee_tax, 0),
    coalesce(p_rent, 0),
    coalesce(p_electric, 0),
    coalesce(p_water, 0),
    coalesce(p_clean, 0),
    coalesce(p_transport, 0),
    coalesce(p_net_pay, 0),
    'draft',
    now()
  )
  returning * into v_check;

  update public.employees
  set
    last_check_number = v_check.check_number,
    last_payment_date = current_date,
    last_payment_amount = v_check.net_pay
  where id = p_employee_id;

  return v_check;
end;
$function$;

-- mark_payroll_check_printed(uuid) md5 d47407ba81bf8ce35af24a6d27d1623a
CREATE OR REPLACE FUNCTION public.mark_payroll_check_printed(p_check_id uuid)
 RETURNS payroll_checks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_check public.payroll_checks;
begin
  update public.payroll_checks
  set
    status = 'printed',
    printed_confirmed_at = now()
  where id = p_check_id
  returning * into v_check;

  return v_check;
end;
$function$;

-- void_payroll_check(uuid) md5 ad1695228eab377c14cc8f8705ebd839
CREATE OR REPLACE FUNCTION public.void_payroll_check(p_check_id uuid)
 RETURNS payroll_checks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_check public.payroll_checks;
begin
  update public.payroll_checks
  set
    status = 'void',
    voided_at = now()
  where id = p_check_id
    and status = 'draft'
  returning * into v_check;

  return v_check;
end;
$function$;
