import { buildArenaNodes, type ArenaNodeInput } from '../arenaTree.ts';
import { DAY_MS, GB, MB } from '../format.ts';
import type { OperatingSystem, ScanVolume } from '../types.ts';

export function buildTestVolume(
  os: OperatingSystem = 'windows',
  nowMs = Date.UTC(2026, 11, 20),
): ScanVolume {
  const inputs: ArenaNodeInput[] =
    os === 'macos'
      ? [
          { id: 0, parentId: null, name: '/', path: '/', isDir: true, size: 0, lastModified: nowMs },
          { id: 1, parentId: 0, name: 'System', path: '/System', isDir: true, size: 0, lastModified: nowMs },
          { id: 2, parentId: 1, name: 'CoreServices.car', path: '/System/Library/CoreServices.car', isDir: false, size: 12 * GB, lastModified: nowMs - 180 * DAY_MS },
          { id: 3, parentId: 0, name: 'Users', path: '/Users', isDir: true, size: 0, lastModified: nowMs },
          { id: 4, parentId: 3, name: 'Caches', path: '/Users/dev/Library/Caches', isDir: true, size: 0, lastModified: nowMs - 3 * DAY_MS },
          { id: 5, parentId: 4, name: 'chrome.cache', path: '/Users/dev/Library/Caches/chrome.cache', isDir: false, size: 4 * GB, lastModified: nowMs - 4 * DAY_MS },
          { id: 6, parentId: 3, name: 'a.mov', path: '/Users/dev/Downloads/a.mov', isDir: false, size: 2 * GB, lastModified: nowMs - 120 * DAY_MS, contentKey: 'vid#1' },
          { id: 7, parentId: 3, name: 'b.mov', path: '/Users/dev/Movies/b.mov', isDir: false, size: 2 * GB, lastModified: nowMs - 30 * DAY_MS, contentKey: 'vid#1' },
        ]
      : [
          { id: 0, parentId: null, name: 'C:\\', path: 'C:\\', isDir: true, size: 0, lastModified: nowMs },
          { id: 1, parentId: 0, name: 'Windows', path: 'C:\\Windows', isDir: true, size: 0, lastModified: nowMs },
          { id: 2, parentId: 1, name: 'System32', path: 'C:\\Windows\\System32', isDir: true, size: 0, lastModified: nowMs },
          { id: 3, parentId: 2, name: 'ntoskrnl.exe', path: 'C:\\Windows\\System32\\ntoskrnl.exe', isDir: false, size: 14 * MB, lastModified: nowMs - 300 * DAY_MS },
          { id: 4, parentId: 0, name: 'Users', path: 'C:\\Users', isDir: true, size: 0, lastModified: nowMs },
          { id: 5, parentId: 4, name: 'Temp', path: 'C:\\Users\\dev\\AppData\\Local\\Temp', isDir: true, size: 0, lastModified: nowMs - 15 * DAY_MS },
          { id: 6, parentId: 5, name: 'scratch.tmp', path: 'C:\\Users\\dev\\AppData\\Local\\Temp\\scratch.tmp', isDir: false, size: 3 * GB, lastModified: nowMs - 40 * DAY_MS },
          { id: 7, parentId: 4, name: 'npm-cache', path: 'C:\\Users\\dev\\AppData\\Local\\npm-cache', isDir: true, size: 0, lastModified: nowMs - 10 * DAY_MS },
          { id: 8, parentId: 7, name: 'archive.pack', path: 'C:\\Users\\dev\\AppData\\Local\\npm-cache\\archive.pack', isDir: false, size: 5 * GB, lastModified: nowMs - 20 * DAY_MS },
          { id: 9, parentId: 4, name: 'Downloads', path: 'C:\\Users\\dev\\Downloads', isDir: true, size: 0, lastModified: nowMs },
          { id: 10, parentId: 9, name: 'ubuntu.iso', path: 'C:\\Users\\dev\\Downloads\\ubuntu.iso', isDir: false, size: 6 * GB, lastModified: nowMs - 220 * DAY_MS, contentKey: 'iso#v1' },
          { id: 11, parentId: 9, name: 'ubuntu-copy.iso', path: 'C:\\Users\\dev\\Downloads\\ubuntu-copy.iso', isDir: false, size: 6 * GB, lastModified: nowMs - 45 * DAY_MS, contentKey: 'iso#v1' },
          { id: 12, parentId: 9, name: 'ubuntu-custom.iso', path: 'C:\\Users\\dev\\Downloads\\ubuntu-custom.iso', isDir: false, size: 6 * GB, lastModified: nowMs - 12 * DAY_MS, contentKey: 'iso#custom' },
          { id: 13, parentId: 4, name: 'old-backup.zip', path: 'C:\\Users\\dev\\old-backup.zip', isDir: false, size: 15 * GB, lastModified: nowMs - 400 * DAY_MS },
        ];

  const { nodes, nodeIds, rootId } = buildArenaNodes(inputs, os);
  const usedBytes = nodes.get(rootId)?.size ?? 0;

  return {
    id: `fixture-${os}`,
    label: `Fixture ${os}`,
    mountPath: os === 'windows' ? 'C:\\' : '/',
    os,
    driveType: 'nvme',
    fileSystem: os === 'windows' ? 'NTFS' : 'APFS',
    totalCapacityBytes: 256 * GB,
    usedBytes,
    rootId,
    scanSource: 'test-fixture',
    scannedAt: nowMs,
    scanStats: {
      durationMs: 1,
      filesScanned: inputs.filter((i) => !i.isDir).length,
      foldersScanned: inputs.filter((i) => i.isDir).length,
      bytesScanned: usedBytes,
      filesPerSecond: 10000,
      peakNodesInMemory: nodeIds.length,
      engineLabel: 'Test Fixture',
    },
    nodes,
    nodeIds,
  };
}
