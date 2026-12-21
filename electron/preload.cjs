const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('diskscopeDesktop', {
  isElectron: true,
  platform: process.platform,
});
