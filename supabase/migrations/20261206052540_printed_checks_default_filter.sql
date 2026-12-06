-- The Printed checks screen lists printed checks and attempted prints only.
-- Historical VOID/draft/reprint rows and their numbers remain intact and can
-- still be requested explicitly by history tools or checked by the details RPC.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create or replace function public.list_printed_checks(p_search text default '',p_status text default 'all',p_offset integer default 0,p_limit integer default 25) returns jsonb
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
   where ((p_status='all' and a.status in ('printed','printing')) or (p_status<>'all' and a.status=p_status))
    and (term='' or (numeric_search and a.check_number=searched_number) or (not numeric_search and strpos(lower(a.search_names),lower(term))>0))
 ), page as (
  select * from filtered order by created_at desc,check_number desc,archive_id offset p_offset limit p_limit
 ) select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page)-'search_names' order by created_at desc,check_number desc,archive_id) from page),'[]'::jsonb),
   'count',(select count(*) from filtered)) into result;
 return result;
end $$;

revoke all on function public.list_printed_checks(text,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.list_printed_checks(text,text,integer,integer) to authenticated;
notify pgrst,'reload schema';
commit;
