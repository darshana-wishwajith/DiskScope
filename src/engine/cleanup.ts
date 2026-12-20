import type {
  ArenaNode,
  CleanupResolution,
  DuplicateGroup,
  OperatingSystem,
  ScanVolume,
} from './types';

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
