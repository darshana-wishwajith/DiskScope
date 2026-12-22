# Release & Windows Installer Packaging Guide

This guide covers building the customized Windows setup installer (`.exe`) and publishing a clean open-source GitHub release.

## 1. Custom Installer Assets

The NSIS setup wizard is configured in `electron-builder.yml`:

| Asset | Path | Spec |
| :--- | :--- | :--- |
| App / Setup / Uninstall Icon | `electron/icon.ico` | Multi-size Windows ICO (16–256 px) |
| Sidebar Wizard Banner | `build-assets/installerSidebar.bmp` | 164 × 314, 24-bit uncompressed BMP |
| Header Banner | `build-assets/installerHeader.bmp` | 150 × 57, 24-bit uncompressed BMP |
| License Screen | `LICENSE` | MIT License |
| Output Filename | `release/DiskScope-Setup-<version>-x64.exe` | Per-user install with custom folder picker |

## 2. Pre-Release Checklist

Run all checks locally before tagging a release:

```bash
npm run test
npm run lint
npm run build:electron
node --check electron/main.cjs
node --check electron/preload.cjs
```

Confirm all tests pass and no local secrets (`.env`, API keys, `~/.diskscope/settings.json`) are tracked in git.

## 3. Build the Windows Installer (`.exe`)

1. Close any running `DiskScope.exe` process so Windows does not lock `app.asar` (`EBUSY` error).
2. Run:
   ```bash
   npm run desktop:win
   ```
3. Verify the generated installer in `release/DiskScope-Setup-1.1.0-x64.exe`.
4. Test installing, launching, scanning a folder, inspecting a file (Offline + Auto modes), cleaning a disposable temp file to the Recycle Bin, and uninstalling cleanly.

## 4. Publish on GitHub Releases

1. Bump `version` in `package.json` and `electron/preload.cjs`, and update `CHANGELOG.md`.
2. Commit and push to your GitHub repository.
3. Create a tag and GitHub Release (e.g. `v1.1.0`):
   - Paste release notes summarizing features, optimizations, and minimum Windows requirements.
   - Upload `release/DiskScope-Setup-1.1.0-x64.exe`.
   - *(Optional)* Attach a SHA-256 checksum generated via PowerShell:
     ```powershell
     Get-FileHash release\DiskScope-Setup-1.1.0-x64.exe -Algorithm SHA256
     ```
