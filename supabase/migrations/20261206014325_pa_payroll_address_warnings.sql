-- Address verification remains available for tax review, but cannot hold payroll.
-- Keep address privacy, versioning and the existing immutable financial snapshots.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
drop trigger if exists guard_pa_address_snapshot on public.employee_payments;
drop trigger if exists guard_pa_address_snapshot on public.payroll_checks;
drop function if exists public.guard_pa_address_snapshot();
notify pgrst, 'reload schema';
commit;
