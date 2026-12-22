import { IncrementalArenaBuilder, type ArenaNodeInput } from './arenaTree';
import type {
  AiConnectionTestResult,
  AiMode,
  AppSettings,
  BenchmarkResult,
  CleanupEngine,
  DeleteMode,
  DevicesResponse,
  DriveType,
  DuplicatePipelineResult,
  FileAnalysisSummary,
  OperatingSystem,
  SafetyAssessment,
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
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ path: targetPath });
    const source = new EventSource(apiUrl(`/api/scan/stream?${params.toString()}`));

    const onBatch = options?.onBatch;
    const stopSignal = options?.stopSignal;

    let meta: StreamMeta | null = null;
    let builder: IncrementalArenaBuilder | null = null;
    let lastProgress: ScanProgress | null = null;
    let hasEmittedLive = false;
    let lastSnapshotTime = 0;
    let filesCountSeen = 0;
    let foldersCountSeen = 0;
    let startedAt = performance.now();
    let settled = false;

    const getAdaptiveIntervalMs = (nodeCount: number): number => {
      if (nodeCount < 5_000) return 600;
      if (nodeCount < 25_000) return 1_100;
      if (nodeCount < 60_000) return 1_800;
      return 2_500;
    };

    const ensureBuilder = (osHint: OperatingSystem): IncrementalArenaBuilder => {
      if (!builder) builder = new IncrementalArenaBuilder(osHint);
      return builder;
    };

    const ingestNodes = (nodes: ArenaNodeInput[], osHint: OperatingSystem) => {
      const b = ensureBuilder(osHint);
      b.addNodes(nodes);
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].isDir) foldersCountSeen++;
        else filesCountSeen++;
      }
    };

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
      finalizeTree = false,
    ): ScanVolume | null => {
      if (!meta || !builder || builder.size === 0) return null;
      const { nodes, nodeIds, rootId } = finalizeTree
        ? builder.finalize()
        : builder.toSnapshot();
      const usedBytes = nodes.get(rootId)?.size ?? overrideMeta?.usedBytes ?? lastProgress?.bytesScanned ?? 0;
      const elapsedMs = Math.max(1, overrideMeta?.durationMs ?? lastProgress?.elapsedMs ?? (performance.now() - startedAt));
      const filesScanned = overrideMeta?.filesScanned ?? lastProgress?.filesScanned ?? filesCountSeen;
      const foldersScanned = overrideMeta?.foldersScanned ?? lastProgress?.foldersScanned ?? foldersCountSeen;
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
      builder = null;
      reject(new DOMException('Scan aborted', 'AbortError'));
    };

    const onStop = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const partial = buildVolumeSnapshot({ truncated: true }, true, true);
      builder = null;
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
        ensureBuilder(data.os);
        if (data.rootNode) {
          ingestNodes([data.rootNode], data.os);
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
        if (meta && Array.isArray(payload.nodes) && payload.nodes.length > 0) {
          ingestNodes(payload.nodes, meta.os);
        }
        if (payload.stats) {
          lastProgress = payload.stats;
          onProgress?.(payload.stats);
        }

        if (onBatch && meta && builder && builder.size > 1) {
          const now = performance.now();
          const interval = getAdaptiveIntervalMs(builder.size);
          if (!hasEmittedLive || now - lastSnapshotTime >= interval) {
            const snapshot = buildVolumeSnapshot(undefined, false, false);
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
        if (Array.isArray(payload.nodes) && payload.nodes.length > 0 && (!builder || builder.size <= 1)) {
          meta = payload.meta;
          builder = new IncrementalArenaBuilder(payload.meta.os);
          filesCountSeen = 0;
          foldersCountSeen = 0;
          ingestNodes(payload.nodes, payload.meta.os);
        } else {
          meta = { ...(meta ?? {}), ...payload.meta };
        }

        const finalVolume = buildVolumeSnapshot(payload.meta, false, true);
        builder = null;
        if (!finalVolume) {
          reject(new Error('Scan completed without returning any directory nodes.'));
          return;
        }
        resolve(finalVolume);
      } catch (err) {
        builder = null;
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
          builder = null;
          reject(new Error(parsed.message || 'Live scan error'));
          return;
        } catch {
          // Fall through
        }
      }
      // If we already streamed real files before disconnect, preserve them rather than wiping view
      const partial = buildVolumeSnapshot({ truncated: true }, true, true);
      builder = null;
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

export interface ServerCleanupItemInput {
  path: string;
  bytes: number;
  name?: string;
}

export interface ServerCleanupStartEvent {
  engine: CleanupEngine;
  totalTargets: number;
  totalBytes: number;
}

export interface ServerCleanupItemEvent {
  path: string;
  requestedPath: string;
  name: string;
  bytes: number;
  status: 'removed' | 'blocked' | 'error';
  detail?: string;
  processedTargets: number;
  totalTargets: number;
  freedBytes: number;
  removedCount: number;
  blockedCount: number;
  errorCount: number;
}

export interface ServerCleanupResult {
  entryId: string | null;
  engine?: CleanupEngine;
  removed: string[];
  requestedRemoved?: string[];
  blocked: Array<{ path: string; reason: string }>;
  errors: Array<{ path: string; message: string }>;
  freedBytes?: number;
  elapsedMs?: number;
}

export async function executeServerCleanup(
  targets: string[],
  mode: DeleteMode,
  sizes?: Record<string, number>,
  allowHighRisk = false,
): Promise<ServerCleanupResult> {
  const res = await fetch(apiUrl('/api/cleanup'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ targets, mode, sizes, allowHighRisk }),
  });
  return parseJsonResponse<ServerCleanupResult>(res, '/api/cleanup');
}

export async function streamServerCleanup(
  items: ServerCleanupItemInput[],
  mode: DeleteMode,
  handlers: {
    allowHighRisk?: boolean;
    onStart?: (event: ServerCleanupStartEvent) => void;
    onItem?: (event: ServerCleanupItemEvent) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ServerCleanupResult> {
  const res = await fetch(apiUrl('/api/cleanup/stream'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ items, mode, allowHighRisk: handlers.allowHighRisk === true }),
    signal: handlers.signal,
  });

  // Fallback gracefully if talking to an older server without /api/cleanup/stream
  if (res.status === 404 || !res.body) {
    const sizes: Record<string, number> = {};
    for (const item of items) sizes[item.path] = item.bytes;
    return executeServerCleanup(
      items.map((i) => i.path),
      mode,
      sizes,
      handlers.allowHighRisk === true,
    );
  }

  if (!res.ok) {
    let message = `Cleanup failed with HTTP ${res.status}`;
    try {
      const text = await res.text();
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      // Keep default message
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: ServerCleanupResult | null = null;
  let streamError: string | null = null;

  const dispatchBlock = (block: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawJson = dataLines.join('\n');
    let payload: unknown;
    try {
      payload = JSON.parse(rawJson);
    } catch {
      return;
    }

    if (eventName === 'start') {
      handlers.onStart?.(payload as ServerCleanupStartEvent);
    } else if (eventName === 'item') {
      handlers.onItem?.(payload as ServerCleanupItemEvent);
    } else if (eventName === 'complete') {
      finalResult = payload as ServerCleanupResult;
    } else if (eventName === 'error') {
      const errObj = payload as { message?: string };
      streamError = errObj?.message || 'Cleanup stream error';
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIndex = buffer.search(/\r?\n\r?\n/);
      while (sepIndex !== -1) {
        const block = buffer.slice(0, sepIndex);
        const match = buffer.slice(sepIndex).match(/^\r?\n\r?\n/);
        buffer = buffer.slice(sepIndex + (match ? match[0].length : 2));
        if (block.trim()) dispatchBlock(block);
        sepIndex = buffer.search(/\r?\n\r?\n/);
      }
    }
    if (buffer.trim()) dispatchBlock(buffer);
  } finally {
    reader.releaseLock();
  }

  if (streamError) {
    throw new Error(streamError);
  }
  if (!finalResult) {
    throw new Error('Cleanup stream ended unexpectedly before completing.');
  }
  return finalResult;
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

export async function fetchAppSettings(): Promise<AppSettings> {
  const res = await fetch(apiUrl('/api/settings'), {
    headers: { Accept: 'application/json' },
  });
  return parseJsonResponse<AppSettings>(res, '/api/settings');
}

export async function updateAppSettings(patch: {
  aiMode?: AiMode;
  apiKey?: string;
  clearApiKey?: boolean;
  safetyStrictMode?: boolean;
  blockHighRiskByDefault?: boolean;
}): Promise<AppSettings> {
  const res = await fetch(apiUrl('/api/settings'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonResponse<AppSettings>(res, '/api/settings');
}

export async function testAiConnection(): Promise<AiConnectionTestResult> {
  const res = await fetch(apiUrl('/api/settings/test-ai'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  });
  return parseJsonResponse<AiConnectionTestResult>(res, '/api/settings/test-ai');
}

export class AnalyzeAiError extends Error {
  safety?: SafetyAssessment;
  constructor(message: string, safety?: SafetyAssessment) {
    super(message);
    this.safety = safety;
  }
}

export async function analyzeTargetItem(payload: {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  os: OperatingSystem;
  category?: string;
  extension?: string;
  fileCount?: number;
  siblings?: string[];
  mode?: AiMode;
}): Promise<FileAnalysisSummary> {
  const res = await fetch(apiUrl('/api/analyze'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let message = `Analysis failed (HTTP ${res.status})`;
    let safety: SafetyAssessment | undefined;
    try {
      const parsed = (await res.json()) as { error?: string; safety?: SafetyAssessment };
      if (parsed.error) message = parsed.error;
      if (parsed.safety) safety = parsed.safety;
    } catch {
      // Keep default message
    }
    throw new AnalyzeAiError(message, safety);
  }
  return res.json() as Promise<FileAnalysisSummary>;
}
