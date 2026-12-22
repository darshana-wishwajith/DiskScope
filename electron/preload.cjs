const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('diskscopeDesktop', {
  isElectron: true,
  platform: process.platform,
  version: '1.1.0',
});
