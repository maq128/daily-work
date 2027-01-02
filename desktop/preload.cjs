'use strict';
const { contextBridge, ipcRenderer } = require('electron');

let actionHandler = null;
const pendingActions = [];
ipcRenderer.on('desktop:action', (_event, action) => {
  if (actionHandler) actionHandler(action);
  else pendingActions.push(action);
});

let providerStatusHandler = null;
let latestProviderStatus = null;
ipcRenderer.on('desktop:provider-status', (_event, status) => {
  latestProviderStatus = status;
  if (providerStatusHandler) providerStatusHandler(status);
});

let themeHandler = null;
let latestTheme = null;
ipcRenderer.on('desktop:theme-changed', (_event, state) => {
  latestTheme = state;
  if (themeHandler) themeHandler(state);
});

contextBridge.exposeInMainWorld('dailyWorkDesktop', Object.freeze({
  isDesktop: true,
  openSource: (providerId, externalId, containerId, handoffUrl) => ipcRenderer.invoke(
    'provider:handoff',
    String(providerId || ''),
    String(externalId || ''),
    String(containerId || ''),
    String(handoffUrl || ''),
  ),
  getProviderConfig: (providerId) => ipcRenderer.invoke('provider:config-get', String(providerId || '')),
  saveProviderConfig: (providerId, config) => ipcRenderer.invoke('provider:config-save', String(providerId || ''), config),
  retryProviderRuntime: (providerId) => ipcRenderer.invoke('provider:runtime-retry', String(providerId || '')),
  pickDwFile: () => ipcRenderer.invoke('desktop:pick-dw'),
  saveDwFile: (fileName, data) => ipcRenderer.invoke('desktop:save-dw', { fileName, data }),
  getTheme: () => ipcRenderer.invoke('desktop:theme-get'),
  onAction: (callback) => {
    actionHandler = callback;
    while (pendingActions.length) callback(pendingActions.shift());
  },
  onProviderStatus: (callback) => {
    providerStatusHandler = callback;
    if (latestProviderStatus) callback(latestProviderStatus);
  },
  onThemeChanged: (callback) => {
    themeHandler = callback;
    if (latestTheme) callback(latestTheme);
  },
}));
