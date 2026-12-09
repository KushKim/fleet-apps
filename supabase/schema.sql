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
  notes text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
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

-- Employees: every signed-in user can view the directory; only admins can edit it.
drop policy if exists "employees_select_authenticated" on public.employees;
create policy "employees_select_authenticated"
on public.employees for select to authenticated
using (true);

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
grant select, insert, update, delete on public.project_staff to authenticated;

-- Do not grant any table access to anon. Users must sign in before seeing company data.
revoke all on public.profiles, public.projects, public.vehicles, public.project_vehicles, public.employees, public.project_staff from anon;
