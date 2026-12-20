import type {
  ArenaNode,
  CleanupResolution,
  DuplicateGroup,
  FileCategory,
  OperatingSystem,
  SafetyLevel,
  ScanVolume,
} from './types';
import { getBaseName, normalizePathSlashes } from './format';

/**
 * Resolves a set of queued node IDs into minimal covering roots so selecting
 * both a directory and a child inside it never double-counts reclaimed bytes,
 * while strictly blocking protected system paths.
 */
export function resolveCleanupQueue(
  volume: ScanVolume,
  queuedIds: Iterable<number>,
): CleanupResolution {
  const validSet = new Set<number>();
  const rejectedProtectedIds: number[] = [];

  for (const id of queuedIds) {
    const node = volume.nodes.get(id);
    if (!node) continue;
    if (node.isProtected || id === volume.rootId) {
      rejectedProtectedIds.push(id);
      continue;
    }
    validSet.add(id);
  }

  const effectiveIds: number[] = [];
  const shadowedIds: number[] = [];

  for (const id of validSet) {
    const node = volume.nodes.get(id)!;
    let ancestorQueued = false;
    let cursor = node.parentId;
    let guard = 0;
    while (cursor !== null && guard++ < 512) {
      if (validSet.has(cursor)) {
        ancestorQueued = true;
        break;
      }
      cursor = volume.nodes.get(cursor)?.parentId ?? null;
    }

    if (ancestorQueued) {
      shadowedIds.push(id);
    } else {
      effectiveIds.push(id);
    }
  }

  let totalReclaimBytes = 0;
  let totalFilesAffected = 0;
  let safeBytes = 0;
  let cautionBytes = 0;
  let keepBytes = 0;

  for (const id of effectiveIds) {
    const node = volume.nodes.get(id)!;
    totalReclaimBytes += node.size;
    totalFilesAffected += node.isDir ? node.fileCount : 1;
    if (node.safety === 'safe') safeBytes += node.size;
    else if (node.safety === 'caution') cautionBytes += node.size;
    else keepBytes += node.size;
  }

  effectiveIds.sort((a, b) => {
    const na = volume.nodes.get(a);
    const nb = volume.nodes.get(b);
    return (nb?.size ?? 0) - (na?.size ?? 0);
  });

  return {
    effectiveIds,
    shadowedIds,
    rejectedProtectedIds,
    totalReclaimBytes,
    totalFilesAffected,
    safeBytes,
    cautionBytes,
    keepBytes,
  };
}

/**
 * Selects duplicate copies according to preset strategy while preserving one
 * canonical copy per group.
 */
export function selectDuplicatePreset(
  volume: ScanVolume,
  groups: DuplicateGroup[],
  strategy: 'keep-oldest' | 'keep-newest',
): number[] {
  const result: number[] = [];
  for (const group of groups) {
    const nodes = group.nodeIds
      .map((id) => volume.nodes.get(id))
      .filter((n): n is ArenaNode => Boolean(n) && !n!.isProtected);
    if (nodes.length < 2) continue;

    nodes.sort((a, b) =>
      strategy === 'keep-oldest'
        ? a.lastModified - b.lastModified
        : b.lastModified - a.lastModified,
    );
    // Skip index 0 (the canonical copy we keep).
    for (let i = 1; i < nodes.length; i++) {
      result.push(nodes[i].id);
    }
  }
  return result;
}

/**
 * Filters non-protected files matching minimum byte size and minimum age in days.
 */
export function filterLargeAndStaleFiles(
  volume: ScanVolume,
  options: {
    minSizeBytes: number;
    minAgeDays: number;
    nowMs?: number;
    includeProtected?: boolean;
  },
): ArenaNode[] {
  const now = options.nowMs ?? Date.now();
  const cutoff = options.minAgeDays > 0 ? now - options.minAgeDays * 86_400_000 : Infinity;
  const results: ArenaNode[] = [];

  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isDir) continue;
    if (!options.includeProtected && node.isProtected) continue;
    if (node.size < options.minSizeBytes) continue;
    if (options.minAgeDays > 0 && node.lastModified > cutoff) continue;
    results.push(node);
  }

  results.sort((a, b) => b.size - a.size);
  return results;
}

/**
 * Generates a safe, reviewable cleanup script for real local folders when running
 * inside a sandboxed browser without native filesystem Trash deletion.
 */
export function generateCleanupScript(
  nodes: ArenaNode[],
  os: OperatingSystem,
): { filename: string; content: string } {
  if (os === 'windows') {
    const lines = [
      '# DiskScope Cleanup Script (PowerShell)',
      '# Review every path carefully before running. Moves targets to Recycle Bin.',
      'Add-Type -AssemblyName Microsoft.VisualBasic',
      '$ErrorActionPreference = "Continue"',
      '',
    ];
    for (const node of nodes) {
      if (node.isProtected) continue;
      const escaped = node.path.replace(/'/g, "''");
      const method = node.isDir ? 'DeleteDirectory' : 'DeleteFile';
      lines.push(
        `if (Test-Path -LiteralPath '${escaped}') { [Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin'); Write-Host "Trashed: ${escaped}" }`,
      );
    }
    return { filename: 'diskscope-cleanup.ps1', content: lines.join('\n') };
  }

  const lines = [
    '#!/usr/bin/env bash',
    '# DiskScope Cleanup Script',
    '# Review every path carefully before running.',
    'set -euo pipefail',
    '',
  ];
  for (const node of nodes) {
    if (node.isProtected) continue;
    const escaped = node.path.replace(/'/g, "'\"'\"'");
    if (os === 'macos') {
      lines.push(
        `if [ -e '${escaped}' ]; then mv '${escaped}' "$HOME/.Trash/" && echo "Trashed: ${escaped}"; fi`,
      );
    } else {
      lines.push(
        `if [ -e '${escaped}' ]; then gio trash '${escaped}' 2>/dev/null || rm -ri '${escaped}'; fi`,
      );
    }
  }
  return { filename: 'diskscope-cleanup.sh', content: lines.join('\n') };
}

export type SafetyFilter = 'all' | 'safe' | 'review' | 'safe-and-review' | 'keep';
export type SmartCleanPreset = 'safe' | 'build' | 'installers' | 'stale-logs' | 'all-recommended';

export interface CleanupGroup {
  id: string;
  label: string;
  description: string;
  safety: SafetyLevel;
  items: ArenaNode[];
  selectableIds: number[];
  totalBytes: number;
  fileCount: number;
}

export interface DirectoryCleanupGroup {
  dirId: number | null;
  dirPath: string;
  dirName: string;
  items: ArenaNode[];
  selectableIds: number[];
  safeIds: number[];
  totalBytes: number;
  fileCount: number;
}

export interface CategoryCleanupGroup {
  category: FileCategory;
  safety: SafetyLevel;
  items: ArenaNode[];
  selectableIds: number[];
  totalBytes: number;
  fileCount: number;
}

/**
 * Plain-language reason explaining why a file or directory is classified at
 * its risk tier, reducing deletion anxiety during bulk review.
 */
export function getCleanupReason(node: ArenaNode): string {
  if (node.isProtected) {
    return node.protectedReason ?? 'Protected operating system path — locked from cleanup.';
  }
  switch (node.category) {
    case 'caches':
      return 'Cached data that apps or package managers regenerate automatically.';
    case 'temp':
      return 'Temporary scratch file, OS metadata, or crash dump safe to remove.';
    case 'logs':
      return 'Application or rotated log file safe to clear after troubleshooting.';
    case 'build':
      return 'Regenerable build output or dependencies (reinstall via package manager).';
    case 'installers':
      return node.safety === 'caution'
        ? 'Downloaded installer package — safe to remove if the app is already installed.'
        : 'Executable or disk image outside Downloads — verify before deleting.';
    case 'media':
      return 'Media asset — keep unless you have another copy or backup.';
    case 'archives':
      return 'Compressed archive or backup — confirm contents are not needed.';
    case 'documents':
      return 'Document or personal record — review individually before removing.';
    case 'code':
      return 'Source code or configuration file — avoid deleting active projects.';
    default:
      return node.isDir
        ? 'User directory — open or expand to inspect contents before removing.'
        : 'Uncategorized file — review individually before removing.';
  }
}

export function getSafetyTierInfo(safety: SafetyLevel): { label: string; description: string } {
  switch (safety) {
    case 'safe':
      return {
        label: 'Safe to Clean',
        description: 'Caches, temporary files, and logs regenerated automatically with no data loss.',
      };
    case 'caution':
      return {
        label: 'Review (Regenerable)',
        description: 'Build outputs, dependencies, and downloaded installers you can reinstall or re-download.',
      };
    case 'protected':
      return {
        label: 'Protected System',
        description: 'Critical OS paths, keys, and volume roots blocked by safety guardrails.',
      };
    case 'keep':
    default:
      return {
        label: 'Personal & Other Files',
        description: 'Documents, media, source code, and uncategorized items — review carefully.',
      };
  }
}

function matchesSafetyFilter(node: ArenaNode, filter: SafetyFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'safe') return node.safety === 'safe';
  if (filter === 'review') return node.safety === 'caution';
  if (filter === 'safe-and-review') return node.safety === 'safe' || node.safety === 'caution';
  return node.safety === 'keep';
}

/**
 * Collects cleanable candidates in a directory either directly or recursively.
 * - expandMode: 'smart' stops at top-level junk directories so huge folders like
 *   node_modules appear as a single reviewable group instead of thousands of rows.
 * - expandMode: 'files' lists individual files inside the subtree for granular review.
 */
export function collectDirectoryCandidates(
  volume: ScanVolume,
  folderId: number,
  options: {
    recursive: boolean;
    expandMode?: 'smart' | 'files';
    safetyFilter?: SafetyFilter;
    categoryFilter?: FileCategory | 'all';
    searchQuery?: string;
    maxItems?: number;
  },
): { items: ArenaNode[]; totalMatched: number; truncated: boolean } {
  const folder = volume.nodes.get(folderId);
  if (!folder) return { items: [], totalMatched: 0, truncated: false };

  const expandMode = options.expandMode ?? 'smart';
  const safetyFilter = options.safetyFilter ?? 'all';
  const categoryFilter = options.categoryFilter ?? 'all';
  const q = (options.searchQuery ?? '').trim().toLowerCase();
  const maxItems = options.maxItems ?? 500;

  const matched: ArenaNode[] = [];

  const matchesTextAndCat = (node: ArenaNode): boolean => {
    if (categoryFilter !== 'all' && node.category !== categoryFilter) return false;
    if (q && !node.name.toLowerCase().includes(q) && !node.path.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  };

  if (!options.recursive) {
    for (const cid of folder.childrenIds) {
      const node = volume.nodes.get(cid);
      if (!node) continue;
      if (!matchesSafetyFilter(node, safetyFilter)) continue;
      if (!matchesTextAndCat(node)) continue;
      matched.push(node);
    }
  } else {
    const stack = [...folder.childrenIds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const node = volume.nodes.get(id);
      if (!node) continue;

      if (node.isDir) {
        if (
          expandMode === 'smart' &&
          !node.isProtected &&
          node.junkKind &&
          (node.category === 'caches' ||
            node.category === 'temp' ||
            node.category === 'logs' ||
            node.category === 'build') &&
          matchesSafetyFilter(node, safetyFilter) &&
          matchesTextAndCat(node)
        ) {
          matched.push(node);
          continue; // Do not descend into an already-covered junk folder
        }
        if (node.isProtected && expandMode === 'smart') {
          if (matchesSafetyFilter(node, safetyFilter) && matchesTextAndCat(node)) {
            matched.push(node);
          }
          continue;
        }
        for (const cid of node.childrenIds) {
          stack.push(cid);
        }
      } else {
        if (matchesSafetyFilter(node, safetyFilter) && matchesTextAndCat(node)) {
          matched.push(node);
        }
      }
    }
  }

  matched.sort((a, b) => b.size - a.size);
  const totalMatched = matched.length;
  const truncated = totalMatched > maxItems;
  return {
    items: truncated ? matched.slice(0, maxItems) : matched,
    totalMatched,
    truncated,
  };
}

/**
 * Returns minimal covering non-protected safe (or safe+review) node IDs inside
 * the specified directory so one click can safely select everything cleanable.
 */
export function selectSafeInDirectory(
  volume: ScanVolume,
  folderId: number,
  options: { recursive?: boolean; includeReview?: boolean } = {},
): number[] {
  const folder = volume.nodes.get(folderId);
  if (!folder) return [];
  const recursive = options.recursive ?? true;
  const includeReview = options.includeReview ?? false;

  const isTarget = (node: ArenaNode): boolean => {
    if (node.isProtected || node.id === volume.rootId) return false;
    if (node.safety === 'safe') return true;
    return includeReview && node.safety === 'caution';
  };

  const candidates: number[] = [];
  if (!recursive) {
    for (const cid of folder.childrenIds) {
      const node = volume.nodes.get(cid);
      if (node && isTarget(node)) candidates.push(node.id);
    }
  } else {
    const stack = [...folder.childrenIds];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const node = volume.nodes.get(id);
      if (!node || node.isProtected) continue;
      if (isTarget(node)) {
        candidates.push(node.id);
        continue; // Stop at highest covering target so bytes are never double-counted
      }
      if (node.isDir) {
        for (const cid of node.childrenIds) stack.push(cid);
      }
    }
  }

  return resolveCleanupQueue(volume, candidates).effectiveIds;
}

/**
 * Collects top-level non-overlapping junk targets across the entire volume.
 */
export function collectVolumeJunkTargets(volume: ScanVolume): ArenaNode[] {
  const junkDirSet = new Set<number>();
  const targets: ArenaNode[] = [];

  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isProtected || !node.junkKind || id === volume.rootId) continue;
    if (
      node.isDir &&
      (node.category === 'build' ||
        node.category === 'caches' ||
        node.category === 'temp' ||
        node.category === 'logs')
    ) {
      let ancestorIsJunk = false;
      let p = node.parentId;
      while (p !== null) {
        const pn = volume.nodes.get(p);
        if (pn && !pn.isProtected && pn.junkKind && pn.id !== volume.rootId) {
          ancestorIsJunk = true;
          break;
        }
        p = pn?.parentId ?? null;
      }
      if (!ancestorIsJunk) {
        junkDirSet.add(id);
        targets.push(node);
      }
    }
  }

  for (const id of volume.nodeIds) {
    const node = volume.nodes.get(id);
    if (!node || node.isDir || node.isProtected || !node.junkKind) continue;
    let covered = false;
    let p = node.parentId;
    while (p !== null) {
      if (junkDirSet.has(p)) {
        covered = true;
        break;
      }
      p = volume.nodes.get(p)?.parentId ?? null;
    }
    if (!covered) targets.push(node);
  }

  targets.sort((a, b) => b.size - a.size);
  return targets;
}

/**
 * Returns minimal covering node IDs for one-click Smart Clean presets.
 */
export function selectSmartCleanPreset(
  volume: ScanVolume,
  preset: SmartCleanPreset,
  nowMs: number = Date.now(),
): number[] {
  const targets = collectVolumeJunkTargets(volume);
  const cutoff30d = nowMs - 30 * 86_400_000;
  const ids: number[] = [];

  for (const node of targets) {
    if (preset === 'safe') {
      if (node.safety === 'safe') ids.push(node.id);
    } else if (preset === 'build') {
      if (node.category === 'build') ids.push(node.id);
    } else if (preset === 'installers') {
      if (node.category === 'installers' && node.safety === 'caution') ids.push(node.id);
    } else if (preset === 'stale-logs') {
      if (node.category === 'logs' && node.lastModified <= cutoff30d) ids.push(node.id);
    } else if (preset === 'all-recommended') {
      if (node.safety === 'safe' || node.safety === 'caution') ids.push(node.id);
    }
  }

  return resolveCleanupQueue(volume, ids).effectiveIds;
}

/**
 * Groups nodes by risk tier (Safe -> Review -> Personal/Other -> Protected).
 */
export function groupNodesBySafety(nodes: ArenaNode[]): CleanupGroup[] {
  const order: SafetyLevel[] = ['safe', 'caution', 'keep', 'protected'];
  const map = new Map<SafetyLevel, CleanupGroup>();
  for (const level of order) {
    const info = getSafetyTierInfo(level);
    map.set(level, {
      id: level,
      label: info.label,
      description: info.description,
      safety: level,
      items: [],
      selectableIds: [],
      totalBytes: 0,
      fileCount: 0,
    });
  }

  for (const node of nodes) {
    const group = map.get(node.safety)!;
    group.items.push(node);
    group.totalBytes += node.size;
    group.fileCount += node.isDir ? node.fileCount : 1;
    if (!node.isProtected) {
      group.selectableIds.push(node.id);
    }
  }

  return order.map((l) => map.get(l)!).filter((g) => g.items.length > 0);
}

/**
 * Groups nodes by their parent directory so users can review and clean an
 * entire folder of related files together.
 */
export function groupNodesByParentDir(
  volume: ScanVolume,
  nodes: ArenaNode[],
): DirectoryCleanupGroup[] {
  const map = new Map<string, DirectoryCleanupGroup>();

  for (const node of nodes) {
    const parent = node.parentId !== null ? volume.nodes.get(node.parentId) : undefined;
    const dirId = parent?.id ?? null;
    const normalized = normalizePathSlashes(node.path);
    const lastSlash = normalized.lastIndexOf('/');
    const dirPath =
      parent?.path ?? (lastSlash > 0 ? normalized.slice(0, lastSlash) : node.path);
    const dirName = parent?.name ?? (getBaseName(dirPath) || dirPath);

    let group = map.get(dirPath);
    if (!group) {
      group = {
        dirId,
        dirPath,
        dirName,
        items: [],
        selectableIds: [],
        safeIds: [],
        totalBytes: 0,
        fileCount: 0,
      };
      map.set(dirPath, group);
    }

    group.items.push(node);
    group.totalBytes += node.size;
    group.fileCount += node.isDir ? node.fileCount : 1;
    if (!node.isProtected) {
      group.selectableIds.push(node.id);
      if (node.safety === 'safe') group.safeIds.push(node.id);
    }
  }

  const groups = [...map.values()];
  for (const g of groups) {
    g.items.sort((a, b) => b.size - a.size);
  }
  groups.sort((a, b) => b.totalBytes - a.totalBytes);
  return groups;
}

/**
 * Groups nodes by category ordered from safest to most review-sensitive.
 */
export function groupNodesByCategory(nodes: ArenaNode[]): CategoryCleanupGroup[] {
  const map = new Map<FileCategory, CategoryCleanupGroup>();
  const rank: Record<SafetyLevel, number> = { safe: 0, caution: 1, keep: 2, protected: 3 };

  for (const node of nodes) {
    let group = map.get(node.category);
    if (!group) {
      group = {
        category: node.category,
        safety: node.safety,
        items: [],
        selectableIds: [],
        totalBytes: 0,
        fileCount: 0,
      };
      map.set(node.category, group);
    }
    group.items.push(node);
    group.totalBytes += node.size;
    group.fileCount += node.isDir ? node.fileCount : 1;
    if (!node.isProtected) group.selectableIds.push(node.id);
    if (rank[node.safety] < rank[group.safety]) group.safety = node.safety;
  }

  const groups = [...map.values()];
  for (const g of groups) {
    g.items.sort((a, b) => b.size - a.size);
  }
  groups.sort((a, b) => {
    const r = rank[a.safety] - rank[b.safety];
    if (r !== 0) return r;
    return b.totalBytes - a.totalBytes;
  });
  return groups;
}
