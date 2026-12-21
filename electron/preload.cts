import { contextBridge, ipcRenderer } from 'electron';
export interface ScanProgressPayload {
 filesScanned: number;
 currentPath: string;
}
export interface DiskScopeNativeAPI {
 listDrives: () => Promise<Array<{ mount: string; label: string; totalBytes: number; freeBytes: number }>>;
 startScan: (rootPath: string) => Promise<{ filesScanned: number; nodes: unknown[] }>;
 onScanProgress: (cb: (p: ScanProgressPayload) => void) => () => void;
 moveToTrash: (paths: string[]) => Promise<{ trashed: string[]; blocked: string[] }>;
 revealInFolder: (targetPath: string) => Promise<void>;
}
const api: DiskScopeNativeAPI = {
 listDrives: () => ipcRenderer.invoke('diskscope:list-drives'),
 startScan: (rootPath) => ipcRenderer.invoke('diskscope:start-scan', rootPath),
 onScanProgress: (cb) => {
 const handler = (_e: Electron.IpcRendererEvent, data: ScanProgressPayload) => cb(data);
 ipcRenderer.on('diskscope:scan-progress', handler);
 return () => ipcRenderer.removeListener('diskscope:scan-progress', handler);
 },
 moveToTrash: (paths) => ipcRenderer.invoke('diskscope:move-to-trash', paths),
 revealInFolder: (targetPath) => ipcRenderer.invoke('diskscope:reveal', targetPath),
};
contextBridge.exposeInMainWorld('diskscopeNative', api);
