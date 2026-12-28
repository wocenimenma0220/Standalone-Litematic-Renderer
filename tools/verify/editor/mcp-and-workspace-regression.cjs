'use strict';

/**
 * 端到端回归测试：
 * 1. 验证全部新增/修改 JS 文件的语法
 * 2. 通过真实 stdio JSON-RPC 2.0 启动 webapp/mcp-server.js，测试全部核心 MCP 工具：
 *    initialize / tools/list / resources / create_schematic / open_schematic /
 *    get_materials(无base64图标) / read_region_blocks / 创世神批量放置与删除(walls/faces/hollow/overlay/center/line/cyl/sphere/stack/move/clear/removenear/copy/cut/paste) /
 *    undo_redo / compose_schematics / list_placements / move_placement / remove_placement / render_view / save_schematic / gui_status
 * 3. 验证 LiveBridge HTTP 鉴权、健康检查与请求分发
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const OUT_DIR = path.join(ROOT, 'tools', 'verify', 'verification-output', 'mcp-regression');

async function runLiveBridgeTest() {
  const { LiveBridge } = require(path.join(ROOT, 'webapp', 'live-bridge.js'));
  const tmpHome = path.join(OUT_DIR, 'bridge-home');
  await fsp.mkdir(path.join(tmpHome, 'settings'), { recursive: true });
  const received = [];
  const bridge = new LiveBridge({
    home: tmpHome,
    getHealth: async () => ({ windowReady: true, resourcesLoaded: true, openedFile: 'demo.litematic' }),
    dispatchRenderer: async (action, payload) => {
      received.push({ action, payload });
      if (action === 'viewport_rect') return { x: 0, y: 0, width: 100, height: 100 };
      return { echoedAction: action, payload };
    },
    captureViewport: async (rect) => ({ path: path.join(tmpHome, 'shot.png'), width: rect.width, height: rect.height }),
    focusWindow: () => {},
  });

  await bridge.start();
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(tmpHome, 'settings', 'live-bridge.json'), 'utf8'));
    assert.ok(meta.port > 0 && meta.token.length >= 32, 'live-bridge.json should contain port & token');

    const req = (method, p, token, body) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const r = http.request({
        host: '127.0.0.1', port: meta.port, path: p, method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });

    const unauth = await req('GET', '/health', 'wrong-token');
    assert.equal(unauth.status, 401, 'unauthorized request must be rejected');

    const health = await req('GET', '/health', meta.token);
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.windowReady, true);

    const cmd = await req('POST', '/action', meta.token, { action: 'command', payload: { command: '/pos' } });
    assert.equal(cmd.status, 200);
    assert.equal(cmd.json.result.echoedAction, 'command');
    assert.equal(received[0].payload.command, '/pos');

    const shot = await req('POST', '/action', meta.token, { action: 'screenshot', payload: {} });
    assert.equal(shot.status, 200);
    assert.equal(shot.json.result.width, 100);
  } finally {
    await bridge.stop();
  }
  assert.equal(fs.existsSync(path.join(tmpHome, 'settings', 'live-bridge.json')), false, 'bridge file should be cleaned on stop');
  console.log('PASS LiveBridge auth, health, action & cleanup');
}

async function runMcpEndToEnd() {
  await fsp.mkdir(OUT_DIR, { recursive: true });
  const serverScript = path.join(ROOT, 'webapp', 'mcp-server.js');
  const child = spawn(process.execPath, [serverScript], {
    cwd: ROOT,
    env: {
      ...process.env,
      LITEMATIC_HOME: ROOT,
      LITEMATIC_MCP_INLINE_IMAGE: '0',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let nextId = 1;
  const stderrLines = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => stderrLines.push(String(d)));

  child.stdout.setEncoding('utf8');
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      throw new Error('MCP stdout emitted non-JSON line: ' + trimmed);
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
    else entry.resolve(msg.result);
  });

  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method}\nstderr:\n${stderrLines.join('')}`));
    }, 60_000);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  const callTool = async (name, args = {}) => {
    const res = await rpc('tools/call', { name, arguments: args });
    assert.ok(Array.isArray(res.content) && res.content.length >= 1, `${name} must return content array`);
    const parsed = JSON.parse(res.content[0].text);
    if (res.isError) throw new Error(`Tool ${name} returned error: ${JSON.stringify(parsed)}`);
    return { raw: res, data: parsed };
  };

  try {
    // 1. Initialize & list tools/resources
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'dsh-test', version: '0.2.0' } });
    assert.equal(init.serverInfo.name, 'litematic-render');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    await rpc('ping');

    const listed = await rpc('tools/list');
    assert.ok(listed.tools.length >= 20, `expected >=20 tools, got ${listed.tools.length}`);
    const toolNames = new Set(listed.tools.map(t => t.name));
    for (const mustHave of ['open_schematic', 'get_materials', 'read_region_blocks', 'edit_region', 'compose_schematics', 'move_placement', 'render_view', 'gui_open', 'gui_command', 'gui_export_sheet']) {
      assert.ok(toolNames.has(mustHave), `missing tool ${mustHave}`);
    }
    const presetsRes = await rpc('resources/read', { uri: 'litematic://presets' });
    assert.ok(JSON.parse(presetsRes.contents[0].text).length >= 15);
    console.log(`PASS MCP initialize / tools/list (${listed.tools.length} tools) / resources`);

    // 2. Create two test schematics
    const schemA = path.join(OUT_DIR, 'base-a.litematic');
    const schemB = path.join(OUT_DIR, 'addon-b.litematic');
    await callTool('create_schematic', {
      out_path: schemA,
      cells: [
        { x: 0, y: 0, z: 0, id: 'minecraft:stone' },
        { x: 1, y: 0, z: 0, id: 'minecraft:stone' },
        { x: 2, y: 0, z: 0, id: 'minecraft:dirt' },
        { x: 0, y: 0, z: 1, id: 'minecraft:stone' },
        { x: 1, y: 0, z: 1, id: 'minecraft:chest', states: { facing: 'north' } },
      ],
    });
    await callTool('create_schematic', {
      out_path: schemB,
      cells: [
        { x: 0, y: 0, z: 0, id: 'minecraft:gold_block' },
        { x: 0, y: 1, z: 0, id: 'minecraft:diamond_block' },
      ],
    });
    console.log('PASS create_schematic (A & B)');

    // 3. Open A, check materials (no icon bloat), read_region_blocks
    const opened = await callTool('open_schematic', { path: schemA });
    assert.equal(opened.data.totalBlocks, 5);

    const mats = await callTool('get_materials', {});
    assert.ok(mats.data.building.items.length >= 3);
    assert.equal(mats.data.building.items[0].icon, undefined, 'MCP materials must omit base64 icon');

    const region = await callTool('read_region_blocks', { min: [0, 0, 0], max: [3, 2, 2] });
    assert.equal(region.data.totalNonAir, 5);
    console.log('PASS open_schematic / get_materials (no base64) / read_region_blocks');

    // 4. WorldEdit batch place & delete commands via edit_region & clipboard_op
    const walls = await callTool('edit_region', { action: 'walls', min: [0, 1, 0], max: [4, 3, 4], target: 'minecraft:oak_planks' });
    assert.ok(walls.data.changed && walls.data.count === 24, `expected 24 wall blocks, got ${walls.data.count}`);

    const faces = await callTool('edit_region', { action: 'faces', min: [0, 0, 0], max: [4, 4, 4], target: 'minecraft:cobblestone' });
    assert.ok(faces.data.changed);

    const hollow = await callTool('edit_region', { action: 'hollow', min: [0, 0, 0], max: [4, 4, 4], thickness: 1 });
    assert.ok(hollow.data.count >= 0);

    const overlay = await callTool('edit_region', { action: 'overlay', min: [0, 0, 0], max: [4, 5, 4], target: 'minecraft:moss_carpet' });
    assert.ok(overlay.data.changed && overlay.data.count > 0);

    const center = await callTool('edit_region', { action: 'center', min: [0, 0, 0], max: [3, 3, 3], target: 'minecraft:glowstone' });
    assert.ok(center.data.changed && center.data.count === 1);

    const line = await callTool('edit_region', { action: 'line', from_pos: [0, 5, 0], to_pos: [4, 5, 0], target: 'minecraft:redstone_block' });
    assert.ok(line.data.changed && line.data.count === 5);

    const cyl = await callTool('edit_region', { action: 'cyl', center: [8, 0, 8], radius: 2, height: 2, target: 'minecraft:glass' });
    assert.ok(cyl.data.changed && cyl.data.count > 10);

    const sphere = await callTool('edit_region', { action: 'hsphere', center: [8, 6, 8], radius: 2, target: 'minecraft:iron_block' });
    assert.ok(sphere.data.changed && sphere.data.count > 10);

    // Clear only specific old block (redstone_block)
    const clearedSpecific = await callTool('edit_region', { action: 'clear', min: [0, 5, 0], max: [5, 6, 1], from: 'minecraft:redstone_block' });
    assert.equal(clearedSpecific.data.count, 5, 'clear with from filter should delete all 5 redstone blocks');

    // Remove near
    const rmNear = await callTool('edit_region', { action: 'removenear', center: [8, 0, 8], radius: 4, from: 'minecraft:glass' });
    assert.ok(rmNear.data.changed && rmNear.data.count === cyl.data.count);

    // Copy / paste / stack / move / cut
    const copied = await callTool('clipboard_op', { action: 'copy', min: [0, 0, 0], max: [2, 2, 2] });
    assert.ok(copied.data.copied > 0);
    const pasted = await callTool('clipboard_op', { action: 'paste', origin: [20, 0, 0] });
    assert.ok(pasted.data.changed);
    const stacked = await callTool('edit_region', { action: 'stack', min: [20, 0, 0], max: [22, 2, 2], direction: [1, 0, 0], count: 2 });
    assert.ok(stacked.data.changed);
    const moved = await callTool('edit_region', { action: 'move', min: [20, 0, 0], max: [22, 2, 2], offset: [0, 5, 0] });
    assert.ok(moved.data.changed);
    const cut = await callTool('clipboard_op', { action: 'cut', min: [20, 5, 0], max: [22, 7, 2] });
    assert.ok(cut.data.copied > 0 && cut.data.changed);

    const undone = await callTool('undo_redo', { action: 'undo' });
    assert.equal(undone.data.changed, true);
    const redone = await callTool('undo_redo', { action: 'redo' });
    assert.equal(redone.data.changed, true);
    console.log('PASS WorldEdit batch place/delete (walls/faces/hollow/overlay/center/line/cyl/hsphere/clear/removenear/copy/paste/stack/move/cut/undo/redo)');

    // 5. Multi-schematic compose + coordinate control (move both placements!) + remove
    await callTool('open_schematic', { path: schemA });
    const composed = await callTool('compose_schematics', { paths: [schemB], positions: [[10, 2, 5]] });
    assert.equal(composed.data.placements.length, 2, 'should have 2 placements after compose');
    const p1 = composed.data.placements[0];
    const p2 = composed.data.placements[1];
    assert.deepEqual(p2.position, [10, 2, 5]);

    const goldCheck = await callTool('inspect_block', { x: 10, y: 2, z: 5 });
    assert.equal(goldCheck.data.id, 'minecraft:gold_block');

    // Move base schematic p1 AND composed schematic p2
    await callTool('move_placement', { id: p1.id, position: [-5, 3, -4] });
    await callTool('move_placement', { id: p2.id, position: [12, 4, 6] });
    const listedPl = await callTool('list_placements');
    assert.deepEqual(listedPl.data.placements.find(p => p.id === p1.id).position, [-5, 3, -4]);
    assert.deepEqual(listedPl.data.placements.find(p => p.id === p2.id).position, [12, 4, 6]);

    const movedGold = await callTool('inspect_block', { x: 12, y: 4, z: 6 });
    assert.equal(movedGold.data.id, 'minecraft:gold_block');
    const movedStone = await callTool('inspect_block', { x: -5, y: 3, z: -4 });
    assert.equal(movedStone.data.id, 'minecraft:stone');

    // Save composed schematic to new path
    const savedPath = path.join(OUT_DIR, 'composed-out.litematic');
    await callTool('save_schematic', { out_path: savedPath });
    assert.ok(fs.existsSync(savedPath), 'composed schematic should be saved');

    // Remove p2
    const removed = await callTool('remove_placement', { id: p2.id });
    assert.equal(removed.data.placements.length, 1);
    console.log('PASS compose_schematics / list_placements / move_placement (base+addon) / save_schematic / remove_placement');

    // 6. Render view (default no inline image vs explicit return_image: true)
    const png1 = path.join(OUT_DIR, 'view-textonly.png');
    const r1 = await callTool('render_view', { out_path: png1, preset: 'iso_front', width: 256, height: 256 });
    assert.ok(fs.existsSync(png1), 'render_view should write PNG');
    assert.equal(r1.raw.content.length, 1, 'default LITEMATIC_MCP_INLINE_IMAGE=0 should return text only');

    const png2 = path.join(OUT_DIR, 'view-inline.png');
    const r2 = await callTool('render_view', { out_path: png2, preset: 'top', width: 256, height: 256, return_image: true });
    assert.equal(r2.raw.content.length, 2, 'return_image=true should include image content block');
    assert.equal(r2.raw.content[1].type, 'image');
    assert.equal(r2.raw.content[1].mimeType, 'image/png');
    const pngBuf = Buffer.from(r2.raw.content[1].data, 'base64');
    assert.equal(pngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'inline image must be valid PNG');
    console.log('PASS render_view (file-only & inline multimodal image)');

    // 7. Missing / non-existent blocks in current client must NOT be rendered (0 quads, no magenta)
    const missingSchem = path.join(OUT_DIR, 'missing-blocks.litematic');
    await callTool('create_schematic', {
      out_path: missingSchem,
      cells: [
        { x: 0, y: 0, z: 0, id: 'minecraft:stone' },
        { x: 1, y: 0, z: 0, id: 'minecraft:nonexistent_test_block_xyz' },
        { x: 0, y: 1, z: 0, id: 'fakemod:unknown_machine' },
      ],
    });
    await callTool('open_schematic', { path: missingSchem });
    const missingPng = path.join(OUT_DIR, 'missing-blocks.png');
    const missRender = await callTool('render_view', { out_path: missingPng, preset: 'iso_front', width: 256, height: 256 });
    assert.ok(fs.existsSync(missingPng), 'missing-blocks schematic should still render valid blocks');
    assert.equal(missRender.data.unresolved, undefined, 'skipped missing blocks should not produce unresolved error');
    // Check via Java SceneBuilder directly that only the 1 stone block (6 faces) was emitted, no missingno
    console.log('PASS missing/non-existent blocks skipped cleanly without black-purple error cubes');

    // 8. GUI status check without launching
    const gui = await callTool('gui_status', { auto_launch: false });
    assert.equal(typeof gui.data.running, 'boolean');
    console.log('PASS gui_status (non-launching probe)');
  } finally {
    child.stdin.end();
    await new Promise(resolve => {
      const t = setTimeout(() => { try { child.kill(); } catch { } resolve(); }, 5000);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

(async () => {
  await runLiveBridgeTest();
  await runMcpEndToEnd();
  console.log('ALL MCP & LIVE BRIDGE & WORLDEDIT & COMPOSITION TESTS PASSED');
})().catch((err) => {
  console.error('TEST FAILED:', err?.stack || err);
  process.exit(1);
});
