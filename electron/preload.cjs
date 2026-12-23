const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('diskscopeDesktop', {
  isElectron: true,
  platform: process.platform,
  version: '1.2.0',
  pickFolder: () => ipcRenderer.invoke('diskscope:dialog:pick-folder'),
  updater: {
    getState: () => ipcRenderer.invoke('diskscope:updater:get-state'),
    checkForUpdates: () => ipcRenderer.invoke('diskscope:updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('diskscope:updater:download'),
    installUpdate: () => ipcRenderer.invoke('diskscope:updater:install'),
    onStateChange: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('diskscope:updater:status', listener);
      return () => {
        ipcRenderer.removeListener('diskscope:updater:status', listener);
      };
    },
  },
});

