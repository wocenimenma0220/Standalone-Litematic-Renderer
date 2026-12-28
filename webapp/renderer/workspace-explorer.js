'use strict';

/**
 * 历史界面批量拖拽组合 + 联动文件夹工作区 + 多投影坐标控制面板。
 * 批量组合或拖入工作区加载时自动进入编辑模式，且编辑模式下光照不主动更新。
 */
(() => {
  const INTERNAL_MIME = 'application/x-litematic-paths';
  const el = (id) => document.getElementById(id);

  let activeTab = 'history'; // 'history' | 'workspace'
  const selectedHistory = new Set();
  const selectedWorkspace = new Set();
  let workspaces = [];
  const workspaceTrees = new Map();
  const collapsedDirs = new Set();

  let placements = [];
  let activePlacementId = null;
  let viewportDragMode = false;
  let viewportDrag = null;
  let internalDragPaths = null;
  let cachedPlacementAtlas = null;
  let placementMeshInitPromise = null;
  let moveSyncQueue = Promise.resolve();

  const api = {
    previewBox: null,
    get placements() { return placements; },
    get workspaces() { return workspaces; },
    mountHistoryItem,
    syncHistorySelectionUi,
    refreshPlacements,
    setPlacements,
    composeBatch,
    composeOntoTarget,
    movePlacementFast,
    removePlacementFast,
    handleInternalDrop,
    handleExternalFilesDrop,
    refreshWorkspaces,
    switchTab,
  };
  window.workspaceExplorer = api;

  function normPathKey(p) {
    return String(p || '').trim().toLowerCase();
  }

  function uniquePaths(list) {
    const out = [];
    const seen = new Set();
    for (const item of list || []) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const k = normPathKey(item);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(item.trim());
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Tab switching (历史 / 工作区)
  // ---------------------------------------------------------------------------

  function switchTab(tab) {
    activeTab = tab === 'workspace' ? 'workspace' : 'history';
    const isWs = activeTab === 'workspace';
    el('railTabHistory')?.setAttribute('aria-selected', String(!isWs));
    el('railTabWorkspace')?.setAttribute('aria-selected', String(isWs));
    el('railHistoryView')?.classList.toggle('hidden', isWs);
    el('railWorkspaceView')?.classList.toggle('hidden', !isWs);
    if (isWs && workspaces.length && !workspaceTrees.size) {
      refreshWorkspaces().catch(() => {});
    }
  }

  el('railTabHistory')?.addEventListener('click', () => switchTab('history'));
  el('railTabWorkspace')?.addEventListener('click', () => switchTab('workspace'));

  // ---------------------------------------------------------------------------
  // History item multi-select + batch drag onto target schematic
  // ---------------------------------------------------------------------------

  function syncHistorySelectionUi() {
    const actions = el('railHistoryActions');
    const badge = el('historySelectCount');
    if (!actions || !badge) return;
    const n = selectedHistory.size;
    actions.classList.toggle('hidden', n === 0);
    badge.textContent = `已选 ${n} 个`;
    for (const row of document.querySelectorAll('#recentHistoryList .recent-history-row')) {
      const p = row.dataset.path;
      const checked = selectedHistory.has(p);
      row.classList.toggle('is-selected', checked);
      const cb = row.querySelector('.rail-check');
      if (cb) cb.checked = checked;
    }
  }

  function startInternalDrag(event, paths) {
    const clean = uniquePaths(paths);
    if (!clean.length || !event.dataTransfer) return;
    internalDragPaths = clean;
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(INTERNAL_MIME, JSON.stringify(clean));
    event.dataTransfer.setData('text/plain', clean.join('\n'));
  }

  function clearDropHighlights() {
    for (const node of document.querySelectorAll('.is-drop-target')) {
      node.classList.remove('is-drop-target');
    }
  }

  function readDraggedPaths(event) {
    if (internalDragPaths && internalDragPaths.length) return internalDragPaths;
    try {
      const raw = event.dataTransfer?.getData(INTERNAL_MIME);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return uniquePaths(parsed);
      }
    } catch { }
    const files = Array.from(event.dataTransfer?.files || []).filter(f => SchematicFormats.accepts(f.name));
    if (files.length) {
      return uniquePaths(files.map(f => window.shellApi.droppedFilePath(f)).filter(Boolean));
    }
    return [];
  }

  function hasSchematicDrag(event) {
    if (internalDragPaths?.length) return true;
    const types = Array.from(event.dataTransfer?.types || []);
    return types.includes(INTERNAL_MIME) || types.includes('Files');
  }

  function mountHistoryItem(list, button, item) {
    const row = document.createElement('div');
    row.className = 'recent-history-row';
    row.dataset.path = item.path || '';
    row.draggable = !!item.path;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'rail-check';
    cb.title = '勾选以批量拖拽或组合加载';
    cb.checked = selectedHistory.has(item.path);
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (!item.path) return;
      if (cb.checked) selectedHistory.add(item.path);
      else selectedHistory.delete(item.path);
      syncHistorySelectionUi();
    });

    button.draggable = false;
    button.addEventListener('click', (e) => {
      if (!item.path) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (selectedHistory.has(item.path)) selectedHistory.delete(item.path);
        else selectedHistory.add(item.path);
        syncHistorySelectionUi();
        return;
      }
      loadFile(item.path).catch(error => log('重新打开历史投影失败：' + error.message, 'err'));
    });

    row.addEventListener('dragstart', (event) => {
      const batch = selectedHistory.has(item.path) && selectedHistory.size > 0
        ? Array.from(selectedHistory)
        : [item.path];
      startInternalDrag(event, batch);
    });
    row.addEventListener('dragend', () => { internalDragPaths = null; clearDropHighlights(); });
    row.addEventListener('dragover', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      clearDropHighlights();
      row.classList.add('is-drop-target');
    });
    row.addEventListener('dragleave', (event) => {
      if (!row.contains(event.relatedTarget)) row.classList.remove('is-drop-target');
    });
    row.addEventListener('drop', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const dropped = readDraggedPaths(event);
      internalDragPaths = null;
      clearDropHighlights();
      if (!dropped.length || !item.path) return;
      composeOntoTarget(item.path, dropped).catch(err => log('批量组合投影失败：' + err.message, 'err'));
    });

    row.append(cb, button);
    list.append(row);
  }

  el('btnHistoryCompose')?.addEventListener('click', () => {
    const list = Array.from(selectedHistory);
    if (!list.length) return;
    selectedHistory.clear();
    syncHistorySelectionUi();
    composeBatch(list, { enterEditMode: true }).catch(err => log('批量组合投影失败：' + err.message, 'err'));
  });
  el('btnHistoryClearSel')?.addEventListener('click', () => {
    selectedHistory.clear();
    syncHistorySelectionUi();
  });

  // ---------------------------------------------------------------------------
  // Linked Workspace Explorer (like Antigravity folder workspace)
  // ---------------------------------------------------------------------------

  function syncWorkspaceSelectionUi() {
    const btn = el('btnWorkspaceCompose');
    if (btn) {
      btn.classList.toggle('hidden', selectedWorkspace.size === 0);
      btn.textContent = `组合 (${selectedWorkspace.size})`;
    }
    for (const row of document.querySelectorAll('#workspaceTreeList .workspace-file-row')) {
      const p = row.dataset.path;
      const checked = selectedWorkspace.has(p);
      row.classList.toggle('is-selected', checked);
      const cb = row.querySelector('.rail-check');
      if (cb) cb.checked = checked;
    }
  }

  function collectFilesFromTree(node, out = []) {
    if (!node) return out;
    if (node.kind === 'file') out.push(node.path);
    else if (Array.isArray(node.children)) {
      for (const child of node.children) collectFilesFromTree(child, out);
    }
    return out;
  }

  async function importAndBatchLoadIntoWorkspace(targetDir, sourcePaths) {
    const clean = uniquePaths(sourcePaths);
    if (!clean.length) return;
    let finalPaths = clean;
    if (targetDir) {
      const imported = await window.workspaceApi.importFiles({ targetDir, files: clean });
      if (Array.isArray(imported?.imported) && imported.imported.length) {
        finalPaths = imported.imported;
      }
      await refreshWorkspaces();
    }
    log(`已向工作区导入并加载 ${finalPaths.length} 个投影，自动进入编辑模式（光照不主动更新）。`, 'ok');
    await composeBatch(finalPaths, { enterEditMode: true, appendIfOpen: !!state.file });
  }

  function renderWorkspaceNode(node, isRoot = false) {
    if (node.kind === 'dir') {
      const wrap = document.createElement('div');
      wrap.className = isRoot ? 'workspace-root' : 'workspace-dir';

      const header = document.createElement('div');
      header.className = 'workspace-dir-header';
      header.dataset.dir = node.path;
      header.title = node.path;

      const isCollapsed = collapsedDirs.has(node.path);
      const chevron = document.createElement('span');
      chevron.className = 'workspace-chevron';
      chevron.textContent = isCollapsed ? '▸' : '▾';

      const label = document.createElement('span');
      label.className = 'workspace-dir-name';
      label.textContent = node.missing ? `${node.name}（不存在）` : node.name;

      const batchBtn = document.createElement('button');
      batchBtn.type = 'button';
      batchBtn.className = 'workspace-icon-btn';
      batchBtn.textContent = '⊞';
      batchBtn.title = '批量组合加载此文件夹下的全部投影（进入编辑模式）';
      batchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const files = collectFilesFromTree(node);
        if (!files.length) { log('该文件夹下没有投影文件。'); return; }
        composeBatch(files.slice(0, 64), { enterEditMode: true }).catch(err => log('批量加载失败：' + err.message, 'err'));
      });

      header.append(chevron, label, batchBtn);

      if (isRoot) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'workspace-icon-btn';
        removeBtn.textContent = '×';
        removeBtn.title = '取消联动此工作区（不会删除磁盘文件）';
        removeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            const res = await window.workspaceApi.remove(node.path);
            workspaces = res.workspaces || [];
            workspaceTrees.delete(node.path);
            renderWorkspaces();
          } catch (err) {
            log('移除工作区失败：' + err.message, 'err');
          }
        });
        header.append(removeBtn);
      }

      const childrenBox = document.createElement('div');
      childrenBox.className = 'workspace-tree-children' + (isCollapsed ? ' hidden' : '');

      header.addEventListener('click', () => {
        if (collapsedDirs.has(node.path)) collapsedDirs.delete(node.path);
        else collapsedDirs.add(node.path);
        const nowCollapsed = collapsedDirs.has(node.path);
        chevron.textContent = nowCollapsed ? '▸' : '▾';
        childrenBox.classList.toggle('hidden', nowCollapsed);
      });

      // Allow dropping batch schematics onto any workspace folder
      header.addEventListener('dragover', (event) => {
        if (!hasSchematicDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        clearDropHighlights();
        header.classList.add('is-drop-target');
      });
      header.addEventListener('dragleave', (event) => {
        if (!header.contains(event.relatedTarget)) header.classList.remove('is-drop-target');
      });
      header.addEventListener('drop', (event) => {
        if (!hasSchematicDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const dropped = readDraggedPaths(event);
        internalDragPaths = null;
        clearDropHighlights();
        if (!dropped.length) return;
        importAndBatchLoadIntoWorkspace(node.path, dropped).catch(err => log('拖入工作区失败：' + err.message, 'err'));
      });

      for (const child of node.children || []) {
        childrenBox.append(renderWorkspaceNode(child, false));
      }
      if (!node.children?.length && !node.missing) {
        const emptyHint = document.createElement('span');
        emptyHint.className = 'recent-history-empty';
        emptyHint.textContent = '空文件夹（可拖入投影）';
        childrenBox.append(emptyHint);
      }
      wrap.append(header, childrenBox);
      return wrap;
    }

    // File node
    const row = document.createElement('div');
    row.className = 'workspace-file-row';
    row.dataset.path = node.path;
    row.draggable = true;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'rail-check';
    cb.checked = selectedWorkspace.has(node.path);
    cb.title = '勾选以批量拖拽或组合加载';
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) selectedWorkspace.add(node.path);
      else selectedWorkspace.delete(node.path);
      syncWorkspaceSelectionUi();
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'workspace-file-btn';
    btn.title = node.path;
    const icon = document.createElement('img');
    icon.className = 'recent-history-icon';
    icon.src = '../projection-file.svg';
    icon.alt = '';
    icon.width = 14;
    icon.height = 14;
    icon.draggable = false;
    const nameEl = document.createElement('span');
    nameEl.textContent = node.name;
    btn.append(icon, nameEl);

    btn.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (selectedWorkspace.has(node.path)) selectedWorkspace.delete(node.path);
        else selectedWorkspace.add(node.path);
        syncWorkspaceSelectionUi();
        return;
      }
      loadFile(node.path).catch(err => log('打开工作区投影失败：' + err.message, 'err'));
    });

    row.addEventListener('dragstart', (event) => {
      const batch = selectedWorkspace.has(node.path) && selectedWorkspace.size > 0
        ? Array.from(selectedWorkspace)
        : [node.path];
      startInternalDrag(event, batch);
    });
    row.addEventListener('dragend', () => { internalDragPaths = null; clearDropHighlights(); });
    row.addEventListener('dragover', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      clearDropHighlights();
      row.classList.add('is-drop-target');
    });
    row.addEventListener('dragleave', (event) => {
      if (!row.contains(event.relatedTarget)) row.classList.remove('is-drop-target');
    });
    row.addEventListener('drop', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const dropped = readDraggedPaths(event);
      internalDragPaths = null;
      clearDropHighlights();
      if (!dropped.length) return;
      composeOntoTarget(node.path, dropped).catch(err => log('批量组合投影失败：' + err.message, 'err'));
    });

    row.append(cb, btn);
    return row;
  }

  function renderWorkspaces() {
    const list = el('workspaceTreeList');
    const empty = el('workspaceEmpty');
    if (!list || !empty) return;
    list.replaceChildren();
    empty.hidden = workspaces.length > 0;
    for (const ws of workspaces) {
      const tree = workspaceTrees.get(ws.path) || { kind: 'dir', name: ws.name, path: ws.path, children: [] };
      list.append(renderWorkspaceNode(tree, true));
    }
    syncWorkspaceSelectionUi();
  }

  async function refreshWorkspaces() {
    const res = await window.workspaceApi.list();
    workspaces = Array.isArray(res?.workspaces) ? res.workspaces : [];
    await Promise.all(workspaces.map(async (ws) => {
      try {
        workspaceTrees.set(ws.path, await window.workspaceApi.scan(ws.path));
      } catch {
        workspaceTrees.set(ws.path, { kind: 'dir', name: ws.name, path: ws.path, children: [], missing: true });
      }
    }));
    renderWorkspaces();
  }

  el('btnAddWorkspace')?.addEventListener('click', async () => {
    try {
      const res = await window.workspaceApi.add();
      if (res?.canceled) return;
      workspaces = res.workspaces || [];
      if (res.workspace?.path) {
        workspaceTrees.set(res.workspace.path, await window.workspaceApi.scan(res.workspace.path));
      }
      renderWorkspaces();
      log(`已联动工作区文件夹：${res.workspace?.path || ''}`, 'ok');
    } catch (err) {
      log('添加工作区失败：' + err.message, 'err');
    }
  });

  el('btnRefreshWorkspace')?.addEventListener('click', () => {
    refreshWorkspaces().then(() => log('工作区目录已刷新。')).catch(err => log('刷新工作区失败：' + err.message, 'err'));
  });

  el('btnWorkspaceCompose')?.addEventListener('click', () => {
    const list = Array.from(selectedWorkspace);
    if (!list.length) return;
    selectedWorkspace.clear();
    syncWorkspaceSelectionUi();
    composeBatch(list, { enterEditMode: true }).catch(err => log('批量组合加载失败：' + err.message, 'err'));
  });

  // Dropping onto the workspace panel itself imports into first workspace (or directly composes in edit mode)
  const wsView = el('railWorkspaceView');
  if (wsView) {
    wsView.addEventListener('dragover', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      clearDropHighlights();
      wsView.classList.add('is-drop-target');
    });
    wsView.addEventListener('dragleave', (event) => {
      if (!wsView.contains(event.relatedTarget)) wsView.classList.remove('is-drop-target');
    });
    wsView.addEventListener('drop', (event) => {
      if (!hasSchematicDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const dropped = readDraggedPaths(event);
      internalDragPaths = null;
      clearDropHighlights();
      if (!dropped.length) return;
      const targetDir = workspaces[0]?.path || null;
      importAndBatchLoadIntoWorkspace(targetDir, dropped).catch(err => log('拖入工作区失败：' + err.message, 'err'));
    });
  }

  // ---------------------------------------------------------------------------
  // Batch composition & automatic Edit Mode (lighting NOT actively updating)
  // ---------------------------------------------------------------------------

  async function ensureResourcesReady() {
    if (!state.resourcesLoaded) {
      await window.__resourcesReady;
      if (!state.resourcesLoaded) throw Error('请先选择 Minecraft 游戏实例');
    }
  }

  async function enterEditModeSilent() {
    state.editLightingFrozen = true;
    if (typeof syncEditLightingHint === 'function') syncEditLightingHint();
    if (state.sheetMode) setSheetMode(false);
    if (window.projectionEditor && !window.projectionEditor.enabled && state.viewReady && !state.cpuPreview) {
      await window.projectionEditor.toggle(true);
    }
  }

  /** 将 droppedPaths 批量拖放到 targetPath 上并自动加载组合，直接进入编辑模式（光照不主动更新）。 */
  async function composeOntoTarget(targetPath, droppedPaths) {
    const others = uniquePaths(droppedPaths).filter(p => normPathKey(p) !== normPathKey(targetPath));
    const all = [targetPath, ...others];
    if (all.length === 1) {
      await loadFile(targetPath);
      return;
    }
    const alreadyBase = state.file && normPathKey(state.file) === normPathKey(targetPath);
    if (alreadyBase) {
      await composeBatch(others, { enterEditMode: true, appendIfOpen: true });
    } else {
      await composeBatch(all, { enterEditMode: true, appendIfOpen: false });
    }
  }

  /**
   * 为尚未上传到 GPU 的独立投影构建一次轻量无光照网格，后续任意坐标拖动/输入
   * 仅更新 WebGL uModelOffset 顶点平移，彻底零重算。
   */
  async function ensureGpuPlacementViews(forceIds = null) {
    if (!state.viewReady || !state.view || state.cpuPreview) return false;
    const view = state.view;
    const missing = forceIds
      ? forceIds
      : placements.filter(p => !view.hasPlacementView(p.id)).map(p => p.id);
    if (!missing.length) return true;
    if (placementMeshInitPromise) await placementMeshInitPromise;
    const stillMissing = forceIds
      ? forceIds
      : placements.filter(p => !view.hasPlacementView(p.id)).map(p => p.id);
    if (!stillMissing.length) return true;

    const job = (async () => {
      const knownAtlasRevision = cachedPlacementAtlas?.revision || null;
      const res = await window.engine.exportPlacementMeshes({ ids: stillMissing, knownAtlasRevision });
      if (state.view !== view) return false;
      let bitmap = null;
      if (res.atlasCached && cachedPlacementAtlas && cachedPlacementAtlas.revision === res.atlasRevision) {
        bitmap = cachedPlacementAtlas.bitmap;
      } else if (res.atlasArrayBuffer) {
        const decoded = await createImageBitmap(atlasBlobFromPayload(res), {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        });
        if (state.view !== view) { decoded.close(); return false; }
        cachedPlacementAtlas?.bitmap?.close();
        cachedPlacementAtlas = res.atlasRevision ? { revision: res.atlasRevision, bitmap: decoded } : null;
        bitmap = decoded;
      }
      if (!bitmap) return false;
      for (const item of res.placements || []) {
        const sub = new GpuView(els.gl, view);
        sub.uploadMesh(item.meshArrayBuffer);
        sub.uploadAtlas(bitmap);
        const latest = placements.find(p => p.id === item.id);
        view.setPlacementView(item.id, sub, item.position, latest ? latest.position : item.position, item.size);
      }
      view.syncPlacementBounds(false);
      lastViewKey = null;
      drawView();
      return true;
    })();
    placementMeshInitPromise = job.finally(() => { if (placementMeshInitPromise === job) placementMeshInitPromise = null; });
    return placementMeshInitPromise;
  }

  /** 批量组合加载一个或多个投影，并自动进入编辑模式且暂停光照更新；仅构建新增投影网格。 */
  async function composeBatch(paths, options = {}) {
    const clean = uniquePaths(paths);
    if (!clean.length) return null;
    await ensureResourcesReady();
    if (state.sheetMode) setSheetMode(false);

    // 进入编辑期：立即冻结光照更新，确保加载/组合过程不主动计算光照。
    state.editLightingFrozen = true;
    if (typeof syncEditLightingHint === 'function') syncEditLightingHint();

    try {
      const append = options.appendIfOpen === true && !!state.file && !state.engineNeedsOpen;
      let toCompose = clean;
      if (!append) {
        await loadFile(clean[0], { keepEditLightingFrozen: true });
        toCompose = clean.slice(1);
      }

      if (toCompose.length > 0) {
        setBusy(true, `正在加载 ${toCompose.length} 个组合投影…`);
        const res = await window.engine.composeSchematics({ paths: toCompose, positions: options.positions });
        if (res?.placements) setPlacements(res.placements);
        if (res?.info) {
          state.info = { ...state.info, ...res.info };
          showFileInfo(state.info);
        }
        if (window.projectionEditor) window.projectionEditor.dirty = true;
        // 直接把未上显存的投影单独上传到 GPU，已有投影不重算，后续拖动坐标全走纯 GPU 平移。
        if (state.viewReady && !state.cpuPreview) {
          await ensureGpuPlacementViews();
        } else {
          await buildView({ force: true, preserveCamera: append, editsCommitted: true });
        }
        log(`已完成批量组合加载（共 ${placements.length} 个投影），已进入编辑模式（调整坐标零重算，光照不主动更新）。`, 'ok');
      } else {
        await refreshPlacements();
      }

      if (options.enterEditMode !== false) {
        await enterEditModeSilent();
      }
      workspace.showPanel('view', true);
      return placements;
    } finally {
      setBusy(false);
    }
  }

  function handleInternalDrop(event) {
    const raw = internalDragPaths?.length ? internalDragPaths : (() => {
      try {
        const s = event.dataTransfer?.getData(INTERNAL_MIME);
        return s ? JSON.parse(s) : null;
      } catch { return null; }
    })();
    internalDragPaths = null;
    clearDropHighlights();
    if (!Array.isArray(raw) || !raw.length) return false;
    // Dropped onto viewport or elsewhere in app -> append to active schematic if open, else batch compose
    composeBatch(raw, { enterEditMode: true, appendIfOpen: !!state.file })
      .catch(err => log('拖拽组合加载失败：' + err.message, 'err'));
    return true;
  }

  function handleExternalFilesDrop(event, paths) {
    // Check if dropped inside workspace panel when visible
    const wsTarget = event.target?.closest?.('#railWorkspaceView, .workspace-dir-header');
    if (wsTarget) {
      const dir = wsTarget.dataset?.dir || workspaces[0]?.path || null;
      importAndBatchLoadIntoWorkspace(dir, paths).catch(err => log('拖入工作区失败：' + err.message, 'err'));
      return true;
    }
    if (paths.length > 1 || (paths.length === 1 && state.file && window.projectionEditor?.enabled)) {
      composeBatch(paths, { enterEditMode: true, appendIfOpen: !!state.file && window.projectionEditor?.enabled })
        .catch(err => log('批量组合加载失败：' + err.message, 'err'));
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Placements & Coordinate Control Panel (Input + Axis Scrub + 3D Viewport Drag)
  // ---------------------------------------------------------------------------

  async function refreshPlacements() {
    if (!state.file || state.engineNeedsOpen) {
      setPlacements([]);
      return [];
    }
    try {
      const res = await window.engine.listPlacements();
      setPlacements(res?.placements || []);
      return placements;
    } catch {
      return placements;
    }
  }

  function setPlacements(list) {
    placements = Array.isArray(list) ? list : [];
    if (activePlacementId && !placements.some(p => p.id === activePlacementId)) {
      activePlacementId = placements[0]?.id || null;
    }
    if (!activePlacementId && placements.length > 0) {
      activePlacementId = placements[0].id;
    }
    renderPlacementsPanel();
    syncPreviewBox();
  }

  function getActivePlacement() {
    return placements.find(p => p.id === activePlacementId) || null;
  }

  function syncPreviewBox(overridePos = null) {
    const pl = getActivePlacement();
    if (!pl || (!viewportDragMode && !overridePos && placements.length < 2)) {
      api.previewBox = null;
    } else {
      const pos = overridePos || pl.position;
      const sz = pl.size || [1, 1, 1];
      api.previewBox = { min: [...pos], max: [pos[0] + sz[0], pos[1] + sz[1], pos[2] + sz[2]] };
    }
    if (typeof drawView === 'function') drawView();
  }

  function applyVisualOffsetNow(id, nextPos, updateBounds = false) {
    const pl = placements.find(p => p.id === id);
    if (!pl) return;
    pl.position = [nextPos[0], nextPos[1], nextPos[2]];
    pl.min = [...pl.position];
    pl.max = [pl.position[0] + (pl.size?.[0] || 0), pl.position[1] + (pl.size?.[1] || 0), pl.position[2] + (pl.size?.[2] || 0)];
    if (state.view?.hasPlacementView?.(id)) {
      state.view.updatePlacementOffset(id, pl.position, updateBounds);
      lastViewKey = null;
    }
    const card = document.querySelector(`.placement-card[data-placement-id="${CSS.escape(id)}"]`);
    if (card) {
      const meta = card.querySelector('.placement-meta');
      if (meta) {
        const sz = pl.size || [0, 0, 0];
        meta.textContent = `${sz[0]} × ${sz[1]} × ${sz[2]}  ·  [${pl.position.join(', ')}]`;
      }
      const inps = card.querySelectorAll('.placement-axis input');
      for (let a = 0; a < 3; a++) {
        if (inps[a] && document.activeElement !== inps[a]) inps[a].value = String(pl.position[a]);
      }
    }
    syncPreviewBox(pl.id === activePlacementId ? pl.position : null);
  }

  /** 零重算平移：立即纯 GPU 偏移画面，后台静默同步 3 个整数坐标到 Java NBT（不重算模型与光照）。 */
  async function movePlacementFast(id, targetPos, options = {}) {
    const pl = placements.find(p => p.id === id);
    if (!pl) return { changed: false };
    const nextPos = targetPos.map(v => Math.round(Number(v) || 0));
    state.editLightingFrozen = true;
    if (typeof syncEditLightingHint === 'function') syncEditLightingHint();

    // 若尚未切换到独立 GPU 投影层（例如刚打开单投影第一次改坐标），只初始化一次网格。
    if (state.viewReady && !state.cpuPreview && !state.view?.hasPlacementView?.(id)) {
      await ensureGpuPlacementViews();
    }
    applyVisualOffsetNow(id, nextPos, options.updateBounds === true);
    if (window.projectionEditor) window.projectionEditor.dirty = true;

    const job = moveSyncQueue.then(async () => {
      const res = await window.engine.movePlacement({ id, position: nextPos });
      if (res?.info) {
        state.info = { ...state.info, ...res.info };
        showFileInfo(state.info);
      }
      return res;
    });
    moveSyncQueue = job.catch(err => { log('同步投影坐标失败：' + err.message, 'err'); });
    return job;
  }

  function commitMovePlacement(id, targetPos) {
    return movePlacementFast(id, targetPos, { updateBounds: false });
  }

  async function removePlacementFast(id) {
    const pl = placements.find(p => p.id === id);
    if (!pl) return { changed: false };
    state.editLightingFrozen = true;
    if (typeof syncEditLightingHint === 'function') syncEditLightingHint();
    try {
      const res = await window.engine.removePlacement({ id });
      if (res?.changed) {
        if (window.projectionEditor) window.projectionEditor.dirty = true;
        if (state.view?.hasPlacementView?.(id)) {
          state.view.removePlacementView(id);
          lastViewKey = null;
        } else if (state.viewReady && !state.cpuPreview) {
          await buildView({ force: true, preserveCamera: true, editsCommitted: true });
        }
        if (res.placements) setPlacements(res.placements);
        if (res.info) { state.info = { ...state.info, ...res.info }; showFileInfo(state.info); }
        drawView();
        log(`已移除组合投影「${pl.name}」`, 'ok');
      }
      return res;
    } catch (err) {
      log('移除投影失败：' + err.message, 'err');
      return { changed: false };
    }
  }

  function removePlacementById(id) {
    return removePlacementFast(id);
  }

  function renderPlacementsPanel() {
    const group = el('placementsGroup');
    const list = el('placementsList');
    const count = el('placementsCount');
    const dragBtn = el('btnPlacementViewportDrag');
    if (!group || !list) return;

    const visible = !!state.file && placements.length > 0;
    group.classList.toggle('hidden', !visible);
    if (count) count.textContent = placements.length > 1 ? `(${placements.length} 个)` : '';
    if (dragBtn) dragBtn.setAttribute('aria-pressed', String(viewportDragMode));
    els.viewport?.classList.toggle('placement-dragging', viewportDragMode && visible);

    list.replaceChildren();
    for (const pl of placements) {
      const card = document.createElement('div');
      card.className = 'placement-card' + (pl.id === activePlacementId ? ' is-active' : '');
      card.dataset.placementId = pl.id;

      const top = document.createElement('div');
      top.className = 'placement-card-top';

      const selBtn = document.createElement('button');
      selBtn.type = 'button';
      selBtn.className = 'placement-select-btn';
      selBtn.title = pl.path || pl.name;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'placement-name';
      nameSpan.textContent = pl.name || pl.id;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'placement-meta';
      const sz = pl.size || [0, 0, 0];
      metaSpan.textContent = `${sz[0]} × ${sz[1]} × ${sz[2]}  ·  [${pl.position.join(', ')}]`;
      selBtn.append(nameSpan, metaSpan);
      selBtn.addEventListener('click', () => {
        activePlacementId = pl.id;
        renderPlacementsPanel();
        syncPreviewBox();
      });
      top.append(selBtn);

      if (placements.length > 1) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'placement-remove-btn';
        rmBtn.textContent = '×';
        rmBtn.title = '从组合中移除此投影';
        rmBtn.addEventListener('click', () => removePlacementById(pl.id));
        top.append(rmBtn);
      }

      const coordsRow = document.createElement('div');
      coordsRow.className = 'placement-coords';
      const axisNames = ['X', 'Y', 'Z'];
      const axisClasses = ['axis-x', 'axis-y', 'axis-z'];
      const inputs = [];

      for (let axis = 0; axis < 3; axis++) {
        const box = document.createElement('div');
        box.className = 'placement-axis';

        const lbl = document.createElement('span');
        lbl.className = 'placement-axis-label ' + axisClasses[axis];
        lbl.textContent = axisNames[axis];
        lbl.title = `按住左右拖动调节 ${axisNames[axis]} 坐标`;

        const input = document.createElement('input');
        input.type = 'number';
        input.step = '1';
        input.value = String(pl.position[axis]);
        input.setAttribute('aria-label', `${pl.name} ${axisNames[axis]} 坐标`);
        inputs.push(input);

        const readInputCoords = () => inputs.map((inp, idx) => {
          const n = Number(inp.value);
          return Number.isFinite(n) ? Math.round(n) : pl.position[idx];
        });
        let inputSyncTimer = 0;
        input.addEventListener('input', () => {
          if (input.value === '' || input.value === '-') return;
          const vals = readInputCoords();
          if (state.viewReady && !state.cpuPreview && !state.view?.hasPlacementView?.(pl.id)) {
            ensureGpuPlacementViews().catch(() => {});
          }
          applyVisualOffsetNow(pl.id, vals, false);
          clearTimeout(inputSyncTimer);
          inputSyncTimer = setTimeout(() => commitMovePlacement(pl.id, vals), 120);
        });
        const applyFromInputs = () => {
          clearTimeout(inputSyncTimer);
          commitMovePlacement(pl.id, readInputCoords());
        };
        input.addEventListener('change', applyFromInputs);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); applyFromInputs(); }
        });

        // Scrub-drag on axis label (实时 60 FPS GPU 位移，零重算)
        lbl.addEventListener('pointerdown', async (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          activePlacementId = pl.id;
          lbl.setPointerCapture(e.pointerId);
          const startX = e.clientX;
          const basePos = [...pl.position];
          let currentPos = [...basePos];
          if (state.viewReady && !state.cpuPreview && !state.view?.hasPlacementView?.(pl.id)) {
            ensureGpuPlacementViews().catch(() => {});
          }
          syncPreviewBox(currentPos);
          const onMove = (ev) => {
            const stepPx = ev.shiftKey ? 4 : 10;
            const delta = Math.round((ev.clientX - startX) / stepPx);
            currentPos = [...basePos];
            currentPos[axis] = basePos[axis] + delta;
            inputs[axis].value = String(currentPos[axis]);
            applyVisualOffsetNow(pl.id, currentPos, false);
          };
          const onUp = () => {
            lbl.removeEventListener('pointermove', onMove);
            lbl.removeEventListener('pointerup', onUp);
            lbl.removeEventListener('pointercancel', onUp);
            commitMovePlacement(pl.id, currentPos);
          };
          lbl.addEventListener('pointermove', onMove);
          lbl.addEventListener('pointerup', onUp);
          lbl.addEventListener('pointercancel', onUp);
        });

        box.append(lbl, input);
        coordsRow.append(box);
      }

      card.append(top, coordsRow);
      list.append(card);
    }
  }

  el('btnAddPlacementFiles')?.addEventListener('click', async () => {
    try {
      const file = await window.shellApi.openSchematic();
      if (!file) return;
      await composeBatch([file], { enterEditMode: true, appendIfOpen: !!state.file });
    } catch (err) {
      log('追加投影失败：' + err.message, 'err');
    }
  });

  el('btnPlacementViewportDrag')?.addEventListener('click', () => {
    viewportDragMode = !viewportDragMode;
    renderPlacementsPanel();
    syncPreviewBox();
    if (viewportDragMode) {
      log('已开启视口拖动投影坐标：在三维画布左键拖动水平移动（按住 Shift 垂直升降）。', 'ok');
    }
  });

  // Direct 3D viewport drag to move active placement
  els.viewport?.addEventListener('pointerdown', (e) => {
    if (!viewportDragMode || e.button !== 0 || e.altKey || state.fly || !state.viewReady || state.cpuPreview) return;
    if (e.target.closest('.block-inspector, .projection-tools, .projection-fly-hotbar')) return;
    const pl = getActivePlacement();
    if (!pl) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    viewportDrag = {
      id: pl.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      basePos: [...pl.position],
      currentPos: [...pl.position],
    };
    if (state.viewReady && !state.cpuPreview && !state.view?.hasPlacementView?.(pl.id)) {
      ensureGpuPlacementViews().catch(() => {});
    }
    els.viewport.setPointerCapture(e.pointerId);
    syncPreviewBox(viewportDrag.currentPos);
  }, true);

  els.viewport?.addEventListener('pointermove', (e) => {
    if (!viewportDrag || e.pointerId !== viewportDrag.pointerId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const dxPx = e.clientX - viewportDrag.startX;
    const dyPx = e.clientY - viewportDrag.startY;
    const scale = Math.max(4, 14 / Math.max(0.25, state.zoom || 1));
    const next = [...viewportDrag.basePos];
    if (e.shiftKey) {
      next[1] = viewportDrag.basePos[1] + Math.round(-dyPx / scale);
    } else {
      const yaw = (Number(els.rotation?.value || 45) * Math.PI) / 180;
      const rightX = Math.cos(yaw), rightZ = Math.sin(yaw);
      const fwdX = -Math.sin(yaw), fwdZ = Math.cos(yaw);
      const moveR = dxPx / scale;
      const moveF = -dyPx / scale;
      next[0] = viewportDrag.basePos[0] + Math.round(rightX * moveR + fwdX * moveF);
      next[2] = viewportDrag.basePos[2] + Math.round(rightZ * moveR + fwdZ * moveF);
    }
    viewportDrag.currentPos = next;
    applyVisualOffsetNow(viewportDrag.id, next, false);
  }, true);

  const finishViewportDrag = (e) => {
    if (!viewportDrag || e.pointerId !== viewportDrag.pointerId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const job = viewportDrag;
    viewportDrag = null;
    try { els.viewport.releasePointerCapture(e.pointerId); } catch { }
    commitMovePlacement(job.id, job.currentPos);
  };
  els.viewport?.addEventListener('pointerup', finishViewportDrag, true);
  els.viewport?.addEventListener('pointercancel', (e) => {
    if (!viewportDrag || e.pointerId !== viewportDrag.pointerId) return;
    viewportDrag = null;
    syncPreviewBox();
  }, true);

  // Initialize workspaces after UI settings load
  window.__uiReady?.then(() => refreshWorkspaces()).catch(() => {});
})();
