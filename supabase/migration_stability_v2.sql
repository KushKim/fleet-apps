-- Fleet Ops stability v2 migration.
-- Run this complete file once in Supabase Dashboard > SQL Editor.
-- Safe to re-run. Existing administrator roles are preserved.

create extension if not exists pgcrypto;

-- 1) Backfill profiles for Auth users created before the profile trigger existed.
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

-- 2) Split private employee notes from the employee directory.
create table if not exists public.employee_private_notes (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

-- Copy legacy notes before installing the compatibility trigger.
insert into public.employee_private_notes (employee_id, notes)
select e.id, e.notes
from public.employees as e
where nullif(pg_catalog.btrim(coalesce(e.notes, '')), '') is not null
on conflict (employee_id) do update
  set notes = excluded.notes,
      updated_at = now();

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

-- Existing rows no longer expose memo text through employees.notes.
update public.employees set notes = '' where notes <> '';

-- 3) Updated timestamp and RLS for the admin-only notes table.
drop trigger if exists employee_private_notes_set_updated_at on public.employee_private_notes;
create trigger employee_private_notes_set_updated_at
before update on public.employee_private_notes
for each row execute function public.set_updated_at();

alter table public.employee_private_notes enable row level security;
drop policy if exists "employee_private_notes_admin_all" on public.employee_private_notes;
create policy "employee_private_notes_admin_all"
on public.employee_private_notes for all to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

-- 4) Viewers see only employees who appear in a project assignment.
-- Admins can see the complete directory.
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

-- 5) Keep the private notes table inaccessible to viewers through RLS.
grant select, insert, update, delete on public.employee_private_notes to authenticated;
revoke all on public.employee_private_notes from anon;

-- 6) Atomic project + vehicles + staff save with a current conflict check.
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
    jsonb_agg(c.conflict order by c.kind, c.resource_name, c.project_name, c.project_id),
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

-- 7) Atomic employee profile + private-note save.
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
