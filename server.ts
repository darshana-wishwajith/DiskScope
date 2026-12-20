import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkProtectedPath } from './src/engine/guardrails.ts';
import type { OperatingSystem } from './src/engine/types.ts';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PARTIAL_CHUNK_BYTES = 64 * 1024;
const VIRTUAL_LINUX_MOUNTS = new Set(['/proc', '/sys', '/dev', '/run']);
const TRASH_ROOT = path.join(os.tmpdir(), 'diskscope-session-trash');

function getHostOS(): OperatingSystem {
  const p = process.platform;
  if (p === 'win32') return 'windows';
  if (p === 'darwin') return 'macos';
  return 'linux';
}

interface RealDrivePayload {
  id: string;
  label: string;
  mountPath: string;
  fileSystem: string;
  totalCapacityBytes: number;
  usedBytes: number;
  freeBytes: number;
  kind: 'mount' | 'directory';
}

interface TrashRecord {
  entryId: string;
  items: Array<{ originalPath: string; trashPath: string; isDir: boolean; size: number }>;
}

const serverTrashRecords = new Map<string, TrashRecord>();

async function getStatFsBytes(targetPath: string): Promise<{ total: number; used: number; free: number } | null> {
  try {
    const stat = await fsp.statfs(targetPath);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    const used = Math.max(0, total - free);
    return { total, used, free };
  } catch {
    return null;
  }
}

async function listRealDrives(): Promise<{
  os: OperatingSystem;
  hostname: string;
  defaultPath: string;
  drives: RealDrivePayload[];
}> {
  const hostOs = getHostOS();
  const cwd = path.resolve(process.cwd());
  const home = path.resolve(os.homedir());
  const tmp = path.resolve(os.tmpdir());
  const drives: RealDrivePayload[] = [];
  const seenMounts = new Set<string>();

  if (hostOs === 'windows') {
    try {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-Command',
        'Get-PSDrive -PSProvider FileSystem | Select-Object Name,Root,Used,Free | ConvertTo-Json -Compress',
      ], { timeout: 5000 });
      const parsed = JSON.parse(stdout || '[]');
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of arr) {
        if (!item?.Root) continue;
        const used = Number(item.Used ?? 0);
        const free = Number(item.Free ?? 0);
        drives.push({
          id: `mount:${item.Root}`,
          label: `Local Disk (${item.Name}:)`,
          mountPath: item.Root,
          fileSystem: 'NTFS',
          totalCapacityBytes: used + free,
          usedBytes: used,
          freeBytes: free,
          kind: 'mount',
        });
        seenMounts.add(item.Root);
      }
    } catch {
      // Fall back to statfs on cwd root
    }
  } else {
    let stdout = '';
    try {
      const res = await execFileAsync('df', ['-Pk'], { timeout: 5000 });
      stdout = res.stdout;
    } catch (err) {
      // On containerized Linux, df may exit non-zero for one unreadable mount while still printing valid lines.
      stdout = (err as { stdout?: string })?.stdout ?? '';
    }
    const lines = stdout.split('\n').slice(1);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 6) continue;
      const blocksKb = Number(parts[1]);
      const usedKb = Number(parts[2]);
      const availKb = Number(parts[3]);
      const mount = parts.slice(5).join(' ');
      if (!mount || seenMounts.has(mount)) continue;
      if (mount === '/dev' || mount === '/dev/shm' || mount.startsWith('/proc') || mount.startsWith('/sys')) {
        continue;
      }
      if (!Number.isFinite(blocksKb) || blocksKb <= 0) continue;
      seenMounts.add(mount);
      drives.push({
        id: `mount:${mount}`,
        label: mount === '/' ? 'Root Filesystem (/)' : mount,
        mountPath: mount,
        fileSystem: parts[0] === 'none' ? 'overlay' : parts[0].split('/').pop() || 'fs',
        totalCapacityBytes: blocksKb * 1024,
        usedBytes: usedKb * 1024,
        freeBytes: availKb * 1024,
        kind: 'mount',
      });
    }
  }

  // Add real quick-access directories (project workspace, home, tmp) with live statfs totals.
  const quickDirs = [
    { label: `Workspace (${path.basename(cwd)})`, dir: cwd },
    { label: `Home (${path.basename(home) || 'home'})`, dir: home },
    { label: 'Temp Directory', dir: tmp },
  ];

  const addedDirs = new Set<string>();
  const quickEntries: RealDrivePayload[] = [];
  for (const q of quickDirs) {
    if (addedDirs.has(q.dir)) continue;
    try {
      await fsp.access(q.dir, fs.constants.R_OK);
      const fsBytes = await getStatFsBytes(q.dir);
      addedDirs.add(q.dir);
      quickEntries.push({
        id: `dir:${q.dir}`,
        label: q.label,
        mountPath: q.dir,
        fileSystem: hostOs === 'macos' ? 'APFS' : hostOs === 'windows' ? 'NTFS' : 'ext4',
        totalCapacityBytes: fsBytes?.total ?? 0,
        usedBytes: fsBytes?.used ?? 0,
        freeBytes: fsBytes?.free ?? 0,
        kind: 'directory',
      });
    } catch {
      // Skip inaccessible dir
    }
  }

  const combined = [...quickEntries, ...drives.filter((d) => !addedDirs.has(d.mountPath))];
  return {
    os: hostOs,
    hostname: os.hostname(),
    defaultPath: cwd,
    drives: combined,
  };
}

async function computeFileSha256(filePath: string, size: number, partialOnly: boolean): Promise<string> {
  if (partialOnly && size > PARTIAL_CHUNK_BYTES * 2) {
    const handle = await fsp.open(filePath, 'r');
    try {
      const headBuf = Buffer.alloc(PARTIAL_CHUNK_BYTES);
      const tailBuf = Buffer.alloc(PARTIAL_CHUNK_BYTES);
      const headRead = await handle.read(headBuf, 0, PARTIAL_CHUNK_BYTES, 0);
      const tailRead = await handle.read(tailBuf, 0, PARTIAL_CHUNK_BYTES, Math.max(0, size - PARTIAL_CHUNK_BYTES));
      const h = crypto.createHash('sha256');
      h.update(headBuf.subarray(0, headRead.bytesRead));
      h.update(tailBuf.subarray(0, tailRead.bytesRead));
      return h.digest('hex').slice(0, 16);
    } finally {
      await handle.close();
    }
  }

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').slice(0, 16)));
  });
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // 1. Real mounted drives & quick scan directories
  app.get('/api/drives', async (_req: Request, res: Response) => {
    try {
      const payload = await listRealDrives();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Failed to read mounted drives' });
    }
  });

  // 2. Real-time streaming filesystem scan (SSE)
  app.get('/api/scan/stream', async (req: Request, res: Response) => {
    const requestedPath = String(req.query.path || process.cwd());
    const maxNodes = Math.min(180_000, Math.max(1000, Number(req.query.maxNodes) || 60_000));
    const rootPath = path.resolve(requestedPath);
    const hostOs = getHostOS();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    req.on('close', () => {
      aborted = true;
    });

    const emit = (event: string, data: unknown) => {
      if (aborted || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const rootStat = await fsp.lstat(rootPath);
      if (!rootStat.isDirectory()) {
        emit('error', { message: `Path is not a directory: ${rootPath}` });
        res.end();
        return;
      }

      const start = performance.now();
      const fsBytes = await getStatFsBytes(rootPath);
      const nodes: Array<{
        id: number;
        parentId: number | null;
        name: string;
        path: string;
        isDir: boolean;
        size: number;
        lastModified: number;
      }> = [
        {
          id: 0,
          parentId: null,
          name: rootPath === '/' ? '/' : path.basename(rootPath) || rootPath,
          path: rootPath,
          isDir: true,
          size: 0,
          lastModified: rootStat.mtimeMs,
        },
      ];

      const queue: Array<{ id: number; dirPath: string }> = [{ id: 0, dirPath: rootPath }];
      let nextId = 1;
      let filesScanned = 0;
      let foldersScanned = 1;
      let bytesScanned = 0;
      let truncated = false;
      let lastEmit = performance.now();

      emit('progress', {
        phase: 'enumerating',
        percent: 5,
        filesScanned: 0,
        foldersScanned: 1,
        bytesScanned: 0,
        filesPerSecond: 0,
        currentPath: rootPath,
        elapsedMs: 1,
      });

      while (queue.length > 0 && !aborted) {
        if (nodes.length >= maxNodes) {
          truncated = true;
          break;
        }
        const current = queue.shift()!;

        // Skip virtual pseudo-filesystems on Linux when walking from /
        if (hostOs === 'linux' && VIRTUAL_LINUX_MOUNTS.has(current.dirPath) && rootPath === '/') {
          continue;
        }

        let dir: fs.Dir;
        try {
          dir = await fsp.opendir(current.dirPath, { bufferSize: 128 });
        } catch {
          continue;
        }

        try {
          for await (const dirent of dir) {
            if (aborted) break;
            if (nodes.length >= maxNodes) {
              truncated = true;
              break;
            }
            if (dirent.isSymbolicLink()) continue;

            const fullPath = path.join(current.dirPath, dirent.name);
            if (hostOs === 'linux' && VIRTUAL_LINUX_MOUNTS.has(fullPath) && rootPath === '/') {
              continue;
            }

            if (dirent.isDirectory()) {
              const id = nextId++;
              let mtime = Date.now();
              try {
                const st = await fsp.lstat(fullPath);
                mtime = st.mtimeMs;
              } catch {
                // Keep fallback mtime
              }
              nodes.push({
                id,
                parentId: current.id,
                name: dirent.name,
                path: fullPath,
                isDir: true,
                size: 0,
                lastModified: mtime,
              });
              foldersScanned++;
              queue.push({ id, dirPath: fullPath });
            } else if (dirent.isFile()) {
              try {
                const st = await fsp.lstat(fullPath);
                nodes.push({
                  id: nextId++,
                  parentId: current.id,
                  name: dirent.name,
                  path: fullPath,
                  isDir: false,
                  size: st.size,
                  lastModified: st.mtimeMs,
                });
                filesScanned++;
                bytesScanned += st.size;
              } catch {
                continue;
              }
            }

            const now = performance.now();
            if (now - lastEmit >= 65) {
              const elapsedMs = Math.max(1, now - start);
              const pct = Math.min(95, Math.round((nodes.length / Math.max(1, nodes.length + queue.length * 4)) * 92));
              emit('progress', {
                phase: 'enumerating',
                percent: Math.max(6, pct),
                filesScanned,
                foldersScanned,
                bytesScanned,
                filesPerSecond: Math.round((filesScanned / elapsedMs) * 1000),
                currentPath: fullPath,
                elapsedMs,
              });
              lastEmit = now;
            }
          }
        } catch {
          // Directory read interrupted or permission error
        }
      }

      if (aborted) {
        res.end();
        return;
      }

      const durationMs = Math.max(1, performance.now() - start);
      emit('progress', {
        phase: 'indexing',
        percent: 98,
        filesScanned,
        foldersScanned,
        bytesScanned,
        filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
        currentPath: 'Finalizing flat arena index',
        elapsedMs: durationMs,
      });

      emit('complete', {
        meta: {
          id: `live:${rootPath}`,
          label: rootPath === '/' ? 'Root Filesystem (/)' : path.basename(rootPath) || rootPath,
          mountPath: rootPath,
          os: hostOs,
          fileSystem: hostOs === 'macos' ? 'APFS' : hostOs === 'windows' ? 'NTFS' : 'ext4',
          totalCapacityBytes: fsBytes?.total ?? Math.max(bytesScanned, 1),
          usedBytes: bytesScanned,
          durationMs,
          filesScanned,
          foldersScanned,
          filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
          truncated,
        },
        nodes,
      });
      res.end();
    } catch (err) {
      emit('error', { message: (err as Error).message || 'Failed to scan directory' });
      res.end();
    }
  });

  // 3. Real 3-stage duplicate detection (size -> 64 KiB head+tail partial SHA-256 -> full SHA-256)
  app.post('/api/duplicates', async (req: Request, res: Response) => {
    const start = performance.now();
    try {
      const items = (req.body?.files ?? []) as Array<{ id: number; path: string; size: number }>;
      const minSize = Math.max(1, Number(req.body?.minSizeBytes) || 1024);

      const sizeBuckets = new Map<number, Array<{ id: number; path: string; size: number }>>();
      let totalFilesExamined = 0;

      for (const item of items) {
        if (!item || typeof item.path !== 'string' || item.size < minSize) continue;
        totalFilesExamined++;
        const list = sizeBuckets.get(item.size);
        if (list) list.push(item);
        else sizeBuckets.set(item.size, [item]);
      }

      let uniqueSizeEliminated = 0;
      let sizeBucketCandidates = 0;
      let bytesSkippedByPipeline = 0;
      const sizeCandidates: Array<{ id: number; path: string; size: number }> = [];

      for (const bucket of sizeBuckets.values()) {
        if (bucket.length < 2) {
          uniqueSizeEliminated += 1;
          bytesSkippedByPipeline += bucket[0].size;
        } else {
          sizeBucketCandidates += bucket.length;
          for (const f of bucket) sizeCandidates.push(f);
        }
      }

      const partialBuckets = new Map<string, { partialHash: string; items: Array<{ id: number; path: string; size: number }> }>();
      for (const f of sizeCandidates) {
        try {
          const pHash = await computeFileSha256(f.path, f.size, true);
          if (f.size > PARTIAL_CHUNK_BYTES * 2) {
            bytesSkippedByPipeline += f.size - PARTIAL_CHUNK_BYTES * 2;
          }
          const key = `${f.size}:${pHash}`;
          const existing = partialBuckets.get(key);
          if (existing) existing.items.push(f);
          else partialBuckets.set(key, { partialHash: pHash, items: [f] });
        } catch {
          // Skip unreadable file
        }
      }

      let partialHashEliminated = 0;
      let partialHashCandidates = 0;
      let confirmedDuplicateFiles = 0;
      let totalWastedBytes = 0;
      const groups: Array<{
        groupId: string;
        fileSize: number;
        partialHash: string;
        fullHash: string;
        nodeIds: number[];
        wastedBytes: number;
        stageConfirmed: 'partial+full';
      }> = [];

      for (const entry of partialBuckets.values()) {
        if (entry.items.length < 2) {
          partialHashEliminated += 1;
          continue;
        }
        partialHashCandidates += entry.items.length;

        const fullBuckets = new Map<string, Array<{ id: number; path: string; size: number }>>();
        for (const f of entry.items) {
          try {
            const fHash = await computeFileSha256(f.path, f.size, false);
            const list = fullBuckets.get(fHash);
            if (list) list.push(f);
            else fullBuckets.set(fHash, [f]);
          } catch {
            // Skip unreadable
          }
        }

        for (const [fHash, matches] of fullBuckets.entries()) {
          if (matches.length < 2) continue;
          const fileSize = matches[0].size;
          const wastedBytes = fileSize * (matches.length - 1);
          confirmedDuplicateFiles += matches.length - 1;
          totalWastedBytes += wastedBytes;
          groups.push({
            groupId: `dup-${fileSize}-${fHash}`,
            fileSize,
            partialHash: entry.partialHash,
            fullHash: fHash,
            nodeIds: matches.map((m) => m.id),
            wastedBytes,
            stageConfirmed: 'partial+full',
          });
        }
      }

      groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
      res.json({
        groups,
        stats: {
          totalFilesExamined,
          uniqueSizeEliminated,
          sizeBucketCandidates,
          partialHashEliminated,
          partialHashCandidates,
          confirmedGroups: groups.length,
          confirmedDuplicateFiles,
          totalWastedBytes,
          bytesSkippedByPipeline,
          elapsedMs: Math.max(0.1, performance.now() - start),
        },
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Duplicate scan failed' });
    }
  });

  // 4. Safe real cleanup with server-side guardrail enforcement & reversible session Trash
  app.post('/api/cleanup', async (req: Request, res: Response) => {
    const targets = (req.body?.targets ?? []) as string[];
    const mode = req.body?.mode === 'permanent' ? 'permanent' : 'trash';
    const hostOs = getHostOS();
    const cwd = path.resolve(process.cwd());

    const removed: string[] = [];
    const blocked: Array<{ path: string; reason: string }> = [];
    const errors: Array<{ path: string; message: string }> = [];
    const trashItems: TrashRecord['items'] = [];
    const entryId = `trash-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    if (mode === 'trash') {
      await fsp.mkdir(path.join(TRASH_ROOT, entryId), { recursive: true });
    }

    for (const raw of targets) {
      if (typeof raw !== 'string') continue;
      const target = path.resolve(raw);
      const guard = checkProtectedPath(target, hostOs);
      if (guard.isProtected) {
        blocked.push({ path: target, reason: guard.reason ?? 'Protected system path' });
        continue;
      }
      if (target === cwd) {
        blocked.push({ path: target, reason: 'Cannot delete the active application directory.' });
        continue;
      }

      try {
        const st = await fsp.lstat(target);
        if (mode === 'trash') {
          const dest = path.join(TRASH_ROOT, entryId, `${crypto.randomBytes(4).toString('hex')}-${path.basename(target)}`);
          await fsp.rename(target, dest);
          trashItems.push({ originalPath: target, trashPath: dest, isDir: st.isDirectory(), size: st.size });
        } else {
          await fsp.rm(target, { recursive: true, force: true });
        }
        removed.push(target);
      } catch (err) {
        errors.push({ path: target, message: (err as Error).message });
      }
    }

    if (mode === 'trash' && trashItems.length > 0) {
      serverTrashRecords.set(entryId, { entryId, items: trashItems });
    }

    res.json({
      entryId: mode === 'trash' && trashItems.length > 0 ? entryId : null,
      removed,
      blocked,
      errors,
    });
  });

  // 5. Restore real files from session Trash
  app.post('/api/restore', async (req: Request, res: Response) => {
    const entryId = String(req.body?.entryId || '');
    const record = serverTrashRecords.get(entryId);
    if (!record) {
      res.status(404).json({ error: 'Trash entry not found or already restored.' });
      return;
    }

    const restored: string[] = [];
    const errors: Array<{ path: string; message: string }> = [];

    for (const item of record.items) {
      try {
        await fsp.mkdir(path.dirname(item.originalPath), { recursive: true });
        await fsp.rename(item.trashPath, item.originalPath);
        restored.push(item.originalPath);
      } catch (err) {
        errors.push({ path: item.originalPath, message: (err as Error).message });
      }
    }

    serverTrashRecords.delete(entryId);
    res.json({ restored, errors });
  });

  // Mount Vite dev middlewares in development or serve built dist/ in production
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`DiskScope live server listening on http://${HOST}:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start DiskScope server:', err);
  process.exit(1);
});
