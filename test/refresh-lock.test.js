'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { makeStub, cleanup, favoritesPayload } = require('../testtools/stub');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-refresh-lock-'));
const stub = makeStub();
Object.assign(process.env, {
  DATA_DIR: tmp, HOST: '127.0.0.1', PORT: '0', USER_TZ: 'UTC',
  DWQ_DWS_BIN: stub.bin, STUB_FAVORITES: favoritesPayload(), STUB_DELAY_MS: '250',
});

const dbm = require('../src/db');
const { start } = require('../src/server');

test('并发刷新只允许一个采集任务执行', async () => {
  const srv = start();
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));
  const url = `http://127.0.0.1:${srv.address().port}/api/queue/refresh`;
  const call = () => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dwq-request': '1' }, body: '{}',
  });
  try {
    const responses = await Promise.all([call(), call()]);
    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    const busy = await responses.find((r) => r.status === 409).json();
    assert.equal(busy.error, 'REFRESH_IN_PROGRESS');

    const base = `http://127.0.0.1:${srv.address().port}`;
    const go = await fetch(`${base}/go/${encodeURIComponent('msgStub==')}`, { redirect: 'manual' });
    assert.equal(go.status, 302);
    assert.equal(go.headers.get('location'), 'https://qr.dingtalk.com/action/joingroup?code=stub');
    assert.equal(go.headers.get('cache-control'), 'no-store');
    assert.equal(go.headers.get('referrer-policy'), 'no-referrer');
    const audits = dbm.db().prepare('SELECT actor, outcome FROM go_audit ORDER BY at').all();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor, 'local');
    assert.equal(audits[0].outcome, 'redirect');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    dbm.close();
    cleanup(stub);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
