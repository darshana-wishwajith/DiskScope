import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Cpu,
  File as FileIcon,
  Folder,
  Loader2,
  Lock,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AiMode,
  ArenaNode,
  FileAnalysisSummary,
  SafetyVerdict,
  ScanVolume,
} from '../engine/types';
import { assessDeletionSafety } from '../engine/safetyEngine';
import { analyzeFileOffline } from '../engine/offlineAnalyzer';
import { AnalyzeAiError, analyzeTargetItem } from '../engine/liveScanner';
import { formatBytes, formatCount } from '../engine/format';

interface FileInspectorDrawerProps {
  node: ArenaNode | null;
  volume: ScanVolume | null;
  defaultMode: AiMode;
  strictMode: boolean;
  isQueued: boolean;
  onClose: () => void;
  onToggleQueue: (id: number) => void;
  onOpenSettings: () => void;
}

function getVerdictStyle(verdict: SafetyVerdict) {
  switch (verdict) {
    case 'blocked':
      return {
        label: 'Blocked — Never Delete',
        badge: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300',
        border: 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30',
        text: 'text-red-900 dark:text-red-200',
        icon: Lock,
      };
    case 'high-risk':
      return {
        label: 'High Risk — May Crash Software',
        badge: 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300',
        border: 'border-amber-200 bg-amber-50/80 dark:border-amber-900/60 dark:bg-amber-950/30',
        text: 'text-amber-900 dark:text-amber-200',
        icon: ShieldAlert,
      };
    case 'safe':
      return {
        label: 'Safe to Delete',
        badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
        border: 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/50 dark:bg-emerald-950/25',
        text: 'text-emerald-900 dark:text-emerald-200',
        icon: ShieldCheck,
      };
    case 'caution':
    default:
      return {
        label: 'Review Carefully',
        badge: 'bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200',
        border: 'border-zinc-200 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-900/50',
        text: 'text-zinc-800 dark:text-zinc-200',
        icon: AlertTriangle,
      };
  }
}

export function FileInspectorDrawer({
  node,
  volume,
  defaultMode,
  strictMode,
  isQueued,
  onClose,
  onToggleQueue,
  onOpenSettings,
}: FileInspectorDrawerProps) {
  const [selectedMode, setSelectedMode] = useState<AiMode>(defaultMode);
  const [analysis, setAnalysis] = useState<FileAnalysisSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setSelectedMode(defaultMode);
  }, [defaultMode, node?.id]);

  const siblings = useMemo(() => {
    if (!node || !volume || node.parentId === null) return [] as string[];
    const parent = volume.nodes.get(node.parentId);
    if (!parent) return [] as string[];
    return parent.childrenIds
      .filter((id) => id !== node.id)
      .map((id) => volume.nodes.get(id)?.name)
      .filter((n): n is string => Boolean(n))
      .slice(0, 24);
  }, [node, volume]);

  const localSafety = useMemo(() => {
    if (!node || !volume) return null;
    return assessDeletionSafety(node.path, volume.os, {
      isDir: node.isDir,
      siblings,
      strictMode,
    });
  }, [node, volume, siblings, strictMode]);

  useEffect(() => {
    if (!node || !volume) {
      setAnalysis(null);
      setAiError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setAiError(null);

    // For strictly offline mode or browser-local non-server volumes, run instantly in browser!
    if (selectedMode === 'offline' || volume.scanSource !== 'server-live') {
      const localResult = analyzeFileOffline(
        {
          path: node.path,
          name: node.name,
          isDir: node.isDir,
          size: node.size,
          os: volume.os,
          category: node.category,
          extension: node.extension,
          fileCount: node.fileCount,
          siblings,
          strictMode,
        },
        localSafety ?? undefined,
      );
      localResult.requestedMode = selectedMode;
      if (volume.scanSource !== 'server-live' && selectedMode !== 'offline') {
        localResult.fallbackReason = 'Switched to Offline Engine for browser-only local scan.';
      }
      setAnalysis(localResult);
      setLoading(false);
      return;
    }

    setLoading(true);
    setAnalysis(null);

    analyzeTargetItem({
      path: node.path,
      name: node.name,
      isDir: node.isDir,
      size: node.size,
      os: volume.os,
      category: node.category,
      extension: node.extension,
      fileCount: node.fileCount,
      siblings,
      mode: selectedMode,
    })
      .then((result) => {
        if (cancelled) return;
        setAnalysis(result);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const message =
          err instanceof AnalyzeAiError
            ? err.message
            : (err as Error).message || 'Could not analyze this file.';
        setAiError(message);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [node, volume, selectedMode, siblings, strictMode, localSafety, retryCount]);

  if (!node || !volume) return null;

  const activeSafety = analysis?.safety ?? localSafety;
  const verdict = activeSafety?.verdict ?? 'caution';
  const style = getVerdictStyle(verdict);
  const VerdictIcon = style.icon;
  const canQueue = verdict !== 'blocked' && node.id !== volume.rootId;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-zinc-950/45 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        aria-label="File safety and impact summary"
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#13161B]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div className="flex min-w-0 items-start gap-2.5">
            {node.isDir ? (
              <Folder className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" />
            ) : (
              <FileIcon className="mt-0.5 h-5 w-5 shrink-0 text-zinc-400" />
            )}
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {node.name}
              </h2>
              <p className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {node.path}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <span>{formatBytes(node.size)}</span>
                {node.isDir && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatCount(node.fileCount)} files</span>
                  </>
                )}
                {!node.isDir && node.extension && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{node.extension}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/70 px-5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="inline-flex items-center gap-0.5 rounded-md bg-zinc-200/70 p-0.5 dark:bg-zinc-800">
            {(['auto', 'ai', 'offline'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setSelectedMode(m)}
                className={`rounded px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                  selectedMode === m
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] font-medium">
            {analysis ? (
              analysis.usedMode === 'ai' ? (
                <span className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Gemini AI</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-300">
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Offline Engine</span>
                </span>
              )
            ) : loading ? (
              <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Analyzing…</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Safety Engine Verdict Banner */}
          {activeSafety && (
            <div className={`rounded-lg border px-4 py-3 ${style.border}`}>
              <div className="flex items-center justify-between gap-2">
                <div className={`flex items-center gap-2 text-[13px] font-semibold ${style.text}`}>
                  <VerdictIcon className="h-4 w-4 shrink-0" />
                  <span>{style.label}</span>
                </div>
                <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${style.badge}`}>
                  Safety Engine
                </span>
              </div>
              <p className={`mt-1 text-[12px] leading-relaxed ${style.text} opacity-90`}>
                {activeSafety.title}
              </p>
            </div>
          )}

          {/* Auto-mode Fallback Notice */}
          {analysis?.fallbackReason && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/25 dark:text-amber-200">
              <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <span>{analysis.fallbackReason}</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="ml-1.5 font-semibold underline hover:opacity-80"
                >
                  Open Settings
                </button>
              </div>
            </div>
          )}

          {/* Loading Shimmer for AI mode */}
          {loading && (
            <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex items-center gap-2 text-[12px] font-medium text-blue-700 dark:text-blue-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Analyzing software purpose, dependencies &amp; deletion impact…</span>
              </div>
              <div className="space-y-2 animate-pulse">
                <div className="h-3 w-4/5 rounded bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-3 w-full rounded bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-3 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800" />
              </div>
              <button
                type="button"
                onClick={() => setSelectedMode('offline')}
                className="text-[11px] font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
              >
                Show instant Offline Engine summary instead
              </button>
            </div>
          )}

          {/* Strict AI Mode Error State */}
          {aiError && !loading && (
            <div className="rounded-lg border border-red-200 bg-red-50/70 p-4 space-y-3 dark:border-red-900/60 dark:bg-red-950/30">
              <div className="flex items-start gap-2 text-[12px] text-red-900 dark:text-red-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{aiError}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedMode('offline')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Use Offline Summary</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRetryCount((c) => c + 1)}
                  className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1.5 text-[11px] font-medium text-red-800 hover:bg-red-100 dark:border-red-800 dark:text-red-200 dark:hover:bg-red-950/60"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  <Settings className="h-3 w-3" />
                  <span>Settings</span>
                </button>
              </div>
            </div>
          )}

          {/* Structured Analysis Cards */}
          {analysis && !loading && (
            <div className="space-y-3">
              <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  What Is This
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-zinc-800 dark:text-zinc-200">
                  {analysis.whatIsIt}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Used By Software
                  </div>
                  <p className="mt-1 text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                    {analysis.associatedSoftware}
                  </p>
                </div>
                <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Auto-Regenerates?
                  </div>
                  <p
                    className={`mt-1 flex items-center gap-1.5 text-[13px] font-medium ${
                      analysis.regeneratesAutomatically
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {analysis.regeneratesAutomatically ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Yes, recreated automatically</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>No, does not self-restore</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Purpose for Software
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-zinc-800 dark:text-zinc-200">
                  {analysis.purpose}
                </p>
              </div>

              <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  <Boxes className="h-3.5 w-3.5" />
                  <span>Dependencies &amp; Related Components</span>
                </div>
                <ul className="mt-2 space-y-1.5">
                  {analysis.dependencies.map((dep, i) => (
                    <li
                      key={`${dep}-${i}`}
                      className="flex items-start gap-2 text-[12px] text-zinc-700 dark:text-zinc-300"
                    >
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                      <span>{dep}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className={`rounded-lg border p-3.5 ${style.border}`}>
                <div className={`text-[11px] font-semibold uppercase tracking-wide ${style.text} opacity-80`}>
                  Effect If Deleted
                </div>
                <p className={`mt-1 text-[13px] leading-relaxed ${style.text}`}>
                  {analysis.deletionEffect}
                </p>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Recommendation
                </div>
                <p className="mt-1 text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                  {analysis.recommendation}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Close
          </button>

          {canQueue ? (
            <button
              type="button"
              onClick={() => onToggleQueue(node.id)}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-white transition-colors ${
                isQueued
                  ? 'bg-zinc-800 hover:bg-zinc-700 dark:bg-zinc-200 dark:text-zinc-950 dark:hover:bg-zinc-300'
                  : verdict === 'high-risk'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600'
              }`}
            >
              <Trash2 className="h-4 w-4" />
              <span>
                {isQueued
                  ? 'Remove from Cleanup Queue'
                  : verdict === 'high-risk'
                    ? 'Queue (High Risk Warning)'
                    : 'Add to Cleanup Queue'}
              </span>
            </button>
          ) : (
            <div className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-100 px-4 py-2 text-[12px] font-semibold text-red-800 dark:bg-red-950/60 dark:text-red-300">
              <Lock className="h-3.5 w-3.5" />
              <span>Protected — Cannot Queue</span>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
