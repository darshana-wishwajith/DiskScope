import {
  CATEGORY_META,
  type ArenaNode,
  type CategorySummary,
  type FileCategory,
  type OperatingSystem,
  type ScanVolume,
} from './types';
import { extractExtension } from './format';
import { classifyNode } from './classifier';

export interface ArenaNodeInput {
  id: number;
  parentId: number | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  lastModified: number;
  contentKey?: string;
  fileHandle?: File;
}

/**
 * Constructs a flat ArenaNode map and performs a single-pass iterative
 * post-order roll-up for directory sizes, counts, latest timestamps,
 * and dominant category attribution (never blows the call stack).
 */
export function buildArenaNodes(
  inputs: ArenaNodeInput[],
  os: OperatingSystem,
): { nodes: Map<number, ArenaNode>; nodeIds: number[]; rootId: number } {
  const nodes = new Map<number, ArenaNode>();
  const nodeIds: number[] = [];
  let rootId = 0;

  for (const inp of inputs) {
    const cls = classifyNode(inp.path, inp.name, inp.isDir, os);
    const node: ArenaNode = {
      id: inp.id,
      parentId: inp.parentId,
      name: inp.name,
      path: inp.path,
      isDir: inp.isDir,
      size: inp.isDir ? 0 : Math.max(0, inp.size),
      selfSize: inp.isDir ? 0 : Math.max(0, inp.size),
      fileCount: inp.isDir ? 0 : 1,
      dirCount: 0,
      lastModified: inp.lastModified,
      extension: inp.isDir ? '' : extractExtension(inp.name),
      category: cls.category,
      junkKind: cls.junkKind,
      safety: cls.safety,
      isProtected: cls.isProtected,
      protectedReason: cls.protectedReason,
      protectedRuleId: cls.protectedRuleId,
      childrenIds: [],
      contentKey: inp.contentKey,
      fileHandle: inp.fileHandle,
    };
    nodes.set(inp.id, node);
    nodeIds.push(inp.id);
    if (inp.parentId === null) {
      rootId = inp.id;
    }
  }

  for (const id of nodeIds) {
    const node = nodes.get(id)!;
    if (node.parentId !== null) {
      const parent = nodes.get(node.parentId);
      if (parent) {
        parent.childrenIds.push(id);
      }
    }
  }

  recomputeTreeRollups(nodes, rootId);
  return { nodes, nodeIds, rootId };
}

/**
 * Incremental arena builder for live streaming scans.
 * Classifies and links each incoming node exactly once and propagates
 * byte/count deltas up the ancestor chain in O(depth), avoiding O(N^2)
 * full-tree rebuilds and excessive garbage collection during large scans.
 */
export class IncrementalArenaBuilder {
  private readonly os: OperatingSystem;
  private readonly nodes = new Map<number, ArenaNode>();
  private readonly nodeIds: number[] = [];
  private readonly orphans = new Map<number, number[]>();
  private readonly dirtyDirs = new Set<number>();
  private rootId = 0;
  private hasRoot = false;

  constructor(os: OperatingSystem) {
    this.os = os;
  }

  get size(): number {
    return this.nodeIds.length;
  }

  addNodes(inputs: ArenaNodeInput[]): void {
    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      if (this.nodes.has(inp.id)) continue;

      const cls = classifyNode(inp.path, inp.name, inp.isDir, this.os);
      const fileSize = inp.isDir ? 0 : Math.max(0, inp.size);
      const node: ArenaNode = {
        id: inp.id,
        parentId: inp.parentId,
        name: inp.name,
        path: inp.path,
        isDir: inp.isDir,
        size: fileSize,
        selfSize: fileSize,
        fileCount: inp.isDir ? 0 : 1,
        dirCount: 0,
        lastModified: inp.lastModified,
        extension: inp.isDir ? '' : extractExtension(inp.name),
        category: cls.category,
        junkKind: cls.junkKind,
        safety: cls.safety,
        isProtected: cls.isProtected,
        protectedReason: cls.protectedReason,
        protectedRuleId: cls.protectedRuleId,
        childrenIds: [],
        contentKey: inp.contentKey,
        fileHandle: inp.fileHandle,
      };

      this.nodes.set(inp.id, node);
      this.nodeIds.push(inp.id);

      if (inp.parentId === null) {
        this.rootId = inp.id;
        this.hasRoot = true;
      } else {
        const parent = this.nodes.get(inp.parentId);
        if (parent) {
          parent.childrenIds.push(inp.id);
          this.dirtyDirs.add(parent.id);
          this.propagateDelta(parent, fileSize, inp.isDir ? 0 : 1, inp.isDir ? 1 : 0, inp.lastModified);
        } else {
          let list = this.orphans.get(inp.parentId);
          if (!list) {
            list = [];
            this.orphans.set(inp.parentId, list);
          }
          list.push(inp.id);
        }
      }

      // Attach any previously arrived orphan children now that this parent exists
      if (inp.isDir) {
        const pendingChildren = this.orphans.get(inp.id);
        if (pendingChildren) {
          this.orphans.delete(inp.id);
          for (let j = 0; j < pendingChildren.length; j++) {
            const child = this.nodes.get(pendingChildren[j]);
            if (!child) continue;
            node.childrenIds.push(child.id);
            this.dirtyDirs.add(node.id);
            const dSize = child.size;
            const dFiles = child.fileCount;
            const dDirs = child.isDir ? 1 + child.dirCount : 0;
            this.propagateDelta(node, dSize, dFiles, dDirs, child.lastModified);
          }
        }
      }
    }
  }

  private propagateDelta(
    startParent: ArenaNode,
    deltaBytes: number,
    deltaFiles: number,
    deltaDirs: number,
    mtime: number,
  ): void {
    let curr: ArenaNode | undefined = startParent;
    let guard = 0;
    while (curr && guard++ < 512) {
      curr.size += deltaBytes;
      curr.fileCount += deltaFiles;
      curr.dirCount += deltaDirs;
      if (mtime > curr.lastModified) curr.lastModified = mtime;
      this.dirtyDirs.add(curr.id);
      curr = curr.parentId !== null ? this.nodes.get(curr.parentId) : undefined;
    }
  }

  private flushDirtyDirs(): void {
    if (this.dirtyDirs.size === 0) return;

    // Update dominant category bottom-up (only across dirty directories)
    const dirtyList = Array.from(this.dirtyDirs);
    this.dirtyDirs.clear();

    for (let i = dirtyList.length - 1; i >= 0; i--) {
      const node = this.nodes.get(dirtyList[i]);
      if (!node || !node.isDir) continue;

      if (!node.isProtected && node.junkKind === null && node.childrenIds.length > 0) {
        const catBytes = new Map<FileCategory, number>();
        for (let j = 0; j < node.childrenIds.length; j++) {
          const child = this.nodes.get(node.childrenIds[j]);
          if (!child) continue;
          catBytes.set(child.category, (catBytes.get(child.category) ?? 0) + child.size);
        }
        let dominant: FileCategory = 'other';
        let maxBytes = -1;
        for (const [cat, bytes] of catBytes.entries()) {
          if (bytes > maxBytes) {
            maxBytes = bytes;
            dominant = cat;
          }
        }
        node.category = dominant;
      }

      if (node.childrenIds.length > 1) {
        node.childrenIds.sort((a, b) => {
          const na = this.nodes.get(a);
          const nb = this.nodes.get(b);
          return (nb?.size ?? 0) - (na?.size ?? 0);
        });
      }
    }
  }

  /**
   * Returns a lightweight snapshot sharing unchanged ArenaNode references.
   * Safe for throttled React updates during streaming scans.
   */
  toSnapshot(): { nodes: Map<number, ArenaNode>; nodeIds: number[]; rootId: number } {
    this.flushDirtyDirs();
    return {
      nodes: new Map(this.nodes),
      nodeIds: this.nodeIds.slice(),
      rootId: this.hasRoot ? this.rootId : 0,
    };
  }

  /**
   * Produces the finalized arena with guaranteed accurate post-order rollups.
   */
  finalize(): { nodes: Map<number, ArenaNode>; nodeIds: number[]; rootId: number } {
    this.dirtyDirs.clear();
    this.orphans.clear();
    const resolvedRoot = this.hasRoot ? this.rootId : 0;
    recomputeTreeRollups(this.nodes, resolvedRoot);
    return {
      nodes: this.nodes,
      nodeIds: this.nodeIds,
      rootId: resolvedRoot,
    };
  }
}

/**
 * Iterative post-order traversal recalculating directory totals, file counts,
 * dir counts, latest modified timestamp, and dominant category by bytes.
 */
export function recomputeTreeRollups(nodes: Map<number, ArenaNode>, rootId: number): number {
  const root = nodes.get(rootId);
  if (!root) return 0;

  const order: number[] = [];
  const stack: number[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = nodes.get(id);
    if (!node) continue;
    order.push(id);
    if (node.isDir) {
      for (let i = 0; i < node.childrenIds.length; i++) {
        stack.push(node.childrenIds[i]);
      }
    }
  }

  for (let i = order.length - 1; i >= 0; i--) {
    const node = nodes.get(order[i])!;
    if (!node.isDir) continue;

    let totalSize = 0;
    let totalFiles = 0;
    let totalDirs = 0;
    let latestMod = node.lastModified;
    const catBytes = new Map<FileCategory, number>();

    for (let j = 0; j < node.childrenIds.length; j++) {
      const child = nodes.get(node.childrenIds[j]);
      if (!child) continue;
      totalSize += child.size;
      totalFiles += child.fileCount;
      totalDirs += child.isDir ? 1 + child.dirCount : 0;
      if (child.lastModified > latestMod) latestMod = child.lastModified;
      catBytes.set(child.category, (catBytes.get(child.category) ?? 0) + child.size);
    }

    node.size = totalSize;
    node.fileCount = totalFiles;
    node.dirCount = totalDirs;
    node.lastModified = latestMod;

    // Preserve explicit protected/junk classification on directories unless neutral 'other'.
    if (!node.isProtected && node.junkKind === null && node.childrenIds.length > 0) {
      let dominant: FileCategory = 'other';
      let maxBytes = -1;
      for (const [cat, bytes] of catBytes.entries()) {
        if (bytes > maxBytes) {
          maxBytes = bytes;
          dominant = cat;
        }
      }
      node.category = dominant;
    }

    // Keep child lists pre-sorted descending by size for instant drill-down rendering.
    node.childrenIds.sort((a, b) => {
      const na = nodes.get(a);
      const nb = nodes.get(b);
      return (nb?.size ?? 0) - (na?.size ?? 0);
    });
  }

  return root.size;
}

export function getAncestors(nodes: Map<number, ArenaNode>, nodeId: number): ArenaNode[] {
  const path: ArenaNode[] = [];
  let current = nodes.get(nodeId);
  let guard = 0;
  while (current && guard++ < 512) {
    path.push(current);
    current = current.parentId !== null ? nodes.get(current.parentId) : undefined;
  }
  path.reverse();
  return path;
}

export function getSubtreeIds(nodes: Map<number, ArenaNode>, rootId: number): number[] {
  const result: number[] = [];
  const stack: number[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = nodes.get(id);
    if (!node) continue;
    result.push(id);
    if (node.isDir) {
      for (let i = 0; i < node.childrenIds.length; i++) {
        stack.push(node.childrenIds[i]);
      }
    }
  }
  return result;
}

export function getCategoryBreakdown(volume: ScanVolume, scopeFolderId?: number): CategorySummary[] {
  const startId = scopeFolderId ?? volume.rootId;
  const scopeNode = volume.nodes.get(startId);
  if (!scopeNode) return [];

  const totals = new Map<FileCategory, { bytes: number; count: number; reclaimable: number }>();
  const stack: number[] = [startId];
  let totalBytes = 0;

  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = volume.nodes.get(id);
    if (!node) continue;
    if (node.isDir) {
      for (let i = 0; i < node.childrenIds.length; i++) {
        stack.push(node.childrenIds[i]);
      }
    } else {
      totalBytes += node.size;
      const entry = totals.get(node.category) ?? { bytes: 0, count: 0, reclaimable: 0 };
      entry.bytes += node.size;
      entry.count += 1;
      if (!node.isProtected && (node.safety === 'safe' || node.safety === 'caution')) {
        entry.reclaimable += node.size;
      }
      totals.set(node.category, entry);
    }
  }

  const summaries: CategorySummary[] = [];
  for (const [cat, entry] of totals.entries()) {
    const meta = CATEGORY_META[cat];
    summaries.push({
      category: cat,
      label: meta.label,
      bytes: entry.bytes,
      fileCount: entry.count,
      reclaimableBytes: entry.reclaimable,
      percentOfUsed: totalBytes > 0 ? entry.bytes / totalBytes : 0,
      colorLight: meta.colorLight,
      colorDark: meta.colorDark,
    });
  }

  summaries.sort((a, b) => b.bytes - a.bytes);
  return summaries;
}

/**
 * Deletes a minimal set of root node IDs and their descendants from the volume,
 * returning snapshots needed for undo restore. Never touches protected nodes.
 */
export function applyDeletionToVolume(
  volume: ScanVolume,
  rootIdsToDelete: number[],
): {
  nextVolume: ScanVolume;
  removedSnapshot: ArenaNode[];
  rootNodes: ArenaNode[];
  parentLinks: Array<{ parentId: number; childId: number }>;
  freedBytes: number;
  removedFileCount: number;
} {
  const nodes = new Map<number, ArenaNode>();
  for (const [id, node] of volume.nodes.entries()) {
    nodes.set(id, { ...node, childrenIds: [...node.childrenIds] });
  }

  const toRemove = new Set<number>();
  const rootNodes: ArenaNode[] = [];
  const parentLinks: Array<{ parentId: number; childId: number }> = [];

  for (const rid of rootIdsToDelete) {
    const node = nodes.get(rid);
    if (!node || node.isProtected || rid === volume.rootId) continue;
    rootNodes.push({ ...node, childrenIds: [...node.childrenIds] });
    if (node.parentId !== null) {
      parentLinks.push({ parentId: node.parentId, childId: rid });
    }
    const sub = getSubtreeIds(nodes, rid);
    for (const sid of sub) {
      toRemove.add(sid);
    }
  }

  const removedSnapshot: ArenaNode[] = [];
  let removedFileCount = 0;
  let freedBytes = 0;

  for (const rid of toRemove) {
    const node = nodes.get(rid);
    if (!node) continue;
    removedSnapshot.push({ ...node, childrenIds: [...node.childrenIds] });
    if (!node.isDir) {
      freedBytes += node.size;
      removedFileCount += 1;
    }
  }

  // Unlink roots from parents
  for (const link of parentLinks) {
    const parent = nodes.get(link.parentId);
    if (parent) {
      parent.childrenIds = parent.childrenIds.filter((cid) => cid !== link.childId);
    }
  }

  for (const rid of toRemove) {
    nodes.delete(rid);
  }

  const nextUsedBytes = recomputeTreeRollups(nodes, volume.rootId);
  const nextNodeIds = volume.nodeIds.filter((id) => !toRemove.has(id));

  return {
    nextVolume: {
      ...volume,
      nodes,
      nodeIds: nextNodeIds,
      usedBytes: nextUsedBytes,
    },
    removedSnapshot,
    rootNodes,
    parentLinks,
    freedBytes,
    removedFileCount,
  };
}

/**
 * Restores a previously deleted TrashEntry snapshot back into the volume.
 */
export function restoreSnapshotToVolume(
  volume: ScanVolume,
  removedSnapshot: ArenaNode[],
  parentLinks: Array<{ parentId: number; childId: number }>,
): ScanVolume {
  const nodes = new Map<number, ArenaNode>();
  for (const [id, node] of volume.nodes.entries()) {
    nodes.set(id, { ...node, childrenIds: [...node.childrenIds] });
  }

  const idSet = new Set(volume.nodeIds);
  const nextNodeIds = [...volume.nodeIds];

  for (const snap of removedSnapshot) {
    nodes.set(snap.id, { ...snap, childrenIds: [...snap.childrenIds] });
    if (!idSet.has(snap.id)) {
      idSet.add(snap.id);
      nextNodeIds.push(snap.id);
    }
  }

  for (const link of parentLinks) {
    const parent = nodes.get(link.parentId);
    if (parent && !parent.childrenIds.includes(link.childId)) {
      parent.childrenIds.push(link.childId);
    }
  }

  const nextUsedBytes = recomputeTreeRollups(nodes, volume.rootId);
  return {
    ...volume,
    nodes,
    nodeIds: nextNodeIds,
    usedBytes: nextUsedBytes,
  };
}
