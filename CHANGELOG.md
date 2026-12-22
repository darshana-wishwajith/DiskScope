# Changelog

All notable changes to DiskScope are documented in this file.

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
