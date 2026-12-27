'use strict';

const { app, BrowserWindow, dialog } = require('electron');
dialog.showMessageBox = async () => ({ response: 0 });
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { buildMinimalZip, writeClientFixture } = require('./client-fixture.cjs');

const root = process.argv[2] || path.resolve(__dirname, '../../..');
const out = path.join(__dirname, '../mc-linkage-ui-output');
process.argv = process.argv.slice(0, 2);

fs.mkdirSync(out, { recursive: true });
const runDirectory = fs.mkdtempSync(path.join(out, 'run-'));
const runtimeDirectory = path.join(runDirectory, 'runtime');
fs.mkdirSync(runtimeDirectory, { recursive: true });
for (const oldFile of ['01-instance.png', '01-about.png', '02-help.png', '03-mc-link-packs.png', '03b-empty-workspace.png', '04-mc-link-schematics.png', '05-version-mapping.png', '06-workspace-legacy.png', '07-rebound.png', '07-failure.png', 'result.json', 'stdout.log', 'stderr.log']) {
  try { fs.unlinkSync(path.join(out, oldFile)); } catch {}
}
app.setPath('userData', path.join(runDirectory, 'electron'));
fs.mkdirSync(path.join(runtimeDirectory, 'settings'), { recursive: true });
fs.writeFileSync(path.join(runtimeDirectory, 'settings/ui.json'), JSON.stringify({ clearCacheOnExit: false }));
fs.mkdirSync(path.join(runtimeDirectory, 'renders'), { recursive: true });
fs.writeFileSync(path.join(runtimeDirectory, 'renders/packs.json'), '[]');
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ pass: false, running: true, runDirectory }, null, 2));

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
BrowserWindow.prototype.show = function showHidden() {
  this.setPosition(-20000, -20000, false);
  this.showInactive();
};

const nodeFs = require('node:fs/promises');
const rename = nodeFs.rename;
nodeFs.rename = async (...args) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename.apply(nodeFs, args);
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || attempt >= 40) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
};
const settings = require(path.join(root, 'webapp/ui-settings'));
const OriginalUiSettings = settings.UiSettings;
settings.UiSettings = class extends OriginalUiSettings {
  constructor() {
    super(runtimeDirectory);
  }
};

function nbtUtf8(str) {
  const b = Buffer.from(str, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function nbtField(type, name, payload) {
  return Buffer.concat([Buffer.from([type]), nbtUtf8(name), payload]);
}

function nbtInt(val) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(val, 0);
  return b;
}

function nbtCompound(fields) {
  return Buffer.concat([...fields, Buffer.from([0])]);
}

function nbtList(elemType, payloads) {
  return Buffer.concat([Buffer.from([elemType]), nbtInt(payloads.length), ...payloads]);
}

function nbtLongArray(longs) {
  const b = Buffer.alloc(4 + longs.length * 8);
  b.writeInt32BE(longs.length, 0);
  for (let i = 0; i < longs.length; i++) b.writeBigInt64BE(BigInt(longs[i]), 4 + i * 8);
  return b;
}

function buildCrossVerLitematic() {
  const paletteEntry = (name, props = {}) => {
    const fields = [nbtField(8, 'Name', nbtUtf8(name))];
    const keys = Object.keys(props);
    if (keys.length) {
      fields.push(nbtField(10, 'Properties', nbtCompound(
        keys.map(k => nbtField(8, k, nbtUtf8(props[k])))
      )));
    }
    return nbtCompound(fields);
  };

  // Palette (4 entries -> 2 bits per cell): 0=air, 1=chain[axis=y], 2=grass, 3=cauldron[level=2]
  // Cells at (x=0..3, y=0, z=0): [1, 2, 3, 0] -> 1 | (2<<2) | (3<<4) = 1 + 8 + 48 = 57n
  const xyz = (x, y, z) => nbtCompound([
    nbtField(3, 'x', nbtInt(x)),
    nbtField(3, 'y', nbtInt(y)),
    nbtField(3, 'z', nbtInt(z)),
  ]);

  const region = nbtCompound([
    nbtField(10, 'Position', xyz(0, 0, 0)),
    nbtField(10, 'Size', xyz(4, 1, 1)),
    nbtField(9, 'BlockStatePalette', nbtList(10, [
      paletteEntry('minecraft:air'),
      paletteEntry('minecraft:chain', { axis: 'y' }),
      paletteEntry('minecraft:grass'),
      paletteEntry('minecraft:cauldron', { level: '2' }),
    ])),
    nbtField(12, 'BlockStates', nbtLongArray([57n])),
  ]);

  const rootTag = nbtField(10, '', nbtCompound([
    nbtField(3, 'Version', nbtInt(6)),
    nbtField(3, 'MinecraftDataVersion', nbtInt(3465)),
    nbtField(10, 'Metadata', nbtCompound([
      nbtField(8, 'Name', nbtUtf8('跨版本投影测试')),
      nbtField(8, 'Author', nbtUtf8('LiteBuilder')),
      nbtField(3, 'RegionCount', nbtInt(1)),
      nbtField(3, 'TotalBlocks', nbtInt(3)),
      nbtField(3, 'TotalVolume', nbtInt(4)),
      nbtField(10, 'EnclosingSize', xyz(4, 1, 1)),
    ])),
    nbtField(10, 'Regions', nbtCompound([
      nbtField(10, 'region0', region),
    ])),
  ]));
  return zlib.gzipSync(rootTag);
}

// Create fixture directories
const invalidDir = path.join(runDirectory, 'invalid-mc-dir');
fs.mkdirSync(invalidDir, { recursive: true });

const mcDir = path.join(runDirectory, '1.21.11-Fabric-Test');
writeClientFixture(mcDir);
fs.mkdirSync(path.join(mcDir, 'schematics'), { recursive: true });
fs.mkdirSync(path.join(mcDir, 'mods'), { recursive: true });

fs.writeFileSync(path.join(mcDir, '1.21.11-Fabric-Test.json'), JSON.stringify({
  id: '1.21.11-Fabric-Test',
  inheritsFrom: '1.21.11',
  libraries: [{ name: 'net.fabricmc:fabric-loader:0.18.4' }],
}));
fs.writeFileSync(path.join(mcDir, 'options.txt'), 'lang:zh_cn\nresourcePacks:["vanilla","file/TestOrePack.zip"]\n');
fs.writeFileSync(path.join(mcDir, 'mods', 'litematica-fabric-1.21.11-0.23.0.jar'), 'dummy');
fs.writeFileSync(path.join(mcDir, 'resourcepacks', 'TestOrePack.zip'), buildMinimalZip([
  { name: 'pack.mcmeta', data: JSON.stringify({ pack: { pack_format: 64, description: 'Synthetic test resource pack' } }) },
]));
fs.writeFileSync(path.join(mcDir, 'schematics', 'crossver-sample.litematic'), buildCrossVerLitematic());

const dialogQueue = [
  { canceled: false, filePaths: [invalidDir] },
  { canceled: false, filePaths: [mcDir] },
  { canceled: false, filePaths: [mcDir] },
];

dialog.showOpenDialog = async () => dialogQueue.shift() || { canceled: true, filePaths: [] };

app.once('browser-window-created', (_event, win) => {
  win.webContents.setBackgroundThrottling(false);
  win.webContents.once('did-finish-load', async () => {
    try {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const snap = async name => {
        await wait(160);
        await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const image = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        if (image.isEmpty()) throw Error('captured an empty screenshot: ' + name);
        fs.writeFileSync(path.join(out, name), image.toPNG());
      };
      let phase = 'startup';
      const progress = (nextPhase) => {
        phase = nextPhase;
        fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ pass: false, running: true, phase, runDirectory }, null, 2));
      };

      progress('first-run instance prompt');
      const step1 = await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        await window.__uiReady;
        check(!els.welcome.open, 'About should not open on startup');
        const unbound = {
          name: $('mcInstanceName').textContent,
          version: $('statusMcVersion').textContent,
          detail: $('mcInstanceDetail').textContent,
          linked: $('statusMcLink').classList.contains('is-linked'),
          dotColor: getComputedStyle($('statusMcLink').querySelector('.status-mc-dot')).backgroundColor,
        };
        check(unbound.name === 'Minecraft' && unbound.version === '未绑定' && unbound.detail === '点击选择游戏实例', 'unbound instance card has incorrect text: ' + JSON.stringify(unbound));
        check(!unbound.linked, 'unbound instance card is marked as linked');
        check(unbound.dotColor === 'rgb(189, 73, 69)', 'unbound instance dot is not red: ' + unbound.dotColor);
        const instanceDialog = document.getElementById('mcLinkDialog');
        const deadline = Date.now() + 30000;
        while (!instanceDialog.open) {
          if (Date.now() > deadline) throw Error('missing first-run Minecraft instance prompt');
          await new Promise(r => setTimeout(r, 40));
        }
        check(!state.resourcesLoaded, 'resources loaded without a Minecraft instance');
        check(!document.getElementById('mcUseJarAssets'), 'obsolete JAR toggle still visible');
        check(document.querySelectorAll('dialog[open]').length === 1, 'another dialog covered instance selection');
        check($('debugConsole').classList.contains('hidden'), 'console visible on first launch');
        check(els.bgMode.value === 'studio' && renderParams(128, 128).transparent, 'studio default must export transparent');
        return { activeId: document.activeElement?.id || document.activeElement?.tagName, unbound };
      })()`);
      await snap('01-instance.png');

      progress('About dialog');
      await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('mcLinkClose').click();
        els.menuFile.click();
        if (!$('menuAbout').getClientRects().length) throw Error('About not visible in File menu');
        $('menuAbout').click();
        if (!els.welcome.open || !els.menuFileDrop.classList.contains('hidden')) throw Error('File > About did not open');
        if (document.activeElement === els.authorLink || getComputedStyle(els.authorLink).outlineStyle !== 'none') {
          throw Error('Author link unexpectedly focused when opening About');
        }
      })()`);
      await snap('01-about.png');

      progress('workspace menu and sidebar');
      const step2 = await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, label) => { const end = Date.now() + 10000; while (!await fn()) { if (Date.now() > end) throw Error('sidebar interaction timed out: ' + label); await wait(20); } };
        await dismissWelcome(false);
        check(!els.welcome.open, 'About did not close');
        const mcBtn = document.getElementById('menuMcLink');
        const helpBtn = document.getElementById('menuHelp');
        check(mcBtn && helpBtn, 'missing top bar menuMcLink or menuHelp button');
        check(mcBtn.getBoundingClientRect().height <= 36 && helpBtn.getBoundingClientRect().height <= 36, 'menu buttons too tall');

        const modeButton = $('brandMenuButton');
        modeButton.click();
        check(modeButton.getAttribute('aria-expanded') === 'true' && !$('workspaceModeMenu').classList.contains('hidden'), 'brand icon did not open workspace selection');
        check(['menuPreview', 'menuEditProjection', 'menuBoard'].every(id => $(id).getClientRects().length), 'workspace selection is missing a mode');
        modeButton.click();

        const railToggle = $('btnToggleToolRail');
        railToggle.click();
        await until(async () => (await window.appUi.settings()).toolRailCollapsed, 'collapse');
        check($('toolRail').classList.contains('collapsed') && getComputedStyle($('railHistoryTitle').parentElement).display === 'none', 'collapsed rail still shows labels or history');
        check(getComputedStyle($('mcInstanceCopy')).display === 'none', 'collapsed rail still shows Minecraft instance text');
        check(getComputedStyle($('mcInstanceIcon')).display !== 'none' && getComputedStyle($('statusMcLink').querySelector('.status-mc-dot')).display !== 'none', 'collapsed rail hid Minecraft icon or status dot');
        railToggle.click();
        await until(async () => !(await window.appUi.settings()).toolRailCollapsed, 'expand');
        check(!$('toolRail').classList.contains('collapsed'), 'rail did not expand again');

        helpBtn.click();
        const helpDlg = document.getElementById('helpDialog');
        check(helpDlg && helpDlg.open, 'helpDialog did not open');
        const helpText = helpDlg.textContent || '';
        check(helpText.includes('resourcepacks') && helpText.includes('iron_chain') && helpText.includes('short_grass'),
          'helpDialog missing MC linkage / cross-version documentation');
        return { mcText: mcBtn.textContent.trim(), helpTextLen: helpText.length, workspaceMenu: true, toolRailToggle: true };
      })()`);
      await snap('02-help.png');

      progress('Minecraft instance binding');
      await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, label) => { const end = Date.now() + 60000; while (!fn()) { if (Date.now() > end) throw Error('Minecraft instance binding timed out: ' + label + '; ' + $('mcLinkStatus').textContent); await wait(40); } };

        document.getElementById('helpClose').click();
        check(!document.getElementById('helpDialog').open, 'helpDialog did not close');

        document.getElementById('menuMcLink').click();
        await until(() => document.getElementById('mcLinkDialog').open, 'open dialog');

        // A resourcepacks folder alone cannot supply client models and textures.
        document.getElementById('mcLinkChooseBtn').click();
        await until(() => !document.getElementById('mcLinkChooseBtn').disabled, 'reject invalid directory');
        const errText = document.getElementById('mcLinkStatus').textContent || '';
        check(!state.resourcesLoaded && /jar|客户端|实例/i.test(errText), 'expected missing client error, got: ' + errText);

        // 2. Valid MC dir
        document.getElementById('mcLinkChooseBtn').click();
        await until(() => !document.getElementById('mcLinkChooseBtn').disabled && state.resourcesLoaded && !state.rendering, 'load client fixture');
        const base = els.packList.querySelector('[data-pack="vanilla"]');
        check(base?.textContent.includes('1.21.11'), 'selected instance was not loaded immediately');
        check($('errorNotice').classList.contains('hidden'), 'previous instance error still shown after binding');
        if (!document.getElementById('mcLinkDialog').open) document.getElementById('menuMcLink').click();
        await until(() => document.getElementById('mcLinkDialog').open && document.getElementById('mcStatVersion').textContent.includes('1.21.11'), 'inspect client fixture');
        const badgeText = document.getElementById('mcLinkSidebarBadge').textContent || '';
        check(badgeText.includes('1.21.11'), 'sidebar badge did not update: ' + badgeText);
        check($('mcInstanceName').textContent.includes('1.21.11') && $('statusMcVersion').textContent.includes('已绑定 1.21.11'), 'Minecraft instance card did not show bound metadata');
        check($('mcInstanceDetail').textContent.includes('Fabric'), 'Minecraft instance card did not show Fabric');
        check($('statusMcLink').classList.contains('is-linked'), 'bound instance card is not marked as linked');
        check(getComputedStyle($('statusMcLink').querySelector('.status-mc-dot')).backgroundColor === 'rgb(67, 142, 89)', 'bound instance dot is not green');
      })()`);
      await snap('03-mc-link-packs.png');

      await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('mcLinkClose').click();
        if ([...document.querySelectorAll('dialog[open]')].length) throw Error('a modal is still open in the empty-workspace screenshot');
        if (state.file || state.info || state.viewReady) throw Error('empty-workspace screenshot contains a projection');
      })()`);
      await snap('03b-empty-workspace.png');

      progress('resource packs and projection history');
      const step4 = await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, label) => { const end = Date.now() + 60000; while (!fn()) { if (Date.now() > end) throw Error('resource pack sync timed out: ' + label + '; ' + $('mcLinkStatus').textContent); await wait(40); } };

        document.getElementById('mcSyncEnabledPacksBtn').click();
        await until(() => !state.rendering && state.packs.some(p => p.endsWith('TestOrePack.zip')), 'merge enabled pack');
        check(els.packList.querySelectorAll('.pack').length === 2, 'expected instance and synced pack');

        document.getElementById('mcTabSchematics').click();
        await until(() => !document.getElementById('mcPanelSchematics').classList.contains('hidden'), 'open schematics tab');
        const rowBtns = [...document.querySelectorAll('#mcSchematicRows button')];
        check(rowBtns.length === 1, 'expected 1 schematic row, got ' + rowBtns.length);
        return { packs: state.packs.length, schemBtn: rowBtns[0].textContent };
      })()`);
      await snap('04-mc-link-schematics.png');

      progress('projection rendering and version mapping');
      const step5 = await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, label) => { const end = Date.now() + 120000; while (!fn()) { if (Date.now() > end) throw Error('projection rendering timed out: ' + label + '; ' + els.status.textContent + '; ' + $('mcLinkStatus').textContent); await wait(50); } };

        document.querySelector('#mcSchematicRows button').click();
        await until(() => state.viewReady && document.getElementById('versionMappingDialog').open, 'open projection');

        const banner = document.getElementById('fileVersionBanner');
        check(!banner.classList.contains('hidden'), 'fileVersionBanner should be visible');
        await until(() => state.recentProjections.some(item => item.path.endsWith('crossver-sample.litematic')), 'save history');
        const history = state.recentProjections[0];
        check(history.gameVersion === '1.21.11' && document.querySelectorAll('#recentHistoryList .recent-history-item').length > 0, 'projection history did not retain its model version');
        const historyButton = document.querySelector('#recentHistoryList .recent-history-item');
        check(historyButton.querySelector('.recent-history-icon')?.getAttribute('src') === '../projection-file.svg', 'history thumbnail does not use the projection file icon');
        check(historyButton.textContent.includes('1.21.11'), 'history entry does not show the cached model version');
        const statusText = $('statusMcVersion').textContent;
        const statusDetail = $('mcInstanceDetail').textContent;
        check(statusText.includes('已绑定') && statusText.includes('1.21.11') && statusDetail.includes('Fabric'), 'Minecraft status did not show the bound version and loader: ' + statusText + ' / ' + statusDetail);
        const rowsText = document.getElementById('versionMapRows').textContent || '';
        check(rowsText.includes('iron_chain') && rowsText.includes('short_grass'), 'versionMapRows missing expected rules: ' + rowsText);

        const remapMats = await window.engine.materials();
        check(remapMats.building.some(m => m.id === 'minecraft:iron_chain'), 'expected iron_chain in remap materials');
        check(remapMats.building.some(m => m.id === 'minecraft:short_grass'), 'expected short_grass in remap materials');
        return { banner: banner.textContent.trim(), buildingCount: remapMats.building.length, historyVersion: history.gameVersion, historyText: historyButton.textContent.trim(), statusText, statusDetail };
      })()`);
      await snap('05-version-mapping.png');

      progress('legacy mapping and reopen');
      const step6 = await win.webContents.executeJavaScript(`(async () => {
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const until = async (fn, label) => { const end = Date.now() + 120000; while (!fn()) { if (Date.now() > end) throw Error('version mapping timed out: ' + label + '; ' + els.status.textContent); await wait(50); } };

        document.getElementById('versionMapAllLegacy').click();
        document.getElementById('versionMapApply').click();
        await until(() => !document.getElementById('versionMappingDialog').open && !state.rendering && !state.scenePreparing && state.viewReady, 'apply legacy mapping');

        const legacyMats = await window.engine.materials();
        check(legacyMats.building.some(m => m.id === 'minecraft:chain'), 'expected preserved minecraft:chain after legacy apply');
        check(legacyMats.building.some(m => m.id === 'minecraft:grass'), 'expected preserved minecraft:grass after legacy apply');

        // Remember choice and reload schematic: dialog must stay closed
        document.getElementById('btnOpenVersionMapping').click();
        await until(() => document.getElementById('versionMappingDialog').open, 'reopen mapping');
        document.getElementById('versionMapRemember').checked = true;
        document.getElementById('versionMapApply').click();
        await until(() => !document.getElementById('versionMappingDialog').open && !state.rendering && !state.scenePreparing, 'remember mapping');

        const filePath = state.file;
        await loadFile(filePath);
        await until(() => state.viewReady && !state.rendering && !state.scenePreparing, 'reopen projection');
        check(!document.getElementById('versionMappingDialog').open, 'versionMappingDialog popped up despite remember=true');

        return { pass: true, legacyIds: legacyMats.building.map(m => m.id) };
      })()`);
      await snap('06-workspace-legacy.png');

      progress('refresh, unlink, and rebind');
      const relink = await win.webContents.executeJavaScript(`(async () => {
        const until = async (fn, label) => {
          const deadline = Date.now() + 30000;
          while (!fn()) {
            if (Date.now() > deadline) throw Error('instance change timed out: ' + label + '; ' + $('mcLinkStatus').textContent + '; ' + els.status.textContent);
            await new Promise(resolve => setTimeout(resolve, 40));
          }
        };
        const file = state.file;
        await window.McVersionUi.openMcLinkDialog();
        $('mcLinkRefreshBtn').click();
        await until(() => !$('mcLinkChooseBtn').disabled && !state.rendering, 'refresh');
        if (!state.viewReady || state.file !== file) throw Error('refresh lost the current preview');
        $('mcLinkUnlinkBtn').click();
        await until(() => !$('mcLinkChooseBtn').disabled && !state.resourcesLoaded, 'unlink');
        if (state.file || state.info || state.clientJar || state.viewReady || els.packList.querySelector('[data-pack="vanilla"]')) throw Error('stale resources after unlink');
        const unbound = {
          name: $('mcInstanceName').textContent,
          version: $('statusMcVersion').textContent,
          detail: $('mcInstanceDetail').textContent,
          linked: $('statusMcLink').classList.contains('is-linked'),
          dotColor: getComputedStyle($('statusMcLink').querySelector('.status-mc-dot')).backgroundColor,
        };
        if (unbound.name !== 'Minecraft' || unbound.version !== '未绑定' || unbound.detail !== '点击选择游戏实例') throw Error('unlink did not reset the instance card: ' + JSON.stringify(unbound));
        if (unbound.linked || unbound.dotColor !== 'rgb(189, 73, 69)') throw Error('unlink did not restore the red unbound indicator: ' + JSON.stringify(unbound));
        $('mcLinkChooseBtn').click();
        await until(() => !$('mcLinkDialog').open && state.viewReady && !state.rendering, 'rebind');
        if (state.file !== file) throw Error('relink did not reopen pending file');
        if ($('statusMcLink').classList.contains('is-linked') !== true || $('statusMcVersion').textContent !== '已绑定 1.21.11') throw Error('rebind did not restore the bound card');
        if (getComputedStyle($('statusMcLink').querySelector('.status-mc-dot')).backgroundColor !== 'rgb(67, 142, 89)') throw Error('rebind did not restore the green indicator');
        return { unbound, rebond: $('statusMcVersion').textContent };
      })()`);
      await snap('07-rebound.png');
      const report = { pass: true, runDirectory, step1, step2, step4, step5, step6, relink };
      fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      app.exit(0);
    } catch (err) {
      console.error(err.stack || String(err));
      fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ pass: false, phase, runDirectory, error: err.stack || String(err) }, null, 2));
      try {
        const image = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        if (!image.isEmpty()) fs.writeFileSync(path.join(out, '07-failure.png'), image.toPNG());
      } catch {}
      app.exit(1);
    }
  });
});

require(path.join(root, 'webapp/main.js'));
setTimeout(() => app.exit(1), 180000).unref();
