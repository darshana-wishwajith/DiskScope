const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

let mainWindow = null;
let embeddedServer = null;
let devServerChild = null;
let isQuitting = false;
let activeAppOrigin = null;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(`${baseUrl}/api/devices`, { timeout: 2500 }, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
          resolve();
          return;
        }
        retry();
      });
      req.on('error', retry);
      req.on('timeout', () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`DiskScope backend did not become ready at ${baseUrl}`));
        return;
      }
      setTimeout(attempt, 250);
    };

    attempt();
  });
}

async function resolveBackendUrl() {
  // 1. Optional explicit dev URL (e.g. DISKSCOPE_DEV_URL=http://127.0.0.1:3000)
  if (process.env.DISKSCOPE_DEV_URL) {
    const devUrl = process.env.DISKSCOPE_DEV_URL.replace(/\/+$/, '');
    await waitForHealth(devUrl, 20000);
    return devUrl;
  }

  const rootDir = app.getAppPath();
  const distDir = path.join(rootDir, 'dist');
  const unpackedServer = path.join(process.resourcesPath || rootDir, 'app.asar.unpacked', 'dist-server', 'server.cjs');
  const bundledServer = fs.existsSync(unpackedServer)
    ? unpackedServer
    : path.join(rootDir, 'dist-server', 'server.cjs');

  // 2. Production / built Electron app: embed Express directly on an ephemeral loopback port
  if (fs.existsSync(bundledServer) && fs.existsSync(path.join(distDir, 'index.html'))) {
    const serverMod = require(bundledServer);
    if (typeof serverMod.startDiskScopeServer !== 'function') {
      throw new Error('dist-server/server.cjs is missing startDiskScopeServer export.');
    }
    embeddedServer = await serverMod.startDiskScopeServer({
      host: '127.0.0.1',
      port: 0,
      staticDir: distDir,
      production: true,
      onTrashItem: async (targetPath) => {
        await shell.trashItem(targetPath);
      },
    });
    return embeddedServer.url;
  }

  // 3. Local dev fallback: connect to already-running localhost:3000 or spawn tsx server.ts
  const localUrl = 'http://127.0.0.1:3000';
  try {
    await waitForHealth(localUrl, 1200);
    return localUrl;
  } catch {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    devServerChild = spawn(npmCmd, ['run', 'dev'], {
      cwd: rootDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    await waitForHealth(localUrl, 20000);
    return localUrl;
  }
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0D0F12',
    title: 'DiskScope',
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!activeAppOrigin) return;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin !== activeAppOrigin) {
        event.preventDefault();
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          void shell.openExternal(targetUrl);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  try {
    const appUrl = await resolveBackendUrl();
    activeAppOrigin = new URL(appUrl).origin;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    await mainWindow.loadURL(appUrl);
  } catch (err) {
    dialog.showErrorBox(
      'DiskScope Failed to Start',
      `Could not start the local storage analysis engine.\n\n${err?.message || err}\n\nRun "npm run build:electron" before launching Electron.`,
    );
    app.quit();
  }
}

async function shutdownBackend() {
  if (embeddedServer) {
    const s = embeddedServer;
    embeddedServer = null;
    try {
      await s.close();
    } catch {
      // Ignore shutdown error
    }
  }
  if (devServerChild) {
    const c = devServerChild;
    devServerChild = null;
    try {
      c.kill();
    } catch {
      // Ignore kill error
    }
  }
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.diskscope.app');
  }
  void createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on('before-quit', (e) => {
  if (isQuitting) return;
  if (embeddedServer || devServerChild) {
    e.preventDefault();
    isQuitting = true;
    void shutdownBackend().finally(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
