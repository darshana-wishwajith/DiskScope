import { useState } from 'react';
import {
  AlertTriangle,
  Download,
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
import { generateCleanupScript } from '../engine/cleanup';
import { formatBytes, formatCount, formatDateShort } from '../engine/format';

interface CleanupDrawerProps {
  open: boolean;
  volume: ScanVolume;
  resolution: CleanupResolution;
  trashHistory: TrashEntry[];
  onClose: () => void;
  onRemoveFromQueue: (id: number) => void;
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
  onClearQueue,
  onExecuteCleanup,
  onRestoreEntry,
}: CleanupDrawerProps) {
  const [mode, setMode] = useState<DeleteMode>('trash');
  const [confirming, setConfirming] = useState(false);

  if (!open) return null;

  const effectiveNodes = resolution.effectiveIds
    .map((id) => volume.nodes.get(id))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));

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
        className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
        onClick={() => {
          setConfirming(false);
          onClose();
        }}
      />
      <aside
        aria-label="Cleanup queue"
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#111827]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Cleanup Queue
            </h2>
            <p className="text-[12px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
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
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {resolution.shadowedIds.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              {resolution.shadowedIds.length} nested item
              {resolution.shadowedIds.length === 1 ? ' is' : 's are'} already inside a queued parent folder and deduplicated automatically so bytes are never double-counted.
            </div>
          )}

          {isLocalBrowserScan && effectiveNodes.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              Browser sandbox cannot move real local files to OS Trash directly. Download the reviewed cleanup script below to execute safely, or wrap this app in Electron to use native <code className="font-mono">shell.trashItem()</code>.
            </div>
          )}

          {/* Effective Targets */}
          {effectiveNodes.length === 0 ? (
            <div className="py-10 text-center">
              <ShieldCheck className="mx-auto h-7 w-7 text-slate-300 dark:text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-800 dark:text-slate-200">
                Your cleanup queue is empty
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Queue items from the Analyzer, Smart Clean, Duplicates, or Large &amp; Stale views.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Dry-Run Deletion Preview ({formatCount(resolution.totalFilesAffected)} files)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirming(false);
                    onClearQueue();
                  }}
                  className="text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400"
                >
                  Clear all
                </button>
              </div>

              <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {effectiveNodes.map((node) => (
                  <div
                    key={node.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {node.name}
                        </span>
                        <span
                          className={`shrink-0 text-[11px] ${
                            node.safety === 'safe'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : node.safety === 'caution'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {node.safety === 'safe' ? 'Safe' : node.safety === 'caution' ? 'Review' : 'User'}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {node.path}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatBytes(node.size)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemoveFromQueue(node.id)}
                        aria-label={`Remove ${node.name} from queue`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Session Trash Undo Log */}
          {trashHistory.length > 0 && (
            <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="text-[12px] font-medium text-slate-700 dark:text-slate-300">
                Session Trash History (Reversible)
              </div>
              <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {trashHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                        {formatBytes(entry.freedBytes)} · {formatCount(entry.fileCount)} files
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {entry.mode === 'trash' ? 'Moved to Trash' : 'Permanent removal'} ·{' '}
                        {formatDateShort(entry.removedAt)}
                      </div>
                    </div>
                    {entry.mode === 'trash' && (
                      <button
                        type="button"
                        onClick={() => onRestoreEntry(entry.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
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
          <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-4 space-y-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  setMode('trash');
                  setConfirming(false);
                }}
                className={`rounded-md py-1.5 text-[12px] font-medium transition-colors ${
                  mode === 'trash'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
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
                    ? 'bg-white text-red-700 shadow-sm dark:bg-slate-950 dark:text-red-400'
                    : 'text-slate-600 dark:text-slate-400'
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
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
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
