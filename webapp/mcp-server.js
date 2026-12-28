#!/usr/bin/env node
'use strict';

/**
 * 投影渲染 (Standalone Litematic Renderer) MCP Server (stdio JSON-RPC 2.0)
 * 面向 DeepSeek Harness 及其他标准 MCP 客户端：
 * - 无头 3D Java 引擎：投影解析、建材与容器统计、方块搜索/检视/区域读取、创世神批量编辑、多投影组合与坐标控制、PNG/GIF 渲染
 * - Live Bridge：与桌面端窗口实时联动（未运行时可自动拉起），支持打开/组合、执行 / 与 // 指令、双视角展示图导出与视口截图
 */

// 严禁任何模块意外向 stdout 写普通日志，保护 MCP stdio 协议帧。
console.log = (...args) => console.error(...args);

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const APP_HOME = path.resolve(process.env.LITEMATIC_HOME || path.join(__dirname, '..'));
const PKG = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')); }
  catch { return { version: '1.3.7' }; }
})();

const { EngineClient } = require('./engine-client');
const { resolveRuntime } = require('./runtime');
const { inspectMcFolder } = require('./mc-linkage');
const schematicFormats = require('./schematic-formats');
require('./renderer/view-presets.js');
const ViewPresets = globalThis.ViewPresets;

const SUPPORTED_PROTOCOLS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const EDIT_ISOLATION_DIR = path.join(APP_HOME, 'renders', '.edit', `mcp-${process.pid}`);
const IDLE_TIMEOUT_MS = Math.max(30_000, Number(process.env.LITEMATIC_MCP_IDLE_MS) || 5 * 60 * 1000);
const DEFAULT_INLINE_IMAGE = process.env.LITEMATIC_MCP_INLINE_IMAGE === '1';

function logDiagnostic(message) {
  try {
    fs.mkdirSync(path.join(APP_HOME, 'logs'), { recursive: true });
    fs.appendFileSync(
      path.join(APP_HOME, 'logs', 'mcp.log'),
      `${new Date().toISOString()} [pid=${process.pid}] ${message}\n`,
      'utf8'
    );
  } catch { }
}

function sendJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sendResult(id, result) {
  sendJson({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message: String(message || 'Internal error') };
  if (data !== undefined) err.data = data;
  sendJson({ jsonrpc: '2.0', id, error: err });
}

function textResult(data, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

function shouldInlineImage(argValue) {
  if (typeof argValue === 'boolean') return argValue;
  return DEFAULT_INLINE_IMAGE;
}

function formatImageResult(summary, pngBase64, returnImageArg) {
  const content = [{ type: 'text', text: JSON.stringify(summary, null, 2) }];
  if (pngBase64 && shouldInlineImage(returnImageArg)) {
    content.push({ type: 'image', data: pngBase64, mimeType: 'image/png' });
  }
  return { content };
}

// ---------------------------------------------------------------------------
// Headless Java Engine Manager (懒加载 + 隔离编辑目录 + 空闲自动释放)
// ---------------------------------------------------------------------------

class HeadlessEngineManager {
  constructor() {
    this.client = null;
    this.startPromise = null;
    this.resourcesLoaded = false;
    this.openedPath = null;
    this.idleTimer = null;
    this.closing = false;
  }

  _touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.client || this.closing) return;
      logDiagnostic('headless java worker idle timeout; stopping to free memory');
      this.stop().catch(() => {});
    }, IDLE_TIMEOUT_MS);
    this.idleTimer.unref?.();
  }

  async _readUiSettingsRaw() {
    try {
      return JSON.parse(await fsp.readFile(path.join(APP_HOME, 'settings', 'ui.json'), 'utf8')) || {};
    } catch {
      return {};
    }
  }

  async _readUserPacks() {
    try {
      const parsed = JSON.parse(await fsp.readFile(path.join(APP_HOME, 'renders', 'packs.json'), 'utf8'));
      return Array.isArray(parsed) ? parsed.filter(p => typeof p === 'string' && fs.existsSync(p)) : [];
    } catch {
      return [];
    }
  }

  async resolveClientResources() {
    const envJar = (process.env.LITEMATIC_CLIENT_JAR || '').trim();
    if (envJar) {
      const resolved = path.resolve(envJar);
      if (!fs.existsSync(resolved)) throw new Error(`环境变量 LITEMATIC_CLIENT_JAR 指向的文件不存在：${resolved}`);
      return { jarPath: resolved, mc: null, settings: await this._readUiSettingsRaw() };
    }
    const settings = await this._readUiSettingsRaw();
    const linked = (settings.linkedMcDir || '').trim();
    if (linked && fs.existsSync(linked)) {
      const mc = await inspectMcFolder(path.resolve(linked));
      if (mc?.jarPath) return { jarPath: mc.jarPath, mc, settings };
    }
    throw new Error(
      '尚未找到 Minecraft Java 客户端 JAR。请先运行一次「投影渲染」桌面端并在「游戏实例」中选择 .minecraft 版本目录，或在 MCP 环境变量中设置 LITEMATIC_CLIENT_JAR。'
    );
  }

  async ensureStarted() {
    if (this.closing) throw new Error('MCP 服务正在退出');
    if (this.client?.isRunning()) {
      this._touchIdle();
      return this.client;
    }
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      const runtime = resolveRuntime(APP_HOME);
      const extraJvmArgs = [`-Dlitematicrender.editDir=${EDIT_ISOLATION_DIR}`];
      const envJar = (process.env.LITEMATIC_CLIENT_JAR || '').trim();
      if (envJar) extraJvmArgs.push(`-Dlitematicrender.clientJar=${path.resolve(envJar)}`);
      const client = new EngineClient({
        javaExe: runtime.javaExe,
        classpath: runtime.classpath,
        home: APP_HOME,
        extraJvmArgs,
        onEvent: (evt) => {
          if (evt.event === 'stderr' && evt.message) {
            logDiagnostic('java stderr: ' + String(evt.message).trim().slice(0, 500));
          }
        },
        onExit: (info) => {
          if (this.client === client) {
            this.client = null;
            this.resourcesLoaded = false;
            this.openedPath = null;
          }
          logDiagnostic('java worker exited: ' + JSON.stringify({ code: info?.code, signal: info?.signal }));
        },
      });
      await client.start();
      this.client = client;
      this.resourcesLoaded = false;
      this._touchIdle();
      logDiagnostic(`java worker started (pid=${client.proc?.pid}, source=${runtime.source})`);
      return client;
    })().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async ensureResources() {
    const client = await this.ensureStarted();
    if (this.resourcesLoaded) return client;
    const { jarPath, mc, settings } = await this.resolveClientResources();
    const imports = await this._readUserPacks();
    await client.call('loadResources', { root: jarPath, imports });
    await client.call('setVersionMapping', {
      defaultAction: settings.versionMappingDefault === 'legacy' ? 'legacy' : 'remap',
      ruleActions: settings.versionMappingRules && typeof settings.versionMappingRules === 'object' ? settings.versionMappingRules : {},
      targetDataVersion: mc?.dataVersion || 0,
      targetVersionLabel: mc?.gameVersion && mc.gameVersion !== '未识别' ? mc.gameVersion : '',
      targetBlockIds: Array.isArray(mc?.targetBlockIds) ? mc.targetBlockIds : [],
    });
    this.resourcesLoaded = true;
    this._touchIdle();
    return client;
  }

  async call(method, params = {}, requireResources = true) {
    const client = requireResources ? await this.ensureResources() : await this.ensureStarted();
    this._touchIdle();
    return await client.call(method, params);
  }

  async stop() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const client = this.client;
    this.client = null;
    this.resourcesLoaded = false;
    this.openedPath = null;
    if (client) {
      await client.stop().catch(() => {});
    }
    await fsp.rm(EDIT_ISOLATION_DIR, { recursive: true, force: true }).catch(() => {});
  }
}

const engineManager = new HeadlessEngineManager();

// ---------------------------------------------------------------------------
// Live Bridge Client (自动检测并可自动拉起桌面端)
// ---------------------------------------------------------------------------

const BRIDGE_FILE = path.join(APP_HOME, 'settings', 'live-bridge.json');

async function readBridgeMeta() {
  try {
    const raw = JSON.parse(await fsp.readFile(BRIDGE_FILE, 'utf8'));
    if (raw && Number.isInteger(raw.port) && raw.port > 0 && typeof raw.token === 'string' && raw.token) {
      return raw;
    }
  } catch { }
  return null;
}

function bridgeHttpRequest(meta, method, reqPath, body = null, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port: meta.port,
      path: reqPath,
      method,
      timeout: timeoutMs,
      headers: {
        Authorization: `Bearer ${meta.token}`,
        ...(payload ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = { ok: false, error: text || `HTTP ${res.statusCode}` }; }
        if (res.statusCode >= 200 && res.statusCode < 300 && json?.ok !== false) {
          resolve(json);
        } else {
          reject(new Error(json?.error || `Live Bridge HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('Live Bridge 请求超时')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function probeLiveBridge() {
  const meta = await readBridgeMeta();
  if (!meta) return null;
  try {
    const health = await bridgeHttpRequest(meta, 'GET', '/health', null, 2500);
    return { meta, health };
  } catch {
    return null;
  }
}

function spawnDesktopApp() {
  const electronExe = path.join(APP_HOME, 'webapp', 'node_modules', 'electron', 'dist', 'electron.exe');
  const launcherExe = path.join(APP_HOME, '投影渲染.exe');
  let exe, args;
  if (fs.existsSync(electronExe)) {
    exe = electronExe;
    args = [path.join(APP_HOME, 'webapp')];
  } else if (fs.existsSync(launcherExe)) {
    exe = launcherExe;
    args = [];
  } else {
    throw new Error(`未找到桌面端可执行文件（检查了 ${electronExe} 与 ${launcherExe}）`);
  }
  const env = { ...process.env };
  // 必须删除 ELECTRON_RUN_AS_NODE，确保 Electron 以完整 GUI 模式启动。
  delete env.ELECTRON_RUN_AS_NODE;
  env.LITEMATIC_DISABLE_AUTO_UPDATE = '1';
  const child = spawn(exe, args, {
    cwd: APP_HOME,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  logDiagnostic(`spawned desktop app via ${exe} (pid=${child.pid})`);
}

async function ensureLiveBridge(autoLaunch = true) {
  let active = await probeLiveBridge();
  if (active?.health?.windowReady) return active;
  if (!autoLaunch) {
    throw new Error('「投影渲染」桌面端当前未运行（可将 auto_launch 设为 true 自动拉起）。');
  }
  if (!active) {
    spawnDesktopApp();
  }
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 350));
    active = await probeLiveBridge();
    if (active?.health?.windowReady) {
      // 给渲染进程短暂时间完成初始化和资源加载启动
      await new Promise(r => setTimeout(r, 400));
      return active;
    }
  }
  throw new Error('已尝试拉起「投影渲染」桌面端，但等待 Live Bridge 就绪超时（25 秒）。');
}

async function callLiveBridge(action, payload = {}, autoLaunch = true) {
  const { meta } = await ensureLiveBridge(autoLaunch);
  const res = await bridgeHttpRequest(meta, 'POST', '/action', { action, payload });
  return res.result;
}

// ---------------------------------------------------------------------------
// Helpers for schematic args
// ---------------------------------------------------------------------------

function parseBlockArg(block) {
  if (typeof block === 'string') {
    const raw = block.trim();
    const idx = raw.indexOf('[');
    let id = idx >= 0 ? raw.slice(0, idx).trim() : raw;
    if (!id.includes(':')) id = 'minecraft:' + id;
    const states = {};
    if (idx >= 0 && raw.endsWith(']')) {
      for (const pair of raw.slice(idx + 1, -1).split(',')) {
        const eq = pair.indexOf('=');
        if (eq > 0) states[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
    }
    return { id, states };
  }
  if (block && typeof block === 'object') {
    let id = String(block.id || 'minecraft:air').trim();
    if (!id.includes(':')) id = 'minecraft:' + id;
    return { id, states: block.states && typeof block.states === 'object' ? block.states : {} };
  }
  throw new Error('请提供有效的方块参数（字符串或 { id, states } 对象）');
}

function normalizeVec3(v, name) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`${name} 必须为长度为 3 的数字数组 [x, y, z]`);
  }
  return v.map(Math.round);
}

function normalizeSelection(min, max) {
  const lo = normalizeVec3(min, 'min');
  const hi = normalizeVec3(max, 'max');
  // 兼容用户输入闭合坐标或半开坐标；若某轴相等则自动扩展为 +1 格
  const outMin = [Math.min(lo[0], hi[0]), Math.min(lo[1], hi[1]), Math.min(lo[2], hi[2])];
  const outMax = [Math.max(lo[0], hi[0]), Math.max(lo[1], hi[1]), Math.max(lo[2], hi[2])];
  for (let a = 0; a < 3; a++) {
    if (outMax[a] === outMin[a]) outMax[a] = outMin[a] + 1;
  }
  return { min: outMin, max: outMax };
}

function resolveOutPath(given, prefix, ext) {
  if (given && typeof given === 'string' && given.trim()) {
    const p = path.resolve(given.trim());
    return p.toLowerCase().endsWith(ext) ? p : p + ext;
  }
  const dir = path.join(APP_HOME, 'renders', 'mcp');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${prefix}-${Date.now()}${ext}`);
}

function resolveCameraAngles(args = {}) {
  let rotation = 45, slant = 30, presetLabel = 'custom';
  if (args.preset && ViewPresets?.find) {
    const p = ViewPresets.find(args.preset);
    if (p) {
      rotation = p.yaw;
      slant = p.slant;
      presetLabel = p.id;
    }
  }
  if (typeof args.rotation === 'number' && Number.isFinite(args.rotation)) rotation = args.rotation;
  if (typeof args.slant === 'number' && Number.isFinite(args.slant)) slant = args.slant;
  return { rotation, slant, presetLabel };
}

// ---------------------------------------------------------------------------
// MCP Tool Definitions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'open_schematic',
    description: '在无头 3D 引擎中打开 Minecraft 结构文件（.litematic / .nbt / .schem），返回尺寸、区域列表、方块总数与版本兼容摘要。后续材料、搜索、读取、编辑和渲染工具默认针对当前已打开的投影。',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: '投影或结构文件的绝对路径（.litematic / .nbt / .schem）' },
      },
    },
  },
  {
    name: 'get_materials',
    description: '获取当前投影的材料清单，严格区分「建材」与「容器内容物」，支持水桶 1:1 换算冰块与关键词筛选（自动省略 Base64 图标以节省上下文）。',
    inputSchema: {
      type: 'object',
      properties: {
        water_as_ice: { type: 'boolean', description: '是否将建材中的水桶按 1:1 换算为普通冰块（默认 false）' },
        query: { type: 'string', description: '可选：按中文名称或物品 ID 模糊筛选' },
        limit: { type: 'integer', description: '每类最多返回条数（默认 100，最大 1000）' },
      },
    },
  },
  {
    name: 'export_materials',
    description: '将当前投影的材料清单导出为 Excel (.xlsx) 或 CSV (.csv) 文件。',
    inputSchema: {
      type: 'object',
      required: ['out_path'],
      properties: {
        out_path: { type: 'string', description: '输出文件路径（需以 .xlsx 或 .csv 结尾）' },
        scope: { type: 'string', enum: ['combined', 'separate', 'building', 'contents'], description: '导出范围（默认 combined）' },
        water_as_ice: { type: 'boolean', description: '是否水桶换冰（默认 false）' },
      },
    },
  },
  {
    name: 'search_blocks',
    description: '在当前投影中按中文名或方块 ID 搜索方块坐标，分页返回结果。',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: '方块中文名或 ID（如 "漏斗"、"repeater"、"minecraft:observer"）' },
        offset: { type: 'integer', description: '分页起始偏移（默认 0）' },
        limit: { type: 'integer', description: '最多返回条数（默认 50，最大 500）' },
      },
    },
  },
  {
    name: 'inspect_block',
    description: '检查当前投影中指定整数坐标 [x, y, z] 的方块属性、TileEntity NBT 和容器库存（支持大箱子合并）。',
    inputSchema: {
      type: 'object',
      required: ['x', 'y', 'z'],
      properties: {
        x: { type: 'integer' },
        y: { type: 'integer' },
        z: { type: 'integer' },
      },
    },
  },
  {
    name: 'read_region_blocks',
    description: '读取指定三维半开区间 [min, max) 内的稀疏非空气方块列表（含坐标、ID 和方块状态属性），便于精确理解局部建筑或红石结构。',
    inputSchema: {
      type: 'object',
      required: ['min', 'max'],
      properties: {
        min: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: '最小角 [x, y, z]' },
        max: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: '最大角（半开上界）[x, y, z]' },
        limit: { type: 'integer', description: '最多返回方块数（默认 2048，最大 8192）' },
      },
    },
  },
  {
    name: 'selection_stats',
    description: '统计指定三维选区 [min, max) 内的体积、非空气数、空气数以及前 25 种方块分布。',
    inputSchema: {
      type: 'object',
      required: ['min', 'max'],
      properties: {
        min: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        max: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        query: { type: 'string', description: '可选：只统计匹配该名称/ID 的方块数' },
      },
    },
  },
  {
    name: 'edit_blocks',
    description: '单格或小批量修改当前投影中的方块（单次最多 64 格，自动支持活塞联动、容器 NBT 初始化与撤销栈）。',
    inputSchema: {
      type: 'object',
      required: ['changes'],
      properties: {
        changes: {
          type: 'array',
          description: '方块修改列表',
          items: {
            type: 'object',
            required: ['position', 'id'],
            properties: {
              position: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
              id: { type: 'string', description: '方块 ID（如 minecraft:stone 或 air）' },
              states: { type: 'object', additionalProperties: { type: 'string' }, description: '可选方块状态属性' },
            },
          },
        },
      },
    },
  },
  {
    name: 'edit_region',
    description: '创世神风格批量放置新方块与删除旧方块：支持 set/replace/clear/remove/removenear/walls/faces/hollow/overlay/center/line/cyl/hcyl/sphere/hsphere/stack/move。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['set', 'replace', 'clear', 'remove', 'removenear', 'walls', 'faces', 'hollow', 'overlay', 'center', 'line', 'cyl', 'hcyl', 'sphere', 'hsphere', 'stack', 'move'],
          description: '批量编辑操作类型',
        },
        min: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: '选区最小角 [x, y, z]' },
        max: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: '选区最大角（半开上界）[x, y, z]' },
        target: { description: '目标方块，如 "minecraft:stone"、"oak_stairs[facing=north]" 或 { id, states }' },
        from: { type: 'string', description: 'replace/clear/removenear 时的原方块 ID（如 minecraft:dirt）' },
        center: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'cyl/hcyl/sphere/hsphere/removenear 的中心坐标' },
        radius: { type: 'number', description: 'cyl/hcyl/sphere/hsphere/removenear 半径' },
        height: { type: 'integer', description: 'cyl/hcyl 高度（默认 1）' },
        thickness: { type: 'integer', description: 'hollow 外壳厚度（默认 1）' },
        from_pos: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'line 起点' },
        to_pos: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'line 终点' },
        direction: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'stack 方向单位向量，如 [1,0,0]' },
        count: { type: 'integer', description: 'stack 堆叠次数（1-128）' },
        offset: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'move 平移向量 [dx, dy, dz]' },
        fill: { description: 'move 时原区域填充方块（默认 air）' },
      },
    },
  },
  {
    name: 'clipboard_op',
    description: '选区剪贴板操作：copy（复制）、cut（剪切并删除旧方块）、paste（粘贴至 origin）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['copy', 'cut', 'paste'] },
        min: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        max: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        origin: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: 'paste 粘贴原点 [x, y, z]' },
        paste_air: { type: 'boolean', description: 'paste 时是否同时覆盖空气（默认 false）' },
      },
    },
  },
  {
    name: 'undo_redo',
    description: '撤销（undo）或重做（redo）当前投影编辑会话的上一步修改。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['undo', 'redo'] },
      },
    },
  },
  {
    name: 'compose_schematics',
    description: '将多个投影文件批量组合加载到当前编辑会话中，可为每个投影指定 [x,y,z] 坐标或自动并排排列。',
    inputSchema: {
      type: 'object',
      required: ['paths'],
      properties: {
        paths: { type: 'array', items: { type: 'string' }, minItems: 1, description: '投影文件路径列表' },
        positions: {
          type: 'array',
          description: '可选：与 paths 一一对应的放置坐标 [x,y,z]（填 null 表示自动排布）',
          items: { anyOf: [{ type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 }, { type: 'null' }] },
        },
      },
    },
  },
  {
    name: 'list_placements',
    description: '列出当前场景中全部已加载投影的 ID、名称、世界坐标、包围尺寸与区域列表。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'move_placement',
    description: '将当前场景中的指定投影（包括主投影或任一组合投影）移动到新的世界坐标 [x, y, z]。',
    inputSchema: {
      type: 'object',
      required: ['id', 'position'],
      properties: {
        id: { type: 'string', description: '投影标识（来自 list_placements，如 p1、p2）' },
        position: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3, description: '新的最小角坐标 [x, y, z]' },
      },
    },
  },
  {
    name: 'remove_placement',
    description: '从当前组合场景中移除指定的投影（至少保留一个）。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '要移除的投影标识（如 p2）' },
      },
    },
  },
  {
    name: 'create_schematic',
    description: '从方块坐标列表直接创建全新的 .litematic 文件（坐标范围 -192..192，最多 150,000 格）。',
    inputSchema: {
      type: 'object',
      required: ['out_path', 'cells'],
      properties: {
        out_path: { type: 'string', description: '输出 .litematic 绝对路径' },
        cells: {
          type: 'array',
          items: {
            type: 'object',
            required: ['x', 'y', 'z', 'id'],
            properties: {
              x: { type: 'integer' },
              y: { type: 'integer' },
              z: { type: 'integer' },
              id: { type: 'string' },
              states: { type: 'object', additionalProperties: { type: 'string' } },
            },
          },
        },
      },
    },
  },
  {
    name: 'save_schematic',
    description: '将当前编辑或组合后的投影导出保存为新的 .litematic 文件（不修改原文件）。',
    inputSchema: {
      type: 'object',
      required: ['out_path'],
      properties: {
        out_path: { type: 'string', description: '输出 .litematic 绝对路径' },
      },
    },
  },
  {
    name: 'render_view',
    description: '将当前投影渲染为 PNG 图片落盘（支持 15 套标准预设视角、自定义旋转/俯仰、单层剖切 layer_y 与选区裁切），并可按需内联返回图片供多模态模型审阅。',
    inputSchema: {
      type: 'object',
      properties: {
        out_path: { type: 'string', description: '可选：输出 PNG 路径（留空自动保存至 renders/mcp/）' },
        preset: { type: 'string', description: '视角预设名：dimetric_front / dimetric_wiki / dimetric_back / dimetric_west / iso_front / front / back / left / right / top / bottom 等' },
        rotation: { type: 'number', description: '自定义水平旋转角（度）' },
        slant: { type: 'number', description: '自定义俯仰角（-89 到 89 度）' },
        width: { type: 'integer', description: '输出宽度像素（默认 1024）' },
        height: { type: 'integer', description: '输出高度像素（默认 1024）' },
        transparent: { type: 'boolean', description: '是否透明背景（默认 true）' },
        background_hex: { type: 'string', description: '非透明时的十六进制背景色，如 #1e2027' },
        lighting_enabled: { type: 'boolean', description: '是否开启光照（默认 true）' },
        real_lighting: { type: 'boolean', description: '是否开启平滑光照（默认 false）' },
        layer_y: { type: 'integer', description: '可选：仅渲染单个 Y 层剖切' },
        selection_min: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        selection_max: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
        return_image: { type: 'boolean', description: '是否在 MCP 响应中附带内联 PNG 图片块（默认跟随 LITEMATIC_MCP_INLINE_IMAGE）' },
      },
    },
  },
  {
    name: 'render_gif',
    description: '将当前投影渲染为 360° 旋转 GIF 动画落盘。',
    inputSchema: {
      type: 'object',
      properties: {
        out_path: { type: 'string', description: '可选：输出 GIF 路径' },
        size: { type: 'integer', description: '画幅边长像素（默认 512）' },
        frames: { type: 'integer', description: '帧数（默认 36）' },
        delay: { type: 'integer', description: '每帧延迟（厘秒，默认 6）' },
        slant: { type: 'number', description: '俯仰角（默认 30）' },
        lighting_enabled: { type: 'boolean' },
        real_lighting: { type: 'boolean' },
      },
    },
  },
  // Live Bridge GUI 工具
  {
    name: 'gui_status',
    description: '查询「投影渲染」桌面端实时状态（当前打开的投影、相机视角、选区、编辑模式、组合坐标和工作区）。若桌面端未运行，可设置 auto_launch=true 自动拉起。',
    inputSchema: {
      type: 'object',
      properties: {
        auto_launch: { type: 'boolean', description: '桌面端未运行时是否自动拉起（默认 false，其他 gui_* 工具默认 true）' },
      },
    },
  },
  {
    name: 'gui_open',
    description: '在「投影渲染」桌面窗口中打开单个投影，或批量组合加载多个投影并自动进入编辑模式（光照不主动更新）。桌面端未运行时自动拉起。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '单个投影文件路径' },
        paths: { type: 'array', items: { type: 'string' }, description: '多个投影文件路径（批量组合加载）' },
        compose: { type: 'boolean', description: '是否以组合模式加载并进入编辑模式' },
        append: { type: 'boolean', description: '是否在桌面端当前已打开的投影上追加组合' },
        positions: { type: 'array', description: '可选：组合投影的目标坐标列表' },
        auto_launch: { type: 'boolean', description: '桌面端未运行时是否自动拉起（默认 true）' },
      },
    },
  },
  {
    name: 'gui_command',
    description: '向「投影渲染」桌面窗口发送任意 / 全局指令或 // 创世神选区/批量编辑指令（如 /view iso_front、/search 红石、//pos1、//walls stone、//clear dirt 等）并返回执行日志。桌面端未运行时自动拉起。',
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: '以 / 或 // 开头的指令' },
        auto_launch: { type: 'boolean', description: '桌面端未运行时是否自动拉起（默认 true）' },
      },
    },
  },
  {
    name: 'gui_export_sheet',
    description: '触发「投影渲染」桌面窗口导出双视角展示卡 PNG（支持 GPU 极速与自定义双视角）。桌面端未运行时自动拉起。',
    inputSchema: {
      type: 'object',
      properties: {
        view1: { type: 'string', description: '主视角预设名（如 dimetric_front）' },
        view2: { type: 'string', description: '副视角预设名（如 dimetric_back）' },
        out_path: { type: 'string', description: '可选：输出 PNG 路径' },
        size: { type: 'string', description: '分辨率档位（1024 / 2048 / 4096 / lossless）' },
        mode: { type: 'string', enum: ['gpu', 'cpu'] },
        copy_clipboard: { type: 'boolean', description: '是否复制到系统剪贴板（默认 false）' },
        auto_launch: { type: 'boolean', description: '默认 true' },
      },
    },
  },
  {
    name: 'gui_screenshot',
    description: '截取「投影渲染」桌面窗口当前三维视口画面保存为 PNG（可选附带内联 image 块）。桌面端未运行时自动拉起。',
    inputSchema: {
      type: 'object',
      properties: {
        out_path: { type: 'string', description: '可选：输出 PNG 路径' },
        full_window: { type: 'boolean', description: '是否截取整个应用窗口（默认 false，仅截三维视口）' },
        return_image: { type: 'boolean', description: '是否附带内联 PNG 图片块' },
        auto_launch: { type: 'boolean', description: '默认 true' },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Tool Execution Dispatch
// ---------------------------------------------------------------------------

async function executeTool(name, args = {}) {
  switch (name) {
    case 'open_schematic': {
      const filePath = path.resolve(String(args.path || ''));
      if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new Error(`找不到投影文件：${filePath}`);
      }
      if (!schematicFormats.accepts(filePath)) {
        throw new Error(`不支持的结构格式，请提供 ${schematicFormats.label} 文件`);
      }
      const info = await engineManager.call('open', { path: filePath });
      engineManager.openedPath = filePath;
      // 去掉可能很大的内嵌缩略图 dataUrl，避免污染上下文
      const clean = { ...info };
      delete clean.previewImageDataUrl;
      return textResult(clean);
    }

    case 'get_materials': {
      const report = await engineManager.call('materials', {
        waterAsIce: args.water_as_ice === true,
        includeIcons: false,
      });
      const q = String(args.query || '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(1000, Number(args.limit) || 100));
      const filterRows = (rows) => {
        const list = Array.isArray(rows) ? rows : [];
        const matched = q
          ? list.filter(r => String(r.id || '').toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q))
          : list;
        return {
          totalKinds: matched.length,
          truncated: matched.length > limit,
          items: matched.slice(0, limit).map(({ icon, ...rest }) => rest),
        };
      };
      return textResult({
        waterAsIce: !!report.waterAsIce,
        waterBucketCount: report.waterBucketCount || 0,
        warnings: report.warnings || [],
        building: filterRows(report.building),
        contents: filterRows(report.contents),
      });
    }

    case 'export_materials': {
      const out = path.resolve(String(args.out_path || ''));
      if (!/\.(xlsx|csv)$/i.test(out)) throw new Error('out_path 必须以 .xlsx 或 .csv 结尾');
      await fsp.mkdir(path.dirname(out), { recursive: true });
      const res = await engineManager.call('exportMaterials', {
        out,
        scope: args.scope || 'combined',
        waterAsIce: args.water_as_ice === true,
      });
      return textResult(res);
    }

    case 'search_blocks': {
      const offset = Math.max(0, Number(args.offset) || 0);
      const limit = Math.max(1, Math.min(500, Number(args.limit) || 50));
      const res = await engineManager.call('searchBlocks', { query: String(args.query || ''), offset });
      const rows = Array.isArray(res.results) ? res.results.slice(0, limit) : [];
      return textResult({
        total: res.total || 0,
        offset,
        returned: rows.length,
        hasMore: offset + rows.length < (res.total || 0),
        results: rows,
      });
    }

    case 'inspect_block': {
      const pos = [Math.round(Number(args.x)), Math.round(Number(args.y)), Math.round(Number(args.z))];
      if (!pos.every(Number.isFinite)) throw new Error('x、y、z 必须为整数');
      const res = await engineManager.call('inspectPosition', { position: pos, includeIcons: false });
      return textResult(res);
    }

    case 'read_region_blocks': {
      const sel = normalizeSelection(args.min, args.max);
      const limit = Math.max(1, Math.min(8192, Number(args.limit) || 2048));
      const res = await engineManager.call('readRegion', { selection: sel, limit });
      return textResult(res);
    }

    case 'selection_stats': {
      const sel = normalizeSelection(args.min, args.max);
      const res = await engineManager.call('selectionStats', {
        selection: sel,
        ...(args.query ? { query: String(args.query) } : {}),
      });
      return textResult(res);
    }

    case 'edit_blocks': {
      if (!Array.isArray(args.changes) || !args.changes.length) throw new Error('请提供至少一个方块修改');
      const changes = args.changes.map(c => ({
        position: normalizeVec3(c.position, 'position'),
        ...parseBlockArg({ id: c.id, states: c.states }),
      }));
      const res = await engineManager.call('editBlock', { action: 'set', changes });
      return textResult(res);
    }

    case 'edit_region': {
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'set' || action === 'replace') {
        const sel = normalizeSelection(args.min, args.max);
        const res = await engineManager.call('editRegion', {
          action,
          selection: sel,
          target: parseBlockArg(args.target),
          ...(args.from ? { from: String(args.from) } : {}),
        });
        return textResult(res);
      }
      const payload = { action };
      if (args.min && args.max) payload.selection = normalizeSelection(args.min, args.max);
      if (args.target !== undefined) payload.target = parseBlockArg(args.target);
      if (args.fill !== undefined) payload.fill = parseBlockArg(args.fill);
      if (args.from) payload.from = String(args.from);
      if (args.center) payload.center = normalizeVec3(args.center, 'center');
      if (args.from_pos) payload.fromPos = normalizeVec3(args.from_pos, 'from_pos');
      if (args.to_pos) payload.toPos = normalizeVec3(args.to_pos, 'to_pos');
      if (args.direction) payload.direction = normalizeVec3(args.direction, 'direction');
      if (args.offset) payload.offset = normalizeVec3(args.offset, 'offset');
      if (args.radius !== undefined) payload.radius = Number(args.radius);
      if (args.height !== undefined) payload.height = Math.round(Number(args.height));
      if (args.thickness !== undefined) payload.thickness = Math.round(Number(args.thickness));
      if (args.count !== undefined) payload.count = Math.round(Number(args.count));
      const res = await engineManager.call('editShape', payload);
      return textResult(res);
    }

    case 'clipboard_op': {
      const action = String(args.action || '').trim().toLowerCase();
      const payload = { action };
      if (args.min && args.max) payload.selection = normalizeSelection(args.min, args.max);
      if (args.origin) payload.origin = normalizeVec3(args.origin, 'origin');
      if (args.paste_air !== undefined) payload.pasteAir = args.paste_air === true;
      const res = await engineManager.call('clipboardOp', payload);
      return textResult(res);
    }

    case 'undo_redo': {
      const action = args.action === 'redo' ? 'redo' : 'undo';
      const res = await engineManager.call('editBlock', { action });
      return textResult(res);
    }

    case 'compose_schematics': {
      if (!Array.isArray(args.paths) || !args.paths.length) throw new Error('paths 不能为空');
      const paths = args.paths.map(p => path.resolve(String(p)));
      for (const p of paths) {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`找不到投影文件：${p}`);
        if (!schematicFormats.accepts(p)) throw new Error(`不支持的结构格式：${p}`);
      }
      const res = await engineManager.call('composeSchematics', {
        paths,
        ...(Array.isArray(args.positions) ? { positions: args.positions } : {}),
      });
      return textResult(res);
    }

    case 'list_placements': {
      const res = await engineManager.call('listPlacements', {});
      return textResult(res);
    }

    case 'move_placement': {
      const res = await engineManager.call('movePlacement', {
        id: String(args.id || ''),
        position: normalizeVec3(args.position, 'position'),
      });
      return textResult(res);
    }

    case 'remove_placement': {
      const res = await engineManager.call('removePlacement', { id: String(args.id || '') });
      return textResult(res);
    }

    case 'create_schematic': {
      const out = resolveOutPath(args.out_path, 'created', '.litematic');
      await fsp.mkdir(path.dirname(out), { recursive: true });
      const res = await engineManager.call('writeBoard', { out, cells: args.cells }, false);
      return textResult(res);
    }

    case 'save_schematic': {
      const out = resolveOutPath(args.out_path, 'edited', '.litematic');
      await fsp.mkdir(path.dirname(out), { recursive: true });
      const res = await engineManager.call('exportEdited', { out });
      return textResult(res);
    }

    case 'render_view': {
      const out = resolveOutPath(args.out_path, 'render', '.png');
      await fsp.mkdir(path.dirname(out), { recursive: true });
      const { rotation, slant, presetLabel } = resolveCameraAngles(args);
      const width = Math.max(64, Math.min(4096, Math.round(Number(args.width) || 1024)));
      const height = Math.max(64, Math.min(4096, Math.round(Number(args.height) || 1024)));
      const transparent = args.transparent !== false && !args.background_hex;
      const params = {
        out,
        rotation,
        slant,
        width,
        height,
        transparent,
        lightingEnabled: args.lighting_enabled !== false,
        realLighting: args.real_lighting === true,
      };
      if (!transparent && args.background_hex) {
        const cleanHex = String(args.background_hex).replace(/^#/, '');
        if (/^[0-9a-f]{6}$/i.test(cleanHex)) {
          params.backgroundMode = 'color';
          params.background = parseInt(cleanHex, 16);
        }
      }
      if (args.selection_min && args.selection_max) {
        params.selection = normalizeSelection(args.selection_min, args.selection_max);
      } else if (Number.isInteger(args.layer_y)) {
        params.selection = { min: [-30000000, args.layer_y, -30000000], max: [30000000, args.layer_y + 1, 30000000] };
      }
      const res = await engineManager.call('render', params);
      let pngBase64 = null;
      if (shouldInlineImage(args.return_image)) {
        pngBase64 = (await fsp.readFile(out)).toString('base64');
      }
      return formatImageResult({ ...res, preset: presetLabel, rotation, slant }, pngBase64, args.return_image);
    }

    case 'render_gif': {
      const out = resolveOutPath(args.out_path, 'rotation', '.gif');
      await fsp.mkdir(path.dirname(out), { recursive: true });
      const size = Math.max(128, Math.min(2048, Math.round(Number(args.size) || 512)));
      const res = await engineManager.call('renderAnimation', {
        out,
        width: size,
        height: size,
        frames: Math.max(4, Math.min(180, Math.round(Number(args.frames) || 36))),
        delay: Math.max(1, Math.min(100, Math.round(Number(args.delay) || 6))),
        slant: typeof args.slant === 'number' ? args.slant : 30,
        transparent: true,
        lightingEnabled: args.lighting_enabled !== false,
        realLighting: args.real_lighting === true,
      });
      return textResult(res);
    }

    // --- Live Bridge GUI Tools ---
    case 'gui_status': {
      const autoLaunch = args.auto_launch === true;
      const probe = await probeLiveBridge();
      if (!probe && !autoLaunch) {
        return textResult({ running: false, message: '「投影渲染」桌面端当前未运行。传入 auto_launch=true 或直接调用 gui_open 可自动拉起。' });
      }
      const status = await callLiveBridge('status', {}, autoLaunch);
      return textResult({ running: true, ...status });
    }

    case 'gui_open': {
      const autoLaunch = args.auto_launch !== false;
      const paths = Array.isArray(args.paths) && args.paths.length
        ? args.paths.map(p => path.resolve(String(p)))
        : (args.path ? [path.resolve(String(args.path))] : []);
      if (!paths.length) throw new Error('请提供 path 或 paths');
      for (const p of paths) {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`找不到投影文件：${p}`);
      }
      const res = await callLiveBridge('open', {
        paths,
        compose: args.compose === true || paths.length > 1,
        append: args.append === true,
        positions: Array.isArray(args.positions) ? args.positions : undefined,
        enterEditMode: args.compose === true || paths.length > 1,
      }, autoLaunch);
      return textResult(res);
    }

    case 'gui_command': {
      const autoLaunch = args.auto_launch !== false;
      const command = String(args.command || '').trim();
      if (!command) throw new Error('command 不能为空');
      const res = await callLiveBridge('command', { command }, autoLaunch);
      return textResult(res);
    }

    case 'gui_export_sheet': {
      const autoLaunch = args.auto_launch !== false;
      const res = await callLiveBridge('export_sheet', {
        view1: args.view1,
        view2: args.view2,
        out: args.out_path ? path.resolve(String(args.out_path)) : undefined,
        size: args.size,
        mode: args.mode,
        copyClipboard: args.copy_clipboard === true,
      }, autoLaunch);
      return textResult(res);
    }

    case 'gui_screenshot': {
      const autoLaunch = args.auto_launch !== false;
      const includeBase64 = shouldInlineImage(args.return_image);
      const res = await callLiveBridge('screenshot', {
        out: args.out_path ? path.resolve(String(args.out_path)) : undefined,
        fullWindow: args.full_window === true,
        includeBase64,
      }, autoLaunch);
      const { pngBase64, ...summary } = res;
      return formatImageResult(summary, pngBase64, args.return_image);
    }

    default:
      throw new Error(`未知工具：${name}`);
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 Stdio Dispatcher
// ---------------------------------------------------------------------------

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params = {} } = msg;
  const hasId = id !== undefined && id !== null;

  // Notifications have no id and expect no reply
  if (!hasId) {
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const clientVer = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
        const protocolVersion = SUPPORTED_PROTOCOLS.has(clientVer) ? clientVer : '2025-03-26';
        sendResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: 'litematic-render',
            version: PKG.version || '1.3.7',
          },
          instructions:
            '这是「投影渲染 (Standalone Litematic Renderer)」的 MCP 服务，支持无头 3D 投影解析/材料统计/结构读取/创世神批量编辑/多投影组合/PNG与GIF渲染，以及通过 gui_* 工具实时联动（未运行时可自动拉起）桌面端窗口。',
        });
        return;
      }

      case 'ping':
        sendResult(id, {});
        return;

      case 'tools/list':
        sendResult(id, { tools: TOOLS });
        return;

      case 'tools/call': {
        const toolName = String(params?.name || '');
        const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        try {
          const result = await executeTool(toolName, toolArgs);
          sendResult(id, result);
        } catch (err) {
          logDiagnostic(`tool ${toolName} failed: ${err?.stack || err?.message || err}`);
          sendResult(id, textResult({ error: err?.message || String(err) }, true));
        }
        return;
      }

      case 'resources/list':
        sendResult(id, {
          resources: [
            {
              uri: 'litematic://presets',
              name: '相机预设视角列表',
              description: '投影渲染内置的 15 套标准相机视角预设（供 render_view 与 /view 使用）',
              mimeType: 'application/json',
            },
            {
              uri: 'litematic://status',
              name: '引擎与桌面端连接状态',
              description: '当前无头引擎状态、已打开投影与 Live Bridge 在线情况',
              mimeType: 'application/json',
            },
          ],
        });
        return;

      case 'resources/read': {
        const uri = String(params?.uri || '');
        if (uri === 'litematic://presets') {
          sendResult(id, {
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(ViewPresets?.LIST || [], null, 2) }],
          });
          return;
        }
        if (uri === 'litematic://status') {
          const probe = await probeLiveBridge();
          const info = {
            home: APP_HOME,
            version: PKG.version || '1.3.7',
            headlessRunning: !!engineManager.client?.isRunning(),
            headlessOpenedPath: engineManager.openedPath || '',
            liveBridgeOnline: !!probe,
            liveBridgeHealth: probe?.health || null,
          };
          sendResult(id, {
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(info, null, 2) }],
          });
          return;
        }
        sendError(id, -32002, `未找到资源：${uri}`);
        return;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    logDiagnostic(`rpc ${method} error: ${err?.stack || err}`);
    sendError(id, -32603, err?.message || String(err));
  }
}

let shutdownStarted = false;
async function shutdown(code = 0) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  engineManager.closing = true;
  try { await engineManager.stop(); } catch { }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

process.stdin.setEncoding('utf8');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let messageQueue = Promise.resolve();

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    logDiagnostic('invalid json on stdin: ' + trimmed.slice(0, 200));
    sendError(null, -32700, 'Parse error');
    return;
  }
  messageQueue = messageQueue.then(() => handleMessage(parsed)).catch((err) => {
    logDiagnostic('unhandled message error: ' + (err?.stack || err));
  });
});

rl.on('close', () => {
  messageQueue.finally(() => shutdown(0));
});

logDiagnostic(`MCP server started (home=${APP_HOME}, version=${PKG.version})`);
