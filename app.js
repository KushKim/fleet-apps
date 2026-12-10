/* Fleet Ops - static frontend for Supabase */
(() => {
  'use strict';

  const CONFIG = window.APP_CONFIG || {};
  const state = {
    supabase: null,
    user: null,
    profile: null,
    projects: [],
    vehicles: [],
    assignments: [],
    employees: [],
    staffAssignments: [],
    currentMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    selectedDate: dateKey(new Date()),
    currentView: 'calendar',
    search: '',
    busy: false
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function dateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function fromDateKey(value) {
    if (!value) return null;
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function addDays(date, count) {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    result.setDate(result.getDate() + count);
    return result;
  }

  function formatDate(value, options = {}) {
    const date = fromDateKey(value);
    if (!date) return '-';
    return new Intl.DateTimeFormat('ko-KR', {
      year: options.year ? 'numeric' : undefined,
      month: options.long ? 'long' : 'numeric',
      day: 'numeric',
      weekday: options.weekday ? 'short' : undefined
    }).format(date);
  }

  function formatPeriod(start, end) {
    if (!start) return '-';
    if (!end || start === end) return formatDate(start, { year: true });
    const a = fromDateKey(start);
    const b = fromDateKey(end);
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
      return `${a.getFullYear()}. ${a.getMonth() + 1}. ${a.getDate()}–${b.getDate()}`;
    }
    return `${formatDate(start, { year: true })} – ${formatDate(end, { year: true })}`;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function isAdmin() {
    return state.profile?.role === 'admin';
  }

  function notify(message, type = 'success') {
    const toast = document.createElement('div');
    toast.className = `toast ${type === 'error' ? 'error' : ''}`;
    toast.textContent = message;
    $('#toast-region').append(toast);
    window.setTimeout(() => toast.remove(), 4200);
  }

  function showLoginError(message) {
    $('#login-error').textContent = message || '';
  }

  function setBusy(button, busy, label = '저장 중...') {
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.textContent = label;
    } else {
      button.disabled = false;
      if (button.dataset.originalText) button.textContent = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  }

  function showModal(content, options = {}) {
    const root = $('#modal-root');
    const panel = $('#modal-panel');
    panel.classList.toggle('wide', Boolean(options.wide));
    $('#modal-content').innerHTML = content;
    root.hidden = false;
    document.body.style.overflow = 'hidden';
    const focusable = $('input:not([type="hidden"]), button, select, textarea', $('#modal-content'));
    if (focusable) window.setTimeout(() => focusable.focus(), 30);
  }

  function closeModal() {
    $('#modal-root').hidden = true;
    $('#modal-content').innerHTML = '';
    document.body.style.overflow = '';
  }

  function projectVehicles(projectId) {
    const assignedIds = state.assignments
      .filter(row => row.project_id === projectId)
      .map(row => row.vehicle_id);
    return state.vehicles.filter(vehicle => assignedIds.includes(vehicle.id));
  }

  function vehicleCount(projectId) {
    return state.assignments.filter(row => row.project_id === projectId).length;
  }

  function projectEmployees(projectId) {
    const ids = state.staffAssignments.filter(row => row.project_id === projectId).map(row => row.employee_id);
    return state.employees.filter(employee => ids.includes(employee.id));
  }

  function projectStaffCount(project) {
    const assigned = projectEmployees(project.id);
    return assigned.length || Number(project.staff_count || 0);
  }

  function projectStaffNames(project) {
    const assigned = projectEmployees(project.id).map(employee => employee.employee_name);
    return assigned.length ? assigned.join(', ') : (project.staff_names || '');
  }

  function projectStatus(project) {
    const today = dateKey(new Date());
    if (project.end_date < today) return { label: '종료', className: 'past' };
    if (project.start_date > today) return { label: '예정', className: 'upcoming' };
    return { label: '진행 중', className: 'active' };
  }

  function projectMatchesSearch(project, query) {
    if (!query) return true;
    const vehicleText = projectVehicles(project.id).map(v => `${v.vehicle_name} ${v.plate_number}`).join(' ');
    const staffText = projectEmployees(project.id).map(employee => `${employee.employee_name} ${employee.department || ''}`).join(' ');
    const haystack = [project.name, project.client_name, project.site_location, project.staff_names, staffText, vehicleText]
      .join(' ').toLocaleLowerCase();
    return haystack.includes(query.toLocaleLowerCase());
  }

  async function loadData() {
    if (!state.supabase || !state.user) return;

    // Core project/vehicle data is required to render the application.
    const [projectsResult, vehiclesResult, assignmentsResult] = await Promise.all([
      state.supabase.from('projects').select('*').order('start_date', { ascending: true }),
      state.supabase.from('vehicles').select('*').order('vehicle_name', { ascending: true }),
      state.supabase.from('project_vehicles').select('project_id, vehicle_id')
    ]);

    const coreError = projectsResult.error || vehiclesResult.error || assignmentsResult.error;
    if (coreError) {
      throw new Error(`프로젝트/차량 데이터 조회 실패: ${coreError.message || coreError.code || '알 수 없는 오류'}`);
    }

    state.projects = projectsResult.data || [];
    state.vehicles = vehiclesResult.data || [];
    state.assignments = assignmentsResult.data || [];

    // Viewers can only read employee records that are used by project assignments.
    // Private employee notes are fetched separately and only for administrators.
    const privateNotesRequest = isAdmin()
      ? state.supabase.from('employee_private_notes').select('employee_id, notes')
      : Promise.resolve({ data: [], error: null });
    const [employeesResult, staffAssignmentsResult, privateNotesResult] = await Promise.all([
      state.supabase
        .from('employees')
        .select('id, employee_name, department, is_active, created_at, updated_at')
        .order('employee_name', { ascending: true }),
      state.supabase.from('project_staff').select('project_id, employee_id'),
      privateNotesRequest
    ]);

    const employeeError = employeesResult.error || staffAssignmentsResult.error;
    if (employeeError) {
      state.employees = [];
      state.staffAssignments = [];
      const missingEmployeeTables = ['42P01', 'PGRST205'].includes(employeeError.code) ||
        /employees|project_staff|schema cache|does not exist/i.test(employeeError.message || '');
      if (missingEmployeeTables) {
        notify('직원 명단 DB가 아직 준비되지 않았습니다. Supabase SQL Editor에서 migration_stability_v2.sql을 실행하세요.', 'error');
      } else {
        console.error('Employee data could not be loaded:', employeeError);
        notify(`직원 데이터 조회 실패: ${employeeError.message || '권한 및 DB 설정을 확인하세요.'}`, 'error');
      }
    } else {
      const privateNotes = new Map((privateNotesResult.data || []).map(row => [row.employee_id, row.notes || '']));
      state.employees = (employeesResult.data || []).map(employee => ({
        ...employee,
        notes: isAdmin() ? (privateNotes.get(employee.id) || '') : ''
      }));
      state.staffAssignments = staffAssignmentsResult.data || [];
      if (isAdmin() && privateNotesResult.error) {
        console.error('Private employee notes could not be loaded:', privateNotesResult.error);
        notify(`직원 내부 메모를 불러오지 못했습니다: ${privateNotesResult.error.message}`, 'error');
      }
    }

    renderAll();
  }

  async function fetchProfile(user) {
    const fallbackName = String(
      user.user_metadata?.display_name ||
      user.email?.split('@')[0] ||
      '사용자'
    );

    // An Auth session is valid independently of the app's profile row.
    // If the profile is missing or temporarily unreadable, fail closed as viewer
    // rather than logging the person out or accidentally granting admin access.
    try {
      const { data, error } = await state.supabase
        .from('profiles')
        .select('id, display_name, role')
        .eq('id', user.id)
        .maybeSingle();

      if (error) {
        console.error('Profile query failed:', error);
        return {
          id: user.id,
          display_name: fallbackName,
          role: 'viewer',
          _warning: '계정 권한 정보를 확인하지 못해 읽기 전용 뷰어로 접속했습니다. profiles 테이블과 RLS 설정을 확인하세요.'
        };
      }

      if (!data) {
        return {
          id: user.id,
          display_name: fallbackName,
          role: 'viewer',
          _warning: '계정 프로필이 없어 읽기 전용 뷰어로 접속했습니다. Supabase SQL Editor에서 migration_stability_v2.sql을 실행하세요.'
        };
      }

      if (!['admin', 'viewer'].includes(data.role)) {
        return {
          id: user.id,
          display_name: data.display_name || fallbackName,
          role: 'viewer',
          _warning: '계정 권한 값이 올바르지 않아 읽기 전용 뷰어로 접속했습니다. profiles.role을 확인하세요.'
        };
      }

      return data;
    } catch (error) {
      console.error('Unexpected profile loading error:', error);
      return {
        id: user.id,
        display_name: fallbackName,
        role: 'viewer',
        _warning: '계정 권한 정보를 불러오지 못해 읽기 전용 뷰어로 접속했습니다.'
      };
    }
  }

  async function enterApp(user) {
    state.user = user;
    state.profile = await fetchProfile(user);

    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    const displayName = state.profile.display_name || user.email || '사용자';
    $('#sidebar-user-name').textContent = displayName;
    $('#sidebar-user-role').textContent = isAdmin() ? '관리자' : '뷰어';
    $('#user-avatar').textContent = displayName.trim().charAt(0).toUpperCase() || 'U';
    $('#role-chip').textContent = isAdmin() ? '관리자' : '뷰어';
    $('#role-chip').classList.toggle('admin', isAdmin());
    $$('[data-admin-only]').forEach(element => { element.hidden = !isAdmin(); });
    showLoginError('');
    if (state.profile._warning) notify(state.profile._warning, 'error');

    try {
      await loadData();
    } catch (error) {
      console.error('Application data loading failed:', error);
      notify(`로그인은 성공했지만 데이터를 불러오지 못했습니다: ${error.message || 'Supabase 테이블 및 RLS 설정을 확인하세요.'}`, 'error');
    }
    return true;
  }

  function leaveApp() {
    state.user = null;
    state.profile = null;
    state.projects = [];
    state.vehicles = [];
    state.assignments = [];
    state.employees = [];
    state.staffAssignments = [];
    closeModal();
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
    $('#login-password').value = '';
  }

  function renderAll() {
    renderTodayLabel();
    renderStats();
    renderCalendar();
    renderSelectedDay();
    renderProjectList();
    setView(state.currentView, false);
  }

  function renderTodayLabel() {
    $('#today-label').textContent = new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric', month: 'long', day: 'numeric', weekday: 'short'
    }).format(new Date());
  }

  function getMonthProjects() {
    const year = state.currentMonth.getFullYear();
    const month = state.currentMonth.getMonth();
    const monthStart = dateKey(new Date(year, month, 1));
    const monthEnd = dateKey(new Date(year, month + 1, 0));
    return state.projects.filter(project => project.start_date <= monthEnd && project.end_date >= monthStart);
  }

  function renderStats() {
    const projects = getMonthProjects();
    const vehicleIds = new Set();
    let people = 0;
    projects.forEach(project => {
      people += projectStaffCount(project);
      state.assignments.filter(a => a.project_id === project.id).forEach(a => vehicleIds.add(a.vehicle_id));
    });
    const activeFleet = state.vehicles.filter(v => v.is_active).length;
    $('#stat-projects').textContent = projects.length.toLocaleString('ko-KR');
    $('#stat-vehicles').textContent = vehicleIds.size.toLocaleString('ko-KR');
    $('#stat-people').textContent = people.toLocaleString('ko-KR');
    $('#stat-fleet').textContent = activeFleet.toLocaleString('ko-KR');
  }

  function projectsForDate(date) {
    return state.projects.filter(project => project.start_date <= date && project.end_date >= date)
      .filter(project => projectMatchesSearch(project, state.search))
      .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.name.localeCompare(b.name, 'ko'));
  }

  function renderCalendar() {
    const year = state.currentMonth.getFullYear();
    const month = state.currentMonth.getMonth();
    $('#calendar-month').textContent = `${year}년 ${month + 1}월`;
    const first = new Date(year, month, 1);
    const mondayOffset = (first.getDay() + 6) % 7;
    const gridStart = addDays(first, -mondayOffset);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = daysInMonth + mondayOffset <= 35 ? 35 : 42;
    const today = dateKey(new Date());
    let html = '';

    for (let i = 0; i < cells; i += 1) {
      const date = addDays(gridStart, i);
      const key = dateKey(date);
      const inMonth = date.getMonth() === month;
      const events = projectsForDate(key);
      const classes = ['calendar-cell'];
      if (!inMonth) classes.push('is-outside');
      if (key === today) classes.push('is-today');
      if (key === state.selectedDate) classes.push('is-selected');
      const dayClass = date.getDay() === 0 ? 'sunday' : '';
      const eventHtml = events.slice(0, 3).map(project => {
        const hasVehicle = vehicleCount(project.id) > 0;
        const title = `${project.name}${hasVehicle ? ` · 차량 ${vehicleCount(project.id)}` : ''}`;
        return `<button type="button" class="calendar-event ${hasVehicle ? 'has-vehicle' : ''}" data-project-id="${escapeHtml(project.id)}" title="${escapeHtml(title)}">${escapeHtml(project.name)}</button>`;
      }).join('');
      const more = events.length > 3 ? `<span class="more-events">+${events.length - 3}건 더보기</span>` : '';
      html += `<div class="calendar-cell ${classes.join(' ')}" data-date="${key}" role="button" tabindex="0" aria-label="${escapeHtml(formatDate(key, { year: true, weekday: true }))}, ${events.length}개 일정">
        <span class="day-number ${dayClass}">${date.getDate()}</span>
        <div class="day-events">${eventHtml}${more}</div>
      </div>`;
    }
    $('#calendar-grid').innerHTML = html;
  }

  function renderSelectedDay() {
    const date = state.selectedDate;
    $('#selected-date-title').textContent = formatDate(date, { year: true, weekday: true });
    const projects = projectsForDate(date);
    $('#selected-count').textContent = `${projects.length}건`;
    if (!projects.length) {
      $('#selected-day-projects').innerHTML = `<div class="empty-state compact-empty"><span class="empty-icon">▦</span><strong>등록된 일정이 없습니다.</strong><span>다른 날짜를 선택하거나 프로젝트를 등록하세요.</span></div>`;
      return;
    }
    $('#selected-day-projects').innerHTML = projects.map(project => {
      const vehicles = projectVehicles(project.id);
      const vehicleText = vehicles.length ? vehicles.map(v => v.vehicle_name).join(', ') : '차량 미배정';
      return `<article class="day-project-card" data-project-id="${escapeHtml(project.id)}" tabindex="0" role="button">
        <h4>${escapeHtml(project.name)}</h4>
        <p><span>⌖</span>${escapeHtml(project.site_location || '현장 위치 미입력')}</p>
        <p><span>♙</span>${projectStaffCount(project)}명${projectStaffNames(project) ? ` · ${escapeHtml(projectStaffNames(project))}` : ''}</p>
        <div class="day-card-badges"><span class="mini-badge ${vehicles.length ? 'vehicle' : ''}">${escapeHtml(vehicleText)}</span></div>
      </article>`;
    }).join('');
  }

  function setView(view, update = true) {
    state.currentView = view;
    $('#calendar-view').hidden = view !== 'calendar';
    $('#list-view').hidden = view !== 'list';
    $('#page-heading').textContent = view === 'calendar' ? '일정 캘린더' : '프로젝트 목록';
    $$('.nav-item[data-view]').forEach(button => button.classList.toggle('is-active', button.dataset.view === view));
    $$('.view-toggle button').forEach(button => button.classList.toggle('is-selected', button.dataset.view === view));
    if (update && view === 'list') renderProjectList();
  }

  function renderProjectList() {
    const query = ($('#list-search')?.value || '').trim();
    const period = $('#list-period')?.value || 'all';
    const today = dateKey(new Date());
    const projects = [...state.projects]
      .filter(project => projectMatchesSearch(project, query))
      .filter(project => {
        if (period === 'upcoming') return project.start_date > today;
        if (period === 'ongoing') return project.start_date <= today && project.end_date >= today;
        if (period === 'past') return project.end_date < today;
        return true;
      })
      .sort((a, b) => a.start_date.localeCompare(b.start_date));

    $('#project-table-body').innerHTML = projects.map(project => {
      const vehicles = projectVehicles(project.id);
      const tags = vehicles.length
        ? vehicles.map(v => `<span class="table-tag">${escapeHtml(v.vehicle_name)} · ${escapeHtml(v.plate_number)}</span>`).join('')
        : '<span class="table-tag none">미배정</span>';
      return `<tr data-project-id="${escapeHtml(project.id)}" tabindex="0">
        <td><div class="project-name-cell"><strong>${escapeHtml(project.name)}</strong><small>${escapeHtml(project.client_name || '발주처 미입력')}</small></div></td>
        <td>${escapeHtml(formatPeriod(project.start_date, project.end_date))}</td>
        <td><div class="project-sub-cell">${escapeHtml(project.site_location || '-')}</div></td>
        <td>${projectStaffCount(project)}명</td>
        <td><div class="table-vehicle-tags">${tags}</div></td>
        <td><button class="table-action" type="button" data-project-id="${escapeHtml(project.id)}" aria-label="프로젝트 상세 보기">›</button></td>
      </tr>`;
    }).join('');
    $('#list-empty').hidden = projects.length > 0;
  }

  function getProject(projectId) {
    return state.projects.find(project => project.id === projectId);
  }

  function openProjectDetail(projectId) {
    const project = getProject(projectId);
    if (!project) return;
    const status = projectStatus(project);
    const vehicles = projectVehicles(project.id);
    const vehicleHtml = vehicles.length
      ? vehicles.map(vehicle => `<span class="detail-vehicle-pill">▱ ${escapeHtml(vehicle.vehicle_name)} · ${escapeHtml(vehicle.plate_number)}</span>`).join('')
      : '<span class="muted-copy">배정된 차량이 없습니다.</span>';

    showModal(`<div class="modal-header"><div><p class="eyebrow">PROJECT DETAILS</p><h2>프로젝트 상세 정보</h2></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body">
        <div class="detail-title-row"><div><h2>${escapeHtml(project.name)}</h2><p class="detail-client">${escapeHtml(project.client_name || '발주처 미입력')}</p></div><span class="detail-status ${status.className}">${status.label}</span></div>
        <div class="detail-grid">
          <div class="detail-item"><small>현장 일정</small><strong>${escapeHtml(formatPeriod(project.start_date, project.end_date))}</strong></div>
          <div class="detail-item"><small>실행 인원</small><strong>${projectStaffCount(project)}명</strong></div>
          <div class="detail-item detail-wide"><small>현장 위치</small><strong>${escapeHtml(project.site_location || '미입력')}</strong></div>
          <div class="detail-item detail-wide"><small>실행 인원 명단</small><strong>${escapeHtml(projectStaffNames(project) || '명단 미입력')}</strong></div>
          <div class="detail-item detail-wide"><small>배정 차량 (${vehicles.length}대)</small><div class="detail-vehicles">${vehicleHtml}</div></div>
        </div>
        ${project.notes ? `<div class="detail-note"><strong>메모</strong><br>${escapeHtml(project.notes)}</div>` : ''}
      </div>
      <div class="modal-footer">${isAdmin() ? `<button type="button" id="delete-project-button" class="small-action danger">프로젝트 삭제</button>` : '<span class="muted-copy">조회 전용 권한</span>'}<div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>닫기</button>${isAdmin() ? '<button class="button button-primary" type="button" id="edit-project-button">수정하기</button>' : ''}</div></div>`);

    $('#edit-project-button')?.addEventListener('click', () => openProjectForm(project.id));
    $('#delete-project-button')?.addEventListener('click', async () => {
      if (!window.confirm(`'${project.name}' 프로젝트를 삭제할까요? 차량 배정 정보도 함께 삭제됩니다.`)) return;
      const { error } = await state.supabase.from('projects').delete().eq('id', project.id);
      if (error) return notify(`삭제 실패: ${error.message}`, 'error');
      closeModal();
      await loadData();
      notify('프로젝트가 삭제되었습니다.');
    });
  }

  function selectedVehicleIdsFromForm() {
    return $$('input[name="vehicle_ids"]:checked', $('#modal-content')).map(input => input.value);
  }

  function selectedEmployeeIdsFromForm() {
    return $$('input[name="employee_ids"]:checked', $('#modal-content')).map(input => input.value);
  }

  function openProjectForm(projectId = null, initialDate = null) {
    if (!isAdmin()) return notify('관리자 권한이 필요합니다.', 'error');
    const project = projectId ? getProject(projectId) : null;
    const assignedIds = project ? state.assignments.filter(a => a.project_id === project.id).map(a => a.vehicle_id) : [];
    const assignedEmployeeIds = project ? state.staffAssignments.filter(a => a.project_id === project.id).map(a => a.employee_id) : [];
    const startDate = project?.start_date || initialDate || state.selectedDate || dateKey(new Date());
    const endDate = project?.end_date || startDate;
    const vehicleOptions = state.vehicles
      .filter(vehicle => vehicle.is_active || assignedIds.includes(vehicle.id))
      .map(vehicle => `<label class="vehicle-check ${vehicle.is_active ? '' : 'inactive'}"><input type="checkbox" name="vehicle_ids" value="${escapeHtml(vehicle.id)}" ${assignedIds.includes(vehicle.id) ? 'checked' : ''}><span><strong>${escapeHtml(vehicle.vehicle_name)} · ${escapeHtml(vehicle.plate_number)}</strong><small>${escapeHtml(vehicle.vehicle_type || '차종 미입력')}${vehicle.capacity ? ` · ${vehicle.capacity}인승` : ''}${vehicle.is_active ? '' : ' · 비활성 차량'}</small></span></label>`).join('');
    const employeeOptions = state.employees
      .filter(employee => employee.is_active || assignedEmployeeIds.includes(employee.id))
      .map(employee => `<label class="vehicle-check employee-check ${employee.is_active ? '' : 'inactive'}"><input type="checkbox" name="employee_ids" value="${escapeHtml(employee.id)}" ${assignedEmployeeIds.includes(employee.id) ? 'checked' : ''}><span><strong>${escapeHtml(employee.employee_name)}</strong><small>${escapeHtml(employee.department || '소속 미입력')}${employee.is_active ? '' : ' · 비활성 직원'}</small></span></label>`).join('');

    showModal(`<form id="project-form">
      <div class="modal-header"><div><p class="eyebrow">PROJECT ${project ? 'EDIT' : 'REGISTRATION'}</p><h2 id="modal-title">${project ? '프로젝트 수정' : '새 프로젝트 등록'}</h2><p>프로젝트 기본 정보와 직원, 법인차량을 편성하세요.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="field full"><label for="project-name">프로젝트명 *</label><input id="project-name" name="name" maxlength="120" required placeholder="예: KDEX 2027 전시 운영" value="${escapeHtml(project?.name || '')}"></div>
          <div class="field"><label for="client-name">발주처</label><input id="client-name" name="client_name" maxlength="120" placeholder="발주처 / 고객사" value="${escapeHtml(project?.client_name || '')}"></div>
          <div class="field"><label for="site-location">현장 위치</label><input id="site-location" name="site_location" maxlength="200" placeholder="예: 킨텍스 제1전시장" value="${escapeHtml(project?.site_location || '')}"></div>
          <div class="field"><label for="start-date">시작일 *</label><input id="start-date" name="start_date" type="date" required value="${startDate}" /></div>
          <div class="field"><label for="end-date">종료일 *</label><input id="end-date" name="end_date" type="date" required value="${endDate}" /></div>
          <div class="field full"><label for="project-notes">메모 / 특이사항</label><textarea id="project-notes" name="notes" maxlength="4000" placeholder="집결 시간, 장비 반출, 주차 관련 참고사항 등">${escapeHtml(project?.notes || '')}</textarea></div>
        </div>
        <div class="section-divider">실행 인원 편성 <span class="muted-copy">(${assignedEmployeeIds.length}명 선택)</span></div>
        <p class="section-help">직원 명단에서 프로젝트에 참여할 직원을 선택하세요. 같은 기간에 다른 프로젝트에 편성된 직원은 중복 경고가 표시됩니다.${project && !assignedEmployeeIds.length && (project.staff_names || Number(project.staff_count || 0) > 0) ? ' 기존 프로젝트의 자유 입력 인원 정보는 유지되며, 직원을 선택하면 새 직원 편성 정보로 전환됩니다.' : ''}</p>
        <div class="selection-toolbar"><span id="employee-selection-count" class="selection-count">${assignedEmployeeIds.length}명 선택</span><span class="muted-copy">직원은 상단 사람 아이콘에서 먼저 등록하세요.</span></div>
        <div class="vehicle-select-list employee-select-list">${employeeOptions || '<div class="modal-empty" style="grid-column:1/-1">등록된 직원이 없습니다. 직원 명단 관리에서 먼저 등록하세요.</div>'}</div>
        <div id="staff-conflict-warning" class="warning-box" hidden></div>
        <div class="section-divider">법인차량 배정 <span class="muted-copy">(선택 사항 · 여러 대 가능)</span></div>
        <div class="vehicle-select-list">${vehicleOptions || '<div class="modal-empty" style="grid-column:1/-1">등록된 사용 가능 차량이 없습니다. 차량 관리에서 먼저 등록하세요.</div>'}</div>
        <div id="vehicle-conflict-warning" class="warning-box" hidden></div>
      </div>
      <div class="modal-footer"><span class="muted-copy">* 필수 입력 항목</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>취소</button><button id="save-project-button" class="button button-primary" type="submit">${project ? '변경사항 저장' : '프로젝트 등록'}</button></div></div>
    </form>`, { wide: true });

    const form = $('#project-form');
    const startInput = $('#start-date');
    const endInput = $('#end-date');
    const updateConflictWarnings = () => {
      const employeeIds = selectedEmployeeIdsFromForm();
      const staffConflicts = getEmployeeConflicts(projectId, startInput.value, endInput.value, employeeIds);
      const staffWarning = $('#staff-conflict-warning');
      $('#employee-selection-count').textContent = `${employeeIds.length}명 선택`;
      if (staffConflicts.length) {
        staffWarning.hidden = false;
        staffWarning.textContent = `직원 일정 중복 주의: ${staffConflicts.map(item => `${item.employee.employee_name} — ${item.project.name} (${formatPeriod(item.project.start_date, item.project.end_date)})`).join(' / ')}. 같은 기간에 다른 프로젝트에도 편성되어 있습니다.`;
      } else {
        staffWarning.hidden = true;
        staffWarning.textContent = '';
      }

      const vehicleConflicts = getVehicleConflicts(projectId, startInput.value, endInput.value, selectedVehicleIdsFromForm());
      const vehicleWarning = $('#vehicle-conflict-warning');
      if (vehicleConflicts.length) {
        vehicleWarning.hidden = false;
        vehicleWarning.textContent = `차량 일정 중복 주의: ${vehicleConflicts.map(item => `${item.vehicle.vehicle_name}(${item.vehicle.plate_number}) — ${item.project.name}`).join(' / ')}. 해당 차량은 다른 프로젝트에도 배정되어 있습니다.`;
      } else {
        vehicleWarning.hidden = true;
        vehicleWarning.textContent = '';
      }
    };
    startInput.addEventListener('change', () => {
      endInput.min = startInput.value;
      if (endInput.value < startInput.value) endInput.value = startInput.value;
      updateConflictWarnings();
    });
    endInput.addEventListener('change', updateConflictWarnings);
    form.addEventListener('change', updateConflictWarnings);
    updateConflictWarnings();
    form.addEventListener('submit', event => saveProject(event, projectId));
  }

  function getVehicleConflicts(excludeProjectId, start, end, vehicleIds) {
    if (!start || !end || end < start) return [];
    const selected = new Set(vehicleIds);
    const conflicts = [];
    state.assignments.forEach(assignment => {
      if (!selected.has(assignment.vehicle_id) || assignment.project_id === excludeProjectId) return;
      const other = getProject(assignment.project_id);
      const vehicle = state.vehicles.find(v => v.id === assignment.vehicle_id);
      if (!other || !vehicle) return;
      if (other.start_date <= end && other.end_date >= start) conflicts.push({ project: other, vehicle });
    });
    return conflicts;
  }

  function getEmployeeConflicts(excludeProjectId, start, end, employeeIds) {
    if (!start || !end || end < start) return [];
    const selected = new Set(employeeIds);
    const conflicts = [];
    state.staffAssignments.forEach(assignment => {
      if (!selected.has(assignment.employee_id) || assignment.project_id === excludeProjectId) return;
      const other = getProject(assignment.project_id);
      const employee = state.employees.find(item => item.id === assignment.employee_id);
      if (!other || !employee) return;
      if (other.start_date <= end && other.end_date >= start) conflicts.push({ project: other, employee });
    });
    return conflicts;
  }

  async function saveProject(event, projectId) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#save-project-button');
    const data = new FormData(form);
    const selectedVehicles = selectedVehicleIdsFromForm();
    const selectedEmployees = selectedEmployeeIdsFromForm();
    const selectedEmployeeRows = state.employees.filter(employee => selectedEmployees.includes(employee.id));
    const payload = {
      name: String(data.get('name') || '').trim(),
      client_name: String(data.get('client_name') || '').trim(),
      site_location: String(data.get('site_location') || '').trim(),
      start_date: String(data.get('start_date') || ''),
      end_date: String(data.get('end_date') || ''),
      staff_count: projectId && !state.staffAssignments.some(item => item.project_id === projectId) && selectedEmployees.length === 0
        ? Number(getProject(projectId)?.staff_count || 0) : selectedEmployees.length,
      staff_names: projectId && !state.staffAssignments.some(item => item.project_id === projectId) && selectedEmployees.length === 0
        ? (getProject(projectId)?.staff_names || '') : selectedEmployeeRows.map(employee => employee.employee_name).join(', '),
      notes: String(data.get('notes') || '').trim()
    };
    if (!payload.name) return notify('프로젝트명을 입력하세요.', 'error');
    if (!payload.start_date || !payload.end_date || payload.end_date < payload.start_date) return notify('종료일은 시작일과 같거나 이후여야 합니다.', 'error');

    setBusy(button, true);
    try {
      let confirmedConflicts = [];
      let saved = false;

      // The RPC checks the latest database state and saves the project,
      // vehicle links, and employee links in one PostgreSQL transaction.
      // If the conflict set changes while the manager is confirming it,
      // the RPC returns the updated set and requires confirmation again.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { data: result, error } = await state.supabase.rpc('save_project_bundle', {
          p_project_id: projectId || null,
          p_project: payload,
          p_vehicle_ids: selectedVehicles,
          p_employee_ids: selectedEmployees,
          p_confirmed_conflicts: confirmedConflicts
        });
        if (error) throw error;

        if (result?.saved) {
          saved = true;
          break;
        }

        if (!result?.confirmation_required || !Array.isArray(result.conflicts)) {
          throw new Error('프로젝트 저장 결과를 확인할 수 없습니다. DB 마이그레이션 적용 여부를 확인하세요.');
        }

        const descriptions = result.conflicts.map(conflict => {
          const kind = conflict.kind === 'employee' ? '직원' : '차량';
          const period = formatPeriod(conflict.start_date, conflict.end_date);
          return `${kind} ${conflict.resource_name} → ${conflict.project_name} (${period})`;
        });
        const title = result.changed
          ? '확인 중 다른 일정이 변경되었습니다. 최신 충돌 내역을 다시 확인해 주세요.'
          : '선택한 직원 또는 차량이 같은 기간에 다른 프로젝트에 배정되어 있습니다.';
        const question = `${title}\n\n${descriptions.join('\n')}\n\n중복 배정 사실을 확인했으며 계속 저장할까요?`;
        if (!window.confirm(question)) return;

        confirmedConflicts = result.conflicts;
      }

      if (!saved) {
        throw new Error('일정 충돌 정보가 계속 변경되어 저장을 중단했습니다. 최신 데이터를 새로고침한 후 다시 시도하세요.');
      }

      closeModal();
      await loadData();
      notify(projectId ? '프로젝트 정보와 인원 편성이 수정되었습니다.' : '프로젝트와 인원 편성이 등록되었습니다.');
    } catch (error) {
      console.error(error);
      notify(`저장에 실패했습니다: ${error.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function openEmployeesModal() {
    if (!isAdmin()) return notify('직원 명단 관리는 관리자만 사용할 수 있습니다.', 'error');
    const employees = [...state.employees].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.employee_name.localeCompare(b.employee_name, 'ko'));
    const rows = employees.map(employee => `<div class="vehicle-manage-row employee-manage-row">
      <div class="employee-symbol">♙</div><div class="vehicle-manage-info"><strong>${escapeHtml(employee.employee_name)}</strong><small>${escapeHtml(employee.department || '소속 미입력')} · ${employee.is_active ? '재직/사용 가능' : '비활성'}</small></div>
      ${isAdmin() ? `<div class="vehicle-row-actions"><button class="small-action" type="button" data-edit-employee="${escapeHtml(employee.id)}">수정</button><button class="small-action ${employee.is_active ? 'danger' : ''}" type="button" data-toggle-employee="${escapeHtml(employee.id)}">${employee.is_active ? '비활성화' : '복구'}</button></div>` : `<span class="mini-badge">${employee.is_active ? '사용 가능' : '비활성'}</span>`}
    </div>`).join('');
    showModal(`<div class="modal-header"><div><p class="eyebrow">COMPANY DIRECTORY</p><h2 id="modal-title">직원 명단 관리</h2><p>프로젝트 인원 편성에 사용할 직원 정보를 관리합니다.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body"><div class="vehicle-list">${rows || '<div class="modal-empty">등록된 직원이 없습니다.</div>'}</div></div>
      <div class="modal-footer"><span class="muted-copy">총 ${employees.length}명 · 사용 가능 ${employees.filter(e => e.is_active).length}명</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>닫기</button>${isAdmin() ? '<button id="add-employee-button" class="button button-primary" type="button">＋ 직원 추가</button>' : ''}</div></div>`);

    $('#add-employee-button')?.addEventListener('click', () => openEmployeeForm());
    $$('[data-edit-employee]', $('#modal-content')).forEach(button => button.addEventListener('click', () => openEmployeeForm(button.dataset.editEmployee)));
    $$('[data-toggle-employee]', $('#modal-content')).forEach(button => button.addEventListener('click', () => toggleEmployee(button.dataset.toggleEmployee)));
  }

  function openEmployeeForm(employeeId = null) {
    if (!isAdmin()) return notify('관리자 권한이 필요합니다.', 'error');
    const employee = employeeId ? state.employees.find(item => item.id === employeeId) : null;
    showModal(`<form id="employee-form">
      <div class="modal-header"><div><p class="eyebrow">EMPLOYEE ${employee ? 'EDIT' : 'REGISTRATION'}</p><h2 id="modal-title">${employee ? '직원 정보 수정' : '직원 추가'}</h2><p>퇴사 또는 장기 휴직 직원은 삭제 대신 비활성화할 수 있습니다.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body"><div class="form-grid">
        <div class="field"><label for="employee-name">직원 이름 *</label><input id="employee-name" name="employee_name" maxlength="80" required placeholder="예: 김OO" value="${escapeHtml(employee?.employee_name || '')}"></div>
        <div class="field"><label for="employee-department">부서 / 소속</label><input id="employee-department" name="department" maxlength="100" placeholder="예: 프로덕션" value="${escapeHtml(employee?.department || '')}"></div>
        <div class="field full"><label for="employee-notes">메모</label><textarea id="employee-notes" name="notes" maxlength="1000" placeholder="직원 관련 참고사항">${escapeHtml(employee?.notes || '')}</textarea></div>
      </div></div>
      <div class="modal-footer"><span class="muted-copy">* 필수 입력 항목</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>취소</button><button id="save-employee-button" class="button button-primary" type="submit">${employee ? '변경사항 저장' : '직원 추가'}</button></div></div>
    </form>`);
    $('#employee-form').addEventListener('submit', event => saveEmployee(event, employeeId));
  }

  async function saveEmployee(event, employeeId) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const payload = {
      employee_name: String(data.get('employee_name') || '').trim(),
      department: String(data.get('department') || '').trim()
    };
    const privateNotes = String(data.get('notes') || '').trim();
    if (!payload.employee_name) return notify('직원 이름을 입력하세요.', 'error');
    const button = $('#save-employee-button');
    setBusy(button, true);
    try {
      const { error } = await state.supabase.rpc('save_employee_bundle', {
        p_employee_id: employeeId || null,
        p_employee: payload,
        p_notes: privateNotes
      });
      if (error) throw error;
      await loadData();
      openEmployeesModal();
      notify(employeeId ? '직원 정보가 수정되었습니다.' : '직원이 추가되었습니다.');
    } catch (error) {
      console.error(error);
      notify(`직원 저장 실패: ${error.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  async function toggleEmployee(employeeId) {
    const employee = state.employees.find(item => item.id === employeeId);
    if (!employee) return;
    const nextActive = !employee.is_active;
    const question = nextActive
      ? `'${employee.employee_name}' 직원을 다시 편성 가능 상태로 변경할까요?`
      : `'${employee.employee_name}' 직원을 비활성화할까요? 기존 프로젝트의 편성 기록은 유지됩니다.`;
    if (!window.confirm(question)) return;
    const { error } = await state.supabase.from('employees').update({ is_active: nextActive }).eq('id', employeeId);
    if (error) return notify(`직원 상태 변경 실패: ${error.message}`, 'error');
    await loadData();
    openEmployeesModal();
    notify(nextActive ? '직원이 다시 활성화되었습니다.' : '직원이 비활성화되었습니다.');
  }

  function openVehiclesModal() {
    if (!isAdmin()) return notify('차량 관리는 관리자만 사용할 수 있습니다.', 'error');
    const vehicles = [...state.vehicles].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.vehicle_name.localeCompare(b.vehicle_name, 'ko'));
    const rows = vehicles.map(vehicle => `<div class="vehicle-manage-row">
      <div class="vehicle-symbol">▱</div><div class="vehicle-manage-info"><strong>${escapeHtml(vehicle.vehicle_name)} · ${escapeHtml(vehicle.plate_number)}</strong><small>${escapeHtml(vehicle.vehicle_type || '차종 미입력')}${vehicle.capacity ? ` · ${vehicle.capacity}인승` : ''} · ${vehicle.is_active ? '사용 가능' : '비활성'}</small></div>
      ${isAdmin() ? `<div class="vehicle-row-actions"><button class="small-action" type="button" data-edit-vehicle="${escapeHtml(vehicle.id)}">수정</button><button class="small-action ${vehicle.is_active ? 'danger' : ''}" type="button" data-toggle-vehicle="${escapeHtml(vehicle.id)}">${vehicle.is_active ? '비활성화' : '복구'}</button></div>` : `<span class="mini-badge">${vehicle.is_active ? '사용 가능' : '비활성'}</span>`}
    </div>`).join('');
    showModal(`<div class="modal-header"><div><p class="eyebrow">COMPANY FLEET</p><h2 id="modal-title">법인차량 관리</h2><p>프로젝트에 배정할 수 있는 회사 차량 목록입니다.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body"><div class="vehicle-list">${rows || '<div class="modal-empty">등록된 차량이 없습니다.</div>'}</div></div>
      <div class="modal-footer"><span class="muted-copy">총 ${vehicles.length}대 · 사용 가능 ${vehicles.filter(v => v.is_active).length}대</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>닫기</button>${isAdmin() ? '<button id="add-vehicle-button" class="button button-primary" type="button">＋ 차량 등록</button>' : ''}</div></div>`);

    $('#add-vehicle-button')?.addEventListener('click', () => openVehicleForm());
    $$('[data-edit-vehicle]', $('#modal-content')).forEach(button => button.addEventListener('click', () => openVehicleForm(button.dataset.editVehicle)));
    $$('[data-toggle-vehicle]', $('#modal-content')).forEach(button => button.addEventListener('click', () => toggleVehicle(button.dataset.toggleVehicle)));
  }

  function openVehicleForm(vehicleId = null) {
    if (!isAdmin()) return notify('관리자 권한이 필요합니다.', 'error');
    const vehicle = vehicleId ? state.vehicles.find(item => item.id === vehicleId) : null;
    showModal(`<form id="vehicle-form">
      <div class="modal-header"><div><p class="eyebrow">FLEET ${vehicle ? 'EDIT' : 'REGISTRATION'}</p><h2 id="modal-title">${vehicle ? '차량 정보 수정' : '법인차량 등록'}</h2><p>차량 번호는 중복 등록할 수 없습니다.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body"><div class="form-grid">
        <div class="field"><label for="vehicle-name">차량 이름 *</label><input id="vehicle-name" name="vehicle_name" maxlength="80" required placeholder="예: 카니발 1호" value="${escapeHtml(vehicle?.vehicle_name || '')}"></div>
        <div class="field"><label for="plate-number">차량 번호 *</label><input id="plate-number" name="plate_number" maxlength="20" required placeholder="예: 12가 3456" value="${escapeHtml(vehicle?.plate_number || '')}"></div>
        <div class="field"><label for="vehicle-type">차종</label><input id="vehicle-type" name="vehicle_type" maxlength="80" placeholder="예: 카니발 9인승" value="${escapeHtml(vehicle?.vehicle_type || '')}"></div>
        <div class="field"><label for="vehicle-capacity">탑승 정원</label><input id="vehicle-capacity" name="capacity" type="number" min="1" max="100" placeholder="예: 9" value="${vehicle?.capacity ?? ''}"></div>
        <div class="field full"><label for="vehicle-notes">메모</label><textarea id="vehicle-notes" name="notes" maxlength="1000" placeholder="보험, 주차 위치, 특이사항 등">${escapeHtml(vehicle?.notes || '')}</textarea></div>
      </div></div>
      <div class="modal-footer"><span class="muted-copy">* 필수 입력 항목</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>취소</button><button id="save-vehicle-button" class="button button-primary" type="submit">${vehicle ? '변경사항 저장' : '차량 등록'}</button></div></div>
    </form>`);
    $('#vehicle-form').addEventListener('submit', event => saveVehicle(event, vehicleId));
  }

  async function saveVehicle(event, vehicleId) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const capacityValue = String(data.get('capacity') || '').trim();
    const payload = {
      vehicle_name: String(data.get('vehicle_name') || '').trim(),
      plate_number: String(data.get('plate_number') || '').trim(),
      vehicle_type: String(data.get('vehicle_type') || '').trim(),
      capacity: capacityValue ? Number(capacityValue) : null,
      notes: String(data.get('notes') || '').trim()
    };
    if (!payload.vehicle_name || !payload.plate_number) return notify('차량 이름과 차량 번호를 입력하세요.', 'error');
    if (payload.capacity !== null && (!Number.isInteger(payload.capacity) || payload.capacity < 1)) return notify('탑승 정원을 확인하세요.', 'error');
    const button = $('#save-vehicle-button');
    setBusy(button, true);
    try {
      const query = vehicleId
        ? state.supabase.from('vehicles').update(payload).eq('id', vehicleId)
        : state.supabase.from('vehicles').insert({ ...payload, is_active: true });
      const { error } = await query;
      if (error) throw error;
      closeModal();
      await loadData();
      openVehiclesModal();
      notify(vehicleId ? '차량 정보가 수정되었습니다.' : '차량이 등록되었습니다.');
    } catch (error) {
      console.error(error);
      const message = error.code === '23505' ? '이미 등록된 차량 번호입니다.' : (error.message || '알 수 없는 오류');
      notify(`차량 저장 실패: ${message}`, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  async function toggleVehicle(vehicleId) {
    const vehicle = state.vehicles.find(item => item.id === vehicleId);
    if (!vehicle) return;
    const nextActive = !vehicle.is_active;
    const question = nextActive
      ? `'${vehicle.vehicle_name}' 차량을 다시 사용 가능 상태로 변경할까요?`
      : `'${vehicle.vehicle_name}' 차량을 비활성화할까요? 기존 프로젝트의 배정 기록은 유지됩니다.`;
    if (!window.confirm(question)) return;
    const { error } = await state.supabase.from('vehicles').update({ is_active: nextActive }).eq('id', vehicleId);
    if (error) return notify(`차량 상태 변경 실패: ${error.message}`, 'error');
    await loadData();
    openVehiclesModal();
    notify(nextActive ? '차량이 다시 활성화되었습니다.' : '차량이 비활성화되었습니다.');
  }

  function wireEvents() {
    $('#login-form').addEventListener('submit', async event => {
      event.preventDefault();
      showLoginError('');
      const button = $('button[type="submit"]', event.currentTarget);
      setBusy(button, true, '로그인 중...');
      const email = $('#login-email').value.trim();
      const password = $('#login-password').value;

      try {
        const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (!data?.user) throw new Error('인증 사용자 정보를 받지 못했습니다. 다시 시도해 주세요.');
        await enterApp(data.user);
      } catch (error) {
        console.error('Sign-in failed:', error);
        const message = error.message || '';
        if (/invalid login credentials/i.test(message)) {
          showLoginError('이메일 또는 비밀번호가 올바르지 않습니다.');
        } else if (/email not confirmed/i.test(message)) {
          showLoginError('이메일 인증이 완료되지 않았습니다. Supabase Authentication에서 계정 인증 상태를 확인하세요.');
        } else if (/failed to fetch|networkerror|fetch failed/i.test(message)) {
          showLoginError('Supabase에 연결할 수 없습니다. config.js의 URL과 Publishable Key, 인터넷 연결을 확인하세요.');
        } else {
          showLoginError(`로그인 오류: ${message || '알 수 없는 오류'}`);
        }
      } finally {
        setBusy(button, false);
      }
    });

    const logout = async () => {
      const { error } = await state.supabase.auth.signOut();
      if (error) return notify(`로그아웃하지 못했습니다: ${error.message}`, 'error');
      leaveApp();
    };
    $('#logout-button').addEventListener('click', logout);
    $('#mobile-logout-button')?.addEventListener('click', logout);

    $('#refresh-button').addEventListener('click', async () => {
      try { await loadData(); notify('최신 데이터로 갱신했습니다.'); }
      catch (error) { notify(`새로고침 실패: ${error.message}`, 'error'); }
    });
    $('#new-project-button').addEventListener('click', () => openProjectForm());
    $('#top-vehicles-button').addEventListener('click', openVehiclesModal);
    $('#top-employees-button')?.addEventListener('click', () => openEmployeesModal());
    $('#new-project-on-day').addEventListener('click', () => openProjectForm(null, state.selectedDate));
    $('#prev-month').addEventListener('click', () => changeMonth(-1));
    $('#next-month').addEventListener('click', () => changeMonth(1));
    $('#today-button').addEventListener('click', () => {
      const today = new Date();
      state.currentMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      state.selectedDate = dateKey(today);
      renderStats(); renderCalendar(); renderSelectedDay();
    });
    $('#calendar-search').addEventListener('input', event => {
      state.search = event.target.value.trim();
      renderCalendar(); renderSelectedDay();
    });
    $('#list-search').addEventListener('input', renderProjectList);
    $('#list-period').addEventListener('change', renderProjectList);

    $$('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
    $$('[data-action="vehicles"]').forEach(button => button.addEventListener('click', openVehiclesModal));
    $$('[data-action="employees"]').forEach(button => button.addEventListener('click', () => openEmployeesModal()));

    $('#calendar-grid').addEventListener('click', event => {
      const projectButton = event.target.closest('[data-project-id]');
      if (projectButton) {
        event.stopPropagation();
        openProjectDetail(projectButton.dataset.projectId);
        return;
      }
      const cell = event.target.closest('[data-date]');
      if (cell) {
        state.selectedDate = cell.dataset.date;
        renderCalendar(); renderSelectedDay();
      }
    });
    $('#calendar-grid').addEventListener('keydown', event => {
      const cell = event.target.closest('[data-date]');
      if (cell && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        state.selectedDate = cell.dataset.date;
        renderCalendar(); renderSelectedDay();
      }
    });
    $('#selected-day-projects').addEventListener('click', event => {
      const card = event.target.closest('[data-project-id]');
      if (card) openProjectDetail(card.dataset.projectId);
    });
    $('#selected-day-projects').addEventListener('keydown', event => {
      const card = event.target.closest('[data-project-id]');
      if (card && (event.key === 'Enter' || event.key === ' ')) openProjectDetail(card.dataset.projectId);
    });
    $('#project-table-body').addEventListener('click', event => {
      const row = event.target.closest('[data-project-id]');
      if (row) openProjectDetail(row.dataset.projectId);
    });
    $('#project-table-body').addEventListener('keydown', event => {
      const row = event.target.closest('tr[data-project-id]');
      if (row && (event.key === 'Enter' || event.key === ' ')) openProjectDetail(row.dataset.projectId);
    });
    $('#modal-root').addEventListener('click', event => {
      if (event.target.matches('[data-close-modal]')) closeModal();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !$('#modal-root').hidden) closeModal();
    });
    document.addEventListener('visibilitychange', async () => {
      if (!document.hidden && state.user) {
        try { await loadData(); } catch (error) { console.warn('Background refresh failed:', error); }
      }
    });
  }

  function changeMonth(delta) {
    state.currentMonth = new Date(state.currentMonth.getFullYear(), state.currentMonth.getMonth() + delta, 1);
    state.selectedDate = dateKey(state.currentMonth);
    renderStats(); renderCalendar(); renderSelectedDay();
  }

  async function init() {
    try {
      if (!window.supabase?.createClient) {
        showLoginError('Supabase 라이브러리를 불러오지 못했습니다. 인터넷 연결 또는 CDN 차단 여부를 확인하세요.');
        return;
      }
      if (!CONFIG.SUPABASE_URL || CONFIG.SUPABASE_URL.includes('YOUR-PROJECT') ||
          !CONFIG.SUPABASE_ANON_KEY || CONFIG.SUPABASE_ANON_KEY.includes('YOUR_SUPABASE')) {
        showLoginError('config.js에 실제 Supabase Project URL과 Publishable Key를 입력하세요.');
        return;
      }

      state.supabase = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
      wireEvents();

      const { data, error } = await state.supabase.auth.getSession();
      if (error) {
        console.error('Session restore failed:', error);
        showLoginError(`로그인 상태 확인 실패: ${error.message || '페이지를 새로고침해 주세요.'}`);
        return;
      }

      state.supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (!session && event === 'TOKEN_REFRESHED')) leaveApp();
      });

      if (data.session?.user) await enterApp(data.session.user);
    } catch (error) {
      console.error('Fleet Ops initialization failed:', error);
      showLoginError(`앱 초기화 오류: ${error.message || '페이지를 새로고침해 주세요.'}`);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
