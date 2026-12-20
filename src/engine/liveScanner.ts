import { buildArenaNodes, type ArenaNodeInput } from './arenaTree';
import type {
  DeleteMode,
  DuplicatePipelineResult,
  OperatingSystem,
  RealDriveInfo,
  ScanProgress,
  ScanVolume,
} from './types';

export interface LiveDrivesResponse {
  os: OperatingSystem;
  hostname: string;
  defaultPath: string;
  drives: RealDriveInfo[];
}

export async function fetchRealDrives(signal?: AbortSignal): Promise<LiveDrivesResponse> {
  const res = await fetch('/api/drives', { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Failed to load real drives (${res.status})`);
  }
  return res.json();
}

export function scanLiveServerPath(
  targetPath: string,
  onProgress?: (progress: ScanProgress) => void,
  signal?: AbortSignal,
): Promise<ScanVolume> {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({ path: targetPath });
    const source = new EventSource(`/api/scan/stream?${params.toString()}`);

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
          driveType: 'ssd',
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

  const res = await fetch('/api/duplicates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files, minSizeBytes }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Duplicate scan failed');
  }

  return res.json();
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
  const res = await fetch('/api/cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets, mode }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Cleanup request failed');
  }
  return res.json();
}

export async function restoreServerTrash(entryId: string): Promise<{
  restored: string[];
  errors: Array<{ path: string; message: string }>;
}> {
  const res = await fetch('/api/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entryId }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Restore request failed');
  }
  return res.json();
}
