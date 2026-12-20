import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Layers,
  List,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CleanupResolution,
  DeleteMode,
  ScanVolume,
  TrashEntry,
} from '../engine/types';
import { generateCleanupScript, groupNodesBySafety } from '../engine/cleanup';
import { formatBytes, formatCount, formatDateShort } from '../engine/format';

interface CleanupDrawerProps {
  open: boolean;
  volume: ScanVolume;
  resolution: CleanupResolution;
  trashHistory: TrashEntry[];
  onClose: () => void;
  onRemoveFromQueue: (id: number) => void;
  onRemoveGroupFromQueue: (ids: number[]) => void;
  onClearQueue: () => void;
  onExecuteCleanup: (mode: DeleteMode) => void;
  onRestoreEntry: (entryId: string) => void;
}

export function CleanupDrawer({
  open,
  volume,
  resolution,
  trashHistory,
  onClose,
  onRemoveFromQueue,
  onRemoveGroupFromQueue,
  onClearQueue,
  onExecuteCleanup,
  onRestoreEntry,
}: CleanupDrawerProps) {
  const [mode, setMode] = useState<DeleteMode>('trash');
  const [confirming, setConfirming] = useState(false);
  const [previewMode, setPreviewMode] = useState<'grouped' | 'separate'>('grouped');

  const effectiveNodes = useMemo(
    () =>
      resolution.effectiveIds
        .map((id) => volume.nodes.get(id))
        .filter((n): n is NonNullable<typeof n> => Boolean(n)),
    [resolution.effectiveIds, volume],
  );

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

  const isLocalBrowserScan = volume.scanSource !== 'server-live';

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-zinc-950/40 backdrop-blur-[1px]"
        onClick={() => {
          setConfirming(false);
          onClose();
        }}
      />
      <aside
        aria-label="Cleanup queue"
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#13161B]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Cleanup Queue
            </h2>
            <p className="text-[12px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
              {effectiveNodes.length} target{effectiveNodes.length === 1 ? '' : 's'} ·{' '}
              {formatBytes(resolution.totalReclaimBytes)} reclaimable
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              onClose();
            }}
            aria-label="Close cleanup queue"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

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
              Browser sandbox cannot move real local files to OS Trash directly. Download the reviewed cleanup script below to execute safely, or wrap this app in Electron to use native <code className="font-mono">shell.trashItem()</code>.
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

              {previewMode === 'grouped' ? (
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
                        {group.items.map((node) => (
                          <div
                            key={node.id}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                {node.name}
                              </div>
                              <div className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                                {node.path}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                                {formatBytes(node.size)}
                              </span>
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
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {effectiveNodes.map((node) => (
                    <div
                      key={node.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                            {node.name}
                          </span>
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
                        </div>
                        <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          {node.path}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                          {formatBytes(node.size)}
                        </span>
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
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Session Trash Undo Log */}
          {trashHistory.length > 0 && (
            <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <div className="text-[12px] font-medium text-zinc-700 dark:text-zinc-300">
                Session Trash History (Reversible)
              </div>
              <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {trashHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-800 dark:text-zinc-200 font-mono tabular-nums">
                        {formatBytes(entry.freedBytes)} · {formatCount(entry.fileCount)} files
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {entry.mode === 'trash' ? 'Moved to Trash' : 'Permanent removal'} ·{' '}
                        {formatDateShort(entry.removedAt)}
                      </div>
                    </div>
                    {entry.mode === 'trash' && (
                      <button
                        type="button"
                        onClick={() => onRestoreEntry(entry.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Restore</span>
                      </button>
                    )}
                  </div>
                ))}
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

            {mode === 'permanent' && confirming && (
              <div className="flex items-start gap-2 text-[12px] text-red-700 dark:text-red-400">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Permanent deletion skips the Trash undo log and cannot be restored. Confirm to free{' '}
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
                  onClick={() => {
                    onExecuteCleanup(mode);
                    setConfirming(false);
                  }}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-white whitespace-nowrap shrink-0 ${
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
                  onClick={() => setConfirming(true)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
                >
                  <span>
                    {isLocalBrowserScan ? 'Remove from View' : 'Review & Execute'} ({formatBytes(resolution.totalReclaimBytes)})
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
