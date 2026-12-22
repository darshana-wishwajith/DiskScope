import { Download, Loader2, RefreshCw, RotateCcw, X } from 'lucide-react';
import type { AppUpdateState } from '../engine/types';
import { formatBytes } from '../engine/format';

interface UpdateBannerProps {
  updateState: AppUpdateState | null;
  dismissedVersion: string | null;
  onDismiss: (version: string) => void;
  onDownload: () => void;
  onInstall: () => void;
  onOpenSettings: () => void;
}

export function UpdateBanner({
  updateState,
  dismissedVersion,
  onDismiss,
  onDownload,
  onInstall,
  onOpenSettings,
}: UpdateBannerProps) {
  if (!updateState) return null;

  const { status, latestVersion, progress } = updateState;
  if (status !== 'available' && status !== 'downloading' && status !== 'downloaded') {
    return null;
  }

  if (status === 'available' && latestVersion && dismissedVersion === latestVersion) {
    return null;
  }

  const percent = progress ? Math.round(progress.percent) : 0;

  return (
    <div
      className={`border-b px-4 py-2 text-[12px] lg:px-6 ${
        status === 'downloaded'
          ? 'border-emerald-200 bg-emerald-50/90 text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100'
          : 'border-blue-200 bg-blue-50/90 text-blue-950 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-100'
      }`}
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {status === 'downloading' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
          ) : status === 'downloaded' ? (
            <RotateCcw className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Download className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
          )}

          <div className="min-w-0 truncate">
            {status === 'available' && (
              <span>
                DiskScope <strong className="font-mono font-semibold">v{latestVersion}</strong> is available.
              </span>
            )}
            {status === 'downloading' && (
              <span>
                Downloading <strong className="font-mono font-semibold">v{latestVersion}</strong>…{' '}
                <span className="font-mono tabular-nums">
                  {percent}%
                  {progress && progress.total > 0
                    ? ` (${formatBytes(progress.transferred)} / ${formatBytes(progress.total)})`
                    : ''}
                  {progress && progress.bytesPerSecond > 0
                    ? ` · ${formatBytes(progress.bytesPerSecond)}/s`
                    : ''}
                </span>
              </span>
            )}
            {status === 'downloaded' && (
              <span>
                DiskScope <strong className="font-mono font-semibold">v{latestVersion}</strong> is ready to install.
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {status === 'available' && (
            <>
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-md px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100/80 whitespace-nowrap dark:text-blue-300 dark:hover:bg-blue-900/50"
              >
                Details
              </button>
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 whitespace-nowrap dark:bg-blue-500 dark:hover:bg-blue-600"
              >
                <Download className="h-3 w-3" />
                <span>Download Update</span>
              </button>
              {latestVersion && (
                <button
                  type="button"
                  onClick={() => onDismiss(latestVersion)}
                  aria-label="Dismiss update notification"
                  className="rounded p-1 text-blue-700/70 hover:bg-blue-100 hover:text-blue-900 dark:text-blue-300/70 dark:hover:bg-blue-900/50 dark:hover:text-blue-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}

          {status === 'downloading' && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100/80 whitespace-nowrap dark:text-blue-300 dark:hover:bg-blue-900/50"
            >
              View Progress
            </button>
          )}

          {status === 'downloaded' && (
            <button
              type="button"
              onClick={onInstall}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 whitespace-nowrap dark:bg-emerald-500 dark:hover:bg-emerald-600"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Restart &amp; Install</span>
            </button>
          )}
        </div>
      </div>

      {status === 'downloading' && (
        <div className="mx-auto mt-1.5 h-1 max-w-[1440px] overflow-hidden rounded-full bg-blue-200/80 dark:bg-blue-900/70">
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-150 dark:bg-blue-400"
            style={{ width: `${Math.max(3, percent)}%` }}
          />
        </div>
      )}
    </div>
  );
}
