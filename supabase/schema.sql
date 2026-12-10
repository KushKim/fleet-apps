-- Fleet Ops database schema for Supabase
-- Run the whole file in Supabase Dashboard > SQL Editor.
-- This script can be re-run safely for an existing installation.

create extension if not exists pgcrypto;

-- User profile and role mapping. New Auth users become viewers by default.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '사용자',
  role text not null default 'viewer' check (role in ('admin', 'viewer')),
  created_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  client_name text not null default '',
  site_location text not null default '',
  start_date date not null,
  end_date date not null,
  staff_count integer not null default 0 check (staff_count >= 0),
  staff_names text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint projects_date_range_check check (end_date >= start_date)
);

create table if not exists public.vehicles (
  id uuid primary key default gen_random_uuid(),
  vehicle_name text not null check (length(trim(vehicle_name)) > 0),
  plate_number text not null check (length(trim(plate_number)) > 0),
  vehicle_type text not null default '',
  capacity integer check (capacity is null or capacity > 0),
  is_active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_vehicles (
  project_id uuid not null references public.projects(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete restrict,
  assigned_at timestamptz not null default now(),
  primary key (project_id, vehicle_id)
);

-- Employee directory and project-to-employee assignments.
create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  employee_name text not null check (length(trim(employee_name)) > 0),
  department text not null default '',
  notes text not null default '', -- legacy compatibility field; private notes are stored separately
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.employee_private_notes (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.project_staff (
  project_id uuid not null references public.projects(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete restrict,
  assigned_at timestamptz not null default now(),
  primary key (project_id, employee_id)
);

create unique index if not exists vehicles_plate_number_unique_ci
  on public.vehicles (lower(trim(plate_number)));

create index if not exists projects_start_date_idx on public.projects (start_date);
create index if not exists projects_end_date_idx on public.projects (end_date);
create index if not exists project_vehicles_vehicle_id_idx on public.project_vehicles (vehicle_id);
create index if not exists project_staff_employee_id_idx on public.project_staff (employee_id);
create index if not exists employees_active_name_idx on public.employees (is_active, employee_name);

-- Set updated_at on changes.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
before update on public.projects
for each row execute function public.set_updated_at();

drop trigger if exists vehicles_set_updated_at on public.vehicles;
create trigger vehicles_set_updated_at
before update on public.vehicles
for each row execute function public.set_updated_at();

drop trigger if exists employees_set_updated_at on public.employees;
create trigger employees_set_updated_at
before update on public.employees
for each row execute function public.set_updated_at();

drop trigger if exists employee_private_notes_set_updated_at on public.employee_private_notes;
create trigger employee_private_notes_set_updated_at
before update on public.employee_private_notes
for each row execute function public.set_updated_at();

-- Keep the old employees.notes column empty for compatibility with already deployed clients.
-- Actual private notes are stored in employee_private_notes and are readable by admins only.
create or replace function public.keep_employee_notes_private()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if nullif(pg_catalog.btrim(coalesce(new.notes, '')), '') is not null then
    insert into public.employee_private_notes (employee_id, notes)
    values (new.id, new.notes)
    on conflict (employee_id) do update
      set notes = excluded.notes,
          updated_at = now();
  end if;
  new.notes := '';
  return new;
end;
$$;
revoke all on function public.keep_employee_notes_private() from public, anon, authenticated;
drop trigger if exists employees_keep_private_notes on public.employees;
create trigger employees_keep_private_notes
before insert or update of notes on public.employees
for each row execute function public.keep_employee_notes_private();

-- Migrate any legacy employee notes when this schema is re-run on an existing DB.
insert into public.employee_private_notes (employee_id, notes)
select e.id, e.notes
from public.employees as e
where nullif(pg_catalog.btrim(coalesce(e.notes, '')), '') is not null
on conflict (employee_id) do update
  set notes = excluded.notes,
      updated_at = now();
update public.employees set notes = '' where notes <> '';

-- A secure role-check helper. SECURITY DEFINER avoids recursive RLS checks on profiles.
revoke all on function public.set_updated_at() from public, anon, authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as p
    where p.id = (select auth.uid())
      and p.role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Automatically create a viewer profile whenever an Auth user is created.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, role)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'display_name', ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      '사용자'
    ),
    'viewer'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created_fleet_ops on auth.users;
create trigger on_auth_user_created_fleet_ops
after insert on auth.users
for each row execute function public.handle_new_auth_user();

-- Row Level Security is mandatory because the app uses a browser-side publishable key.
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.vehicles enable row level security;
alter table public.project_vehicles enable row level security;
alter table public.employees enable row level security;
alter table public.employee_private_notes enable row level security;
alter table public.project_staff enable row level security;

-- Profiles: every signed-in user can read only their own role/profile.
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
on public.profiles for select to authenticated
using (id = (select auth.uid()));

-- Projects: authenticated users may read; only admins may write.
drop policy if exists "projects_select_authenticated" on public.projects;
create policy "projects_select_authenticated"
on public.projects for select to authenticated
using (true);

drop policy if exists "projects_admin_insert" on public.projects;
create policy "projects_admin_insert"
on public.projects for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "projects_admin_update" on public.projects;
create policy "projects_admin_update"
on public.projects for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "projects_admin_delete" on public.projects;
create policy "projects_admin_delete"
on public.projects for delete to authenticated
using ((select public.is_admin()));

-- Vehicles: authenticated users may read; only admins may write.
drop policy if exists "vehicles_select_authenticated" on public.vehicles;
create policy "vehicles_select_authenticated"
on public.vehicles for select to authenticated
using (true);

drop policy if exists "vehicles_admin_insert" on public.vehicles;
create policy "vehicles_admin_insert"
on public.vehicles for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "vehicles_admin_update" on public.vehicles;
create policy "vehicles_admin_update"
on public.vehicles for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "vehicles_admin_delete" on public.vehicles;
create policy "vehicles_admin_delete"
on public.vehicles for delete to authenticated
using ((select public.is_admin()));

-- Project/vehicle links: viewers can see allocations, admins can change them.
drop policy if exists "project_vehicles_select_authenticated" on public.project_vehicles;
create policy "project_vehicles_select_authenticated"
on public.project_vehicles for select to authenticated
using (true);

drop policy if exists "project_vehicles_admin_insert" on public.project_vehicles;
create policy "project_vehicles_admin_insert"
on public.project_vehicles for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "project_vehicles_admin_update" on public.project_vehicles;
create policy "project_vehicles_admin_update"
on public.project_vehicles for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "project_vehicles_admin_delete" on public.project_vehicles;
create policy "project_vehicles_admin_delete"
on public.project_vehicles for delete to authenticated
using ((select public.is_admin()));

-- Employees: admins can view the full directory. Viewers can only read employees
-- that are referenced by at least one project assignment.
drop policy if exists "employees_select_authenticated" on public.employees;
drop policy if exists "employees_select_assigned_or_admin" on public.employees;
create policy "employees_select_assigned_or_admin"
on public.employees for select to authenticated
using (
  (select public.is_admin())
  or exists (
    select 1
    from public.project_staff as ps
    where ps.employee_id = employees.id
  )
);

-- Employee private notes are visible and editable only to administrators.
drop policy if exists "employee_private_notes_admin_all" on public.employee_private_notes;
create policy "employee_private_notes_admin_all"
on public.employee_private_notes for all to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "employees_admin_insert" on public.employees;
create policy "employees_admin_insert"
on public.employees for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "employees_admin_update" on public.employees;
create policy "employees_admin_update"
on public.employees for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "employees_admin_delete" on public.employees;
create policy "employees_admin_delete"
on public.employees for delete to authenticated
using ((select public.is_admin()));

-- Project staff assignments: viewers may read; only admins may change assignments.
drop policy if exists "project_staff_select_authenticated" on public.project_staff;
create policy "project_staff_select_authenticated"
on public.project_staff for select to authenticated
using (true);

drop policy if exists "project_staff_admin_insert" on public.project_staff;
create policy "project_staff_admin_insert"
on public.project_staff for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "project_staff_admin_update" on public.project_staff;
create policy "project_staff_admin_update"
on public.project_staff for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "project_staff_admin_delete" on public.project_staff;
create policy "project_staff_admin_delete"
on public.project_staff for delete to authenticated
using ((select public.is_admin()));

-- Explicit least-privilege API grants. RLS still governs every row operation.
grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.vehicles to authenticated;
grant select, insert, update, delete on public.project_vehicles to authenticated;
grant select, insert, update, delete on public.employees to authenticated;
grant select, insert, update, delete on public.employee_private_notes to authenticated;
grant select, insert, update, delete on public.project_staff to authenticated;

-- Employee private notes are an admin-only table protected by RLS.
-- The legacy employees.notes column is kept empty by a trigger for compatibility.

-- Existing Auth users receive a viewer profile if no profile row exists.
-- Existing administrator rows are never overwritten.
insert into public.profiles (id, display_name, role)
select
  u.id,
  coalesce(
    nullif(u.raw_user_meta_data ->> 'display_name', ''),
    nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
    '사용자'
  ),
  'viewer'
from auth.users as u
where not exists (select 1 from public.profiles as p where p.id = u.id)
on conflict (id) do nothing;

-- Transactional project + vehicle + employee save with latest conflict validation.
create or replace function public.save_project_bundle(
  p_project_id uuid,
  p_project jsonb,
  p_vehicle_ids uuid[] default array[]::uuid[],
  p_employee_ids uuid[] default array[]::uuid[],
  p_confirmed_conflicts jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
  v_start_date date;
  v_end_date date;
  v_staff_count integer;
  v_conflicts jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자 권한이 필요합니다.' using errcode = '42501';
  end if;
  if p_project is null or jsonb_typeof(p_project) <> 'object' then
    raise exception '프로젝트 데이터 형식이 올바르지 않습니다.' using errcode = '22023';
  end if;
  if nullif(pg_catalog.btrim(coalesce(p_project ->> 'name', '')), '') is null then
    raise exception '프로젝트명을 입력하세요.' using errcode = '22023';
  end if;

  v_start_date := (p_project ->> 'start_date')::date;
  v_end_date := (p_project ->> 'end_date')::date;
  v_staff_count := coalesce(nullif(p_project ->> 'staff_count', '')::integer, 0);
  if v_start_date is null or v_end_date is null or v_end_date < v_start_date or v_staff_count < 0 then
    raise exception '프로젝트 기간 또는 실행 인원 값이 올바르지 않습니다.' using errcode = '22023';
  end if;

  -- Serialize this application's schedule writes to prevent simultaneous checks
  -- from both missing a newly-created employee/vehicle conflict.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('fleet_ops_schedule_v2', 0));

  if p_project_id is not null and not exists (
    select 1 from public.projects as p where p.id = p_project_id
  ) then
    raise exception '수정할 프로젝트를 찾을 수 없습니다.' using errcode = 'P0002';
  end if;

  if exists (
    select 1
    from unnest(coalesce(p_vehicle_ids, array[]::uuid[])) as chosen(id)
    left join public.vehicles as v on v.id = chosen.id
    where v.id is null
       or (not v.is_active and not exists (
         select 1 from public.project_vehicles as old
         where old.project_id = p_project_id and old.vehicle_id = chosen.id
       ))
  ) then
    raise exception '등록되지 않았거나 비활성 상태인 차량이 선택되었습니다.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from unnest(coalesce(p_employee_ids, array[]::uuid[])) as chosen(id)
    left join public.employees as e on e.id = chosen.id
    where e.id is null
       or (not e.is_active and not exists (
         select 1 from public.project_staff as old
         where old.project_id = p_project_id and old.employee_id = chosen.id
       ))
  ) then
    raise exception '등록되지 않았거나 비활성 상태인 직원이 선택되었습니다.' using errcode = '22023';
  end if;

  select coalesce(
    jsonb_agg(
      c.conflict
      order by c.kind, c.resource_name, c.project_name, c.project_id
    ),
    '[]'::jsonb
  )
  into v_conflicts
  from (
    select
      jsonb_build_object(
        'kind', 'employee',
        'resource_id', e.id::text,
        'resource_name', e.employee_name,
        'project_id', p.id::text,
        'project_name', p.name,
        'start_date', p.start_date::text,
        'end_date', p.end_date::text
      ) as conflict,
      'employee'::text as kind,
      e.employee_name as resource_name,
      p.name as project_name,
      p.id::text as project_id
    from public.project_staff as ps
    join public.employees as e on e.id = ps.employee_id
    join public.projects as p on p.id = ps.project_id
    where ps.employee_id = any(coalesce(p_employee_ids, array[]::uuid[]))
      and p.id is distinct from p_project_id
      and p.start_date <= v_end_date
      and p.end_date >= v_start_date

    union all

    select
      jsonb_build_object(
        'kind', 'vehicle',
        'resource_id', v.id::text,
        'resource_name', v.vehicle_name || ' (' || v.plate_number || ')',
        'project_id', p.id::text,
        'project_name', p.name,
        'start_date', p.start_date::text,
        'end_date', p.end_date::text
      ) as conflict,
      'vehicle'::text as kind,
      v.vehicle_name as resource_name,
      p.name as project_name,
      p.id::text as project_id
    from public.project_vehicles as pv
    join public.vehicles as v on v.id = pv.vehicle_id
    join public.projects as p on p.id = pv.project_id
    where pv.vehicle_id = any(coalesce(p_vehicle_ids, array[]::uuid[]))
      and p.id is distinct from p_project_id
      and p.start_date <= v_end_date
      and p.end_date >= v_start_date
  ) as c;

  -- The client must confirm the exact current conflict set. If it changed after
  -- the dialog was shown, return the new set instead of silently saving it.
  if jsonb_array_length(v_conflicts) > 0
     and v_conflicts <> coalesce(p_confirmed_conflicts, '[]'::jsonb) then
    return jsonb_build_object(
      'saved', false,
      'confirmation_required', true,
      'changed', jsonb_array_length(coalesce(p_confirmed_conflicts, '[]'::jsonb)) > 0,
      'conflicts', v_conflicts
    );
  end if;

  if p_project_id is null then
    insert into public.projects (
      name, client_name, site_location, start_date, end_date,
      staff_count, staff_names, notes
    ) values (
      pg_catalog.btrim(p_project ->> 'name'),
      coalesce(p_project ->> 'client_name', ''),
      coalesce(p_project ->> 'site_location', ''),
      v_start_date,
      v_end_date,
      v_staff_count,
      coalesce(p_project ->> 'staff_names', ''),
      coalesce(p_project ->> 'notes', '')
    ) returning id into v_project_id;
  else
    update public.projects
    set
      name = pg_catalog.btrim(p_project ->> 'name'),
      client_name = coalesce(p_project ->> 'client_name', ''),
      site_location = coalesce(p_project ->> 'site_location', ''),
      start_date = v_start_date,
      end_date = v_end_date,
      staff_count = v_staff_count,
      staff_names = coalesce(p_project ->> 'staff_names', ''),
      notes = coalesce(p_project ->> 'notes', '')
    where id = p_project_id
    returning id into v_project_id;
  end if;

  delete from public.project_vehicles where project_id = v_project_id;
  insert into public.project_vehicles (project_id, vehicle_id)
  select v_project_id, chosen.id
  from (
    select distinct id
    from unnest(coalesce(p_vehicle_ids, array[]::uuid[])) as ids(id)
  ) as chosen;

  delete from public.project_staff where project_id = v_project_id;
  insert into public.project_staff (project_id, employee_id)
  select v_project_id, chosen.id
  from (
    select distinct id
    from unnest(coalesce(p_employee_ids, array[]::uuid[])) as ids(id)
  ) as chosen;

  return jsonb_build_object('saved', true, 'project_id', v_project_id);
end;
$$;

revoke all on function public.save_project_bundle(uuid, jsonb, uuid[], uuid[], jsonb) from public, anon;
grant execute on function public.save_project_bundle(uuid, jsonb, uuid[], uuid[], jsonb) to authenticated;

-- Employee and private-note changes are atomic and admin-only.
create or replace function public.save_employee_bundle(
  p_employee_id uuid,
  p_employee jsonb,
  p_notes text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_employee_id uuid;
  v_name text;
  v_department text;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception '관리자 권한이 필요합니다.' using errcode = '42501';
  end if;
  if p_employee is null or jsonb_typeof(p_employee) <> 'object' then
    raise exception '직원 데이터 형식이 올바르지 않습니다.' using errcode = '22023';
  end if;
  v_name := pg_catalog.btrim(coalesce(p_employee ->> 'employee_name', ''));
  v_department := coalesce(p_employee ->> 'department', '');
  if v_name = '' then
    raise exception '직원 이름을 입력하세요.' using errcode = '22023';
  end if;

  if p_employee_id is null then
    insert into public.employees (employee_name, department, is_active)
    values (v_name, v_department, true)
    returning id into v_employee_id;
  else
    update public.employees
    set employee_name = v_name,
        department = v_department
    where id = p_employee_id
    returning id into v_employee_id;
    if v_employee_id is null then
      raise exception '수정할 직원을 찾을 수 없습니다.' using errcode = 'P0002';
    end if;
  end if;

  insert into public.employee_private_notes (employee_id, notes)
  values (v_employee_id, coalesce(p_notes, ''))
  on conflict (employee_id) do update
    set notes = excluded.notes,
        updated_at = now();

  return v_employee_id;
end;
$$;

revoke all on function public.save_employee_bundle(uuid, jsonb, text) from public, anon;
grant execute on function public.save_employee_bundle(uuid, jsonb, text) to authenticated;

-- Do not grant any table access to anon. Users must sign in before seeing company data.
revoke all on public.profiles, public.projects, public.vehicles, public.project_vehicles,
  public.employees, public.employee_private_notes, public.project_staff from anon;
