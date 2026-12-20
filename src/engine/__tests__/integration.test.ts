import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestVolume } from './fixtures.ts';
import {
  applyDeletionToVolume,
  buildArenaNodes,
  getCategoryBreakdown,
  restoreSnapshotToVolume,
  type ArenaNodeInput,
} from '../arenaTree.ts';
import { findDuplicatesSync } from '../duplicates.ts';
import {
  filterLargeAndStaleFiles,
  resolveCleanupQueue,
  selectDuplicatePreset,
} from '../cleanup.ts';
import { computeSquarifiedTreemap, computeSunburstArcs } from '../layouts.ts';
import { GB, MB } from '../format.ts';

test('integration: Windows and macOS test volumes build valid trees with guardrails, junk, and duplicates', () => {
  for (const os of ['windows', 'macos'] as const) {
    const vol = buildTestVolume(os);
    assert.ok(vol.usedBytes > 0);
    const breakdown = getCategoryBreakdown(vol);
    const catSum = breakdown.reduce((acc, c) => acc + c.bytes, 0);
    assert.equal(catSum, vol.usedBytes);

    const dups = findDuplicatesSync(vol, 1024);
    assert.ok(dups.groups.length >= 1);

    const treemap = computeSquarifiedTreemap(vol.nodes, vol.rootId, 960, 520);
    assert.ok(treemap.length > 0);

    const sunburst = computeSunburstArcs(vol.nodes, vol.rootId, { size: 380, maxDepth: 3 });
    assert.ok(sunburst.length > 0);
  }
});

test('integration: full workflow — guardrail reject, partial-hash decoy reject, cleanup, undo restore', () => {
  const vol = buildTestVolume('windows');
  const initialUsed = vol.usedBytes;

  const dupResult = findDuplicatesSync(vol, 1024);
  for (const group of dupResult.groups) {
    const names = group.nodeIds.map((id) => vol.nodes.get(id)?.name ?? '');
    assert.equal(names.includes('ubuntu-custom.iso'), false);
  }

  const protectedNode = vol.nodeIds
    .map((id) => vol.nodes.get(id)!)
    .find((n) => n.isProtected && n.path.includes('System32'));
  assert.ok(protectedNode);

  const safeNodeIds = vol.nodeIds.filter((id) => {
    const n = vol.nodes.get(id)!;
    return !n.isDir && !n.isProtected && n.safety === 'safe';
  });
  const dupCopies = selectDuplicatePreset(vol, dupResult.groups, 'keep-oldest');

  const resolved = resolveCleanupQueue(vol, [protectedNode!.id, ...safeNodeIds, ...dupCopies]);
  assert.deepEqual(resolved.rejectedProtectedIds, [protectedNode!.id]);
  assert.ok(resolved.totalReclaimBytes >= 14 * GB);

  const deletion = applyDeletionToVolume(vol, resolved.effectiveIds);
  assert.equal(deletion.freedBytes, resolved.totalReclaimBytes);
  assert.equal(deletion.nextVolume.usedBytes, initialUsed - resolved.totalReclaimBytes);
  assert.equal(deletion.nextVolume.nodes.has(protectedNode!.id), true);

  const restored = restoreSnapshotToVolume(
    deletion.nextVolume,
    deletion.removedSnapshot,
    deletion.parentLinks,
  );
  assert.equal(restored.usedBytes, initialUsed);
  assert.equal(restored.nodeIds.length, vol.nodeIds.length);
});

test('integration: large & stale filter excludes protected OS files by default', () => {
  const vol = buildTestVolume('windows');
  const stale = filterLargeAndStaleFiles(vol, {
    minSizeBytes: 500 * MB,
    minAgeDays: 90,
    nowMs: Date.UTC(2026, 11, 20),
  });
  assert.ok(stale.length > 0);
  for (const node of stale) {
    assert.equal(node.isProtected, false);
    assert.ok(node.size >= 500 * MB);
  }
});

test('performance benchmark: 50,000-node arena indexing and rollup completes fast', () => {
  const now = Date.now();
  const inputs: ArenaNodeInput[] = [
    { id: 0, parentId: null, name: 'C:\\', path: 'C:\\', isDir: true, size: 0, lastModified: now },
  ];
  let id = 1;
  const topFolders = 20;
  const subPerTop = 50;
  const filesPerSub = 49;

  for (let t = 0; t < topFolders; t++) {
    const tid = id++;
    inputs.push({ id: tid, parentId: 0, name: `proj-${t}`, path: `C:\\Users\\dev\\proj-${t}`, isDir: true, size: 0, lastModified: now });
    for (let s = 0; s < subPerTop; s++) {
      const sid = id++;
      const subName = s % 5 === 0 ? 'node_modules' : `mod-${s}`;
      const subPath = `C:\\Users\\dev\\proj-${t}\\${subName}`;
      inputs.push({ id: sid, parentId: tid, name: subName, path: subPath, isDir: true, size: 0, lastModified: now });
      for (let f = 0; f < filesPerSub; f++) {
        inputs.push({
          id: id++,
          parentId: sid,
          name: `file-${f}.js`,
          path: `${subPath}\\file-${f}.js`,
          isDir: false,
          size: (f + 1) * 1024,
          lastModified: now - f * 86_400_000,
        });
      }
    }
  }

  assert.equal(inputs.length, 50_021);
  const start = performance.now();
  const { nodes, rootId } = buildArenaNodes(inputs, 'windows');
  const elapsed = performance.now() - start;

  assert.equal(nodes.get(rootId)!.fileCount, topFolders * subPerTop * filesPerSub);
  assert.ok(elapsed < 3000, `50k arena build took ${elapsed.toFixed(1)} ms`);

  const tmStart = performance.now();
  const rects = computeSquarifiedTreemap(nodes, rootId, 1000, 500);
  const tmElapsed = performance.now() - tmStart;
  assert.equal(rects.length, topFolders);
  assert.ok(tmElapsed < 50, `Treemap layout took ${tmElapsed.toFixed(1)} ms`);
});
