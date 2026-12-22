# Contributing to DiskScope

Thank you for helping improve DiskScope!

## Getting Started

1. Fork the repository and clone your fork.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the dev server:
   ```bash
   npm run dev
   ```
4. Before submitting a pull request, verify:
   ```bash
   npm run test
   npm run lint
   npm run build:electron
   ```

## Guidelines

- **Safety first**: Never bypass or weaken `src/engine/safetyEngine.ts` or `src/engine/guardrails.ts`. Any new deletion or cleanup behavior must include unit tests.
- **No fabricated telemetry**: Never add dummy/mock drive readings or placeholder SMART data.
- **Keep resource usage low**: Avoid full-tree `O(N)` rebuilds during live streaming scans; use `IncrementalArenaBuilder` and bound disk I/O concurrency.
- **Privacy & secrets**: Never commit `.env` files, API keys, or personal paths.

## Reporting Bugs & Suggesting Features

Open a GitHub Issue including your OS version, DiskScope version, drive type (NVMe/SSD/HDD), and steps to reproduce.
