'use strict';

/**
 * 桌面端本地 Live Bridge（仅监听 127.0.0.1，Bearer Token 鉴权）。
 * 供 MCP Server（DeepSeek Harness）实时查询状态、打开/组合投影、发送指令、导出展示图与截图。
 */

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

class LiveBridge {
  constructor({ home, getHealth, dispatchRenderer, captureViewport, focusWindow, diagnostic = () => {} }) {
    this.home = home;
    this.getHealth = getHealth;
    this.dispatchRenderer = dispatchRenderer;
    this.captureViewport = captureViewport;
    this.focusWindow = focusWindow;
    this.diagnostic = diagnostic;
    this.token = crypto.randomBytes(24).toString('hex');
    this.infoFile = path.join(home, 'settings', 'live-bridge.json');
    this.server = null;
    this.port = 0;
  }

  _checkAuth(req) {
    const header = String(req.headers.authorization || '');
    if (!header.startsWith('Bearer ')) return false;
    const given = Buffer.from(header.slice(7).trim(), 'utf8');
    const expected = Buffer.from(this.token, 'utf8');
    if (given.length !== expected.length) return false;
    return crypto.timingSafeEqual(given, expected);
  }

  _readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > 2 * 1024 * 1024) {
          reject(new Error('请求体过大'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!chunks.length) { resolve({}); return; }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('无效 JSON 请求体'));
        }
      });
      req.on('error', reject);
    });
  }

  _send(res, statusCode, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  async _handleRequest(req, res) {
    if (!this._checkAuth(req)) {
      this._send(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }
    const url = (req.url || '/').split('?')[0];
    try {
      if (req.method === 'GET' && url === '/health') {
        const health = await this.getHealth();
        this._send(res, 200, { ok: true, pid: process.pid, port: this.port, ...health });
        return;
      }
      if (req.method === 'POST' && url === '/action') {
        const body = await this._readJson(req);
        const action = String(body.action || '');
        const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
        if (!action) {
          this._send(res, 400, { ok: false, error: 'missing action' });
          return;
        }
        if (action === 'screenshot') {
          if (payload.focus !== false && this.focusWindow) this.focusWindow();
          const rect = await this.dispatchRenderer('viewport_rect', {});
          const shot = await this.captureViewport(rect, payload);
          this._send(res, 200, { ok: true, result: shot });
          return;
        }
        if ((action === 'open' || action === 'command') && payload.focus !== false && this.focusWindow) {
          this.focusWindow();
        }
        const result = await this.dispatchRenderer(action, payload);
        this._send(res, 200, { ok: true, result });
        return;
      }
      this._send(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      this._send(res, 500, { ok: false, error: err?.message || String(err) });
    }
  }

  async start() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        try { this._send(res, 500, { ok: false, error: err?.message || String(err) }); } catch { }
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = this.server.address();
    this.port = addr && typeof addr === 'object' ? addr.port : 0;
    await fsp.mkdir(path.dirname(this.infoFile), { recursive: true });
    const tmp = this.infoFile + '.tmp';
    const meta = {
      port: this.port,
      token: this.token,
      pid: process.pid,
      home: this.home,
      startedAt: new Date().toISOString(),
    };
    await fsp.writeFile(tmp, JSON.stringify(meta, null, 2), 'utf8');
    await fsp.rename(tmp, this.infoFile);
    this.diagnostic(`live bridge listening on 127.0.0.1:${this.port}`);
  }

  async stop() {
    try {
      if (fs.existsSync(this.infoFile)) {
        const cur = JSON.parse(await fsp.readFile(this.infoFile, 'utf8'));
        if (cur && cur.pid === process.pid) {
          await fsp.unlink(this.infoFile).catch(() => {});
        }
      }
    } catch { }
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => srv.close(() => resolve()));
    }
  }
}

module.exports = { LiveBridge };
