-- One administrator archive for issued checks and staged print attempts.
-- Existing financial rows/numbers are never recalculated or backfilled.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

alter table public.check_print_reservations add column confirmed_by uuid;
alter table public.check_print_reservations add column confirmed_at timestamptz;
comment on column public.check_print_reservations.confirmed_by is 'Administrator who explicitly confirmed the printed result; original created_by remains the preparer. Historical confirmations are not backfilled.';
comment on column public.check_print_reservations.confirmed_at is 'First successful explicit printed confirmation time. Historical confirmations are not backfilled.';

-- A caller-set GUC is insufficient: the privileged finalizer must also hold
-- an uncommitted confirming row assigned to the signed-in administrator.
create or replace function farmplast_check_print_private.internal_confirmation(p_request_id uuid) returns boolean
language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 select current_user=(select pg_catalog.pg_get_userbyid(c.relowner) from pg_catalog.pg_class c where c.oid='public.check_print_reservations'::regclass)
  and current_setting('farmplast.check_print_request',true)=p_request_id::text
  and coalesce(public.employee_archive_admin(),false)
  and exists(select 1 from public.check_print_reservations r where r.request_id=p_request_id and r.status='confirming'
    and (r.created_by=auth.uid() or r.confirmed_by=auth.uid()))
$$;

-- Both confirmation entry points share this one atomic financial writer.
-- It remains private; public wrappers decide whether owner-only or shared
-- administrator confirmation is authorized.
create function farmplast_check_print_private.finalize_print(p_request_id uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); saved public.check_print_reservations%rowtype;
 manual_row public.manual_checks%rowtype; result jsonb; component jsonb; claim_request uuid; employee_record public.employees%rowtype;
begin
 perform farmplast_check_print_private.lock_printing();
 select * into saved from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if saved.status='confirmed' then return saved.receipt; end if;
 if saved.status<>'printing' then raise exception 'Only a staged print can be confirmed. A canceled number cannot be reused by this request' using errcode='55000'; end if;
 if saved.kind='payroll' then
  for component in select item from jsonb_array_elements(saved.payload->'payments') item order by item->>'employee_id' loop
   select * into employee_record from public.employees where id=(component->>'employee_id')::uuid for share;
   if not found or employee_record.active is not true then raise exception 'This employee is not available for a new payroll check' using errcode='23514'; end if;
   select request_id into claim_request from farmplast_check_print_private.payroll_claims
    where employee_id=(component->>'employee_id')::uuid and period_start=(saved.payload->>'pay_period_start')::date and period_end=(saved.payload->>'pay_period_end')::date;
   if not found or claim_request<>p_request_id then raise exception 'The payroll print claim could not be verified' using errcode='23514'; end if;
  end loop;
 end if;
 update public.check_print_reservations set status='confirming',confirmed_by=actor,confirmed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request',p_request_id::text,true);
 if saved.kind='manual' then
  insert into public.manual_checks(request_id,check_number,payee,pay_date,amount_cents,memo,created_by)
   values(p_request_id,saved.check_number,saved.payload->>'payee',(saved.payload->>'pay_date')::date,(saved.payload->>'amount_cents')::bigint,saved.payload->>'memo',saved.created_by)
   returning * into manual_row;
  result:=jsonb_build_object('kind','manual','check',to_jsonb(manual_row),'payments','[]'::jsonb);
 else
  result:=farmplast_check_print_private.write_payroll(saved.check_number,saved.payload,true);
 end if;
 update public.check_print_reservations set status='confirmed',receipt=result,completed_at=now() where request_id=p_request_id;
 perform set_config('farmplast.check_print_request','',true);
 return result;
end $$;

create or replace function public.confirm_check_printed(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor uuid:=farmplast_check_print_private.require_admin(); owner_id uuid;
begin
 perform farmplast_check_print_private.lock_printing();
 select created_by into owner_id from public.check_print_reservations where request_id=p_request_id for update;
 if not found then raise exception 'The check reservation was not found' using errcode='P0002'; end if;
 if owner_id<>actor then raise exception 'This check reservation belongs to another user' using errcode='42501'; end if;
 return farmplast_check_print_private.finalize_print(p_request_id);
end $$;

create function public.confirm_archived_check_printed(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform farmplast_check_print_private.require_admin();
 return farmplast_check_print_private.finalize_print(p_request_id);
end $$;

-- Compact rows are assembled privately so list and details use precisely the
-- same identity/status/date rules. Underlying owner-only reservation RLS stays.
create function farmplast_check_print_private.archive_rows() returns table(
 archive_id text,kind text,source text,check_id uuid,request_id uuid,check_number integer,
 payee text,company text,pay_date date,period_start date,period_end date,amount numeric,
 created_at timestamptz,status text,can_confirm boolean,created_by uuid,confirmed_by uuid,confirmed_at timestamptz,search_names text
)
language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 with issued_payroll as (
  select p.*,r.request_id as print_request_id,r.created_by as preparer,r.confirmed_by,r.confirmed_at,r.payload,
   coalesce(case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
     case when r.payload#>>'{display,row,employee,employer_form}'='Other' then nullif(r.payload#>>'{display,row,employee,company_name}','') end,
     nullif(r.payload#>>'{display,row,fullName}',''),
     case when e.employer_form='Other' then coalesce(nullif(c.company_name,''),nullif(e.company_name,'')) end,
     nullif(btrim(concat_ws(' ',e.first_name,e.last_name)),''),'Unknown payee') as archived_payee,
   coalesce(nullif(r.payload#>>'{display,row,employee,company_name}',''),
     case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
     nullif(c.company_name,''),nullif(e.company_name,''),'') as archived_company,
   btrim(concat_ws(' ',e.first_name,e.last_name)) as employee_name,
   coalesce((r.payload->>'pay_date')::date,
    case when p.status='printed' and p.voided_at is null then (select (ep.paid_at at time zone 'America/New_York')::date from public.employee_payments ep
     where ep.employee_id=p.employee_id and ep.period_start=p.pay_period_start and ep.period_end=p.pay_period_end
      and ep.total_labor=p.gross_pay and ep.employee_tax=p.employee_tax and ep.net_pay=p.net_pay
      and ep.rent=p.rent and ep.electric=p.electric and ep.water=p.water and ep.clean=p.clean and ep.transport=p.transport
     order by ep.paid_at desc,ep.created_at desc,ep.id limit 1) end,
    (p.printed_at at time zone 'America/New_York')::date,(p.created_at at time zone 'America/New_York')::date) as archived_date
  from public.payroll_checks p
  left join public.employees e on e.id=p.employee_id
  left join public.employee_companies c on c.id=e.company_id
  left join public.check_print_reservations r on r.kind='payroll' and r.status='confirmed' and r.check_number=p.check_number and r.receipt#>>'{check,id}'=p.id::text
 ), combined as (
  select 'payroll:'||p.id::text as archive_id,'payroll'::text as kind,'issued'::text as source,p.id as check_id,p.print_request_id as request_id,p.check_number,
   p.archived_payee as payee,p.archived_company as company,p.archived_date as pay_date,p.pay_period_start as period_start,p.pay_period_end as period_end,p.net_pay as amount,
   p.created_at,case when p.voided_at is not null then 'void' else p.status end as status,false as can_confirm,p.preparer as created_by,p.confirmed_by,p.confirmed_at,
   concat_ws(' ',p.archived_payee,p.archived_company,p.employee_name,p.payload#>>'{display,row,fullName}',
    p.payload#>>'{display,row,employee,first_name}',p.payload#>>'{display,row,employee,last_name}',
    (select string_agg(concat_ws(' ',item->>'fullName',item#>>'{employee,first_name}',item#>>'{employee,last_name}'),' ')
     from jsonb_array_elements(case when jsonb_typeof(p.payload#>'{display,row,grouped_items}')='array' then p.payload#>'{display,row,grouped_items}' else '[]'::jsonb end) item)) as search_names
  from issued_payroll p
  union all
  select 'manual:'||m.id::text,'manual','issued',m.id,m.request_id,m.check_number,m.payee,''::text,m.pay_date,null::date,null::date,m.amount_cents::numeric/100,
   m.created_at,case when v.manual_check_id is not null then 'void' else 'printed' end,false,m.created_by,r.confirmed_by,r.confirmed_at,m.payee
  from public.manual_checks m left join public.manual_check_voids v on v.manual_check_id=m.id
   left join public.check_print_reservations r on r.request_id=m.request_id and r.kind='manual' and r.status='confirmed'
  union all
  select 'reservation:'||r.request_id::text,r.kind,'reservation',null::uuid,r.request_id,r.check_number,
   case when r.kind='manual' then r.payload->>'payee' else coalesce(
    case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
    case when r.payload#>>'{display,row,employee,employer_form}'='Other' then nullif(r.payload#>>'{display,row,employee,company_name}','') end,
    nullif(r.payload#>>'{display,row,fullName}',''),
    nullif(btrim(concat_ws(' ',r.payload#>>'{display,row,employee,first_name}',r.payload#>>'{display,row,employee,last_name}')),''),
    nullif(btrim(concat_ws(' ',e.first_name,e.last_name)),''),'Unknown payee') end,
   case when r.kind='manual' then '' else coalesce(nullif(r.payload#>>'{display,row,employee,company_name}',''),
    case when r.payload#>>'{display,row,grouped_company}'='true' then nullif(r.payload#>>'{display,row,fullName}','') end,
    nullif(c.company_name,''),nullif(e.company_name,''),'') end,
   (r.payload->>'pay_date')::date,(r.payload->>'pay_period_start')::date,(r.payload->>'pay_period_end')::date,
   case when r.kind='manual' then (r.payload->>'amount_cents')::numeric/100 else (r.payload->>'net_pay')::numeric end,
   r.created_at,'printing',true,r.created_by,null::uuid,null::timestamptz,
   concat_ws(' ',r.payload->>'payee',r.payload#>>'{display,row,fullName}',r.payload#>>'{display,row,employee,company_name}',
    r.payload#>>'{display,row,employee,first_name}',r.payload#>>'{display,row,employee,last_name}',e.first_name,e.last_name,c.company_name,e.company_name,
    (select string_agg(concat_ws(' ',item->>'fullName',item#>>'{employee,first_name}',item#>>'{employee,last_name}'),' ')
     from jsonb_array_elements(case when jsonb_typeof(r.payload#>'{display,row,grouped_items}')='array' then r.payload#>'{display,row,grouped_items}' else '[]'::jsonb end) item))
  from public.check_print_reservations r
   left join public.employees e on e.id::text=r.payload->>'employee_id'
   left join public.employee_companies c on c.id=e.company_id
  where r.status='printing'
 ) select * from combined
$$;

create function public.list_printed_checks(p_search text default '',p_status text default 'all',p_offset integer default 0,p_limit integer default 25) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare term text:=btrim(coalesce(p_search,'')); searched_number integer; numeric_search boolean; result jsonb;
begin
 perform farmplast_check_print_private.require_admin();
 if p_status is null or p_status not in ('all','printing','printed','draft','void','reprint') or p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 100 or length(term)>200 then
  raise exception 'Choose a valid check archive search and page' using errcode='22023';
 end if;
 numeric_search:=term ~ '^#?[0-9]+$';
 if numeric_search then
  if replace(term,'#','')::numeric not between 1 and 2147483647 then return jsonb_build_object('rows','[]'::jsonb,'count',0); end if;
  searched_number:=replace(term,'#','')::integer;
 end if;
 with filtered as materialized (
  select * from farmplast_check_print_private.archive_rows() a
   where (p_status='all' or a.status=p_status)
    and (term='' or (numeric_search and a.check_number=searched_number) or (not numeric_search and strpos(lower(a.search_names),lower(term))>0))
 ), page as (
  select * from filtered order by created_at desc,check_number desc,archive_id offset p_offset limit p_limit
 ) select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page)-'search_names' order by created_at desc,check_number desc,archive_id) from page),'[]'::jsonb),
   'count',(select count(*) from filtered)) into result;
 return result;
end $$;

create function public.get_printed_check_details(p_archive_id text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare selected record; saved_check jsonb; saved_reservation public.check_print_reservations%rowtype;
 employee_record jsonb; payment_rows jsonb:='[]'; requested uuid; entry_type text; actual_id text:=p_archive_id;
begin
 perform farmplast_check_print_private.require_admin();
 if p_archive_id is null or p_archive_id !~ '^(payroll|manual|reservation):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
  raise exception 'Select a saved or staged check' using errcode='22023';
 end if;
 entry_type:=split_part(p_archive_id,':',1); requested:=split_part(p_archive_id,':',2)::uuid;
 if entry_type='reservation' then
  select * into saved_reservation from public.check_print_reservations where request_id=requested;
  if not found then raise exception 'The check print was not found' using errcode='P0002'; end if;
  if saved_reservation.status='confirmed' then actual_id:=saved_reservation.kind||':'||(saved_reservation.receipt#>>'{check,id}');
  elsif saved_reservation.status<>'printing' then raise exception 'This print was canceled or was never staged; it cannot be confirmed' using errcode='55000'; end if;
 end if;
 select * into selected from farmplast_check_print_private.archive_rows() where archive_id=actual_id;
 if not found then raise exception 'The saved or staged check was not found' using errcode='P0002'; end if;
 if selected.request_id is not null then select * into saved_reservation from public.check_print_reservations where request_id=selected.request_id; end if;
 if selected.source='issued' and selected.kind='manual' then
  select to_jsonb(m)||jsonb_build_object('void_record',coalesce((select jsonb_agg(to_jsonb(v)) from public.manual_check_voids v where v.manual_check_id=m.id),'[]'::jsonb))
   into saved_check from public.manual_checks m where m.id=selected.check_id;
 elsif selected.source='issued' then
  select to_jsonb(p) into saved_check from public.payroll_checks p where p.id=selected.check_id;
 end if;
 if selected.kind='payroll' then
  select jsonb_build_object('id',e.id,'first_name',e.first_name,'last_name',e.last_name,'employee_number',e.employee_number,'pay_type',e.pay_type,
   'employer_form',e.employer_form,'company_id',e.company_id,'company_name',coalesce(c.company_name,e.company_name)) into employee_record
   from public.employees e left join public.employee_companies c on c.id=e.company_id
   where e.id::text=coalesce(saved_check->>'employee_id',saved_reservation.payload->>'employee_id');
  if saved_check is not null then
   if saved_reservation.status='confirmed' then
    select coalesce(jsonb_agg(to_jsonb(ep) order by ep.employee_id,ep.id),'[]'::jsonb) into payment_rows from public.employee_payments ep
     where ep.id::text in (select item->>'id' from jsonb_array_elements(saved_reservation.receipt->'payments') item);
   else
    select coalesce(jsonb_agg(to_jsonb(ep)),'[]'::jsonb) into payment_rows from (
     select p.* from public.employee_payments p where p.employee_id::text=saved_check->>'employee_id'
      and p.period_start=selected.period_start and p.period_end=selected.period_end
      and p.total_labor=(saved_check->>'gross_pay')::numeric and p.employee_tax=(saved_check->>'employee_tax')::numeric and p.net_pay=(saved_check->>'net_pay')::numeric
      and p.rent=(saved_check->>'rent')::numeric and p.electric=(saved_check->>'electric')::numeric and p.water=(saved_check->>'water')::numeric
      and p.clean=(saved_check->>'clean')::numeric and p.transport=(saved_check->>'transport')::numeric
     order by p.paid_at desc,p.created_at desc,p.id limit 1) ep;
   end if;
  end if;
 end if;
 return jsonb_build_object('row',to_jsonb(selected)-'search_names','check',saved_check,
  'reservation',case when saved_reservation.request_id is null then null else to_jsonb(saved_reservation) end,'employee',employee_record,'payments',payment_rows);
end $$;

revoke all on all functions in schema farmplast_check_print_private from public,anon,authenticated,service_role;
revoke all on function public.confirm_check_printed(uuid),public.confirm_archived_check_printed(uuid),public.list_printed_checks(text,text,integer,integer),public.get_printed_check_details(text) from public,anon,authenticated,service_role;
grant execute on function public.confirm_check_printed(uuid),public.confirm_archived_check_printed(uuid),public.list_printed_checks(text,text,integer,integer),public.get_printed_check_details(text) to authenticated;
notify pgrst,'reload schema';
commit;
