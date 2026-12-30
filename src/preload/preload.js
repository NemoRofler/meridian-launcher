'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function on(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('meridian', {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  info: () => ipcRenderer.invoke('app:info'),

  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximized: (cb) => on('window:maximized', cb)
  },

  server: {
    status: () => ipcRenderer.invoke('server:status')
  },

  launch: {
    start: () => ipcRenderer.invoke('launch:start'),
    repair: () => ipcRenderer.invoke('launch:repair'),
    cancel: () => ipcRenderer.invoke('launch:cancel'),
    stop: () => ipcRenderer.invoke('launch:stop'),
    status: () => ipcRenderer.invoke('launch:status'),
    chooseJava: (mode) => ipcRenderer.invoke('launch:chooseJava', mode),
    onProgress: (cb) => on('launch:progress', cb)
  },

  settings: {
    save: (settings) => ipcRenderer.invoke('settings:save', settings),
    onUpdated: (cb) => on('settings:updated', cb)
  },

  profile: {
    save: (profile) => ipcRenderer.invoke('profile:save', profile),
    chooseSkin: () => ipcRenderer.invoke('profile:chooseSkin'),
    clearSkin: () => ipcRenderer.invoke('profile:clearSkin')
  },

  mods: {
    openFolder: () => ipcRenderer.invoke('mods:openFolder')
  },

  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
    openGameDir: (target) => ipcRenderer.invoke('shell:openGameDir', target)
  },

  logs: {
    open: (kind) => ipcRenderer.invoke('logs:open', kind),
    openFolder: () => ipcRenderer.invoke('logs:openFolder'),
    export: () => ipcRenderer.invoke('logs:export')
  },

  dialog: {
    chooseDirectory: (current) => ipcRenderer.invoke('dialog:chooseDirectory', current)
  },

  java: {
    detect: () => ipcRenderer.invoke('java:detect')
  },

  updater: {
    state: () => ipcRenderer.invoke('updater:state'),
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    onStatus: (cb) => on('updater:status', cb)
  }
});
