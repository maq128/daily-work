'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-desktop-runtime-'));
const configFile = path.join(tmp, 'config.env');
fs.writeFileSync(configFile, `DWQ_PROFILE=desktop-test:user\nDWQ_DWS_BIN=dws\n`, 'utf8');
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DWQ_BACKUP_DIR = path.join(tmp, 'backups');
process.env.DWQ_CONFIG_FILE = configFile;
process.env.USER_TZ = 'UTC';
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
delete process.env.DWQ_PROFILE;

const { cfg } = require('../src/config');
const backend = require('../src/server');

test('桌面运行时读取用户配置并以随机回环端口启动和关闭', async () => {
  assert.equal(cfg.profile, 'desktop-test:user');
  const server = backend.start({ port: 0, installSignalHandlers: false });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;
  assert.ok(port > 0);
  const response = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.ok, true);
  assert.equal(health.providers.some((provider) => provider.id === 'dingtalk'), true);
  try {
    await backend.close(server);
    assert.equal(server.listening, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
