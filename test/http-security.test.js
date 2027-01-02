'use strict';
process.env.USER_TZ = 'UTC';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-http-'));
Object.assign(process.env, {
  DATA_DIR: tmp, HOST: '127.0.0.1', PORT: '0', USER_TZ: 'UTC',
  DWQ_DWS_BIN: 'definitely-not-a-real-dws-binary', DWQ_PROFILE: '',
});

const dbm = require('../src/db');
const { start } = require('../src/server');
const ROOT = path.resolve(__dirname, '..');

function raw(port, method, requestPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: requestPath, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('本机 HTTP 边界、CSRF、移除推送端点和脱敏 doctor', async () => {
  const srv = start();
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
  const port = srv.address().port;
  try {
    assert.equal(dbm.db().driver, process.env.DWQ_DRIVER === 'node' ? 'node:sqlite' : 'better-sqlite3');
    const base = `http://127.0.0.1:${port}`;
    const noCsrf = await fetch(base + '/api/workday/open', { method: 'POST' });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error, 'CSRF_REQUIRED');

    const opened = await fetch(base + '/api/workday/open', { method: 'POST', headers: { 'x-dwq-request': '1' } });
    assert.equal(opened.status, 200);

    const ingest = await fetch(base + '/api/ingest', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dwq-request': '1' },
      body: JSON.stringify({ favorites: [] }),
    });
    assert.equal(ingest.status, 404, 'Runner 推送入口应已移除');

    const crossOrigin = await raw(port, 'POST', '/api/workday/open', {
      Host: `127.0.0.1:${port}`, Origin: 'https://evil.example', 'x-dwq-request': '1',
    });
    assert.equal(crossOrigin.status, 403);
    assert.match(crossOrigin.text, /ORIGIN_NOT_ALLOWED/);

    const badHost = await raw(port, 'GET', '/healthz', { Host: 'evil.example' });
    assert.equal(badHost.status, 403);
    assert.match(badHost.text, /HOST_NOT_ALLOWED/);

    const goCross = await raw(port, 'GET', '/handoff/dingtalk/not-found', {
      Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site',
    });
    assert.equal(goCross.status, 403);
    assert.match(goCross.text, /CROSS_SITE_REQUEST/);

    const doctor = await fetch(base + '/api/doctor').then((r) => r.json());
    assert.equal(doctor.db.ok, true);
    assert.ok(Array.isArray(doctor.providers));
    assert.equal(JSON.stringify(doctor).includes('corp-sync-test'), false);
    assert.equal('ingestKey' in doctor.config, false);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    dbm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('非回环监听在配置阶段直接拒绝', () => {
  const r = spawnSync(process.execPath, ['-e', "require('./src/config')"], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOST: '0.0.0.0' },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SECURITY_REFUSAL/);
});
