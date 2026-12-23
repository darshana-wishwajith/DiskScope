# Changelog

All notable changes to DiskScope are documented in this file.

## [1.2.0] — 2026-12-22

### Added
- **Built-in Auto-Updates via GitHub Releases**: Automatic update check shortly after launch with an in-app notification banner (`UpdateBanner`), live download progress (percentage, size, transfer speed), plain-text sanitized release notes preview, and one-click **Restart & Install** from the banner or **Settings → Software Updates**.
- **Single-`.exe` GitHub Releases Updater**: Works seamlessly when only `DiskScope-Setup-<version>-x64.exe` is attached to a GitHub Release (with automatic HTTPS GitHub host allowlisting, size validation, Windows PE `MZ` header verification, and SHA-256 digest checks when provided). Still supports `latest.yml` + `.blockmap` differential delta updates whenever attached.
- **High-Risk & Blocked File Review in Cleanup Queue**: Both the red **Blocked** and amber **High-risk** alerts now include an expandable **Review files** list showing each flagged item's exact name, full path, size, safety rule title, and reason—plus per-item **Inspect** and **Remove** buttons and one-click **Remove high-risk / Remove blocked**. Added a **Flagged** filter tab and inline row badges in Grouped and Separate queue views.
- **Native Electron Folder Picker**: Added `diskscope:dialog:pick-folder` IPC so clicking **Scan Local Folder** in the desktop app opens the native OS folder dialog with full absolute paths, streaming low-resource scanning, AI/Offline inspection, and native Windows Recycle Bin cleanup.

### Fixed
- **Custom Folder Scanning**: Normalized pasted paths on both client and backend (strips surrounding quotes, expands `~` and Windows environment variables like `%TEMP%`, converts bare drive letters such as `D:` to `D:\`, stops overwriting the input mid-scan, and matches Windows drive mount paths case-insensitively).
- **Cleanup Override Safety Reset**: Automatically resets the high-risk confirmation checkbox whenever the set of high-risk targets in the queue changes.
- **Windows Packaging Schema Compatibility**: Removed the invalid `win.publisherName` key from `electron-builder.yml` so `electron-builder` 26.18.0 validates cleanly, and added `publish` metadata for GitHub Releases.

### Security
- Enforced trusted-sender origin checks on all new desktop IPC handlers (`pick-folder` and updater actions) without exposing raw `ipcRenderer` to the renderer.
- Stripped HTML from release notes before rendering, disabled prereleases and downgrades, restricted fallback update downloads to HTTPS GitHub hosts, and cleanly shut down the embedded local server before launching updates.

## [1.1.0] — 2026-12-22

### Added
- **Pre-Delete Safety Engine**: 30+ protection rules covering OS system folders, registry hives, installers/package caches, kernel drivers, macOS Keychains/LaunchDaemons, Linux package DBs/systemd, Git internals, SSH/crypto keys, symlink target checks, and core runtime dependencies (`vcruntime*.dll`, `app.asar`, etc.). Enforced in both the UI and backend.
- **AI + Offline File & Directory Impact Inspector**: Structured impact summary drawer showing what a file is, which software uses it, purpose, dependencies, deletion effect, recommendation, and auto-regeneration status.
- **Settings Page**: Toggle between **Auto**, **AI**, and **Offline** analysis modes, configure/test/remove an optional Gemini API key on the local backend, and tune Safety Engine defaults.
- **Professional Windows NSIS Installer**: Custom icon (`electron/icon.ico`), custom setup sidebar banner (`164×314`), header banner (`150×57`), license dialog, install folder picker, Desktop/Start Menu shortcuts, and single-instance protection.
- **Open-Source Documentation Suite**: Added cover banner, live app screenshots, MIT License, `docs/SYSTEM_REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, `docs/RELEASE_GUIDE.md`, `CONTRIBUTING.md`, and `SECURITY.md`.

### Improved
- **Major Scanning Performance & Stability Upgrade**:
  - Replaced `O(N²)` full-tree rebuilds during streaming scans with `IncrementalArenaBuilder` (`O(depth)` parent rollups, dirty-only category updates & sorting).
  - Added adaptive snapshot throttling (`600ms → 2500ms`) and React `startTransition` for silky-smooth UI responsiveness during large scans.
  - Bounded backend scan concurrency (`2–6` workers, `10` parallel `lstat` calls/chunk), added periodic BFS queue compaction, SSE backpressure handling, and cooperative `setImmediate()` event-loop yields.
- **Security Hardening**:
  - Passed Windows Recycle Bin target paths safely via environment variable instead of PowerShell string interpolation.
  - Added `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cross-Origin-Resource-Policy: same-origin` headers.
  - Added Electron single-instance lock and origin-locked `will-navigate` guard.
- **Cleanup Experience**: Native Windows Recycle Bin hook (`shell.trashItem()`), zero cross-drive `EXDEV` copies, read-only retry, and smooth GPU-accelerated cleaning progress animations.
