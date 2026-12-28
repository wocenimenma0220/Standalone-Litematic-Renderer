'use strict';

/** 预览界面通过预加载桥调用 Java；相机变化留在 GPU，导出按所选分辨率重新渲染。拖动旋转参考 quickcraft，俯仰限制为 ±85 度，缩放采用指数变化。 */

const $ = (id) => document.getElementById(id);
document.title = '投影渲染';
const appVersionBadge=$('appVersionBadge');
if(appVersionBadge)appVersionBadge.textContent=AppVersion.display.toUpperCase();
const titlebarAppVersion=$('titlebarAppVersion');
if(titlebarAppVersion)titlebarAppVersion.textContent=AppVersion.display;
function entitySummary(report){
  if(!report?.saved)return '';
  return `  实体 ${report.rendered} / ${report.saved}`+(report.unsupported?`  ${report.unsupported} 个实体暂未显示`:'');
}

const els = {
  materials:$('btnMaterials'), menuMaterials:$('menuMaterials'),
  status: $('engineStatus'),
  dot: document.querySelector('.brand .dot'),
  open: $('btnOpen'),
  fileInfo: $('fileInfo'),
  skinOnline: $('skinOnline'),
  skinPlayer: $('skinPlayer'),
  skinImport: $('skinImport'),
  skinInfo: $('skinInfo'),
  realLighting: $('realLighting'), lightingEnabled:$('lightingEnabled'),
  largeProjection:$('largeProjection'), showCoordinates:$('showCoordinates'), coordinates:$('coordinates'),
  lodPreview: $('lodPreview'),streamInfo: $('streamInfo'),
  geometryBudget:$('geometryBudget'),
  preloadMode:$('preloadMode'),preload:$('btnPreload'),preloadInfo:$('preloadInfo'),
  viewDistance:$('viewDistance'),viewDistanceNumber:$('viewDistanceNumber'),viewDistanceVal:$('viewDistanceVal'),
  previewBackend: $('previewBackend'), previewBackendInfo: $('previewBackendInfo'),
  rotation: $('rotation'),
  rotationVal: $('rotationVal'),
  slant: $('slant'),
  slantVal: $('slantVal'),
  zoom: $('zoom'),
  zoomVal: $('zoomVal'),
  size: $('size'),
  transparent: $('transparent'),
  bg: $('bg'),
  render: $('btnRender'),
  export: $('btnExport'),
  exportGif: $('btnExportGif'),
  exportSheet: $('btnExportSheet'),
  sheetView1: $('sheetView1'),
  sheetView2: $('sheetView2'),
  viewPreset: $('viewPreset'),
  rotate90: $('btnRotate90'),
  flipSlant: $('btnFlipSlant'),
  preview: $('preview'),
  gl: $('gl'),
  flyBtn: $('btnFly'),
  flyHint: $('flyHint'),
  flyMouseHint: $('flyMouseHint'), crosshair: $('crosshair'),
  placeholder: $('placeholder'),
  viewport: $('viewport'),
  busy: $('busy'),
  busyText: $('busyText'),
  log: $('log'),
  stats: $('stats'),
  exportMode: $('exportMode'),
  sheetMode: $('btnSheetMode'),
  bgMode: $('bgMode'),
  stopRender: $('btnStopRender'), fileDropHint: $('fileDropHint'), fileDropMessage: $('fileDropMessage'),
  sidebar: $('sidebar'),
  sidebarPanel: $('sidebarPanel'),
  toggleSidebar: $('btnToggleSidebar'),
  toolRail: $('toolRail'),
  toggleToolRail: $('btnToggleToolRail'),
  importBackground: $('btnImportBackground'),
  fullscreen: $('btnFullscreen'),
  welcome: $('welcomeDialog'),
  welcomeClose: $('welcomeClose'),
  authorLink: $('authorLink'),
  welcomeError: $('welcomeError'),
  inspector: $('blockInspector'), inspectClose: $('inspectClose'), inspectName: $('inspectName'),
  inspectStateTitle: $('inspectStateTitle'),
  inspectId: $('inspectId'), inspectPosition: $('inspectPosition'), inspectProperties: $('inspectProperties'),
  inspectInventory: $('inspectInventory'), inspectInventoryStatus: $('inspectInventoryStatus'), inspectItems: $('inspectItems'),
  inspectItemDetails: $('inspectItemDetails'), inspectItemName: $('inspectItemName'), inspectItemData: $('inspectItemData'),
  inspectDataDetails: $('inspectDataDetails'), inspectData: $('inspectData'),
  packList: $('packList'),
  menuFile: $('menuFile'),
  menuFileDrop: $('menuFileDrop'),
  menuOpenSchematic: $('menuOpenSchematic'),
  menuImportPack: $('menuImportPack'),
  menuExportPng: $('menuExportPng'),
  menuExportGif: $('menuExportGif'),
  menuQuit: $('menuQuit'),
};

const state = {
  file: null,
  info: null,
  lastResult: null,
  previewGeneration: 0,
  rendering: false,
  stopping: false, stopped: false, fileOpening: false, engineNeedsOpen: false,
  zoom: 1,
  packs: [],
  resourcesLoaded: false,
  defaultGameVersion: '',
  clientJar: '',
  /** GPU 预览就绪后，相机变化不再调用 JVM。 */
  view: null,
  viewReady: false,
  previewBackend: 'gpu', cpuPreview: false, cpuPreviewReady: false,
  exportMode: 'gpu',
  sheetMode: false,
  sheetView1: 'dimetric_front',
  sheetView2: 'dimetric_back',
  sheetOutputDir: '',
  sheetCopyClipboard: true,
  sheetStyle: null,
  sheetAssets: {},
  lastSheet: null,
  lodPreview: true, largeProjection:false,projectionMode:'auto',
  geometryBudgetMB:256,
  preloadMode:'streaming',
  viewDistance:6,

  fly: false,
  flyPos: [0, 0, 0],
  flyYaw: 0,
  flyPitch: 0,
  keys: new Set(),
  animHandle: 0,
  flyDirty: false, flyTime: null, flyLookActive: false, flyLockPending: false, flyLockGeneration: 0,
  flyDiscardLockDelta: false,
  background: null,
  fullscreen: false,
  sidebarCollapsed: false,
  toolRailCollapsed: false,
  recentProjections: [],
  inspectGeneration: 0,
  inspectedBlock: null,
};

const PREVIEW_FULL_SIZE = 2048;
/** 拖动时降低绘图分辨率，松开后恢复原尺寸，减少像素填充开销。 */
const INTERACTIVE_MAX_EDGE = 512;


function log(message, cls) {
  const line = document.createElement('div');
  if (cls) line.className = cls;
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  line.textContent = `[${t}] ${message}`;
  els.log.appendChild(line);
  if (cls === 'err' && $('debugConsole').classList.contains('hidden')) workspace.showError(message);
  els.log.scrollTop = els.log.scrollHeight;
  while (els.log.childElementCount > 300) els.log.removeChild(els.log.firstChild);
}

function setStatus(text, cls) {
  els.status.textContent = text;
  els.dot.className = 'dot' + (cls ? ' ' + cls : '');
  const brand = els.dot.parentElement;
  if (brand) {
    brand.classList.toggle('is-idle', cls === 'ok' && (text === '就绪' || text === '引擎就绪'));
    brand.classList.toggle('is-err', cls === 'err');
  }
}

function renderRecentHistory(entries) {
  const list = $('recentHistoryList');
  const empty = $('recentHistoryEmpty');
  if (!list || !empty) return;

  state.recentProjections = Array.isArray(entries) ? entries : [];
  list.replaceChildren();
  empty.hidden = state.recentProjections.length > 0;

  for (const item of state.recentProjections) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'recent-history-item';
    button.title = item.path || item.name || '';

    const icon = document.createElement('img');
    icon.className = 'recent-history-icon';
    icon.src = '../projection-file.svg';
    icon.alt = '';
    icon.draggable = false;

    const copy = document.createElement('span');
    copy.className = 'recent-history-copy';
    const name = document.createElement('span');
    name.className = 'recent-history-name';
    name.textContent = item.name || '未命名投影';

    const meta = document.createElement('span');
    meta.className = 'recent-history-meta';
    const model = item.gameVersion && item.gameVersion !== '未绑定' ? `Minecraft ${item.gameVersion}` : '未绑定';
    const blockCount = Number.isFinite(item.totalBlocks) ? `${Number(item.totalBlocks).toLocaleString()} 方块` : '';
    meta.textContent = [model, blockCount].filter(Boolean).join(' · ');

    copy.append(name, meta);
    button.append(icon, copy);
    if (window.workspaceExplorer?.mountHistoryItem) {
      window.workspaceExplorer.mountHistoryItem(list, button, item);
    } else {
      button.addEventListener('click', () => {
        if (item.path) loadFile(item.path).catch(error => log('重新打开历史投影失败：' + error.message, 'err'));
      });
      list.append(button);
    }
  }
  window.workspaceExplorer?.syncHistorySelectionUi?.();
}

function setBusy(on, text) {
  if(!on&&(state.stopping||state.fileOpening)){updateButtons();return;}
  state.rendering = on;
  els.busy.classList.toggle('hidden', !on);
  if (text) els.busyText.textContent = text;
  updateButtons();
  if(!on&&typeof scheduleSelectionMesh==='function')scheduleSelectionMesh();
}

function updateButtons() {
  const busy=state.rendering||state.scenePreparing||state.stopping;
  const ready = !!state.file && !busy && !state.engineNeedsOpen;
  els.render.disabled = !state.file || busy;
  if (els.sheetMode) els.sheetMode.disabled = busy || !!window.projectionEditor?.enabled;
  els.stopRender.disabled=state.stopping||!state.file||!(busy||state.viewReady||state.cpuPreviewReady||cpuPreviewRunning);
  els.stopRender.lastChild.textContent=state.stopping?' 停止中…':' 停止渲染';
  els.open.disabled=state.fileOpening||state.stopping;
  els.materials.disabled=els.menuMaterials.disabled=!ready;
  els.export.disabled = !ready;
  els.exportGif.disabled = !ready;
  if (els.exportSheet) els.exportSheet.disabled = !ready;
  els.menuExportPng.disabled = !ready;
  els.menuExportGif.disabled = !ready;
  els.skinOnline.disabled = busy||state.scenePreparing;
  els.skinImport.disabled = busy||state.scenePreparing;
  els.skinPlayer.disabled = busy||state.scenePreparing;
  els.realLighting.disabled = busy || !els.lightingEnabled.checked;
  els.lightingEnabled.disabled = busy;
  els.largeProjection.disabled=busy||state.previewBackend==='cpu';
  $('projectionMode').disabled=els.largeProjection.disabled;
  els.previewBackend.disabled = busy;
  els.lodPreview.disabled = busy || state.previewBackend === 'cpu'||!state.largeProjection;
  els.geometryBudget.disabled=busy||state.previewBackend==='cpu'||!state.largeProjection;
  els.preloadMode.disabled=busy||state.previewBackend==='cpu'||!state.largeProjection;
  els.preload.disabled=els.preloadMode.disabled||!state.viewReady||state.scenePreparing||state.preloadMode==='streaming';
  els.viewDistance.disabled=els.viewDistanceNumber.disabled=busy||state.previewBackend==='cpu';
  els.flyBtn.disabled = state.rendering || !state.viewReady || state.cpuPreview;
  els.menuImportPack.disabled = $('menuImportPackFolder').disabled = busy || !state.resourcesLoaded;
  $('sceneCacheLimit').disabled=$('sceneCacheClear').disabled=busy||state.scenePreparing;
  updatePackButtons();
  workspace.updateStatus();
}


function isEditLightingFrozen() {
  return !!(window.projectionEditor?.enabled || state.editLightingFrozen);
}
function effectiveLighting(options = {}) {
  if (options.forceLightingUpdate) {
    return { lightingEnabled: els.lightingEnabled.checked, realLighting: els.realLighting.checked };
  }
  if (isEditLightingFrozen()) {
    return { lightingEnabled: false, realLighting: false };
  }
  return { lightingEnabled: els.lightingEnabled.checked, realLighting: els.realLighting.checked };
}
function syncEditLightingHint() {
  const hint = $('editLightingFreezeHint');
  if (hint) hint.classList.toggle('hidden', !isEditLightingFrozen());
}

function renderParams(width, height) {
  const transparent = ['studio', 'checker'].includes(els.bgMode.value) || els.transparent.checked;
  const lightFlags = effectiveLighting();
  const params = {
    rotation: Number(els.rotation.value),
    slant: Number(els.slant.value),
    width,
    height,
    transparent,
    realLighting: lightFlags.realLighting,
    lightingEnabled: lightFlags.lightingEnabled,
    selection:state.selection?.bounds(state.viewReady&&state.view?{min:state.view.min,max:state.view.max}:null)||undefined,
  };
  if (!transparent) {
    params.backgroundMode = els.bgMode.value;
    params.background = hexToInt(cssColor(els.bgMode.value) || '#22262e');
    params.checkerSize = Math.round(10 * (window.devicePixelRatio || 1));
  }
  return params;
}

function hexToInt(hex) {
  return parseInt(hex.replace('#', ''), 16) & 0xFFFFFF;
}

/** 按视口实际设备像素尺寸渲染，避免浏览器二次缩放破坏纹理清晰度。 */
let cpuPreviewRunning = false, cpuPreviewPending = null, lastCpuPreviewKey = null;
function invalidateCpuPreview() {
  state.previewGeneration++;
  if(cpuPreviewPending){cpuPreviewPending.resolve(null);cpuPreviewPending=null;}
  lastCpuPreviewKey=null;
}
function requestPreview(interactive, options = {}) {
  if (state.sheetMode || !state.file || state.stopping || state.stopped || state.engineNeedsOpen) return Promise.resolve(null);
  if(!state.cpuPreview&&state.previewBackend!=='cpu'){if(state.viewReady)drawView();return Promise.resolve(null);}
  if (state.viewReady && !state.cpuPreview) { drawView(); return Promise.resolve(null); }
  const generation = ++state.previewGeneration;
  const box = viewportPixelSize();
  const params = {...renderParams(box.w,box.h),transparent:true,previewZoom:state.zoom,force:options.force===true};
  delete params.background;
  if(interactive)params.interactive=INTERACTIVE_MAX_EDGE;
  const key=JSON.stringify([state.file,params]);
  if(cpuPreviewPending){cpuPreviewPending.resolve(null);cpuPreviewPending=null;}
  if(key===lastCpuPreviewKey&&!options.force){setBusy(false);return Promise.resolve(null);}
  return new Promise(resolve=>{
    cpuPreviewPending={generation,params,key,interactive,resolve,file:state.file};
    pumpCpuPreviews();
  });
}
async function pumpCpuPreviews() {
  if(cpuPreviewRunning)return;
  cpuPreviewRunning=true;
  while(cpuPreviewPending) {
    const job=cpuPreviewPending;cpuPreviewPending=null;let applied=null;
    if(!job.interactive)setBusy(true,'CPU 渲染预览…');
    try {
      const res=await window.engine.renderPreview(job.params);
      if(job.generation===state.previewGeneration&&job.file===state.file&&state.cpuPreview) {
        els.preview.src='data:image/png;base64,'+res.pngBase64;
        await els.preview.decode();
        if(job.generation===state.previewGeneration&&state.cpuPreview) {
          els.preview.classList.remove('hidden');els.gl.classList.add('hidden');els.placeholder.classList.add('hidden');
          els.preview.style.transform='';els.preview.classList.toggle('upscaled',job.interactive);
          els.stats.textContent=`CPU 预览 ${res.width}×${res.height}  渲染 ${res.renderMillis} ms`;
          state.cpuPreviewReady=true;lastCpuPreviewKey=job.params.force?null:job.key;applied=res;
        }
      }
    } catch(error) {
      if(job.generation===state.previewGeneration){log('CPU 预览失败：'+error.message,'err');if(!state.cpuPreviewReady)els.placeholder.classList.remove('hidden');}
    } finally {
      if(job.generation===state.previewGeneration)setBusy(false);
      job.resolve(applied);
    }
  }
  cpuPreviewRunning=false;
}

/** 视口设备像素大小保证一对一采样，支持大投影原尺寸调试。 */
function viewportPixelSize() {
  const dpr = window.devicePixelRatio || 1;
  const rect = els.viewport.getBoundingClientRect();
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  return {
    w: Math.max(256, w),
    h: Math.max(256, h),
  };
}


/** 引擎一次生成几何，浏览器复用已上传缓冲，后续相机操作只更新矩阵。 */
let gpuBuildGeneration=0;
function previewViewPriority(){
  const view=state.view,ready=state.viewReady&&view;
  let eye=ready?view.center.slice():['x','y','z'].map(axis=>(state.info?.size?.[axis]||0)/2);
  if(ready&&state.fly)eye=state.flyPos.slice();
  else if(ready){const dir=view._viewDir(),distance=view.radius*2+32;eye=eye.map((value,i)=>value-dir[i]*distance);}
  const result={eye:eye.map(v=>Math.round(v*4)/4),orbit:!state.fly,distance:state.viewDistance};
  if(ready&&view.lastMatrix)result.planes=Array.from(frustumPlanes(view.lastMatrix));return result;
}
function updateProgressiveStatus(stats){
  if(!stats||state.scenePreparing||state.overview)return;
  setStatus(stats.running?'模型准备完成，正在载入当前视角…':stats.budgetLimited?'已显示当前预算内的细节，可调整视角或提高缓存上限。':'就绪',stats.running||stats.budgetLimited?'':'ok');
}
function showPreviewStage(stage){
  const labels={resources:'正在准备材质资源…',skins:'正在准备玩家皮肤…',indexing:'正在整理投影数据…',lighting:'正在计算光照…',geometry:'正在生成方块与实体模型…',atlas:'正在整理材质贴图…',optimizing:'正在整理透明材质与遮挡关系…',cached:'正在读取已生成模型…',textures:'正在准备材质图片…',encoding:'正在整理模型数据…',transfer:'正在导入模型数据…',decoding:'正在解码材质贴图…',upload:'正在将模型与材质上传至显卡…'};
  if(!labels[stage])return;
  els.busyText.textContent=labels[stage];setStatus(labels[stage],'');
}
function handlePreviewProgress(evt){
  // 只接收当前加载任务的进度，取消或切换投影后忽略迟到事件。
  if(evt.progressId!==String(gpuBuildGeneration)||!state.rendering||state.fileOpening||state.stopping||state.largeProjection||state.cpuPreview)return;
  showPreviewStage(evt.stage);
}
async function buildView(options = {}) {
  if(state.sheetMode)return;
  if(window.projectionEditor?.pending&&!options.editsCommitted)await window.projectionEditor.settle();
  if(window.projectionEditor?.dirty&&!options.editsCommitted)await window.projectionEditor.flush(false);
  if(state.stopping)return;
  if(state.engineNeedsOpen){await loadFile(state.file);return;}
  if(typeof invalidateSelectionMesh==='function')invalidateSelectionMesh();
  resolveProjectionMode();
  const generation=++gpuBuildGeneration;
  state.overview=false;state.scenePreparing=false;
  state.livePreview=false;state.firstDetailLoaded=false;
  invalidateCpuPreview();
  if(state.view?.stream)state.view.disposeBuffers();
  if(state.previewBackend==='cpu') {
    if(state.selection){state.selection.enabled=false;if(typeof updateSelectionUi==='function')updateSelectionUi();}
    if(state.fly)setFly(false);
    state.cpuPreview=true;state.cpuPreviewReady=false;state.viewReady=false;
    if(typeof updateSelectionUi==='function')updateSelectionUi();
    if(state.view){state.view.disposeBuffers();if(state.view.texture)state.view.gl.deleteTexture(state.view.texture);state.view.texture=null;}
    els.gl.classList.add('hidden');els.crosshair.classList.add('hidden');updatePreviewBackend();
    try {
      await window.engine.releaseStreaming();if(generation!==gpuBuildGeneration)return;els.streamInfo.textContent='';
      els.preloadInfo.textContent='预渲染用于 GPU 分块预览。';
      const result=await requestPreview(false,{force:options.force===true});
      if(result)log(`CPU 预览就绪：${result.width}×${result.height}，渲染 ${result.renderMillis} ms。`,'ok');
    } catch(error) {
      if(generation===gpuBuildGeneration){log('CPU 预览失败：'+error.message,'err');setBusy(false);}
    }
    return;
  }
  state.cpuPreview=false;state.cpuPreviewReady=false;updatePreviewBackend();
  setBusy(true, state.largeProjection ? '生成分块模型…' : '生成完整模型…');
  let streamed = state.largeProjection;
  try {
    const lightFlags = effectiveLighting(options);
    if(state.largeProjection) {
      const job=await window.engine.beginPreview({force:options.force===true,realLighting:lightFlags.realLighting,lightingEnabled:lightFlags.lightingEnabled});
      if(generation!==gpuBuildGeneration)return;
      state.scenePreparing=true;state.previewJobId=job.id;updateButtons();let shown=false,live=false,sequence=0,lastPriority='',lastPriorityAt=0;
      previewPushWaiter={id:job.id,latest:null,wake:null};
      try{
      while(generation===gpuBuildGeneration) {
        const query={after:sequence},priority=previewViewPriority(),priorityKey=JSON.stringify(priority);
        if(priorityKey!==lastPriority&&performance.now()-lastPriorityAt>=300){query.view=priority;lastPriority=priorityKey;lastPriorityAt=performance.now();}
        const status=await window.engine.previewStatus(job.id,query);
        if(generation!==gpuBuildGeneration)return;
        if(status.hasFull&&!live&&!shown) {
          const result=await window.engine.previewResult(job.id,false);
          if(generation!==gpuBuildGeneration)return;
          if(state.view?.stream)state.view.disposeBuffers();
          await applyGpuScene(result,{...options,generation,preserveCamera:shown||options.preserveCamera});return;
        }
        if(status.hasOverview&&!shown) {
          const result=await window.engine.previewResult(job.id,true);
          if(generation!==gpuBuildGeneration)return;
          await applyGpuScene(result,{...options,generation});shown=true;
          setBusy(false);els.open.disabled=false;setStatus('总览已显示，正在准备光照与贴图…','');
        }
        if(status.hasLive&&shown&&!live){
          const detail=await window.engine.previewLive(job.id);
          const bitmap=await createImageBitmap(atlasBlobFromPayload(detail),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
          if(generation!==gpuBuildGeneration){bitmap.close();return;}
          state.view.uploadAtlas(bitmap);bitmap.close();state.view.stream.beginProgressive(detail.meshTransfer.id,detail.sections);
          if(detail.skins){const s=detail.skins;els.skinInfo.textContent=`皮肤：缓存 ${s.cached}  新下载 ${s.downloaded}  本地 ${s.local}  默认 ${s.fallback}`;}
          state.livePreview=true;state.overview=false;live=true;drawView();
          log('开始逐块补充完整细节，保留尚未替换的总览。');
        }
        if(live){
          state.view.stream.appendProgressive(status.sections,status.committedBytes);sequence=status.next;
          els.stats.textContent=`完整细节逐块载入  已生成 ${status.published.toLocaleString()} / ${status.total.toLocaleString()} 区块`;
          setStatus(`正在补充完整细节：${status.published.toLocaleString()} / ${status.total.toLocaleString()} 区块`,'');
          if(status.hasFull&&sequence===status.total){
            const result=await window.engine.previewComplete(job.id);if(generation!==gpuBuildGeneration)return;
            state.view.stream.finishProgressive(result);
            els.stats.textContent=`${result.quads.toLocaleString()} 面  ${(result.meshBytes/1048576).toFixed(1)} MB  完整模型已生成`+entitySummary(result.entities);
            log(`完整模型已生成：${result.quads.toLocaleString()} 面，准备 ${result.exportMillis} ms；保留已载入区块，继续补充当前视角。`,'ok');
            window.engine.previewDiagnostic(`detail generation complete: ${result.quads} faces, ${result.exportMillis} ms; GPU residents retained`).catch(()=>{});
            drawView();return;
          }
        }
        if(shown&&!live){const labels={skins:'准备玩家皮肤',indexing:'整理区块',lighting:'计算全局光照',sprites:'准备特殊方块贴图'};setStatus('总览已显示，'+(labels[status.stage]||'正在准备光照与贴图')+'…','');}
        if(status.stage==='failed')throw Error(status.error||'完整场景准备失败');
        if(status.stage==='cancelled')return;
        const pushed=previewPushWaiter?.latest;
        const hasPendingWork=status.next<status.published||(pushed&&((pushed.hasOverview&&!shown)||(pushed.hasLive&&!live)||pushed.published>sequence||pushed.hasFull||pushed.stage!==status.stage));
        if(hasPendingWork){await new Promise(resolve=>setTimeout(resolve,0));}
        else{await waitForPreviewPush(job.id,shown&&!live?350:500);}
      }
      }finally{if(previewPushWaiter?.id===job.id)previewPushWaiter=null;}
      return;
    }
    const res = await window.engine.exportScene({force:options.force===true,realLighting:lightFlags.realLighting,lightingEnabled:lightFlags.lightingEnabled,streaming:false,progressId:String(generation)});
    if(generation!==gpuBuildGeneration)return;
    streamed=!!res.meshTransfer;await applyGpuScene(res,{...options,generation});
  } catch (err) {
    if(generation!==gpuBuildGeneration)return;
    if((state.overview||state.livePreview)&&state.viewReady){log('后续细节准备失败，保留已显示画面：'+err.message,'err');setStatus('后续细节准备失败，可重新渲染重试。','err');return;}
    state.viewReady = false;
    els.crosshair.classList.add('hidden');
    els.gl.classList.add('hidden');
    window.engine.previewDiagnostic('preview failed: '+(err?.stack||err)).catch(()=>{});
    if(streamed) {
      log('大投影载入失败：'+(err?.message||err),'err');
      setStatus('大投影载入失败，请查看日志。','err');
      els.placeholder.classList.remove('hidden');
      return;
    }
    // GPU 失败必须显示明确错误，不能被 CPU 回退静默掩盖。

    log('3D 视图不可用，回退到 CPU 渲染：' + (err && err.stack ? err.stack : err), 'err');
    setStatus('3D 视图失败：' + (err && err.message ? err.message : err), 'err');

    const stack = (err && err.stack ? err.stack : '').split('\n').slice(0, 4).join(' <- ');
    document.title = '投影渲染  3D 预览不可用';
    state.cpuPreview=true;state.cpuPreviewReady=false;updatePreviewBackend();
    await requestPreview(false);
  } finally {
    if(generation===gpuBuildGeneration){state.scenePreparing=false;setBusy(false);state.previewJobId=null;updateProgressiveStatus(state.view?.stream?.stats());if(state.view?.stream?.progressComplete)refreshSceneCacheInfo().catch(()=>{});if(state.view?.stream&&state.viewReady&&!state.overview&&state.preloadMode!=='streaming')startPreload();if(typeof scheduleSelectionMesh==='function')scheduleSelectionMesh();}
  }
}


async function applyGpuScene(res,options={}) {
  state.overview=res.overview===true;
    const isCurrent=()=>options.generation==null||options.generation===gpuBuildGeneration;
    if(!isCurrent())throw Error('预览任务已更新');
    if(!res.overview&&state.rendering)showPreviewStage('decoding');
    // 直接将数据 URL 解码为 Blob，避免触发 CSP 禁止的 fetch 路径。

    // 图集解码禁用预乘透明度，保持与 SRC_ALPHA 混合及 CPU PNG 原始像素一致，防止玻璃变灰。


    const atlasImage = await createImageBitmap(atlasBlobFromPayload(res), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    if(!isCurrent()){atlasImage.close();throw Error('预览任务已更新');}
    if(!res.overview&&state.rendering){
      showPreviewStage('upload');
      // 先绘制当前阶段，再执行同步的模型解析和显卡上传。
      await new Promise(resolve=>{
        let frame;
        const finish=()=>{clearTimeout(timer);cancelAnimationFrame(frame);resolve();};
        // 后台窗口可能暂停绘制，不能让模型加载一直等待动画帧。
        const timer=setTimeout(finish,50);
        frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(finish);});
      });
      if(!isCurrent()){atlasImage.close();throw Error('预览任务已更新');}
    }

    if (!state.view) state.view = new GpuView(els.gl);
    const streamed = !!res.meshTransfer;
    if(streamed)state.viewReady=false;
    const stats = ['LMESH5','LMESH6','LMESH7'].includes(res.meshFormat)
      ? await state.view.uploadLodStream((offset,length)=>window.engine.readSceneChunk(res.meshTransfer.id,offset,length),res.meshTransfer.size,{
          overview:res.overview===true,coarseOverview:res.coarseOverview===true,
          budgetBytes:state.geometryBudgetMB*1048576,
          readPage:page=>window.engine.readScenePage(page.source||res.meshTransfer.id,page),
          readPages:pages=>window.engine.readScenePages(pages[0].source||res.meshTransfer.id,pages),
          isCurrent,
          onChange:stats=>{
            if(!isCurrent()||!state.view?.stream||state.cpuPreview)return;
            els.streamInfo.textContent=(stats.progressive?`已生成 ${stats.publishedSections} / ${stats.totalExpected} 区块  当前细节 ${stats.detailResidents} 块  `:state.overview?'总览  完整材质准备中  ':'')+`已载入 ${stats.residentSections} / ${stats.requestedSections} 区块  几何 ${(stats.residentBytes/1048576).toFixed(1)} / ${(stats.budgetBytes/1048576).toFixed(0)} MB`+(stats.budgetLimited?'  内存预算已满':'');
            $('pageReadInfo').textContent=`读盘 ${(stats.bytesRead/1048576).toFixed(1)} MB  解压 ${(stats.decodedBytes/1048576).toFixed(1)} MB  读取临时 ${(stats.transferPeakBytes/1048576).toFixed(1)} / ${(stats.transferLimitBytes/1048576).toFixed(0)} MB`;
            updatePreloadInfo(stats);
            if(stats.progressive&&stats.detailResidents&&!state.firstDetailLoaded){state.firstDetailLoaded=true;log('首批材质区块已载入，正在补充其余区块。','ok');}
            updateProgressiveStatus(stats);
            if(state.viewReady)scheduleStreamView();
          },
          onError:error=>{if(isCurrent())log('分块载入失败：'+error.message,'err');},
        })
      : streamed
      ? await state.view.uploadMeshStream((offset,length)=>window.engine.readSceneChunk(res.meshTransfer.id,offset,length),res.meshTransfer.size,
        (loaded,total)=>{if(isCurrent()){const text=`正在导入模型至显卡… ${Math.floor(loaded/Math.max(1,total)*100)}%`;els.busyText.textContent=text;setStatus(text,'');}},isCurrent)
      : state.view.uploadMesh(res.meshArrayBuffer);
    if(!isCurrent()){atlasImage.close();throw Error('预览任务已更新');}
    state.view.setFrameBounds(res.min,res.max);
    if(!['LMESH5','LMESH6','LMESH7'].includes(res.meshFormat)){els.streamInfo.textContent='完整模型已载入';$('pageReadInfo').textContent='';}
    state.view.uploadAtlas(atlasImage);
    atlasImage.close();
    state.viewReady = true;
    if(typeof updateSelectionUi==='function')updateSelectionUi();
    if(!res.overview)setStatus('模型数据已载入，正在准备当前视角…','');
    els.crosshair.classList.toggle('hidden',!state.fly);
    if(state.fly&&!state.animHandle)state.animHandle=requestAnimationFrame(flyTick);

    if (res.skins) {
      const s = res.skins;
      els.skinInfo.textContent = `皮肤：缓存 ${s.cached}  新下载 ${s.downloaded}  本地 ${s.local}  默认 ${s.fallback}`;
    }

    els.gl.classList.remove('hidden');
    els.preview.classList.add('hidden');
    els.placeholder.classList.add('hidden');
    if (!options.preserveCamera) resetFlyToCenter();
    drawView();
    if(!res.overview){if(state.view.stream)updateProgressiveStatus(state.view.stream.stats());else setStatus('就绪','ok');}
    if(!res.overview&&state.preloadMode!=='streaming')startPreload();else updatePreloadInfo();
    const mib = (res.meshBytes / 1048576).toFixed(1);
    const v = state.view;
    els.stats.textContent = (res.overview?'总览  完整材质准备中  ':'')+`${stats.quads.toLocaleString()} 面  ${(stats.totalVertices / 1000).toFixed(0)}k 顶点  ${mib} MB`+entitySummary(res.entities);
    els.stats.title=res.entities?.saved?`已显示 ${res.entities.rendered} 个指定类型实体；其他类型 ${res.entities.unsupported} 个，隐形 ${res.entities.invisible} 个。`:'';
    reportFraming();
    log(`${res.overview?'简化总览已生成':'模型数据已载入'}：${stats.quads.toLocaleString()} 面，${mib} MB，准备 ${res.exportMillis} ms`, 'ok');
    if(res.diskCacheHit)log('已复用磁盘场景缓存，跳过模型重建。','ok');if(res.cacheWarning)log(res.cacheWarning);if(!res.overview)refreshSceneCacheInfo().catch(()=>{});
    window.engine.previewDiagnostic(`preview ready: ${stats.quads} faces; sectioned=${!!state.view.stream}; chunkedTransfer=${streamed}`).catch(()=>{});
}


function atlasBlobFromPayload(payload) {
  if (payload?.atlasArrayBuffer) return new Blob([payload.atlasArrayBuffer], { type: 'image/png' });
  return base64ToBlob(payload.atlasDataUrl);
}

let previewPushWaiter = null;
function wakePreviewWaiter(evt) {
  if (!previewPushWaiter || evt.id !== previewPushWaiter.id) return;
  previewPushWaiter.latest = evt;
  if (previewPushWaiter.wake) {
    const fn = previewPushWaiter.wake;
    previewPushWaiter.wake = null;
    fn();
  }
}
function waitForPreviewPush(id, timeoutMs) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (previewPushWaiter && previewPushWaiter.id === id) previewPushWaiter.wake = null;
      resolve();
    }, timeoutMs);
    if (previewPushWaiter && previewPushWaiter.id === id) {
      previewPushWaiter.wake = () => { clearTimeout(timer); resolve(); };
    }
  });
}

function base64ToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(0, comma);
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const mime = /:(.*?);/.exec(meta);
  return new Blob([bytes], { type: mime ? mime[1] : 'image/png' });
}


function reportFraming() {
  const v = state.view;
  if (!v) return;
  const m = v.lastM;
  if (!m) return;

  const c = v.center;
  const proj = (X, Y, Z) => {
    const x = m[0] * X + m[4] * Y + m[8] * Z + m[12];
    const y = m[1] * X + m[5] * Y + m[9] * Z + m[13];
    const w2 = m[3] * X + m[7] * Y + m[11] * Z + m[15];
    return [x / w2, y / w2];
  };
  const pc = proj(c[0], c[1], c[2]);
  const p0 = proj(v.min[0], v.min[1], v.min[2]);
  const p1 = proj(v.max[0], v.max[1], v.max[2]);
  const d = v.diag || {};
  window.__framingInfo = `vpC=${(d.vpClient || []).join('x')} vpR=${(d.vpRect || []).join('x')}`
    + ` | cvC=${(d.cvClient || []).join('x')} cvR=${(d.cvRect || []).join('x')}`
    + ` | buf=${(d.buf || []).join('x')} dpr=${d.dpr}`
    + ` | fit=${(v.fitScale || 0).toFixed(2)}`
    + ` | centre=(${pc[0].toFixed(2)},${pc[1].toFixed(2)})`;
  document.title = state.info ? `${state.info.name} - 投影渲染` : '投影渲染';
}
/** 按背景选择返回 RGBA 清屏颜色，透明时返回空值。明亮背景便于检查玻璃和水的颜色，棋盘格用于辨认透明像素。 */
function backdropColor() {
  switch (els.bgMode.value) {
    case 'sky':  return [0.55, 0.70, 1.00, 1];
    case 'white': return [1, 1, 1, 1];
    case 'dark':  return [0.14, 0.14, 0.15, 1];
    case 'color': {
      const color = hexToInt(els.bg.value);
      return [(color >>> 16 & 255)/255,(color >>> 8 & 255)/255,(color & 255)/255,1];
    }
    default:      return null;
  }
}

let refineTimer = null;
let viewFrame = 0;
let lastViewKey = null;
let lastDrawnView = null;
const INTERACTION_EDGE = 768;
const REFINE_DELAY = 160;

/** 将滑杆和滚轮输入合并为每个显示帧一次绘制。 */
function scheduleView() {
  if (viewFrame) return;
  viewFrame = requestAnimationFrame(() => {
    viewFrame = 0;
    drawView(true);
  });
}

/** 几何完成只使画面失效，不重新启动交互质量调整。 */
let streamViewTimer=0,lastStreamDraw=-Infinity;
function scheduleStreamView() {
  if(viewFrame||streamViewTimer)return;
  // 自动上传刷新按批次合并，指针、滚轮和漫游相机仍即时绘制。

  const interval=state.scenePreparing?250:100;
  const delay=state.view?.stream?.running?Math.max(0,interval-(performance.now()-lastStreamDraw)):0;
  streamViewTimer=setTimeout(()=>{streamViewTimer=0;if(viewFrame)return;viewFrame=requestAnimationFrame(()=>{viewFrame=0;lastStreamDraw=performance.now();drawView(dragging||state.fly&&state.flyLookActive);});},delay);
}

/** 空闲时复用已显示帧，运动结束后恢复原生分辨率。 */
function drawView(interactive = false) {
  if(state.sheetMode||state.stopping||state.stopped||state.fileOpening)return;
  updateCoordinates();
  if(state.cpuPreview) {
    if(!state.cpuPreviewReady)return;
    clearTimeout(refineTimer);
    if(interactive===true)refineTimer=setTimeout(()=>drawView(),REFINE_DELAY);
    requestPreview(interactive===true);
    return;
  }
  if (!state.view || !state.viewReady) return;
  if (viewFrame) { cancelAnimationFrame(viewFrame); viewFrame = 0; }
  clearTimeout(refineTimer);
  const background = backdropColor();
  const view = state.view;
  const cam = state.fly ? flyCamera() : orbitCamera();
  cam.focus=state.selection?.bounds({min:view.min,max:view.max})||null;
  cam.selectionBox=state.selection?.enabled?state.selection.range({min:view.min,max:view.max}):null;
  cam.background = background;
  cam.searchDim=!!(window.blockSearch?.active&&$('blockSearchDim').checked);
  cam.searchRevision=window.blockSearch?.revision||0;
  cam.editTarget=window.workspaceExplorer?.previewBox||(window.projectionEditor?.enabled?window.projectionEditor.target:null);
  if(window.projectionEditor?.dirty)cam.occlusion=false;
  cam.lodEnabled=state.lodPreview;
  if(state.overview){cam.lodEnabled=true;cam.lodLevel=3;}
  if (interactive === true) {
    const box = viewportPixelSize();
    cam.renderScale = Math.min(1, INTERACTION_EDGE / Math.max(box.w, box.h));
    refineTimer = setTimeout(() => drawView(), REFINE_DELAY);
  }
  const key = JSON.stringify([view.revision, cam, els.viewport.clientWidth, els.viewport.clientHeight, window.devicePixelRatio]);
  if (lastDrawnView === view && lastViewKey === key) { state.flyDirty = false; return; }
  view.draw(cam);
  lastDrawnView = view;
  lastViewKey = key;
  state.flyDirty=false;
}

/** 环绕模式使用正交相机，保持完整模型取景。 */
function orbitCamera() {
  return {
    orbit: true,
    rotationDeg: Number(els.rotation.value),
    slantDeg: Number(els.slant.value),
    zoom: state.zoom,
  };
}

/** 漫游使用建筑内部的透视相机，按键移动与鼠标转向分开处理。 */
function flyCamera() {
  const yaw = state.flyYaw, pitch = state.flyPitch;
  const dir = [
    -Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  ];
  const p = state.flyPos;
  return {
    eye: p,
    target: [p[0] + dir[0], p[1] + dir[1], p[2] + dir[2]],
    up: [0, 1, 0],
    fovDeg: 70,
    viewDistance:state.viewDistance,
    orthoHeight: 1,
  };
}


function resetFlyToCenter() {
  if(!state.view)return;
  state.flyPos=Array.from(state.view.center);
  state.flyYaw=0;state.flyPitch=0;
  updateCoordinates();
}
function updateCoordinates() {
  const visible=els.showCoordinates.checked&&state.fly&&state.viewReady&&!state.cpuPreview;
  els.coordinates.classList.toggle('hidden',!visible);
  if(visible)els.coordinates.textContent=state.flyPos.map((v,i)=>['X','Y','Z'][i]+': '+v.toFixed(2)).join('  ');
}

/** 只在漫游活动时按帧处理持续按下的移动键。 */
function flyTick(time) {
  if (!state.fly || !state.viewReady) {
    state.animHandle = 0;
    return;
  }
  const elapsed=state.flyTime===null?1/60:Math.max(0,Math.min(.05,(time-state.flyTime)/1000));
  state.flyTime=time;
  const speed = (heldShortcut('boost',state.keys) ? 24 : 9) * elapsed;
  const yaw = state.flyYaw;
  const forward = [-Math.sin(yaw), 0, -Math.cos(yaw)];
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const p = state.flyPos;
  const step = (vec, sign, scale) => {
    p[0] += vec[0] * sign * scale;
    p[1] += vec[1] * sign * scale;
    p[2] += vec[2] * sign * scale;
  };
  if (heldShortcut('forward',state.keys)) step(forward,1,speed);
  if (heldShortcut('backward',state.keys)) step(forward,-1,speed);
  if (heldShortcut('right',state.keys)) step(right,1,speed);
  if (heldShortcut('left',state.keys)) step(right,-1,speed);
  if (heldShortcut('up',state.keys)) p[1]+=speed;
  if (heldShortcut('down',state.keys)) p[1]-=speed;
  if(['forward','backward','left','right','up','down'].some(action=>heldShortcut(action,state.keys)))state.flyDirty=true;
  if(state.flyDirty)drawView(true);
  state.animHandle = requestAnimationFrame(flyTick);
}


function syncAngleLabels() {
  const yaw = Math.round(els.rotation.value);
  const pitch = Math.round(els.slant.value);
  const zoom = state.zoom.toFixed(2);
  els.rotationVal.textContent = yaw + '°';
  els.slantVal.textContent = pitch + '°';
  els.zoomVal.textContent = zoom + '×';
  if (els.viewPreset && window.ViewPresets) {
    const matched = window.ViewPresets.matchAngles(Number(els.rotation.value), Number(els.slant.value));
    els.viewPreset.value = matched ? matched.id : 'custom';
  }
  workspace.drawAxes(yaw, pitch);
  const hudCamera = $('hudCamera');
  if (hudCamera) hudCamera.textContent = `Yaw: ${yaw}° | Pitch: ${pitch}° | Zoom: ${zoom}×`;
}


let sliderTimer = null;
function onSliderCommit() {
  clearTimeout(sliderTimer);
  sliderTimer = setTimeout(() => drawView(), 40);
}

els.rotation.addEventListener('input', () => { syncAngleLabels(); scheduleView(); });
els.slant.addEventListener('input', () => { syncAngleLabels(); scheduleView(); });
els.rotation.addEventListener('change', onSliderCommit);
els.slant.addEventListener('change', onSliderCommit);

els.zoom.addEventListener('input', () => {
  state.zoom = Number(els.zoom.value);
  syncAngleLabels();
  applyZoomToPreview();
});


function applyZoomToPreview() {
  els.preview.style.transform = '';
  scheduleView();
}


const DRAG_RADIANS_PER_PIXEL = 0.015;
const MOUSE_LOOK_RADIANS_PER_PIXEL = 0.0025;
const MAX_PITCH = 85;
let dragging = false;
let dragX = 0;
let dragY = 0;
let flyPress=null,hoverPoint=null;

els.viewport.addEventListener('pointerdown', (e) => {
  if(state.sheetMode||e.target.closest('#startActions, .sheet-result-panel, .block-inspector, .projection-fly-hotbar, .viewport-hud-stack'))return;
  if(state.fly)return;

  if (e.button !== 0 && e.button !== 2) return;
  dragging = true;
  dragX = e.clientX;
  dragY = e.clientY;
  els.viewport.setPointerCapture(e.pointerId);
  els.viewport.classList.add('grabbing');
});

els.viewport.addEventListener('mousedown',e=>{
  if(state.fly&&mouseShortcut('inspect',e)&&!e.target.closest('.block-inspector'))flyPress={distance:0,x:e.clientX,y:e.clientY,resume:!state.flyLookActive};
});
// 鼠标锁定使用 mousemove，兼容不发送 pointermove 的平台。
els.viewport.addEventListener('mousemove', (e) => {
  if(state.fly){
    const locked=document.pointerLockElement===els.viewport;
    if(!state.flyLookActive||!state.viewReady||e.target.closest('.block-inspector'))return;
    let dx=0,dy=0;
    if(!locked)return;
    dx=e.movementX;dy=e.movementY;
    // 重新锁定后的第一个非零鼠标增量仅作为新基准，不用于转向；零增量事件不能消耗该基准。


    if(state.flyDiscardLockDelta){if(dx||dy)state.flyDiscardLockDelta=false;return;}
    if(flyPress)flyPress.distance+=Math.hypot(dx,dy);
    state.flyYaw-=dx*MOUSE_LOOK_RADIANS_PER_PIXEL;
    state.flyPitch=Math.max(-MAX_PITCH*Math.PI/180,Math.min(MAX_PITCH*Math.PI/180,state.flyPitch-dy*MOUSE_LOOK_RADIANS_PER_PIXEL));
    if(dx||dy)state.flyDirty=true;
    return;
  }
});
els.viewport.addEventListener('pointermove', (e) => {
  if(state.fly)return;
  if (!dragging) return;
  const dx = e.clientX - dragX;
  const dy = e.clientY - dragY;
  dragX = e.clientX;
  dragY = e.clientY;


  const degPerPixel = DRAG_RADIANS_PER_PIXEL * (180 / Math.PI);
  let rotation = Number(els.rotation.value) + dx * degPerPixel;
  let slant = Number(els.slant.value) + dy * degPerPixel;

  rotation = ((rotation % 360) + 360) % 360;
  slant = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, slant));

  els.rotation.value = String(Math.round(rotation));
  els.slant.value = String(Math.round(slant));
  syncAngleLabels();

  // 指针移动只合并为每帧一次绘制请求，避免排队超过引擎处理能力。

  if (!dragPending) {
    dragPending = true;
    requestAnimationFrame(() => {
      dragPending = false;
      if (dragging) drawView(true);
    });
  }
});

let dragPending = false;

function endDrag(e) {
  if(state.fly)return;
  if (!dragging) return;
  dragging = false;
  els.viewport.classList.remove('grabbing');
  if (e && e.pointerId !== undefined && els.viewport.hasPointerCapture(e.pointerId)) {
    els.viewport.releasePointerCapture(e.pointerId);
  }
  drawView();
}
els.viewport.addEventListener('mouseup',e=>{
  if(state.fly){
    const press=flyPress;flyPress=null;
    if(mouseShortcut('inspect',e)&&press&&Math.max(press.distance,Math.hypot(e.clientX-press.x,e.clientY-press.y))<=4){
      if(press.resume||!els.inspector.classList.contains('hidden')){closeInspector();resumeFlyLook();}
      else inspectCenter();
    }
  }
});

els.viewport.addEventListener('pointerup', endDrag);
els.viewport.addEventListener('pointercancel', endDrag);
els.viewport.addEventListener('pointerleave',()=>{hoverPoint=null;});
els.viewport.addEventListener('contextmenu', (e) => e.preventDefault());

els.viewport.addEventListener(
  'wheel',
  (e) => {
    if(state.sheetMode||e.target.closest('.sheet-result-panel, .block-inspector, .projection-fly-hotbar'))return;
    e.preventDefault();

    state.zoom *= Math.exp(-e.deltaY / 100 * 0.12);
    state.zoom = Math.max(0.05, Math.min(20, state.zoom));
    els.zoom.value = String(state.zoom);
    syncAngleLabels();
    applyZoomToPreview();
  },
  { passive: false }
);

function populateViewSelects() {
  if (!window.ViewPresets) return;
  if (els.viewPreset) {
    els.viewPreset.replaceChildren();
    const customOpt = new Option('自定义视角', 'custom');
    customOpt.disabled = true;
    els.viewPreset.add(customOpt);
    for (const p of window.ViewPresets.LIST) els.viewPreset.add(new Option(p.label, p.id));
  }
  if (els.sheetView1) {
    els.sheetView1.replaceChildren();
    els.sheetView1.add(new Option('当前交互视角', 'current'));
    for (const p of window.ViewPresets.LIST) els.sheetView1.add(new Option(p.label, p.id));
    els.sheetView1.value = state.sheetView1;
  }
  if (els.sheetView2) {
    els.sheetView2.replaceChildren();
    els.sheetView2.add(new Option('当前视角背面 (+180°)', 'current_reverse'));
    els.sheetView2.add(new Option('当前交互视角', 'current'));
    for (const p of window.ViewPresets.LIST) els.sheetView2.add(new Option(p.label, p.id));
    els.sheetView2.value = state.sheetView2;
  }
}
populateViewSelects();

function applyViewAngles(yawDeg, slantDeg) {
  if (state.fly) setFly(false);
  const yaw = ((Number(yawDeg) || 0) % 360 + 360) % 360;
  const slant = Math.max(-90, Math.min(90, Number(slantDeg) || 0));
  els.rotation.value = String(yaw);
  els.slant.value = String(slant);
  syncAngleLabels();
  if (state.cpuPreview) requestPreview(false);
  else drawView();
}


els.viewPreset?.addEventListener('change', () => {
  const p = window.ViewPresets?.find(els.viewPreset.value);
  if (p) applyViewAngles(p.yaw, p.slant);
});

els.rotate90?.addEventListener('click', () => {
  const cur = Number(els.rotation.value) || 0;
  applyViewAngles(cur + 90, Number(els.slant.value));
});

els.flipSlant?.addEventListener('click', () => {
  const stops = [30, 89, 0, -89];
  const cur = Number(els.slant.value) || 0;
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(cur - stops[i]) < Math.abs(cur - stops[best])) best = i;
  }
  applyViewAngles(Number(els.rotation.value), stops[(best + 1) % stops.length]);
});

els.transparent.addEventListener('change', () => {
  els.bg.disabled = els.transparent.checked;
  drawView();
});
els.bg.addEventListener('change', () => {
  els.bgMode.value = 'color';
  els.bgMode.dispatchEvent(new Event('change'));
});

function applyBackdrop(resetExport = false) {
  const mode = els.bgMode.value;
  const transparent = mode === 'studio' || mode === 'checker';
  if (resetExport || transparent) els.transparent.checked = transparent;
  els.transparent.disabled = transparent;
  els.viewport.classList.toggle('studio', mode === 'studio');
  els.bg.disabled = els.transparent.checked;
  els.viewport.style.background = '';
  els.viewport.classList.toggle('checker', mode === 'checker');
  els.viewport.classList.toggle('image-background', mode === 'image');
  els.viewport.style.backgroundColor = cssColor(mode);
  els.viewport.style.backgroundImage = mode === 'image' && state.background
    ? `url("${state.background.dataUrl}")` : '';
}

els.bgMode.addEventListener('change', async () => {
  applyBackdrop(true);
  drawView();
  try { await window.appUi.setBackgroundMode(els.bgMode.value, els.bg.value); }
  catch (error) { log('背景设置失败：' + error.message, 'err'); }
});

els.exportMode?.addEventListener('change', async () => {
  const previous = state.exportMode;
  const mode = els.exportMode.value === 'cpu' ? 'cpu' : 'gpu';
  state.exportMode = mode;
  try {
    await window.appUi.setExportMode(mode);
    log(mode === 'gpu' ? '导出引擎已切换为：GPU 极速。' : '导出引擎已切换为：CPU 精确。');
  } catch (error) {
    state.exportMode = previous;
    els.exportMode.value = previous;
    log('保存导出引擎失败：' + error.message, 'err');
  }
});


function cssColor(mode) {
  switch (mode) {
    case 'sky':   return '#8cb3ff';
    case 'white': return '#ffffff';
    case 'dark':  return '#242427';
    case 'color': return els.bg.value;
    default:      return '';
  }
}

applyBackdrop(true);

function useBackground(background) {
  if (background.color) els.bg.value = background.color;
  state.background = background.dataUrl ? background : null;
  els.bgMode.querySelector('option[value="image"]').disabled = !state.background;
  els.bgMode.value = background.mode;
  els.importBackground.title = state.background ? `${background.name}  点击更换，10 MB 以内` : 'PNG / JPG，10 MB 以内';
  applyBackdrop(true); drawView();
}
els.importBackground.addEventListener('click', async () => {
  els.importBackground.disabled = true;
  try {
    const background = await window.appUi.importBackground();
    if (background) { useBackground(background); log('已导入背景：' + background.name, 'ok'); }
  } catch (error) { log('背景导入失败：' + error.message, 'err'); }
  finally { els.importBackground.disabled = false; }
});
function updateFullscreen(fullscreen) {
  state.fullscreen = fullscreen;
  els.fullscreen.querySelector('span').textContent = fullscreen ? '退出' : '全屏';
  els.fullscreen.setAttribute('aria-pressed', String(fullscreen));
  const studioFs = $('studioFullscreenBtn');
  if (studioFs) {
    studioFs.textContent = fullscreen ? '退出全屏' : '全屏';
    studioFs.title = els.fullscreen.title;
    studioFs.setAttribute('aria-pressed', String(fullscreen));
  }
  const winMax = $('winMaximize');
  if (winMax) winMax.disabled = !!fullscreen;
  drawView();
}
async function setFullscreen(enabled) {
  try { updateFullscreen((await window.appUi.fullscreen(enabled)).fullscreen); }
  catch (error) { log('全屏切换失败：' + error.message, 'err'); }
}
els.fullscreen.addEventListener('click', () => setFullscreen(!state.fullscreen));
window.appUi.onFullscreen(updateFullscreen);

function updateWindowMaximized(maximized) {
  const btn = $('winMaximize');
  if (!btn) return;
  btn.dataset.maximized = String(!!maximized);
  const label = maximized ? '向下还原' : '最大化';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  document.body.classList.toggle('is-maximized', !!maximized);
}
$('winMinimize')?.addEventListener('click', () => window.appUi.minimize?.().catch(() => {}));
$('winMaximize')?.addEventListener('click', async () => {
  try { updateWindowMaximized((await window.appUi.toggleMaximize?.())?.maximized); }
  catch { }
});
$('winClose')?.addEventListener('click', () => {
  if (window.appUi.closeWindow) window.appUi.closeWindow().catch(() => window.close());
  else window.close();
});
window.appUi.onMaximized?.(updateWindowMaximized);
window.appUi.isMaximized?.().then((res) => updateWindowMaximized(res?.maximized)).catch(() => {});
window.appUi.onDevReloadCss?.((file) => {
  const cleanName = String(file || '').split(/[\\/]/).pop();
  document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
    const base = link.getAttribute('href')?.split('?')[0] || '';
    if (!cleanName || base.endsWith(cleanName)) {
      link.setAttribute('href', `${base}?v=${Date.now()}`);
    }
  });
});

function applySidebarCollapsed(collapsed) {
  state.sidebarCollapsed = collapsed;
  els.sidebarPanel.classList.toggle('collapsed', collapsed);
  els.sidebar.inert = collapsed;
  const label = collapsed ? '展开属性面板' : '收起属性面板';
  els.toggleSidebar.title = label;
  els.toggleSidebar.setAttribute('aria-label', label);
  els.toggleSidebar.setAttribute('aria-expanded', String(!collapsed));
  requestAnimationFrame(drawView);
}
els.toggleSidebar.addEventListener('click', async () => {
  applySidebarCollapsed(!state.sidebarCollapsed);
  try { await window.appUi.setSidebarCollapsed(state.sidebarCollapsed); }
  catch (error) { log('面板设置保存失败：' + error.message, 'err'); }
});

function applyToolRailCollapsed(collapsed) {
  state.toolRailCollapsed = collapsed === true;
  els.toolRail.classList.toggle('collapsed', state.toolRailCollapsed);
  const label = state.toolRailCollapsed ? '展开侧栏' : '收起侧栏';
  els.toggleToolRail.title = label;
  els.toggleToolRail.setAttribute('aria-label', label);
  els.toggleToolRail.setAttribute('aria-expanded', String(!state.toolRailCollapsed));
  requestAnimationFrame(drawView);
}
els.toggleToolRail.addEventListener('click', async () => {
  applyToolRailCollapsed(!state.toolRailCollapsed);
  try { await window.appUi.setToolRailCollapsed(state.toolRailCollapsed); }
  catch (error) { log('侧栏设置保存失败：' + error.message, 'err'); }
});

async function dismissWelcome(forever) {
  try { await window.appUi.dismissWelcome(forever); els.welcome.close(); }
  catch (error) {
    els.welcomeError.textContent = '无法保存选择：' + error.message;
    els.welcomeError.classList.remove('hidden');
  }
}
els.welcomeClose.addEventListener('click', () => dismissWelcome(false));
$('menuAbout').addEventListener('click', () => {
  toggleFileMenu(false);
  els.welcome.showModal();
});
els.authorLink.addEventListener('click', async event => {
  event.preventDefault();
  try { await window.appUi.openAuthorLink(); }
  catch (error) { log('打开网页失败：' + error.message, 'err'); }
});
workspace.initialize();
window.__uiReady = (async () => {
  try {
    const settings = await window.appUi.settings();
    setConsoleHidden(settings.consoleHidden===true,false);
    state.previewBackend=settings.previewBackend==='cpu'?'cpu':'gpu';
    state.exportMode=settings.exportMode==='cpu'?'cpu':'gpu';if(els.exportMode)els.exportMode.value=state.exportMode;
    state.defaultGameVersion=settings.defaultGameVersion||'';
    state.sheetView1=settings.sheetView1||'dimetric_front';if(els.sheetView1)els.sheetView1.value=state.sheetView1;
    state.sheetView2=settings.sheetView2||'dimetric_back';if(els.sheetView2)els.sheetView2.value=state.sheetView2;
    applySheetOutputDir(settings.sheetOutputDir||'');
    state.sheetCopyClipboard=settings.sheetCopyClipboard!==false;if($('sheetCopyClipboard'))$('sheetCopyClipboard').checked=state.sheetCopyClipboard;
    state.sheetStyle=window.SheetStyle?window.SheetStyle.normalizeSheetStyle(settings.sheetStyle):null;
    state.sheetAssets={...(settings.sheetAssets||{})};
    setSheetMode(settings.sheetMode===true,{persist:false,buildIfNeeded:false});
    state.largeProjection=settings.largeProjection===true;els.largeProjection.checked=state.largeProjection;
    state.projectionMode=settings.projectionMode||'auto';$('projectionMode').value=state.projectionMode;
    setShortcutBindings(settings.keybindings);
    els.lightingEnabled.checked=settings.lightingEnabled!==false;
    els.showCoordinates.checked=settings.showCoordinates===true;
    state.lodPreview=settings.lodPreview!==false;els.lodPreview.checked=state.lodPreview;
    state.geometryBudgetMB=settings.geometryBudgetMB??256;els.geometryBudget.value=String(state.geometryBudgetMB);
    state.preloadMode=settings.preloadMode??'streaming';els.preloadMode.value=state.preloadMode;
    applyViewDistance(settings.viewDistance??6,false);
    els.previewBackend.value=state.previewBackend;updatePreviewBackend();
    els.realLighting.checked = settings.realLighting === true;
    useBackground(settings.background);
    applySidebarCollapsed(settings.sidebarCollapsed);
    applyToolRailCollapsed(settings.toolRailCollapsed);
    renderRecentHistory(settings.recentProjections);
    window.__initialUiSettings = settings;
    window.McVersionUi?.initFromSettings(settings);
    window.SheetStudioUi?.initFromSettings?.(settings);
  } catch (error) { log('界面设置加载失败：' + error.message, 'err'); }
})();


/** 漫游按帧推进而非按键重复事件，保证持续移动平滑且不依赖系统按键重复速度。 */
function updateFlyMouseHint() {
  els.flyMouseHint.classList.toggle('hidden',!state.fly);
  els.flyMouseHint.textContent = state.flyLookActive ? `${shortcutHint('close')} 释放鼠标` : '点击视口继续漫游';
  document.body.classList.toggle('mouse-look',state.fly&&state.flyLookActive);
  window.projectionEditor?.refreshVisibility();
}
function pauseFlyLook(release=true) {
  state.flyLockGeneration++;state.flyLockPending=false;
  state.flyLookActive=false;state.flyDiscardLockDelta=false;state.keys.clear();shortcutHeldKeys.clear();hoverPoint=null;flyPress=null;
  if(release&&document.pointerLockElement===els.viewport)document.exitPointerLock();
  updateFlyMouseHint();
}
function activateFlyLook() {
  // 指针锁定事件和请求回调可能重复报告同次获取，只在进入活动状态时重置基准。

  if(!state.flyLookActive)state.flyDiscardLockDelta=true;
  state.flyLookActive=true;state.flyLockPending=false;hoverPoint=null;
  els.viewport.focus({preventScroll:true});updateFlyMouseHint();
}
function resumeFlyLook() {
  if(!state.fly)return;
  if(document.pointerLockElement===els.viewport){activateFlyLook();return;}
  if(state.flyLockPending)return;
  const generation=++state.flyLockGeneration;
  state.flyLookActive=false;state.flyLockPending=true;hoverPoint=null;updateFlyMouseHint();
  const failed=()=>{
    if(generation!==state.flyLockGeneration||!state.fly||document.pointerLockElement===els.viewport)return;
    pauseFlyLook(false);
    log('鼠标锁定失败。请点击预览区重新锁定；Esc 或切换窗口会释放鼠标。', 'err');
  };
  if(!els.viewport.requestPointerLock){failed();return;}
  try {
    const request=els.viewport.requestPointerLock();
    if(request&&typeof request.then==='function')request.then(()=>{
      if(generation!==state.flyLockGeneration||!state.fly)return;
      if(document.pointerLockElement!==els.viewport){failed();return;}
      activateFlyLook();
    }).catch(failed);
  } catch(_error){failed();}
}
document.addEventListener('pointerlockerror',()=>{
  if(state.fly&&state.flyLockPending){
    pauseFlyLook(false);
    log('鼠标未能锁定，请点击预览区重试。', 'err');
  }
});
document.addEventListener('pointerlockchange',()=>{
  if(document.pointerLockElement===els.viewport){
    if(!state.fly||(!state.flyLookActive&&!state.flyLockPending))document.exitPointerLock();
    else activateFlyLook();
  } else if(state.fly)pauseFlyLook(false);
});
function setFly(on) {
  if(on&&(!state.viewReady||state.cpuPreview))return;
  dragging=false;flyPress=null;hoverPoint=null;els.viewport.classList.remove('grabbing');
  state.fly = on;
  state.keys.clear();state.flyTime=null;state.flyDirty=true;
  els.crosshair.classList.toggle('hidden',!on||!state.viewReady);
  if (on) {
    resetFlyToCenter();
    document.body.classList.add('flying');
    els.flyBtn.textContent = '退出漫游';
    els.flyHint.classList.remove('hidden');
    resumeFlyLook();
    if (!state.animHandle) state.animHandle = requestAnimationFrame(flyTick);
  } else {
    pauseFlyLook();
    closeInspector();
    document.body.classList.remove('flying');
    els.flyBtn.textContent = '漫游';
    els.flyHint.classList.add('hidden');
    if (state.animHandle) {
      cancelAnimationFrame(state.animHandle);
      state.animHandle = 0;
    }
  }
  drawView();
}

els.flyBtn.addEventListener('click', () => setFly(!state.fly));

// 视口拥有输入时阻止 Tab、空格、回车和 Alt 激活页面控件，表单输入保留正常行为。

function preventPreviewKeyDefault(event){
  if(shortcutInputTarget(event)||document.querySelector('dialog[open]'))return;
  if(state.fly&&(state.flyLookActive||state.flyLockPending)||state.selection?.enabled&&isShortcut('nudge',event))event.preventDefault();
}
window.addEventListener('keydown',preventPreviewKeyDefault,true);
window.addEventListener('keyup',preventPreviewKeyDefault,true);
window.addEventListener('keydown', (e) => {
  if(document.querySelector('dialog[open]')||bindingCaptureAction||shortcutInputTarget(e))return;
  if (isShortcut('fullscreen',e)) { e.preventDefault(); if(!e.repeat)setFullscreen(!state.fullscreen); return; }
  if (els.welcome.open) return;
  if (isShortcut('close',e) && state.fullscreen) { e.preventDefault(); setFullscreen(false); return; }
  if(isShortcut('close',e)&&state.fly){closeInspector();pauseFlyLook();e.preventDefault();return;}
  if (isShortcut('fly',e)) {
    if(!e.repeat)setFly(!state.fly);
    e.preventDefault();
    return;
  }
  if(state.fly&&isShortcut('inspect',e)){e.preventDefault();if(!e.repeat)inspectCenter();return;}
  if(e.target.closest && e.target.closest('.block-inspector'))return;
  if (!state.fly||!state.flyLookActive) return;
  if (['forward','backward','left','right','up','down','boost'].some(action=>isShortcut(action,e))) {
    state.keys.add(normalizedKey(e.code));
    e.preventDefault();
    if (!state.animHandle) state.animHandle = requestAnimationFrame(flyTick);
  }
});

window.addEventListener('keyup', (e) => state.keys.delete(normalizedKey(e.code)));
// 窗口失焦后可能收不到 keyup，必须清空按键状态，避免相机持续漂移。
window.addEventListener('blur', () => {state.keys.clear();if(state.fly)pauseFlyLook();});


/** 画布每帧按 CSS 布局调整大小，ResizeObserver 负责缩放后立即触发绘制。 */
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => drawView()).observe(els.viewport);
}


function toggleSettingsMenu(force) {
  const btn = $('menuSettings');
  const drop = $('menuSettingsDrop');
  if (!drop) return;
  const show = force === undefined ? drop.classList.contains('hidden') : !!force;
  drop.classList.toggle('hidden', !show);
  if (btn) btn.setAttribute('aria-expanded', String(show));
  if (show) {
    els.menuFileDrop?.classList.add('hidden');
    toggleWorkspaceModeMenu(false);
  }
}

function toggleFileMenu(force) {
  const show = force === undefined ? els.menuFileDrop.classList.contains('hidden') : force;
  els.menuFileDrop.classList.toggle('hidden', !show);
  if (show) {
    toggleSettingsMenu(false);
    toggleWorkspaceModeMenu(false);
  }
}

function toggleWorkspaceModeMenu(force) {
  const button = $('brandMenuButton');
  const drop = $('workspaceModeMenu');
  if (!button || !drop) return;
  const show = force === undefined ? drop.classList.contains('hidden') : !!force;
  drop.classList.toggle('hidden', !show);
  button.setAttribute('aria-expanded', String(show));
  if (show) {
    els.menuFileDrop?.classList.add('hidden');
    toggleSettingsMenu(false);
  }
}

els.menuFile.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleFileMenu();
});

$('brandMenuButton')?.addEventListener('click', event => {
  event.stopPropagation();
  toggleWorkspaceModeMenu();
});
$('workspaceModeMenu')?.addEventListener('click', event => {
  event.stopPropagation();
  if (event.target.closest('button')) toggleWorkspaceModeMenu(false);
});

$('menuSettings')?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleSettingsMenu();
});
$('menuSettingsDrop')?.addEventListener('click', (e) => e.stopPropagation());

document.addEventListener('click', () => {
  toggleFileMenu(false);
  toggleSettingsMenu(false);
  toggleWorkspaceModeMenu(false);
});
els.menuFileDrop.addEventListener('click', (e) => e.stopPropagation());

els.menuOpenSchematic.addEventListener('click', () => {
  toggleFileMenu(false);
  openSchematic();
});
els.menuImportPack.addEventListener('click', async () => {
  toggleFileMenu(false);
  await importPack();
});
$('menuImportPackFolder').addEventListener('click',async()=>{toggleFileMenu(false);await importPack('folder');});
els.menuExportPng.addEventListener('click', () => { toggleFileMenu(false); exportPng(); });
els.menuExportGif.addEventListener('click', () => { toggleFileMenu(false); exportGif(); });
els.menuQuit.addEventListener('click', () => {
  window.close();
});

async function openSchematic() {
  const file = await window.shellApi.openSchematic();
  if (!file) return;
  await loadFile(file);
}

let fileOpenGeneration=0;
let stopRenderPromise=null;
function hasActiveRender() {
  return state.rendering||state.scenePreparing||state.fileOpening||cpuPreviewRunning||state.view?.stream?.running
    ||(typeof selectionMeshRunning!=='undefined'&&selectionMeshRunning);
}
function discardPreview() {
  window.projectionEditor?.reset();
  window.blockSearch?.clear();
  window.SheetExporter?.invalidateCache();
  clearSheetResult();
  ++gpuBuildGeneration;
  invalidateCpuPreview();
  if(typeof invalidateSelectionMesh==='function')invalidateSelectionMesh();
  if(state.fly)setFly(false);
  state.keys.clear();closeInspector();
  clearTimeout(refineTimer);clearTimeout(streamViewTimer);streamViewTimer=0;
  if(viewFrame){cancelAnimationFrame(viewFrame);viewFrame=0;}
  state.scenePreparing=false;state.overview=false;state.livePreview=false;state.previewJobId=null;
  state.viewReady=false;state.cpuPreviewReady=false;
  if(typeof updateSelectionUi==='function')updateSelectionUi();
  if(state.view)state.view.disposeBuffers();
  els.gl.classList.add('hidden');els.preview.classList.add('hidden');els.crosshair.classList.add('hidden');
  els.placeholder.classList.remove('hidden');
  els.streamInfo.textContent='';els.stats.textContent='—';
}
function stopRendering() {
  if(window.projectionEditor?.pending)return window.projectionEditor.settle().then(()=>stopRendering());
  if(window.projectionEditor?.dirty)return window.projectionEditor.flush(false).then(()=>stopRendering());
  if(stopRenderPromise)return stopRenderPromise;
  const stopping=++fileOpenGeneration;
  state.stopping=true;state.stopped=true;state.fileOpening=false;state.engineNeedsOpen=!!state.file;
  discardPreview();
  els.placeholder.textContent='渲染已停止，点击「重新渲染」继续';
  setBusy(true,'正在强制停止渲染…');
  // 启动资源初始化时尚未打开投影，取消排队打开无需中断资源初始化。
  stopRenderPromise=(async()=>{
    if(state.resourcesLoaded)await window.engine.forceStop();
    log('已强制停止当前预览。');
    if(stopping===fileOpenGeneration)setStatus('渲染已停止，可重新渲染或拖入新投影。','');
  })().catch(error=>{
    log('停止渲染失败：'+error.message,'err');
    throw error;
  }).finally(()=>{
    stopRenderPromise=null;state.stopping=false;
    if(stopping===fileOpenGeneration){state.fileOpening=false;setBusy(false);}
    updateButtons();
  });
  return stopRenderPromise;
}
els.stopRender.addEventListener('click',()=>{stopRendering().catch(()=>{});});

let fileDragDepth=0;
function hideFileDropHint(){fileDragDepth=0;els.fileDropHint.classList.add('hidden');}
function isFileDrag(event){return Array.from(event.dataTransfer?.types||[]).includes('Files');}
window.addEventListener('dragenter',event=>{
  if(!isFileDrag(event))return;
  event.preventDefault();fileDragDepth++;
  els.fileDropMessage.textContent=hasActiveRender()||state.stopping
    ?'将停止当前渲染，并打开新的投影或结构'
    :'拖入一个 '+SchematicFormats.label+' 文件，即可开始预览';
  els.fileDropHint.classList.remove('hidden');
});
window.addEventListener('dragover',event=>{
  event.preventDefault();
  if(isFileDrag(event))event.dataTransfer.dropEffect='copy';
});
window.addEventListener('dragleave',event=>{
  if(!isFileDrag(event)&&fileDragDepth===0)return;
  if(--fileDragDepth<=0)hideFileDropHint();
});
window.addEventListener('dragend',hideFileDropHint);
window.addEventListener('blur',hideFileDropHint);
window.addEventListener('drop',event=>{
  event.preventDefault();hideFileDropHint();
  if(window.workspaceExplorer?.handleInternalDrop?.(event))return;
  const files=Array.from(event.dataTransfer?.files||[]);
  if(!files.length)return;
  const validFiles=files.filter(f=>SchematicFormats.accepts(f.name));
  if(!validFiles.length){
    log('请拖入 '+SchematicFormats.label+' 文件。','err');return;
  }
  try{
    const paths=validFiles.map(f=>window.shellApi.droppedFilePath(f)).filter(Boolean);
    if(!paths.length){log('无法读取拖入文件的路径，请从文件夹拖入投影。','err');return;}
    if(window.workspaceExplorer?.handleExternalFilesDrop?.(event,paths))return;
    if(paths.length>1){
      window.workspaceExplorer.composeBatch(paths,{enterEditMode:true}).catch(error=>log('批量组合加载失败：'+error.message,'err'));
      return;
    }
    loadFile(paths[0]);
  }catch(error){log('拖入文件失败：'+error.message,'err');}
});

async function loadFile(file, options = {}) {
  if (!state.resourcesLoaded) {
    pendingOpen = file;
    await window.__resourcesReady;
    if (!state.resourcesLoaded) promptForInstance();
    return;
  }
  await window.projectionEditor?.settle();
  if(window.projectionEditor?.dirty)await window.projectionEditor.flush(false);
  const recovery=hasActiveRender()||state.stopping?stopRendering():Promise.resolve();
  const opening=++fileOpenGeneration;
  const keepFreeze = options.keepEditLightingFrozen === true;
  discardPreview();
  if (keepFreeze) {
    state.editLightingFrozen = true;
    if (typeof syncEditLightingHint === 'function') syncEditLightingHint();
  }
  state.file=file;state.info=null;state.fileOpening=true;state.engineNeedsOpen=true;
  els.fileInfo.classList.add('hidden');
  $('errorNotice').classList.add('hidden');
  $('fileVersionBanner')?.classList.add('hidden');
  els.placeholder.textContent='正在打开投影…';
  setStatus('正在打开投影…','');
  els.open.disabled = true;
  setBusy(true, '读取投影…');
  // 新投影从已知缩放开始取景，避免沿用旧视角而直接进入局部细节。
  state.zoom = 1;
  els.zoom.value = '1';
  syncAngleLabels();
  try {
    await recovery;
    await window.__resourcesReady;
    if(!state.resourcesLoaded)throw Error('资源初始化未完成，请检查启动日志。');
    if(opening!==fileOpenGeneration)return;
    const info = await window.engine.open(file);
    if(opening!==fileOpenGeneration)return;
    state.file = file;
    state.info = info;
    state.engineNeedsOpen=false;state.stopped=false;state.fileOpening=false;
    if(state.selection){state.selection.reset();selectionSession++;}
    showFileInfo(info);
    log(`已打开 ${info.name}（${info.regions.length} 个区域，${info.totalBlocks} 方块）`, 'ok');
    if (info.unresolved) log('存在无法解析的资源：' + JSON.stringify(info.unresolved), 'err');
    setBusy(false);
    window.McVersionUi?.handleSchematicOpened(info);
    window.appUi.recordRecentProjection({
      path: file,
      name: info.name,
      gameVersion: state.defaultGameVersion || '未绑定',
      totalBlocks: info.totalBlocks,
    }).then(result => renderRecentHistory(result.recentProjections))
      .catch(error => log('历史记录保存失败：' + error.message, 'err'));
    if (state.sheetMode) {
      await exportShowcaseSheet({ auto: true, openingToken: opening });
      return;
    }
    await buildView();
    window.workspaceExplorer?.refreshPlacements?.().catch(()=>{});
  } catch (err) {
    if(opening!==fileOpenGeneration)return;
    log('打开失败：' + err.message, 'err');
    state.fileOpening=false;state.stopped=true;
    setStatus('打开失败', 'err');
    els.placeholder.textContent='打开失败，请重新选择投影或点击「重新渲染」重试';
    setBusy(false);
  } finally {
    if(opening===fileOpenGeneration){state.fileOpening=false;updateButtons();}
  }
}

function closeInspector() {
  state.inspectGeneration++;state.inspectedBlock=null;els.inspector.classList.add('hidden');
}
els.inspectClose.addEventListener('click',()=>{closeInspector();resumeFlyLook();});
function dataText(value) { const text=JSON.stringify(value,null,2)||'';return text.length>24000?text.slice(0,24000)+'\n…':text; }
function showInspection(result) {
  pauseFlyLook();
  workspace.showPanel('view');
  state.inspectedBlock=result;
  els.inspectName.textContent=result.name;els.inspectId.textContent=result.id;
  els.inspectStateTitle.textContent=result.kind==='entity'?'实体状态':'方块状态';
  els.inspectPosition.textContent=`${result.kind==='entity'?'实体  ':''}投影坐标 ${result.position.map(v=>Number.isInteger(v)?v:Number(v.toFixed(3))).join(', ')}  区域 ${result.region}`;
  const labels={facing:'朝向',waterlogged:'含水',type:'形态',part:'部位',powered:'充能',power:'红石强度',lit:'点亮',open:'打开',attachment:'安装方式',level:'等级',rotation:'旋转',occupied:'占用',cracked:'开裂',axis:'轴向',yaw:'水平朝向',pitch:'俯仰角',riding:'乘坐中',wood:'木材',baby:'幼年',pumpkin:'南瓜头',health:'生命值'};
  const values={north:'北',south:'南',west:'西',east:'东',up:'上',down:'下',true:'是',false:'否',single:'单个',left:'左半',right:'右半',head:'床头',foot:'床尾'};
  els.inspectProperties.replaceChildren();
  for(const [key,value] of Object.entries(result.properties||{})){
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=labels[key]||key;dt.title=key;dd.textContent=values[value]?`${value}（${values[value]}）`:String(value);
    els.inspectProperties.append(dt,dd);
  }
  if(!Object.keys(result.properties||{}).length){const dd=document.createElement('dd');dd.textContent='无额外状态';els.inspectProperties.append(dd);}
  const inventory=result.container;els.inspectInventory.classList.toggle('hidden',!inventory);els.inspectItems.replaceChildren();
  els.inspectItemDetails.classList.add('hidden');els.inspectItemDetails.open=false;
  if(inventory){
    const status={saved:'显示投影已保存的内容物。',empty:'已保存为空容器。',missing:'投影未保存内容物，无法确定是否为空。',loot:'内容物尚未生成，投影只保存了战利品表。',personal:'末影箱内容属于玩家数据，方块投影不包含个人仓库。',partial:inventory.partnerMissing?'另一半不在投影中；只显示现有半箱保存的物品。':'只保存了部分内容物数据；显示已保存的物品。'};
    els.inspectInventoryStatus.textContent=`${inventory.doubleChest?'双箱  ':''}${inventory.slots?inventory.slots+' 格  ':''}${status[inventory.status]||''}`;
    const items=inventory.slotItems||inventory.items,capacity=inventory.slots||Math.max(1,...items.map(item=>item.displaySlot+1)),columns=capacity===5?5:capacity<=3?capacity:9;
    els.inspectItems.className='inventory-grid inventory-grid-'+columns;els.inspectItems.setAttribute('role','grid');els.inspectItems.setAttribute('aria-label',result.name+'  '+capacity+' 格');
    const bySlot=new Map(items.map(item=>[item.displaySlot,item]));
    for(let index=0;index<capacity;index++){
      const item=bySlot.get(index),button=document.createElement('button');button.type='button';button.className='inventory-cell';button.dataset.slot=String(index);button.setAttribute('role','gridcell');
      if(!item){button.classList.add('empty');button.disabled=true;button.setAttribute('aria-label','槽位 '+(index+1)+'，空');els.inspectItems.append(button);continue;}
      button.title=item.name+'  '+item.id+'  槽位 '+(index+1)+'  ×'+item.count;button.setAttribute('aria-label',button.title);
      const image=document.createElement(item.icon?'img':'span');image.className='item-icon';if(item.icon){image.src=item.icon;image.alt='';}else image.textContent='◇';
      const count=document.createElement('span');count.className='item-count';count.textContent=item.count>1?String(item.count):'';button.append(image,count);
      button.addEventListener('click',()=>{els.inspectItemName.textContent=item.name+'  '+item.id+'  ×'+item.count+'  槽位 '+(index+1);els.inspectItemData.textContent=JSON.stringify(item.data,null,2);els.inspectItemDetails.classList.remove('hidden');els.inspectItemDetails.open=true;});els.inspectItems.append(button);
    }
  }
  els.inspectDataDetails.classList.toggle('hidden',!result.data);els.inspectDataDetails.open=false;
  els.inspectData.textContent=result.data?dataText(result.data):'';
  els.inspector.classList.remove('hidden');
}
async function inspectAt(clientX,clientY) {
  if(!state.fly||!state.viewReady||state.scenePreparing||state.overview)return;
  drawView();const ray=state.view.rayFromScreen(clientX,clientY);if(!ray)return;
  const generation=++state.inspectGeneration;
  try {
    const result=await window.engine.pickBlock(ray);
    if(generation!==state.inspectGeneration||!state.fly)return;
    if(result.hit)showInspection(result);else closeInspector();
  }catch(error){if(generation===state.inspectGeneration)log('查看状态失败：'+error.message,'err');}
}
function inspectCenter() {
  const box=els.gl.getBoundingClientRect();
  return inspectAt(box.left+box.width/2,box.top+box.height/2);
}

els.open.addEventListener('click', openSchematic);
async function rebuildPreview() {
  if (!state.file || state.rendering || state.scenePreparing) return;
  if (state.sheetMode) {
    await exportShowcaseSheet({ auto: true });
    return;
  }
  closeInspector();
  if (state.fly) pauseFlyLook();
  log('开始重新渲染…');
  await buildView({ force: true, preserveCamera: true });
  if (state.viewReady||state.cpuPreviewReady) log('重新渲染完成，已保留当前视角。', 'ok');
}
els.render.addEventListener('click', rebuildPreview);
els.size?.addEventListener('change', () => {
  if (state.sheetMode && state.file && !state.rendering && !state.scenePreparing) {
    log(`展示图分辨率已调整为 ${els.size.value}，点击「按当前视角重导」或「重新渲染」即可按新尺寸输出。`);
  }
});
els.export.addEventListener('click', () => exportPng());
els.exportGif.addEventListener('click', () => exportGif());
els.exportSheet?.addEventListener('click', () => exportShowcaseSheet({ auto: false }));
els.sheetMode?.addEventListener('click', () => setSheetMode(!state.sheetMode));
els.sheetView1?.addEventListener('change', () => {
  state.sheetView1 = els.sheetView1.value;
  if (state.sheetStyle?.view1) {
    const p = window.ViewPresets?.find(state.sheetView1);
    state.sheetStyle.view1.mode = 'preset';
    state.sheetStyle.view1.preset = state.sheetView1;
    if (p) { state.sheetStyle.view1.yaw = p.yaw; state.sheetStyle.view1.slant = p.slant; }
  }
  window.appUi.setSheetSettings?.({
    sheetView1: state.sheetView1,
    ...(state.sheetStyle ? { sheetStyle: state.sheetStyle } : {}),
  }).catch(() => {});
});
els.sheetView2?.addEventListener('change', () => {
  state.sheetView2 = els.sheetView2.value;
  if (state.sheetStyle?.view2) {
    const p = window.ViewPresets?.find(state.sheetView2);
    state.sheetStyle.view2.mode = 'preset';
    state.sheetStyle.view2.preset = state.sheetView2;
    if (p) { state.sheetStyle.view2.yaw = p.yaw; state.sheetStyle.view2.slant = p.slant; }
  }
  window.appUi.setSheetSettings?.({
    sheetView2: state.sheetView2,
    ...(state.sheetStyle ? { sheetStyle: state.sheetStyle } : {}),
  }).catch(() => {});
});
$('btnSheetDirBrowse')?.addEventListener('click', async () => {
  try {
    const res = await window.shellApi.chooseSheetDir?.();
    if (res && typeof res.dir === 'string') {
      applySheetOutputDir(res.dir);
      log('展示图默认保存位置已设置为：' + res.dir, 'ok');
    }
  } catch (error) { log('设置默认位置失败：' + error.message, 'err'); }
});
$('btnSheetDirReset')?.addEventListener('click', async () => {
  try {
    await window.appUi.setSheetSettings?.({ sheetOutputDir: '' });
    applySheetOutputDir('');
    log('展示图默认保存位置已恢复为“与投影同目录”。');
  } catch (error) { log('重置默认位置失败：' + error.message, 'err'); }
});
$('sheetCopyClipboard')?.addEventListener('change', () => {
  state.sheetCopyClipboard = $('sheetCopyClipboard').checked;
  window.appUi.setSheetSettings?.({ sheetCopyClipboard: state.sheetCopyClipboard }).catch(() => {});
});
$('btnSheetReveal')?.addEventListener('click', () => { if (state.lastSheet?.out) window.shellApi.reveal(state.lastSheet.out); });
$('btnSheetSaveAs')?.addEventListener('click', () => exportShowcaseSheet({ auto: false }));
$('btnSheetRegen')?.addEventListener('click', () => exportShowcaseSheet({ auto: true }));
$('btnSheetExit')?.addEventListener('click', () => setSheetMode(false));

function updatePreviewBackend() {
  els.previewBackendInfo.textContent=state.previewBackend==='cpu'
    ?'CPU 支持旋转和缩放；漫游与方块点选请切换 GPU。'
    :state.cpuPreview?'GPU 不可用，当前使用 CPU 预览。':'GPU 支持实时旋转、缩放和漫游。';
  const hudRenderer = $('hudRenderer');
  if (hudRenderer) {
    hudRenderer.textContent = (state.previewBackend === 'cpu' || state.cpuPreview)
      ? 'Renderer: CPU  软件渲染'
      : 'Renderer: WebGL2 / Isometric Voxel';
  }
  updateButtons();
}
els.previewBackend.addEventListener('change',async()=>{
  const previous=state.previewBackend,backend=els.previewBackend.value;
  setBusy(true,'切换预览渲染方式…');
  try { await window.appUi.setPreviewBackend(backend); }
  catch(error){els.previewBackend.value=previous;log('保存渲染方式失败：'+error.message,'err');setBusy(false);return;}
  if(state.fly)setFly(false);
  state.previewBackend=backend;updatePreviewBackend();
  log('预览已切换为 '+backend.toUpperCase()+'。');
  if(state.file)await buildView({preserveCamera:true});else setBusy(false);
});

$('btnManualRelight')?.addEventListener('click', async () => {
  if (!state.file || state.rendering || state.scenePreparing) return;
  try {
    await buildView({ force: true, preserveCamera: true, forceLightingUpdate: true });
    log('已手动重新计算当前光照。', 'ok');
  } catch (error) {
    log('刷新光照失败：' + error.message, 'err');
  }
});

els.lightingEnabled.addEventListener('change',async()=>{
  const enabled=els.lightingEnabled.checked;
  if(isEditLightingFrozen()){
    try{await window.appUi.setLightingEnabled(enabled);window.SheetExporter?.invalidateCache();log('已保存光照偏好；编辑模式下光照不主动更新，可点击「刷新光照」或退出编辑后生效。');}
    catch(error){els.lightingEnabled.checked=!enabled;log(error.message,'err');}
    updateButtons();return;
  }
  setBusy(true,'更新光照…');
  try{await window.appUi.setLightingEnabled(enabled);window.SheetExporter?.invalidateCache();if(state.file&&!state.sheetMode)await buildView({preserveCamera:true,forceLightingUpdate:true});}
  catch(error){els.lightingEnabled.checked=!enabled;log(error.message,'err');}
  finally{setBusy(false);}
});
els.largeProjection.addEventListener('change',async()=>{
  const enabled=els.largeProjection.checked;setBusy(true,'更新模型…');
  try{await window.appUi.setLargeProjection(enabled);state.projectionMode=enabled?'streaming':'full';$('projectionMode').value=state.projectionMode;state.largeProjection=enabled;window.SheetExporter?.invalidateCache();if(state.file&&!state.sheetMode)await buildView({preserveCamera:true});}
  catch(error){els.largeProjection.checked=state.largeProjection;log(error.message,'err');}
  finally{setBusy(false);}
});
function resolveProjectionMode(){
  const info=state.info,span=info?.size;
  const automatic=!!info&&(info.totalBlocks>=1000000||span&&Math.max(span.x,span.y,span.z)>512);
  state.largeProjection=state.projectionMode==='streaming'||state.projectionMode==='auto'&&automatic;
  els.largeProjection.checked=state.largeProjection;
  $('projectionModeInfo').textContent=state.projectionMode==='auto'?`自动选择：${state.largeProjection?'分块加载，先显示总览':'完整加载'}。可手动指定加载方式。`:state.largeProjection?'先显示总览，再逐块补充完整细节。':'一次载入完整模型，适合较小投影。';
}
$('projectionMode').addEventListener('change',async()=>{
  const previous=state.projectionMode,wasLarge=state.largeProjection;state.projectionMode=$('projectionMode').value;
  try{
    await window.appUi.setProjectionMode(state.projectionMode);resolveProjectionMode();
    // 自动选择与手动指定得到相同加载方式时，复用已显示的模型。
    if(state.file&&(wasLarge!==state.largeProjection||!state.viewReady))await buildView({preserveCamera:true});
    else{updateButtons();updatePreloadInfo();}
  }
  catch(error){state.projectionMode=previous;$('projectionMode').value=previous;resolveProjectionMode();log(error.message,'err');}
});
els.showCoordinates.addEventListener('change',async()=>{
  const enabled=els.showCoordinates.checked;
  try{await window.appUi.setShowCoordinates(enabled);}catch(error){els.showCoordinates.checked=!enabled;log(error.message,'err');}
  updateCoordinates();
});
els.realLighting.addEventListener('change', async () => {
  const enabled = els.realLighting.checked;
  if (isEditLightingFrozen()) {
    try {
      await window.appUi.setRealLighting(enabled);
      window.SheetExporter?.invalidateCache();
      log('已保存平滑光照偏好；编辑模式下光照不主动更新，可点击「刷新光照」或退出编辑后生效。');
    } catch (error) {
      els.realLighting.checked = !enabled;
      log('保存光照设置失败：' + error.message, 'err');
    }
    return;
  }
  setBusy(true, '更新光照…');
  try {
    await window.appUi.setRealLighting(enabled);
  } catch (error) {
    els.realLighting.checked = !enabled;
    log('保存光照设置失败：' + error.message, 'err');
    setBusy(false);
    return;
  }
  log(enabled ? '已开启平滑光照，正在更新预览。' : '已恢复明亮光照，正在更新预览。');
  window.SheetExporter?.invalidateCache();
  if (state.file && !state.sheetMode) await buildView({ preserveCamera: true, forceLightingUpdate: true });
  else setBusy(false);
});

els.lodPreview.addEventListener('change',async()=>{
  const enabled=els.lodPreview.checked;setBusy(true,'更新预览细节…');
  try{await window.appUi.setLodPreview(enabled);state.lodPreview=enabled;const stream=state.view?.stream;if(stream){stream.planKey=null;stream.lastPlan=-Infinity;}if(state.viewReady)drawView();}
  catch(error){els.lodPreview.checked=state.lodPreview;log('更新预览失败：'+error.message,'err');}
  finally{setBusy(false);}
});

function applyViewDistance(value,redraw=true) {
  const parsed=Number(value),distance=String(value??'').trim()!==''&&Number.isFinite(parsed)?Math.max(1,Math.min(128,Math.round(parsed))):state.viewDistance;
  state.viewDistance=distance;els.viewDistance.value=els.viewDistanceNumber.value=String(distance);
  els.viewDistanceVal.textContent=distance+' 区块';
  if(redraw&&state.viewReady)scheduleView();
}
async function saveGeometryBudget() {
  const value=els.geometryBudget.value.trim(),parsed=Number(value);
  const megabytes=value&&Number.isFinite(parsed)?Math.max(32,Math.min(16384,Math.round(parsed))):state.geometryBudgetMB;
  els.geometryBudget.value=String(megabytes);
  try {
    await window.appUi.setGeometryBudget(megabytes);
    state.geometryBudgetMB=megabytes;
    await state.view?.stream?.setBudgetBytes(megabytes*1048576);
    if(state.viewReady)scheduleView();
  } catch(error) {log('更新几何缓存失败：'+error.message,'err');}
}
function updatePreloadInfo(stats=state.view?.stream?.stats()) {
  if(state.previewBackend==='cpu'||!state.largeProjection){
    els.preloadInfo.textContent=state.previewBackend==='cpu'?'预渲染用于 GPU 分块预览。':'完整加载无需分块预渲染。';
    els.preload.textContent='开始预渲染';return;
  }
  const job=stats?.preload;
  const labels={running:'后台预渲染',complete:'预渲染就绪',paused:'预渲染已暂停',limited:'缓存上限已到，可提高上限后继续',error:'预渲染中断，请查看日志后重试'};
  els.preloadInfo.textContent=job?`${labels[job.status]||'预渲染'}  ${job.prepared} / ${job.total} 区块`:state.scenePreparing?'完整区块正在生成，已生成部分会随视角载入。':'随视角按需加载，缓存中的细节可重复使用。';
  els.preload.textContent=job?.status==='running'?'暂停预渲染':job?.status==='limited'||job?.status==='paused'?'继续预渲染':'开始预渲染';
}
function startPreload() {
  const stream=state.view?.stream;if(!stream||state.scenePreparing||state.preloadMode==='streaming')return;
  stream.preload(state.preloadMode,{eye:state.fly?state.flyPos:state.view.center,viewDistance:state.viewDistance});
  updatePreloadInfo();
}
els.preloadMode.addEventListener('change',async()=>{
  try{await window.appUi.setPreloadMode(els.preloadMode.value);state.preloadMode=els.preloadMode.value;state.view?.stream?.stopPreload();if(state.preloadMode!=='streaming')startPreload();else{if(state.view?.stream)state.view.stream.preloadJob=null;updatePreloadInfo();}updateButtons();}
  catch(error){els.preloadMode.value=state.preloadMode;log('保存预渲染方式失败：'+error.message,'err');}
});
els.preload.addEventListener('click',()=>{if(state.view?.stream?.preloadJob?.status==='running')state.view.stream.stopPreload();else startPreload();updatePreloadInfo();});
els.geometryBudget.addEventListener('change',saveGeometryBudget);
els.geometryBudget.addEventListener('keydown',event=>{if(event.key==='Enter')els.geometryBudget.blur();});
async function saveViewDistance(value) {
  applyViewDistance(value);
  try{await window.appUi.setViewDistance(state.viewDistance);}
  catch(error){log('保存视距失败：'+error.message,'err');}
}
els.viewDistance.addEventListener('input',()=>applyViewDistance(els.viewDistance.value));
els.viewDistance.addEventListener('change',()=>saveViewDistance(els.viewDistance.value));
els.viewDistanceNumber.addEventListener('input',()=>{if(els.viewDistanceNumber.validity.valid&&els.viewDistanceNumber.value!=='')applyViewDistance(els.viewDistanceNumber.value);});
els.viewDistanceNumber.addEventListener('change',()=>saveViewDistance(els.viewDistanceNumber.value));

els.skinOnline.addEventListener('change', async () => {
  const online = els.skinOnline.checked;
  els.skinOnline.disabled = true;
  try {
    await window.skins.setOnline(online);
    log(online ? '已开启皮肤联网获取，优先使用缓存。' : '已切换为离线皮肤模式，仅使用缓存和本地 PNG。', 'ok');
    if (state.file && !state.rendering) await buildView({ preserveCamera: true });
  } catch (error) {
    els.skinOnline.checked = !online;
    log('皮肤设置失败：' + error.message, 'err');
  } finally { els.skinOnline.disabled = false; }
});

els.skinImport.addEventListener('click', async () => {
  const identity = els.skinPlayer.value.trim();
  if (!identity) { els.skinPlayer.focus(); log('请先填写皮肤对应的玩家名或 UUID。', 'err'); return; }
  els.skinImport.disabled = true;
  try {
    const result = await window.skins.importLocal(identity);
    if (result.imported) {
      log('已导入 ' + identity + ' 的本地皮肤。', 'ok');
      if (state.file && !state.rendering) await buildView({ preserveCamera: true });
    }
  } catch (error) { log('皮肤导入失败：' + error.message, 'err'); }
  finally { els.skinImport.disabled = false; }
});

function resolveExportMode(override) {
  const value = override || els.exportMode?.value || state.exportMode || 'gpu';
  return value === 'cpu' ? 'cpu' : 'gpu';
}

function gpuExportPayload(params, width, height) {
  return {
    view: state.view,
    width,
    height,
    rotationDeg: params.rotation,
    slantDeg: params.slant,
    transparent: params.transparent,
    backgroundMode: els.bgMode.value,
    backgroundColor: hexToInt(cssColor(els.bgMode.value) || '#22262e'),
    backgroundDataUrl: state.background?.dataUrl || null,
    selection: params.selection || null,
  };
}

async function exportPng(options = {}) {
  if (!state.file || state.rendering || state.scenePreparing) return;
  const opts = options && typeof options === 'object' && !('isTrusted' in options) ? options : {};
  const rawSize = opts.size != null ? String(opts.size) : els.size.value;
  const lossless = rawSize === 'lossless';
  const size = lossless ? 1024 : (Number(rawSize) || 1024);
  const suggested = ((state.info && state.info.name) || 'render') + `_${lossless ? 'lossless' : size}.png`;
  const out = opts.out || await window.shellApi.savePng(suggested);
  if (!out) return;
  const mode = resolveExportMode(opts.mode);
  const params = renderParams(size, size);
  if (mode === 'gpu' && window.GpuExporter) {
    const check = window.GpuExporter.canExport({
      kind: 'png',
      rawSize,
      width: size,
      height: size,
      view: state.view,
      cpuPreview: state.cpuPreview,
      viewReady: state.viewReady,
      scenePreparing: state.scenePreparing,
      overview: state.overview,
    });
    if (check.ok) {
      try {
        const t0 = performance.now();
        const job = await window.GpuExporter.exportPng({ ...gpuExportPayload(params, size, size), out });
        if (job?.id && typeof updateExportTask === 'function') updateExportTask(job);
        log(`GPU 极速导出完成（${size}×${size}，${Math.round(performance.now() - t0)} ms）：${out}`, 'ok');
        return job;
      } catch (err) {
        log('导出失败：' + err.message, 'err');
        return;
      }
    }
    if (check.reason) log(check.reason + '。');
  }
  try {
    return await startBackgroundExport('png', {
      ...params,
      ...(lossless ? { lossless: true } : {}),
      out,
      diagnostics: true,
    });
  } catch (err) {
    log('导出失败：' + err.message, 'err');
  }
}

async function exportGif(options = {}) {
  if (!state.file || state.rendering || state.scenePreparing) return;
  const opts = options && typeof options === 'object' && !('isTrusted' in options) ? options : {};
  const rawSize = opts.size != null ? String(opts.size) : els.size.value;
  const requested = rawSize === 'lossless' ? 4096 : (Number(rawSize) || 1024);
  const size = Math.min(4096, Math.max(64, requested));
  if (rawSize === 'lossless' || requested > 4096) {
    log('GIF 动画最高支持 4096 × 4096，当前已自动按 4096 × 4096 导出。');
  }
  const frames = Number.isInteger(opts.frames) && opts.frames > 0 ? opts.frames : 480;
  const delay = Number.isInteger(opts.delay) && opts.delay >= 1 ? opts.delay : 2;
  const suggested = ((state.info && state.info.name) || 'animation') + '.gif';
  const out = opts.out || await window.shellApi.saveGif(suggested);
  if (!out) return;
  const mode = resolveExportMode(opts.mode);
  const params = renderParams(size, size);
  if (mode === 'gpu' && window.GpuExporter) {
    const check = window.GpuExporter.canExport({
      kind: 'gif',
      rawSize: String(size),
      width: size,
      height: size,
      view: state.view,
      cpuPreview: state.cpuPreview,
      viewReady: state.viewReady,
      scenePreparing: state.scenePreparing,
      overview: state.overview,
    });
    if (check.ok) {
      try {
        const t0 = performance.now();
        const job = await window.GpuExporter.exportGif({ ...gpuExportPayload(params, size, size), frames, delay, out });
        if (job?.id && typeof updateExportTask === 'function') updateExportTask(job);
        if (!job?.aborted) log(`GPU 帧采集完成（${size}×${size}  ${frames} 帧，${Math.round(performance.now() - t0)} ms），正在后台编码 GIF：${out}`);
        return job;
      } catch (err) {
        log('动画导出失败：' + err.message, 'err');
        return;
      }
    }
    if (check.reason) log(check.reason + '。');
  }
  try {
    return await startBackgroundExport('gif', {
      ...params,
      out,
      frames,
      delay,
    });
  } catch (err) {
    log('动画导出失败：' + err.message, 'err');
  }
}

function applySheetOutputDir(dir) {
  state.sheetOutputDir = dir || '';
  const input = $('sheetOutputDir');
  if (input) {
    input.value = state.sheetOutputDir || '与投影同目录';
    input.title = state.sheetOutputDir || '默认保存在原投影文件所在文件夹（若无写入权限则存入系统图片文件夹）';
  }
  updateSheetResultPanel();
}

function clearSheetResult() {
  state.lastSheet = null;
  updateSheetResultPanel();
}

let sheetZoom = 1;
let sheetPanX = 0;
let sheetPanY = 0;
let sheetPanDrag = null;

function applySheetTransform() {
  const stage = $('sheetResultStage');
  const img = $('sheetResultImage');
  const zoomLabel = $('sheetZoomLabel');
  if (!img) return;
  img.style.transform = `translate(${sheetPanX.toFixed(1)}px, ${sheetPanY.toFixed(1)}px) scale(${sheetZoom.toFixed(4)})`;
  if (zoomLabel) {
    const isFit = Math.abs(sheetZoom - 1) < 0.02 && Math.abs(sheetPanX) < 2 && Math.abs(sheetPanY) < 2;
    zoomLabel.textContent = isFit ? '适应' : `${Math.round(sheetZoom * 100)}%`;
  }
  if (stage) {
    stage.style.cursor = sheetPanDrag ? 'grabbing' : (sheetZoom > 1.01 ? 'grab' : 'zoom-in');
  }
}

function resetSheetZoom() {
  sheetZoom = 1;
  sheetPanX = 0;
  sheetPanY = 0;
  applySheetTransform();
}

function setSheetZoom(nextZoom, clientX, clientY) {
  const stage = $('sheetResultStage');
  const clamped = Math.max(0.5, Math.min(12, Number(nextZoom) || 1));
  if (stage && clientX != null && clientY != null) {
    const rect = stage.getBoundingClientRect();
    const ox = clientX - (rect.left + rect.width / 2);
    const oy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / sheetZoom;
    sheetPanX = ox - (ox - sheetPanX) * ratio;
    sheetPanY = oy - (oy - sheetPanY) * ratio;
  } else if (Math.abs(clamped - 1) < 0.02) {
    sheetPanX = 0;
    sheetPanY = 0;
  }
  sheetZoom = clamped;
  applySheetTransform();
}

(function initSheetStageZoom() {
  const stage = $('sheetResultStage');
  if (!stage) return;
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const factor = Math.exp(-e.deltaY / 100 * 0.14);
    setSheetZoom(sheetZoom * factor, e.clientX, e.clientY);
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (e.button !== 0 && e.button !== 2) return;
    sheetPanDrag = { x: e.clientX, y: e.clientY, px: sheetPanX, py: sheetPanY };
    try { stage.setPointerCapture(e.pointerId); } catch {}
    stage.classList.add('dragging');
    applySheetTransform();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!sheetPanDrag) return;
    e.stopPropagation();
    sheetPanX = sheetPanDrag.px + (e.clientX - sheetPanDrag.x);
    sheetPanY = sheetPanDrag.py + (e.clientY - sheetPanDrag.y);
    applySheetTransform();
  });
  const endPan = (e) => {
    if (!sheetPanDrag) return;
    e?.stopPropagation?.();
    sheetPanDrag = null;
    stage.classList.remove('dragging');
    try {
      if (e?.pointerId !== undefined && stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
    } catch {}
    applySheetTransform();
  };
  stage.addEventListener('pointerup', endPan);
  stage.addEventListener('pointercancel', endPan);
  stage.addEventListener('dblclick', (e) => { e.stopPropagation(); resetSheetZoom(); });
  $('btnSheetZoomIn')?.addEventListener('click', () => setSheetZoom(sheetZoom * 1.25));
  $('btnSheetZoomOut')?.addEventListener('click', () => setSheetZoom(sheetZoom / 1.25));
  $('btnSheetZoomReset')?.addEventListener('click', () => resetSheetZoom());
  $('btnSheetZoomNative')?.addEventListener('click', () => {
    const img = $('sheetResultImage');
    if (img && img.naturalWidth > 0 && img.clientWidth > 0) {
      sheetPanX = 0;
      sheetPanY = 0;
      setSheetZoom(Math.max(1, img.naturalWidth / img.clientWidth));
    }
  });
})();

function updateSheetResultPanel() {
  const panel = $('sheetResultPanel');
  if (!panel) return;
  const visible = !!state.sheetMode;
  panel.classList.toggle('hidden', !visible);
  if (!visible) return;
  const badge = $('sheetResultBadge');
  const meta = $('sheetResultMeta');
  const stage = $('sheetResultStage');
  const img = $('sheetResultImage');
  const zoomBar = $('sheetZoomBar');
  const btnReveal = $('btnSheetReveal');
  const btnSaveAs = $('btnSheetSaveAs');
  const btnRegen = $('btnSheetRegen');
  meta.removeAttribute('title');
  const res = state.lastSheet;
  if (res) {
    badge.textContent = res.copied ? '双视角展示图已导出并复制到剪贴板' : '双视角展示图已导出';
    meta.textContent = [res.width + ' × ' + res.height, res.view1.short + ' / ' + res.view2.short].join('　');
    meta.title = res.out;
    if (res.previewUrl) {
      const changed = img.dataset.lastOut !== res.out || img.dataset.lastDims !== `${res.width}x${res.height}`;
      img.src = res.previewUrl;
      img.dataset.lastOut = res.out || '';
      img.dataset.lastDims = `${res.width}x${res.height}`;
      stage?.classList.remove('hidden');
      zoomBar?.classList.remove('hidden');
      if (changed) resetSheetZoom();
    }
    btnReveal.classList.remove('hidden');
    btnSaveAs.classList.remove('hidden');
    btnRegen.classList.remove('hidden');
  } else if (state.file && state.info) {
    badge.textContent = '自动出图已开启';
    meta.textContent = `当前投影「${state.info.name}」— 可点击下方“立即生成展示图”，或直接拖入新投影自动导出。`;
    stage?.classList.add('hidden');
    zoomBar?.classList.add('hidden');
    img.removeAttribute('src');
    delete img.dataset.lastOut;
    delete img.dataset.lastDims;
    btnReveal.classList.add('hidden');
    btnSaveAs.classList.remove('hidden');
    btnRegen.textContent = '立即生成展示图';
    btnRegen.classList.remove('hidden');
  } else {
    badge.textContent = '自动出图已开启';
    const destHint = state.sheetOutputDir ? `保存至「${state.sheetOutputDir}」` : '默认保存在投影同目录';
    meta.textContent = `拖入或打开投影文件，将直接输出双视角展示图 PNG（${destHint}${state.sheetCopyClipboard ? '，并自动复制到剪贴板' : ''}）。`;
    stage?.classList.add('hidden');
    zoomBar?.classList.add('hidden');
    img.removeAttribute('src');
    delete img.dataset.lastOut;
    delete img.dataset.lastDims;
    btnReveal.classList.add('hidden');
    btnSaveAs.classList.add('hidden');
    btnRegen.classList.add('hidden');
  }
  if (res) btnRegen.textContent = '按当前视角重导';
}

function setSheetMode(enabled, { persist = true, buildIfNeeded = true } = {}) {
  const next = !!enabled;
  if (next && (state.rendering || state.scenePreparing || state.fileOpening)) {
    log('请等待预览完成再开启自动出图', 'err');
    return;
  }
  if (next && window.projectionEditor?.enabled) {
    log('请先退出投影编辑', 'err');
    return;
  }
  state.sheetMode = next;
  if (els.sheetMode) {
    els.sheetMode.setAttribute('aria-pressed', String(next));
    els.sheetMode.textContent = next ? '自动出图已开启' : '自动出图';
  }
  document.body.classList.toggle('sheet-mode', next);
  workspace.syncMode();
  if (next) {
    closeInspector();
    dragging = false;
    flyPress = null;
    els.viewport.classList.remove('grabbing');
    if (state.fly) setFly(false);

  }
  updateSheetResultPanel();
  if (persist) {
    window.appUi.setSheetSettings?.({ sheetMode: next }).catch(error => log('保存自动出图状态失败：' + error.message, 'err'));
    log(next ? '已开启自动出图：拖入或打开投影将直接导出双视角展示图。' : '已关闭自动出图，恢复 3D 交互预览。');
  }
  if (!next && state.file) {
    if (!state.viewReady && !state.cpuPreviewReady && buildIfNeeded && !state.rendering && !state.fileOpening) {
      buildView({ preserveCamera: true });
    } else if (state.viewReady || state.cpuPreviewReady) {
      drawView();
    }
  }
}

async function exportShowcaseSheet(options = {}) {
  if (!state.file || !state.info || state.rendering || state.scenePreparing || state.stopping) return null;
  const opts = options && typeof options === 'object' && !('isTrusted' in options) ? options : {};
  const auto = opts.auto === true;
  let out = opts.out || null;
  if (!auto && !out) {
    const suggested = ((state.info && state.info.name) || 'projection') + '_双视角展示图.png';
    out = await window.shellApi.savePng(suggested);
    if (!out) return null;
  }
  setBusy(true, '正在生成双视角展示图…');
  setStatus('正在生成双视角展示图…', '');
  try {
    resolveProjectionMode();
    const rawSize = opts.size != null ? String(opts.size) : (els.size?.value || '1024');
    const res = await window.SheetExporter.exportSheet({
      file: state.file,
      info: state.info,
      defaultGameVersion: state.defaultGameVersion,
      packs: state.packs,
      currentYaw: Number(els.rotation.value) || 45,
      currentSlant: Number(els.slant.value) || 30,
      sheetView1: opts.view1 || els.sheetView1?.value || state.sheetView1 || 'dimetric_front',
      sheetView2: opts.view2 || els.sheetView2?.value || state.sheetView2 || 'dimetric_back',
      sheetStyle: opts.sheetStyle || state.sheetStyle,
      sheetAssets: opts.sheetAssets || state.sheetAssets,
      exportMode: resolveExportMode(opts.mode),
      realLighting: els.realLighting.checked,
      lightingEnabled: els.lightingEnabled.checked,
      activeGpuView: state.viewReady && !state.cpuPreview ? state.view : null,
      selection: state.selection?.bounds(state.viewReady && state.view ? { min: state.view.min, max: state.view.max } : null) || null,
      useCpuOnly: state.largeProjection || state.previewBackend === 'cpu' || resolveExportMode(opts.mode) === 'cpu',
      out,
      copyClipboard: opts.copyClipboard !== undefined ? opts.copyClipboard : state.sheetCopyClipboard,
      rawSize,
    });
    if (opts.openingToken !== undefined && opts.openingToken !== fileOpenGeneration) {
      return null;
    }
    state.lastSheet = res;
    if (res.job && typeof updateExportTask === 'function') updateExportTask(res.job);
    updateSheetResultPanel();
    setStatus(`展示图已导出：${res.width} × ${res.height}${res.copied ? '（已复制到剪贴板）' : ''}`, 'ok');
    log(`双视角展示图已导出（${res.width}×${res.height}  ${res.view1.short} + ${res.view2.short}，${res.elapsedMs} ms${res.copied ? '，已复制' : ''}）：${res.out}`, 'ok');
    return res;
  } catch (err) {
    setStatus('展示图导出失败：' + err.message, 'err');
    log('双视角展示图导出失败：' + err.message, 'err');
    return null;
  } finally {
    setBusy(false);
    updateButtons();
  }
}

function showFileInfo(info) {
  const size = info.size || {};
  const rows = [
    ['名称', info.name],
    ['作者', info.author],
    ['尺寸', `${size.x} × ${size.y} × ${size.z}`],
    ['区域', String(info.regionCount)],
    ['方块数', String(info.totalBlocks)],
  ];
  els.fileInfo.innerHTML = rows
    .map(([k, v]) => `<div class="row"><span>${escapeHtml(k)}</span><span>${escapeHtml(String(v))}</span></div>`)
    .join('');
  if (info.description) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '投影说明';
    details.append(summary, info.description);
    els.fileInfo.append(details);
  }
  for (const value of els.fileInfo.querySelectorAll('.row span:last-child')) value.title = value.textContent;
  els.fileInfo.classList.remove('hidden');
  workspace.updateStatus();
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}


function applyResourceList(res) {
  state.resourcesLoaded=true;
  state.defaultGameVersion = res.gameVersion;
  window.McVersionUi?.syncStatusVersion?.();
  state.clientJar = res.jarPath;
  renderPackList();
}

async function reloadPackResources(instanceDir = null) {
  const editor = window.projectionEditor;
  await editor?.settle();
  const wasBusy = state.rendering;
  if (!wasBusy) setBusy(true, '应用材质包…');
  try {
    // 重开原文件会清除编辑会话，先提交并使用更新后的工作副本路径。
    if (editor?.dirty) await editor.flush(false);
    invalidateCpuPreview();
    // 列表高度改变会触发窗口尺寸回调，重开投影前暂停 CPU 预览请求。
    const needsOpen = state.engineNeedsOpen;
    if (state.file) state.engineNeedsOpen = true;
    let res;
    try {
      res = await window.engine.loadResources(instanceDir);
    } catch (error) {
      state.engineNeedsOpen = needsOpen;
      throw error;
    }
    applyResourceList(res);
    if (state.file) {
      state.info = await window.engine.open(state.file);
      state.engineNeedsOpen = false;
      state.stopped = false;
      showFileInfo(state.info);
      window.SheetExporter?.invalidateCache();
      if (!state.sheetMode) await buildView({ preserveCamera: true });
    }
    return res;
  } finally {
    if (!wasBusy) setBusy(false);
  }
}

function updatePackButtons() {
  els.packList.querySelectorAll('button[data-act]').forEach(b => {
    b.disabled = !state.resourcesLoaded || state.rendering || state.scenePreparing || b.dataset.unavailable === 'true';
  });
}

async function importPack(kind) {
  const p = await window.shellApi.openPack(kind);
  if (!p) return;
  setBusy(true, '应用材质包…');
  try {
    state.packs = await window.packs.import(p);
    const res = await reloadPackResources();
    log(`已导入材质包：${p}`, 'ok');
    log(`贴图 ${res.sprites} 张`, 'ok');
  } catch (err) {
    log('导入材质包失败：' + err.message, 'err');
  } finally {
    setBusy(false);
  }
}

async function removePack(p) {
  setBusy(true, '应用材质包…');
  try {
    state.packs = await window.packs.remove(p);
    await reloadPackResources();
    log(`已移除材质包：${p}`, 'ok');
  } catch (err) {
    log('移除失败：' + err.message, 'err');
  } finally {
    setBusy(false);
  }
}

async function movePack(p, direction) {
  setBusy(true, '应用材质包…');
  try {
    state.packs = await window.packs.move(p, direction);
    await reloadPackResources();
  } catch (err) {
    log('调整优先级失败：' + err.message, 'err');
  } finally {
    setBusy(false);
  }
}

function renderPackList() {
  if (!els.packList) return;
  const items = [];
  if (state.resourcesLoaded) {
    items.push(`
      <li class="pack base" data-pack="vanilla">
        <span class="packname" title="${escapeHtml(state.clientJar)}">Minecraft ${escapeHtml(state.defaultGameVersion)}</span>
        <span class="tag">实例</span>
      </li>`);
  }
  state.packs.forEach((p, i) => {
    const name = p.split(/[\\/]/).pop();
    items.push(`
      <li class="pack">
        <span class="packname" title="${escapeHtml(p)}">${escapeHtml(name)}</span>
        <span class="packbtns">
          <button class="mini" data-act="up" data-p="${escapeHtml(p)}" data-unavailable="${i === 0}">↑</button>
          <button class="mini" data-act="down" data-p="${escapeHtml(p)}" data-unavailable="${i === state.packs.length - 1}">↓</button>
          <button class="mini danger" data-act="remove" data-p="${escapeHtml(p)}">×</button>
        </span>
      </li>`);
  });
  els.packList.innerHTML = items.join('');

  els.packList.querySelectorAll('button[data-act]').forEach((b) => {
    b.addEventListener('click', async () => {
      const p = b.dataset.p;
      if (b.dataset.act === 'up') await movePack(p, 'up');
      if (b.dataset.act === 'down') await movePack(p, 'down');
      if (b.dataset.act === 'remove') await removePack(p);
    });
  });
  updatePackButtons();
}


window.engine.onEvent((evt) => {
  if(evt.event==='previewProgress'){handlePreviewProgress(evt);return;}
  if(evt.event==='previewStatus'){wakePreviewWaiter(evt);return;}
  if (evt.event === 'stderr' && evt.message && evt.message.trim()) {
    const text = evt.message.trim();
    if (/unresolved|error|exception|failed/i.test(text)) log(text, 'err');
  }
});


let pendingOpen = null;
let openingStartupQueue = false;

function promptForInstance() {
  if (state.resourcesLoaded || $('mcLinkDialog').open) return;
  els.placeholder.textContent = '请选择 Minecraft Java 游戏实例';
  setStatus(els.placeholder.textContent, '');
  if (els.welcome.open) {
    els.welcome.addEventListener('close', promptForInstance, { once: true });
    return;
  }
  window.McVersionUi?.openMcLinkDialog();
}

async function openPendingFiles() {
  if (openingStartupQueue || !state.resourcesLoaded) return;
  openingStartupQueue = true;
  try {
    while (pendingOpen && state.resourcesLoaded) {
      const nextFile = pendingOpen;
      pendingOpen = null;
      await loadFile(nextFile);
    }
  } finally {
    openingStartupQueue = false;
  }
}

window.engine.onOpenFile((file) => {
  if (!file) return;
  log(`外部打开投影：${file}`);
  if (openingStartupQueue) {
    pendingOpen = file;
    return;
  }
  loadFile(file).catch(err => log('打开失败：' + err.message, 'err'));
});

window.engine.onExit((info) => {
  if (info.error) {
    setStatus('渲染引擎启动失败：' + info.error, 'err');
    log('引擎启动失败：' + info.error + '\n请确认 Java 运行时可用（runtime/ 或 JAVA_HOME）。', 'err');
  } else {
    setStatus('渲染引擎已退出', 'err');
    log(`引擎退出（code=${info.code}）`, 'err');
    if (info.stderrTail && info.stderrTail.length) {
      log(info.stderrTail.slice(-8).join('\n'), 'err');
    }
  }
  updateButtons();
});

let finishResourceInitialization;
window.__resourcesReady=new Promise(resolve=>{finishResourceInitialization=resolve;});
(async function init() {
  els.bg.disabled = els.transparent.checked;
  syncAngleLabels();
  try {
    await window.__uiReady;
    const st = await window.engine.status();
    if (!st.running) {
      setStatus('渲染引擎未运行', 'err');
      return;
    }
    setStatus('引擎就绪', 'ok');
    const skinSettings = await window.skins.settings();
    els.skinOnline.checked = skinSettings.online;
    log(`Java 运行时：${st.java}（${st.javaSource}）`);
    const t0 = performance.now();
    state.packs = await window.packs.list();
    if (!window.__initialUiSettings?.linkedMcDir) {
      renderPackList();
      updateButtons();
      promptForInstance();
      return;
    }
    setStatus('正在加载材质包…','');
    if(state.fileOpening)els.busyText.textContent='正在加载材质包…';
    const res = await window.engine.loadResources(null);
    applyResourceList(res);
    if(!state.file&&!state.fileOpening)setStatus('材质包已就绪，请打开投影。','ok');
    finishResourceInitialization(true);
    log(`资源包已加载（${Math.round(performance.now() - t0)} ms，贴图 ${res.sprites} 张）`, 'ok');
    updateButtons();
    await openPendingFiles();
  } catch (err) {
    renderPackList();
    updateButtons();
    promptForInstance();
    log('初始化失败：' + err.message, 'err');
  } finally {
    finishResourceInitialization(false);
  }
})();

async function refreshSceneCacheInfo(stats) {
  stats=stats||await window.engine.sceneCacheStats();$('sceneCacheLimit').value=String(stats.limitMB);
  $('sceneCacheInfo').textContent=stats.entries+' 个场景  '+(stats.bytes/1048576).toFixed(1)+' MB'+(stats.temporaryBytes?'  本次临时 '+(stats.temporaryBytes/1048576).toFixed(1)+' MB':'')+(stats.overviewTemporaryBytes?'  总览临时 '+(stats.overviewTemporaryBytes/1048576).toFixed(1)+' MB':'');
}
async function configureSceneCache(clear=false) {
  const limitMB=Number($('sceneCacheLimit').value);$('sceneCacheLimit').disabled=$('sceneCacheClear').disabled=true;
  try{await refreshSceneCacheInfo(await window.engine.configureSceneCache({limitMB,clear}));if(clear)log('已清理未使用的场景缓存。','ok');}
  catch(error){log('缓存设置失败：'+error.message,'err');await refreshSceneCacheInfo().catch(()=>{});}
  finally{updateButtons();}
}
$('sceneCacheLimit').addEventListener('change',()=>configureSceneCache(false));$('sceneCacheClear').addEventListener('click',()=>configureSceneCache(true));
window.__uiReady?.then(()=>refreshSceneCacheInfo().catch(()=>{}));

installMaterialsPanel({$,els,state,log,toggleFileMenu});

function setConsoleHidden(hidden,persist=true){
  $('debugConsole').classList.toggle('hidden', hidden);
  $('btnToggleConsole').setAttribute('aria-expanded', String(!hidden));
  if (!hidden) {
    $('errorNotice').classList.add('hidden');
    els.log.scrollTop = els.log.scrollHeight;
  }
  if(persist)window.appUi.setConsoleHidden(hidden).catch(error=>log('保存调试信息显示设置失败：'+error.message,'err'));lastViewKey=null;drawView();
}
$('btnToggleConsole').addEventListener('click',()=>setConsoleHidden(!$('debugConsole').classList.contains('hidden')));
let containerPress=null;
els.viewport.addEventListener('pointerdown',event=>{if(state.sheetMode||event.button!==2||window.projectionEditor?.enabled||state.selection?.enabled||event.target.closest('.sheet-result-panel, .block-inspector'))return;containerPress={x:event.clientX,y:event.clientY,yaw:state.flyYaw,pitch:state.flyPitch};},true);
els.viewport.addEventListener('pointerup',event=>{
  const press=containerPress;containerPress=null;if(event.button!==2||!press||window.projectionEditor?.enabled||state.selection?.enabled||Math.hypot(event.clientX-press.x,event.clientY-press.y)>4||Math.abs(state.flyYaw-press.yaw)+Math.abs(state.flyPitch-press.pitch)>.03)return;
  openContainerAt(event.clientX,event.clientY).catch(error=>log('打开容器失败：'+error.message,'err'));
},true);
async function openContainerAt(clientX,clientY){
  if(!state.viewReady||state.scenePreparing||state.overview)return;const rect=els.gl.getBoundingClientRect();drawView();const ray=state.view.rayFromScreen(state.fly?rect.left+rect.width/2:clientX,state.fly?rect.top+rect.height/2:clientY,true);if(!ray)return;
  const generation=state.inspectGeneration,view=state.view,hit=await window.engine.editPick({...ray,selection:state.selection.bounds(selectionWorld())||undefined});if(!hit.hit||view!==state.view||generation!==state.inspectGeneration)return;
  const result=await window.engine.inspectPosition(hit.position);if(result.container&&view===state.view&&generation===state.inspectGeneration)showInspection(result);
}

(function initUpdaterUi() {
  if (!window.updaterApi) return;
  const btnHeader = $('btnCheckUpdate');
  const menuCheck = $('menuCheckUpdate');
  const dlg = $('updateDialog');
  const btnClose = $('updateClose');
  const distBadge = $('updateDistBadge');
  const summary = $('updateSummary');
  const notes = $('updateNotes');
  const progressWrap = $('updateProgressWrap');
  const progressFill = $('updateProgressFill');
  const progressText = $('updateProgressText');
  const statusMsg = $('updateStatusMsg');
  const btnPrimary = $('btnUpdatePrimary');
  const btnSecondary = $('btnUpdateSecondary');
  const btnIgnore = $('btnUpdateIgnore');
  const btnRecheck = $('btnUpdateRecheck');

  let currentUpdateState = null;
  let ignoredVersion = '';

  function formatBytes(n) {
    const num = Number(n) || 0;
    if (num >= 1048576) return (num / 1048576).toFixed(1) + ' MB';
    if (num >= 1024) return Math.round(num / 1024) + ' KB';
    return num + ' B';
  }

  function renderUpdateState(s) {
    if (!s) return;
    currentUpdateState = s;
    if (typeof s.ignoredVersion === 'string') ignoredVersion = s.ignoredVersion;
    const isInstaller = s.distribution === 'installer';
    if (btnHeader) {
      if (s.pending) {
        btnHeader.textContent = `重启更新 ${s.pending.toVersion}`;
        btnHeader.classList.add('has-update');
      } else if (s.hasUpdate && s.latest && s.latest.version !== ignoredVersion) {
        btnHeader.textContent = `发现新版 ${s.latest.version}`;
        btnHeader.classList.add('has-update');
      } else {
        btnHeader.textContent = '检查更新';
        btnHeader.classList.remove('has-update');
      }
    }
    if (!dlg || !dlg.open) return;

    if (distBadge) {
      distBadge.textContent = isInstaller
        ? `当前：安装版 ${s.currentVersion}（方案二：支持应用内增量补丁）`
        : `当前：便携 ZIP 版 ${s.currentVersion}（方案一：检测更新并引导下载）`;
    }

    btnPrimary?.classList.add('hidden');
    btnSecondary?.classList.add('hidden');
    btnIgnore?.classList.add('hidden');
    progressWrap?.classList.add('hidden');
    notes?.classList.add('hidden');
    if (btnPrimary) btnPrimary.disabled = false;
    if (btnSecondary) btnSecondary.disabled = false;
    if (btnRecheck) btnRecheck.disabled = s.status === 'checking' || s.status === 'downloading';
    if (statusMsg) statusMsg.textContent = '';

    if (s.status === 'checking') {
      summary.textContent = '正在向 GitHub 查询最新版本清单…';
      return;
    }

    if (s.status === 'downloading' && s.progress) {
      progressWrap?.classList.remove('hidden');
      const total = Number(s.progress.total) || 0;
      const received = Number(s.progress.received) || 0;
      const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 50;
      if (progressFill) progressFill.style.width = `${pct}%`;
      const phaseLabel = s.progress.phase === 'extracting'
        ? '正在校验 SHA-256 并解压补丁文件…'
        : s.progress.phase === 'downloading-installer'
          ? `正在下载安装程序… ${formatBytes(received)}${total ? ' / ' + formatBytes(total) : ''}`
          : `正在下载补丁包… ${formatBytes(received)}${total ? ' / ' + formatBytes(total) : ''}`;
      if (progressText) progressText.textContent = phaseLabel;
      summary.textContent = `正在准备更新至 ${s.latest?.version || ''}`;
      return;
    }

    if (s.pending) {
      summary.textContent = `新版本 ${s.pending.toVersion} 的增量补丁已完成下载与 SHA-256 校验，重启软件即可完成文件替换。`;
      btnPrimary.textContent = '立即重启并应用更新';
      btnPrimary.classList.remove('hidden');
      btnPrimary.onclick = async () => {
        btnPrimary.disabled = true;
        try { await window.updaterApi.applyAndRestart(); }
        catch (err) { btnPrimary.disabled = false; statusMsg.textContent = err.message; }
      };
      btnSecondary.textContent = '下次启动自动应用';
      btnSecondary.classList.remove('hidden');
      btnSecondary.onclick = () => dlg.close();
      return;
    }

    if (s.status === 'installer-ready' && s.installerFile) {
      summary.textContent = `新版安装程序已完成下载并校验，退出当前窗口即可启动安装向导。`;
      btnPrimary.textContent = '退出并运行安装程序';
      btnPrimary.classList.remove('hidden');
      btnPrimary.onclick = async () => {
        btnPrimary.disabled = true;
        try { await window.updaterApi.launchInstaller(s.installerFile); }
        catch (err) { btnPrimary.disabled = false; statusMsg.textContent = err.message; }
      };
      return;
    }

    if (s.status === 'error') {
      summary.textContent = s.error || '检查更新失败。';
      btnPrimary.textContent = '打开 GitHub Releases';
      btnPrimary.classList.remove('hidden');
      btnPrimary.onclick = () => window.updaterApi.openExternal(`https://github.com/${s.repo}/releases/latest`).catch(() => {});
      return;
    }

    if (s.hasUpdate && s.latest) {
      const latest = s.latest;
      if (latest.notes && latest.notes.trim()) {
        notes.textContent = latest.notes.trim();
        notes.classList.remove('hidden');
      }
      if (!isInstaller) {
        summary.textContent = `检测到新版本 ${latest.version}！当前为绿色便携 ZIP 版，请前往下载新版压缩包解压覆盖（安装版支持应用内自动打补丁）。`;
        btnPrimary.textContent = latest.portable?.url ? '下载新版 ZIP 压缩包' : '前往 GitHub 下载';
        btnPrimary.classList.remove('hidden');
        btnPrimary.onclick = () => window.updaterApi.openExternal(latest.portable?.url || latest.releaseUrl).catch(e => { statusMsg.textContent = e.message; });
        if (latest.installer?.url) {
          btnSecondary.textContent = '改下安装版 (支持自动补丁)';
          btnSecondary.classList.remove('hidden');
          btnSecondary.onclick = () => window.updaterApi.openExternal(latest.installer.url).catch(e => { statusMsg.textContent = e.message; });
        } else {
          btnSecondary.textContent = '打开发布页';
          btnSecondary.classList.remove('hidden');
          btnSecondary.onclick = () => window.updaterApi.openExternal(latest.releaseUrl).catch(() => {});
        }
      } else if (s.updateKind === 'patch') {
        const sizeLabel = latest.patch?.size ? `（补丁仅 ${formatBytes(latest.patch.size)}）` : '';
        summary.textContent = `检测到新版本 ${latest.version}${sizeLabel}，可直接下载并校验增量补丁包，重启后自动生效。`;
        btnPrimary.textContent = '下载并准备补丁';
        btnPrimary.classList.remove('hidden');
        btnPrimary.onclick = async () => {
          btnPrimary.disabled = true;
          try { await window.updaterApi.downloadPatch(); }
          catch (err) { btnPrimary.disabled = false; statusMsg.textContent = err.message; }
        };
        btnSecondary.textContent = '打开发布页';
        btnSecondary.classList.remove('hidden');
        btnSecondary.onclick = () => window.updaterApi.openExternal(latest.releaseUrl).catch(() => {});
      } else {
        summary.textContent = `检测到新版本 ${latest.version}（底层运行时已升级，需要运行新版安装程序升级）。`;
        btnPrimary.textContent = latest.installer?.url ? '下载新版安装程序' : '前往下载新版';
        btnPrimary.classList.remove('hidden');
        btnPrimary.onclick = async () => {
          if (!latest.installer?.url) {
            window.updaterApi.openExternal(latest.releaseUrl).catch(() => {});
            return;
          }
          btnPrimary.disabled = true;
          try { await window.updaterApi.downloadInstaller(); }
          catch (err) { btnPrimary.disabled = false; statusMsg.textContent = err.message; }
        };
        btnSecondary.textContent = '打开发布页';
        btnSecondary.classList.remove('hidden');
        btnSecondary.onclick = () => window.updaterApi.openExternal(latest.releaseUrl).catch(() => {});
      }
      btnIgnore.classList.remove('hidden');
      btnIgnore.onclick = async () => {
        await window.updaterApi.ignoreVersion(latest.version).catch(() => {});
        ignoredVersion = latest.version;
        renderUpdateState({ ...currentUpdateState, ignoredVersion });
        dlg.close();
      };
      return;
    }

    summary.textContent = `当前版本 ${s.currentVersion} 已是最新版本。`;
    btnSecondary.textContent = '查看历史版本';
    btnSecondary.classList.remove('hidden');
    btnSecondary.onclick = () => window.updaterApi.openExternal(`https://github.com/${s.repo}/releases`).catch(() => {});
  }

  async function openUpdateDialog({ triggerCheck = false } = {}) {
    if (!dlg) return;
    const latestState = await window.updaterApi.status().catch(() => null);
    if (!dlg.open) dlg.showModal();
    if (latestState) renderUpdateState(latestState);
    if (triggerCheck && !latestState?.pending) {
      const checked = await window.updaterApi.check({}).catch(() => null);
      if (checked) renderUpdateState(checked);
    }
  }

  window.openUpdateDialog = openUpdateDialog;
  window.updaterApi.onStatus(renderUpdateState);
  window.updaterApi.status().then(renderUpdateState).catch(() => {});
  btnHeader?.addEventListener('click', () => openUpdateDialog({ triggerCheck: !currentUpdateState?.pending && !currentUpdateState?.hasUpdate }));
  menuCheck?.addEventListener('click', () => { toggleFileMenu(false); openUpdateDialog({ triggerCheck: true }); });
  btnClose?.addEventListener('click', () => dlg?.close());
  btnRecheck?.addEventListener('click', async () => {
    const checked = await window.updaterApi.check({}).catch(() => null);
    if (checked) renderUpdateState(checked);
  });
})();

// ---------------------------------------------------------------------------
// Live Bridge 渲染进程处理器（供 DeepSeek Harness MCP 实时控制桌面窗口）
// ---------------------------------------------------------------------------
(() => {
  if (!window.liveBridgeApi?.onRequest) return;
  window.liveBridgeApi.onRequest(async ({ id, action, payload = {} }) => {
    try {
      let result;
      if (action === 'status') {
        result = {
          file: state.file || '',
          info: state.info || null,
          resourcesLoaded: !!state.resourcesLoaded,
          gameVersion: state.defaultGameVersion || '',
          viewReady: !!state.viewReady,
          previewBackend: state.previewBackend,
          editMode: !!window.projectionEditor?.enabled,
          editDirty: !!window.projectionEditor?.dirty,
          editLightingFrozen: typeof isEditLightingFrozen === 'function' ? isEditLightingFrozen() : false,
          lightingEnabled: !!els.lightingEnabled?.checked,
          realLighting: !!els.realLighting?.checked,
          sheetMode: !!state.sheetMode,
          camera: {
            rotation: Number(els.rotation?.value || 45),
            slant: Number(els.slant?.value || 30),
            zoom: state.zoom,
            fly: !!state.fly,
            flyPos: state.flyPos,
          },
          selection: state.selection ? {
            enabled: !!state.selection.enabled,
            renderEnabled: !!state.selection.renderEnabled,
            mode: state.selection.mode,
            layer: state.selection.layer,
            corners: state.selection.corners,
          } : null,
          placements: window.workspaceExplorer?.placements || [],
          workspaces: window.workspaceExplorer?.workspaces || [],
        };
      } else if (action === 'open') {
        const list = Array.isArray(payload.paths) && payload.paths.length
          ? payload.paths
          : (payload.path ? [payload.path] : []);
        if (!list.length) throw Error('缺少投影路径');
        if (payload.compose || list.length > 1) {
          await window.workspaceExplorer.composeBatch(list, {
            enterEditMode: payload.enterEditMode !== false,
            appendIfOpen: payload.append === true,
            positions: payload.positions,
          });
        } else {
          await loadFile(list[0]);
        }
        result = {
          file: state.file || '',
          info: state.info || null,
          editMode: !!window.projectionEditor?.enabled,
          placements: window.workspaceExplorer?.placements || [],
        };
      } else if (action === 'command') {
        const cmdText = String(payload.command || '').trim();
        if (!cmdText) throw Error('缺少指令内容');
        const beforeCount = els.log.childElementCount;
        const lastBefore = els.log.lastElementChild;
        await window.CommandRouter.execute(cmdText);
        const captured = [];
        let node = lastBefore ? lastBefore.nextElementSibling : els.log.firstElementChild;
        while (node) {
          captured.push(node.textContent || '');
          node = node.nextElementSibling;
        }
        if (!captured.length && els.log.childElementCount > beforeCount && els.log.lastElementChild) {
          captured.push(els.log.lastElementChild.textContent || '');
        }
        result = {
          command: cmdText,
          logs: captured,
          file: state.file || '',
          info: state.info || null,
          placements: window.workspaceExplorer?.placements || [],
        };
      } else if (action === 'export_sheet') {
        if (!state.file) throw Error('桌面窗口尚未打开投影');
        const res = await exportShowcaseSheet({
          view1: payload.view1,
          view2: payload.view2,
          out: payload.out,
          copyClipboard: payload.copyClipboard === true,
          size: payload.size,
          mode: payload.mode,
        });
        if (!res) throw Error('展示图导出失败或已取消');
        result = {
          out: res.out,
          width: res.width,
          height: res.height,
          copied: !!res.copied,
          elapsedMs: res.elapsedMs,
          view1: res.view1,
          view2: res.view2,
        };
      } else if (action === 'viewport_rect') {
        const targetEl = payload.fullWindow ? document.documentElement : (els.viewport || document.documentElement);
        const rect = targetEl.getBoundingClientRect();
        result = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      } else if (action === 'placements') {
        const op = payload.op || 'list';
        if (op === 'list') {
          result = { placements: await window.workspaceExplorer.refreshPlacements() };
        } else if (op === 'move') {
          const moved = await window.workspaceExplorer.movePlacementFast(payload.id, payload.position);
          result = { changed: !!moved?.changed, placements: window.workspaceExplorer.placements };
        } else if (op === 'remove') {
          const removed = await window.workspaceExplorer.removePlacementFast(payload.id);
          result = { changed: !!removed?.changed, placements: window.workspaceExplorer.placements };
        } else {
          throw Error('未知 placements 操作：' + op);
        }
      } else {
        throw Error('未知 Live Bridge 操作：' + action);
      }
      window.liveBridgeApi.respond({ id, ok: true, result });
    } catch (err) {
      window.liveBridgeApi.respond({ id, ok: false, error: err?.message || String(err) });
    }
  });
})();
