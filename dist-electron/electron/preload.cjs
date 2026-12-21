"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const api = {
    listDrives: () => electron_1.ipcRenderer.invoke('diskscope:list-drives'),
    startScan: (rootPath) => electron_1.ipcRenderer.invoke('diskscope:start-scan', rootPath),
    onScanProgress: (cb) => {
        const handler = (_e, data) => cb(data);
        electron_1.ipcRenderer.on('diskscope:scan-progress', handler);
        return () => electron_1.ipcRenderer.removeListener('diskscope:scan-progress', handler);
    },
    moveToTrash: (paths) => electron_1.ipcRenderer.invoke('diskscope:move-to-trash', paths),
    revealInFolder: (targetPath) => electron_1.ipcRenderer.invoke('diskscope:reveal', targetPath),
};
electron_1.contextBridge.exposeInMainWorld('diskscopeNative', api);
