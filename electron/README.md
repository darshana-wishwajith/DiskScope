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

## Package as a Windows Installer (`.exe`)

Add a `build` block to `package.json`:
```json
"build": {
  "appId": "com.diskscope.app",
  "productName": "DiskScope",
  "files": ["dist/**/*", "dist-server/**/*", "electron/**/*", "package.json"],
  "win": { "target": "nsis" }
}
```
Then run:
```bash
npm run build:electron && npx electron-builder
```
