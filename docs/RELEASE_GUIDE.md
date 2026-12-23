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

## 4. Publish on GitHub Releases (with Auto-Updates)

DiskScope uses `electron-updater` configured in `electron-builder.yml` (`publish: provider: github`, `releaseType: release`, `vPrefixedTagName: true`).

1. Make sure your GitHub repository is linked via `git remote origin` (or explicitly add `owner:` and `repo:` under `publish:` in `electron-builder.yml` or `"repository"` in `package.json`).
2. Bump `version` in `package.json` and `electron/preload.cjs`, and update `CHANGELOG.md`.
3. Build the Windows installer (`npm run desktop:win`). `electron-builder` embeds `resources/app-update.yml` inside the app and outputs the update metadata files in `release/`.
4. Commit and push to your GitHub repository.
5. Create a **published** GitHub Release with a matching `v`-prefixed tag (e.g. `v1.1.0`, `v1.2.0`):
   - Paste release notes summarizing features, fixes, and minimum Windows requirements (shown in-app when users receive the update).
   - Upload **`release/DiskScope-Setup-<version>-x64.exe`** — this single binary is all users ever download, and DiskScope's built-in GitHub Releases updater automatically detects and installs updates directly from it.
   - *(Optional, for faster delta updates)* You may also attach `release/DiskScope-Setup-<version>-x64.exe.blockmap` and `release/latest.yml`.
   - *(Optional)* Attach a SHA-256 checksum generated via PowerShell:
     ```powershell
     Get-FileHash release\DiskScope-Setup-1.1.0-x64.exe -Algorithm SHA256
     ```

Installed copies of DiskScope automatically check GitHub Releases shortly after startup (and manually from **Settings → Software Updates**). Users are notified when a newer release exists, can download it with live progress, and click **Restart & Install**.


