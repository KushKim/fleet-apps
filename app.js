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

  function projectStatus(project) {
    const today = dateKey(new Date());
    if (project.end_date < today) return { label: '종료', className: 'past' };
    if (project.start_date > today) return { label: '예정', className: 'upcoming' };
    return { label: '진행 중', className: 'active' };
  }

  function projectMatchesSearch(project, query) {
    if (!query) return true;
    const vehicleText = projectVehicles(project.id).map(v => `${v.vehicle_name} ${v.plate_number}`).join(' ');
    const haystack = [project.name, project.client_name, project.site_location, project.staff_names, vehicleText]
      .join(' ').toLocaleLowerCase();
    return haystack.includes(query.toLocaleLowerCase());
  }

  async function loadData() {
    if (!state.supabase || !state.user) return;
    const [projectsResult, vehiclesResult, assignmentsResult] = await Promise.all([
      state.supabase.from('projects').select('*').order('start_date', { ascending: true }),
      state.supabase.from('vehicles').select('*').order('vehicle_name', { ascending: true }),
      state.supabase.from('project_vehicles').select('project_id, vehicle_id')
    ]);

    const error = projectsResult.error || vehiclesResult.error || assignmentsResult.error;
    if (error) throw error;
    state.projects = projectsResult.data || [];
    state.vehicles = vehiclesResult.data || [];
    state.assignments = assignmentsResult.data || [];
    renderAll();
  }

  async function fetchProfile(user) {
    const { data, error } = await state.supabase
      .from('profiles')
      .select('id, display_name, role')
      .eq('id', user.id)
      .single();
    if (error || !data) {
      throw new Error('계정 프로필을 찾을 수 없습니다. 관리자에게 계정 등록 상태를 확인해 주세요.');
    }
    if (!['admin', 'viewer'].includes(data.role)) {
      throw new Error('계정 권한이 올바르게 설정되지 않았습니다. 관리자에게 문의해 주세요.');
    }
    return data;
  }

  async function enterApp(user) {
    try {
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
      await loadData();
      showLoginError('');
    } catch (error) {
      console.error(error);
      await state.supabase.auth.signOut();
      state.user = null;
      state.profile = null;
      $('#app-view').hidden = true;
      $('#login-view').hidden = false;
      showLoginError(error.message || '로그인 정보를 확인할 수 없습니다.');
    }
  }

  function leaveApp() {
    state.user = null;
    state.profile = null;
    state.projects = [];
    state.vehicles = [];
    state.assignments = [];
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
      people += Number(project.staff_count || 0);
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
        <p><span>♙</span>${Number(project.staff_count || 0)}명${project.staff_names ? ` · ${escapeHtml(project.staff_names)}` : ''}</p>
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
        <td>${Number(project.staff_count || 0)}명</td>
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
          <div class="detail-item"><small>실행 인원</small><strong>${Number(project.staff_count || 0)}명</strong></div>
          <div class="detail-item detail-wide"><small>현장 위치</small><strong>${escapeHtml(project.site_location || '미입력')}</strong></div>
          <div class="detail-item detail-wide"><small>실행 인원 명단</small><strong>${escapeHtml(project.staff_names || '명단 미입력')}</strong></div>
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

  function openProjectForm(projectId = null, initialDate = null) {
    if (!isAdmin()) return notify('관리자 권한이 필요합니다.', 'error');
    const project = projectId ? getProject(projectId) : null;
    const assignedIds = project ? state.assignments.filter(a => a.project_id === project.id).map(a => a.vehicle_id) : [];
    const startDate = project?.start_date || initialDate || state.selectedDate || dateKey(new Date());
    const endDate = project?.end_date || startDate;
    const vehicleOptions = state.vehicles
      .filter(vehicle => vehicle.is_active || assignedIds.includes(vehicle.id))
      .map(vehicle => `<label class="vehicle-check ${vehicle.is_active ? '' : 'inactive'}"><input type="checkbox" name="vehicle_ids" value="${escapeHtml(vehicle.id)}" ${assignedIds.includes(vehicle.id) ? 'checked' : ''}><span><strong>${escapeHtml(vehicle.vehicle_name)} · ${escapeHtml(vehicle.plate_number)}</strong><small>${escapeHtml(vehicle.vehicle_type || '차종 미입력')}${vehicle.capacity ? ` · ${vehicle.capacity}인승` : ''}${vehicle.is_active ? '' : ' · 비활성 차량'}</small></span></label>`).join('');

    showModal(`<form id="project-form">
      <div class="modal-header"><div><p class="eyebrow">PROJECT ${project ? 'EDIT' : 'REGISTRATION'}</p><h2 id="modal-title">${project ? '프로젝트 수정' : '새 프로젝트 등록'}</h2><p>프로젝트 기본 정보와 실행 인원, 법인차량을 입력하세요.</p></div><button class="icon-button close-modal" type="button" data-close-modal aria-label="닫기">×</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="field full"><label for="project-name">프로젝트명 *</label><input id="project-name" name="name" maxlength="120" required placeholder="예: KDEX 2027 전시 운영" value="${escapeHtml(project?.name || '')}"></div>
          <div class="field"><label for="client-name">발주처</label><input id="client-name" name="client_name" maxlength="120" placeholder="발주처 / 고객사" value="${escapeHtml(project?.client_name || '')}"></div>
          <div class="field"><label for="site-location">현장 위치</label><input id="site-location" name="site_location" maxlength="200" placeholder="예: 킨텍스 제1전시장" value="${escapeHtml(project?.site_location || '')}"></div>
          <div class="field"><label for="start-date">시작일 *</label><input id="start-date" name="start_date" type="date" required value="${startDate}" /></div>
          <div class="field"><label for="end-date">종료일 *</label><input id="end-date" name="end_date" type="date" required value="${endDate}" /></div>
          <div class="field"><label for="staff-count">실행 인원 *</label><input id="staff-count" name="staff_count" type="number" min="0" max="500" step="1" required value="${Number(project?.staff_count ?? 0)}"></div>
          <div class="field"><label for="staff-names">참여 인원 이름</label><input id="staff-names" name="staff_names" maxlength="1000" placeholder="예: 김OO, 이OO, 박OO" value="${escapeHtml(project?.staff_names || '')}"></div>
          <div class="field full"><label for="project-notes">메모 / 특이사항</label><textarea id="project-notes" name="notes" maxlength="4000" placeholder="집결 시간, 장비 반출, 주차 관련 참고사항 등">${escapeHtml(project?.notes || '')}</textarea></div>
        </div>
        <div class="section-divider">법인차량 배정 <span class="muted-copy">(선택 사항 · 여러 대 가능)</span></div>
        <div class="vehicle-select-list">${vehicleOptions || '<div class="modal-empty" style="grid-column:1/-1">등록된 사용 가능 차량이 없습니다. 차량 관리에서 먼저 등록하세요.</div>'}</div>
        <div id="vehicle-conflict-warning" class="warning-box" hidden></div>
      </div>
      <div class="modal-footer"><span class="muted-copy">* 필수 입력 항목</span><div class="modal-footer-right"><button class="button button-quiet" type="button" data-close-modal>취소</button><button id="save-project-button" class="button button-primary" type="submit">${project ? '변경사항 저장' : '프로젝트 등록'}</button></div></div>
    </form>`, { wide: true });

    const form = $('#project-form');
    const startInput = $('#start-date');
    const endInput = $('#end-date');
    startInput.addEventListener('change', () => {
      endInput.min = startInput.value;
      if (endInput.value < startInput.value) endInput.value = startInput.value;
    });
    form.addEventListener('change', () => {
      const conflicts = getVehicleConflicts(projectId, startInput.value, endInput.value, selectedVehicleIdsFromForm());
      const warning = $('#vehicle-conflict-warning');
      if (conflicts.length) {
        warning.hidden = false;
        warning.textContent = `차량 일정 중복 주의: ${conflicts.map(item => `${item.vehicle.vehicle_name}(${item.vehicle.plate_number}) — ${item.project.name}`).join(' / ')}. 해당 차량은 다른 프로젝트에도 배정되어 있습니다. 저장 전에 일정을 확인하세요.`;
      } else {
        warning.hidden = true;
        warning.textContent = '';
      }
    });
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

  async function saveProject(event, projectId) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#save-project-button');
    const data = new FormData(form);
    const payload = {
      name: String(data.get('name') || '').trim(),
      client_name: String(data.get('client_name') || '').trim(),
      site_location: String(data.get('site_location') || '').trim(),
      start_date: String(data.get('start_date') || ''),
      end_date: String(data.get('end_date') || ''),
      staff_count: Number(data.get('staff_count') || 0),
      staff_names: String(data.get('staff_names') || '').trim(),
      notes: String(data.get('notes') || '').trim()
    };
    const selectedVehicles = selectedVehicleIdsFromForm();
    if (!payload.name) return notify('프로젝트명을 입력하세요.', 'error');
    if (!payload.start_date || !payload.end_date || payload.end_date < payload.start_date) return notify('종료일은 시작일과 같거나 이후여야 합니다.', 'error');
    if (!Number.isInteger(payload.staff_count) || payload.staff_count < 0) return notify('실행 인원은 0 이상의 정수로 입력하세요.', 'error');

    const conflicts = getVehicleConflicts(projectId, payload.start_date, payload.end_date, selectedVehicles);
    if (conflicts.length) {
      const description = conflicts.map(item => `${item.vehicle.vehicle_name}(${item.vehicle.plate_number}) → ${item.project.name}`).join('\n');
      if (!window.confirm(`선택한 차량에 기존 일정이 있습니다.\n\n${description}\n\n중복 배정을 알고도 계속 저장할까요?`)) return;
    }

    setBusy(button, true);
    try {
      let savedProject;
      if (projectId) {
        const { data: updated, error } = await state.supabase.from('projects').update(payload).eq('id', projectId).select('*').single();
        if (error) throw error;
        savedProject = updated;
      } else {
        const { data: inserted, error } = await state.supabase.from('projects').insert(payload).select('*').single();
        if (error) throw error;
        savedProject = inserted;
      }

      const previousIds = state.assignments.filter(a => a.project_id === savedProject.id).map(a => a.vehicle_id);
      const toAdd = selectedVehicles.filter(id => !previousIds.includes(id));
      const toRemove = previousIds.filter(id => !selectedVehicles.includes(id));
      if (toAdd.length) {
        const { error } = await state.supabase.from('project_vehicles').insert(toAdd.map(vehicle_id => ({ project_id: savedProject.id, vehicle_id })));
        if (error) throw error;
      }
      if (toRemove.length) {
        const { error } = await state.supabase.from('project_vehicles').delete().eq('project_id', savedProject.id).in('vehicle_id', toRemove);
        if (error) throw error;
      }
      closeModal();
      await loadData();
      notify(projectId ? '프로젝트 정보가 수정되었습니다.' : '새 프로젝트가 등록되었습니다.');
    } catch (error) {
      console.error(error);
      notify(`저장에 실패했습니다: ${error.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function openVehiclesModal() {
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
      const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
      if (error) {
        showLoginError('로그인에 실패했습니다. 이메일과 비밀번호를 확인해 주세요.');
      } else {
        await enterApp(data.user);
      }
      setBusy(button, false);
    });

    $('#logout-button').addEventListener('click', async () => {
      await state.supabase.auth.signOut();
      leaveApp();
    });
    $('#mobile-logout-button')?.addEventListener('click', async () => {
      await state.supabase.auth.signOut();
      leaveApp();
    });

    $('#refresh-button').addEventListener('click', async () => {
      try { await loadData(); notify('최신 데이터로 갱신했습니다.'); }
      catch (error) { notify(`새로고침 실패: ${error.message}`, 'error'); }
    });
    $('#new-project-button').addEventListener('click', () => openProjectForm());
    $('#top-vehicles-button').addEventListener('click', openVehiclesModal);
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
    if (!window.supabase?.createClient) {
      showLoginError('Supabase 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.');
      return;
    }
    if (!CONFIG.SUPABASE_URL || CONFIG.SUPABASE_URL.includes('YOUR-PROJECT') ||
        !CONFIG.SUPABASE_ANON_KEY || CONFIG.SUPABASE_ANON_KEY.includes('YOUR_SUPABASE')) {
      showLoginError('config.js에 Supabase URL과 Publishable Key를 먼저 입력하세요.');
      return;
    }
    state.supabase = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    wireEvents();
    const { data, error } = await state.supabase.auth.getSession();
    if (error) {
      showLoginError('로그인 상태를 확인하지 못했습니다. 페이지를 새로고침해 주세요.');
      return;
    }
    if (data.session?.user) await enterApp(data.session.user);
    state.supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (!session && event === 'TOKEN_REFRESHED')) leaveApp();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
