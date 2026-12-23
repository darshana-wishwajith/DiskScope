import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Layers,
  List,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ArenaNode,
  CleanupEngine,
  CleanupJobState,
  CleanupResolution,
  DeleteMode,
  ScanVolume,
  TrashEntry,
} from '../engine/types';
import { generateCleanupScript, groupNodesBySafety } from '../engine/cleanup';
import { assessDeletionSafety } from '../engine/safetyEngine';
import { formatBytes, formatCount, formatDateShort, formatDuration } from '../engine/format';

interface CleanupDrawerProps {
  open: boolean;
  volume: ScanVolume;
  resolution: CleanupResolution;
  trashHistory: TrashEntry[];
  cleanupJob?: CleanupJobState | null;
  safetyStrictMode?: boolean;
  blockHighRiskByDefault?: boolean;
  onClose: () => void;
  onDismissCleanupJob?: () => void;
  onRescan?: () => void;
  onInspectNode?: (node: ArenaNode) => void;
  onRemoveFromQueue: (id: number) => void;
  onRemoveGroupFromQueue: (ids: number[]) => void;
  onClearQueue: () => void;
  onExecuteCleanup: (mode: DeleteMode, allowHighRisk?: boolean) => void;
  onRestoreEntry: (entryId: string) => void;
}

const PARTICLE_PRESETS: Array<{ left: string; bottom: string; size: number; dx: string; delay: string }> = [
  { left: '22%', bottom: '20%', size: 5, dx: '-14px', delay: '0s' },
  { left: '34%', bottom: '12%', size: 4, dx: '-8px', delay: '0.35s' },
  { left: '46%', bottom: '8%', size: 6, dx: '4px', delay: '0.7s' },
  { left: '58%', bottom: '10%', size: 4, dx: '10px', delay: '1.05s' },
  { left: '70%', bottom: '18%', size: 5, dx: '16px', delay: '0.2s' },
  { left: '78%', bottom: '30%', size: 4, dx: '12px', delay: '0.85s' },
  { left: '28%', bottom: '32%', size: 4, dx: '-16px', delay: '1.25s' },
  { left: '50%', bottom: '26%', size: 3, dx: '-2px', delay: '1.5s' },
];

function useAnimatedNumber(target: number, durationMs = 360): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const startVal = currentRef.current;
    if (startVal === target) return;
    if (target < startVal) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (target - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return display;
}

function getEngineLabel(engine: CleanupEngine): string {
  switch (engine) {
    case 'recycle-bin':
      return 'Windows Recycle Bin';
    case 'session-trash':
      return 'Session Trash';
    case 'permanent':
      return 'Permanent Delete';
    case 'view-only':
      return 'View Only';
  }
}

export function CleanupDrawer({
  open,
  volume,
  resolution,
  trashHistory,
  cleanupJob = null,
  safetyStrictMode = true,
  blockHighRiskByDefault = true,
  onClose,
  onDismissCleanupJob,
  onRescan,
  onInspectNode,
  onRemoveFromQueue,
  onRemoveGroupFromQueue,
  onClearQueue,
  onExecuteCleanup,
  onRestoreEntry,
}: CleanupDrawerProps) {
  const [mode, setMode] = useState<DeleteMode>('trash');
  const [confirming, setConfirming] = useState(false);
  const [overrideHighRisk, setOverrideHighRisk] = useState(false);
  const [previewMode, setPreviewMode] = useState<'grouped' | 'separate' | 'flagged'>('grouped');
  const [expandedAlert, setExpandedAlert] = useState<'none' | 'blocked' | 'high-risk'>('none');

  const isCleaning = cleanupJob?.phase === 'cleaning';
  const isComplete = cleanupJob?.phase === 'complete';
  const animatedFreedBytes = useAnimatedNumber(cleanupJob?.freedBytes ?? 0, 380);

  const effectiveNodes = useMemo(
    () =>
      resolution.effectiveIds
        .map((id) => volume.nodes.get(id))
        .filter((n): n is NonNullable<typeof n> => Boolean(n)),
    [resolution.effectiveIds, volume],
  );

  const safetyAudit = useMemo(() => {
    const blocked: Array<{ node: ArenaNode; title: string; reason: string }> = [];
    const highRisk: Array<{ node: ArenaNode; title: string; reason: string }> = [];
    const byId = new Map<number, { verdict: 'blocked' | 'high-risk'; title: string; reason: string }>();
    for (const node of effectiveNodes) {
      const check = assessDeletionSafety(node.path, volume.os, {
        isDir: node.isDir,
        strictMode: safetyStrictMode,
      });
      if (check.verdict === 'blocked') {
        blocked.push({ node, title: check.title, reason: check.reason });
        byId.set(node.id, { verdict: 'blocked', title: check.title, reason: check.reason });
      } else if (check.verdict === 'high-risk') {
        highRisk.push({ node, title: check.title, reason: check.reason });
        byId.set(node.id, { verdict: 'high-risk', title: check.title, reason: check.reason });
      }
    }
    return { blocked, highRisk, byId };
  }, [effectiveNodes, volume.os, safetyStrictMode]);

  const flaggedCount = safetyAudit.blocked.length + safetyAudit.highRisk.length;
  const highRiskKey = useMemo(
    () => safetyAudit.highRisk.map((h) => h.node.id).sort((a, b) => a - b).join(','),
    [safetyAudit.highRisk],
  );

  useEffect(() => {
    setOverrideHighRisk(false);
    setConfirming(false);
  }, [highRiskKey]);

  useEffect(() => {
    if (previewMode === 'flagged' && flaggedCount === 0) {
      setPreviewMode('grouped');
    }
    if (expandedAlert === 'blocked' && safetyAudit.blocked.length === 0) {
      setExpandedAlert('none');
    } else if (expandedAlert === 'high-risk' && safetyAudit.highRisk.length === 0) {
      setExpandedAlert('none');
    }
  }, [flaggedCount, previewMode, expandedAlert, safetyAudit.blocked.length, safetyAudit.highRisk.length]);

  const flaggedItems = useMemo(
    () => [
      ...safetyAudit.blocked.map((item) => ({ ...item, verdict: 'blocked' as const })),
      ...safetyAudit.highRisk.map((item) => ({ ...item, verdict: 'high-risk' as const })),
    ],
    [safetyAudit.blocked, safetyAudit.highRisk],
  );

  const needsHighRiskOverride =
    blockHighRiskByDefault && safetyAudit.highRisk.length > 0 && !overrideHighRisk;
  const allTargetsBlocked =
    effectiveNodes.length > 0 && safetyAudit.blocked.length === effectiveNodes.length;

  const groupedPreview = useMemo(
    () => groupNodesBySafety(effectiveNodes),
    [effectiveNodes],
  );

  if (!open) return null;

  const handleDownloadScript = () => {
    const script = generateCleanupScript(effectiveNodes, volume.os);
    const blob = new Blob([script.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = script.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCloseDrawer = () => {
    if (isCleaning) return;
    setConfirming(false);
    if (isComplete) onDismissCleanupJob?.();
    onClose();
  };

  const isLocalBrowserScan = volume.scanSource !== 'server-live';

  // Ring geometry for smooth SVG progress indicator
  const ringRadius = 54;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const progressRatio = cleanupJob
    ? cleanupJob.totalTargets > 0
      ? Math.min(1, cleanupJob.processedTargets / cleanupJob.totalTargets)
      : cleanupJob.phase === 'complete'
        ? 1
        : 0
    : 0;
  const progressPercent = Math.round(progressRatio * 100);
  const ringOffset = ringCircumference * (1 - progressRatio);
  const hasIssues = Boolean(cleanupJob && (cleanupJob.blockedCount > 0 || cleanupJob.errorCount > 0));
  const allFailed = Boolean(cleanupJob && isComplete && cleanupJob.removedCount === 0 && hasIssues);

  const accentStroke = allFailed
    ? '#f59e0b'
    : cleanupJob?.mode === 'permanent' && !isComplete
      ? '#ef4444'
      : hasIssues && isComplete
        ? '#f59e0b'
        : '#10b981';

  const barBgClass = allFailed
    ? 'bg-amber-500'
    : cleanupJob?.mode === 'permanent'
      ? 'bg-red-500'
      : hasIssues && isComplete
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  const particleColorClass =
    cleanupJob?.mode === 'permanent'
      ? 'bg-red-400/80 dark:bg-red-400/70'
      : 'bg-emerald-400/85 dark:bg-emerald-400/75';

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-zinc-950/45 backdrop-blur-[2px] transition-opacity"
        onClick={handleCloseDrawer}
      />
      <aside
        aria-label="Cleanup queue"
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#13161B]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {isCleaning
                ? 'Cleaning Storage…'
                : isComplete
                  ? allFailed
                    ? 'Cleanup Incomplete'
                    : hasIssues
                      ? 'Cleanup Finished with Warnings'
                      : 'Cleanup Complete'
                  : 'Cleanup Queue'}
            </h2>
            <p className="text-[12px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
              {cleanupJob
                ? `${getEngineLabel(cleanupJob.engine)} · ${formatCount(cleanupJob.processedTargets)} / ${formatCount(cleanupJob.totalTargets)} target${cleanupJob.totalTargets === 1 ? '' : 's'}`
                : `${effectiveNodes.length} target${effectiveNodes.length === 1 ? '' : 's'} · ${formatBytes(resolution.totalReclaimBytes)} reclaimable`}
            </p>
          </div>
          <button
            type="button"
            disabled={isCleaning}
            onClick={handleCloseDrawer}
            aria-label="Close cleanup queue"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-35 disabled:cursor-not-allowed dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Live Cleaning / Completion View */}
        {cleanupJob ? (
          <>
            <div className="flex-1 overflow-y-auto px-5 py-6 space-y-6">
              {/* Hero Ring & Rolling Freed-Bytes Counter */}
              <div className="flex flex-col items-center text-center">
                <div className="relative flex h-40 w-40 items-center justify-center">
                  {/* Ambient pulse ring while actively cleaning */}
                  {isCleaning && (
                    <span
                      aria-hidden="true"
                      className={`animate-clean-pulse-ring absolute inset-5 rounded-full border-2 ${
                        cleanupJob.mode === 'permanent'
                          ? 'border-red-400/45'
                          : 'border-emerald-400/45'
                      }`}
                    />
                  )}

                  {/* Rising dissolve particles while cleaning */}
                  {isCleaning && (
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                      {PARTICLE_PRESETS.map((p, idx) => (
                        <span
                          key={idx}
                          className={`animate-clean-particle absolute rounded-full ${particleColorClass}`}
                          style={
                            {
                              left: p.left,
                              bottom: p.bottom,
                              width: `${p.size}px`,
                              height: `${p.size}px`,
                              animationDelay: p.delay,
                              '--p-dx': p.dx,
                            } as CSSProperties
                          }
                        />
                      ))}
                    </div>
                  )}

                  {/* Rotating outer dashed orbit while cleaning */}
                  {isCleaning && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 144 144"
                      className="animate-clean-orbit pointer-events-none absolute inset-0 h-full w-full"
                    >
                      <circle
                        cx="72"
                        cy="72"
                        r="66"
                        fill="none"
                        stroke={accentStroke}
                        strokeOpacity="0.28"
                        strokeWidth="1.5"
                        strokeDasharray="18 24 8 24"
                        strokeLinecap="round"
                      />
                    </svg>
                  )}

                  {/* Main SVG Progress Ring */}
                  <svg viewBox="0 0 136 136" className="h-36 w-36 -rotate-90">
                    <circle
                      cx="68"
                      cy="68"
                      r={ringRadius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="9"
                      className="text-zinc-200/80 dark:text-zinc-800"
                    />
                    <circle
                      cx="68"
                      cy="68"
                      r={ringRadius}
                      fill="none"
                      stroke={accentStroke}
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                      className="transition-[stroke-dashoffset,stroke] duration-300 ease-out"
                    />
                  </svg>

                  {/* Center Emblem */}
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    {isCleaning ? (
                      <>
                        <Trash2
                          className={`h-6 w-6 animate-pulse ${
                            cleanupJob.mode === 'permanent'
                              ? 'text-red-500 dark:text-red-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        />
                        <span className="mt-1 font-mono text-lg font-bold text-zinc-900 dark:text-zinc-100 tabular-nums">
                          {progressPercent}%
                        </span>
                      </>
                    ) : allFailed ? (
                      <div className="animate-clean-pop flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
                        <AlertTriangle className="h-7 w-7" />
                      </div>
                    ) : (
                      <div
                        className={`animate-clean-pop flex h-14 w-14 items-center justify-center rounded-full ${
                          hasIssues
                            ? 'bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400'
                            : 'bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400'
                        }`}
                      >
                        <svg viewBox="0 0 36 36" className="h-8 w-8">
                          <path
                            d="M8 19l6.5 6.5L28 11.5"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="animate-clean-check"
                          />
                        </svg>
                      </div>
                    )}
                  </div>
                </div>

                {/* Rolling Freed-Bytes Readout */}
                <div className="mt-2 font-display text-3xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {formatBytes(animatedFreedBytes)}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[12px] font-medium text-zinc-500 dark:text-zinc-400">
                  {isComplete && !allFailed && (
                    <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
                  )}
                  <span>
                    {isCleaning
                      ? `Reclaiming space via ${getEngineLabel(cleanupJob.engine)}`
                      : allFailed
                        ? 'No items could be removed'
                        : cleanupJob.engine === 'view-only'
                          ? `Removed from view in ${formatDuration(cleanupJob.elapsedMs)}`
                          : cleanupJob.engine === 'recycle-bin'
                            ? `Moved to Recycle Bin in ${formatDuration(cleanupJob.elapsedMs)}`
                            : cleanupJob.engine === 'session-trash'
                              ? `Moved to Session Trash in ${formatDuration(cleanupJob.elapsedMs)}`
                              : `Permanently deleted in ${formatDuration(cleanupJob.elapsedMs)}`}
                  </span>
                </div>
              </div>

              {/* Shimmering Progress Bar */}
              <div className="space-y-2">
                <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                  <div
                    className={`relative h-full overflow-hidden rounded-full transition-[width,background-color] duration-300 ease-out ${barBgClass}`}
                    style={{ width: `${Math.max(isCleaning ? 4 : 0, progressPercent)}%` }}
                  >
                    {isCleaning && (
                      <div
                        aria-hidden="true"
                        className="animate-clean-shimmer absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/45 to-transparent"
                      />
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                  <span className="truncate">
                    {isCleaning
                      ? cleanupJob.currentName
                        ? `Removing ${cleanupJob.currentName}`
                        : 'Preparing targets…'
                      : `${formatCount(cleanupJob.processedTargets)} of ${formatCount(cleanupJob.totalTargets)} processed`}
                  </span>
                  <span className="shrink-0">{progressPercent}%</span>
                </div>
                {isCleaning && cleanupJob.currentPath && (
                  <p className="truncate font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                    {cleanupJob.currentPath}
                  </p>
                )}
              </div>

              {/* Live Outcome Counters */}
              <div className="grid grid-cols-3 divide-x divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50/70 text-center text-[11px] dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="px-2 py-2.5">
                  <div className="font-medium text-emerald-700 dark:text-emerald-400">Cleaned</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {formatCount(cleanupJob.removedCount)}
                  </div>
                </div>
                <div className="px-2 py-2.5">
                  <div className="font-medium text-amber-700 dark:text-amber-400">Protected</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {formatCount(cleanupJob.blockedCount)}
                  </div>
                </div>
                <div className="px-2 py-2.5">
                  <div className="font-medium text-red-700 dark:text-red-400">Failed</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {formatCount(cleanupJob.errorCount)}
                  </div>
                </div>
              </div>

              {/* Live Note for Recycle Bin / Remaining Queue */}
              {isComplete && cleanupJob.engine === 'recycle-bin' && cleanupJob.removedCount > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-[12px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                  Cleaned items are in your Windows Recycle Bin. You can restore them there anytime or empty it to reclaim disk space immediately.
                </div>
              )}

              {isComplete && hasIssues && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  Locked or protected items were safely skipped and left untouched in your queue so nothing important was lost.
                </div>
              )}

              {/* Animated Activity Feed */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Activity</span>
                  <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {cleanupJob.recentItems.length} shown
                  </span>
                </div>
                <div className="max-h-64 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800/80 dark:border-zinc-800 dark:bg-zinc-950/40">
                  {cleanupJob.recentItems.length === 0 ? (
                    <div className="px-3.5 py-6 text-center text-[12px] text-zinc-500 dark:text-zinc-400">
                      Starting cleanup engine…
                    </div>
                  ) : (
                    cleanupJob.recentItems.map((item, idx) => (
                      <div
                        key={`${item.path}-${item.at}-${idx}`}
                        className="animate-clean-row-in flex items-start justify-between gap-3 px-3 py-2 text-[12px]"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          {item.status === 'removed' ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : item.status === 'blocked' ? (
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                          ) : (
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {item.name}
                            </div>
                            <div className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                              {item.detail ? item.detail : item.path}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 font-mono text-[11px] font-medium tabular-nums ${
                            item.status === 'removed'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : item.status === 'blocked'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {item.status === 'removed'
                            ? formatBytes(item.bytes)
                            : item.status === 'blocked'
                              ? 'Skipped'
                              : 'Locked'}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Footer for active/completed cleanup */}
            <div className="border-t border-zinc-200 bg-zinc-50/70 px-5 py-4 dark:border-zinc-800 dark:bg-zinc-900/60">
              {isCleaning ? (
                <div className="flex items-center justify-center gap-2 text-[12px] text-zinc-600 dark:text-zinc-300">
                  <span className="h-2 w-2 rounded-full bg-emerald-500 animate-ping" />
                  <span>Please keep DiskScope open until cleanup finishes</span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {cleanupJob.entryId && cleanupJob.engine === 'session-trash' && (
                    <button
                      type="button"
                      onClick={() => {
                        const id = cleanupJob.entryId!;
                        onRestoreEntry(id);
                        onDismissCleanupJob?.();
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Restore</span>
                    </button>
                  )}
                  {onRescan && volume.scanSource === 'server-live' && (
                    <button
                      type="button"
                      onClick={() => {
                        onDismissCleanupJob?.();
                        onClose();
                        onRescan();
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Rescan</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCloseDrawer}
                    className="inline-flex flex-1 items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 whitespace-nowrap dark:bg-blue-500 dark:hover:bg-blue-600"
                  >
                    Done
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {resolution.shadowedIds.length > 0 && (
                <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-[12px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                  {resolution.shadowedIds.length} nested item
                  {resolution.shadowedIds.length === 1 ? ' is' : 's are'} already inside a queued parent folder and deduplicated automatically so bytes are never double-counted.
                </div>
              )}

              {isLocalBrowserScan && effectiveNodes.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  Browser sandbox cannot move real local files to OS Trash directly. Download the reviewed cleanup script below to execute safely, or use the DiskScope desktop app for native Recycle Bin cleanup.
                </div>
              )}

              {/* Risk Breakdown Summary */}
              {effectiveNodes.length > 0 && (
                <div className="grid grid-cols-3 divide-x divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50/60 text-center text-[11px] dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="px-2 py-2">
                    <div className="text-emerald-700 font-medium dark:text-emerald-400">Safe</div>
                    <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                      {formatBytes(resolution.safeBytes)}
                    </div>
                  </div>
                  <div className="px-2 py-2">
                    <div className="text-amber-700 font-medium dark:text-amber-400">Review</div>
                    <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                      {formatBytes(resolution.cautionBytes)}
                    </div>
                  </div>
                  <div className="px-2 py-2">
                    <div className="text-zinc-600 font-medium dark:text-zinc-400">User</div>
                    <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                      {formatBytes(resolution.keepBytes)}
                    </div>
                  </div>
                </div>
              )}

              {/* Effective Targets */}
              {effectiveNodes.length === 0 ? (
                <div className="py-10 text-center">
                  <ShieldCheck className="mx-auto h-7 w-7 text-zinc-300 dark:text-zinc-600" />
                  <p className="mt-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    Your cleanup queue is empty
                  </p>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Use Select Safe in any directory or Smart Clean, or check individual items to review here.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      Preview ({formatCount(resolution.totalFilesAffected)} files)
                    </span>
                    <div className="flex items-center gap-2">
                      <div className="inline-flex items-center gap-0.5 rounded-md bg-zinc-100 p-0.5 dark:bg-zinc-800">
                        <button
                          type="button"
                          onClick={() => setPreviewMode('grouped')}
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                            previewMode === 'grouped'
                              ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <Layers className="h-3 w-3" />
                          <span>Grouped</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewMode('separate')}
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                            previewMode === 'separate'
                              ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <List className="h-3 w-3" />
                          <span>Separate</span>
                        </button>
                        {flaggedCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setPreviewMode('flagged')}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                              previewMode === 'flagged'
                                ? 'bg-amber-100 text-amber-900 shadow-sm dark:bg-amber-950/80 dark:text-amber-200'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            <AlertTriangle className="h-3 w-3" />
                            <span>Flagged ({flaggedCount})</span>
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirming(false);
                          onClearQueue();
                        }}
                        className="text-[11px] text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400"
                      >
                        Clear all
                      </button>
                    </div>
                  </div>

                  {previewMode === 'flagged' ? (
                    <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-amber-200/80 dark:divide-zinc-800 dark:border-amber-900/50">
                      {flaggedItems.map((entry) => (
                        <div
                          key={entry.node.id}
                          className="flex items-start justify-between gap-3 bg-white px-3 py-2.5 text-[12px] dark:bg-zinc-950/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                {entry.node.name}
                              </span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  entry.verdict === 'blocked'
                                    ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                                }`}
                              >
                                {entry.verdict === 'blocked' ? 'Blocked' : 'High-risk'}
                              </span>
                            </div>
                            <div className="mt-0.5 break-all font-mono text-[10px] text-zinc-600 dark:text-zinc-400">
                              {entry.node.path}
                            </div>
                            <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                              <span className="font-medium text-zinc-700 dark:text-zinc-300">
                                {entry.title}:
                              </span>{' '}
                              {entry.reason}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <span className="mr-1 font-mono text-[11px] font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                              {formatBytes(entry.node.size)}
                            </span>
                            {onInspectNode && (
                              <button
                                type="button"
                                onClick={() => onInspectNode(entry.node)}
                                title={`Inspect ${entry.node.name} impact`}
                                aria-label={`Inspect ${entry.node.name}`}
                                className="rounded p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700 dark:text-blue-400 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
                              >
                                <Sparkles className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onRemoveFromQueue(entry.node.id)}
                              title={`Remove ${entry.node.name} from queue`}
                              aria-label={`Remove ${entry.node.name} from queue`}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : previewMode === 'grouped' ? (
                    <div className="space-y-3">
                      {groupedPreview.map((group) => (
                        <div
                          key={group.id}
                          className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/80 px-3 py-2 text-[12px] dark:border-zinc-800 dark:bg-zinc-900/70">
                            <div className="min-w-0">
                              <span
                                className={`font-semibold ${
                                  group.safety === 'safe'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : group.safety === 'caution'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-zinc-700 dark:text-zinc-200'
                                }`}
                              >
                                {group.label}
                              </span>
                              <span className="ml-1.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                                {group.items.length} · {formatBytes(group.totalBytes)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => onRemoveGroupFromQueue(group.selectableIds)}
                              className="text-[11px] font-medium text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 whitespace-nowrap"
                            >
                              Drop group
                            </button>
                          </div>
                          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                            {group.items.map((node) => {
                              const flag = safetyAudit.byId.get(node.id);
                              return (
                                <div
                                  key={node.id}
                                  className={`flex items-center justify-between gap-3 px-3 py-2 text-[12px] ${
                                    flag?.verdict === 'blocked'
                                      ? 'bg-red-50/50 dark:bg-red-950/20'
                                      : flag?.verdict === 'high-risk'
                                        ? 'bg-amber-50/50 dark:bg-amber-950/20'
                                        : ''
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                        {node.name}
                                      </span>
                                      {flag && (
                                        <span
                                          className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                                            flag.verdict === 'blocked'
                                              ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                                          }`}
                                        >
                                          {flag.verdict === 'blocked' ? 'Blocked' : 'High-risk'}
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                                      {node.path}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                                      {formatBytes(node.size)}
                                    </span>
                                    {onInspectNode && (
                                      <button
                                        type="button"
                                        onClick={() => onInspectNode(node)}
                                        title={`Inspect ${node.name} impact`}
                                        aria-label={`Inspect ${node.name}`}
                                        className="rounded p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700 dark:text-blue-400 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
                                      >
                                        <Sparkles className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onRemoveFromQueue(node.id)}
                                      aria-label={`Remove ${node.name} from queue`}
                                      className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {effectiveNodes.map((node) => {
                        const flag = safetyAudit.byId.get(node.id);
                        return (
                          <div
                            key={node.id}
                            className={`flex items-center justify-between gap-3 px-3 py-2.5 text-[12px] ${
                              flag?.verdict === 'blocked'
                                ? 'bg-red-50/50 dark:bg-red-950/20'
                                : flag?.verdict === 'high-risk'
                                  ? 'bg-amber-50/50 dark:bg-amber-950/20'
                                  : ''
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                  {node.name}
                                </span>
                                {flag ? (
                                  <span
                                    className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                                      flag.verdict === 'blocked'
                                        ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                                    }`}
                                  >
                                    {flag.verdict === 'blocked' ? 'Blocked' : 'High-risk'}
                                  </span>
                                ) : (
                                  <span
                                    className={`shrink-0 text-[11px] ${
                                      node.safety === 'safe'
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : node.safety === 'caution'
                                          ? 'text-amber-700 dark:text-amber-400'
                                          : 'text-zinc-500 dark:text-zinc-400'
                                    }`}
                                  >
                                    {node.safety === 'safe' ? 'Safe' : node.safety === 'caution' ? 'Review' : 'User'}
                                  </span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                                {node.path}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                                {formatBytes(node.size)}
                              </span>
                              {onInspectNode && (
                                <button
                                  type="button"
                                  onClick={() => onInspectNode(node)}
                                  title={`Inspect ${node.name} impact`}
                                  aria-label={`Inspect ${node.name}`}
                                  className="rounded p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700 dark:text-blue-400 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
                                >
                                  <Sparkles className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onRemoveFromQueue(node.id)}
                                aria-label={`Remove ${node.name} from queue`}
                                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Session Trash Undo Log */}
              {trashHistory.length > 0 && (
                <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                  <div className="text-[12px] font-medium text-zinc-700 dark:text-zinc-300">
                    Cleanup History
                  </div>
                  <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                    {trashHistory.map((entry) => {
                      const canRestore =
                        entry.mode === 'trash' &&
                        (!entry.engine || entry.engine === 'session-trash' || entry.engine === 'view-only');
                      return (
                        <div
                          key={entry.id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-zinc-800 dark:text-zinc-200 font-mono tabular-nums">
                              {formatBytes(entry.freedBytes)} · {formatCount(entry.fileCount)} files
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {entry.engine === 'recycle-bin'
                                ? 'Moved to Recycle Bin'
                                : entry.engine === 'view-only'
                                  ? 'Removed from view'
                                  : entry.mode === 'trash'
                                    ? 'Moved to Session Trash'
                                    : 'Permanent removal'}{' '}
                              · {formatDateShort(entry.removedAt)}
                            </div>
                          </div>
                          {canRestore ? (
                            <button
                              type="button"
                              onClick={() => onRestoreEntry(entry.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Restore</span>
                            </button>
                          ) : entry.engine === 'recycle-bin' ? (
                            <span className="shrink-0 text-[11px] text-zinc-400 dark:text-zinc-500 whitespace-nowrap">
                              In Recycle Bin
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Footer controls */}
            {effectiveNodes.length > 0 && (
              <div className="border-t border-zinc-200 bg-zinc-50/70 px-5 py-4 space-y-3 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-200/70 p-1 dark:bg-zinc-800">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('trash');
                      setConfirming(false);
                    }}
                    className={`rounded-md py-1.5 text-[12px] font-medium transition-colors ${
                      mode === 'trash'
                        ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Move to Trash (Safe)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('permanent');
                      setConfirming(false);
                    }}
                    className={`rounded-md py-1.5 text-[12px] font-medium transition-colors ${
                      mode === 'permanent'
                        ? 'bg-white text-red-700 shadow-sm dark:bg-zinc-950 dark:text-red-400'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Permanent Delete
                  </button>
                </div>

                {safetyAudit.blocked.length > 0 && (
                  <div className="overflow-hidden rounded-lg border border-red-200 bg-red-50 text-[12px] text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                    <div className="flex items-start gap-2 px-3 py-2">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">
                          Safety Engine blocked {safetyAudit.blocked.length} critical item
                          {safetyAudit.blocked.length === 1 ? '' : 's'}
                        </div>
                        <p className="mt-0.5 text-[11px] opacity-90">
                          {safetyAudit.blocked
                            .slice(0, 2)
                            .map((b) => `${b.node.name} (${b.title})`)
                            .join(', ')}
                          {safetyAudit.blocked.length > 2
                            ? ` and ${safetyAudit.blocked.length - 2} more`
                            : ''}
                          . These cannot be deleted even if forced.
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAlert((curr) => (curr === 'blocked' ? 'none' : 'blocked'))
                            }
                            className="inline-flex items-center gap-1 rounded border border-red-300 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-red-800 hover:bg-white dark:border-red-800 dark:bg-red-950/60 dark:text-red-200 dark:hover:bg-red-900/60"
                          >
                            {expandedAlert === 'blocked' ? (
                              <ChevronUp className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                            <span>{expandedAlert === 'blocked' ? 'Hide files' : 'Review files'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onRemoveGroupFromQueue(safetyAudit.blocked.map((b) => b.node.id))
                            }
                            className="rounded px-2 py-0.5 text-[11px] font-semibold text-red-700 underline underline-offset-2 hover:text-red-900 dark:text-red-300 dark:hover:text-red-100"
                          >
                            Remove blocked
                          </button>
                        </div>
                      </div>
                    </div>

                    {expandedAlert === 'blocked' && (
                      <div className="max-h-40 divide-y divide-red-200/70 overflow-y-auto border-t border-red-200/80 bg-white/70 dark:divide-red-900/50 dark:border-red-900/60 dark:bg-zinc-950/50">
                        {safetyAudit.blocked.map((b) => (
                          <div
                            key={b.node.id}
                            className="flex items-start justify-between gap-2 px-3 py-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                                  {b.node.name}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                                  {formatBytes(b.node.size)}
                                </span>
                              </div>
                              <div className="break-all font-mono text-[10px] text-zinc-600 dark:text-zinc-400">
                                {b.node.path}
                              </div>
                              <div className="mt-0.5 text-[10px] text-red-700 dark:text-red-300">
                                {b.title} — {b.reason}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {onInspectNode && (
                                <button
                                  type="button"
                                  onClick={() => onInspectNode(b.node)}
                                  title={`Inspect ${b.node.name}`}
                                  aria-label={`Inspect ${b.node.name}`}
                                  className="rounded p-1 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                                >
                                  <Sparkles className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onRemoveFromQueue(b.node.id)}
                                title={`Remove ${b.node.name} from queue`}
                                aria-label={`Remove ${b.node.name} from queue`}
                                className="rounded p-1 text-red-600 hover:bg-red-100 dark:text-red-400 dark:hover:bg-red-900/50"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {safetyAudit.highRisk.length > 0 && blockHighRiskByDefault && (
                  <div className="overflow-hidden rounded-lg border border-amber-200 bg-amber-50 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                    <div className="px-3 py-2 space-y-2">
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={overrideHighRisk}
                          onChange={(e) => {
                            setOverrideHighRisk(e.target.checked);
                            setConfirming(false);
                          }}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                        />
                        <span className="min-w-0 text-[11px] leading-snug">
                          <strong className="font-semibold">
                            {safetyAudit.highRisk.length} high-risk item
                            {safetyAudit.highRisk.length === 1 ? '' : 's'} detected:
                          </strong>{' '}
                          {safetyAudit.highRisk
                            .slice(0, 2)
                            .map((h) => h.node.name)
                            .join(', ')}
                          {safetyAudit.highRisk.length > 2
                            ? ` and ${safetyAudit.highRisk.length - 2} more`
                            : ''}
                          . Review below or remove them before cleaning.
                        </span>
                      </label>

                      <div className="flex flex-wrap items-center gap-2 pl-6">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAlert((curr) =>
                              curr === 'high-risk' ? 'none' : 'high-risk',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-white dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200 dark:hover:bg-amber-900/60"
                        >
                          {expandedAlert === 'high-risk' ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                          <span>
                            {expandedAlert === 'high-risk' ? 'Hide files' : 'Review files'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onRemoveGroupFromQueue(safetyAudit.highRisk.map((h) => h.node.id));
                            setOverrideHighRisk(false);
                          }}
                          className="rounded px-2 py-0.5 text-[11px] font-semibold text-amber-900 underline underline-offset-2 hover:text-red-700 dark:text-amber-200 dark:hover:text-red-300"
                        >
                          Remove high-risk ({safetyAudit.highRisk.length})
                        </button>
                      </div>
                    </div>

                    {expandedAlert === 'high-risk' && (
                      <div className="max-h-44 divide-y divide-amber-200/70 overflow-y-auto border-t border-amber-200/80 bg-white/75 dark:divide-amber-900/50 dark:border-amber-900/60 dark:bg-zinc-950/50">
                        {safetyAudit.highRisk.map((h) => (
                          <div
                            key={h.node.id}
                            className="flex items-start justify-between gap-2 px-3 py-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                                  {h.node.name}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                                  {formatBytes(h.node.size)}
                                </span>
                              </div>
                              <div className="break-all font-mono text-[10px] text-zinc-600 dark:text-zinc-400">
                                {h.node.path}
                              </div>
                              <div className="mt-0.5 text-[10px] text-amber-800 dark:text-amber-300">
                                {h.title} — {h.reason}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {onInspectNode && (
                                <button
                                  type="button"
                                  onClick={() => onInspectNode(h.node)}
                                  title={`Inspect ${h.node.name} impact`}
                                  aria-label={`Inspect ${h.node.name}`}
                                  className="rounded p-1 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                                >
                                  <Sparkles className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onRemoveFromQueue(h.node.id)}
                                title={`Remove ${h.node.name} from queue`}
                                aria-label={`Remove ${h.node.name} from queue`}
                                className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[10px] font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                              >
                                <X className="h-3.5 w-3.5" />
                                <span>Remove</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {mode === 'permanent' && confirming && (
                  <div className="flex items-start gap-2 text-[12px] text-red-700 dark:text-red-400">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Permanent deletion skips the Recycle Bin and cannot be undone. Confirm to free{' '}
                      <strong className="font-mono">{formatBytes(resolution.totalReclaimBytes)}</strong>.
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadScript}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export Script</span>
                  </button>

                  {confirming ? (
                    <button
                      type="button"
                      disabled={allTargetsBlocked || needsHighRiskOverride}
                      onClick={() => {
                        onExecuteCleanup(mode, overrideHighRisk);
                        setConfirming(false);
                        setOverrideHighRisk(false);
                      }}
                      className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-white whitespace-nowrap shrink-0 transition-transform active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed ${
                        mode === 'permanent'
                          ? 'bg-red-600 hover:bg-red-700'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      <Trash2 className="h-4 w-4" />
                      <span>
                        Confirm {mode === 'trash' ? 'Trash' : 'Delete'} ({formatBytes(resolution.totalReclaimBytes)})
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={allTargetsBlocked || needsHighRiskOverride}
                      onClick={() => setConfirming(true)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0 transition-transform active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed dark:bg-blue-500 dark:hover:bg-blue-600"
                    >
                      <span>
                        {allTargetsBlocked
                          ? 'Blocked by Safety Engine'
                          : isLocalBrowserScan
                            ? `Remove from View (${formatBytes(resolution.totalReclaimBytes)})`
                            : `Review & Execute (${formatBytes(resolution.totalReclaimBytes)})`}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

