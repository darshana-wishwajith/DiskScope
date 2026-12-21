import { buildArenaNodes, type ArenaNodeInput } from './arenaTree';
import type { OperatingSystem, ScanProgress, ScanVolume } from './types';

function detectClientOS(): OperatingSystem {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`.toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('win')) return 'windows';
  return 'linux';
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

interface DirHandleEntry {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<DirHandleEntry>;
}

/**
 * Scans a real user-chosen directory using the File System Access API with
 * cooperative yielding so the browser stays responsive at 60 FPS.
 */
export async function scanWithDirectoryPicker(
  onProgress?: (progress: ScanProgress) => void,
): Promise<ScanVolume> {
  const picker = (window as unknown as { showDirectoryPicker: (opts?: { mode?: string }) => Promise<DirHandleEntry> }).showDirectoryPicker;
  const rootHandle = await picker({ mode: 'read' });
  const os = detectClientOS();
  const sep = os === 'windows' ? '\\' : '/';
  const start = performance.now();

  const inputs: ArenaNodeInput[] = [
    {
      id: 0,
      parentId: null,
      name: rootHandle.name,
      path: rootHandle.name,
      isDir: true,
      size: 0,
      lastModified: Date.now(),
    },
  ];

  let nextId = 1;
  let filesScanned = 0;
  let foldersScanned = 1;
  let bytesScanned = 0;
  let lastYield = performance.now();

  const queue: Array<{ handle: DirHandleEntry; id: number; path: string }> = [
    { handle: rootHandle, id: 0, path: rootHandle.name },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (!current.handle.values) continue;

    try {
      for await (const entry of current.handle.values()) {
        const entryPath = `${current.path}${sep}${entry.name}`;
        const id = nextId++;

        if (entry.kind === 'directory') {
          foldersScanned++;
          inputs.push({
            id,
            parentId: current.id,
            name: entry.name,
            path: entryPath,
            isDir: true,
            size: 0,
            lastModified: Date.now(),
          });
          queue.push({ handle: entry, id, path: entryPath });
        } else if (entry.getFile) {
          try {
            const file = await entry.getFile();
            filesScanned++;
            bytesScanned += file.size;
            inputs.push({
              id,
              parentId: current.id,
              name: entry.name,
              path: entryPath,
              isDir: false,
              size: file.size,
              lastModified: file.lastModified || Date.now(),
              fileHandle: file,
            });
          } catch {
            // Skip unreadable system/permission-denied files cleanly
          }
        }

        const now = performance.now();
        if (now - lastYield >= 50) {
          const elapsedMs = Math.max(1, now - start);
          onProgress?.({
            phase: 'enumerating',
            percent: Math.min(88, 10 + Math.round((filesScanned / (filesScanned + queue.length + 1)) * 78)),
            filesScanned,
            foldersScanned,
            bytesScanned,
            filesPerSecond: Math.round((filesScanned / elapsedMs) * 1000),
            currentPath: entryPath,
            elapsedMs,
          });
          await new Promise((r) => setTimeout(r, 0));
          lastYield = performance.now();
        }
      }
    } catch {
      // Skip restricted directory handles
    }
  }

  onProgress?.({
    phase: 'indexing',
    percent: 94,
    filesScanned,
    foldersScanned,
    bytesScanned,
    filesPerSecond: Math.round((filesScanned / Math.max(1, performance.now() - start)) * 1000),
    currentPath: 'Building flat arena index',
    elapsedMs: performance.now() - start,
  });

  const { nodes, nodeIds, rootId } = buildArenaNodes(inputs, os);
  const usedBytes = nodes.get(rootId)?.size ?? 0;
  const durationMs = Math.max(1, performance.now() - start);

  onProgress?.({
    phase: 'done',
    percent: 100,
    filesScanned,
    foldersScanned,
    bytesScanned: usedBytes,
    filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
    currentPath: rootHandle.name,
    elapsedMs: durationMs,
  });

  return {
    id: `local-${Date.now()}`,
    label: rootHandle.name,
    mountPath: rootHandle.name,
    os,
    driveType: 'ssd',
    fileSystem: 'Local Folder',
    totalCapacityBytes: Math.max(usedBytes, 1),
    usedBytes,
    rootId,
    scanSource: 'local-fs-access',
    scannedAt: Date.now(),
    scanStats: {
      durationMs,
      filesScanned,
      foldersScanned,
      bytesScanned: usedBytes,
      filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
      peakNodesInMemory: nodeIds.length,
      engineLabel: 'File System Access API',
    },
    nodes,
    nodeIds,
  };
}

/**
 * Fallback scanner for browsers or sandboxed iframes using <input webkitdirectory>.
 */
export async function scanFromFileList(
  fileList: FileList,
  onProgress?: (progress: ScanProgress) => void,
): Promise<ScanVolume> {
  const os = detectClientOS();
  const sep = os === 'windows' ? '\\' : '/';
  const start = performance.now();

  const files = Array.from(fileList);
  const firstRel = files[0]?.webkitRelativePath || files[0]?.name || 'Local Folder';
  const rootName = firstRel.split('/')[0] || 'Local Folder';

  const inputs: ArenaNodeInput[] = [
    {
      id: 0,
      parentId: null,
      name: rootName,
      path: rootName,
      isDir: true,
      size: 0,
      lastModified: Date.now(),
    },
  ];
  const dirIdMap = new Map<string, number>([[rootName, 0]]);
  let nextId = 1;
  let bytesScanned = 0;
  let lastYield = performance.now();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const rel = file.webkitRelativePath || `${rootName}/${file.name}`;
    const parts = rel.split('/').filter(Boolean);
    let parentId = 0;
    let currentKey = rootName;

    for (let p = 1; p < parts.length - 1; p++) {
      const seg = parts[p];
      const nextKey = `${currentKey}/${seg}`;
      let dirId = dirIdMap.get(nextKey);
      if (dirId === undefined) {
        dirId = nextId++;
        dirIdMap.set(nextKey, dirId);
        inputs.push({
          id: dirId,
          parentId,
          name: seg,
          path: nextKey.replace(/\//g, sep),
          isDir: true,
          size: 0,
          lastModified: file.lastModified || Date.now(),
        });
      }
      parentId = dirId;
      currentKey = nextKey;
    }

    const fileName = parts[parts.length - 1] || file.name;
    const filePath = `${currentKey}/${fileName}`.replace(/\//g, sep);
    bytesScanned += file.size;
    inputs.push({
      id: nextId++,
      parentId,
      name: fileName,
      path: filePath,
      isDir: false,
      size: file.size,
      lastModified: file.lastModified || Date.now(),
      fileHandle: file,
    });

    if (i % 150 === 0 && performance.now() - lastYield >= 40) {
      const elapsedMs = Math.max(1, performance.now() - start);
      onProgress?.({
        phase: 'enumerating',
        percent: Math.min(92, Math.round(((i + 1) / Math.max(1, files.length)) * 90)),
        filesScanned: i + 1,
        foldersScanned: dirIdMap.size,
        bytesScanned,
        filesPerSecond: Math.round(((i + 1) / elapsedMs) * 1000),
        currentPath: filePath,
        elapsedMs,
      });
      await new Promise((r) => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }

  const { nodes, nodeIds, rootId } = buildArenaNodes(inputs, os);
  const usedBytes = nodes.get(rootId)?.size ?? 0;
  const durationMs = Math.max(1, performance.now() - start);

  onProgress?.({
    phase: 'done',
    percent: 100,
    filesScanned: files.length,
    foldersScanned: dirIdMap.size,
    bytesScanned: usedBytes,
    filesPerSecond: Math.round((files.length / durationMs) * 1000),
    currentPath: rootName,
    elapsedMs: durationMs,
  });

  return {
    id: `local-wk-${Date.now()}`,
    label: rootName,
    mountPath: rootName,
    os,
    driveType: 'ssd',
    fileSystem: 'Local Folder',
    totalCapacityBytes: Math.max(usedBytes, 1),
    usedBytes,
    rootId,
    scanSource: 'local-webkit',
    scannedAt: Date.now(),
    scanStats: {
      durationMs,
      filesScanned: files.length,
      foldersScanned: dirIdMap.size,
      bytesScanned: usedBytes,
      filesPerSecond: Math.round((files.length / durationMs) * 1000),
      peakNodesInMemory: nodeIds.length,
      engineLabel: 'Batched Directory Input',
    },
    nodes,
    nodeIds,
  };
}

export function isElectronDesktop(): boolean {
 return typeof window !== 'undefined' && 'diskscopeNative' in window;
}
// When running inside Electron, invoke the multithreaded native scanner:
// const result = await window.diskscopeNative.startScan(mountPath);
// Then pass result.nodes directly into buildArenaNodes(result.nodes, os);
