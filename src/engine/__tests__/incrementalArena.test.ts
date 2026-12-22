import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArenaNodes, IncrementalArenaBuilder } from '../arenaTree.ts';
import type { ArenaNodeInput } from '../arenaTree.ts';

test('IncrementalArenaBuilder matches buildArenaNodes exactly including out-of-order batches', () => {
  const now = Date.UTC(2026, 11, 22);
  const all: ArenaNodeInput[] = [
    { id: 0, parentId: null, name: 'C:\\', path: 'C:\\', isDir: true, size: 0, lastModified: now },
    { id: 1, parentId: 0, name: 'Users', path: 'C:\\Users', isDir: true, size: 0, lastModified: now },
    { id: 2, parentId: 1, name: 'AppData', path: 'C:\\Users\\AppData', isDir: true, size: 0, lastModified: now },
    { id: 3, parentId: 2, name: 'Temp', path: 'C:\\Users\\AppData\\Temp', isDir: true, size: 0, lastModified: now },
    { id: 4, parentId: 3, name: 'a.tmp', path: 'C:\\Users\\AppData\\Temp\\a.tmp', isDir: false, size: 1200, lastModified: now - 5000 },
    { id: 5, parentId: 3, name: 'b.tmp', path: 'C:\\Users\\AppData\\Temp\\b.tmp', isDir: false, size: 4800, lastModified: now - 1000 },
    { id: 6, parentId: 1, name: 'Projects', path: 'C:\\Users\\Projects', isDir: true, size: 0, lastModified: now },
    { id: 7, parentId: 6, name: 'app.ts', path: 'C:\\Users\\Projects\\app.ts', isDir: false, size: 2500, lastModified: now - 200 },
  ];

  const batchResult = buildArenaNodes(all, 'windows');
  const inc = new IncrementalArenaBuilder('windows');

  // Deliberately ingest children before parents to verify orphan reconciliation
  inc.addNodes([all[4], all[5], all[7]]);
  inc.addNodes([all[3], all[2]]);
  const midSnap = inc.toSnapshot();
  assert.equal(midSnap.nodes.size, 5);
  inc.addNodes([all[1], all[6], all[0]]);

  const incResult = inc.finalize();
  assert.equal(incResult.rootId, batchResult.rootId);
  assert.equal(incResult.nodeIds.length, batchResult.nodeIds.length);
  for (const id of batchResult.nodeIds) {
    const a = batchResult.nodes.get(id)!;
    const b = incResult.nodes.get(id)!;
    assert.ok(b, `missing node ${id}`);
    assert.equal(b.size, a.size, `size mismatch on ${a.name}`);
    assert.equal(b.fileCount, a.fileCount, `fileCount mismatch on ${a.name}`);
    assert.equal(b.dirCount, a.dirCount, `dirCount mismatch on ${a.name}`);
    assert.equal(b.category, a.category, `category mismatch on ${a.name}`);
    assert.deepEqual(b.childrenIds, a.childrenIds, `children order mismatch on ${a.name}`);
  }
});

test('IncrementalArenaBuilder handles 20,000 streamed nodes smoothly across snapshots', () => {
  const inc = new IncrementalArenaBuilder('linux');
  const now = Date.now();
  inc.addNodes([{ id: 0, parentId: null, name: '/', path: '/', isDir: true, size: 0, lastModified: now }]);

  let nextId = 1;
  const start = performance.now();
  for (let d = 0; d < 200; d++) {
    const dirId = nextId++;
    const batch: ArenaNodeInput[] = [
      { id: dirId, parentId: 0, name: `dir-${d}`, path: `/dir-${d}`, isDir: true, size: 0, lastModified: now },
    ];
    for (let f = 0; f < 99; f++) {
      batch.push({
        id: nextId++,
        parentId: dirId,
        name: `file-${f}.log`,
        path: `/dir-${d}/file-${f}.log`,
        isDir: false,
        size: 1024,
        lastModified: now,
      });
    }
    inc.addNodes(batch);
    if (d % 40 === 0) {
      const snap = inc.toSnapshot();
      assert.ok(snap.nodes.get(0)!.size > 0);
    }
  }
  const final = inc.finalize();
  const elapsedMs = performance.now() - start;
  assert.equal(final.nodes.get(0)!.fileCount, 200 * 99);
  assert.equal(final.nodes.get(0)!.size, 200 * 99 * 1024);
  assert.ok(elapsedMs < 3000, `expected fast incremental build, took ${elapsedMs.toFixed(1)}ms`);
});
