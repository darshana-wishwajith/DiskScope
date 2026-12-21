# Running DiskScope as an Electron Desktop App

The Electron wrapper (`electron/main.cjs`) embeds DiskScope's local Express engine on a free `127.0.0.1` loopback port before opening the window — never `file://dist/index.html` — so storage device detection, live telemetry, scans, duplicates, and cleanup work identically to the browser.

## Quick Start (Windows / macOS / Linux)

1. Install Electron in your local copy of the project (run in your DiskScope folder):
   ```bash
   npm install -D electron electron-builder
   ```
2. Build both the frontend (`dist/`) and the bundled backend (`dist-server/server.cjs`):
   ```bash
   npm run build:electron
   ```
3. Launch the desktop app:
   ```bash
   npm run electron:start
   ```
   > For full Windows SMART temperature, wear %, and power-on hours, run your terminal (or packaged app) as **Administrator**.
   > If you previously copied an older Electron wrapper showing `electron-native` or *"Hardware telemetry is unavailable in Electron desktop mode"*, replace your entire `electron/` folder with the files here and rebuild with `npm run build:electron`.

## Package as a Windows Installer (`.exe`)

`package.json` is already configured with version `1.1.0`, custom DiskScope icons (`electron/icon.ico` and `electron/icon.png`), `asarUnpack` for `dist-server/**/*`, and the `electron-builder` `build` block.

Run:
```bash
npm run build:electron && npx electron-builder
```
