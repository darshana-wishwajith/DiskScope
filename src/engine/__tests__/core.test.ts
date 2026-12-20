import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes,
  formatCount,
  formatDuration,
  formatPercent,
  extractExtension,
  DAY_MS,
  MB,
  GB,
} from '../format.ts';
import { checkProtectedPath } from '../guardrails.ts';
import { classifyNode } from '../classifier.ts';
import {
  buildArenaNodes,
  getAncestors,
  applyDeletionToVolume,
  restoreSnapshotToVolume,
  getCategoryBreakdown,
} from '../arenaTree.ts';
import { computeSquarifiedTreemap, computeSunburstArcs } from '../layouts.ts';
import { findDuplicatesSync } from '../duplicates.ts';
import {
  resolveCleanupQueue,
  selectDuplicatePreset,
  filterLargeAndStaleFiles,
  generateCleanupScript,
  collectDirectoryCandidates,
  selectSafeInDirectory,
  selectSmartCleanPreset,
  groupNodesBySafety,
  groupNodesByParentDir,
  getCleanupReason,
} from '../cleanup.ts';
import type { ScanVolume } from '../types.ts';

function makeTestVolume(os: 'windows' | 'macos' | 'linux' = 'windows'): ScanVolume {
  const now = Date.UTC(2026, 11, 20);
  const rootPath = os === 'windows' ? 'C:\\' : '/';
  const { nodes, nodeIds, rootId } = buildArenaNodes(
    [
      { id: 0, parentId: null, name: rootPath, path: rootPath, isDir: true, size: 0, lastModified: now },
      { id: 1, parentId: 0, name: 'Windows', path: 'C:\\Windows', isDir: true, size: 0, lastModified: now },
      { id: 2, parentId: 1, name: 'System32', path: 'C:\\Windows\\System32', isDir: true, size: 0, lastModified: now },
      { id: 3, parentId: 2, name: 'ntoskrnl.exe', path: 'C:\\Windows\\System32\\ntoskrnl.exe', isDir: false, size: 12 * MB, lastModified: now - 400 * DAY_MS },
      { id: 4, parentId: 0, name: 'Users', path: 'C:\\Users', isDir: true, size: 0, lastModified: now },
      { id: 5, parentId: 4, name: 'dev', path: 'C:\\Users\\dev', isDir: true, size: 0, lastModified: now },
      { id: 6, parentId: 5, name: 'node_modules', path: 'C:\\Users\\dev\\node_modules', isDir: true, size: 0, lastModified: now - 10 * DAY_MS },
      { id: 7, parentId: 6, name: 'pkg-a.js', path: 'C:\\Users\\dev\\node_modules\\pkg-a.js', isDir: false, size: 600 * MB, lastModified: now - 10 * DAY_MS },
      { id: 8, parentId: 6, name: 'pkg-b.js', path: 'C:\\Users\\dev\\node_modules\\pkg-b.js', isDir: false, size: 400 * MB, lastModified: now - 12 * DAY_MS },
      { id: 9, parentId: 5, name: 'AppData', path: 'C:\\Users\\dev\\AppData', isDir: true, size: 0, lastModified: now },
      { id: 10, parentId: 9, name: 'Temp', path: 'C:\\Users\\dev\\AppData\\Local\\Temp', isDir: true, size: 0, lastModified: now - 20 * DAY_MS },
      { id: 11, parentId: 10, name: 'old.tmp', path: 'C:\\Users\\dev\\AppData\\Local\\Temp\\old.tmp', isDir: false, size: 250 * MB, lastModified: now - 120 * DAY_MS },
      { id: 12, parentId: 5, name: 'Downloads', path: 'C:\\Users\\dev\\Downloads', isDir: true, size: 0, lastModified: now },
      { id: 13, parentId: 12, name: 'setup.exe', path: 'C:\\Users\\dev\\Downloads\\setup.exe', isDir: false, size: 800 * MB, lastModified: now - 200 * DAY_MS, contentKey: 'iso-head-1#body-v1' },
      { id: 14, parentId: 12, name: 'setup-copy.exe', path: 'C:\\Users\\dev\\Downloads\\setup-copy.exe', isDir: false, size: 800 * MB, lastModified: now - 40 * DAY_MS, contentKey: 'iso-head-1#body-v1' },
      { id: 15, parentId: 12, name: 'same-head-diff-body.exe', path: 'C:\\Users\\dev\\Downloads\\same-head-diff-body.exe', isDir: false, size: 800 * MB, lastModified: now - 5 * DAY_MS, contentKey: 'iso-head-1#body-v2' },
      { id: 16, parentId: 5, name: 'clip.mp4', path: 'C:\\Users\\dev\\clip.mp4', isDir: false, size: 2 * GB, lastModified: now - 400 * DAY_MS, contentKey: 'video-unique' },
    ],
    os,
  );

  return {
    id: 'test-vol',
    label: 'Test NVMe',
    mountPath: rootPath,
    os,
    driveType: 'nvme',
    fileSystem: 'NTFS',
    totalCapacityBytes: 100 * GB,
    usedBytes: nodes.get(rootId)!.size,
    rootId,
    scanSource: 'test-fixture',
    scannedAt: now,
    scanStats: {
      durationMs: 12,
      filesScanned: 8,
      foldersScanned: 9,
      bytesScanned: nodes.get(rootId)!.size,
      filesPerSecond: 667,
      peakNodesInMemory: nodeIds.length,
      engineLabel: 'Unit Test Arena',
    },
    nodes,
    nodeIds,
  };
}

test('format utilities handle edge cases and precision', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-42), '0 B');
  assert.equal(formatBytes(1500), '1.50 KB');
  assert.equal(formatBytes(1500 * MB), '1.50 GB');
  assert.equal(formatBytes(1024, true), '1.00 KiB');
  assert.equal(formatCount(123456), '123,456');
  assert.equal(formatDuration(450), '450 ms');
  assert.equal(formatDuration(2450), '2.45 s');
  assert.equal(formatPercent(0.254), '25.4%');
  assert.equal(formatPercent(0.0002), '<0.1%');
  assert.equal(extractExtension('archive.tar.gz'), 'gz');
  assert.equal(extractExtension('.gitignore'), '');
  assert.equal(extractExtension('Makefile'), '');
});

test('guardrails block OS critical paths across Windows, macOS, Linux, and keys', () => {
  assert.equal(checkProtectedPath('C:\\Windows\\System32\\kernel32.dll', 'windows').isProtected, true);
  assert.equal(checkProtectedPath('C:\\Program Files\\App\\app.exe', 'windows').isProtected, true);
  assert.equal(checkProtectedPath('C:\\pagefile.sys', 'windows').isProtected, true);
  assert.equal(checkProtectedPath('C:\\Windows\\Temp\\scratch.tmp', 'windows').isProtected, false);
  assert.equal(checkProtectedPath('C:\\Users\\dev\\Downloads\\old.iso', 'windows').isProtected, false);

  assert.equal(checkProtectedPath('/System/Library/CoreServices', 'macos').isProtected, true);
  assert.equal(checkProtectedPath('/usr/bin/env', 'macos').isProtected, true);
  assert.equal(checkProtectedPath('/Users/dev/Library/Caches/npm', 'macos').isProtected, false);

  assert.equal(checkProtectedPath('/etc/fstab', 'linux').isProtected, true);
  assert.equal(checkProtectedPath('/boot/vmlinuz', 'linux').isProtected, true);
  assert.equal(checkProtectedPath('/home/dev/.cache/pip', 'linux').isProtected, false);

  assert.equal(checkProtectedPath('/home/dev/.ssh/id_ed25519', 'linux').isProtected, true);
  assert.equal(checkProtectedPath('C:\\', 'windows').isProtected, true);
  assert.equal(checkProtectedPath('/', 'macos').isProtected, true);
});

test('classifier accurately identifies junk categories and safety levels', () => {
  const cache = classifyNode('/Users/alex/Library/Caches/Chrome/data', 'data', false, 'macos');
  assert.equal(cache.category, 'caches');
  assert.equal(cache.safety, 'safe');

  const tmp = classifyNode('C:\\Users\\dev\\AppData\\Local\\Temp\\x.tmp', 'x.tmp', false, 'windows');
  assert.equal(tmp.category, 'temp');
  assert.equal(tmp.safety, 'safe');

  const log = classifyNode('/var/log/nginx/error.log', 'error.log', false, 'linux');
  assert.equal(log.category, 'logs');
  assert.equal(log.safety, 'safe');

  const build = classifyNode('C:\\dev\\app\\node_modules', 'node_modules', true, 'windows');
  assert.equal(build.category, 'build');
  assert.equal(build.safety, 'caution');

  const installer = classifyNode('C:\\Users\\dev\\Downloads\\ubuntu.iso', 'ubuntu.iso', false, 'windows');
  assert.equal(installer.category, 'installers');
  assert.equal(installer.safety, 'caution');

  const sys = classifyNode('C:\\Windows\\System32\\cmd.exe', 'cmd.exe', false, 'windows');
  assert.equal(sys.category, 'system');
  assert.equal(sys.isProtected, true);
  assert.equal(sys.safety, 'protected');
});

test('arena tree rolls up byte sizes, counts, ancestors, and category totals accurately', () => {
  const vol = makeTestVolume();
  const expectedTotal =
    12 * MB + 600 * MB + 400 * MB + 250 * MB + 800 * MB + 800 * MB + 800 * MB + 2 * GB;
  assert.equal(vol.usedBytes, expectedTotal);
  assert.equal(vol.nodes.get(vol.rootId)!.fileCount, 8);
  assert.equal(vol.nodes.get(6)!.size, 1000 * MB); // node_modules

  const ancestors = getAncestors(vol.nodes, 7);
  assert.deepEqual(
    ancestors.map((a) => a.name),
    ['C:\\', 'Users', 'dev', 'node_modules', 'pkg-a.js'],
  );

  const breakdown = getCategoryBreakdown(vol);
  const sum = breakdown.reduce((acc, b) => acc + b.bytes, 0);
  assert.equal(sum, expectedTotal);
});

test('squarified treemap conserves total area and stays within container bounds', () => {
  const vol = makeTestVolume();
  const width = 800;
  const height = 400;
  const rects = computeSquarifiedTreemap(vol.nodes, 5, width, height, { minAreaRatio: 0.001 });
  assert.ok(rects.length > 0);

  let areaSum = 0;
  for (const r of rects) {
    assert.ok(r.x >= -0.01 && r.y >= -0.01);
    assert.ok(r.x + r.w <= width + 0.01);
    assert.ok(r.y + r.h <= height + 0.01);
    assert.ok(r.w > 0 && r.h > 0);
    areaSum += r.w * r.h;
  }
  assert.ok(Math.abs(areaSum - width * height) < 1, `Area delta too high: ${areaSum}`);
});

test('sunburst generates valid concentric SVG arc commands', () => {
  const vol = makeTestVolume();
  const arcs = computeSunburstArcs(vol.nodes, vol.rootId, { size: 360, maxDepth: 3 });
  assert.ok(arcs.length > 0);
  for (const arc of arcs) {
    assert.ok(arc.d.startsWith('M '));
    assert.ok(arc.d.endsWith(' Z'));
    assert.ok(arc.outerRadius > arc.innerRadius);
    assert.ok(arc.endAngle > arc.startAngle);
  }
});

test('3-stage duplicate pipeline distinguishes partial collisions from true byte matches', () => {
  const vol = makeTestVolume();
  const res = findDuplicatesSync(vol, 1024);
  // setup.exe and setup-copy.exe match; same-head-diff-body.exe must be eliminated in stage 3!
  assert.equal(res.groups.length, 1);
  assert.deepEqual(res.groups[0].nodeIds.sort((a, b) => a - b), [13, 14]);
  assert.equal(res.groups[0].wastedBytes, 800 * MB);
  assert.ok(res.stats.bytesSkippedByPipeline > 0);

  const keepOldest = selectDuplicatePreset(vol, res.groups, 'keep-oldest');
  assert.deepEqual(keepOldest, [14]);
  const keepNewest = selectDuplicatePreset(vol, res.groups, 'keep-newest');
  assert.deepEqual(keepNewest, [13]);
});

test('cleanup queue resolver prevents double-counting nested selections and blocks protected paths', () => {
  const vol = makeTestVolume();
  // Select: System32 (protected id=2), node_modules (id=6), child pkg-a.js (id=7), old.tmp (id=11)
  const resolved = resolveCleanupQueue(vol, [2, 6, 7, 11]);
  assert.deepEqual(resolved.rejectedProtectedIds, [2]);
  assert.deepEqual(resolved.shadowedIds, [7]);
  assert.deepEqual(resolved.effectiveIds.sort((a, b) => a - b), [6, 11]);
  assert.equal(resolved.totalReclaimBytes, 1000 * MB + 250 * MB);
  assert.equal(resolved.totalFilesAffected, 3);
});

test('deletion and undo restore conserve exact byte counts and hierarchy', () => {
  const vol = makeTestVolume();
  const initialBytes = vol.usedBytes;
  const resolved = resolveCleanupQueue(vol, [6, 11]); // node_modules + old.tmp

  const deleted = applyDeletionToVolume(vol, resolved.effectiveIds);
  assert.equal(deleted.freedBytes, 1250 * MB);
  assert.equal(deleted.removedFileCount, 3);
  assert.equal(deleted.nextVolume.usedBytes, initialBytes - 1250 * MB);
  assert.equal(deleted.nextVolume.nodes.has(6), false);

  const restored = restoreSnapshotToVolume(
    deleted.nextVolume,
    deleted.removedSnapshot,
    deleted.parentLinks,
  );
  assert.equal(restored.usedBytes, initialBytes);
  assert.equal(restored.nodes.has(6), true);
  assert.equal(restored.nodes.has(7), true);
  assert.equal(restored.nodes.get(vol.rootId)!.fileCount, 8);
});

test('large/stale filters and cleanup script generator behave safely', () => {
  const vol = makeTestVolume();
  const now = Date.UTC(2026, 11, 20);
  const largeOld = filterLargeAndStaleFiles(vol, {
    minSizeBytes: 500 * MB,
    minAgeDays: 180,
    nowMs: now,
  });
  assert.deepEqual(largeOld.map((n) => n.id), [16, 13]);

  const protectedNode = vol.nodes.get(3)!;
  const safeNode = vol.nodes.get(11)!;
  const script = generateCleanupScript([protectedNode, safeNode], 'windows');
  assert.equal(script.filename, 'diskscope-cleanup.ps1');
  assert.equal(script.content.includes('ntoskrnl.exe'), false);
  assert.equal(script.content.includes('old.tmp'), true);
});

test('expanded classifier detects modern dev caches, build folders, OS clutter, and rotated logs', () => {
  assert.equal(classifyNode('/home/dev/app/.vite/deps', 'deps', false, 'linux').category, 'build');
  assert.equal(classifyNode('/home/dev/app/coverage', 'coverage', true, 'linux').category, 'build');
  assert.equal(classifyNode('/home/dev/.cache/huggingface/hub/model.bin', 'model.bin', false, 'linux').category, 'caches');
  assert.equal(classifyNode('/home/dev/app/tsconfig.tsbuildinfo', 'tsconfig.tsbuildinfo', false, 'linux').category, 'caches');
  assert.equal(classifyNode('/Users/dev/Desktop/.DS_Store', '.DS_Store', false, 'macos').category, 'temp');
  assert.equal(classifyNode('C:\\Users\\dev\\Pictures\\Thumbs.db', 'Thumbs.db', false, 'windows').category, 'temp');
  assert.equal(classifyNode('/var/log/app.log.1.gz', 'app.log.1.gz', false, 'linux').category, 'logs');
});

test('directory candidate collection, safe presets, and grouping prevent double-counting and block protected paths', () => {
  const vol = makeTestVolume();

  // Direct children of C:\Users\dev (node_modules, AppData, Downloads, clip.mp4)
  const direct = collectDirectoryCandidates(vol, 5, { recursive: false, expandMode: 'smart' });
  assert.equal(direct.items.length, 4);

  // Recursive smart mode collapses node_modules into a single reviewable group
  const recSmart = collectDirectoryCandidates(vol, 5, { recursive: true, expandMode: 'smart' });
  assert.ok(recSmart.items.some((n) => n.id === 6)); // node_modules dir
  assert.ok(!recSmart.items.some((n) => n.id === 7)); // child pkg-a.js collapsed

  // Recursive files mode exposes individual files for granular review
  const recFiles = collectDirectoryCandidates(vol, 5, { recursive: true, expandMode: 'files' });
  assert.ok(recFiles.items.some((n) => n.id === 7)); // pkg-a.js
  assert.ok(recFiles.items.some((n) => n.id === 8)); // pkg-b.js

  // Safe selector inside C:\ returns only safe non-protected Temp dir (id=10), never System32
  const safeIds = selectSafeInDirectory(vol, vol.rootId, { recursive: true, includeReview: false });
  assert.deepEqual(safeIds, [10]);

  // Smart clean presets separate safe vs build vs installers accurately
  assert.deepEqual(selectSmartCleanPreset(vol, 'safe'), [10]);
  assert.deepEqual(selectSmartCleanPreset(vol, 'build'), [6]);
  assert.equal(selectSmartCleanPreset(vol, 'installers').length, 3);
  assert.equal(selectSmartCleanPreset(vol, 'all-recommended').includes(3), false); // never System32

  // Grouping by safety and parent directory preserve accurate totals
  const bySafety = groupNodesBySafety(recSmart.items);
  assert.ok(bySafety.some((g) => g.safety === 'safe'));
  assert.ok(bySafety.some((g) => g.safety === 'caution'));

  const byParent = groupNodesByParentDir(vol, recFiles.items);
  const downloadsGroup = byParent.find((g) => g.dirName === 'Downloads');
  assert.ok(downloadsGroup && downloadsGroup.items.length === 3);

  // Plain-language explanations exist for all tiers
  assert.ok(getCleanupReason(vol.nodes.get(10)!).toLowerCase().includes('temporary'));
  assert.equal(getCleanupReason(vol.nodes.get(3)!), vol.nodes.get(3)!.protectedReason);
});
