# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| 1.2.x | Yes |
| 1.1.x | Security fixes only |
| < 1.1.0 | No |

## Security Architecture Highlights

- **Local-only backend**: The embedded Express engine binds exclusively to `127.0.0.1` on an ephemeral port in Electron desktop mode.
- **API key protection**: Optional Gemini API keys are stored only on the local backend (`~/.diskscope/settings.json` with restrictive permissions), never returned raw to the frontend, and never placed in `localStorage`.
- **Pre-delete enforcement**: Critical OS, driver, registry, installer, Git, credential, and runtime files are blocked server-side even when deletion is explicitly requested. Symlink targets are resolved and validated before deletion.
- **Verified auto-updates**: All desktop IPC calls verify the sender origin without exposing raw `ipcRenderer`; release notes are sanitized to plain text; prereleases and downgrades are disabled; fallback downloads allow only HTTPS GitHub hosts with size, PE header, and SHA-256 digest checks (when provided).
- **Safe OS integration**: PowerShell Recycle Bin calls pass paths via environment variables rather than string interpolation, and Electron runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and origin-locked navigation.

## Reporting a Vulnerability

If you discover a security vulnerability, please email **Darshanawishwajith494@gmail.com** with reproduction details instead of opening a public issue. We will respond as quickly as possible and coordinate a fix before public disclosure.
