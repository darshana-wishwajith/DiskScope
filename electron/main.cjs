const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

let mainWindow = null;
let embeddedServer = null;
let devServerChild = null;
let isQuitting = false;
let activeAppOrigin = null;
let updaterInitialized = false;
let startupUpdateTimer = null;
let downloadInFlight = false;
let checkInFlight = false;

const updaterState = {
  status: 'idle',
  currentVersion: app.getVersion(),
  latestVersion: null,
  releaseNotes: null,
  releaseDate: null,
  progress: null,
  lastCheckedAt: null,
  error: null,
  packaged: app.isPackaged,
};

function sanitizeReleaseNotes(notes) {
  if (!notes) return null;
  const raw = Array.isArray(notes)
    ? notes
        .map((entry) => {
          if (typeof entry === 'string') return entry;
          if (entry && typeof entry.note === 'string') {
            return entry.version ? `${entry.version}: ${entry.note}` : entry.note;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n\n')
    : String(notes);

  const stripped = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return stripped ? stripped.slice(0, 4000) : null;
}

function getUpdaterSnapshot() {
  return {
    ...updaterState,
    currentVersion: app.getVersion(),
    packaged: app.isPackaged,
    progress: updaterState.progress ? { ...updaterState.progress } : null,
  };
}

function broadcastUpdaterState(patch = {}) {
  Object.assign(updaterState, patch);
  const snapshot = getUpdaterSnapshot();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('diskscope:updater:status', snapshot);
  }
  return snapshot;
}

function isTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  if (!activeAppOrigin) return true;
  try {
    const senderUrl = event.senderFrame?.url || event.sender.getURL();
    if (!senderUrl) return false;
    return new URL(senderUrl).origin === activeAppOrigin;
  } catch {
    return false;
  }
}

function formatUpdaterError(err) {
  const message = err?.message ? String(err.message) : String(err || 'Unknown update error');
  if (/app-update\.yml/i.test(message) || /ENOENT.*app-update/i.test(message)) {
    return 'Auto-update feed is not configured yet. Ensure publish.owner/repo is set in electron-builder.yml (or package.json repository) and rebuild the installer.';
  }
  if (/404|Cannot find latest\.yml/i.test(message)) {
    return 'No published update metadata (latest.yml) was found on GitHub Releases yet.';
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET_DISCONNECTED/i.test(message)) {
    return 'Could not reach GitHub Releases. Check your internet connection and try again.';
  }
  return message.split('\n')[0].slice(0, 260);
}

function hasUpdateConfigFile() {
  if (!app.isPackaged) return false;
  try {
    const ymlPath = path.join(process.resourcesPath, 'app-update.yml');
    return fs.existsSync(ymlPath);
  } catch {
    return false;
  }
}

function initAutoUpdater() {
  if (updaterInitialized) return;
  updaterInitialized = true;

  ipcMain.handle('diskscope:updater:get-state', (event) => {
    if (!isTrustedIpcSender(event)) return getUpdaterSnapshot();
    return getUpdaterSnapshot();
  });

  ipcMain.handle('diskscope:updater:check', async (event) => {
    if (!isTrustedIpcSender(event)) return getUpdaterSnapshot();
    return checkForAppUpdates({ manual: true });
  });

  ipcMain.handle('diskscope:updater:download', async (event) => {
    if (!isTrustedIpcSender(event)) return getUpdaterSnapshot();
    return downloadAppUpdate();
  });

  ipcMain.handle('diskscope:updater:install', async (event) => {
    if (!isTrustedIpcSender(event)) return false;
    if (!autoUpdater || updaterState.status !== 'downloaded') return false;
    isQuitting = true;
    await shutdownBackend();
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true);
      } catch (err) {
        isQuitting = false;
        broadcastUpdaterState({
          status: 'error',
          error: formatUpdaterError(err),
        });
      }
    });
    return true;
  });

  if (!autoUpdater) {
    broadcastUpdaterState({
      status: 'dev-mode',
      error: 'Updater module is unavailable in this runtime.',
    });
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => {
    broadcastUpdaterState({
      status: 'checking',
      error: null,
      progress: null,
    });
  });

  autoUpdater.on('update-available', (info) => {
    checkInFlight = false;
    broadcastUpdaterState({
      status: 'available',
      latestVersion: info?.version || null,
      releaseNotes: sanitizeReleaseNotes(info?.releaseNotes),
      releaseDate: info?.releaseDate ? String(info.releaseDate) : null,
      progress: null,
      lastCheckedAt: Date.now(),
      error: null,
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    checkInFlight = false;
    broadcastUpdaterState({
      status: 'not-available',
      latestVersion: info?.version || app.getVersion(),
      releaseNotes: null,
      releaseDate: null,
      progress: null,
      lastCheckedAt: Date.now(),
      error: null,
    });
  });

  autoUpdater.on('download-progress', (progressObj) => {
    broadcastUpdaterState({
      status: 'downloading',
      progress: {
        percent: Math.max(0, Math.min(100, Number(progressObj?.percent) || 0)),
        transferred: Number(progressObj?.transferred) || 0,
        total: Number(progressObj?.total) || 0,
        bytesPerSecond: Number(progressObj?.bytesPerSecond) || 0,
      },
      error: null,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    downloadInFlight = false;
    broadcastUpdaterState({
      status: 'downloaded',
      latestVersion: info?.version || updaterState.latestVersion,
      releaseNotes: sanitizeReleaseNotes(info?.releaseNotes) || updaterState.releaseNotes,
      releaseDate: info?.releaseDate ? String(info.releaseDate) : updaterState.releaseDate,
      progress: updaterState.progress
        ? { ...updaterState.progress, percent: 100 }
        : { percent: 100, transferred: 0, total: 0, bytesPerSecond: 0 },
      error: null,
    });
  });

  autoUpdater.on('error', (err) => {
    checkInFlight = false;
    downloadInFlight = false;
    broadcastUpdaterState({
      status: 'error',
      lastCheckedAt: Date.now(),
      error: formatUpdaterError(err),
    });
  });

  if (!app.isPackaged) {
    broadcastUpdaterState({ status: 'dev-mode' });
  }
}

async function checkForAppUpdates({ manual = false } = {}) {
  if (checkInFlight || downloadInFlight) return getUpdaterSnapshot();
  if (!autoUpdater || !app.isPackaged) {
    return broadcastUpdaterState({
      status: 'dev-mode',
      lastCheckedAt: Date.now(),
      error: manual ? 'Auto-updates are active only in the installed DiskScope desktop app.' : null,
    });
  }
  if (!hasUpdateConfigFile()) {
    return broadcastUpdaterState({
      status: 'error',
      lastCheckedAt: Date.now(),
      error:
        'Auto-update feed is not configured yet. Add your GitHub owner/repo in electron-builder.yml (publish section) and rebuild the installer.',
    });
  }

  checkInFlight = true;
  broadcastUpdaterState({ status: 'checking', error: null });
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    if (manual || updaterState.status === 'checking') {
      broadcastUpdaterState({
        status: 'error',
        lastCheckedAt: Date.now(),
        error: formatUpdaterError(err),
      });
    }
  } finally {
    checkInFlight = false;
  }
  return getUpdaterSnapshot();
}

async function downloadAppUpdate() {
  if (downloadInFlight) return getUpdaterSnapshot();
  if (!autoUpdater || !app.isPackaged || updaterState.status !== 'available') {
    return getUpdaterSnapshot();
  }
  downloadInFlight = true;
  broadcastUpdaterState({
    status: 'downloading',
    error: null,
    progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
  });
  try {
    await autoUpdater.downloadUpdate();
  } catch (err) {
    broadcastUpdaterState({
      status: 'error',
      error: formatUpdaterError(err),
    });
  } finally {
    downloadInFlight = false;
  }
  return getUpdaterSnapshot();
}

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

    if (app.isPackaged && hasUpdateConfigFile() && !startupUpdateTimer) {
      startupUpdateTimer = setTimeout(() => {
        void checkForAppUpdates({ manual: false });
      }, 8000);
    }
  } catch (err) {
    dialog.showErrorBox(
      'DiskScope Failed to Start',
      `Could not start the local storage analysis engine.\n\n${err?.message || err}\n\nRun "npm run build:electron" before launching Electron.`,
    );
    app.quit();
  }
}

async function shutdownBackend() {
  if (startupUpdateTimer) {
    clearTimeout(startupUpdateTimer);
    startupUpdateTimer = null;
  }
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
  initAutoUpdater();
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

