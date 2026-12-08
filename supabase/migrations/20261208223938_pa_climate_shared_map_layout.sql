begin;

-- One plant layout is shared by every browser, including public monitoring viewers.
create table public.pa_climate_map_layout (
  id text primary key default 'pa' check (id = 'pa'),
  positions jsonb not null default '{}'::jsonb,
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);

create function public.validate_pa_climate_map_layout() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  point record;
  point_count integer := 0;
begin
  if jsonb_typeof(new.positions) is distinct from 'object' then
    raise exception 'Map positions must be an object' using errcode = '22023';
  end if;

  for point in select key, value from jsonb_each(new.positions) loop
    point_count := point_count + 1;
    if point_count > 128 or point.key !~ '^[A-Za-z0-9_-]{1,64}$' then
      raise exception 'Invalid map zone identity or too many zones' using errcode = '22023';
    end if;
    if jsonb_typeof(point.value) is distinct from 'object'
      or jsonb_typeof(point.value -> 'x') is distinct from 'number'
      or jsonb_typeof(point.value -> 'y') is distinct from 'number'
      or point.value - array['x', 'y'] <> '{}'::jsonb then
      raise exception 'Map coordinates must contain numeric x and y' using errcode = '22023';
    end if;
    if (point.value ->> 'x')::numeric not between 7 and 93
      or (point.value ->> 'y')::numeric not between 7 and 93 then
      raise exception 'Map coordinates must be between 7 and 93' using errcode = '22023';
    end if;
  end loop;

  new.revision := case when tg_op = 'UPDATE' then old.revision + 1 else 0 end;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.validate_pa_climate_map_layout() from public, anon, authenticated;

create trigger validate_pa_climate_map_layout
before insert or update on public.pa_climate_map_layout
for each row execute function public.validate_pa_climate_map_layout();

insert into public.pa_climate_map_layout (id) values ('pa');

alter table public.pa_climate_map_layout enable row level security;
revoke all on public.pa_climate_map_layout from public, anon, authenticated;
grant select on public.pa_climate_map_layout to anon, authenticated;
grant update (positions) on public.pa_climate_map_layout to authenticated;

create policy pa_climate_map_public_read on public.pa_climate_map_layout
for select to anon, authenticated using (true);

-- Use the caller's own trusted profile. Do not authorize from editable JWT metadata.
create policy pa_climate_map_admin_update on public.pa_climate_map_layout
for update to authenticated
using (exists (
  select 1 from public.profiles
  where id = (select auth.uid()) and role = 'admin'
))
with check (exists (
  select 1 from public.profiles
  where id = (select auth.uid()) and role = 'admin'
));

commit;
