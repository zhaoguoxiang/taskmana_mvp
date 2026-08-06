/** TaskMana DHTMLX Gantt adapter. */
const TaskManaGantt = (() => {
  let initialized = false;
  let loading = false;
  let eventIds = [];
  let currentZoom = 'week';

  const STATUS_PROGRESS = {
    todo: 0, blocked: 0, paused: 0, in_progress: 0.5,
    done: 1, cancelled: 0,
  };

  function toIso(value) {
    return value instanceof Date ? value.toISOString() : null;
  }

  function detachEvents() {
    if (typeof gantt === 'undefined') return;
    eventIds.forEach(id => gantt.detachEvent(id));
    eventIds = [];
  }

  function configure() {
    gantt.config.date_format = '%Y-%m-%d %H:%i';
    gantt.config.duration_unit = 'hour';
    gantt.config.row_height = 42;
    gantt.config.bar_height = 22;
    gantt.config.grid_width = 520;
    gantt.config.grid_resize = true;
    gantt.config.order_branch = true;
    gantt.config.order_branch_free = true;
    gantt.config.show_unscheduled = true;
    gantt.config.drag_progress = false;
    gantt.config.columns = [
      { name: 'wbs', label: 'WBS', width: 62, align: 'center' },
      { name: 'text', label: '任务', tree: true, width: 230, resize: true },
      { name: 'status_label', label: '状态', width: 78, align: 'center' },
      { name: 'start_date', label: '开始', width: 74, align: 'center' },
      { name: 'end_date', label: '完成', width: 74, align: 'center' },
    ];
    gantt.templates.task_class = (_start, _end, task) => `gantt-status-${task.status || 'todo'}`;
    gantt.templates.grid_row_class = (_start, _end, task) => task.unscheduled ? 'gantt-unscheduled-row' : '';
    gantt.templates.task_text = (_start, _end, task) => task.text;
    gantt.templates.tooltip_text = (_start, _end, task) => {
      const range = task.unscheduled
        ? '未排程'
        : `${task.start_date.toLocaleString('zh-CN')} → ${task.end_date.toLocaleString('zh-CN')}`;
      return `<b>${esc(task.text)}</b><br>${esc(range)}`;
    };
    setZoom(currentZoom);
  }

  function setZoom(mode) {
    currentZoom = mode;
    const modes = {
      day: {
        scale_unit: 'day', date_scale: '%m/%d', subscales: [{ unit: 'hour', step: 6, date: '%H:%i' }],
        min_column_width: 54,
      },
      week: {
        scale_unit: 'week', date_scale: '%Y 第%W周', subscales: [{ unit: 'day', step: 1, date: '%m/%d' }],
        min_column_width: 42,
      },
      month: {
        scale_unit: 'month', date_scale: '%Y年%m月', subscales: [{ unit: 'week', step: 1, date: '第%W周' }],
        min_column_width: 72,
      },
    };
    Object.assign(gantt.config, modes[mode] || modes.week);
    if (initialized) gantt.render();
  }

  function renderShell(container) {
    container.innerHTML = `
      <section class="gantt-workspace">
        <div class="gantt-toolbar">
          <div class="gantt-zoom" role="group" aria-label="时间尺度">
            <button type="button" data-gantt-zoom="day">日</button>
            <button type="button" class="active" data-gantt-zoom="week">周</button>
            <button type="button" data-gantt-zoom="month">月</button>
          </div>
          <button type="button" class="gantt-tool" data-gantt-today><i data-lucide="calendar-clock"></i><span>今天</span></button>
          <div class="gantt-pane-toggle" role="group" aria-label="甘特区域">
            <button type="button" class="active" data-gantt-pane="grid">任务</button>
            <button type="button" data-gantt-pane="timeline">时间轴</button>
          </div>
          <span class="gantt-hint">拖动任务条调整日期，拖动行调整 WBS，连接端点建立依赖</span>
        </div>
        <div id="gantt-diagnostics"></div>
        <div id="gantt-chart"></div>
      </section>`;
    container.querySelectorAll('[data-gantt-zoom]').forEach(button => {
      button.addEventListener('click', () => {
        container.querySelectorAll('[data-gantt-zoom]').forEach(item => item.classList.remove('active'));
        button.classList.add('active');
        setZoom(button.dataset.ganttZoom);
      });
    });
    container.querySelector('[data-gantt-today]').addEventListener('click', () => gantt.showDate(new Date()));
    container.querySelectorAll('[data-gantt-pane]').forEach(button => {
      button.addEventListener('click', () => {
        container.querySelectorAll('[data-gantt-pane]').forEach(item => item.classList.remove('active'));
        button.classList.add('active');
        container.querySelector('.gantt-workspace').dataset.pane = button.dataset.ganttPane;
      });
    });
    refreshIcons(container);
  }

  function mapPayload(payload) {
    return {
      data: payload.tasks.map(task => {
        const scheduled = Boolean(task.planned_start && task.deadline);
        return {
          id: task.id,
          text: task.title,
          wbs: task.wbs,
          parent: task.parent_task_id || 0,
          start_date: scheduled ? new Date(task.planned_start) : undefined,
          end_date: scheduled ? new Date(task.deadline) : undefined,
          unscheduled: !scheduled,
          type: task.has_children ? gantt.config.types.project : gantt.config.types.task,
          readonly: payload.read_only || task.has_children,
          status: task.status,
          status_label: STATUS_LABEL[task.status] || task.status,
          progress: STATUS_PROGRESS[task.status] || 0,
          open: true,
        };
      }),
      links: payload.links.map(link => ({
        id: link.id,
        source: link.from_task_id,
        target: link.to_task_id,
        type: gantt.config.links.finish_to_start,
      })),
    };
  }

  function showDiagnostics(payload) {
    const container = document.getElementById('gantt-diagnostics');
    if (!container) return;
    if (!payload.diagnostics.length) {
      container.innerHTML = '';
      return;
    }
    const items = payload.diagnostics.map(item => {
      const links = item.link_ids.map(id => `#${id}`).join(', ');
      return `<li>${esc(item.type)} · 链接 ${esc(links)}</li>`;
    }).join('');
    container.innerHTML = `
      <div class="gantt-diagnostic">
        <i data-lucide="triangle-alert"></i>
        <div><strong>历史关系需要修复</strong><p>为避免进一步破坏结构，WBS 和依赖编辑已暂停。</p><ul>${items}</ul></div>
      </div>`;
    refreshIcons(container);
  }

  async function reload() {
    loading = true;
    try {
      const payload = await API.getGantt();
      showDiagnostics(payload);
      gantt.clearAll();
      gantt.config.readonly = payload.read_only;
      gantt.parse(mapPayload(payload));
    } finally {
      loading = false;
    }
  }

  function bindEvents() {
    detachEvents();
    eventIds.push(gantt.attachEvent('onBeforeTaskDrag', id => {
      const task = gantt.getTask(id);
      return !task.readonly && !task.unscheduled;
    }));
    eventIds.push(gantt.attachEvent('onAfterTaskDrag', async id => {
      if (loading) return;
      const task = gantt.getTask(id);
      try {
        await API.updateTask(id, {
          planned_start: toIso(task.start_date),
          deadline: toIso(task.end_date),
        });
        toast('排程已更新', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      await reload();
    }));
    eventIds.push(gantt.attachEvent('onAfterTaskMove', async (id, parent, index) => {
      if (loading) return;
      try {
        await API.moveTaskInWbs(id, { parent_task_id: Number(parent) || null, position: index });
        toast('WBS 已更新', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      await reload();
    }));
    eventIds.push(gantt.attachEvent('onAfterLinkAdd', async (id, link) => {
      if (loading) return;
      try {
        await API.createLink({
          from_task_id: Number(link.source),
          to_task_id: Number(link.target),
          link_type: 'blocks',
        });
        toast('依赖已创建', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      await reload();
    }));
    eventIds.push(gantt.attachEvent('onAfterLinkDelete', async id => {
      if (loading) return;
      try {
        await API.deleteLink(id);
        toast('依赖已删除', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      await reload();
    }));
    eventIds.push(gantt.attachEvent('onTaskClick', id => {
      openDetailModal(Number(id));
      return true;
    }));
  }

  async function render(container) {
    if (typeof gantt === 'undefined') {
      container.innerHTML = '<div class="empty-state">甘特组件加载失败，请检查网络连接</div>';
      return;
    }
    renderShell(container);
    configure();
    bindEvents();
    gantt.init('gantt-chart');
    initialized = true;
    await reload();
  }

  function destroy() {
    detachEvents();
    if (initialized && typeof gantt !== 'undefined') gantt.clearAll();
    initialized = false;
  }

  function rerender() {
    if (initialized && typeof gantt !== 'undefined') gantt.render();
  }

  return { render, destroy, rerender, reload };
})();