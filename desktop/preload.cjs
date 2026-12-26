'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dailyWorkDesktop', Object.freeze({
  isDesktop: true,
  openMessage: (openMessageId) => ipcRenderer.invoke('handoff:open', String(openMessageId || '')),
  getConfig: () => ipcRenderer.invoke('desktop:config-get'),
  saveConfig: (config) => ipcRenderer.invoke('desktop:config-save', config),
  onOpenConfig: (callback) => {
    ipcRenderer.removeAllListeners('desktop:open-config');
    ipcRenderer.on('desktop:open-config', () => callback());
  },
}));
