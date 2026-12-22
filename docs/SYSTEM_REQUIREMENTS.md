# System Requirements

DiskScope is designed to remain fast, cool, and stable across everyday laptops, older desktops with mechanical HDDs, and modern NVMe workstations.

## Windows

| Spec | Minimum | Recommended |
| :--- | :--- | :--- |
| **OS** | Windows 10 64-bit (version 1809 or newer) / Windows 11 64-bit | Windows 11 64-bit (latest feature update) |
| **Architecture** | x64 (`x86_64`) | x64 (`x86_64`) |
| **CPU** | 2 cores @ 1.6 GHz | 4+ cores @ 2.4 GHz or faster |
| **RAM** | **4 GB** | **8 GB or more** |
| **Disk Space** | **350 MB** free for app installation | **1 GB+** free on an SSD |
| **Display** | 1280 × 720 (app minimum window: 980 × 640) | 1920 × 1080 or higher |
| **Network** | Offline capable (no internet required) | Broadband internet (optional, for Gemini AI file summaries) |
| **Account Privileges** | Standard user account | Administrator *(optional — unlocks SMART temperature, wear %, and power-on hours)* |

### Notes for Older Windows Machines (HDD / 4 GB RAM)
- DiskScope automatically scales background scanning workers between **2 and 6** based on logical CPU cores and caps parallel `lstat` requests per batch (`10`), preventing hard-drive thrashing and UI freezes.
- You can click **Stop & Use Results** at any time during a scan to inspect and clean already-discovered files immediately.
- If a full drive scan exceeds the `100,000`-node safety cap, DiskScope stops gracefully and keeps the UI responsive — drill into or scan a specific folder (e.g., `C:\Users\<You>\Downloads` or `AppData`) for exact subfolder totals.

## macOS (Source Build)
- macOS 12 Monterey or newer (Apple Silicon `arm64` or Intel `x64`)
- 4 GB RAM minimum (8 GB recommended)
- 350 MB free disk space
- Optional: `smartmontools` (`brew install smartmontools`) for extended SMART attributes

## Linux (Source Build)
- Modern 64-bit distribution (Ubuntu 20.04+, Debian 11+, Fedora 36+, Arch)
- glibc 2.31+
- 4 GB RAM minimum (8 GB recommended)
- 350 MB free disk space
- Optional: `smartmontools` or `nvme-cli` for SMART health and temperature telemetry

## Optional AI Mode Requirements
- **Offline Mode** works completely without an API key or internet connection.
- **Auto Mode** (default) uses Gemini AI only when a valid API key and working internet connection are available, and falls back to the Offline Engine automatically on timeout, rate limits, or offline environments.
- **AI Mode** requires a valid Gemini API key configured in **Settings → AI API Key (Gemini)** and outbound HTTPS access.
