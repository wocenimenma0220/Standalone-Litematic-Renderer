'use strict';

/** MC 本地版本目录联动、跨版本方块差异弹窗与顶部帮助面板。 */
(function initMcVersionUi() {
  const byId = id => document.getElementById(id);

  const STANDARD_RULES = [
    {
      ruleKey: 'chain',
      title: '铁链 (chain ↔ iron_chain)',
      fromId: 'minecraft:chain',
      toId: 'minecraft:iron_chain',
      changedIn: '1.21.9',
      description: '1.21.9 起将旧版铁链 minecraft:chain 更名为 minecraft:iron_chain（与铜链 copper_chain 区分）。',
    },
    {
      ruleKey: 'grass',
      title: '矮草 (grass ↔ short_grass)',
      fromId: 'minecraft:grass',
      toId: 'minecraft:short_grass',
      changedIn: '1.20.3',
      description: '1.20.3 起将旧版矮草 minecraft:grass（1.12 为 tallgrass）更名为 minecraft:short_grass。',
    },
    {
      ruleKey: 'grass_path',
      title: '草径 / 土径 (grass_path ↔ dirt_path)',
      fromId: 'minecraft:grass_path',
      toId: 'minecraft:dirt_path',
      changedIn: '1.17',
      description: '1.17 起将草径 minecraft:grass_path 更名为土径 minecraft:dirt_path。',
    },
    {
      ruleKey: 'sign',
      title: '旧版通用告示牌 (sign ↔ oak_sign)',
      fromId: 'minecraft:sign',
      toId: 'minecraft:oak_sign',
      changedIn: '1.14',
      description: '1.14 起将通用告示牌 sign / wall_sign 拆分为橡木告示牌 oak_sign / oak_wall_sign。',
    },
    {
      ruleKey: 'water_cauldron',
      title: '含水炼药锅 (cauldron[level] ↔ water_cauldron)',
      fromId: 'minecraft:cauldron',
      toId: 'minecraft:water_cauldron',
      changedIn: '1.17',
      description: '1.17 起将含水的炼药锅从 minecraft:cauldron 拆分为 minecraft:water_cauldron。',
    },
    {
      ruleKey: 'wall_connections',
      title: '墙体连接属性 (true/false ↔ low/none)',
      fromId: '*_wall[true/false]',
      toId: '*_wall[low/none]',
      changedIn: '1.16',
      description: '1.16 起将墙体连接属性值由布尔 true / false 升级为 low / tall / none。',
    },
    {
      ruleKey: 'pre113',
      title: '1.13 扁平化前旧版方块',
      fromId: '旧版 ID',
      toId: '1.13+ 标准 ID',
      changedIn: '1.13',
      description: '1.13 扁平化前的方块命名与元数据（如 lit_furnace、powered_repeater、fence、wool 等）。',
    },
  ];

  const uiState = {
    mcInfo: null,
    changingInstance: false,
    versionMappingDefault: 'remap',
    versionMappingRules: {},
    versionMappingRemember: false,
    activeTab: 'packs',
    draftActions: {},
    activeCompat: null,
  };

  function openModalClean(dlg) {
    if (!dlg) return;
    if (typeof toggleFileMenu === 'function') toggleFileMenu(false);
    if (typeof pauseFlyLook === 'function') pauseFlyLook();
    if (typeof closeInspector === 'function') closeInspector();
    if (!dlg.open) dlg.showModal();
    dlg.focus({ preventScroll: true });
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function updateSidebarLinkBadge() {
    const badge = byId('mcLinkSidebarBadge');
    const detail = byId('mcLinkSidebarDetail');
    const topBtn = byId('menuMcLink');
    const statusBtn = byId('statusMcLink');
    const instanceName = byId('mcInstanceName');
    const statusText = byId('statusMcVersion');
    const instanceDetail = byId('mcInstanceDetail');
    const mc = uiState.mcInfo;
    if (mc) {
      const ver = mc.gameVersion && mc.gameVersion !== '未识别' ? mc.gameVersion : mc.folderName;
      const loaderShort = mc.loader && !mc.loader.includes('未识别') ? mc.loader : '';
      const folderName = mc.folderName && mc.folderName !== '未识别' ? mc.folderName : 'Minecraft';
      if (badge) {
        badge.textContent = loaderShort ? `${ver} ${loaderShort}` : ver;
        badge.classList.add('is-linked');
      }
      if (detail) {
        const enabledCount = mc.resourcepacks.filter(p => p.enabledInMc && !p.unsupported).length;
        const schText = mc.hasSchematicsDir ? `，投影 ${mc.schematics.length} 个` : '';
        detail.textContent = `材质包 ${mc.resourcepacks.length} 个（游戏内启用 ${enabledCount} 个）${schText}`;
      }
      if (instanceName) instanceName.textContent = folderName;
      if (statusText) {
        statusText.textContent = `已绑定 ${ver}`;
      }
      if (instanceDetail) {
        const dataVersion = Number(mc.dataVersion) > 0 ? ` · 数据版本 ${mc.dataVersion}` : '';
        instanceDetail.textContent = `${loaderShort || '原版'}${dataVersion}`;
      }
      if (statusBtn) {
        statusBtn.classList.add('is-linked');
        statusBtn.title = `已联动 Minecraft ${ver}${loaderShort ? `（${loaderShort}）` : ''}\n${mc.root}\n点击切换或管理游戏实例`;
        statusBtn.setAttribute('aria-label', `已绑定 Minecraft ${ver}，点击管理游戏实例`);
      }
      topBtn?.classList.add('is-linked');
    } else if (typeof state !== 'undefined' && state.defaultGameVersion) {
      const ver = state.defaultGameVersion;
      if (badge) {
        badge.textContent = ver;
        badge.classList.add('is-linked');
      }
      if (instanceName) instanceName.textContent = 'Minecraft';
      if (statusText) {
        statusText.textContent = `已绑定 ${ver}`;
      }
      if (instanceDetail) instanceDetail.textContent = '默认游戏版本';
      if (statusBtn) {
        statusBtn.classList.add('is-linked');
        statusBtn.title = `已绑定 Minecraft ${ver} — 点击管理游戏实例`;
        statusBtn.setAttribute('aria-label', `已绑定 Minecraft ${ver}，点击管理游戏实例`);
      }
      topBtn?.classList.add('is-linked');
    } else {
      if (badge) {
        badge.textContent = '未选择游戏实例';
        badge.classList.remove('is-linked');
      }
      if (detail) {
        detail.textContent = '选择游戏实例以加载模型和贴图。';
      }
      if (instanceName) instanceName.textContent = 'Minecraft';
      if (statusText) {
        statusText.textContent = '未绑定';
      }
      if (instanceDetail) instanceDetail.textContent = '点击选择游戏实例';
      if (statusBtn) {
        statusBtn.classList.remove('is-linked');
        statusBtn.title = '未绑定 Minecraft 游戏实例 — 点击选择';
        statusBtn.setAttribute('aria-label', '未绑定 Minecraft 游戏实例，点击选择');
      }
      topBtn?.classList.remove('is-linked');
    }
  }

  function updateFileVersionBanner(info) {
    const banner = byId('fileVersionBanner');
    const text = byId('fileVersionBannerText');
    if (!banner || !text) return;
    const compat = info?.versionCompatibility;
    if (!info || !compat) {
      banner.classList.add('hidden');
      return;
    }
    const verText = compat.schematicVersionLabel || '未知版本';
    const diffCount = (compat.items?.length || 0) + (compat.unsupportedInTarget?.length || 0);
    if (compat.hasDifferences) {
      text.textContent = `投影 ${verText}，${diffCount} 项差异`;
      banner.classList.add('has-diff');
    } else {
      text.textContent = `版本 ${verText} 兼容`;
      banner.classList.remove('has-diff');
    }
    banner.classList.remove('hidden');
  }

  function switchMcTab(tab) {
    uiState.activeTab = tab === 'schematics' ? 'schematics' : 'packs';
    const isPacks = uiState.activeTab === 'packs';
    byId('mcTabPacks')?.classList.toggle('is-active', isPacks);
    byId('mcTabSchematics')?.classList.toggle('is-active', !isPacks);
    byId('mcTabPacks')?.setAttribute('aria-selected', String(isPacks));
    byId('mcTabSchematics')?.setAttribute('aria-selected', String(!isPacks));
    byId('mcPanelPacks')?.classList.toggle('hidden', !isPacks);
    byId('mcPanelSchematics')?.classList.toggle('hidden', isPacks);
  }

  function setMcStatus(msg, isErr = false) {
    const el = byId('mcLinkStatus');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'muted small' + (isErr ? ' err' : '');
  }

  function renderMcLinkDialog() {
    const mc = uiState.mcInfo;
    const pathInput = byId('mcLinkPathInput');
    const refreshBtn = byId('mcLinkRefreshBtn');
    const unlinkBtn = byId('mcLinkUnlinkBtn');
    const summaryGrid = byId('mcLinkSummaryGrid');
    const tabs = byId('mcLinkTabs');
    byId('mcLinkChooseBtn').disabled = uiState.changingInstance;
    byId('mcLinkClose').disabled = uiState.changingInstance;
    byId('mcPanelPacks').inert = uiState.changingInstance;
    byId('mcPanelSchematics').inert = uiState.changingInstance;

    if (!mc) {
      if (pathInput) pathInput.value = '尚未选择游戏实例';
      if (refreshBtn) refreshBtn.disabled = true;
      if (unlinkBtn) unlinkBtn.disabled = true;
      summaryGrid?.classList.add('hidden');
      tabs?.classList.add('hidden');
      byId('mcPanelPacks')?.classList.add('hidden');
      byId('mcPanelSchematics')?.classList.add('hidden');
      return;
    }

    if (pathInput) pathInput.value = mc.root;
    if (refreshBtn) refreshBtn.disabled = uiState.changingInstance;
    if (unlinkBtn) unlinkBtn.disabled = uiState.changingInstance;
    summaryGrid?.classList.remove('hidden');
    tabs?.classList.remove('hidden');

    byId('mcStatVersion').textContent = mc.dataVersion > 0 ? `${mc.gameVersion} (${mc.dataVersion})` : mc.gameVersion;
    byId('mcStatLoader').textContent = mc.loader || '原版';
    byId('mcStatLitematica').textContent = mc.litematicaMods?.length
      ? `已安装 (${mc.litematicaMods.length})`
      : (mc.hasSchematicsDir ? '检测到 schematics' : '未检测到');
    byId('mcStatCounts').textContent = `${mc.resourcepacks.length} 包 / ${mc.hasSchematicsDir ? mc.schematics.length + ' 投影' : '无 schematics'}`;

    renderMcPackRows(mc);
    renderMcSchematicRows(mc);
    switchMcTab(uiState.activeTab);
  }

  function renderMcPackRows(mc) {
    const host = byId('mcPackRows');
    if (!host) return;
    host.replaceChildren();

    const syncBtn = byId('mcSyncEnabledPacksBtn');
    const enabledCount = mc.resourcepacks.filter(p => p.enabledInMc && !p.unsupported).length;
    if (syncBtn) {
      syncBtn.disabled = enabledCount === 0 || state.rendering || state.scenePreparing;
      syncBtn.textContent = enabledCount > 0
        ? `一键同步 MC 已启用材质包 (${enabledCount})`
        : '一键同步 MC 已启用材质包（options.txt 未启用有效包）';
    }

    if (!mc.resourcepacks.length) {
      const empty = document.createElement('p');
      empty.className = 'muted small mc-empty-msg';
      empty.textContent = 'resourcepacks 文件夹内没有可识别的 .zip 或文件夹材质包。';
      host.append(empty);
      return;
    }

    const importedSet = new Set((state.packs || []).map(p => p.toLowerCase()));
    for (const pack of mc.resourcepacks) {
      const row = document.createElement('div');
      row.className = 'mc-list-row';
      const main = document.createElement('div');
      main.className = 'mc-row-main';
      const titleLine = document.createElement('div');
      titleLine.className = 'mc-row-title';

      const nameEl = document.createElement('strong');
      nameEl.textContent = pack.name;
      titleLine.append(nameEl);

      const kindTag = document.createElement('span');
      kindTag.className = 'mc-pill';
      kindTag.textContent = pack.kind === 'dir' ? '文件夹' : pack.kind === 'zip' ? 'ZIP' : '不支持';
      titleLine.append(kindTag);

      if (pack.enabledInMc) {
        const onTag = document.createElement('span');
        onTag.className = 'mc-pill is-green';
        onTag.textContent = 'MC 已启用';
        titleLine.append(onTag);
      }
      if (pack.packFormat > 0) {
        const fmtTag = document.createElement('span');
        fmtTag.className = 'mc-pill';
        fmtTag.textContent = `format ${pack.packFormat}`;
        titleLine.append(fmtTag);
      }

      const sub = document.createElement('p');
      sub.className = 'muted small';
      sub.textContent = pack.description || pack.path;
      main.append(titleLine, sub);

      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      if (pack.unsupported) {
        actionBtn.textContent = '需先解压';
        actionBtn.disabled = true;
      } else if (importedSet.has(pack.path.toLowerCase())) {
        actionBtn.textContent = '已导入';
        actionBtn.disabled = true;
      } else {
        actionBtn.textContent = '导入';
        actionBtn.addEventListener('click', async () => {
          if (uiState.changingInstance || state.rendering || state.scenePreparing) return;
          actionBtn.disabled = true;
          setBusy(true, '正在导入 MC 材质包…');
          try {
            state.packs = await window.packs.import(pack.path);
            await reloadPackResources();
            log(`已从游戏实例导入材质包：${pack.name}`, 'ok');
            setMcStatus(`已导入材质包：${pack.name}`);
          } catch (err) {
            setMcStatus('导入材质包失败：' + err.message, true);
          } finally {
            setBusy(false);
            renderMcPackRows(mc);
          }
        });
      }

      row.append(main, actionBtn);
      host.append(row);
    }
  }

  function renderMcSchematicRows(mc) {
    const host = byId('mcSchematicRows');
    if (!host) return;
    host.replaceChildren();

    if (!mc.hasSchematicsDir) {
      const empty = document.createElement('p');
      empty.className = 'muted small mc-empty-msg';
      empty.textContent = '未找到 schematics 文件夹。请在游戏中保存投影后刷新。';
      host.append(empty);
      return;
    }

    const q = (byId('mcSchematicSearch')?.value || '').trim().toLowerCase();
    const filtered = mc.schematics.filter(s => !q || s.relativePath.toLowerCase().includes(q));
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'muted small mc-empty-msg';
      empty.textContent = q ? '没有匹配筛选条件的投影文件。' : 'schematics 文件夹内暂无 .litematic / .nbt / .schem 文件。';
      host.append(empty);
      return;
    }

    for (const item of filtered.slice(0, 300)) {
      const row = document.createElement('div');
      row.className = 'mc-list-row';
      const main = document.createElement('div');
      main.className = 'mc-row-main';
      const titleLine = document.createElement('div');
      titleLine.className = 'mc-row-title';
      const nameEl = document.createElement('strong');
      nameEl.textContent = item.name;
      titleLine.append(nameEl);

      const sub = document.createElement('p');
      sub.className = 'muted small';
      sub.textContent = `${item.relativePath}（${formatBytes(item.size)}）`;
      main.append(titleLine, sub);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'primary';
      openBtn.textContent = '打开渲染';
      openBtn.addEventListener('click', () => {
        byId('mcLinkDialog')?.close();
        loadFile(item.path);
      });

      row.append(main, openBtn);
      host.append(row);
    }
    if (filtered.length > 300) {
      const note = document.createElement('p');
      note.className = 'muted small mc-empty-msg';
      note.textContent = `已显示前 300 项（共 ${filtered.length} 项），可使用上方搜索框缩小范围。`;
      host.append(note);
    }
  }

  async function refreshMcInspection(options = {}) {
    try {
      const res = await window.mcLink.inspect(options);
      if (res.linked && res.info) {
        uiState.mcInfo = res.info;
        setMcStatus(`已识别 ${res.info.gameVersion} ${res.info.loader}`);
      } else {
        uiState.mcInfo = null;
        if (res.error) setMcStatus(`已保存路径检测失败：${res.error}`, true);
        else setMcStatus('');
      }
      updateSidebarLinkBadge();
      if (byId('mcLinkDialog')?.open) renderMcLinkDialog();
      return res;
    } catch (err) {
      setMcStatus('检测 MC 目录失败：' + err.message, true);
      return null;
    }
  }

  async function changeInstance(action) {
    if (uiState.changingInstance) return;
    if (state.rendering || state.scenePreparing || state.stopping || state.fileOpening) {
      setMcStatus('请等待当前任务完成后再切换实例。', true);
      return;
    }
    uiState.changingInstance = true;
    renderMcLinkDialog();
    try {
      await window.__resourcesReady;
      if (action === 'unlink') {
        const editor = window.projectionEditor;
        await editor?.settle();
        if (editor?.dirty) await editor.flush(false);
        await window.mcLink.unlink();
        pendingOpen ||= state.file;
        discardPreview();
        state.file = null;
        state.info = null;
        state.clientJar = '';
        state.defaultGameVersion = '';
        state.resourcesLoaded = false;
        state.engineNeedsOpen = false;
        state.selection?.reset();
        uiState.mcInfo = null;
        els.fileInfo.classList.add('hidden');
        updateFileVersionBanner(null);
        updateSidebarLinkBadge();
        renderPackList();
        updateButtons();
        els.placeholder.textContent = '请选择 Minecraft Java 游戏实例';
        setStatus(els.placeholder.textContent, '');
        setMcStatus('已断开连接。请选择游戏实例。');
        return;
      }
      let directory = uiState.mcInfo?.root;
      if (action === 'choose') {
        const result = await window.mcLink.chooseDir();
        if (result.canceled) return;
        directory = result.dir;
      }
      setMcStatus('正在加载游戏实例的模型和贴图…');
      byId('errorNotice').classList.add('hidden');
      await reloadPackResources(directory);
      const result = await refreshMcInspection();
      if (!result?.linked) return;
      const message = '已加载 Minecraft ' + result.info.gameVersion + '（' + result.info.folderName + '）';
      setMcStatus(message);
      log(message, 'ok');
      updateFileVersionBanner(state.info);
      if (pendingOpen) {
        byId('mcLinkDialog').close();
        await openPendingFiles();
      } else if (!state.file) {
        setStatus('游戏资源已就绪，请打开投影。', 'ok');
        els.placeholder.textContent = '打开或拖入投影文件';
      }
    } catch (err) {
      setMcStatus(err.message, true);
      log('更新游戏实例失败：' + err.message, 'err');
    } finally {
      uiState.changingInstance = false;
      renderMcLinkDialog();
    }
  }

  function openVersionMappingDialog(compatOverride = null) {
    const dlg = byId('versionMappingDialog');
    if (!dlg) return;
    const compat = compatOverride || state.info?.versionCompatibility || null;
    uiState.activeCompat = compat;

    const overview = byId('versionMapOverview');
    const rowsHost = byId('versionMapRows');
    const unsupportedHost = byId('versionMapUnsupported');
    const rememberBox = byId('versionMapRemember');

    if (rememberBox) rememberBox.checked = !!uiState.versionMappingRemember;

    if (overview) {
      const schemVer = compat ? (compat.schematicVersionLabel || '未知版本') : '未打开投影（编辑全局默认策略）';
      const targetVer = compat?.targetVersionLabel || uiState.mcInfo?.gameVersion || '未选择游戏实例';
      overview.innerHTML =
        `<span>投影版本：<strong>${escapeHtml(schemVer)}</strong></span>`
        + `<span>目标版本：<strong>${escapeHtml(targetVer)}</strong></span>`;
    }

    const items = (compat?.items && compat.items.length)
      ? compat.items
      : STANDARD_RULES.map(r => ({
          ...r,
          direction: 'upgrade',
          count: 0,
          currentChoice: uiState.versionMappingRules[r.ruleKey] || uiState.versionMappingDefault || 'remap',
          hasLegacyPackAsset: false,
        }));

    uiState.draftActions = { ...uiState.versionMappingRules };
    for (const item of items) {
      uiState.draftActions[item.ruleKey] = item.currentChoice || uiState.versionMappingDefault || 'remap';
    }

    const renderRows = () => {
      if (!rowsHost) return;
      rowsHost.replaceChildren();
      for (const item of items) {
        const choice = uiState.draftActions[item.ruleKey] || 'remap';
        const row = document.createElement('div');
        row.className = 'version-map-row';

        const header = document.createElement('div');
        header.className = 'version-map-row-head';
        const title = document.createElement('strong');
        title.textContent = item.title;
        header.append(title);

        if (item.count > 0) {
          const countPill = document.createElement('span');
          countPill.className = 'mc-pill is-green';
          countPill.textContent = `${item.count.toLocaleString()} 格`;
          header.append(countPill);
        }
        if (item.hasLegacyPackAsset) {
          const packPill = document.createElement('span');
          packPill.className = 'mc-pill';
          packPill.textContent = '已导入旧版资源包';
          header.append(packPill);
        }

        const desc = document.createElement('p');
        desc.className = 'muted small';
        desc.textContent = item.description || '';

        const controls = document.createElement('div');
        controls.className = 'version-map-choices';
        const remapLabel = item.direction === 'downgrade'
          ? `映射到 ${item.toId}（适配当前实例）`
          : `映射到 ${item.toId}`;
        const legacyLabel = item.direction === 'downgrade'
          ? `按投影原样保留（${item.fromId}）`
          : `按旧版保留（${item.fromId}）`;

        for (const [val, label] of [['remap', remapLabel], ['legacy', legacyLabel]]) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'version-choice-btn';
          btn.dataset.rule = item.ruleKey;
          btn.dataset.choice = val;
          btn.setAttribute('aria-pressed', String(choice === val));
          btn.textContent = label;
          btn.addEventListener('click', () => {
            uiState.draftActions[item.ruleKey] = val;
            renderRows();
          });
          controls.append(btn);
        }

        row.append(header, desc, controls);
        rowsHost.append(row);
      }
    };
    renderRows();

    byId('versionMapAllRemap').onclick = () => {
      for (const item of items) uiState.draftActions[item.ruleKey] = 'remap';
      renderRows();
    };
    byId('versionMapAllLegacy').onclick = () => {
      for (const item of items) uiState.draftActions[item.ruleKey] = 'legacy';
      renderRows();
    };

    if (unsupportedHost) {
      const list = compat?.unsupportedInTarget || [];
      if (list.length) {
        const preview = list.slice(0, 8).map(b => `${b.name} (${b.id} ×${b.count})`).join('、');
        const extra = list.length > 8 ? ` 等共 ${list.length} 种` : '';
        unsupportedHost.textContent = `当前实例缺少以下方块，部分模型或贴图可能显示异常：${preview}${extra}`;
        unsupportedHost.classList.remove('hidden');
      } else {
        unsupportedHost.textContent = '';
        unsupportedHost.classList.add('hidden');
      }
    }

    openModalClean(dlg);
  }

  async function applyVersionMappingFromDialog() {
    const dlg = byId('versionMappingDialog');
    const remember = !!byId('versionMapRemember')?.checked;
    const values = Object.values(uiState.draftActions);
    const allLegacy = values.length > 0 && values.every(v => v === 'legacy');
    const defaultAction = allLegacy ? 'legacy' : 'remap';
    const ruleActions = { ...uiState.draftActions };

    uiState.versionMappingDefault = defaultAction;
    uiState.versionMappingRules = ruleActions;
    uiState.versionMappingRemember = remember;

    try {
      const res = await window.engine.setVersionMapping({
        defaultAction,
        ruleActions,
        remember,
        persist: true,
      });
      dlg?.close();
      if (res?.info && res.info.path) {
        state.info = res.info;
        showFileInfo(res.info);
        updateFileVersionBanner(res.info);
      }
      window.SheetExporter?.invalidateCache();
      invalidateCpuPreview();
      const modeDesc = allLegacy ? '按旧版保留原 ID' : '按目标版本映射';
      log(`已应用跨版本方块策略（${modeDesc}${remember ? '，已记住设置' : ''}）。`, 'ok');

      if (state.file && !state.stopped && !state.engineNeedsOpen) {
        const waitSettled = async () => {
          const deadline = Date.now() + 15000;
          while ((state.rendering || state.scenePreparing) && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 40));
          }
        };
        await waitSettled();
        if (state.sheetMode) {
          await exportShowcaseSheet({ auto: true });
        } else {
          await buildView({ force: true, preserveCamera: true });
        }
      }
    } catch (err) {
      log('应用跨版本映射失败：' + err.message, 'err');
    }
  }

  function wireEvents() {
    byId('menuMcLink')?.addEventListener('click', () => window.McVersionUi.openMcLinkDialog());
    byId('btnSidebarMcLink')?.addEventListener('click', () => window.McVersionUi.openMcLinkDialog());
    byId('statusMcLink')?.addEventListener('click', () => window.McVersionUi.openMcLinkDialog());
    byId('menuLinkMcDir')?.addEventListener('click', () => {
      openModalClean(byId('mcLinkDialog'));
      changeInstance('choose');
    });
    byId('mcLinkDialog')?.addEventListener('cancel', event => {
      if (uiState.changingInstance) event.preventDefault();
    });
    byId('mcLinkClose')?.addEventListener('click', () => byId('mcLinkDialog').close());
    byId('mcLinkChooseBtn')?.addEventListener('click', () => changeInstance('choose'));
    byId('mcLinkRefreshBtn')?.addEventListener('click', () => changeInstance('refresh'));
    byId('mcLinkUnlinkBtn')?.addEventListener('click', () => changeInstance('unlink'));

    byId('mcTabPacks')?.addEventListener('click', () => switchMcTab('packs'));
    byId('mcTabSchematics')?.addEventListener('click', () => switchMcTab('schematics'));
    byId('mcSchematicSearch')?.addEventListener('input', () => {
      if (uiState.mcInfo) renderMcSchematicRows(uiState.mcInfo);
    });

    byId('mcSyncEnabledPacksBtn')?.addEventListener('click', async () => {
      const mc = uiState.mcInfo;
      if (!mc || uiState.changingInstance || state.rendering || state.scenePreparing) return;
      const paths = mc.resourcepacks.filter(p => p.enabledInMc && !p.unsupported).map(p => p.path);
      if (!paths.length) return;
      setBusy(true, '正在同步 MC 材质包…');
      try {
        state.packs = await window.mcLink.syncPacks({ paths, mode: 'replace-mc' });
        await reloadPackResources();
        setMcStatus(`已按游戏顺序同步 ${paths.length} 个启用的材质包。`);
        log(`已同步 MC 启用材质包（${paths.length} 个）。`, 'ok');
      } catch (err) {
        setMcStatus('同步材质包失败：' + err.message, true);
        log('同步材质包失败：' + err.message, 'err');
      } finally {
        setBusy(false);
        renderMcPackRows(mc);
      }
    });

    byId('menuVersionMapping')?.addEventListener('click', () => {
      if (typeof toggleFileMenu === 'function') toggleFileMenu(false);
      openVersionMappingDialog();
    });
    byId('btnOpenVersionMapping')?.addEventListener('click', () => openVersionMappingDialog());
    byId('versionMapClose')?.addEventListener('click', () => byId('versionMappingDialog')?.close());
    byId('versionMapKeepCurrent')?.addEventListener('click', () => byId('versionMappingDialog')?.close());
    byId('versionMapApply')?.addEventListener('click', applyVersionMappingFromDialog);

    byId('menuHelp')?.addEventListener('click', () => openModalClean(byId('helpDialog')));
    byId('helpClose')?.addEventListener('click', () => byId('helpDialog')?.close());
  }

  wireEvents();

  let initialized = false;
  window.McVersionUi = {
    async initFromSettings(settings) {
      if (initialized) return;
      initialized = true;
      uiState.versionMappingDefault = settings?.versionMappingDefault === 'legacy' ? 'legacy' : 'remap';
      uiState.versionMappingRules = { ...(settings?.versionMappingRules || {}) };
      uiState.versionMappingRemember = settings?.versionMappingRemember === true;
      if (settings?.linkedMcDir) {
        await refreshMcInspection();
      } else {
        updateSidebarLinkBadge();
      }
    },
    handleSchematicOpened(info) {
      updateFileVersionBanner(info);
      const compat = info?.versionCompatibility;
      if (compat?.hasDifferences && !uiState.versionMappingRemember) {
        log(`检测到跨版本方块差异（投影 ${compat.schematicVersionLabel} → ${compat.targetVersionLabel}），可选择更改映射或保留旧版。`);
        openVersionMappingDialog(compat);
      }
    },
    openMcLinkDialog() {
      openModalClean(byId('mcLinkDialog'));
      renderMcLinkDialog();
      return refreshMcInspection();
    },
    openVersionMappingDialog,
    syncStatusVersion: updateSidebarLinkBadge,
  };
  if (window.__initialUiSettings) {
    window.McVersionUi.initFromSettings(window.__initialUiSettings);
  }
})();
