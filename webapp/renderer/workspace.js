'use strict';

const workspace = (() => {
  const tools = document.querySelectorAll('[data-tool]');
  const panels = document.querySelectorAll('[data-panel]');
  let current = 'view';
  let previousMode = '';

  function showPanel(name, expand = true) {
    current = name;
    if (state.inspectedBlock) closeInspector();
    if (expand && state.sidebarCollapsed) els.toggleSidebar.click();
    for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
    for (const button of tools) {
      button.setAttribute('aria-pressed', String(button.dataset.tool === name));
    }
    els.sidebar.scrollTop = 0;
  }

  function syncMode() {
    const editing = document.body.classList.contains('projection-editing');
    const mode = state.sheetMode ? 'sheet' : editing ? 'edit' : 'preview';
    if (mode === previousMode) return;
    previousMode = mode;
    $('menuPreview').setAttribute('aria-pressed', String(mode === 'preview'));
    $('menuEditProjection').disabled = state.sheetMode;
    $('btnSheetMode').disabled = editing || state.rendering || state.scenePreparing || state.stopping;
    if (state.sheetMode) showPanel('output', false);
    else if (editing || current === 'output') showPanel('view', false);
  }

  function syncSliderFills() {
    for (const input of document.querySelectorAll('.sidebar input[type="range"]')) {
      const min = Number(input.min || 0);
      const max = Number(input.max || 100);
      const val = Number(input.value);
      const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
      input.style.setProperty('--slider-pct', pct + '%');
    }
  }

  function updateStatus() {
    const info = state.info;
    const cpu = state.cpuPreview || state.previewBackend === 'cpu';
    $('toggleStats').textContent = cpu ? 'CPU' : 'GPU';
    $('documentName').textContent = info?.name || '';
    $('statusModel').textContent = info ? Number(info.totalBlocks).toLocaleString() + ' 方块' : '';
    $('startOpen').textContent = state.resourcesLoaded ? '打开文件' : '选择游戏实例';
    $('startOpen').disabled = els.open.disabled;
    document.body.classList.toggle('has-file', !!state.file);
    window.McVersionUi?.syncStatusVersion?.();
    syncSliderFills();
  }

  function showError(message) {
    const notice = $('errorNotice');
    notice.textContent = String(message).split('\n')[0];
    notice.title = '打开控制台查看详情';
    notice.classList.remove('hidden');
  }

  function initialize() {
    for (const tool of tools) {
      tool.addEventListener('click', () => {
        showPanel(tool.dataset.tool);
        if (current === 'search') $('blockSearchQuery').focus();
      });
    }
    $('menuPreview').addEventListener('click', async () => {
      if (state.sheetMode) setSheetMode(false);
      if (window.projectionEditor?.enabled) await window.projectionEditor.toggle(false);
      showPanel('view');
    });
    $('startOpen').addEventListener('click', () => {
      if (state.resourcesLoaded) els.open.click();
      else $('menuMcLink').click();
    });
    $('errorNotice').addEventListener('click', () => setConsoleHidden(false, false));
    $('toggleStats').addEventListener('click', () => {
      const hidden = $('viewportHud').classList.toggle('hidden');
      $('toggleStats').setAttribute('aria-pressed', String(!hidden));
      $('toggleStats').title = hidden ? '显示渲染统计' : '隐藏渲染统计';
    });
    const onRangeEvent = (e) => {
      if (e.target && e.target.matches?.('.sidebar input[type="range"]')) syncSliderFills();
    };
    document.addEventListener('input', onRangeEvent);
    document.addEventListener('change', onRangeEvent);
    updateStatus();
  }

  // 正交投影的行向量与 GpuView.fitOrtho 一致。坐标轴独立于导出画布。
  const axis = document.getElementById('axisWidget').getContext('2d');
  let lastYaw, lastPitch;
  function drawAxes(yaw, pitch) {
    syncSliderFills();
    if (yaw === lastYaw && pitch === lastPitch) return;
    lastYaw = yaw;
    lastPitch = pitch;
    const a = yaw * Math.PI / 180, b = pitch * Math.PI / 180;
    const axes = [
      ['X', '#c84b4b', 'rgba(200, 75, 75, 0.22)', Math.cos(a), -Math.sin(b) * Math.sin(a), -Math.cos(b) * Math.sin(a)],
      ['Y', '#277b59', 'rgba(39, 123, 89, 0.22)', 0, -Math.cos(b), Math.sin(b)],
      ['Z', '#2c6b9e', 'rgba(44, 107, 158, 0.22)', Math.sin(a), Math.sin(b) * Math.cos(a), Math.cos(b) * Math.cos(a)],
    ];
    axis.setTransform(2, 0, 0, 2, 80, 80);
    axis.clearRect(-40, -40, 80, 80);

    // Subtle frosted parchment circular disc backdrop
    axis.beginPath();
    axis.arc(0, 0, 36.5, 0, Math.PI * 2);
    axis.fillStyle = 'rgba(253, 251, 250, 0.86)';
    axis.fill();
    axis.lineWidth = 1;
    axis.strokeStyle = 'rgba(39, 37, 30, 0.14)';
    axis.stroke();

    axis.lineCap = 'round';
    axis.font = '500 10px Inter, Segoe UI, sans-serif';
    axis.textAlign = 'center';
    axis.textBaseline = 'middle';

    // Faint negative axis stubs behind origin
    axis.lineWidth = 1.2;
    for (const [, , faint, x, y] of axes) {
      axis.strokeStyle = faint;
      axis.beginPath();
      axis.moveTo(0, 0);
      axis.lineTo(-x * 13, -y * 13);
      axis.stroke();
    }

    // Origin dot
    axis.beginPath();
    axis.arc(0, 0, 2.2, 0, Math.PI * 2);
    axis.fillStyle = 'rgba(39, 37, 30, 0.35)';
    axis.fill();

    for (const [label, color, , x, y] of axes.sort((p, q) => p[5] - q[5])) {
      axis.strokeStyle = axis.fillStyle = color;
      axis.lineWidth = 2;
      axis.beginPath();
      axis.moveTo(0, 0);
      axis.lineTo(x * 27, y * 27);
      axis.stroke();
      axis.beginPath();
      axis.arc(x * 27, y * 27, 7.6, 0, Math.PI * 2);
      axis.fill();
      axis.lineWidth = 1;
      axis.strokeStyle = 'rgba(253, 251, 250, 0.9)';
      axis.stroke();
      axis.fillStyle = '#fdfbfa';
      axis.fillText(label, x * 27, y * 27 + 0.3);
    }
  }
  return { initialize, showPanel, syncMode, updateStatus, showError, drawAxes };
})();
