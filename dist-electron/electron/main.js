import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkProtectedPath } from '../src/engine/guardrails.js';
let mainWindow = null;
const execFileAsync = promisify(execFile);
function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 680,
        backgroundColor: '#0B1120',
        webPreferences: {
            preload: path.join(import.meta.dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    if (app.isPackaged) {
        mainWindow.loadFile(path.join(import.meta.dirname, '../../dist/index.html'));
    }
    else {
        mainWindow.loadURL('http://localhost:3000');
    }
}
ipcMain.handle('diskscope:start-scan', async (_event, rootPath) => {
    return new Promise((resolve, reject) => {
        const worker = new Worker(path.join(import.meta.dirname, 'scanner-worker.js'), {
            workerData: { rootPath },
        });
        worker.on('message', (msg) => {
            if (msg.type === 'progress') {
                mainWindow?.webContents.send('diskscope:scan-progress', msg);
            }
            if (msg.type === 'complete') {
                resolve(msg);
            }
        });
        worker.on('error', reject);
    });
});
ipcMain.handle('diskscope:move-to-trash', async (_event, targets) => {
    const os = process.platform === 'win32'
        ? 'windows'
        : process.platform === 'darwin'
            ? 'macos'
            : 'linux';
    const trashed = [];
    const blocked = [];
    for (const target of targets) {
        if (checkProtectedPath(target, os).isProtected) {
            blocked.push(target);
            continue;
        }
        await shell.trashItem(target); // Recycle Bin / macOS Trash / Freedesktop Trash
        trashed.push(target);
    }
    return { trashed, blocked };
});
ipcMain.handle('diskscope:reveal', async (_event, targetPath) => {
    shell.showItemInFolder(targetPath);
});
ipcMain.handle('diskscope:list-drives', async () => {
    if (process.platform === 'win32') {
        try {
            const script = [
                "Get-CimInstance -ClassName Win32_LogicalDisk |",
                "Where-Object { $_.DriveType -eq 3 } |",
                "ForEach-Object { [PSCustomObject]@{ mount=[string]($_.DeviceID + '\\\\'); label=[string]$_.VolumeName; total=[int64]$_.Size; free=[int64]$_.FreeSpace } } |",
                'ConvertTo-Json -Compress',
            ].join(' ');
            const { stdout } = await execFileAsync('powershell.exe', [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-Command',
                script,
            ], { windowsHide: true });
            const parsed = JSON.parse(stdout.trim());
            const rows = Array.isArray(parsed) ? parsed : [parsed];
            return rows
                .filter((row) => row && typeof row.mount === 'string')
                .map((row) => ({
                mount: row.mount,
                label: row.label || `Drive (${row.mount.slice(0, 2)})`,
                totalBytes: Number(row.total) || 0,
                freeBytes: Number(row.free) || 0,
            }));
        }
        catch {
            // Fall through to letter probing.
        }
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
        const drives = [];
        await Promise.all(letters.map(async (letter) => {
            const mount = `${letter}:\\`;
            try {
                const stat = await fs.statfs(mount);
                const totalBytes = Number(stat.blocks) * Number(stat.bsize);
                const freeBytes = Number(stat.bavail) * Number(stat.bsize);
                if (totalBytes > 0)
                    drives.push({ mount, label: `Drive (${letter}:)`, totalBytes, freeBytes });
            }
            catch {
                // Drive letter is not available.
            }
        }));
        return drives.sort((a, b) => a.mount.localeCompare(b.mount));
    }
    const roots = process.platform === 'darwin' ? ['/'] : ['/', '/home', '/tmp'];
    const drives = [];
    for (const mount of roots) {
        try {
            const stat = await fs.statfs(mount);
            const totalBytes = Number(stat.blocks) * Number(stat.bsize);
            const freeBytes = Number(stat.bavail) * Number(stat.bsize);
            if (totalBytes > 0) {
                drives.push({
                    mount,
                    label: mount === '/' ? `${os.hostname()} root` : mount,
                    totalBytes,
                    freeBytes,
                });
            }
        }
        catch {
            // Mount is not accessible.
        }
    }
    return drives;
});
app.whenReady().then(createWindow);
