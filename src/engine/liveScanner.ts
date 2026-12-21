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

export function scanLiveServerPath(
  targetPath: string,
  onProgress?: (progress: ScanProgress) => void,
  signal?: AbortSignal,
): Promise<ScanVolume> {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ path: targetPath });
    const source = new EventSource(apiUrl(`/api/scan/stream?${params.toString()}`));

    const cleanup = () => {
      source.close();
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException('Scan aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort);

    source.addEventListener('progress', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as ScanProgress;
        onProgress?.(data);
      } catch {
        // Ignore malformed progress packet
      }
    });

    source.addEventListener('complete', (event) => {
      cleanup();
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          meta: {
            id: string;
            label: string;
            mountPath: string;
            os: OperatingSystem;
            driveType?: DriveType;
            fileSystem: string;
            totalCapacityBytes: number;
            usedBytes: number;
            durationMs: number;
            filesScanned: number;
            foldersScanned: number;
            filesPerSecond: number;
            truncated: boolean;
          };
          nodes: ArenaNodeInput[];
        };

        const { nodes, nodeIds, rootId } = buildArenaNodes(payload.nodes, payload.meta.os);
        const usedBytes = nodes.get(rootId)?.size ?? payload.meta.usedBytes;

        resolve({
          id: payload.meta.id,
          label: payload.meta.label,
          mountPath: payload.meta.mountPath,
          os: payload.meta.os,
          driveType: payload.meta.driveType ?? 'virtual',
          fileSystem: payload.meta.fileSystem,
          totalCapacityBytes: payload.meta.totalCapacityBytes,
          usedBytes,
          rootId,
          scanSource: 'server-live',
          scannedAt: Date.now(),
          scanStats: {
            durationMs: payload.meta.durationMs,
            filesScanned: payload.meta.filesScanned,
            foldersScanned: payload.meta.foldersScanned,
            bytesScanned: usedBytes,
            filesPerSecond: payload.meta.filesPerSecond,
            peakNodesInMemory: nodeIds.length,
            engineLabel: 'Live Filesystem Stream',
            truncated: payload.meta.truncated,
          },
          nodes,
          nodeIds,
        });
      } catch (err) {
        reject(err);
      }
    });

    source.addEventListener('error', (event) => {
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
  const res = await fetch(apiUrl('/api/cleanup'), {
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
