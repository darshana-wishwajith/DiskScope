import { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, Loader2, Plus } from 'lucide-react';
import type { DuplicatePipelineResult, ScanVolume } from '../engine/types';
import { findDuplicatesAsync } from '../engine/duplicates';
import { selectDuplicatePreset } from '../engine/cleanup';
import {
  formatBytes,
  formatCount,
  formatDateShort,
  formatDuration,
} from '../engine/format';

interface DuplicatesViewProps {
  volume: ScanVolume;
  queuedIds: Set<number>;
  onToggleQueue: (id: number) => void;
  onBatchQueue: (ids: number[], label: string) => void;
  onInspectFolder: (folderId: number) => void;
}

export function DuplicatesView({
  volume,
  queuedIds,
  onToggleQueue,
  onBatchQueue,
  onInspectFolder,
}: DuplicatesViewProps) {
  const [result, setResult] = useState<DuplicatePipelineResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ pct: number; phase: string }>({
    pct: 0,
    phase: 'Grouping by exact size',
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    findDuplicatesAsync(volume, 1024, (pct, phase) => {
      if (!cancelled) setProgress({ pct, phase });
    })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          setLoading(false);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setError(err.message || 'Failed to compute duplicates on real files.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [volume]);

  const handlePreset = (strategy: 'keep-oldest' | 'keep-newest') => {
    if (!result) return;
    const ids = selectDuplicatePreset(volume, result.groups, strategy);
    onBatchQueue(
      ids,
      strategy === 'keep-oldest'
        ? 'duplicate copies (keeping oldest)'
        : 'duplicate copies (keeping newest)',
    );
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#111827]">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            3-Stage Duplicate Finder
          </h2>
          <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
            Size bucketing eliminates unique files first, 64 KiB head + tail partial hashing skips 99%+ of bytes on large media, and full verification confirms exact matches.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading || !result || result.groups.length === 0}
            onClick={() => handlePreset('keep-oldest')}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Keep Oldest
          </button>
          <button
            type="button"
            disabled={loading || !result || result.groups.length === 0}
            onClick={() => handlePreset('keep-newest')}
            className="rounded-lg bg-blue-600 px-3.5 py-2 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
          >
            Keep Newest
          </button>
        </div>
      </div>

      {/* Pipeline Funnel */}
      {loading ? (
        <div className="flex items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white py-14 text-sm text-slate-600 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
          <span>{progress.phase}</span>
          <span className="font-mono text-xs text-slate-500 tabular-nums">{progress.pct}%</span>
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-red-50/70 px-5 py-6 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      ) : result ? (
        <>
          <div className="grid grid-cols-1 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white md:grid-cols-4 md:divide-x md:divide-y-0 dark:divide-slate-800 dark:border-slate-800 dark:bg-[#111827]">
            <div className="p-4">
              <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400">
                <span>1. Size Bucket</span>
                <ArrowRight className="h-3.5 w-3.5 hidden md:block text-slate-300 dark:text-slate-600" />
              </div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatCount(result.stats.totalFilesExamined)} files
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {formatCount(result.stats.uniqueSizeEliminated)} eliminated instantly
              </div>
            </div>

            <div className="p-4">
              <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400">
                <span>2. Partial Hash (128 KiB)</span>
                <ArrowRight className="h-3.5 w-3.5 hidden md:block text-slate-300 dark:text-slate-600" />
              </div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatCount(result.stats.sizeBucketCandidates)} checked
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {formatBytes(result.stats.bytesSkippedByPipeline)} I/O skipped
              </div>
            </div>

            <div className="p-4">
              <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400">
                <span>3. Full Verification</span>
                <ArrowRight className="h-3.5 w-3.5 hidden md:block text-slate-300 dark:text-slate-600" />
              </div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatCount(result.stats.confirmedGroups)} groups
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {formatDuration(result.stats.elapsedMs)} elapsed
              </div>
            </div>

            <div className="p-4">
              <div className="text-[12px] text-slate-500 dark:text-slate-400">Wasted Space</div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatBytes(result.stats.totalWastedBytes)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {formatCount(result.stats.confirmedDuplicateFiles)} extra copies
              </div>
            </div>
          </div>

          {/* Duplicate Groups */}
          {result.groups.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center dark:border-slate-800 dark:bg-[#111827]">
              <Copy className="mx-auto h-6 w-6 text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                No duplicate files detected
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Every non-protected file above 1 KB in this volume has a unique fingerprint.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {result.groups.map((group) => {
                const nodes = group.nodeIds
                  .map((id) => volume.nodes.get(id))
                  .filter((n): n is NonNullable<typeof n> => Boolean(n));
                if (nodes.length < 2) return null;

                return (
                  <div
                    key={group.groupId}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          {nodes.length} identical copies
                        </span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                        <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                          {formatBytes(group.fileSize)} each
                        </span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatBytes(group.wastedBytes)} reclaimable
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        sha:{group.fullHash.slice(0, 10)}
                      </span>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {nodes.map((node, idx) => {
                        const isQueued = queuedIds.has(node.id);
                        return (
                          <div
                            key={node.id}
                            className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                              isQueued
                                ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onInspectFolder(node.parentId ?? volume.rootId)}
                                  className="truncate text-[13px] font-medium text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                                >
                                  {node.name}
                                </button>
                                <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                                  {idx === 0 ? 'Oldest copy' : 'Duplicate'}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                {node.path}
                              </div>
                            </div>
                            <div className="flex items-center gap-4 shrink-0">
                              <span className="hidden font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums sm:inline">
                                {formatDateShort(node.lastModified)}
                              </span>
                              <button
                                type="button"
                                onClick={() => onToggleQueue(node.id)}
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                                  isQueued
                                    ? 'bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500'
                                    : 'border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                                }`}
                              >
                                {isQueued ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                                <span>{isQueued ? 'Queued' : 'Queue'}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
