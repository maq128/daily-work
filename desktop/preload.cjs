'use strict';
const { contextBridge, ipcRenderer } = require('electron');

let actionHandler = null;
const pendingActions = [];
ipcRenderer.on('desktop:action', (_event, action) => {
  if (actionHandler) actionHandler(action);
  else pendingActions.push(action);
});

let dwsStatusHandler = null;
let latestDwsStatus = null;
ipcRenderer.on('desktop:dws-status', (_event, status) => {
  latestDwsStatus = status;
  if (dwsStatusHandler) dwsStatusHandler(status);
});

let themeHandler = null;
let latestTheme = null;
ipcRenderer.on('desktop:theme-changed', (_event, state) => {
  latestTheme = state;
  if (themeHandler) themeHandler(state);
});

contextBridge.exposeInMainWorld('dailyWorkDesktop', Object.freeze({
  isDesktop: true,
  openMessage: (openMessageId, openConversationId) => ipcRenderer.invoke(
    'handoff:open',
    String(openMessageId || ''),
    String(openConversationId || ''),
  ),
  getConfig: () => ipcRenderer.invoke('desktop:config-get'),
  saveConfig: (config) => ipcRenderer.invoke('desktop:config-save', config),
  retryDwsInstall: () => ipcRenderer.invoke('desktop:dws-retry'),
  pickDwFile: () => ipcRenderer.invoke('desktop:pick-dw'),
  saveDwFile: (fileName, data) => ipcRenderer.invoke('desktop:save-dw', { fileName, data }),
  getTheme: () => ipcRenderer.invoke('desktop:theme-get'),
  onAction: (callback) => {
    actionHandler = callback;
    while (pendingActions.length) callback(pendingActions.shift());
  },
  onDwsStatus: (callback) => {
    dwsStatusHandler = callback;
    if (latestDwsStatus) callback(latestDwsStatus);
  },
  onThemeChanged: (callback) => {
    themeHandler = callback;
    if (latestTheme) callback(latestTheme);
  },
}));
