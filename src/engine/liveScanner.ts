import { buildArenaNodes, type ArenaNodeInput } from './arenaTree';
import type {
  BenchmarkResult,
  DeleteMode,
  DevicesResponse,
  DriveType,
  DuplicatePipelineResult,
  OperatingSystem,
  ScanProgress,
  ScanVolume,
  StorageDeviceInfo,
  TelemetryPacket,
} from './types';

function getApiBase(): string {
  if (typeof window !== 'undefined') {
    const override = (window as { __DISKSCOPE_API_BASE__?: string }).__DISKSCOPE_API_BASE__;
    if (typeof override === 'string' && override.trim()) {
      return override.replace(/\/+$/, '');
    }
  }
  return '';
}

function apiUrl(endpoint: string): string {
  return `${getApiBase()}${endpoint}`;
}

class NonJsonApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'NonJsonApiError';
    this.status = status;
  }
}

async function parseJsonResponse<T>(res: Response, endpointLabel: string): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();
  const trimmed = rawText.trimStart();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');

  if (looksLikeHtml || (!contentType.includes('json') && (trimmed.startsWith('<') || trimmed.length === 0))) {
    throw new NonJsonApiError(
      `Live backend API (${endpointLabel}) returned HTML instead of JSON. Restart or wait for the server, then click Retry Live Scan — or use "Scan Local Folder" to analyze files directly.`,
      res.status,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new NonJsonApiError(
      `Live backend API (${endpointLabel}) returned an unreadable response (${res.status}).`,
      res.status,
    );
  }

  if (!res.ok) {
    const errMsg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request to ${endpointLabel} failed (${res.status})`;
    throw new Error(errMsg);
  }

  return parsed as T;
}

interface LegacyDrivesResponse {
  os: OperatingSystem;
  hostname: string;
  defaultPath: string;
  drives: Array<{
    id: string;
    label: string;
    mountPath: string;
    fileSystem: string;
    totalCapacityBytes: number;
    usedBytes: number;
    freeBytes: number;
    kind: 'directory' | 'mount';
  }>;
}

interface DiskScopeNativeWindow {
  diskscopeNative?: {
    listDrives: () => Promise<Array<{ mount: string; label: string; totalBytes: number; freeBytes: number }>>;
    startScan: (rootPath: string) => Promise<{ filesScanned: number; nodes: ArenaNodeInput[] }>;
    onScanProgress: (cb: (p: { filesScanned: number; currentPath: string }) => void) => () => void;
    moveToTrash: (paths: string[]) => Promise<{ trashed: string[]; blocked: string[] }>;
  };
}

function calcNativePercent(used: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

function getNativeApi(): DiskScopeNativeWindow['diskscopeNative'] | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as DiskScopeNativeWindow).diskscopeNative ?? null;
}

function adaptLegacyDrivesResponse(legacy: LegacyDrivesResponse): DevicesResponse {
  const mounts = legacy.drives.filter((d) => d.kind === 'mount');
  const quickDirs = legacy.drives
    .filter((d) => d.kind === 'directory')
    .map((q) => ({
      id: q.id,
      label: q.label,
      mountPath: q.mountPath,
      fileSystem: q.fileSystem,
      totalCapacityBytes: q.totalCapacityBytes,
      usedBytes: q.usedBytes,
      freeBytes: q.freeBytes,
    }));

  const note =
    'Your local backend (server.ts) is running an older version without /api/devices, SMART health, or live telemetry endpoints. Update server.ts and restart "npm run dev" on this PC to detect physical SSDs, HDDs, temps, and read/write graphs.';

  // Build real logical drives from mounts, or fall back to unique drive roots from quickDirs
  let logicalDrives = mounts.map((m) => ({
    id: m.id,
    label: m.label,
    devicePath: m.mountPath,
    mountPath: m.mountPath,
    fileSystem: m.fileSystem,
    totalCapacityBytes: m.totalCapacityBytes,
    usedBytes: m.usedBytes,
    freeBytes: m.freeBytes,
    allocatedPercent:
      m.totalCapacityBytes > 0
        ? Math.max(0, Math.min(100, (m.usedBytes / m.totalCapacityBytes) * 100))
        : 0,
    isSystem: m.mountPath === '/' || /^C:\\?$/i.test(m.mountPath),
    isReadOnly: false,
  }));

  if (logicalDrives.length === 0 && quickDirs.length > 0) {
    const seenRoots = new Set<string>();
    for (const q of quickDirs) {
      const winRootMatch = q.mountPath.match(/^([A-Za-z]:\\)/);
      const rootPath = winRootMatch ? winRootMatch[1].toUpperCase() : q.mountPath;
      if (seenRoots.has(rootPath)) continue;
      seenRoots.add(rootPath);
      logicalDrives.push({
        id: `legacy-root:${rootPath}`,
        label: winRootMatch ? `Drive (${winRootMatch[1].slice(0, 2)})` : q.label,
        devicePath: rootPath,
        mountPath: winRootMatch ? q.mountPath : rootPath,
        fileSystem: q.fileSystem || 'FS',
        totalCapacityBytes: q.totalCapacityBytes,
        usedBytes: q.usedBytes,
        freeBytes: q.freeBytes,
        allocatedPercent:
          q.totalCapacityBytes > 0
            ? Math.max(0, Math.min(100, (q.usedBytes / q.totalCapacityBytes) * 100))
            : 0,
        isSystem: /^C:\\?$/i.test(rootPath) || rootPath === '/',
        isReadOnly: false,
      });
    }
  }

  const primary = logicalDrives[0];
  const devices = primary
    ? [
        {
          id: 'virtual:legacy-host',
          name: `${legacy.hostname} Drives`,
          model: 'Legacy backend (/api/drives)',
          devicePath: primary.devicePath,
          kind: 'virtual' as const,
          busType: (primary.fileSystem || 'FS').toUpperCase(),
          isExternal: false,
          isVirtual: true,
          serial: null,
          totalCapacityBytes: primary.totalCapacityBytes,
          usedBytes: primary.usedBytes,
          freeBytes: primary.freeBytes,
          allocatedPercent: primary.allocatedPercent,
          health: {
            status: 'unavailable' as const,
            source: 'none' as const,
            summary: note,
            temperatureC: null,
            wearPercent: null,
            powerOnHours: null,
            powerCycles: null,
            reallocatedSectors: null,
            uncorrectableErrors: null,
            mediaErrors: null,
            hostReadsBytes: null,
            hostWritesBytes: null,
            firmware: null,
          },
          logicalDrives,
        },
      ]
    : [];

  return {
    os: legacy.os,
    hostname: legacy.hostname,
    kernel: 'legacy-backend',
    defaultPath: legacy.defaultPath,
    virtualized: true,
    sensorNote: note,
    devices,
    quickDirs,
    scannedAt: Date.now(),
  };
}

export async function fetchStorageDevices(
  forceRefresh = false,
  signal?: AbortSignal,
): Promise<DevicesResponse> {
  const native = getNativeApi();
  if (native) {
    const drives = await native.listDrives();
    const logicalDrives = drives.map((drive, index) => {
      const usedBytes = Math.max(0, drive.totalBytes - drive.freeBytes);
      return {
        id: `native-drive:${drive.mount}`,
        label: drive.label,
        devicePath: drive.mount,
        mountPath: drive.mount,
        fileSystem: drive.mount.includes('\\') ? 'NTFS/Windows' : 'Filesystem',
        totalCapacityBytes: drive.totalBytes,
        usedBytes,
        freeBytes: drive.freeBytes,
        allocatedPercent: calcNativePercent(usedBytes, drive.totalBytes),
        isSystem: index === 0,
        isReadOnly: false,
      };
    });
    const primary = logicalDrives[0];
    const devices: StorageDeviceInfo[] = primary
      ? logicalDrives.map((drive, index) => ({
          id: `native-device:${index}:${drive.mountPath}`,
          name: drive.label,
          model: 'Logical drive',
          devicePath: drive.devicePath,
          kind: 'virtual' as const,
          busType: drive.fileSystem,
          isExternal: false,
          isVirtual: true,
          serial: null,
          totalCapacityBytes: drive.totalCapacityBytes,
          usedBytes: drive.usedBytes,
          freeBytes: drive.freeBytes,
          allocatedPercent: drive.allocatedPercent,
          health: {
            status: 'unavailable' as const,
            source: 'none' as const,
            summary: 'Hardware SMART data is unavailable in Electron desktop mode.',
            temperatureC: null,
            wearPercent: null,
            powerOnHours: null,
            powerCycles: null,
            reallocatedSectors: null,
            uncorrectableErrors: null,
            mediaErrors: null,
            hostReadsBytes: null,
            hostWritesBytes: null,
            firmware: null,
          },
          logicalDrives: [drive],
        }))
      : [];
    const quickDirs = drives.map((drive, index) => ({
      id: `native-root:${index}:${drive.mount}`,
      label: drive.label,
      mountPath: drive.mount,
      fileSystem: drive.mount.includes('\\') ? 'NTFS/Windows' : 'Filesystem',
      totalCapacityBytes: drive.totalBytes,
      usedBytes: Math.max(0, drive.totalBytes - drive.freeBytes),
      freeBytes: drive.freeBytes,
    }));
    return {
      os: drives.some((d) => d.mount.includes('\\')) ? 'windows' : 'linux',
      hostname: 'This PC',
      kernel: 'electron-native',
      defaultPath: drives[0]?.mount ?? '',
      virtualized: true,
      sensorNote: 'Hardware telemetry is unavailable in Electron desktop mode.',
      devices,
      quickDirs,
      scannedAt: Date.now(),
    };
  }
  const endpoint = forceRefresh ? '/api/devices?refresh=1' : '/api/devices';
  let res: Response;
  try {
    res = await fetch(apiUrl(endpoint), {
      signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
  } catch (networkErr) {
    if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
      throw new Error(
        'Electron loaded dist/index.html over file:// without starting the DiskScope backend server. Use the updated electron/main.cjs to launch the embedded HTTP server.',
      );
    }
    throw networkErr;
  }

  try {
    return await parseJsonResponse<DevicesResponse>(res, '/api/devices');
  } catch (primaryErr) {
    const canFallback =
      res.status === 404 || primaryErr instanceof NonJsonApiError;
    if (!canFallback) {
      throw primaryErr;
    }

    // Try backwards-compatible /api/drives if running against an older backend
    try {
      const legacyRes = await fetch(apiUrl('/api/drives'), {
        signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const legacyData = await parseJsonResponse<LegacyDrivesResponse>(legacyRes, '/api/drives');
      return adaptLegacyDrivesResponse(legacyData);
    } catch {
      throw primaryErr;
    }
  }
}

export function subscribeTelemetry(
  onPacket: (packet: TelemetryPacket) => void,
  onError?: () => void,
): () => void {
  if (getNativeApi()) return () => {};
  const source = new EventSource(apiUrl('/api/telemetry/stream'));
  source.addEventListener('telemetry', (event) => {
    try {
      const data = JSON.parse((event as MessageEvent).data) as TelemetryPacket;
      onPacket(data);
    } catch {
      // Ignore malformed packet
    }
  });
  source.addEventListener('error', () => {
    onError?.();
  });
  return () => source.close();
}

export async function runDeviceBenchmark(
  deviceId: string,
  mountPath: string,
  sizeMb = 16,
): Promise<BenchmarkResult> {
  const res = await fetch(apiUrl('/api/benchmark'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ deviceId, mountPath, sizeMb }),
  });
  return parseJsonResponse<BenchmarkResult>(res, '/api/benchmark');
}

export interface LiveScanOptions {
  onBatch?: (partialVolume: ScanVolume) => void;
  stopSignal?: AbortSignal;
}

interface StreamMeta {
  id: string;
  label: string;
  mountPath: string;
  os: OperatingSystem;
  driveType?: DriveType;
  fileSystem: string;
  totalCapacityBytes: number;
  rootNode?: ArenaNodeInput;
}

export function scanLiveServerPath(
  targetPath: string,
  onProgress?: (progress: ScanProgress) => void,
  signal?: AbortSignal,
  options?: LiveScanOptions,
): Promise<ScanVolume> {
  const native = getNativeApi();
  if (native) {
    return new Promise((resolve, reject) => {
      let unsubscribed = () => {};
      if (!signal?.aborted) {
        unsubscribed = native.onScanProgress((p) => {
          onProgress?.({
            phase: 'enumerating',
            percent: 50,
            filesScanned: p.filesScanned,
            foldersScanned: 1,
            bytesScanned: 0,
            filesPerSecond: 0,
            currentPath: p.currentPath,
            elapsedMs: 0,
          });
        });
      }
      const onAbort = () => {
        unsubscribed();
        reject(new DOMException('Scan aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      native.startScan(targetPath).then((result) => {
        signal?.removeEventListener('abort', onAbort);
        unsubscribed();
        if (signal?.aborted) return;
        const start = performance.now();
        const os: OperatingSystem = targetPath.includes('\\') ? 'windows' : 'linux';
        const { nodes, nodeIds, rootId } = buildArenaNodes(result.nodes, os);
        const usedBytes = nodes.get(rootId)?.size ?? 0;
        const durationMs = Math.max(1, performance.now() - start);
        resolve({
          id: `native-${Date.now()}`,
          label: targetPath,
          mountPath: targetPath,
          os,
          driveType: 'virtual',
          fileSystem: 'Local Filesystem',
          totalCapacityBytes: Math.max(usedBytes, 1),
          usedBytes,
          rootId,
          scanSource: 'server-live',
          scannedAt: Date.now(),
          scanStats: {
            durationMs,
            filesScanned: result.filesScanned,
            foldersScanned: nodeIds.length - result.filesScanned,
            bytesScanned: usedBytes,
            filesPerSecond: Math.round((result.filesScanned / durationMs) * 1000),
            peakNodesInMemory: nodeIds.length,
            engineLabel: 'Electron Native Worker',
            truncated: false,
          },
          nodes,
          nodeIds,
        });
      }).catch((err) => {
        signal?.removeEventListener('abort', onAbort);
        unsubscribed();
        reject(err);
      });
    });
  }
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ path: targetPath });
    const source = new EventSource(apiUrl(`/api/scan/stream?${params.toString()}`));

    const onBatch = options?.onBatch;
    const stopSignal = options?.stopSignal;

    let meta: StreamMeta | null = null;
    const accumulatedNodes: ArenaNodeInput[] = [];
    let lastProgress: ScanProgress | null = null;
    let hasEmittedLive = false;
    let lastSnapshotTime = 0;
    let startedAt = performance.now();
    let settled = false;

    const buildVolumeSnapshot = (
      overrideMeta?: {
        usedBytes?: number;
        durationMs?: number;
        filesScanned?: number;
        foldersScanned?: number;
        filesPerSecond?: number;
        truncated?: boolean;
      },
      stoppedEarly = false,
    ): ScanVolume | null => {
      if (!meta || accumulatedNodes.length === 0) return null;
      const { nodes, nodeIds, rootId } = buildArenaNodes(accumulatedNodes, meta.os);
      const usedBytes = nodes.get(rootId)?.size ?? overrideMeta?.usedBytes ?? lastProgress?.bytesScanned ?? 0;
      const elapsedMs = Math.max(1, overrideMeta?.durationMs ?? lastProgress?.elapsedMs ?? (performance.now() - startedAt));
      const filesScanned =
        overrideMeta?.filesScanned ??
        lastProgress?.filesScanned ??
        accumulatedNodes.reduce((acc, n) => acc + (n.isDir ? 0 : 1), 0);
      const foldersScanned =
        overrideMeta?.foldersScanned ??
        lastProgress?.foldersScanned ??
        accumulatedNodes.reduce((acc, n) => acc + (n.isDir ? 1 : 0), 0);
      const filesPerSecond =
        overrideMeta?.filesPerSecond ??
        lastProgress?.filesPerSecond ??
        Math.round((filesScanned / elapsedMs) * 1000);

      return {
        id: meta.id,
        label: meta.label,
        mountPath: meta.mountPath,
        os: meta.os,
        driveType: meta.driveType ?? 'virtual',
        fileSystem: meta.fileSystem,
        totalCapacityBytes: meta.totalCapacityBytes || Math.max(usedBytes, 1),
        usedBytes,
        rootId,
        scanSource: 'server-live',
        scannedAt: Date.now(),
        scanStats: {
          durationMs: elapsedMs,
          filesScanned,
          foldersScanned,
          bytesScanned: usedBytes,
          filesPerSecond,
          peakNodesInMemory: nodeIds.length,
          engineLabel: stoppedEarly
            ? 'Live Filesystem Stream (stopped early)'
            : 'Live Filesystem Stream',
          truncated: Boolean(overrideMeta?.truncated || stoppedEarly),
        },
        nodes,
        nodeIds,
      };
    };

    const cleanup = () => {
      source.close();
      signal?.removeEventListener('abort', onAbort);
      stopSignal?.removeEventListener('abort', onStop);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Scan aborted', 'AbortError'));
    };

    const onStop = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const partial = buildVolumeSnapshot({ truncated: true }, true);
      if (partial) {
        resolve(partial);
      } else {
        reject(new DOMException('Scan stopped before any files were read', 'AbortError'));
      }
    };

    signal?.addEventListener('abort', onAbort);
    stopSignal?.addEventListener('abort', onStop);

    source.addEventListener('meta', (event) => {
      if (settled) return;
      try {
        const data = JSON.parse((event as MessageEvent).data) as StreamMeta;
        meta = data;
        startedAt = performance.now();
        if (data.rootNode) {
          accumulatedNodes.push(data.rootNode);
        }
      } catch {
        // Ignore malformed meta packet
      }
    });

    source.addEventListener('batch', (event) => {
      if (settled) return;
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          nodes: ArenaNodeInput[];
          stats?: ScanProgress;
        };
        if (Array.isArray(payload.nodes) && payload.nodes.length > 0) {
          for (let i = 0; i < payload.nodes.length; i++) {
            accumulatedNodes.push(payload.nodes[i]);
          }
        }
        if (payload.stats) {
          lastProgress = payload.stats;
          onProgress?.(payload.stats);
        }

        if (onBatch && meta && accumulatedNodes.length > 1) {
          const now = performance.now();
          if (!hasEmittedLive || now - lastSnapshotTime >= 450) {
            const snapshot = buildVolumeSnapshot(undefined, false);
            if (snapshot) {
              hasEmittedLive = true;
              lastSnapshotTime = now;
              onBatch(snapshot);
            }
          }
        }
      } catch {
        // Ignore malformed batch packet
      }
    });

    source.addEventListener('progress', (event) => {
      if (settled) return;
      try {
        const data = JSON.parse((event as MessageEvent).data) as ScanProgress;
        lastProgress = data;
        onProgress?.(data);
      } catch {
        // Ignore malformed progress packet
      }
    });

    source.addEventListener('complete', (event) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          meta: StreamMeta & {
            usedBytes: number;
            durationMs: number;
            filesScanned: number;
            foldersScanned: number;
            filesPerSecond: number;
            truncated: boolean;
          };
          nodes?: ArenaNodeInput[];
        };

        // Backwards compatible: handle older servers that send nodes[] only in complete
        if (Array.isArray(payload.nodes) && payload.nodes.length > 0 && accumulatedNodes.length <= 1) {
          meta = payload.meta;
          accumulatedNodes.length = 0;
          for (let i = 0; i < payload.nodes.length; i++) {
            accumulatedNodes.push(payload.nodes[i]);
          }
        } else {
          meta = { ...(meta ?? {}), ...payload.meta };
        }

        const finalVolume = buildVolumeSnapshot(payload.meta, false);
        if (!finalVolume) {
          reject(new Error('Scan completed without returning any directory nodes.'));
          return;
        }
        resolve(finalVolume);
      } catch (err) {
        reject(err);
      }
    });

    source.addEventListener('error', (event) => {
      if (settled) return;
      settled = true;
      cleanup();
      const data = (event as MessageEvent)?.data;
      if (data) {
        try {
          const parsed = JSON.parse(data);
          reject(new Error(parsed.message || 'Live scan error'));
          return;
        } catch {
          // Fall through
        }
      }
      // If we already streamed real files before disconnect, preserve them rather than wiping view
      const partial = buildVolumeSnapshot({ truncated: true }, true);
      if (partial && partial.scanStats.filesScanned > 0) {
        resolve(partial);
        return;
      }
      reject(new Error('Connection lost during live filesystem scan.'));
    });
  });
}

export async function findServerDuplicates(
  volume: ScanVolume,
  minSizeBytes = 1024,
): Promise<DuplicatePipelineResult> {
  const files: Array<{ id: number; path: string; size: number }> = [];
  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isDir || node.isProtected || node.size < minSizeBytes) continue;
    files.push({ id: node.id, path: node.path, size: node.size });
  }

  const res = await fetch(apiUrl('/api/duplicates'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ files, minSizeBytes }),
  });
  return parseJsonResponse<DuplicatePipelineResult>(res, '/api/duplicates');
}

export async function executeServerCleanup(
  targets: string[],
  mode: DeleteMode,
): Promise<{
  entryId: string | null;
  removed: string[];
  blocked: Array<{ path: string; reason: string }>;
  errors: Array<{ path: string; message: string }>;
}> {
  const native = getNativeApi();
  if (native) {
    if (mode === 'permanent') {
      return {
        entryId: null,
        removed: [],
        blocked: [],
        errors: [{ path: targets.join(', '), message: 'Permanent deletion is not supported in Electron mode. Use Trash.' }],
      };
    }
    const result = await native.moveToTrash(targets);
    return {
      entryId: null,
      removed: result.trashed,
      blocked: result.blocked.map((path) => ({ path, reason: 'Protected system path' })),
      errors: [],
    };
  }
  const res = await fetch(apiUrl('/api/cleanup'),
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ targets, mode }),
  });
  return parseJsonResponse(res, '/api/cleanup');
}

export async function restoreServerTrash(entryId: string): Promise<{
  restored: string[];
  errors: Array<{ path: string; message: string }>;
}> {
  const res = await fetch(apiUrl('/api/restore'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ entryId }),
  });
  return parseJsonResponse(res, '/api/restore');
}
