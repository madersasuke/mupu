'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mupuDesktop', {
  getUpdateState: () => ipcRenderer.invoke('mupu:update-state'),
  checkForUpdates: () => ipcRenderer.invoke('mupu:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('mupu:update-download'),
  installUpdate: () => ipcRenderer.invoke('mupu:update-install'),
  openSunoLogin: () => ipcRenderer.invoke('mupu:suno-login'),
  onSunoAuthorization: listener => {
    if (typeof listener !== 'function') throw new TypeError('Authorization listener must be a function');
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('mupu:suno-authorization', handler);
    return () => ipcRenderer.removeListener('mupu:suno-authorization', handler);
  },
  getCompanyConnectionState: () => ipcRenderer.invoke('mupu:company-state'),
  checkCompanyConnection: () => ipcRenderer.invoke('mupu:company-check'),
  getCodexAccountState: () => ipcRenderer.invoke('mupu:codex-state'),
  checkCodexAccount: () => ipcRenderer.invoke('mupu:codex-check'),
  loginCodex: () => ipcRenderer.invoke('mupu:codex-login'),
  cancelCodexLogin: () => ipcRenderer.invoke('mupu:codex-cancel'),
  reopenCodexLogin: () => ipcRenderer.invoke('mupu:codex-reopen'),
  onCodexAccountState: listener => {
    if (typeof listener !== 'function') throw new TypeError('Codex listener must be a function');
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('mupu:codex-state', handler);
    return () => ipcRenderer.removeListener('mupu:codex-state', handler);
  },
  onCompanyConnectionState: listener => {
    if (typeof listener !== 'function') throw new TypeError('Connection listener must be a function');
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('mupu:company-state', handler);
    return () => ipcRenderer.removeListener('mupu:company-state', handler);
  },
  onUpdateState: listener => {
    if (typeof listener !== 'function') throw new TypeError('Update listener must be a function');
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('mupu:update-state', handler);
    return () => ipcRenderer.removeListener('mupu:update-state', handler);
  },
});
