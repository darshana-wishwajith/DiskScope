import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';

interface FlatNode {
  id: number;
  parentId: number | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  lastModified: number;
}

const { rootPath } = workerData as { rootPath: string };

async function scanVolume() {
  const nodes: FlatNode[] = [
    { id: 0, parentId: null, name: rootPath, path: rootPath, isDir: true, size: 0, lastModified: Date.now() },
  ];
  const queue: Array<{ id: number; dirPath: string }> = [{ id: 0, dirPath: rootPath }];
  let nextId = 1;
  let filesScanned = 0;
  let lastEmit = performance.now();

  while (queue.length > 0) {
    const current = queue.shift()!;
    let dir;

    try {
      dir = await fs.opendir(current.dirPath, { bufferSize: 128 });
    } catch {
      continue; // Permission denied, locked, or vanished directory
    }

    for await (const dirent of dir) {
      if (dirent.isSymbolicLink()) continue; // Prevent symlink loop deadlocks

      const fullPath = path.join(current.dirPath, dirent.name);

      if (dirent.isDirectory()) {
        const id = nextId++;
        nodes.push({
          id,
          parentId: current.id,
          name: dirent.name,
          path: fullPath,
          isDir: true,
          size: 0,
          lastModified: Date.now(),
        });
        queue.push({ id, dirPath: fullPath });
      } else if (dirent.isFile()) {
        try {
          const stat = await fs.lstat(fullPath);
          nodes.push({
            id: nextId++,
            parentId: current.id,
            name: dirent.name,
            path: fullPath,
            isDir: false,
            size: stat.size,
            lastModified: stat.mtimeMs,
          });
          filesScanned++;
        } catch {
          continue;
        }
      }

      if (performance.now() - lastEmit >= 60) {
        parentPort?.postMessage({ type: 'progress', filesScanned, currentPath: fullPath });
        lastEmit = performance.now();
      }
    }
  }

  parentPort?.postMessage({ type: 'complete', nodes, filesScanned });
}

scanVolume();