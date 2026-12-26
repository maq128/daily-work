#!/usr/bin/env node
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');

const root = path.resolve(__dirname, '..');
const requireWeb = createRequire(path.join(root, 'web', 'package.json'));
const { _electron: electron } = requireWeb('playwright-core');

async function main() {
  const executablePath = path.join(root, 'release-desktop', 'daily-work-win-x64', 'daily-work.exe');
  if (!fs.existsSync(executablePath)) throw new Error(`请先执行 npm run desktop:build：${executablePath}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-desktop-e2e-'));
  const localAppData = path.join(temp, 'localappdata');
  const env = { ...process.env, LOCALAPPDATA: localAppData };
  delete env.DWQ_PROFILE;
  delete env.DWQ_USER_DIR;
  let app;
  try {
    app = await electron.launch({ executablePath, env, timeout: 30000 });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.getByRole('heading', { name: '任务清单' }).waitFor({ timeout: 30000 });
    assert.equal(await page.getByRole('button', { name: '配置' }).isVisible(), true);

    await page.getByRole('button', { name: '导出数据' }).click();
    const dialog = page.getByRole('dialog', { name: '连接配置' });
    await dialog.waitFor({ timeout: 10000 });
    assert.match(await page.getByRole('alert').textContent(), /钉钉身份 DWQ_PROFILE/);
    await dialog.getByLabel('钉钉身份（DWQ_PROFILE）').fill('desktop-e2e-corp:desktop-e2e-user');
    await dialog.getByLabel('dws 超时（秒）').fill('30');
    await dialog.getByRole('button', { name: '保存配置' }).click();
    await dialog.waitFor({ state: 'detached' });

    const userRoot = path.join(localAppData, 'daily-work');
    const saved = fs.readFileSync(path.join(userRoot, 'config.env'), 'utf8');
    assert.match(saved, /DWQ_PROFILE=desktop-e2e-corp:desktop-e2e-user/);
    assert.match(saved, /DWQ_TIMEOUT=30/);
    const runtime = await page.evaluate(() => window.dailyWorkDesktop.getConfig());
    assert.equal(runtime.ok, true);
    assert.equal(runtime.config.profile, 'desktop-e2e-corp:desktop-e2e-user');
    assert.equal(runtime.config.timeoutSec, 30);
    assert.match(await page.getByRole('status').textContent(), /桌面配置已保存并立即生效/);
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  process.stdout.write('desktop e2e passed\n');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
