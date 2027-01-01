'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { resolveUserRoot } = require('../desktop/paths.cjs');
const windowState = require('../desktop/window-state.cjs');
const configFile = require('../desktop/config-file.cjs');

test('桌面用户目录优先使用显式覆盖，其次使用 LOCALAPPDATA', () => {
  assert.equal(
    resolveUserRoot({ DWQ_USER_DIR: 'D:/portable-data', USERPROFILE: 'C:/Users/test' }, 'C:/Users/test'),
    path.resolve('D:/portable-data')
  );
  assert.equal(
    resolveUserRoot({ USERPROFILE: 'C:/Users/test', LOCALAPPDATA: 'C:/Users/other/AppData/Local' }, 'C:/Users/other'),
    path.join(path.resolve('C:/Users/other/AppData/Local'), 'daily-work')
  );
});

test('窗口状态保留副屏位置和最大化状态，副屏移除后收回可见区域', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const secondary = { x: 1920, y: 0, width: 2560, height: 1400 };
  const saved = { x: 2200, y: 120, width: 1200, height: 800, isMaximized: true };
  assert.deepEqual(windowState.normalize(saved, [primary, secondary]), {
    x: 2200, y: 120, width: 1200, height: 800, isMaximized: true,
  });
  const disconnected = windowState.normalize(saved, [primary]);
  assert.equal(disconnected.isMaximized, true);
  assert.ok(disconnected.x >= primary.x && disconnected.x + disconnected.width <= primary.x + primary.width);
  assert.ok(disconnected.y >= primary.y && disconnected.y + disconnected.height <= primary.y + primary.height);
});

test('桌面连接配置可读取校验并原子更新', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-desktop-config-'));
  const file = path.join(dir, 'config.env');
  try {
    fs.writeFileSync(file, '# 保留注释\nUSER_TZ=Asia/Shanghai\nDWQ_PROFILE=\nDWQ_DWS_BIN=legacy-dws\nDWQ_TIMEOUT=45\n', 'utf8');
    assert.deepEqual(configFile.readConfig(file), {
      profile: '', timeoutSec: 45, theme: 'system', configFile: file,
    });
    const saved = configFile.saveConfig(file, {
      profile: 'corp-1:user-1', timeoutSec: 60, theme: 'dark',
    });
    assert.equal(saved.profile, 'corp-1:user-1');
    assert.equal(saved.timeoutSec, 60);
    assert.equal(saved.theme, 'dark');
    assert.match(fs.readFileSync(file, 'utf8'), /# 保留注释/);
    assert.match(fs.readFileSync(file, 'utf8'), /USER_TZ=Asia\/Shanghai/);
    assert.match(fs.readFileSync(file, 'utf8'), /DWQ_DWS_BIN=legacy-dws/);
    assert.match(fs.readFileSync(file, 'utf8'), /DWQ_THEME=dark/);
    assert.throws(
      () => configFile.saveConfig(file, { profile: 'bad profile', timeoutSec: 45 }),
      /corpId:userId/
    );
    assert.throws(
      () => configFile.saveConfig(file, { profile: 'corp:user', timeoutSec: 0 }),
      /1 到 600/
    );
    assert.throws(
      () => configFile.saveConfig(file, { profile: 'corp:user', timeoutSec: 45, theme: 'blue' }),
      /light、dark 或 system/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
