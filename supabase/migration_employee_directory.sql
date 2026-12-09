-- Fleet Ops employee directory migration.
-- Run once in Supabase Dashboard > SQL Editor for an existing Fleet Ops database.
-- Safe to re-run: tables, indexes, and policies are created/replaced idempotently.

create extension if not exists pgcrypto;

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

create index if not exists project_staff_employee_id_idx on public.project_staff (employee_id);
create index if not exists employees_active_name_idx on public.employees (is_active, employee_name);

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
revoke all on function public.set_updated_at() from public, anon, authenticated;

drop trigger if exists employees_set_updated_at on public.employees;
create trigger employees_set_updated_at
before update on public.employees
for each row execute function public.set_updated_at();

alter table public.employees enable row level security;
alter table public.project_staff enable row level security;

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

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.employees to authenticated;
grant select, insert, update, delete on public.project_staff to authenticated;
revoke all on public.employees, public.project_staff from anon;
