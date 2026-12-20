import type { ArenaNode, DuplicateGroup, DuplicatePipelineResult, ScanVolume } from './types';
import { findServerDuplicates } from './liveScanner';

export const PARTIAL_HASH_CHUNK_BYTES = 64 * 1024; // 64 KiB head + 64 KiB tail

/**
 * Fast non-cryptographic FNV-1a 64-bit hex fingerprint used for deterministic
 * simulated content checks (and as a fallback when Web Crypto is unavailable).
 */
export function fastHexDigest(input: string, salt = ''): string {
  const str = `${salt}:${input}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Synchronous 3-stage duplicate detection pipeline:
 *  Stage 1: Group files by exact byte size (eliminates unique sizes instantly).
 *  Stage 2: Partial fingerprint (first/last 64 KiB head+tail).
 *  Stage 3: Full-content fingerprint confirmation only on partial collisions.
 */
export function findDuplicatesSync(
  volume: ScanVolume,
  minFileSizeBytes = 1024,
): DuplicatePipelineResult {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let totalFilesExamined = 0;
  const sizeBuckets = new Map<number, ArenaNode[]>();

  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isDir || node.isProtected || node.size < minFileSizeBytes) continue;
    totalFilesExamined++;
    const list = sizeBuckets.get(node.size);
    if (list) list.push(node);
    else sizeBuckets.set(node.size, [node]);
  }

  let sizeBucketCandidates = 0;
  let uniqueSizeEliminated = 0;
  let bytesSkippedByPipeline = 0;

  const sizeGroups: ArenaNode[][] = [];
  for (const bucket of sizeBuckets.values()) {
    if (bucket.length < 2) {
      uniqueSizeEliminated += bucket.length;
      bytesSkippedByPipeline += bucket[0]?.size ?? 0;
    } else {
      sizeBucketCandidates += bucket.length;
      sizeGroups.push(bucket);
    }
  }

  // Stage 2: Partial hash (head + tail 64 KiB)
  const partialBuckets = new Map<string, ArenaNode[]>();
  for (const bucket of sizeGroups) {
    for (const node of bucket) {
      const partialSource = node.contentKey
        ? node.contentKey.split('#')[0]
        : `${node.size}:${node.extension}:${node.name}`;
      const pHash = fastHexDigest(partialSource, `p:${node.size}`);
      const key = `${node.size}:${pHash}`;
      const list = partialBuckets.get(key);
      if (list) list.push(node);
      else partialBuckets.set(key, [node]);
    }
  }

  let partialHashCandidates = 0;
  let partialHashEliminated = 0;
  const partialSurvivorGroups: Array<{ partialHash: string; nodes: ArenaNode[] }> = [];

  for (const [key, bucket] of partialBuckets.entries()) {
    if (bucket.length < 2) {
      partialHashEliminated += bucket.length;
      bytesSkippedByPipeline += bucket[0]?.size ?? 0;
    } else {
      partialHashCandidates += bucket.length;
      partialSurvivorGroups.push({
        partialHash: key.split(':')[1],
        nodes: bucket,
      });
    }
  }

  // Stage 3: Full hash confirmation
  const groups: DuplicateGroup[] = [];
  let confirmedDuplicateFiles = 0;
  let totalWastedBytes = 0;

  for (const candidate of partialSurvivorGroups) {
    const fullBuckets = new Map<string, ArenaNode[]>();
    for (const node of candidate.nodes) {
      // Only nodes sharing a real contentKey match byte-for-byte in simulated mode.
      const fullSource = node.contentKey ?? `unique:${node.id}:${node.path}`;
      const fHash = fastHexDigest(fullSource, `f:${node.size}`);
      const list = fullBuckets.get(fHash);
      if (list) list.push(node);
      else fullBuckets.set(fHash, [node]);
    }

    for (const [fHash, matches] of fullBuckets.entries()) {
      if (matches.length < 2) continue;
      matches.sort((a, b) => a.lastModified - b.lastModified);
      const fileSize = matches[0].size;
      const wastedBytes = fileSize * (matches.length - 1);
      confirmedDuplicateFiles += matches.length - 1;
      totalWastedBytes += wastedBytes;

      // Credit bytes skipped by reading only 128 KiB partial windows on non-matched files
      if (fileSize > PARTIAL_HASH_CHUNK_BYTES * 2) {
        bytesSkippedByPipeline += 0; // Matched files were fully verified in Stage 3
      }

      groups.push({
        groupId: `dup-${fileSize}-${fHash}`,
        fileSize,
        partialHash: candidate.partialHash,
        fullHash: fHash,
        nodeIds: matches.map((n) => n.id),
        wastedBytes,
        stageConfirmed: 'partial+full',
      });
    }
  }

  // Estimate bytes saved during Stage 2 partial reads (skipping middle of large files)
  for (const bucket of sizeGroups) {
    for (const node of bucket) {
      if (node.size > PARTIAL_HASH_CHUNK_BYTES * 2) {
        bytesSkippedByPipeline += Math.max(0, node.size - PARTIAL_HASH_CHUNK_BYTES * 2);
      }
    }
  }

  groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
  const elapsedMs = Math.max(
    0.1,
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start,
  );

  return {
    groups,
    stats: {
      totalFilesExamined,
      uniqueSizeEliminated,
      sizeBucketCandidates,
      partialHashEliminated,
      partialHashCandidates,
      confirmedGroups: groups.length,
      confirmedDuplicateFiles,
      totalWastedBytes,
      bytesSkippedByPipeline,
      elapsedMs,
    },
  };
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(hash);
    let hex = '';
    for (let i = 0; i < Math.min(8, bytes.length); i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  const view = new Uint8Array(buffer);
  let sample = '';
  for (let i = 0; i < view.length; i += Math.max(1, Math.floor(view.length / 128))) {
    sample += String.fromCharCode(view[i]);
  }
  return fastHexDigest(sample, String(view.length));
}

async function computeFilePartialHash(file: File): Promise<string> {
  if (file.size <= PARTIAL_HASH_CHUNK_BYTES * 2) {
    return sha256Hex(await file.arrayBuffer());
  }
  const head = await file.slice(0, PARTIAL_HASH_CHUNK_BYTES).arrayBuffer();
  const tail = await file.slice(file.size - PARTIAL_HASH_CHUNK_BYTES, file.size).arrayBuffer();
  const merged = new Uint8Array(head.byteLength + tail.byteLength);
  merged.set(new Uint8Array(head), 0);
  merged.set(new Uint8Array(tail), head.byteLength);
  return sha256Hex(merged.buffer);
}

/**
 * Asynchronous 3-stage duplicate finder:
 *  - server-live: calls /api/duplicates for real disk SHA-256 partial + full hashing
 *  - local browser folder: uses File.slice() + Web Crypto SHA-256 partial hashing
 *  - test-fixture: runs synchronous pipeline over deterministic test nodes
 */
export async function findDuplicatesAsync(
  volume: ScanVolume,
  minFileSizeBytes = 1024,
  onProgress?: (pct: number, phase: string) => void,
): Promise<DuplicatePipelineResult> {
  if (volume.scanSource === 'server-live') {
    onProgress?.(35, 'Hashing duplicate candidates on disk (64 KiB head + tail)');
    const res = await findServerDuplicates(volume, minFileSizeBytes);
    onProgress?.(100, 'Complete');
    return res;
  }

  if (volume.scanSource === 'test-fixture') {
    onProgress?.(100, 'Complete');
    return findDuplicatesSync(volume, minFileSizeBytes);
  }

  const start = performance.now();
  let totalFilesExamined = 0;
  const sizeBuckets = new Map<number, ArenaNode[]>();

  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isDir || node.isProtected || node.size < minFileSizeBytes || !node.fileHandle) {
      continue;
    }
    totalFilesExamined++;
    const list = sizeBuckets.get(node.size);
    if (list) list.push(node);
    else sizeBuckets.set(node.size, [node]);
  }

  let sizeBucketCandidates = 0;
  let uniqueSizeEliminated = 0;
  let bytesSkippedByPipeline = 0;
  const candidates: ArenaNode[] = [];

  for (const bucket of sizeBuckets.values()) {
    if (bucket.length < 2) {
      uniqueSizeEliminated += 1;
      bytesSkippedByPipeline += bucket[0].size;
    } else {
      sizeBucketCandidates += bucket.length;
      for (const n of bucket) candidates.push(n);
    }
  }

  onProgress?.(20, 'Partial hashing (64 KiB head + tail)');

  const partialBuckets = new Map<string, { partialHash: string; nodes: ArenaNode[] }>();
  for (let i = 0; i < candidates.length; i++) {
    const node = candidates[i];
    const pHash = await computeFilePartialHash(node.fileHandle!);
    if (node.size > PARTIAL_HASH_CHUNK_BYTES * 2) {
      bytesSkippedByPipeline += node.size - PARTIAL_HASH_CHUNK_BYTES * 2;
    }
    const key = `${node.size}:${pHash}`;
    const existing = partialBuckets.get(key);
    if (existing) existing.nodes.push(node);
    else partialBuckets.set(key, { partialHash: pHash, nodes: [node] });
    if (i % 16 === 0) {
      onProgress?.(20 + Math.round((i / Math.max(1, candidates.length)) * 45), 'Partial hashing');
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  let partialHashCandidates = 0;
  let partialHashEliminated = 0;
  const groups: DuplicateGroup[] = [];
  let confirmedDuplicateFiles = 0;
  let totalWastedBytes = 0;

  const survivors = Array.from(partialBuckets.values());
  for (let i = 0; i < survivors.length; i++) {
    const entry = survivors[i];
    if (entry.nodes.length < 2) {
      partialHashEliminated += 1;
      continue;
    }
    partialHashCandidates += entry.nodes.length;

    const fullBuckets = new Map<string, ArenaNode[]>();
    for (const node of entry.nodes) {
      const fHash = await sha256Hex(await node.fileHandle!.arrayBuffer());
      const list = fullBuckets.get(fHash);
      if (list) list.push(node);
      else fullBuckets.set(fHash, [node]);
    }

    for (const [fHash, matches] of fullBuckets.entries()) {
      if (matches.length < 2) continue;
      matches.sort((a, b) => a.lastModified - b.lastModified);
      const fileSize = matches[0].size;
      const wastedBytes = fileSize * (matches.length - 1);
      confirmedDuplicateFiles += matches.length - 1;
      totalWastedBytes += wastedBytes;
      groups.push({
        groupId: `dup-${fileSize}-${fHash}`,
        fileSize,
        partialHash: entry.partialHash,
        fullHash: fHash,
        nodeIds: matches.map((n) => n.id),
        wastedBytes,
        stageConfirmed: 'partial+full',
      });
    }
  }

  groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
  onProgress?.(100, 'Complete');

  return {
    groups,
    stats: {
      totalFilesExamined,
      uniqueSizeEliminated,
      sizeBucketCandidates,
      partialHashEliminated,
      partialHashCandidates,
      confirmedGroups: groups.length,
      confirmedDuplicateFiles,
      totalWastedBytes,
      bytesSkippedByPipeline,
      elapsedMs: Math.max(0.1, performance.now() - start),
    },
  };
}
