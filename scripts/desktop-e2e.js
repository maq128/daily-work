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

async function launch(executablePath, env) {
  const app = await electron.launch({ executablePath, env, timeout: 30000 });
  const page = await app.firstWindow({ timeout: 30000 });
  await page.getByRole('heading', { name: '任务清单' }).waitFor({ timeout: 30000 });
  return { app, page };
}

async function main() {
  const executablePath = path.join(root, 'release-desktop', 'daily-work-win-x64', 'daily-work.exe');
  if (!fs.existsSync(executablePath)) throw new Error(`请先执行 npm run desktop:build：${executablePath}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-desktop-e2e-'));
  const localAppData = path.join(temp, 'localappdata');
  const fakeBin = path.join(temp, 'system-bin');
  const fakeDws = path.join(fakeBin, 'dws.cmd');
  const transferPath = path.join(temp, 'tray-export.dw');
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(fakeDws, '@echo off\r\n', 'utf8');
  const env = {
    ...process.env,
    LOCALAPPDATA: localAppData,
    PATH: `${fakeBin};${process.env.PATH || process.env.Path || ''}`,
  };
  delete env.DWQ_PROFILE;
  delete env.DWQ_USER_DIR;
  delete env.DWQ_DWS_BIN;
  let app;
  try {
    let session = await launch(executablePath, env);
    app = session.app;
    let page = session.page;

    const topbar = page.getByRole('banner');
    assert.equal(await topbar.getByRole('button', { name: /导出|导入/ }).count(), 0);
    assert.equal(await topbar.getByRole('button', { name: '配置' }).count(), 0);
    assert.equal(await page.locator('.app-shell').evaluate((element) => element.classList.contains('desktop-shell')), true);
    const topbarLayout = await page.locator('.topbar').evaluate((element) => {
      const topbarRect = element.getBoundingClientRect();
      const actionsRect = element.querySelector('.topbar-actions').getBoundingClientRect();
      return {
        width: topbarRect.width,
        actionsCenter: actionsRect.left + actionsRect.width / 2,
        expectedCenter: (topbarRect.width - 138) / 2,
        rightReserve: topbarRect.right - actionsRect.right,
      };
    });
    assert.ok(Math.abs(topbarLayout.actionsCenter - topbarLayout.expectedCenter) < 2, JSON.stringify(topbarLayout));
    assert.ok(topbarLayout.rightReserve >= 138, JSON.stringify(topbarLayout));

    const dialog = page.getByRole('dialog', { name: '连接配置' });
    await dialog.waitFor({ timeout: 15000 });
    assert.equal(await dialog.locator('.config-dws-info > code').textContent(), fakeDws);
    assert.match(await dialog.locator('.config-dws-status').textContent(), /已就绪 · 系统安装/);
    assert.equal(await dialog.getByLabel(/DWQ_DWS_BIN/).count(), 0);
    await dialog.getByLabel('钉钉身份（DWQ_PROFILE）').fill('desktop-e2e-corp:desktop-e2e-user');
    await dialog.getByLabel('dws 超时（秒）').fill('30');
    await dialog.getByLabel('界面主题').selectOption('dark');
    await dialog.getByRole('button', { name: '保存配置' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');

    const userRoot = path.join(localAppData, 'daily-work');
    const saved = fs.readFileSync(path.join(userRoot, 'config.env'), 'utf8');
    assert.match(saved, /DWQ_PROFILE=desktop-e2e-corp:desktop-e2e-user/);
    assert.match(saved, /DWQ_TIMEOUT=30/);
    assert.match(saved, /DWQ_THEME=dark/);
    assert.doesNotMatch(saved, /^DWQ_DWS_BIN=/m);
    const runtime = await page.evaluate(() => window.dailyWorkDesktop.getProviderConfig('dingtalk'));
    assert.equal(runtime.ok, true);
    assert.equal(runtime.config.profile, 'desktop-e2e-corp:desktop-e2e-user');
    assert.equal(runtime.config.timeoutSec, 30);
    assert.equal(runtime.config.theme, 'dark');
    assert.equal(runtime.dws.location, fakeDws);
    assert.equal(runtime.dws.status, 'ready');
    assert.match(await page.getByRole('status').textContent(), /桌面配置已保存并立即生效/);
    const theme = await page.evaluate(() => window.dailyWorkDesktop.getTheme());
    assert.equal(theme.ok, true);
    assert.equal(theme.theme, 'dark');
    assert.equal(theme.resolvedTheme, 'dark');

    const handoff = await page.evaluate(() => window.dailyWorkDesktop.openSource('dingtalk', 'desktop-e2e-message'));
    assert.equal(handoff.ok, false);
    assert.ok(['DINGTALK_NOT_INSTALLED', 'HANDOFF_FAILED'].includes(handoff.reason), JSON.stringify(handoff));

    await app.evaluate(({ dialog: electronDialog, BrowserWindow }, targetPath) => {
      electronDialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
      BrowserWindow.getAllWindows()[0].webContents.send('desktop:action', 'export');
    }, transferPath);
    await page.locator('.notice-banner').getByText(/已导出 tray-export\.dw/).waitFor({ timeout: 15000 });
    assert.ok(fs.statSync(transferPath).size > 100);

    await app.evaluate(({ dialog: electronDialog, BrowserWindow }, sourcePath) => {
      electronDialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sourcePath] });
      BrowserWindow.getAllWindows()[0].webContents.send('desktop:action', 'import');
    }, transferPath);
    await page.locator('.notice-banner').getByText(/无需导入/).waitFor({ timeout: 15000 });

    await app.close().catch(() => {});
    app = null;

    session = await launch(executablePath, env);
    app = session.app;
    page = session.page;
    await page.waitForTimeout(600);
    assert.equal(await page.getByRole('dialog', { name: '连接配置' }).count(), 0);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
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
