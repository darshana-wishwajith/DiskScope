import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SIMULATED_DRIVE_PROFILES,
  buildSimulatedVolumeSync,
} from '../simulator.ts';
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

test('integration: all simulated SSD/HDD profiles build valid trees with protected paths, junk, and duplicates', () => {
  for (const profile of SIMULATED_DRIVE_PROFILES) {
    const vol = buildSimulatedVolumeSync(profile.id);
    assert.ok(vol.usedBytes > 0, `${profile.id} usedBytes must be > 0`);
    assert.ok(vol.usedBytes < vol.totalCapacityBytes, `${profile.id} must fit inside capacity`);

    const breakdown = getCategoryBreakdown(vol);
    const catSum = breakdown.reduce((acc, c) => acc + c.bytes, 0);
    assert.equal(catSum, vol.usedBytes, `${profile.id} category breakdown must equal usedBytes`);

    const dups = findDuplicatesSync(vol, 1024);
    assert.ok(dups.groups.length >= 1, `${profile.id} should contain duplicate clusters`);

    const treemap = computeSquarifiedTreemap(vol.nodes, vol.rootId, 960, 520);
    assert.ok(treemap.length > 0, `${profile.id} treemap must produce rects`);

    const sunburst = computeSunburstArcs(vol.nodes, vol.rootId, { size: 380, maxDepth: 3 });
    assert.ok(sunburst.length > 0, `${profile.id} sunburst must produce arcs`);
  }
});

test('integration: Windows NVMe full workflow — scan, guardrail reject, duplicate cleanup, undo restore', () => {
  const vol = buildSimulatedVolumeSync('win-nvme-1tb');
  const initialUsed = vol.usedBytes;

  // Verify near-miss partial-hash ISO decoy is NOT flagged as a duplicate
  const dupResult = findDuplicatesSync(vol, 1024);
  for (const group of dupResult.groups) {
    const names = group.nodeIds.map((id) => vol.nodes.get(id)?.name ?? '');
    assert.equal(
      names.includes('ubuntu-24.04-custom-remaster.iso'),
      false,
      'Partial-hash collision decoy must be rejected by Stage 3 full hash',
    );
  }

  // Pick a protected Windows node + duplicate copies + all safe cache/temp files
  const protectedNode = vol.nodeIds
    .map((id) => vol.nodes.get(id)!)
    .find((n) => n.isProtected && n.path.includes('System32'));
  assert.ok(protectedNode, 'Must have protected System32 node');

  const safeNodeIds = vol.nodeIds.filter((id) => {
    const n = vol.nodes.get(id)!;
    return !n.isDir && !n.isProtected && n.safety === 'safe';
  });
  const dupCopies = selectDuplicatePreset(vol, dupResult.groups, 'keep-oldest');

  const queue = [protectedNode!.id, ...safeNodeIds, ...dupCopies];
  const resolved = resolveCleanupQueue(vol, queue);

  assert.deepEqual(resolved.rejectedProtectedIds, [protectedNode!.id]);
  assert.ok(resolved.totalReclaimBytes > 20 * GB, 'Expected substantial reclaimable space');

  // Execute deletion and verify byte conservation
  const deletion = applyDeletionToVolume(vol, resolved.effectiveIds);
  assert.equal(deletion.freedBytes, resolved.totalReclaimBytes);
  assert.equal(deletion.nextVolume.usedBytes, initialUsed - resolved.totalReclaimBytes);
  assert.equal(deletion.nextVolume.nodes.has(protectedNode!.id), true, 'Protected node must survive');

  // Restore snapshot and confirm 100% rollback
  const restored = restoreSnapshotToVolume(
    deletion.nextVolume,
    deletion.removedSnapshot,
    deletion.parentLinks,
  );
  assert.equal(restored.usedBytes, initialUsed);
  assert.equal(restored.nodeIds.length, vol.nodeIds.length);
});

test('integration: large & stale filter excludes protected OS files by default', () => {
  const vol = buildSimulatedVolumeSync('win-nvme-1tb');
  const stale = filterLargeAndStaleFiles(vol, {
    minSizeBytes: 500 * MB,
    minAgeDays: 90,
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
  assert.ok(elapsed < 3000, `50k arena build took ${elapsed.toFixed(1)} ms (too slow)`);

  // Verify treemap layout on root is instantaneous
  const tmStart = performance.now();
  const rects = computeSquarifiedTreemap(nodes, rootId, 1000, 500);
  const tmElapsed = performance.now() - tmStart;
  assert.equal(rects.length, topFolders);
  assert.ok(tmElapsed < 50, `Treemap layout took ${tmElapsed.toFixed(1)} ms`);
});
