import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const { makeStub, cleanup, favoritesPayload } = require(path.join(root, 'testtools', 'stub.js'));

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const hit = candidates.find((candidate) => fs.existsSync(candidate));
  if (!hit) throw new Error('未找到 Chrome/Edge；可通过 CHROME_PATH 指定浏览器可执行文件');
  return hit;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const channels = (color.match(/\d+/g) || []).slice(0, 3).map(Number).map((value) => {
      const normalized = value / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const foregroundLuminance = luminance(foreground);
  const backgroundLuminance = luminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

async function waitForHealth(base, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`后端提前退出：${child.exitCode}`);
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch {
      // 服务尚未开始监听
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('等待后端启动超时');
}

async function waitForPref(base, predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await fetch(`${base}/api/prefs`).then((response) => response.json());
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`布局偏好未按预期保存：${JSON.stringify(last)}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const result = await page.evaluate(() => ({
    viewport: window.innerWidth,
    htmlOverflow: document.documentElement.scrollWidth - window.innerWidth,
    bodyOverflow: document.body.scrollWidth - window.innerWidth,
    panelOverflow: Array.from(document.querySelectorAll('.panel')).map((panel) => (
      Math.ceil(panel.getBoundingClientRect().right - window.innerWidth)
    )),
  }));
  assert.ok(result.htmlOverflow <= 1, `${label}: html 横向溢出 ${JSON.stringify(result)}`);
  assert.ok(result.bodyOverflow <= 1, `${label}: body 横向溢出 ${JSON.stringify(result)}`);
  assert.ok(result.panelOverflow.every((value) => value <= 1), `${label}: 面板超出窗口 ${JSON.stringify(result)}`);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-e2e-data-'));
const stub = makeStub();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let server;
let browser;
const serverLogs = [];

try {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      DWQ_BACKUP_DIR: path.join(dataDir, 'backups'),
      PORT: String(port),
      HOST: '127.0.0.1',
      USER_TZ: 'UTC',
      DWQ_PROFILE: 'e2e-corp:e2e-user',
      DWQ_DWS_BIN: stub.bin,
      STUB_FAVORITES: favoritesPayload(),
      STUB_MGET: JSON.stringify({
        success: true,
        result: {
          complete: true,
          messages: [{
            openMessageId: 'msgStub==',
            openConversationId: 'cidStub==',
            senderName: '成员丙',
            msgTime: '2026-12-20T09:00:00+08:00',
            msgType: 'image',
            text: null,
            resourceRefs: [{ resourceId: 'media-e2e', type: 'mediaId' }],
          }],
          failures: [],
          notFoundMessageIds: [],
        },
      }),
      STUB_MEDIA_ID: 'media-e2e',
      STUB_MEDIA_NAME: 'photo.svg',
      STUB_MEDIA_CONTENT: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#2a8278"/><circle cx="80" cy="50" r="24" fill="#ffffff"/></svg>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => serverLogs.push(String(chunk)));
  server.stderr.on('data', (chunk) => serverLogs.push(String(chunk)));
  await waitForHealth(base, server);

  browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: '任务清单' }).waitFor();
  assert.equal(await page.locator('.task-panel .panel-heading .eyebrow').count(), 0);
  assert.equal(await page.locator('.workday-panel .panel-heading .eyebrow').count(), 0);
  const topbar = page.locator('.topbar');
  assert.equal(await topbar.getByRole('button', { name: /刷新/ }).count(), 0);
  assert.equal(await topbar.getByText(/待归类/).count(), 0);
  const syncButton = topbar.getByRole('button', { name: '同步钉钉收藏' });
  const newTaskButton = topbar.getByRole('button', { name: '新建任务' });
  assert.equal(await topbar.getByRole('button', { name: /导出|导入/ }).count(), 0);
  assert.equal(await topbar.getByRole('button', { name: '配置' }).count(), 0);
  const syncStyle = await syncButton.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
  const syncRgb = syncStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(syncRgb[2] > syncRgb[0] && syncRgb[2] > syncRgb[1]);
  assert.equal(syncStyle.borderColor, 'rgb(59, 151, 238)');
  const queueTray = page.locator('.queue-tray');
  const queueTrayStyle = await queueTray.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
  const queueBackgroundRgb = queueTrayStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(queueBackgroundRgb[2] > queueBackgroundRgb[0] && queueBackgroundRgb[2] > queueBackgroundRgb[1]);
  assert.equal(queueTrayStyle.borderColor, 'rgb(195, 221, 248)');
  const syncBox = await syncButton.boundingBox();
  const newTaskBox = await newTaskButton.boundingBox();
  assert.ok(syncBox && newTaskBox && newTaskBox.x < syncBox.x);
  assert.equal(await newTaskButton.locator('.new-task-plus').count(), 1);
  const newTaskButtonStyle = await newTaskButton.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
  await newTaskButton.click();
  const manualForm = page.getByRole('form', { name: '新建任务' });
  await manualForm.waitFor();
  assert.equal(await page.locator('.task-panel .manual-task-form').count(), 1);
  const manualFormStyle = await manualForm.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
  assert.equal(manualFormStyle.backgroundColor, newTaskButtonStyle.backgroundColor);
  assert.equal(manualFormStyle.borderColor, newTaskButtonStyle.borderColor);
  await manualForm.getByRole('button', { name: '取消' }).click();
  await manualForm.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '开工', exact: true }).waitFor();
  for (const width of [1440, 1200, 1024, 900, 800, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await assertNoHorizontalOverflow(page, `初始布局 ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 980 });

  await page.getByRole('button', { name: '开工', exact: true }).click();
  await page.getByText('今日已开工').waitFor();

  const workdayPanel = page.getByLabel('每日任务情况');
  const todayDrawerHeader = workdayPanel.locator('.day-header').first();
  const drawerShell = workdayPanel.locator('.day-body-shell').first();
  await drawerShell.waitFor();
  const drawerTransition = await drawerShell.evaluate((element) => {
    const style = getComputedStyle(element);
    return { property: style.transitionProperty, duration: style.transitionDuration };
  });
  assert.match(drawerTransition.property, /grid-template-rows/);
  assert.match(drawerTransition.duration, /0\.22s/);
  await todayDrawerHeader.click();
  await page.waitForTimeout(60);
  assert.equal(await drawerShell.count(), 1);
  await drawerShell.waitFor({ state: 'detached', timeout: 2000 });
  await todayDrawerHeader.click();
  await workdayPanel.locator('.day-body-shell.open').waitFor();

  await page.getByRole('button', { name: '同步钉钉收藏' }).click();
  await page.getByText('stub demo-stub-marker 待办内容').first().waitFor();
  const queueHeading = page.locator('.queue-heading');
  assert.equal(await queueHeading.locator('.eyebrow').count(), 0);
  assert.equal(await queueHeading.getByRole('heading', { name: '待归类钉钉收藏' }).textContent(), '待归类钉钉收藏');
  const queueHeadingStyle = await queueHeading.evaluate((element) => {
    const heading = element.querySelector('h2');
    return {
      headingSize: heading ? getComputedStyle(heading).fontSize : '',
    };
  });
  assert.equal(queueHeadingStyle.headingSize, '14px');
  const queueActions = page.locator('.queue-item .queue-actions').first();
  await queueActions.getByRole('button', { name: '转为任务' }).hover();
  const queueTooltip = queueActions.locator('.button-tooltip').first();
  await queueTooltip.waitFor({ state: 'visible' });
  assert.match(await queueTooltip.textContent(), /钉钉收藏/);
  assert.match(await queueTooltip.textContent(), /\n/);
  assert.equal(await page.locator('.status-tooltip, .hover-tooltip, .action-tooltip').count(), 0);
  assert.equal(await page.locator('button[title]').count(), 0);
  const returnGroupButton = queueActions.getByRole('button', { name: '回原群' });
  const returnGroupTooltip = returnGroupButton.locator('xpath=..').locator('.button-tooltip');
  await returnGroupButton.hover();
  await returnGroupTooltip.waitFor({ state: 'visible' });
  assert.match(await returnGroupTooltip.textContent(), /；\n不修改钉钉收藏状态/);
  const returnGroupTipBox = await returnGroupTooltip.boundingBox();
  const taskPanelBox = await page.locator('.task-panel').boundingBox();
  assert.ok(returnGroupTipBox && taskPanelBox);
  assert.ok(returnGroupTipBox.width < 220);
  assert.ok(returnGroupTipBox.x >= taskPanelBox.x);
  await page.mouse.move(1, 1);
  await queueTooltip.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '转为任务' }).click();
  const convertForm = page.getByRole('form', { name: '转为任务' });
  assert.deepEqual(
    await convertForm.locator('.convert-actions button').allTextContents(),
    ['创建待处理任务', '排入今天', '取消'],
  );
  assert.equal(await convertForm.getByRole('checkbox', { name: '同时排入今天' }).count(), 0);
  const removeFavorite = convertForm.getByRole('checkbox', { name: '移除钉钉收藏' });
  assert.equal(await removeFavorite.isChecked(), true);
  const convertActions = convertForm.locator('.convert-actions');
  for (const name of ['排入今天', '取消']) {
    const actionButton = convertActions.getByRole('button', { name });
    const actionTooltip = actionButton.locator('xpath=..').locator('.button-tooltip');
    await actionButton.hover();
    await actionTooltip.waitFor({ state: 'visible' });
    const actionBox = await actionButton.boundingBox();
    const tooltipBox = await actionTooltip.boundingBox();
    assert.ok(actionBox && tooltipBox);
    assert.ok(Math.abs(tooltipBox.x - actionBox.x) <= 1);
  }
  await page.mouse.move(1, 1);
  await page.getByLabel('任务标题').fill('E2E 任务');
  await convertForm.getByRole('button', { name: '创建待处理任务' }).click();
  const detail = page.getByLabel('任务详情');
  const titleInput = detail.getByLabel('任务标题');
  await titleInput.waitFor();
  assert.deepEqual(await detail.locator('.section-sort-arrow').allTextContents(), ['↓', '↓']);
  assert.deepEqual(
    await detail.locator('.section-sort-arrow').evaluateAll((arrows) => arrows.map((arrow) => arrow.getAttribute('title'))),
    ['按时间倒序', '按时间倒序'],
  );
  const arrowStyle = await detail.locator('.section-sort-arrow').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, fontSize: style.fontSize, fontWeight: style.fontWeight, transform: style.transform };
  });
  assert.equal(arrowStyle.color, 'rgb(47, 59, 70)');
  assert.equal(arrowStyle.fontSize, '14px');
  assert.equal(arrowStyle.fontWeight, '800');
  assert.match(arrowStyle.transform, /^matrix\(1\.25/);
  assert.equal(await titleInput.inputValue(), 'E2E 任务');
  assert.equal(await page.locator('.task-panel .focus-badge').count(), 0);
  assert.equal(await detail.locator('.message-keyword').count(), 0);

  await detail.getByRole('button', { name: '添加标签' }).click();
  let tagEditor = detail.getByRole('group', { name: '编辑任务标签' });
  const newTagInput = tagEditor.getByLabel('新增标签');
  await newTagInput.fill('前端');
  await newTagInput.press('Enter');
  await newTagInput.fill('紧急');
  await newTagInput.press('Enter');
  await tagEditor.getByRole('button', { name: '保存' }).click();
  await tagEditor.waitFor({ state: 'detached' });
  assert.deepEqual(await detail.locator('.task-tag-display .task-tag').allTextContents(), ['前端', '紧急']);
  assert.deepEqual(await page.locator('.task-panel .task-card .task-tag').allTextContents(), ['前端', '紧急']);
  assert.equal(await detail.locator('.task-tag-display .task-tag').first().evaluate((element) => getComputedStyle(element).borderRadius), '5px');
  assert.equal(await page.locator('.task-panel .task-card .task-tag').first().evaluate((element) => getComputedStyle(element).borderRadius), '5px');
  assert.match(
    await detail.locator('.task-tag-display .task-tag').first().evaluate((element) => getComputedStyle(element).boxShadow),
    / 2px 2px 3px/,
  );

  await detail.locator('.task-tag-display').getByRole('button', { name: '前端' }).click();
  tagEditor = detail.getByRole('group', { name: '编辑任务标签' });
  await tagEditor.getByRole('button', { name: '删除标签 前端' }).click();
  const persistedDeleteDialog = page.getByRole('dialog', { name: '删除标签？' });
  await persistedDeleteDialog.waitFor();
  await persistedDeleteDialog.getByRole('button', { name: '取消' }).click();
  await persistedDeleteDialog.waitFor({ state: 'detached' });

  const unsavedInput = tagEditor.getByLabel('新增标签');
  await unsavedInput.fill('临时');
  await unsavedInput.press('Enter');
  await page.waitForTimeout(150);
  const persistedChipStyle = await tagEditor.locator('.tag-editor-chip').nth(0).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderStyle: style.borderTopStyle,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
    };
  });
  const unsavedChip = tagEditor.locator('.tag-editor-chip.unsaved');
  const unsavedChipStyle = await unsavedChip.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, backgroundColor: style.backgroundColor, borderStyle: style.borderTopStyle };
  });
  const persistedRgb = persistedChipStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  const unsavedRgb = unsavedChipStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  assert.equal(persistedChipStyle.borderStyle, 'solid');
  assert.equal(persistedChipStyle.borderRadius, '5px');
  assert.match(persistedChipStyle.boxShadow, / 2px 2px 3px/);
  assert.equal(unsavedChipStyle.borderStyle, 'dashed');
  assert.ok(unsavedRgb.every((channel, index) => channel >= persistedRgb[index]));
  assert.ok(unsavedRgb.some((channel, index) => channel > persistedRgb[index]));
  assert.ok(contrastRatio(unsavedChipStyle.color, unsavedChipStyle.backgroundColor) >= 4.5);

  await tagEditor.getByRole('button', { name: '临时', exact: true }).click();
  await page.waitForTimeout(150);
  const unsavedUnselectedStyle = await unsavedChip.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderTopColor, borderStyle: style.borderTopStyle };
  });
  assert.equal(unsavedUnselectedStyle.borderStyle, 'dashed');
  assert.ok(contrastRatio(unsavedUnselectedStyle.borderColor, unsavedUnselectedStyle.backgroundColor) >= 3);
  await tagEditor.getByRole('button', { name: '临时', exact: true }).click();

  const deleteTemporary = tagEditor.getByRole('button', { name: '删除标签 临时' });
  const deleteIdleStyle = await deleteTemporary.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      display: style.display,
      alignItems: style.alignItems,
      justifyContent: style.justifyContent,
      padding: style.padding,
    };
  });
  await deleteTemporary.hover();
  await page.waitForTimeout(150);
  const deleteHoverStyle = await deleteTemporary.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  assert.notEqual(deleteHoverStyle.backgroundColor, deleteIdleStyle.backgroundColor);
  assert.notEqual(deleteHoverStyle.color, deleteIdleStyle.color);
  assert.equal(deleteIdleStyle.display, 'flex');
  assert.equal(deleteIdleStyle.alignItems, 'center');
  assert.equal(deleteIdleStyle.justifyContent, 'center');
  assert.equal(deleteIdleStyle.padding, '0px');
  await deleteTemporary.click();
  assert.equal(await page.getByRole('dialog', { name: '删除标签？' }).count(), 0);
  await page.waitForFunction(() => !document.querySelector('.tag-editor-chip.unsaved'));
  const editorTags = tagEditor.locator('.tag-editor-chip');
  const draggedTag = editorTags.nth(1);
  assert.equal(await draggedTag.evaluate((element) => getComputedStyle(element).cursor), 'pointer');
  assert.equal(await draggedTag.getAttribute('draggable'), null);
  const draggedBox = await draggedTag.boundingBox();
  const targetBox = await editorTags.nth(0).boundingBox();
  assert.ok(draggedBox && targetBox);
  const dragY = draggedBox.y + draggedBox.height / 2;
  await page.mouse.move(draggedBox.x + draggedBox.width / 2, dragY);
  await page.mouse.down();
  await page.mouse.move(draggedBox.x + draggedBox.width / 2 - 6, dragY, { steps: 2 });
  await page.waitForFunction(() => Boolean(document.querySelector('.tag-editor-chip.dragging')));
  const dragPreview = page.locator('.tag-drag-preview');
  await dragPreview.waitFor();
  assert.equal(await dragPreview.textContent(), '紧急');
  const previewStyle = await dragPreview.evaluate((element) => {
    const style = getComputedStyle(element);
    return { position: style.position, boxShadow: style.boxShadow, borderRadius: style.borderRadius };
  });
  assert.equal(previewStyle.position, 'fixed');
  assert.equal(previewStyle.borderRadius, '5px');
  assert.notEqual(previewStyle.boxShadow, 'none');
  assert.equal(await page.locator('.tag-editor-chip.dragging').evaluate((element) => getComputedStyle(element).cursor), 'grabbing');
  await page.mouse.move(targetBox.x + 2, dragY, { steps: 5 });
  await page.waitForFunction(() => (
    document.querySelectorAll('.tag-editor-toggle')[0]?.textContent === '紧急'
  ));
  assert.deepEqual(await tagEditor.locator('.tag-editor-toggle').allTextContents(), ['紧急', '前端']);
  const previewBox = await dragPreview.boundingBox();
  assert.ok(previewBox);
  assert.ok(previewBox.x <= targetBox.x + 2 && previewBox.x + previewBox.width >= targetBox.x + 2);
  assert.ok(previewBox.y <= dragY && previewBox.y + previewBox.height >= dragY);
  await page.mouse.up();
  await page.waitForFunction(() => (
    !document.querySelector('.tag-editor-chip.dragging')
    && !document.body.classList.contains('tag-dragging')
    && !document.querySelector('.tag-drag-preview')
  ));
  for (const pressed of await tagEditor.locator('.tag-editor-toggle').evaluateAll(
    (buttons) => buttons.map((button) => button.getAttribute('aria-pressed')),
  )) assert.equal(pressed, 'true');
  await tagEditor.getByRole('button', { name: '保存' }).click();
  await tagEditor.waitFor({ state: 'detached' });
  assert.deepEqual(await detail.locator('.task-tag-display .task-tag').allTextContents(), ['紧急', '前端']);
  assert.deepEqual(await page.locator('.task-panel .task-card .task-tag').allTextContents(), ['紧急', '前端']);

  const taskPanel = page.locator('.task-panel');
  const searchInput = taskPanel.getByLabel('对任务进行文字筛选');
  assert.equal(await searchInput.getAttribute('placeholder'), '对任务进行文字筛选（匹配标题、备注和消息快照）');
  const sortSelect = taskPanel.getByLabel('任务排序');
  const statusTabs = taskPanel.getByRole('tablist', { name: '任务状态' });
  const tagFilterToggle = taskPanel.getByRole('button', { name: '按标签筛选' });
  const toggleBox = await tagFilterToggle.boundingBox();
  const searchBox = await searchInput.boundingBox();
  const sortBox = await sortSelect.boundingBox();
  const tabsBox = await statusTabs.boundingBox();
  assert.ok(toggleBox && searchBox && sortBox && tabsBox);
  assert.ok(toggleBox.x < searchBox.x && searchBox.x < sortBox.x);
  assert.ok(searchBox.y + searchBox.height <= tabsBox.y);
  assert.ok(sortBox.y + sortBox.height <= tabsBox.y);
  const tagTooltip = tagFilterToggle.locator('xpath=..').locator('.button-tooltip');
  await tagFilterToggle.focus();
  assert.equal(await tagTooltip.isVisible(), false);
  await tagFilterToggle.hover();
  await tagTooltip.waitFor({ state: 'visible' });
  assert.match(await tagTooltip.textContent(), /按住 Ctrl 点击可多选/);
  const tagTooltipBox = await tagTooltip.boundingBox();
  assert.ok(tagTooltipBox && tagTooltipBox.x >= 0 && tagTooltipBox.x + tagTooltipBox.width <= 1440);
  const tagTooltipLayout = await tagTooltip.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return {
      lines: new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top))).size,
      width: element.getBoundingClientRect().width,
    };
  });
  assert.equal(tagTooltipLayout.lines, 3);
  assert.ok(tagTooltipLayout.width > 260);
  await tagFilterToggle.click();
  await tagTooltip.waitFor({ state: 'hidden' });
  const tagFilterList = taskPanel.getByRole('group', { name: '按标签筛选' });
  assert.deepEqual(await tagFilterList.getByRole('button').allTextContents(), ['紧急', '前端']);
  const urgentFilter = tagFilterList.getByRole('button', { name: '紧急' });
  const frontendFilter = tagFilterList.getByRole('button', { name: '前端' });
  await urgentFilter.click();
  assert.equal(await urgentFilter.getAttribute('aria-pressed'), 'true');
  assert.equal(await urgentFilter.evaluate((element) => getComputedStyle(element).cursor), 'pointer');
  await page.keyboard.down('Control');
  const addBadge = page.locator('.tag-filter-add-badge');
  await addBadge.waitFor();
  const badgeBeforeMove = await addBadge.boundingBox();
  const badgeShape = await addBadge.evaluate((element) => {
    const style = getComputedStyle(element);
    const horizontal = getComputedStyle(element, '::before');
    const vertical = getComputedStyle(element, '::after');
    return {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      plusColor: horizontal.backgroundColor,
      pointerEvents: style.pointerEvents,
      transform: style.transform,
      width: style.width,
      height: style.height,
      horizontalWidth: horizontal.width,
      horizontalHeight: horizontal.height,
      verticalWidth: vertical.width,
      verticalHeight: vertical.height,
    };
  });
  assert.deepEqual(badgeShape, {
    backgroundColor: 'rgb(255, 255, 255)',
    borderColor: 'rgb(31, 36, 41)',
    plusColor: 'rgb(31, 36, 41)',
    pointerEvents: 'none',
    transform: 'matrix(1, 0, 0, 1, 9, 24)',
    width: '14px',
    height: '14px',
    horizontalWidth: '8px',
    horizontalHeight: '2px',
    verticalWidth: '2px',
    verticalHeight: '8px',
  });
  assert.equal(await urgentFilter.evaluate((element) => getComputedStyle(element).cursor), 'pointer');
  await frontendFilter.click();
  await page.waitForFunction(() => Boolean(document.querySelector('.tag-filter-add-badge')));
  const badgeAfterMove = await addBadge.boundingBox();
  assert.ok(badgeBeforeMove && badgeAfterMove && badgeAfterMove.x > badgeBeforeMove.x);
  await page.keyboard.up('Control');
  await addBadge.waitFor({ state: 'detached' });
  assert.equal(await frontendFilter.evaluate((element) => getComputedStyle(element).cursor), 'pointer');
  assert.equal(await urgentFilter.getAttribute('aria-pressed'), 'true');
  assert.equal(await frontendFilter.getAttribute('aria-pressed'), 'true');
  const filteredCountStyle = await page.locator('.status-tab .tab-count-filtered').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, fontWeight: style.fontWeight };
  });
  const totalCountStyle = await page.locator('.status-tab .tab-count-total').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, fontWeight: style.fontWeight };
  });
  assert.equal(filteredCountStyle.color, 'rgb(29, 39, 51)');
  assert.equal(filteredCountStyle.fontWeight, '800');
  assert.notEqual(filteredCountStyle.color, totalCountStyle.color);
  assert.ok(Number(filteredCountStyle.fontWeight) > Number(totalCountStyle.fontWeight));
  await searchInput.fill('绝对不存在的筛选词');
  await taskPanel.getByText('当前筛选条件下没有匹配项。').waitFor();
  await page.waitForFunction(() => (
    Array.from(document.querySelectorAll('.status-tab .tab-count')).map((node) => node.textContent).join(',')
      === '0/1,0/0,0/0,0/0'
  ));
  await searchInput.fill('');
  await page.locator('.task-panel .task-card').waitFor();
  await page.waitForFunction(() => (
    Array.from(document.querySelectorAll('.status-tab .tab-count')).map((node) => node.textContent).join(',')
      === '1/1,0/0,0/0,0/0'
  ));
  for (const width of [900, 800, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await assertNoHorizontalOverflow(page, `标签筛选 ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 980 });
  await tagFilterToggle.click();
  assert.equal(await tagFilterList.count(), 0);
  await page.waitForFunction(() => (
    Array.from(document.querySelectorAll('.status-tab .tab-count')).map((node) => node.textContent).join(',')
      === '1,0,0,0'
  ));
  assert.equal(await page.locator('.status-tab .tab-count-filtered').count(), 0);
  await tagFilterToggle.click();
  assert.equal(await tagFilterList.getByRole('button', { name: '紧急', exact: true }).getAttribute('aria-pressed'), 'false');
  assert.equal(await tagFilterList.getByRole('button', { name: '前端', exact: true }).getAttribute('aria-pressed'), 'false');
  await tagFilterToggle.click();

  const statusGroup = detail.getByRole('radiogroup', { name: '任务状态' });
  assert.deepEqual(await statusGroup.getByRole('radio').allTextContents(), ['待处理', '处理中', '已处理', '搁置']);
  const doingStatus = statusGroup.getByRole('radio', { name: '处理中' });
  const doingTooltip = doingStatus.locator('xpath=..').locator('.button-tooltip');
  await doingStatus.focus();
  assert.equal(await doingTooltip.isVisible(), false);
  await doingStatus.hover();
  await doingTooltip.waitFor({ state: 'visible' });
  assert.match(await doingTooltip.textContent(), /排入今天的工作日/);
  const doingTooltipBox = await doingTooltip.boundingBox();
  assert.ok(doingTooltipBox && doingTooltipBox.x >= 0 && doingTooltipBox.x + doingTooltipBox.width <= 1440);
  const tooltipOverflow = await page.evaluate(() => {
    const detailPanel = document.querySelector('.detail-panel');
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      detail: detailPanel ? detailPanel.scrollWidth - detailPanel.clientWidth : 0,
    };
  });
  assert.ok(tooltipOverflow.page <= 1 && tooltipOverflow.detail <= 1);
  await page.mouse.move(1, 1);
  await doingTooltip.waitFor({ state: 'hidden' });
  assert.equal(await detail.getByText(/收藏转入|收藏已清理|已排入今天/).count(), 0);

  const taskCard = page.locator('.task-panel .task-card').first();
  const taskCardEnter = taskCard.getByRole('button', { name: '排入今天' });
  await taskCardEnter.hover();
  const taskCardTooltip = taskCard.locator('.button-tooltip');
  await taskCardTooltip.waitFor({ state: 'visible' });
  assert.equal(await taskCard.evaluate((element) => getComputedStyle(element).overflow), 'visible');
  const taskCardTooltipBox = await taskCardTooltip.boundingBox();
  assert.ok(taskCardTooltipBox);
  assert.ok(taskCardTooltipBox.x >= taskPanelBox.x);
  assert.ok(taskCardTooltipBox.x + taskCardTooltipBox.width <= taskPanelBox.x + taskPanelBox.width);
  await page.mouse.move(1, 1);
  await taskCardTooltip.waitFor({ state: 'hidden' });
  await taskCard.hover();
  const hoverStyle = await taskCard.evaluate((element) => {
    const style = getComputedStyle(element);
    return { transform: style.transform, borderTopWidth: style.borderTopWidth, borderTopColor: style.borderTopColor };
  });
  assert.equal(hoverStyle.transform, 'none');
  assert.equal(hoverStyle.borderTopWidth, '1px');
  assert.notEqual(hoverStyle.borderTopColor, 'rgba(0, 0, 0, 0)');
  await detail.getByRole('button', { name: '排入今天' }).click();
  await detail.getByRole('button', { name: '排入今天' }).waitFor({ state: 'detached' });
  await page.waitForFunction(() => (
    Array.from(document.querySelectorAll('.status-segment'))
      .find((segment) => segment.textContent === '处理中')
      ?.getAttribute('aria-checked') === 'true'
  ));
  assert.equal(await doingStatus.getAttribute('aria-checked'), 'true');
  assert.equal(await detail.getByText('已排入今天').count(), 0);
  await page.getByLabel('每日任务情况').getByText('E2E 任务').waitFor();
  assert.deepEqual(await page.locator('.workday-panel .day-task .task-tag').allTextContents(), ['紧急', '前端']);

  await titleInput.fill('E2E 任务已更新');
  const titleSaved = page.waitForResponse((response) => (
    response.request().method() === 'PATCH' && response.url().includes('/api/tasks/')
  ));
  await titleInput.press('Tab');
  await titleSaved;
  const noteInput = detail.getByLabel('任务备注');
  await noteInput.fill('浏览器端到端验证');
  const noteSaved = page.waitForResponse((response) => (
    response.request().method() === 'PATCH' && response.url().includes('/api/tasks/')
  ));
  await noteInput.press('Tab');
  await noteSaved;
  assert.equal(await titleInput.inputValue(), 'E2E 任务已更新');
  assert.equal(await noteInput.inputValue(), '浏览器端到端验证');
  for (const width of [1200, 900, 760, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await assertNoHorizontalOverflow(page, `详情布局 ${width}px`);
  }
  await page.setViewportSize({ width: 1440, height: 980 });

  await detail.getByRole('button', { name: '预览图片 1' }).click();
  const lightbox = page.getByRole('dialog', { name: '图片预览' });
  await lightbox.waitFor();
  assert.equal(await lightbox.getByLabel('当前缩放比例').textContent(), '100%');
  await lightbox.getByRole('button', { name: '放大' }).click();
  assert.equal(await lightbox.getByLabel('当前缩放比例').textContent(), '125%');
  const previewImage = lightbox.getByRole('img', { name: '消息附件 1' });
  const imageBox = await previewImage.boundingBox();
  assert.ok(imageBox);
  await page.mouse.move(imageBox.x + imageBox.width / 2, imageBox.y + imageBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(imageBox.x + imageBox.width / 2 + 32, imageBox.y + imageBox.height / 2 + 18, { steps: 4 });
  await page.mouse.up();
  const imageTransform = await previewImage.evaluate((element) => element.style.transform);
  assert.match(imageTransform, /translate\(32px, 18px\)/);
  await lightbox.getByRole('button', { name: '关闭图片预览' }).click();
  await lightbox.waitFor({ state: 'detached' });

  const existingPages = new Set(context.pages());
  const snapshotHandoff = detail.locator('.message-card').getByRole('button', { name: '复制定位词并打开原群' });
  const snapshotTooltip = detail.getByRole('tooltip');
  assert.equal(await snapshotHandoff.count(), 1);
  const snapshotCardStyle = await detail.locator('.message-card').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
  const snapshotCardRgb = snapshotCardStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(snapshotCardRgb[2] > snapshotCardRgb[0] && snapshotCardRgb[2] > snapshotCardRgb[1]);
  assert.equal(snapshotCardStyle.borderColor, 'rgb(200, 224, 248)');
  const handoffIdleStyle = await snapshotHandoff.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  const handoffIdleRgb = handoffIdleStyle.backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(handoffIdleRgb[2] > handoffIdleRgb[0] && handoffIdleRgb[2] > handoffIdleRgb[1]);
  await snapshotHandoff.hover();
  await snapshotTooltip.waitFor({ state: 'visible' });
  const snapshotTooltipStyle = await snapshotTooltip.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, fontSize: style.fontSize };
  });
  assert.equal(snapshotTooltipStyle.color, 'rgb(255, 255, 255)');
  assert.equal(snapshotTooltipStyle.fontSize, '11px');
  assert.match(await snapshotTooltip.textContent(), /\n/);
  const handoffHoverStyle = await snapshotHandoff.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  assert.ok(
    contrastRatio(handoffHoverStyle.color, handoffHoverStyle.backgroundColor) >= 4.5,
    `回跳按钮悬停文字对比度不足：${JSON.stringify(handoffHoverStyle)}`,
  );
  assert.equal(await detail.getByRole('status').count(), 0);
  await page.mouse.move(1, 1);
  await snapshotTooltip.waitFor({ state: 'hidden' });
  await snapshotHandoff.click();
  let popup = null;
  const popupDeadline = Date.now() + 8000;
  while (!popup && Date.now() < popupDeadline) {
    popup = context.pages().find((candidate) => !existingPages.has(candidate)) || null;
    if (!popup) await page.waitForTimeout(100);
  }
  if (!popup) {
    const hint = await snapshotTooltip.textContent().catch(() => '');
    throw new Error(`未打开独立交接窗口：${hint}`);
  }
  await snapshotHandoff.hover();
  await snapshotTooltip.waitFor({ state: 'visible' });
  assert.match(await snapshotTooltip.textContent(), /定位词已复制/);
  assert.equal(await detail.getByRole('status').count(), 0);
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).origin, base, '原应用页面必须保持不动');
  assert.equal(await detail.getByLabel('任务标题').inputValue(), 'E2E 任务已更新');
  assert.ok(popup.url() === 'about:blank' || popup.url().includes('dingtalk.com'), popup.url());
  await popup.waitForEvent('close', { timeout: 12000 });
  assert.equal(popup.isClosed(), true, '交接窗口应在宽限期后自动关闭');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(clipboard, 'stub demo stub marker 待办内容');

  const separator = page.getByRole('separator', { name: /调整工作日/ });
  const box = await separator.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + 120, { steps: 6 });
  await page.mouse.up();
  await waitForPref(base, (prefs) => prefs.splitter?.vRatio > 0.38);
  await separator.dblclick();
  await waitForPref(base, (prefs) => Math.abs(prefs.splitter?.vRatio - 0.34) < 0.01);

  assert.deepEqual(pageErrors, []);
  if (process.env.E2E_SCREENSHOT) {
    await page.screenshot({ path: process.env.E2E_SCREENSHOT, fullPage: true });
  }
  console.log('E2E PASS: 开工 → 同步钉钉收藏 → 转任务 → 标签新增/删除确认/拖拽排序 → 排入今天 → 编辑 → 图片浮层缩放/拖拽/关闭 → 快照回跳按钮 → 交接窗口自动关闭且原页面保留 → 分隔条拖拽与复位');
} catch (error) {
  if (serverLogs.length) console.error(serverLogs.join(''));
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) {
    server.kill();
    await new Promise((resolve) => {
      if (server.exitCode !== null) return resolve();
      const timer = setTimeout(resolve, 3000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  cleanup(stub);
  fs.rmSync(dataDir, { recursive: true, force: true });
}
