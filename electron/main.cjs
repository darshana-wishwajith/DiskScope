const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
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
let pendingFallbackUpdate = null;

const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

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
    return 'No published Windows installer release was found on GitHub Releases yet.';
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

function readGitHubRepoFromUpdateConfig() {
  try {
    const ymlPath = path.join(process.resourcesPath, 'app-update.yml');
    if (!fs.existsSync(ymlPath)) return null;
    const raw = fs.readFileSync(ymlPath, 'utf8');
    const ownerMatch = raw.match(/^\s*owner:\s*['"]?([A-Za-z0-9._-]+)['"]?\s*$/m);
    const repoMatch = raw.match(/^\s*repo:\s*['"]?([A-Za-z0-9._-]+)['"]?\s*$/m);
    if (!ownerMatch || !repoMatch) return null;
    return { owner: ownerMatch[1], repo: repoMatch[1] };
  } catch {
    return null;
  }
}

function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isAllowedGitHubHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function fetchGitHubJson(url, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    if (!isAllowedGitHubHttpsUrl(url)) {
      reject(new Error('Blocked non-GitHub update URL.'));
      return;
    }
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': `DiskScope/${app.getVersion()}`,
          Accept: 'application/vnd.github+json',
        },
        timeout: 15000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          fetchGitHubJson(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`GitHub Releases returned HTTP ${status}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024) {
            req.destroy(new Error('GitHub release metadata response too large.'));
          }
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('Invalid JSON received from GitHub Releases.'));
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('GitHub Releases request timed out.')));
  });
}

function downloadGitHubAsset(url, destPath, expectedSize, expectedSha256, onProgress, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedGitHubHttpsUrl(url)) {
      reject(new Error('Blocked non-GitHub installer download URL.'));
      return;
    }
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': `DiskScope/${app.getVersion()}`,
          Accept: 'application/octet-stream',
        },
        timeout: 30000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadGitHubAsset(nextUrl, destPath, expectedSize, expectedSha256, onProgress, redirectsLeft - 1).then(
            resolve,
            reject,
          );
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Installer download failed with HTTP ${status}`));
          return;
        }

        const total = Number(res.headers['content-length']) || Number(expectedSize) || 0;
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(destPath);
        let transferred = 0;
        const startedAt = Date.now();
        let lastEmit = 0;

        res.on('data', (chunk) => {
          transferred += chunk.length;
          hash.update(chunk);
          const now = Date.now();
          if (now - lastEmit >= 120 || (total > 0 && transferred >= total)) {
            lastEmit = now;
            const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
            onProgress({
              percent: total > 0 ? Math.min(100, (transferred / total) * 100) : 0,
              transferred,
              total,
              bytesPerSecond: transferred / elapsedSec,
            });
          }
        });

        out.on('error', (err) => {
          res.destroy();
          fs.unlink(destPath, () => {});
          reject(err);
        });

        res.on('error', (err) => {
          out.destroy();
          fs.unlink(destPath, () => {});
          reject(err);
        });

        out.on('finish', () => {
          out.close(() => {
            if (transferred < 1024 * 1024) {
              fs.unlink(destPath, () => {});
              reject(new Error('Downloaded installer appears incomplete.'));
              return;
            }
            if (expectedSize > 0 && transferred !== expectedSize) {
              fs.unlink(destPath, () => {});
              reject(new Error('Downloaded installer size mismatch.'));
              return;
            }
            const actualDigest = hash.digest('hex').toLowerCase();
            if (expectedSha256 && actualDigest !== expectedSha256.toLowerCase()) {
              fs.unlink(destPath, () => {});
              reject(new Error('Downloaded installer checksum verification failed.'));
              return;
            }
            try {
              const fd = fs.openSync(destPath, 'r');
              const magic = Buffer.alloc(2);
              fs.readSync(fd, magic, 0, 2, 0);
              fs.closeSync(fd);
              if (magic[0] !== 0x4d || magic[1] !== 0x5a) {
                fs.unlink(destPath, () => {});
                reject(new Error('Downloaded file is not a valid Windows executable.'));
                return;
              }
            } catch (e) {
              fs.unlink(destPath, () => {});
              reject(e);
              return;
            }
            resolve({ destPath, transferred });
          });
        });

        res.pipe(out);
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Installer download timed out.')));
  });
}

async function checkSingleExeFallback() {
  const repoInfo = readGitHubRepoFromUpdateConfig();
  if (!repoInfo) {
    throw new Error('Auto-update repository is not configured in app-update.yml.');
  }
  const apiUrl = `https://api.github.com/repos/${repoInfo.owner}/${repoInfo.repo}/releases/latest`;
  const release = await fetchGitHubJson(apiUrl);
  if (!release || release.draft || release.prerelease || !release.tag_name) {
    return { available: false, version: app.getVersion() };
  }
  const remoteVersion = String(release.tag_name).replace(/^v/i, '').trim();
  if (compareSemver(remoteVersion, app.getVersion()) <= 0) {
    pendingFallbackUpdate = null;
    return { available: false, version: remoteVersion };
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const exeAsset =
    assets.find((a) => /^DiskScope-Setup-.*\.exe$/i.test(String(a?.name || ''))) ||
    assets.find((a) => /\.exe$/i.test(String(a?.name || '')) && !/blockmap/i.test(String(a?.name || '')));
  if (!exeAsset || !isAllowedGitHubHttpsUrl(String(exeAsset.browser_download_url || ''))) {
    throw new Error('Latest GitHub Release does not contain a downloadable Windows .exe installer.');
  }

  let sha256 = null;
  if (typeof exeAsset.digest === 'string' && exeAsset.digest.toLowerCase().startsWith('sha256:')) {
    sha256 = exeAsset.digest.slice(7).trim();
  }

  pendingFallbackUpdate = {
    mode: 'github-exe',
    version: remoteVersion,
    downloadUrl: String(exeAsset.browser_download_url),
    fileName: path.basename(String(exeAsset.name || `DiskScope-Setup-${remoteVersion}.exe`)),
    size: Number(exeAsset.size) || 0,
    sha256,
    installerPath: null,
  };

  return {
    available: true,
    version: remoteVersion,
    releaseNotes: sanitizeReleaseNotes(release.body),
    releaseDate: release.published_at ? String(release.published_at) : null,
  };
}

function initAutoUpdater() {
  if (updaterInitialized) return;
  updaterInitialized = true;

  ipcMain.handle('diskscope:dialog:pick-folder', async (event) => {
    if (!isTrustedIpcSender(event)) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select folder to scan',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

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
    if (updaterState.status !== 'downloaded') return false;

    if (pendingFallbackUpdate?.mode === 'github-exe' && pendingFallbackUpdate.installerPath) {
      const installerPath = pendingFallbackUpdate.installerPath;
      isQuitting = true;
      await shutdownBackend();
      try {
        const child = spawn(installerPath, ['--updated'], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        setTimeout(() => app.quit(), 250);
        return true;
      } catch (err) {
        isQuitting = false;
        broadcastUpdaterState({
          status: 'error',
          error: formatUpdaterError(err),
        });
        return false;
      }
    }

    if (!autoUpdater) return false;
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
      status: app.isPackaged ? 'idle' : 'dev-mode',
      error: null,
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
    pendingFallbackUpdate = null;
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
    pendingFallbackUpdate = null;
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

  autoUpdater.on('error', () => {
    // Handled explicitly inside checkForAppUpdates/downloadAppUpdate so we can
    // fall back cleanly to single-EXE GitHub Releases when latest.yml is absent.
    checkInFlight = false;
    downloadInFlight = false;
  });

  if (!app.isPackaged) {
    broadcastUpdaterState({ status: 'dev-mode' });
  }
}

async function checkForAppUpdates({ manual = false } = {}) {
  if (checkInFlight || downloadInFlight) return getUpdaterSnapshot();
  if (!app.isPackaged) {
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
  pendingFallbackUpdate = null;
  broadcastUpdaterState({ status: 'checking', error: null });
  try {
    if (autoUpdater) {
      try {
        await autoUpdater.checkForUpdates();
        return getUpdaterSnapshot();
      } catch (primaryErr) {
        const msg = String(primaryErr?.message || primaryErr || '');
        const missingMetadata = /404|latest\.yml|Cannot find/i.test(msg);
        if (!missingMetadata) {
          throw primaryErr;
        }
      }
    }

    // Single-EXE GitHub Releases fallback: works even when only the .exe was uploaded.
    const fb = await checkSingleExeFallback();
    if (fb.available) {
      broadcastUpdaterState({
        status: 'available',
        latestVersion: fb.version,
        releaseNotes: fb.releaseNotes,
        releaseDate: fb.releaseDate,
        progress: null,
        lastCheckedAt: Date.now(),
        error: null,
      });
    } else {
      broadcastUpdaterState({
        status: 'not-available',
        latestVersion: fb.version,
        releaseNotes: null,
        releaseDate: null,
        progress: null,
        lastCheckedAt: Date.now(),
        error: null,
      });
    }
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
  if (!app.isPackaged || updaterState.status !== 'available') {
    return getUpdaterSnapshot();
  }
  downloadInFlight = true;
  broadcastUpdaterState({
    status: 'downloading',
    error: null,
    progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
  });
  try {
    if (pendingFallbackUpdate?.mode === 'github-exe') {
      const safeName = pendingFallbackUpdate.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
      const destPath = path.join(app.getPath('temp'), safeName);
      const result = await downloadGitHubAsset(
        pendingFallbackUpdate.downloadUrl,
        destPath,
        pendingFallbackUpdate.size,
        pendingFallbackUpdate.sha256,
        (progress) => {
          broadcastUpdaterState({ status: 'downloading', progress, error: null });
        },
      );
      pendingFallbackUpdate.installerPath = result.destPath;
      broadcastUpdaterState({
        status: 'downloaded',
        progress: {
          percent: 100,
          transferred: result.transferred,
          total: result.transferred,
          bytesPerSecond: 0,
        },
        error: null,
      });
      return getUpdaterSnapshot();
    }

    if (!autoUpdater) {
      throw new Error('Updater module is unavailable.');
    }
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

