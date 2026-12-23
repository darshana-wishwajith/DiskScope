# DiskScope Electron Desktop Wrapper

`electron/main.cjs` embeds DiskScope's bundled Express engine (`dist-server/server.cjs`) on a loopback `127.0.0.1` port before opening the window — never `file://dist/index.html` — so storage detection, telemetry, scans, safety checks, AI/offline summaries, and native Recycle Bin cleanup all work natively.

## Security & Reliability
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
- Single-instance lock (`app.requestSingleInstanceLock()`)
- Origin-locked `will-navigate` guard and safe external link handler
- Native Recycle Bin deletion via `shell.trashItem()`

## Build & Run
```bash
npm run build:electron
npm run electron:start
```

## Build Windows Setup Installer (`.exe`)
```bash
npm run desktop:win
```
Output: `release/DiskScope-Setup-1.2.0-x64.exe` (uses `electron/icon.ico`, `build-assets/installerSidebar.bmp`, `build-assets/installerHeader.bmp`, and `LICENSE`).
