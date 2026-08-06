/**
 * TaskMana SPA — Trello-style task board with CRUD and task relationships.
 */

/* ── Status / Type labels ──────────────────────────────────────────────── */
const STATUS_LABEL = {
  todo: '未开始', in_progress: '进行中', blocked: '阻塞中',
  done: '已完成', cancelled: '已取消', paused: '已暂停',
};
const STATUS_ORDER = ['todo', 'blocked', 'in_progress', 'paused', 'done', 'cancelled'];
const STATUS_CSS = {
  todo: 'status-todo', in_progress: 'status-in_progress', blocked: 'status-blocked',
  done: 'status-done', cancelled: 'status-cancelled', paused: 'status-paused',
};
const TYPE_ICON = { execution: '🔨', communication: '💬', composite: '📦' };
const LINK_LABEL = { contains: '包含', blocks: '阻塞', derives: '派生' };
const CARD_DELAY_STEPS = 8;
let latestTasks = [];
let taskSearchQuery = '';
let activeView = localStorage.getItem('taskmana_view') || 'board';
let cyInstance = null;
let connectModeActive = false;

/* ═══════════════════════════════════════════════════════════════════════════
   INIT
   ═══════════════════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  refreshIcons();
  initTheme();
  initAuth();
  initLoginForm();
});

function refreshIcons(root) {
  if (window.lucide) {
    window.lucide.createIcons({ root: root || document });
  }
}

/* ── Auth ─────────────────────────────────────────────────────────────── */
function initAuth() {
  // Listen for 401 responses (token expired / invalid)
  window.addEventListener('taskmana:unauthorized', () => {
    showLogin();
  });

  // Logout button
  document.getElementById('btn-logout').addEventListener('click', () => {
    API.clearToken();
    showLogin();
  });

  // Check existing token
  if (API.isAuthenticated()) {
    // Validate token by calling /auth/me
    API.me().then(user => {
      API.setUser(user);
      showApp(user);
    }).catch(() => {
      showLogin();
    });
  } else {
    showLogin();
  }
}

function initLoginForm() {
  const form = document.getElementById('login-form');
  const errorEl = document.getElementById('login-error');
  const submitBtn = document.getElementById('login-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;

    if (!username || !password) return;

    submitBtn.disabled = true;
    submitBtn.textContent = '登录中…';
    errorEl.hidden = true;

    try {
      const resp = await API.login(username, password);
      API.setToken(resp.access_token);
      API.setUser(resp.user);
      showApp(resp.user);
    } catch (err) {
      errorEl.textContent = err.message || '登录失败';
      errorEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '登 录';
    }
  });
}

function showLogin() {
  document.getElementById('login-page').hidden = false;
  document.getElementById('app-root').hidden = true;
}

function showApp(user) {
  document.getElementById('login-page').hidden = true;
  document.getElementById('app-root').hidden = false;
  document.getElementById('header-avatar').textContent = (user?.username || 'T').charAt(0).toUpperCase();

  // Lazy init: only set up modal and form handlers once.
  if (!document.getElementById('app-root').dataset.initialized) {
    document.getElementById('app-root').dataset.initialized = '1';
    initModals();
    initBoardChrome();
    initTaskForm();
    initViewSwitcher();
  }
  refreshIcons(document.getElementById('app-root'));
  switchView(activeView);
}

/* ── Theme Toggle ─────────────────────────────────────────────────────── */
function initTheme() {
  const toggle = document.getElementById('btn-theme');
  const saved = localStorage.getItem('taskmana_theme');
  if (saved) {
    document.documentElement.dataset.theme = saved;
  } else {
    document.documentElement.dataset.theme = 'dark';
  }

  const updateIcon = theme => {
    toggle.innerHTML = `<i data-lucide="${theme === 'dark' ? 'sun' : 'moon'}"></i>`;
    refreshIcons(toggle);
  };
  updateIcon(document.documentElement.dataset.theme || 'light');

  toggle.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme;
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    updateIcon(next);
    localStorage.setItem('taskmana_theme', next);
    _mdEditorInstance?.setTheme(
      next === 'dark' ? 'dark' : 'classic',
      next === 'dark' ? 'dark' : 'light',
    );
    TaskManaGantt?.rerender();
  });

}

/* ── Modal open/close ───────────────────────────────────────────────────── */
function initModals() {
  document.getElementById('btn-new-task').addEventListener('click', () => openTaskModal());
  document.addEventListener('click', e => {
    const closer = e.target.closest('[data-close]');
    if (closer) document.getElementById(closer.dataset.close).close();
  });
  document.querySelectorAll('.modal').forEach(d => {
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
  });

  /* Markdown editor modal — save button + cleanup on close */
  document.getElementById('btn-md-save').addEventListener('click', () => _saveMdEditor());
  document.getElementById('modal-md').addEventListener('close', () => _closeMdEditor());
}

function initBoardChrome() {
  const search = document.getElementById('board-search');
  search.addEventListener('input', () => {
    taskSearchQuery = search.value.trim().toLocaleLowerCase('zh-CN');
    if (activeView === 'board') renderTaskList(document.getElementById('app-main'), latestTasks);
  });
}

function initViewSwitcher() {
  document.querySelectorAll('[data-view]').forEach(button => {
    button.addEventListener('click', () => switchView(button.dataset.view));
  });
}

async function switchView(view) {
  const allowed = new Set(['board', 'gantt', 'graph']);
  activeView = allowed.has(view) ? view : 'board';
  localStorage.setItem('taskmana_view', activeView);
  document.querySelectorAll('[data-view]').forEach(button => {
    button.classList.toggle('active', button.dataset.view === activeView);
  });
  const main = document.getElementById('app-main');
  if (cyInstance) { cyInstance.destroy(); cyInstance = null; }
  TaskManaGantt?.destroy();
  if (activeView === 'gantt') {
    await TaskManaGantt.render(main);
  } else if (activeView === 'graph') {
    main.innerHTML = `
      <section id="graph-container" class="graph-container">
        <div id="graph-cy"></div><div id="graph-legend"></div>
      </section>`;
    await renderGraph();
  } else {
    await refreshTaskList();
  }
  refreshIcons(main);
}

function refreshActiveView() {
  if (activeView === 'gantt') return TaskManaGantt.reload();
  if (activeView === 'graph') return renderGraph();
  return refreshTaskList();
}

/* ═══════════════════════════════════════════════════════════════════════════
   TASK LIST VIEW (Kanban)
   ═══════════════════════════════════════════════════════════════════════════ */
async function refreshTaskList() {
  const main = document.getElementById('app-main');
  main.innerHTML = renderSkeletonKanban();
  try {
    const tasks = await fetchAllTasks();
    latestTasks = tasks;
    renderTaskList(main, tasks);
  } catch (e) {
    main.innerHTML = `<div class="empty-state"><span class="empty-icon">⚠️</span>加载失败: ${esc(e.message)}</div>`;
  }
}

function renderSkeletonKanban() {
  let html = '<div class="kanban">';
  for (const status of STATUS_ORDER) {
    const count = 2 + Math.floor(Math.random() * 3);
    html += `<div class="kanban-col">`;
    html += `<div class="kanban-col-header"><span>${STATUS_LABEL[status]}</span><span class="count">—</span></div>`;
    html += `<div class="kanban-col-body">`;
    for (let i = 0; i < count; i++) {
      html += `<div class="skeleton skeleton-card"></div>`;
    }
    html += `</div></div>`;
  }
  html += '</div>';
  return html;
}

async function fetchAllTasks() {
  try { return await API.listAllTasks(); }
  catch (_) { return []; }
}

function renderTaskList(container, tasks) {
  const visibleTasks = taskSearchQuery
    ? tasks.filter(task => [task.title, task.description, task.source, ...(task.tags || []), ...(task.people || [])]
      .some(value => String(value || '').toLocaleLowerCase('zh-CN').includes(taskSearchQuery)))
    : tasks;
  const groups = { todo: [], in_progress: [], blocked: [], done: [], paused: [], cancelled: [] };
  for (const t of visibleTasks) {
    (groups[t.status] = groups[t.status] || []).push(t);
  }

  let cardIndex = 0;
  let html = '<div class="kanban">';
  for (const status of STATUS_ORDER) {
    const items = groups[status] || [];
    html += `<div class="kanban-col" data-status="${status}">`;
    html += `<div class="kanban-col-header"><span>${STATUS_LABEL[status]}</span><span class="count">${items.length}</span></div>`;
    html += `<div class="kanban-col-body" data-status="${status}">`;
    for (const t of items) {
      html += taskCard(t, cardIndex);
      cardIndex++;
    }
    html += `</div><button class="add-card-btn" type="button" data-add-status="${status}"><i data-lucide="plus"></i><span>添加卡片</span></button></div>`;
  }
  html += '</div>';
  container.innerHTML = html;
  container.querySelectorAll('.task-card[data-delay]').forEach(card => {
    card.style.setProperty('--card-delay', `${parseInt(card.dataset.delay) * 0.04}s`);
  });
  container.querySelectorAll('[data-add-status]').forEach(button => {
    button.addEventListener('click', () => openTaskModal(button.dataset.addStatus));
  });
  refreshIcons(container);
  bindCardInteractions(container);
}

function taskCard(t, index) {
  const typeIcon = TYPE_ICON[t.task_type] || '';
  const statusClass = STATUS_CSS[t.status] || '';
  const title = esc(t.title || '');
  const desc = t.description ? esc(t.description) : '';
  const people = t.people?.length ? t.people.join(', ') : '';
  const deadline = t.deadline ? new Date(t.deadline).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : '';
  const tags = t.tags?.length ? t.tags.map(x => `<span class="tag">${esc(x)}</span>`).join('') : '';
  const delayStep = Math.min(index || 0, CARD_DELAY_STEPS);
  const planHas = t.plan ? 'has-content' : '';
  const logHas = t.log ? 'has-content' : '';
  const reviewHas = t.review ? 'has-content' : '';
  return `
    <div class="task-card ${statusClass}" data-task-id="${t.id}" data-status="${t.status}" draggable="true" data-delay="${delayStep}">
      ${tags ? `<div class="tc-tags">${tags}</div>` : ''}
      <div class="tc-desc"><span class="task-type" title="任务类型">${typeIcon}</span>${title}</div>
      ${desc ? `<div class="tc-desc-sub">${desc}</div>` : ''}
      <div class="tc-meta">
        <span class="task-id">#${t.id}</span>
        ${deadline ? `<span class="tc-deadline"><i data-lucide="clock-3"></i>${deadline}</span>` : ''}
        ${t.duration ? `<span><i data-lucide="timer"></i>${formatDurationHours(t.duration)} 小时</span>` : ''}
        ${planHas || logHas || reviewHas ? `<span title="已有任务记录"><i data-lucide="align-left"></i></span>` : ''}
        ${people ? `<span class="tc-people" title="${esc(people)}"><i data-lucide="users"></i>${esc(people)}</span>` : ''}
      </div>
      <div class="tc-actions" aria-label="任务记录">
        <button class="tc-action-btn ${planHas}" data-task-id="${t.id}" data-field="plan"><i data-lucide="list-checks"></i>计划</button>
        <button class="tc-action-btn ${logHas}" data-task-id="${t.id}" data-field="log"><i data-lucide="notebook-pen"></i>日志</button>
        <button class="tc-action-btn ${reviewHas}" data-task-id="${t.id}" data-field="review"><i data-lucide="search-check"></i>复盘</button>
      </div>
    </div>`;
}

function bindCardInteractions(container) {
  let draggedCard = null;
  let dragSourceStatus = null;

  /* ── Click on markdown action buttons (Plan / Log / Review) ──
     Uses capture phase to intercept before card's bubble handler */
  container.addEventListener('click', e => {
    const btn = e.target.closest('.tc-action-btn');
    if (!btn) return;
    e.stopPropagation();
    const taskId = parseInt(btn.dataset.taskId);
    const field = btn.dataset.field;
    if (taskId && field) openMdEditorForTask(taskId, field);
  }, true);  /* capture phase */

  /* ── Click to open detail ── */
  container.querySelectorAll('.task-card').forEach(card => {
    card.addEventListener('click', () => openDetailModal(parseInt(card.dataset.taskId)));

    /* ── Drag start ── */
    card.addEventListener('dragstart', e => {
      draggedCard = card;
      dragSourceStatus = card.dataset.status;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.dataset.taskId);
      // Let the drag image be the card itself at half opacity
      setTimeout(() => { if (card.classList.contains('dragging')) card.style.opacity = '0.4'; }, 0);
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      card.style.opacity = '';
      draggedCard = null;
      dragSourceStatus = null;
      // Remove all drag-over highlights
      container.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
    });
  });

  /* ── Drop targets: kanban-col-body ── */
  container.querySelectorAll('.kanban-col-body').forEach(body => {
    body.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      body.classList.add('drag-over');
      if (!draggedCard) return;

      const afterCard = getDragAfterCard(body, e.clientY);
      if (afterCard) {
        body.insertBefore(draggedCard, afterCard);
      } else {
        body.appendChild(draggedCard);
      }
    });

    body.addEventListener('dragenter', e => {
      e.preventDefault();
      body.classList.add('drag-over');
    });

    body.addEventListener('dragleave', e => {
      // Only remove if we actually left the body (not entering a child)
      if (!body.contains(e.relatedTarget)) {
        body.classList.remove('drag-over');
      }
    });

    body.addEventListener('drop', async e => {
      e.preventDefault();
      body.classList.remove('drag-over');

      if (!draggedCard) return;

      const newStatus = body.dataset.status;
      if (!newStatus) return;

      const taskId = parseInt(draggedCard.dataset.taskId);
      const statusChanged = newStatus !== dragSourceStatus;

      draggedCard.dataset.status = newStatus;
      updateCardStatusClass(draggedCard, newStatus);
      updateKanbanCounts(container);

      try {
        const updates = [];
        if (statusChanged) updates.push(API.updateTask(taskId, { status: newStatus }));
        updates.push(syncColumnOrder(body));
        if (statusChanged && dragSourceStatus) {
          const sourceBody = container.querySelector(`.kanban-col-body[data-status="${dragSourceStatus}"]`);
          if (sourceBody) updates.push(syncColumnOrder(sourceBody));
        }
        await Promise.all(updates);
        toast(statusChanged ? `状态已更新为「${STATUS_LABEL[newStatus]}」` : '顺序已更新', 'success');
        refreshTaskList();
      } catch (err) {
        toast(err.message, 'error');
        refreshTaskList(); // Revert on error
      }
    });
  });
}

function getDragAfterCard(body, y) {
  const cards = [...body.querySelectorAll('.task-card:not(.dragging)')];
  return cards.reduce((closest, card) => {
    const box = card.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if (offset < 0 && offset > closest.offset) {
      return { offset, element: card };
    }
    return closest;
  }, { offset: Number.NEGATIVE_INFINITY, element: null }).element;
}

function updateCardStatusClass(card, status) {
  Object.values(STATUS_CSS).forEach(className => card.classList.remove(className));
  card.classList.add(STATUS_CSS[status] || '');
}

function updateKanbanCounts(container) {
  container.querySelectorAll('.kanban-col').forEach(col => {
    const count = col.querySelectorAll('.task-card').length;
    const countEl = col.querySelector('.count');
    if (countEl) countEl.textContent = count;
  });
}

async function syncColumnOrder(body) {
  const cards = [...body.querySelectorAll('.task-card')];
  await Promise.all(cards.map((card, index) => {
    const taskId = parseInt(card.dataset.taskId);
    return API.updateTask(taskId, { position: index });
  }));
}

/* ═══════════════════════════════════════════════════════════════════════════
   MODAL: New Task
   ═══════════════════════════════════════════════════════════════════════════ */

function openTaskModal(presetStatus) {
  const modal = document.getElementById('modal-task');
  const form = document.getElementById('form-task');
  form.reset();
  document.getElementById('modal-task-title').textContent = '新建任务';
  document.getElementById('ft-status').value = presetStatus || 'todo';
  const parent = document.getElementById('ft-parent');
  parent.innerHTML = '<option value="">根级任务</option>' + latestTasks
    .map(task => `<option value="${task.id}">${esc(task.title)}</option>`).join('');
  modal.showModal();
}

function initTaskForm() {
  document.getElementById('form-task').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = '保存中…';

    const titleVal = document.getElementById('ft-title').value.trim();
    const descVal = document.getElementById('ft-description').value.trim();
    const data = {
      title: titleVal,
      description: descVal || null,
      task_type: document.getElementById('ft-task-type').value,
      status: document.getElementById('ft-status').value,
      tags: parseCsv(document.getElementById('ft-tags').value),
      source: document.getElementById('ft-source').value.trim() || null,
      planned_start: document.getElementById('ft-planned-start').value
        ? new Date(document.getElementById('ft-planned-start').value).toISOString() : null,
      deadline: document.getElementById('ft-deadline').value
        ? new Date(document.getElementById('ft-deadline').value).toISOString() : null,
      duration: durationHoursToMinutes(document.getElementById('ft-duration').value),
      people: parseCsv(document.getElementById('ft-people').value),
      location: document.getElementById('ft-location').value.trim() || null,
    };

    try {
      const task = await API.createTask(data);
      const parentId = parseInt(document.getElementById('ft-parent').value);
      if (parentId) await API.moveTaskInWbs(task.id, { parent_task_id: parentId, position: 999999 });
      const ids = JSON.parse(localStorage.getItem('taskmana_task_ids') || '[]');
      ids.push(task.id);
      localStorage.setItem('taskmana_task_ids', JSON.stringify(ids));
      document.getElementById('modal-task').close();
      toast('任务已创建', 'success');
      refreshActiveView();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false; btn.textContent = '保存';
    }
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   MODAL: Task Detail
   ═══════════════════════════════════════════════════════════════════════════ */
async function openDetailModal(taskId) {
  const modal = document.getElementById('modal-detail');
  const body = document.getElementById('detail-body');
  document.getElementById('detail-title').textContent = `任务 #${taskId}`;
  body.innerHTML = '<div class="detail-loading"><span class="spinner"></span></div>';
  modal.showModal();

  try {
    const t = await API.readTask(taskId);
    renderDetail(t, body);
    bindDetailActions(t);
  } catch (e) {
    body.innerHTML = `<div class="detail-error">加载失败: ${esc(e.message)}</div>`;
  }
}

function renderDetail(t, container) {
  const status = STATUS_LABEL[t.status] || t.status;

  container.innerHTML = `
    <div class="detail-heading">
      <span class="detail-heading-icon" aria-hidden="true"><i data-lucide="credit-card"></i></span>
      <div>
        <h3 class="detail-title">${esc(t.title)}</h3>
        <p>位于列表 <strong>${esc(status)}</strong></p>
      </div>
    </div>
    <div class="detail-layout">
      <form id="detail-edit-form" class="detail-main detail-edit-form" autocomplete="off">
        <section class="detail-block">
          <h3><i data-lucide="pencil-line"></i>任务内容</h3>
          <div class="detail-form-grid">
            <label class="detail-field detail-field-wide">标题 <span class="req">*</span>
              <input id="de-title" type="text" required value="${esc(t.title)}">
            </label>
            <label class="detail-field detail-field-wide">描述
              <textarea id="de-description" rows="4" placeholder="添加更详细的任务描述…">${esc(t.description || '')}</textarea>
            </label>
            <label class="detail-field">类型
              <select id="de-task-type">
                <option value="execution"${t.task_type === 'execution' ? ' selected' : ''}>🔨 执行</option>
                <option value="communication"${t.task_type === 'communication' ? ' selected' : ''}>💬 沟通</option>
                <option value="composite"${t.task_type === 'composite' ? ' selected' : ''}>📦 复合</option>
              </select>
            </label>
            <label class="detail-field">状态
              <select id="de-status">
                ${STATUS_ORDER.map(value => `<option value="${value}"${value === t.status ? ' selected' : ''}>${STATUS_LABEL[value]}</option>`).join('')}
              </select>
            </label>
            <label class="detail-field">标签
              <input id="de-tags" type="text" value="${esc((t.tags || []).join(', '))}" placeholder="逗号分隔">
            </label>
            <label class="detail-field">来源
              <input id="de-source" type="text" value="${esc(t.source || '')}" placeholder="任务来源">
            </label>
            <label class="detail-field">截止时间
              <input id="de-deadline" type="datetime-local" value="${t.deadline ? esc(t.deadline.slice(0, 16)) : ''}">
            </label>
            <label class="detail-field">计划开始
              <input id="de-planned-start" type="datetime-local" value="${t.planned_start ? esc(t.planned_start.slice(0, 16)) : ''}">
            </label>
            <label class="detail-field">预计耗时（小时）
              <input id="de-duration" type="number" min="0" step="0.25" value="${t.duration != null ? formatDurationHours(t.duration) : ''}" placeholder="1">
            </label>
            <label class="detail-field">人员
              <input id="de-people" type="text" value="${esc((t.people || []).join(', '))}" placeholder="逗号分隔">
            </label>
            <label class="detail-field">地点
              <input id="de-location" type="text" value="${esc(t.location || '')}" placeholder="会议室/远程">
            </label>
          </div>
        </section>
        <section class="detail-block">
          <h3 class="detail-section-title"><span><i data-lucide="git-branch"></i>任务关系</span><button type="button" class="btn btn-xs btn-secondary" data-action="add-link"><i data-lucide="plus"></i>添加</button></h3>
          <div id="detail-links">加载中…</div>
        </section>
      </form>
      <aside class="detail-sidebar" aria-label="卡片操作">
        <button type="submit" form="detail-edit-form" class="btn btn-primary detail-save"><i data-lucide="save"></i>保存更改</button>
        <h3>文档</h3>
        <button type="button" class="detail-side-action" data-action="markdown" data-field="plan"><i data-lucide="list-checks"></i>计划</button>
        <button type="button" class="detail-side-action" data-action="markdown" data-field="log"><i data-lucide="notebook-pen"></i>日志</button>
        <button type="button" class="detail-side-action" data-action="markdown" data-field="review"><i data-lucide="search-check"></i>复盘</button>
        <h3>操作</h3>
        <button type="button" class="detail-side-action danger" data-action="delete"><i data-lucide="trash-2"></i>删除</button>
      </aside>
    </div>`;
  refreshIcons(container);
  loadDetailLinks(t.id);
}

async function loadDetailLinks(taskId) {
  const container = document.getElementById('detail-links');
  try {
    const allLinks = await API.listAllLinks().catch(() => []);
    const links = allLinks.filter(lnk => lnk.from_task_id === taskId || lnk.to_task_id === taskId);

    if (links.length === 0) {
      container.innerHTML = '<p class="detail-muted">暂无链接</p>';
      return;
    }

    let html = '';
    for (const lnk of links) {
      const label = LINK_LABEL[lnk.link_type] || lnk.link_type;
      const dir = lnk.from_task_id === taskId ? '→' : '←';
      const otherId = lnk.from_task_id === taskId ? lnk.to_task_id : lnk.from_task_id;
      html += `<div class="detail-rel">`;
      html += `<span>${label} ${dir} </span>`;
      html += `<a href="#" class="clickable" data-task-id="${otherId}">#${otherId}</a>`;
      if (lnk.note) html += ` <span class="detail-rel-note">— ${esc(lnk.note)}</span>`;
      html += ` <button type="button" class="btn btn-sm btn-danger detail-rel-delete" data-delete-link="${lnk.id}">删除</button>`;
      html += `</div>`;
    }
    container.innerHTML = html;

    container.querySelectorAll('[data-delete-link]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await API.deleteLink(parseInt(btn.dataset.deleteLink));
        toast('链接已删除', 'success');
        loadDetailLinks(taskId);
      });
    });
  } catch (e) {
    container.innerHTML = `<p class="detail-error">${esc(e.message)}</p>`;
  }
}

function bindDetailActions(t) {
  const container = document.getElementById('detail-body');

  document.getElementById('detail-edit-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = container.querySelector('.detail-save');
    const title = document.getElementById('de-title').value.trim();
    if (!title) return;
    const data = {
      title,
      description: document.getElementById('de-description').value.trim() || null,
      task_type: document.getElementById('de-task-type').value,
      status: document.getElementById('de-status').value,
      tags: parseCsv(document.getElementById('de-tags').value),
      source: document.getElementById('de-source').value.trim() || null,
      planned_start: document.getElementById('de-planned-start').value
        ? new Date(document.getElementById('de-planned-start').value).toISOString() : null,
      deadline: document.getElementById('de-deadline').value
        ? new Date(document.getElementById('de-deadline').value).toISOString() : null,
      duration: durationHoursToMinutes(document.getElementById('de-duration').value),
      people: parseCsv(document.getElementById('de-people').value),
      location: document.getElementById('de-location').value.trim() || null,
    };
    button.disabled = true;
    button.textContent = '保存中…';
    try {
      const updated = await API.updateTask(t.id, data);
      toast('任务已更新', 'success');
      renderDetail(updated, container);
      bindDetailActions(updated);
      refreshActiveView();
    } catch (err) {
      toast(err.message, 'error');
      button.disabled = false;
      button.innerHTML = '<i data-lucide="save"></i>保存更改';
      refreshIcons(button);
    }
  });

  container.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      if (action === 'set-status') {
        await API.updateTask(t.id, { status: btn.dataset.newStatus });
        toast(`状态已更新为「${STATUS_LABEL[btn.dataset.newStatus]}」`, 'success');
        document.getElementById('modal-detail').close();
        refreshActiveView();
      } else if (action === 'markdown') {
        openMdEditorForTask(t.id, btn.dataset.field);
      } else if (action === 'add-link') {
        showInlineLinkForm(t, btn);
      } else if (action === 'delete') {
        if (!confirm('确定要删除此任务及其所有链接？')) return;
        try {
          await API.deleteTask(t.id);
          const ids = JSON.parse(localStorage.getItem('taskmana_task_ids') || '[]');
          localStorage.setItem('taskmana_task_ids', JSON.stringify(ids.filter(x => x !== t.id)));
          toast('任务已删除', 'success');
          document.getElementById('modal-detail').close();
          refreshActiveView();
        } catch (err) { toast(err.message, 'error'); }
      }
    });
  });

}

function showInlineLinkForm(t, triggerBtn) {
  const linksDiv = document.getElementById('detail-links');
  // Remove any existing inline form
  const old = linksDiv.querySelector('.inline-link-form');
  if (old) old.remove();

  const form = document.createElement('div');
  form.className = 'inline-link-form';
  form.innerHTML = `
    <div class="detail-rel inline-link-row">
      <input class="inline-link-target" type="number" id="il-target" placeholder="目标ID" min="1">
      <select class="inline-link-type" id="il-type">
        <option value="blocks">🚫 阻塞</option>
        <option value="contains">📦 包含</option>
        <option value="derives">🌱 派生</option>
      </select>
      <button type="button" class="btn btn-xs btn-primary" id="il-submit">确认</button>
      <button type="button" class="btn btn-xs btn-secondary" id="il-cancel">取消</button>
    </div>
  `;
  linksDiv.appendChild(form);

  document.getElementById('il-cancel').addEventListener('click', () => form.remove());
  document.getElementById('il-submit').addEventListener('click', async () => {
    const toId = parseInt(document.getElementById('il-target').value);
    const type = document.getElementById('il-type').value;
    if (!toId) { toast('请输入目标 ID', 'error'); return; }
    const btn = document.getElementById('il-submit');
    btn.disabled = true; btn.textContent = '…';
    try {
      const result = await API.createLink({ from_task_id: t.id, to_task_id: toId, link_type: type });
      const ids = JSON.parse(localStorage.getItem('taskmana_link_ids') || '[]');
      ids.push(result.id);
      localStorage.setItem('taskmana_link_ids', JSON.stringify(ids));
      toast('链接已添加', 'success');
      form.remove();
      loadDetailLinks(t.id);
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; btn.textContent = '确认'; }
  });
  document.getElementById('il-target').focus();
}

/* ═══════════════════════════════════════════════════════════════════════════
   GRAPH VIEW (Cytoscape.js)
   ═══════════════════════════════════════════════════════════════════════════ */
async function renderGraph() {
  /* destroy previous instance if any */
  if (cyInstance) { cyInstance.destroy(); cyInstance = null; }

  const container = document.getElementById('graph-cy');
  container.innerHTML = '<div class="graph-state"><span class="spinner"></span></div>';

  try {
    /* fetch all tasks & links from API (not localStorage) */
    const [tasks, links] = await Promise.all([
      API.listAllTasks().catch(() => []),
      API.listAllLinks().catch(() => []),
    ]);

    if (tasks.length === 0) {
      container.innerHTML = '<div class="graph-state">📋 暂无任务，点击「＋ 新建任务」开始</div>';
      return;
    }

    /* build Cytoscape elements */
    const elements = [];
    const taskIdSet = new Set(tasks.map(t => t.id));

    for (const t of tasks) {
      // Compute node size: base on connections (we'll update after building edges)
      const tagCount = (t.tags || []).length;
      elements.push({
        data: {
          id: 't' + t.id,
          label: '',  /* no labels by default — Obsidian style */
          fullDesc: t.description || '',
          title: t.title || '',
          label: (t.title || t.description || '#').slice(0, 16),
          status: t.status,
          taskType: t.task_type,
          tags: (t.tags || []).join(', '),
          taskId: t.id,
        },
        classes: `status-${t.status}`,
      });
    }

    for (const lnk of links) {
      if (!taskIdSet.has(lnk.from_task_id) || !taskIdSet.has(lnk.to_task_id)) continue;

      elements.push({
        data: {
          id: 'e' + lnk.id,
          source: 't' + lnk.from_task_id,
          target: 't' + lnk.to_task_id,
          linkType: lnk.link_type,
          note: lnk.note || '',
        },
        classes: `edge-${lnk.link_type}`,
      });
    }

    container.innerHTML = '';

    /* add zoom controls (attach to graph-container, not cy container) */
    addGraphControls(document.getElementById('graph-container'));

    /* build legend (wrap in try-catch to not break main render) */
    try { buildGraphLegend(links); } catch (_) {}

    /* guard: Cytoscape loaded? */
    if (typeof cytoscape === 'undefined') {
      container.innerHTML = '<div class="graph-state error">Cytoscape.js 未加载，请检查网络连接</div>';
      return;
    }

    /* create Cytoscape instance — Obsidian style */
    const isDark = document.documentElement.dataset.theme === 'dark';
    const bgColor = isDark ? '#0f1119' : '#f8f9fc';
    const textColor = isDark ? '#e4e6f0' : '#1e2140';

    /* Vibrant kanban colors (same as card gradient bars) */
    const nodeColors = {
      todo:         isDark ? '#7a7f94' : '#c4c8d4',
      in_progress:  isDark ? '#54a0ff' : '#54a0ff',
      blocked:      isDark ? '#e17055' : '#e17055',
      done:         isDark ? '#1dd1a1' : '#1dd1a1',
      paused:       isDark ? '#a29bfe' : '#a29bfe',
      cancelled:    isDark ? '#6a6e82' : '#b2b8c8',
    };

    cyInstance = cytoscape({
      container,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'label': 'data(label)',
            'font-size': '9px',
            'text-valign': 'bottom',
            'text-halign': 'center',
            'text-margin-y': 4,
            'color': isDark ? '#a0a4bc' : '#9a9eb5',
            'text-wrap': 'wrap',
            'text-max-width': '70px',
            'width': 12,
            'height': 12,
            'border-width': 1.5,
            'border-color': bgColor,
            'background-opacity': 0.85,
            'transition-property': 'width,height,background-opacity,border-width',
            'transition-duration': '0.25s',
            'transition-timing-function': 'ease-out',
          },
        },
        { selector: 'node.status-todo',         style: { 'background-color': nodeColors.todo } },
        { selector: 'node.status-in_progress',  style: { 'background-color': nodeColors.in_progress } },
        { selector: 'node.status-blocked',      style: { 'background-color': nodeColors.blocked } },
        { selector: 'node.status-done',         style: { 'background-color': nodeColors.done, 'background-opacity': 0.65 } },
        { selector: 'node.status-paused',       style: { 'background-color': nodeColors.paused } },
        { selector: 'node.status-cancelled',    style: { 'background-color': nodeColors.cancelled, 'background-opacity': 0.4 } },
        /* Connect-mode source node */
        {
          selector: 'node.connect-source',
          style: {
            'border-color': '#feca57',
            'border-width': 4,
            'background-opacity': 1,
          },
        },
        /* Hover: subtle enlarge */
        {
          selector: 'node.hover',
          style: {
            'width': 18,
            'height': 18,
            'border-width': 3,
            'border-color': isDark ? '#feca57' : '#ff9f43',
            'background-opacity': 1,
          },
        },
        /* Connected neighbors on hover */
        {
          selector: 'node.neighbor',
          style: {
            'width': 15,
            'height': 15,
            'background-opacity': 0.9,
            'border-width': 2,
            'border-color': isDark ? '#feca57' : '#ff9f43',
          },
        },
        /* Dim unrelated nodes */
        {
          selector: 'node.dimmed',
          style: {
            'background-opacity': 0.15,
            'border-opacity': 0.15,
          },
        },
        /* Edges: visible, with arrows */
        {
          selector: 'edge',
          style: {
            'curve-style': 'bezier',
            'target-arrow-shape': 'triangle',
            'arrow-scale': 0.5,
            'width': 0.5,
            'opacity': 0.7,
            'line-color': isDark ? '#5a5f7a' : '#b0b5c8',
            'target-arrow-color': isDark ? '#5a5f7a' : '#b0b5c8',
            'transition-property': 'width,opacity',
            'transition-duration': '0.2s',
          },
        },
        /* Edges connected to hovered node */
        {
          selector: 'edge.hover-edge',
          style: {
            'width': 1.2,
            'opacity': 0.6,
          },
        },
        /* Dim unrelated edges */
        {
          selector: 'edge.dimmed',
          style: {
            'opacity': 0.03,
          },
        },
        /* Edge hover — enlarge for easier clicking */
        {
          selector: 'edge.edge-hover',
          style: {
            'width': 3,
            'opacity': 1,
          },
        },
        /* Edge colors by type */
        { selector: 'edge.edge-contains', style: { 'line-color': isDark ? '#7a7f90' : '#a4a8b8', 'target-arrow-color': isDark ? '#7a7f90' : '#a4a8b8' } },
        { selector: 'edge.edge-blocks',   style: { 'line-color': isDark ? '#e17055' : '#e17055', 'target-arrow-color': isDark ? '#e17055' : '#e17055', 'line-style': 'dashed', 'line-dash-pattern': [6, 8] } },
        { selector: 'edge.edge-derives',  style: { 'line-color': isDark ? '#a29bfe' : '#a29bfe', 'target-arrow-color': isDark ? '#a29bfe' : '#a29bfe', 'line-style': 'dashed', 'line-dash-pattern': [2, 12] } },
      ],
      layout: {
        name: 'cose',
        animate: true,
        animationDuration: 1200,
        nodeRepulsion: () => 4000,
        idealEdgeLength: () => 50,
        gravity: 0.4,
        numIter: 3000,
        coolingFactor: 0.95,
        initialEnergyOnIncremental: 0.3,
      },
      wheelSensitivity: 0.2,
      minZoom: 0.2,
      maxZoom: 3,
    });
    window.cy = cyInstance; /* expose for debugging */

    /* ── Obsidian-style continuous force simulation ── */
    let simRAF;
    const sim = {
      repulsion: 3000,
      spring: 0.0008,
      springLen: 80,
      gravity: 0.0004,
      damping: 0.85,
      maxSpeed: 0.6,
      padding: 40,
      boundaryForce: 0.08,
    };

    function startSimulation() {
      function tick() {
        if (!cyInstance || cyInstance.destroyed()) { simRAF = null; return; }

        const nodes = cyInstance.nodes();
        const edges = cyInstance.edges();
        const N = nodes.length;
        if (N === 0) { simRAF = requestAnimationFrame(tick); return; }

        /* Circular boundary */
        const extent = cyInstance.extent();
        const cx = (extent.x1 + extent.x2) / 2;
        const cy = (extent.y1 + extent.y2) / 2;
        const radius = Math.min(extent.x2 - extent.x1, extent.y2 - extent.y1) / 2 - sim.padding;
        const forces = {};

        // Init forces
        for (let i = 0; i < N; i++) { forces[nodes[i].id()] = { x: 0, y: 0 }; }

        // Repulsion between all node pairs
        for (let i = 0; i < N; i++) {
          const a = nodes[i];
          const pa = a.position();
          for (let j = i + 1; j < N; j++) {
            const b = nodes[j];
            const pb = b.position();
            const dx = pa.x - pb.x;
            const dy = pa.y - pb.y;
            const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 0.5);
            const f = sim.repulsion / (dist * dist);
            const fx = (dx / dist) * f;
            const fy = (dy / dist) * f;
            forces[a.id()].x += fx;  forces[a.id()].y += fy;
            forces[b.id()].x -= fx;  forces[b.id()].y -= fy;
          }
        }

        // Spring attraction along edges
        for (let k = 0; k < edges.length; k++) {
          const e = edges[k];
          const s = e.source(), t = e.target();
          const ps = s.position(), pt = t.position();
          const dx = pt.x - ps.x, dy = pt.y - ps.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist === 0) continue;
          const displacement = dist - sim.springLen;
          const f = sim.spring * displacement;
          const fx = (dx / dist) * f, fy = (dy / dist) * f;
          forces[s.id()].x += fx;  forces[s.id()].y += fy;
          forces[t.id()].x -= fx;  forces[t.id()].y -= fy;
        }

        // Apply forces with boundary & gravity
        for (let i = 0; i < N; i++) {
          const n = nodes[i];
          const id = n.id();
          const p = n.position();

          // Center gravity (toward circle center)
          forces[id].x += (cx - p.x) * sim.gravity;
          forces[id].y += (cy - p.y) * sim.gravity;

          // Circular boundary: push inward when outside circle
          const dxc = p.x - cx, dyc = p.y - cy;
          const distFromCenter = Math.sqrt(dxc * dxc + dyc * dyc);
          if (distFromCenter > radius && distFromCenter > 0) {
            const overlap = distFromCenter - radius;
            forces[id].x -= (dxc / distFromCenter) * overlap * sim.boundaryForce;
            forces[id].y -= (dyc / distFromCenter) * overlap * sim.boundaryForce;
          }

          // Clamp speed, apply with damping
          const speed = Math.sqrt(forces[id].x ** 2 + forces[id].y ** 2);
          if (speed > sim.maxSpeed) {
            forces[id].x = (forces[id].x / speed) * sim.maxSpeed;
            forces[id].y = (forces[id].y / speed) * sim.maxSpeed;
          }
          n.position({
            x: p.x + forces[id].x * sim.damping,
            y: p.y + forces[id].y * sim.damping,
          });
        }

        simRAF = requestAnimationFrame(tick);
      }
      simRAF = requestAnimationFrame(tick);
    }
    startSimulation();
    cyInstance.on('destroy', () => { if (simRAF) cancelAnimationFrame(simRAF); });

    /* ── Obsidian-style hover: highlight neighbors, dim others ── */
    const floatingLabel = document.createElement('div');
    floatingLabel.className = 'graph-floating-label';
    container.appendChild(floatingLabel);

    cyInstance.on('mouseover', 'node', evt => {
      const node = evt.target;

      // Apply classes
      node.addClass('hover');
      const neighbors = node.neighborhood().nodes();
      neighbors.addClass('neighbor');

      // Dim everything else
      cyInstance.nodes().not(node).not(neighbors).addClass('dimmed');

      // Highlight connected edges
      node.connectedEdges().addClass('hover-edge');
      cyInstance.edges().not(node.connectedEdges()).addClass('dimmed');

      // Show floating label
      const statusLabel = STATUS_LABEL[node.data('status')] || '';
      const typeIcon = TYPE_ICON[node.data('taskType')] || '';
      const displayText = node.data('title') || node.data('fullDesc');
      floatingLabel.innerHTML = `
        <span class="fl-id">#${node.data('taskId')}</span>
        ${typeIcon} ${esc(displayText)}
        <span class="fl-meta">${statusLabel}${node.data('tags') ? ' · ' + esc(node.data('tags')) : ''}</span>
      `;
      floatingLabel.style.display = 'block';
    });

    cyInstance.on('mousemove', 'node', evt => {
      const rect = container.getBoundingClientRect();
      floatingLabel.style.left = (evt.originalEvent.clientX - rect.left + 18) + 'px';
      floatingLabel.style.top = (evt.originalEvent.clientY - rect.top - 10) + 'px';
    });

    cyInstance.on('mouseout', 'node', () => {
      cyInstance.nodes().removeClass('hover neighbor dimmed');
      cyInstance.edges().removeClass('hover-edge dimmed');
      floatingLabel.style.display = 'none';
    });

    /* node click → detail modal (or connect mode) */
    cyInstance.on('tap', 'node', evt => {
      const node = evt.target;
      if (connectModeActive) {
        _handleConnectNodeClick(node, container);
      } else {
        openDetailModal(node.data('taskId'));
      }
    });

    /* edge hover — enlarge for easier clicking */
    cyInstance.on('mouseover', 'edge', evt => {
      if (connectModeActive) return;
      evt.target.addClass('edge-hover');
    });
    cyInstance.on('mouseout', 'edge', evt => {
      evt.target.removeClass('edge-hover');
    });

    /* edge click → edit/delete popover */
    cyInstance.on('tap', 'edge', evt => {
      if (connectModeActive) return;
      const edge = evt.target;
      _showEdgePopover(edge, evt.originalEvent, container);
    });

    /* tap on background → close popovers (but not when clicking popover itself) */
    cyInstance.on('tap', evt => {
      if (evt.target === cyInstance) {
        // Don't close if the click was on a graph popover
        const domTarget = evt.originalEvent && evt.originalEvent.target;
        if (domTarget && domTarget.closest('.graph-link-popover, .graph-edge-popover')) return;
        _closeGraphPopover();
      }
    });

    /* Escape key → cancel connect mode or close popover */
    const escHandler = (e) => {
      if (e.key === 'Escape') {
        if (connectModeActive) {
          _deactivateConnectMode(container);
          const btn = document.querySelector('#graph-container [data-connect-mode]');
          if (btn) btn.classList.remove('active');
        } else {
          _closeGraphPopover();
        }
      }
    };
    document.addEventListener('keydown', escHandler);
    cyInstance.on('destroy', () => document.removeEventListener('keydown', escHandler));

  } catch (e) {
    console.error('renderGraph error:', e);
    container.innerHTML = `<div class="graph-state error">加载图失败: ${esc(e.message || String(e))}</div>`;
  }
}

function addGraphControls(container) {
  const ctrls = document.createElement('div');
  ctrls.className = 'graph-controls';
  ctrls.innerHTML = `
    <button class="graph-ctrl-btn" title="放大" data-zoom="in">＋</button>
    <button class="graph-ctrl-btn" title="缩小" data-zoom="out">−</button>
    <button class="graph-ctrl-btn" title="适应画面" data-zoom="fit">⊡</button>
    <button class="graph-ctrl-btn graph-ctrl-connect" title="连线模式" data-connect-mode>🔗</button>
  `;
  ctrls.querySelector('[data-zoom="in"]').addEventListener('click', () => {
    if (cyInstance) cyInstance.zoom(cyInstance.zoom() * 1.3);
  });
  ctrls.querySelector('[data-zoom="out"]').addEventListener('click', () => {
    if (cyInstance) cyInstance.zoom(cyInstance.zoom() * 0.7);
  });
  ctrls.querySelector('[data-zoom="fit"]').addEventListener('click', () => {
    if (cyInstance) cyInstance.fit(undefined, 40);
  });
  ctrls.querySelector('[data-connect-mode]').addEventListener('click', function() {
    const cyContainer = document.getElementById('graph-cy');
    if (!connectModeActive) {
      _activateConnectMode(cyContainer);
    } else {
      _deactivateConnectMode(cyContainer);
    }
    this.classList.toggle('active', connectModeActive);
  });
  container.appendChild(ctrls);
}

function buildGraphLegend(links) {
  const container = document.getElementById('graph-legend');
  const statuses = [
    { key: 'todo', label: '未开始' },
    { key: 'in_progress', label: '进行中' },
    { key: 'blocked', label: '阻塞' },
    { key: 'done', label: '已完成' },
    { key: 'paused', label: '已暂停' },
    { key: 'cancelled', label: '已取消' },
  ];
  const linkTypes = [
    { key: 'contains', label: '包含', cls: 'legend-line-contains' },
    { key: 'blocks', label: '阻塞', cls: 'legend-line-blocks' },
    { key: 'derives', label: '派生', cls: 'legend-line-derives' },
  ];

  let html = '<div class="legend-toggle" id="legend-toggle">📊 图例 ▾</div>';
  html += '<div class="legend-body">';
  for (const s of statuses) {
    html += `<div class="legend-item"><span class="legend-dot legend-dot-${s.key}"></span>${s.label}</div>`;
  }
  const hasTypes = new Set(links.map(l => l.link_type));
  for (const lt of linkTypes) {
    if (hasTypes.has(lt.key) || links.length === 0) {
      html += `<div class="legend-item"><span class="legend-line ${lt.cls}"></span>${lt.label}</div>`;
    }
  }
  if (links.length === 0) {
    // show all link types in legend when no links exist
  }
  html += '</div>';
  container.innerHTML = html;
  container.classList.add('collapsed');
  document.getElementById('legend-toggle').addEventListener('click', () => {
    container.classList.toggle('collapsed');
  });
}

/* ── Connect Mode Helpers ─────────────────────────────────────────────── */
let _connectSourceNode = null;
let _connectBanner = null;
let _graphPopover = null;

function _activateConnectMode(container) {
  connectModeActive = true;
  container.classList.add('graph-connect-mode');
  if (!_connectBanner) {
    _connectBanner = document.createElement('div');
    _connectBanner.className = 'graph-connect-banner';
    container.appendChild(_connectBanner);
  }
  _connectBanner.innerHTML = '🔗 连线模式：点击起始节点，再点击目标节点 · <kbd>ESC</kbd> 取消';
  _connectBanner.style.display = 'block';
  _connectSourceNode = null;
  if (cyInstance && !cyInstance.destroyed()) {
    cyInstance.nodes().removeClass('connect-source');
  }
}

function _deactivateConnectMode(container) {
  connectModeActive = false;
  container.classList.remove('graph-connect-mode');
  if (_connectBanner) _connectBanner.style.display = 'none';
  if (cyInstance && !cyInstance.destroyed()) {
    cyInstance.nodes().removeClass('connect-source');
  }
  _connectSourceNode = null;
  _closeGraphPopover();
}

function _handleConnectNodeClick(node, container) {
  if (!_connectSourceNode) {
    _connectSourceNode = node;
    node.addClass('connect-source');
    if (_connectBanner) {
      _connectBanner.innerHTML = `🔗 已选择 <b>#${node.data('taskId')}</b> — 请点击目标节点 · <kbd>ESC</kbd> 取消`;
    }
  } else if (_connectSourceNode.id() === node.id()) {
    _connectSourceNode.removeClass('connect-source');
    _connectSourceNode = null;
    if (_connectBanner) {
      _connectBanner.innerHTML = '🔗 连线模式：点击起始节点，再点击目标节点 · <kbd>ESC</kbd> 取消';
    }
  } else {
    _showLinkTypePopover(_connectSourceNode, node, container);
  }
}

function _showLinkTypePopover(sourceNode, targetNode, container) {
  _closeGraphPopover();

  const fromId = sourceNode.data('taskId');
  const toId = targetNode.data('taskId');
  const fromTitle = sourceNode.data('title') || `#${fromId}`;
  const toTitle = targetNode.data('title') || `#${toId}`;

  // Compute popover position (midpoint)
  const sp = sourceNode.renderedPosition();
  const tp = targetNode.renderedPosition();
  const mx = (sp.x + tp.x) / 2;
  const my = (sp.y + tp.y) / 2;

  const popover = document.createElement('div');
  popover.className = 'graph-link-popover';
  popover.innerHTML = `
    <div class="graph-popover-header">新建链接</div>
    <div class="graph-popover-path">${esc(fromTitle)} → ${esc(toTitle)}</div>
    <div class="graph-popover-field">
      <label>类型</label>
      <select class="gp-link-type">
        <option value="contains">📦 包含</option>
        <option value="blocks">🚫 阻塞</option>
        <option value="derives">🌱 派生</option>
      </select>
    </div>
    <div class="graph-popover-field">
      <label>备注（可选）</label>
      <input type="text" class="gp-link-note" placeholder="备注…">
    </div>
    <div class="graph-popover-actions">
      <button class="btn btn-xs btn-primary gp-btn-confirm">确认</button>
      <button class="btn btn-xs btn-secondary gp-btn-cancel">取消</button>
    </div>
  `;
  popover.style.left = mx + 'px';
  popover.style.top = (my + 20) + 'px';
  container.appendChild(popover);
  _graphPopover = popover;

  // Stop events from reaching Cytoscape canvas (fixes select dropdowns, button clicks)
  ['mousedown', 'pointerdown', 'touchstart'].forEach(evtName => {
    popover.addEventListener(evtName, e => e.stopPropagation());
  });

  popover.querySelector('.gp-btn-cancel').addEventListener('click', () => {
    _closeGraphPopover();
    if (_connectSourceNode) {
      _connectSourceNode.removeClass('connect-source');
      _connectSourceNode = null;
    }
    if (_connectBanner) {
      _connectBanner.innerHTML = '🔗 连线模式：点击起始节点，再点击目标节点 · <kbd>ESC</kbd> 取消';
    }
  });

  popover.querySelector('.gp-btn-confirm').addEventListener('click', async () => {
    const type = popover.querySelector('.gp-link-type').value;
    const note = popover.querySelector('.gp-link-note').value.trim() || null;
    const btn = popover.querySelector('.gp-btn-confirm');
    btn.disabled = true; btn.textContent = '…';
    try {
      await API.createLink({ from_task_id: fromId, to_task_id: toId, link_type: type, note });
      toast('链接已创建', 'success');
      _deactivateConnectMode(container);
      const connectBtn = document.querySelector('#graph-container [data-connect-mode]');
      if (connectBtn) connectBtn.classList.remove('active');
      renderGraph();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = '确认';
    }
  });

  popover.querySelector('.gp-link-type').focus();
}

/* ── Edge Popover (Edit / Delete) ─────────────────────────────────────── */
function _showEdgePopover(edge, originalEvent, container) {
  _closeGraphPopover();

  const linkId = parseInt(edge.data('id').replace('e', ''));
  const linkType = edge.data('linkType');
  const note = edge.data('note') || '';
  const sourceId = edge.source().data('taskId');
  const targetId = edge.target().data('taskId');
  const sourceTitle = edge.source().data('title') || `#${sourceId}`;
  const targetTitle = edge.target().data('title') || `#${targetId}`;

  const rect = container.getBoundingClientRect();
  let x, y;
  if (originalEvent && originalEvent.clientX != null) {
    x = originalEvent.clientX - rect.left;
    y = originalEvent.clientY - rect.top;
  } else {
    // Fallback: use edge's rendered midpoint
    const mp = edge.midpoint();
    x = mp.x;
    y = mp.y;
  }

  const popover = document.createElement('div');
  popover.className = 'graph-edge-popover';
  popover.innerHTML = `
    <div class="graph-popover-header">编辑链接</div>
    <div class="graph-popover-path">${esc(sourceTitle)} → ${esc(targetTitle)}</div>
    <div class="graph-popover-field">
      <label>类型</label>
      <select class="gp-link-type">
        <option value="contains"${linkType === 'contains' ? ' selected' : ''}>📦 包含</option>
        <option value="blocks"${linkType === 'blocks' ? ' selected' : ''}>🚫 阻塞</option>
        <option value="derives"${linkType === 'derives' ? ' selected' : ''}>🌱 派生</option>
      </select>
    </div>
    <div class="graph-popover-field">
      <label>备注</label>
      <input type="text" class="gp-link-note" placeholder="备注…" value="${esc(note)}">
    </div>
    <div class="graph-popover-actions">
      <button class="btn btn-xs btn-primary gp-btn-save">💾 保存</button>
      <button class="btn btn-xs btn-danger gp-btn-delete">🗑 删除</button>
      <button class="btn btn-xs btn-secondary gp-btn-close">✕</button>
    </div>
  `;
  // Clamp position within container
  popover.style.left = Math.min(x, rect.width - 280) + 'px';
  popover.style.top = Math.min(y + 14, rect.height - 200) + 'px';
  container.appendChild(popover);
  _graphPopover = popover;

  // Stop events from reaching Cytoscape canvas (fixes select dropdowns, button clicks)
  ['mousedown', 'pointerdown', 'touchstart'].forEach(evtName => {
    popover.addEventListener(evtName, e => e.stopPropagation());
  });

  popover.querySelector('.gp-btn-close').addEventListener('click', () => _closeGraphPopover());

  popover.querySelector('.gp-btn-save').addEventListener('click', async () => {
    const newType = popover.querySelector('.gp-link-type').value;
    const newNote = popover.querySelector('.gp-link-note').value.trim() || null;
    const btn = popover.querySelector('.gp-btn-save');
    btn.disabled = true; btn.textContent = '…';
    try {
      await API.updateLink(linkId, { link_type: newType, note: newNote });
      toast('链接已更新', 'success');
      _closeGraphPopover();
      renderGraph();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = '💾 保存';
    }
  });

  popover.querySelector('.gp-btn-delete').addEventListener('click', async () => {
    if (!confirm('确定删除此链接？')) return;
    const btn = popover.querySelector('.gp-btn-delete');
    btn.disabled = true; btn.textContent = '…';
    try {
      await API.deleteLink(linkId);
      toast('链接已删除', 'success');
      _closeGraphPopover();
      renderGraph();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = '🗑 删除';
    }
  });

  popover.querySelector('.gp-link-type').focus();
}

function _closeGraphPopover() {
  if (_graphPopover) {
    _graphPopover.remove();
    _graphPopover = null;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   MARKDOWN EDITOR (Vditor)
   ═══════════════════════════════════════════════════════════════════════════ */
let _mdEditorInstance = null;
let _mdTaskId = null;
let _mdField = null;
let _mdOriginalContent = null;

const MD_FIELD_LABELS = { plan: '📋 计划', log: '📝 日志', review: '🔍 复盘' };

async function openMdEditorForTask(taskId, field) {
  const modal = document.getElementById('modal-md');
  const container = document.getElementById('md-editor-container');
  const titleEl = document.getElementById('modal-md-title');

  titleEl.textContent = `加载中…`;
  container.innerHTML = '<div class="md-editor-loading"><span class="spinner"></span> 加载编辑器…</div>';
  modal.showModal();

  try {
    const t = await API.readTask(taskId);
    const content = t[field] || '';
    _mdTaskId = taskId;
    _mdField = field;
    _mdOriginalContent = content;
    titleEl.textContent = `任务 #${taskId} — ${MD_FIELD_LABELS[field] || field}`;

    /* Destroy previous instance if any */
    if (_mdEditorInstance) {
      try { _mdEditorInstance.destroy(); } catch (_) {}
      _mdEditorInstance = null;
    }

    container.innerHTML = '';
    const isDarkTheme = document.documentElement.dataset.theme === 'dark';

    _mdEditorInstance = new Vditor('md-editor-container', {
      mode: 'wysiwyg',
      theme: isDarkTheme ? 'dark' : 'classic',
      height: '100%',
      minHeight: 0,
      value: content || '',
      placeholder: '请输入内容…',
      cache: { enable: false },
      counter: { enable: true, type: 'text' },
      after: () => _mdEditorInstance?.setTheme(
        isDarkTheme ? 'dark' : 'classic',
        isDarkTheme ? 'dark' : 'light',
      ),
      upload: {
        url: '/api/images',
        fieldName: 'file',
        headers: (() => {
          const token = API.getToken();
          return token ? { Authorization: 'Bearer ' + token } : {};
        })(),
        format: (files, responseText) => {
          const res = JSON.parse(responseText);
          const data = { msg: '', code: 0, data: { errFiles: [], succMap: {} } };
          data.data.succMap[files[0].name] = res.url;
          return JSON.stringify(data);
        },
      },
      toolbarConfig: { pin: true },
    });
  } catch (err) {
    container.innerHTML = `<div class="md-editor-loading" style="color:var(--danger)">编辑器加载失败: ${esc(err.message || String(err))}</div>`;
    console.error('Vditor init error:', err);
  }
}

async function _saveMdEditor() {
  if (!_mdEditorInstance || !_mdTaskId || !_mdField) return;
  const btn = document.getElementById('btn-md-save');
  btn.disabled = true; btn.textContent = '保存中…';

  try {
    const markdown = _mdEditorInstance.getValue();
    const newContent = markdown.trim() || null;
    const orig = (_mdOriginalContent || '').trim() || null;
    if (newContent === orig) {
      document.getElementById('modal-md').close();
      toast('内容未变更', 'success');
      return;
    }
    await API.updateTask(_mdTaskId, { [_mdField]: newContent });
    document.getElementById('modal-md').close();
    toast(`${MD_FIELD_LABELS[_mdField]} 已保存`, 'success');
    refreshActiveView();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i data-lucide="save"></i>保存';
    refreshIcons(btn);
  }
}

function _closeMdEditor() {
  if (_mdEditorInstance) {
    try { _mdEditorInstance.destroy(); } catch (_) {}
    _mdEditorInstance = null;
  }
  _mdTaskId = null;
  _mdField = null;
  _mdOriginalContent = null;
  const container = document.getElementById('md-editor-container');
  container.innerHTML = '<div class="md-editor-loading"><span class="spinner"></span> 加载编辑器…</div>';
}

/* ═══════════════════════════════════════════════════════════════════════════
   UTILITY
   ═══════════════════════════════════════════════════════════════════════════ */
function esc(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function parseCsv(raw) {
  if (!raw) return [];
  return raw.split(/[,，]/).map(s => s.trim()).filter(Boolean);
}

function formatDurationHours(minutes) {
  return Number((minutes / 60).toFixed(2));
}

function durationHoursToMinutes(hours) {
  return hours === '' ? null : Math.round(Number(hours) * 60);
}

function toast(message, type) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type || ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, 3500);
}
