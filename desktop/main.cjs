'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
  shell,
} = require('electron');
const { resolveUserRoot } = require('./paths.cjs');
const windowState = require('./window-state.cjs');
const desktopConfig = require('./config-file.cjs');
const dwsInstaller = require('./dws-installer.cjs');
const dingTalkHandoff = require('./handoff.cjs');
const { trayMenuTemplate } = require('./tray-menu.cjs');

const APP_NAME = 'daily-work';
const USER_ROOT = resolveUserRoot(process.env, os.homedir());
const DATA_DIR = path.join(USER_ROOT, 'data');
const BACKUP_DIR = path.join(USER_ROOT, 'backups');
const LOG_DIR = path.join(USER_ROOT, 'logs');
const CONFIG_FILE = path.join(USER_ROOT, 'config.env');
const LOG_FILE = path.join(LOG_DIR, 'desktop.log');
const WINDOW_STATE_FILE = path.join(USER_ROOT, 'window-state.json');
const TITLEBAR_HEIGHT = 58;
const THEME_PALETTE = {
  light: { backgroundColor: '#e9eef2', overlayColor: '#f7f9fb', symbolColor: '#1d2733' },
  dark: { backgroundColor: '#111820', overlayColor: '#17212b', symbolColor: '#e8eef5' },
};

for (const dir of [USER_ROOT, DATA_DIR, BACKUP_DIR, LOG_DIR, path.join(USER_ROOT, 'electron')]) {
  fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(CONFIG_FILE, [
    '# 日常工作记录桌面版配置',
    '# 钉钉组织身份（corpId:userId），来自 dws profile list',
    '# DWQ_PROFILE=',
    '# dws 由应用自动检测；系统未安装时自动安装到数据目录 tools\\dws',
    'DWQ_TIMEOUT=45',
    '# 界面主题：light、dark 或 system',
    'DWQ_THEME=system',
    '',
  ].join('\r\n'), 'utf8');
}

app.setName(APP_NAME);
app.setPath('userData', path.join(USER_ROOT, 'electron'));
try {
  if (typeof app.setAppLogsPath === 'function') app.setAppLogsPath(LOG_DIR);
} catch { /* 日志目录不可用时仍允许启动 */ }

process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.DATA_DIR = DATA_DIR;
process.env.DWQ_BACKUP_DIR = BACKUP_DIR;
process.env.DWQ_CONFIG_FILE = CONFIG_FILE;
process.env.DWQ_DESKTOP = '1';

let mainWindow = null;
let tray = null;
let backendServer = null;
let backendPort = null;
let backendModule = null;
let isQuitting = false;
let quitReady = false;
let stopPromise = null;
let windowStateTimer = null;
let dwsState = null;
let dwsInstallPromise = null;
let themePreference = 'system';

function log(message) {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch { /* 日志失败不影响应用运行 */ }
}

function iconPath(name) {
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'desktop', 'assets', name);
  return fs.existsSync(unpacked) ? unpacked : path.join(__dirname, 'assets', name);
}

function appIcon() {
  const image = nativeImage.createFromPath(iconPath('icon.png'));
  return image.isEmpty() ? undefined : image;
}

function themeState() {
  return {
    theme: themePreference,
    resolvedTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  };
}

function titleBarOverlayOptions(resolvedTheme) {
  const palette = THEME_PALETTE[resolvedTheme];
  return {
    color: palette.overlayColor,
    symbolColor: palette.symbolColor,
    height: TITLEBAR_HEIGHT,
  };
}

function applyWindowTheme() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const state = themeState();
  const palette = THEME_PALETTE[state.resolvedTheme];
  mainWindow.setBackgroundColor(palette.backgroundColor);
  if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
    mainWindow.setTitleBarOverlay(titleBarOverlayOptions(state.resolvedTheme));
  }
}

function sendThemeState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:theme-changed', themeState());
  }
}

function setThemePreference(value) {
  themePreference = ['light', 'dark', 'system'].includes(value) ? value : 'system';
  nativeTheme.themeSource = themePreference;
  applyWindowTheme();
  sendThemeState();
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    windowState.save(WINDOW_STATE_FILE, mainWindow);
  } catch (error) {
    log(`window state save failed: ${error.message || error}`);
  }
}

function scheduleWindowStateSave() {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    saveWindowState();
  }, 250);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  log(`window shown visible=${mainWindow.isVisible()} minimized=${mainWindow.isMinimized()} focused=${mainWindow.isFocused()}`);
}

function messageArg(value) {
  if (Buffer.isBuffer(value)) return value.toString('hex');
  return Number(value || 0).toString(16);
}

function installWindowDiagnostics(win) {
  const state = () => (
    `visible=${win.isVisible()} minimized=${win.isMinimized()} focused=${win.isFocused()}`
  );
  win.on('focus', () => log(`window focus ${state()}`));
  win.on('blur', () => log(`window blur ${state()}`));
  win.on('minimize', () => log(`window minimize ${state()}`));
  win.on('restore', () => log(`window restore ${state()}`));
  win.on('show', () => log(`window show ${state()}`));
  win.on('hide', () => log(`window hide ${state()}`));
  win.on('closed', () => log('window closed'));
  if (process.platform !== 'win32' || typeof win.hookWindowMessage !== 'function') return;
  const messages = [
    [0x0006, 'WM_ACTIVATE'],
    [0x001c, 'WM_ACTIVATEAPP'],
    [0x0021, 'WM_MOUSEACTIVATE'],
    [0x0086, 'WM_NCACTIVATE'],
    [0x00a0, 'WM_NCMOUSEMOVE'],
    [0x00a1, 'WM_NCLBUTTONDOWN'],
    [0x0112, 'WM_SYSCOMMAND'],
    [0x0200, 'WM_MOUSEMOVE'],
    [0x0201, 'WM_LBUTTONDOWN'],
  ];
  let lastMoveLogAt = 0;
  for (const [message, name] of messages) {
    try {
      win.hookWindowMessage(message, (wParam, lParam) => {
        const pointerMove = message === 0x0200 || message === 0x00a0;
        if (pointerMove) {
          if (win.isFocused()) return;
          const now = Date.now();
          if (now - lastMoveLogAt < 1000) return;
          lastMoveLogAt = now;
        }
        log(`window msg ${name} w=${messageArg(wParam)} l=${messageArg(lParam)} ${state()}`);
      });
    } catch (error) {
      log(`window hook ${name} failed: ${error.message || error}`);
    }
  }
}

function createMainWindow(autoOpenConfig = false) {
  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const savedState = windowState.load(WINDOW_STATE_FILE, displays);
  const resolvedTheme = themeState().resolvedTheme;
  const palette = THEME_PALETTE[resolvedTheme];
  mainWindow = new BrowserWindow({
    ...(Number.isFinite(savedState.x) && Number.isFinite(savedState.y)
      ? { x: savedState.x, y: savedState.y }
      : {}),
    width: savedState.width,
    height: savedState.height,
    minWidth: windowState.DEFAULTS.minWidth,
    minHeight: windowState.DEFAULTS.minHeight,
    show: false,
    title: '日常工作记录',
    icon: appIcon(),
    autoHideMenuBar: true,
    backgroundColor: palette.backgroundColor,
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlayOptions(resolvedTheme),
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  const appUrl = `http://127.0.0.1:${backendPort}`;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url, appUrl);
      if (target.origin === appUrl) shell.openExternal(target.href).catch(() => {});
      else if (target.protocol === 'https:' || target.protocol === 'http:') shell.openExternal(target.href).catch(() => {});
    } catch { /* 忽略非法 URL */ }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === appUrl || url.startsWith(`${appUrl}/`)) return;
    event.preventDefault();
    try {
      const target = new URL(url);
      if (target.protocol === 'https:' || target.protocol === 'http:') shell.openExternal(target.href).catch(() => {});
    } catch { /* 忽略非法 URL */ }
  });
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    saveWindowState();
    mainWindow.hide();
    log('window hidden to tray');
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  installWindowDiagnostics(mainWindow);
  mainWindow.on('move', scheduleWindowStateSave);
  mainWindow.on('resize', scheduleWindowStateSave);
  mainWindow.on('maximize', scheduleWindowStateSave);
  mainWindow.on('unmaximize', scheduleWindowStateSave);
  mainWindow.once('ready-to-show', () => {
    if (savedState.isMaximized) mainWindow.maximize();
    showMainWindow();
    if (autoOpenConfig) mainWindow.webContents.send('desktop:action', 'config');
  });
  if (process.argv.includes('--desktop-smoke')) {
    mainWindow.webContents.once('did-finish-load', runDesktopSmoke);
  }
  mainWindow.loadURL(appUrl);
}

function createTray() {
  const trayImage = nativeImage.createFromPath(iconPath('tray.png'));
  tray = new Tray(trayImage.isEmpty() ? appIcon() : trayImage);
  tray.setToolTip('日常工作记录');
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate({
    show: showMainWindow,
    hide: () => { if (mainWindow) mainWindow.hide(); },
    export: () => dispatchDesktopAction('export'),
    import: () => dispatchDesktopAction('import'),
    config: () => dispatchDesktopAction('config'),
    quit: () => { isQuitting = true; app.quit(); },
  })));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
  log('tray created');
}

function dispatchDesktopAction(action) {
  showMainWindow();
  if (!mainWindow || !mainWindow.webContents) return;
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:action', action);
    }
  };
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function trustedRenderer(event) {
  const url = event.senderFrame && event.senderFrame.url;
  return Boolean(backendPort && url && url.startsWith(`http://127.0.0.1:${backendPort}/`));
}

function sendDwsStatus() {
  if (mainWindow && !mainWindow.isDestroyed() && dwsState) {
    mainWindow.webContents.send('desktop:provider-status', { providerId: 'dingtalk', ...dwsState });
  }
}

function applyDwsRuntime() {
  const { cfg } = require('../src/config');
  if (dwsState && dwsState.bin) cfg.dwsBin = dwsState.bin;
  try { require('../src/providers/dingtalk/collector').resetSpawnMode(); } catch { /* 采集器尚未加载 */ }
}

function applyDesktopConfig(config) {
  const { cfg } = require('../src/config');
  cfg.profile = config.profile;
  cfg.dwsTimeoutMs = config.timeoutSec * 1000;
  setThemePreference(config.theme);
  applyDwsRuntime();
  return config;
}

function prepareDesktopRuntime() {
  const config = desktopConfig.readConfig(CONFIG_FILE);
  const detected = dwsInstaller.detectDws({ userRoot: USER_ROOT });
  dwsState = {
    status: detected.found ? 'ready' : 'installing',
    source: detected.source,
    location: detected.location,
    bin: detected.bin,
    version: null,
    error: null,
  };
  applyDesktopConfig(config);
  return { config, needsDwsInstall: !detected.found };
}

function startDwsInstall() {
  if (!dwsState || dwsState.status === 'ready') return Promise.resolve(dwsState);
  if (dwsInstallPromise) return dwsInstallPromise;
  dwsState = { ...dwsState, status: 'installing', error: null };
  sendDwsStatus();
  log(`dws install started target=${dwsState.location}`);
  dwsInstallPromise = dwsInstaller.installManagedDws({
    targetFile: dwsState.location,
    arch: process.arch,
  }).then((result) => {
    dwsState = {
      status: 'ready',
      source: 'managed',
      location: result.location,
      bin: result.location,
      version: result.version,
      error: null,
    };
    applyDwsRuntime();
    log(`dws installed location=${result.location} version=${result.version}`);
    return dwsState;
  }).catch((error) => {
    dwsState = {
      ...dwsState,
      status: 'error',
      error: error && error.message ? error.message : String(error),
    };
    log(`dws install failed: ${dwsState.error}`);
    return dwsState;
  }).finally(() => {
    dwsInstallPromise = null;
    sendDwsStatus();
  });
  return dwsInstallPromise;
}

async function pickDwFile() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入 .dw 同步包',
    properties: ['openFile'],
    filters: [{ name: 'daily-work 同步包', extensions: ['dw'] }],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  const filePath = result.filePaths[0];
  const data = await fs.promises.readFile(filePath);
  return { ok: true, fileName: path.basename(filePath), data: new Uint8Array(data) };
}

async function saveDwFile(payload) {
  const fileName = path.basename(String(payload && payload.fileName || 'daily-work.dw'));
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出同步数据',
    defaultPath: path.join(app.getPath('downloads'), fileName),
    filters: [{ name: 'daily-work 同步包', extensions: ['dw'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  const data = payload && payload.data;
  if (!(data instanceof Uint8Array)) return { ok: false, error: '导出数据格式无效' };
  await fs.promises.writeFile(result.filePath, Buffer.from(data));
  return { ok: true, filePath: result.filePath, fileName: path.basename(result.filePath) };
}

function startBackend() {
  backendModule = require('../src/server');
  backendServer = backendModule.start({ port: 0, installSignalHandlers: false });
  return new Promise((resolve, reject) => {
    const failed = (error) => reject(error);
    backendServer.once('error', failed);
    backendServer.once('listening', () => {
      backendServer.removeListener('error', failed);
      const address = backendServer.address();
      backendPort = address && typeof address === 'object' ? address.port : null;
      if (!backendPort) reject(new Error('本机服务未取得监听端口'));
      else {
        log(`backend listening on 127.0.0.1:${backendPort}`);
        resolve();
      }
    });
  });
}

function stopBackend() {
  if (!stopPromise) {
    stopPromise = Promise.resolve()
      .then(() => backendModule && backendModule.close ? backendModule.close(backendServer) : null)
      .catch(() => null);
  }
  return stopPromise;
}

async function openSource(providerId, externalId, containerId, handoffUrl) {
  log('handoff open requested');
  let result;
  if (providerId === 'dingtalk') {
    result = await dingTalkHandoff.openDingTalkHandoff({
      openMessageId: externalId,
      openConversationId: containerId,
      backendPort,
      electronApp: app,
      shell,
    });
  } else {
    const allowedPrefix = `http://127.0.0.1:${backendPort}/handoff/`;
    if (handoffUrl && handoffUrl.startsWith(allowedPrefix)) {
      try {
        await shell.openExternal(handoffUrl);
        result = { ok: true };
      } catch {
        result = { ok: false, reason: 'HANDOFF_FAILED' };
      }
    } else {
      result = { ok: false, reason: 'HANDOFF_FAILED' };
    }
  }
  log(`handoff open result ok=${Boolean(result && result.ok)} reason=${(result && result.reason) || ''}`);
  return result;
}

function beginShutdown() {
  if (quitReady) return;
  isQuitting = true;
  if (windowStateTimer) {
    clearTimeout(windowStateTimer);
    windowStateTimer = null;
  }
  saveWindowState();
  stopBackend().finally(() => {
    quitReady = true;
    if (tray && !tray.isDestroyed()) tray.destroy();
    log('desktop shutdown');
    app.quit();
  });
}

function runDesktopSmoke() {
  setTimeout(() => {
    try {
      mainWindow.close();
      if (mainWindow.isVisible()) throw new Error('关闭后窗口仍然可见');
      log('smoke hidden ok');
      showMainWindow();
      if (!mainWindow.isVisible()) throw new Error('托盘恢复后窗口未显示');
      log('smoke restored ok');
      isQuitting = true;
      app.quit();
    } catch (error) {
      log(`smoke failed: ${error.message || error}`);
      process.exitCode = 1;
      isQuitting = true;
      quitReady = true;
      app.quit();
    }
  }, 300);
}

function main() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    log('second-instance received');
    showMainWindow();
  });
  ipcMain.handle('provider:handoff', (event, providerId, externalId, containerId, handoffUrl) => {
    if (!trustedRenderer(event)) return { ok: false, reason: 'HANDOFF_FAILED' };
    return openSource(providerId, externalId, containerId, handoffUrl);
  });
  ipcMain.handle('provider:config-get', (event, providerId) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    if (providerId !== 'dingtalk') return { ok: false, error: '当前版本仅配置钉钉来源' };
    return { ok: true, config: { providerId: 'dingtalk', ...desktopConfig.readConfig(CONFIG_FILE) }, dws: { providerId: 'dingtalk', ...dwsState } };
  });
  ipcMain.handle('provider:config-save', (event, providerId, payload) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    if (providerId !== 'dingtalk') return { ok: false, error: '当前版本仅配置钉钉来源' };
    try {
      const saved = desktopConfig.saveConfig(CONFIG_FILE, payload);
      applyDesktopConfig(saved);
      log('desktop config updated');
      return { ok: true, config: { providerId: 'dingtalk', ...saved }, dws: { providerId: 'dingtalk', ...dwsState } };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
  ipcMain.handle('desktop:theme-get', (event) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    return { ok: true, ...themeState() };
  });
  ipcMain.handle('provider:runtime-retry', (event, providerId) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    if (providerId !== 'dingtalk') return { ok: false, error: '当前版本仅支持钉钉运行时' };
    if (dwsState && dwsState.status === 'error') void startDwsInstall();
    return { ok: true, dws: { providerId: 'dingtalk', ...dwsState } };
  });
  ipcMain.handle('desktop:pick-dw', async (event) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    try {
      return await pickDwFile();
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
  ipcMain.handle('desktop:save-dw', async (event, payload) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    try {
      return await saveDwFile(payload);
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
  app.whenReady().then(async () => {
    log(`desktop starting pid=${process.pid} electron=${process.versions.electron} chrome=${process.versions.chrome} userRoot=${USER_ROOT}`);
    const startup = prepareDesktopRuntime();
    try {
      await startBackend();
    } catch (error) {
      dialog.showErrorBox('日常工作记录启动失败', `无法启动本机服务：${error.message || error}`);
      isQuitting = true;
      quitReady = true;
      app.quit();
      return;
    }
    createMainWindow(!startup.config.profile.trim());
    createTray();
    if (startup.needsDwsInstall) void startDwsInstall();
  }).catch((error) => {
    dialog.showErrorBox('日常工作记录启动失败', String(error && error.message || error));
    isQuitting = true;
    quitReady = true;
    app.quit();
  });
  nativeTheme.on('updated', () => {
    applyWindowTheme();
    sendThemeState();
  });
  app.on('before-quit', (event) => {
    if (quitReady) return;
    event.preventDefault();
    beginShutdown();
  });
  app.on('window-all-closed', () => {
    if (quitReady) app.quit();
  });
  app.on('activate', showMainWindow);
  app.on('session-end', () => {
    isQuitting = true;
    quitReady = true;
    try { if (backendServer) backendServer.close(); } catch { /* 系统正在退出 */ }
  });
}

main();
