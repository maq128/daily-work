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
  screen,
  shell,
} = require('electron');
const { resolveUserRoot } = require('./paths.cjs');
const windowState = require('./window-state.cjs');
const desktopConfig = require('./config-file.cjs');
const dwsInstaller = require('./dws-installer.cjs');
const { trayMenuTemplate } = require('./tray-menu.cjs');

const APP_NAME = 'daily-work';
const USER_ROOT = resolveUserRoot(process.env, os.homedir());
const DATA_DIR = path.join(USER_ROOT, 'data');
const BACKUP_DIR = path.join(USER_ROOT, 'backups');
const LOG_DIR = path.join(USER_ROOT, 'logs');
const CONFIG_FILE = path.join(USER_ROOT, 'config.env');
const LOG_FILE = path.join(LOG_DIR, 'desktop.log');
const WINDOW_STATE_FILE = path.join(USER_ROOT, 'window-state.json');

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
  log('window shown');
}

function createMainWindow(autoOpenConfig = false) {
  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const savedState = windowState.load(WINDOW_STATE_FILE, displays);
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
    backgroundColor: '#e9eef2',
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
    mainWindow.webContents.send('desktop:dws-status', dwsState);
  }
}

function applyDwsRuntime() {
  const { cfg } = require('../src/config');
  if (dwsState && dwsState.bin) cfg.dwsBin = dwsState.bin;
  try { require('../src/collector').resetSpawnMode(); } catch { /* 采集器尚未加载 */ }
}

function applyDesktopConfig(config) {
  const { cfg } = require('../src/config');
  cfg.profile = config.profile;
  cfg.dwsTimeoutMs = config.timeoutSec * 1000;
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

async function openHandoff(openMessageId) {
  if (!backendPort || typeof openMessageId !== 'string' || !openMessageId || openMessageId.length > 500) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${backendPort}/go/${encodeURIComponent(openMessageId)}`, {
      redirect: 'manual',
    });
    const target = response.headers.get('location') || '';
    if (response.status !== 302 || !/^https:\/\/qr\.dingtalk\.com\/action\/joingroup\?/.test(target)) return false;
    await shell.openExternal(target);
    return true;
  } catch {
    return false;
  }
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
  app.on('second-instance', showMainWindow);
  ipcMain.handle('handoff:open', (event, openMessageId) => {
    if (!trustedRenderer(event)) return false;
    return openHandoff(openMessageId);
  });
  ipcMain.handle('desktop:config-get', (event) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    return { ok: true, config: desktopConfig.readConfig(CONFIG_FILE), dws: dwsState };
  });
  ipcMain.handle('desktop:config-save', (event, payload) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    try {
      const saved = desktopConfig.saveConfig(CONFIG_FILE, payload);
      applyDesktopConfig(saved);
      log('desktop config updated');
      return { ok: true, config: saved, dws: dwsState };
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
  ipcMain.handle('desktop:dws-retry', (event) => {
    if (!trustedRenderer(event)) return { ok: false, error: '拒绝非本机页面请求' };
    if (dwsState && dwsState.status === 'error') void startDwsInstall();
    return { ok: true, dws: dwsState };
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
    log(`desktop starting pid=${process.pid} userRoot=${USER_ROOT}`);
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
