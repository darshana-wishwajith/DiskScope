<p align="center">
  <img src="docs/images/cover.png" alt="DiskScope — Fast Storage Analyzer, Safe Cleaner & AI Impact Engine" width="100%" />
</p>

<p align="center">
  <strong>A fast, low-resource, open-source storage analyzer, smart cleaner, and pre-delete safety engine for desktop.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.2.0-2563EB?style=flat-square" alt="Version 1.2.0" />
  <img src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" alt="MIT License" />
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20macOS%20%7C%20Linux-475569?style=flat-square" alt="Cross-platform" />
  <img src="https://img.shields.io/badge/electron-desktop%20app-0EA5E9?style=flat-square" alt="Electron Desktop" />
  <img src="https://img.shields.io/badge/AI%20%2B%20Offline-dual%20engine-F59E0B?style=flat-square" alt="AI + Offline Analysis" />
</p>

---

## Why DiskScope?

Most disk cleaners either freeze your PC while scanning large drives or let you accidentally delete critical runtime files that crash installed software. **DiskScope** solves both:

- **Real-time streaming scanner with minimal CPU & RAM** — files appear immediately as they are discovered, powered by an incremental O(depth) arena tree (`IncrementalArenaBuilder`), bounded disk I/O concurrency, queue compaction, and cooperative event-loop yielding. You can hit **Stop & Use Results** at any point and clean using already-scanned files.
- **Pre-Delete Safety Engine** — checks every file and directory *before* deletion (in both the UI and backend) and hard-blocks critical OS directories, drivers, registry hives, package caches, Git internals, SSH/crypto keys, and core runtime libraries (`vcruntime*.dll`, `app.asar`, etc.) even if forced.
- **AI + Offline File Impact Inspector** — click the sparkle icon on any file or folder to understand what it is, which software uses it, its purpose, dependencies, deletion impact, and whether it regenerates automatically. Choose **Auto**, **AI**, or **Offline** mode in Settings.
- **Native desktop integration** — embedded local HTTP engine on `127.0.0.1` inside Electron, native Windows Recycle Bin support via `shell.trashItem()`, live throughput/temperature telemetry, and a visual speed meter benchmark.

---

## Screenshots

### Storage Analyzer (Dual Treemap & Sunburst)
Explore disk allocation interactively with synchronized Squarified Treemap, concentric Sunburst chart, breadcrumb navigation (Back / Forward / Up + keyboard shortcuts), proportional category filters, and real-time scan progress.

![DiskScope Storage Analyzer](docs/images/screenshot-analyzer.png)

### File & Directory Impact Inspector (AI / Offline / Auto)
Inspect any file or folder before deleting to see what software owns it, its purpose, dependencies, deletion effect, and safety verdict. Works instantaneously offline or with live Gemini AI enrichment.

![DiskScope Impact Inspector](docs/images/screenshot-inspector.png)

### Devices, Live Telemetry & Speed Benchmark
Detect physical SSDs, NVMe, HDDs, and external drives with expandable logical volumes, real-time read/write throughput graphs, thermal sensors, SMART health details (when available), and a sequential read/write speed test.

![DiskScope Devices and Health](docs/images/screenshot-devices.png)

### Pre-Delete Safety Engine & Guardrails
Test any Windows, macOS, or Linux path interactively against DiskScope's hard-block and high-risk software protection rules.

![DiskScope Safety Engine and Guardrails](docs/images/screenshot-guardrails.png)

### Settings & Intelligence
Toggle between **Auto Mode** (uses Gemini AI when valid and online, automatically switches to the Offline Engine if anything fails), **AI Mode**, or **Offline Mode**. Configure your optional Gemini API key securely on the local backend and tune Safety Engine defaults.

![DiskScope Settings](docs/images/screenshot-settings.png)

---

## Minimum System Requirements (Windows)

DiskScope is engineered to run smoothly on any modern Windows machine, including older laptops and HDD systems.

| Component | Minimum (Any Windows PC) | Recommended |
| :--- | :--- | :--- |
| **Operating System** | Windows 10 (64-bit, v1809+) or Windows 11 (64-bit) | Windows 11 (64-bit, latest updates) |
| **Processor (CPU)** | Dual-core 1.6 GHz x64 (Intel Core i3 / AMD Ryzen 3 or equivalent) | Quad-core 2.4 GHz+ x64 |
| **Memory (RAM)** | **4 GB RAM** *(DiskScope typically uses 180–450 MB during scans)* | **8 GB+ RAM** |
| **Storage (Disk Space)** | **350 MB** free space for installation + temporary scan overhead | **1 GB+** free space on SSD |
| **Display** | 1280 × 720 resolution (minimum window size: 980 × 640) | 1920 × 1080 or higher |
| **Internet** | **Not required** (100% functional offline) | Optional (only for Gemini **AI Mode** / **Auto Mode** online summaries) |
| **Privileges** | Standard user account | Run as **Administrator** *(optional, enables full SMART temperature, wear %, and power-on hours on Windows)* |

> **Full cross-platform details:** See [docs/SYSTEM_REQUIREMENTS.md](docs/SYSTEM_REQUIREMENTS.md).

---

## Key Features

- **Ultra-low-resource streaming scanner** — adaptive concurrency (2–6 workers, 10 parallel `lstat` ops/chunk), automatic BFS queue compaction, SSE backpressure handling, and incremental O(depth) tree updates (`startTransition` + adaptive snapshot throttling) prevent freezes and high memory spikes on large drives.
- **Interactive visuals** — dual Treemap & Sunburst views, single-view toggles, live hover syncing, breadcrumb history (Alt+Left / Alt+Right / Backspace), and one-click path copying.
- **Smart Clean, Duplicates & Large/Stale** — 3-stage duplicate detection (file size → partial hash → full hash), safe cache/temp/log presets, and stale-file discovery.
- **Safe deletion & Undo** — moves files directly to the native Windows Recycle Bin (`shell.trashItem()`) or reversible Session Trash, with animated progress feedback and zero cross-drive staging copies.
- **30+ Safety Engine rules + dynamic inspection** — blocks core OS dirs, registry hives, Windows Installer / Package Cache, DPAPI/Crypto stores, kernel drivers (`.sys`), macOS Keychains/LaunchDaemons, Linux dpkg/apt/rpm/systemd, Git internals, SSH/GPG private keys, symlink targets pointing at protected paths, and core runtime libraries (`vcruntime*.dll`, `msvcp*.dll`, `app.asar`, etc.).
- **Dual AI + Offline Analyzer** — Auto mode uses Gemini AI (`gemini-helium`) when a valid key and internet connection work, automatically falling back to the deterministic local software knowledge base on timeout, offline state, or invalid key.
- **Professional Windows Setup Installer** — custom app icon, wizard sidebar banner, header banner, license screen, install-directory picker, Desktop & Start Menu shortcuts, and single-instance protection.
- **Built-in Auto-Updates** — checks GitHub Releases automatically on launch, shows an in-app update banner with live download progress and release notes, and works with either a single `DiskScope-Setup-<version>-x64.exe` upload or optional `latest.yml` + `.blockmap` delta metadata.
- **High-Risk & Blocked Review UI** — expandable review lists inside the Cleanup Queue show exact paths, rule titles, and reasons with per-item **Inspect** / **Remove** and one-click **Remove high-risk / Remove blocked** actions.
- **Native Folder Picker & Normalized Custom Paths** — desktop **Scan Local Folder** opens the native OS dialog directly, while pasted paths handle quotes, `~`, Windows env vars (`%TEMP%`), and bare drive letters (`D:` → `D:\`).
- **Light & Dark Themes** — crisp technical UI matched to desktop lighting preferences.

---

## Installation (Windows Setup)

1. Download the latest **`DiskScope-Setup-1.2.0-x64.exe`** from the [Releases](../../releases) page.
2. Run the setup wizard:
   - Review the MIT license
   - Choose your preferred installation folder (default: per-user `LocalAppData\Programs\DiskScope` — no forced admin prompt)
   - Optionally keep Desktop & Start Menu shortcuts enabled
3. Launch **DiskScope**!
   - *(Optional)* Right-click **DiskScope → Run as administrator** whenever you want hardware SMART temperature, wear percentage, and power-on hours.
   - *(Optional)* Open **Settings** to paste a Gemini API key if you want online AI impact summaries alongside the built-in offline engine.

---

## Build From Source

### Prerequisites
- **Node.js 20 LTS** or newer (22 LTS recommended)
- **npm 10+** (or **Bun**)

### Development Mode (Browser)
```bash
git clone https://github.com/<your-username>/DiskScope.git
cd DiskScope
npm install
npm run dev
```
Open `http://localhost:3000`.

### Desktop App (Electron)
```bash
# Build frontend (dist/) + bundled local backend (dist-server/server.cjs)
npm run build:electron

# Launch the Electron desktop app
npm run electron:start
```

### Build the Windows Setup Installer (`.exe`)
The installer is preconfigured in `electron-builder.yml` with custom icon (`electron/icon.ico`), sidebar banner (`build-assets/installerSidebar.bmp`), header banner (`build-assets/installerHeader.bmp`), MIT license dialog, and install-path selection.

> Close any running instance of `DiskScope.exe` before rebuilding to avoid Windows `EBUSY` file locks.

```bash
npm run desktop:win
```
Output: `release/DiskScope-Setup-1.2.0-x64.exe`.

For unpacked testing without building the installer:
```bash
npm run desktop:dir
```

### Scripts Reference
| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Vite + Express development server on port 3000 |
| `npm run test` | Run all 25 unit, safety, incremental-arena, and integration tests |
| `npm run lint` | Run TypeScript strict type check (`tsc --noEmit`) |
| `npm run build` | Build production frontend (`dist/`) |
| `npm run build:server` | Bundle Express backend for Electron (`dist-server/server.cjs`) |
| `npm run build:electron` | Build both `dist/` and `dist-server/server.cjs` |
| `npm run electron:start` | Launch the desktop app locally |
| `npm run desktop:win` | Package Windows NSIS Setup Installer (`.exe`) |
| `npm run desktop:pack` | Package installer for the current host platform |

---

## Privacy, Safety & Security Model

- **100% local by default** — scans, telemetry, duplicate hashing, and cleanup stay entirely on your computer. No analytics, tracking, or background cloud uploads.
- **API keys stay strictly server-side** — your optional Gemini API key is stored locally in `~/.diskscope/settings.json` (with restricted file permissions), never returned raw to the browser, and displayed masked (`••••xxxx`).
- **Hard-enforced safety boundaries** — critical OS, driver, registry, and runtime dependency files are blocked on the backend *even if a delete command is issued directly*.
- **Electron sandbox hardening** — `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, single-instance lock, loopback-only embedded server (`127.0.0.1:0`), origin-locked navigation, and safe environment-variable argument passing for OS Recycle Bin operations.

See [SECURITY.md](SECURITY.md) for reporting guidelines and details.

---

## Documentation

- [System Requirements](docs/SYSTEM_REQUIREMENTS.md)
- [Architecture & Performance Design](docs/ARCHITECTURE.md)
- [Release & Packaging Guide](docs/RELEASE_GUIDE.md)
- [Contributing](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

---

## License

Free and open-source software released under the [MIT License](LICENSE).
Copyright © 2026 **Darshana Wishwajith** (Darshanawishwajith494@gmail.com).
