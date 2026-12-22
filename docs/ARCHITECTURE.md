# DiskScope Architecture & Performance Design

## Overview

DiskScope runs the exact same engine whether launched in a browser (`npm run dev`) or packaged as a native desktop application (Electron):

```
┌──────────────────────────────────────────────────────────┐
│ Electron Main Process (electron/main.cjs)                │
│  • Single-instance lock                                  │
│  • Sandboxed BrowserWindow (contextIsolation, no node)   │
│  • Origin-locked navigation & safe external links        │
│  • Native Recycle Bin hook (shell.trashItem)             │
└───────────────────────────┬──────────────────────────────┘
                            │ embeds on 127.0.0.1:0
┌───────────────────────────▼──────────────────────────────┐
│ Local Express Engine (dist-server/server.cjs / server.ts)│
│  • /api/devices          physical drives + SMART health  │
│  • /api/telemetry/stream live R/W MB/s, IOPS & temp SSE  │
│  • /api/scan/stream      bounded streaming BFS scanner   │
│  • /api/duplicates       3-stage exact duplicate hash    │
│  • /api/cleanup(/stream) safety-enforced real cleanup    │
│  • /api/analyze          Auto / AI / Offline summaries   │
│  • /api/settings         local masked key & rules store  │
└───────────────────────────┬──────────────────────────────┘
                            │ HTTP / SSE (loopback only)
┌───────────────────────────▼──────────────────────────────┐
│ React 19 + TypeScript Frontend (dist/)                   │
│  • IncrementalArenaBuilder (O(depth) streaming updates)  │
│  • Squarified Treemap & Concentric Sunburst              │
│  • Pre-Delete Safety Engine (UI + Backend parity)        │
│  • Offline Impact Knowledge Base + AI Inspector Drawer   │
│  • Animated Cleanup Drawer & Real-Time Progress Stream   │
└──────────────────────────────────────────────────────────┘
```

## Scan Performance & Low-Resource Engineering

In earlier versions, streaming scans could spike CPU and memory because the frontend rebuilt the entire `ArenaNode` tree from scratch on every batch (`O(N²)`) while the backend opened up to 512 concurrent `lstat()` calls.

Version **1.1.0** resolves both bottlenecks:

1. **`IncrementalArenaBuilder` (`src/engine/arenaTree.ts`)**
   - Classifies and inserts each discovered file/directory **once**.
   - Reconciles out-of-order parent/child batches automatically.
   - Propagates byte sizes, file counts, dir counts, and modified times up the ancestor chain in **O(depth)**.
   - Sorts and updates dominant categories only for *dirty* directories when a snapshot is requested.
2. **Adaptive UI Throttling (`src/engine/liveScanner.ts` + `src/App.tsx`)**
   - Shows the first batch immediately (<200 ms) so users never stare at a blank loader.
   - Scales snapshot intervals as the tree grows (`600ms → 1100ms → 1800ms → 2500ms`).
   - Wraps partial volume updates in React `startTransition` so scrolling, folder navigation, and **Stop & Use Results** stay responsive.
3. **Low-Overhead Streaming Backend (`server.ts`)**
   - Adaptive worker pool: `Math.min(6, Math.max(2, Math.floor(cpuCount / 2)))` with `STAT_CHUNK_SIZE = 10` avoids saturating libuv's thread pool or thrashing HDDs.
   - Periodic BFS queue compaction (`splice(0, qIdx)`) keeps memory flat during large scans.
   - Cooperative `setImmediate()` event-loop yields keep telemetry, settings, and stop/cancel calls instant.
   - SSE `res.write()` backpressure (`drain` listener) prevents runaway buffer growth when the renderer is busy.

## Pre-Delete Safety Engine (`src/engine/safetyEngine.ts`)

Every deletion command passes through a deterministic safety engine on **both** the client (warnings + override UI) and server (final enforcement):

- **`blocked`** (hard-blocked even if commanded directly): OS system folders, Windows registry hives, `Windows\Installer`, `ProgramData\Package Cache`, DPAPI/Crypto stores, kernel drivers (`.sys`), macOS Keychains/LaunchDaemons, Linux package manager DBs/systemd, Git repository core, SSH/GPG private keys, core runtime libraries (`vcruntime*.dll`, `msvcp*.dll`, `app.asar`, etc.), and symlinks pointing into protected targets.
- **`high-risk`** (requires explicit confirmation checkbox): browser profile databases (saved passwords, bookmarks, cookies), application `.dll`/`.so`/`.dylib`/executables, persistent SQLite/DB stores (outside temp folders), `.env`/certificate files, WSL/Docker/VM disk images, installed game directories, and project manifests (`package.json`, lockfiles, etc.).
- **`caution`**: build outputs (`node_modules`, `.next`, `dist`, `target`), virtualenvs, installers, and general user files.
- **`safe`**: verified temporary files, caches, rotated logs, and crash dumps.

## Dual AI + Offline Impact Analyzer

- **Offline Engine** (`src/engine/offlineAnalyzer.ts`): zero-network deterministic knowledge base with sibling/extension heuristics — instantaneous and always available.
- **AI Mode** (`server.ts` `/api/analyze`): uses `@google/genai` (`gemini-helium`) with strict JSON schema output, `store: false`, 12s timeout, and a 5-minute in-memory cache.
- **Auto Mode** (default): tries Gemini AI when a key and internet connection are available and transparently falls back to the Offline Engine with an explanation notice if anything fails.
