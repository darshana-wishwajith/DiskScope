import { useMemo, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import { CATEGORY_META, type ScanVolume } from '../engine/types';
import { filterLargeAndStaleFiles } from '../engine/cleanup';
import {
  MB,
  GB,
  formatBytes,
  formatCount,
  formatDateShort,
  formatRelativeAge,
} from '../engine/format';

interface LargeStaleViewProps {
  volume: ScanVolume;
  queuedIds: Set<number>;
  onToggleQueue: (id: number) => void;
  onInspectFolder: (folderId: number) => void;
}

const SIZE_OPTIONS = [
  { label: '> 100 MB', bytes: 100 * MB },
  { label: '> 500 MB', bytes: 500 * MB },
  { label: '> 1 GB', bytes: 1 * GB },
  { label: '> 5 GB', bytes: 5 * GB },
  { label: '> 20 GB', bytes: 20 * GB },
];

const AGE_OPTIONS = [
  { label: 'Any age', days: 0 },
  { label: '> 30 days', days: 30 },
  { label: '> 90 days', days: 90 },
  { label: '> 180 days', days: 180 },
  { label: '> 1 year', days: 365 },
];

export function LargeStaleView({
  volume,
  queuedIds,
  onToggleQueue,
  onInspectFolder,
}: LargeStaleViewProps) {
  const [minSizeBytes, setMinSizeBytes] = useState(500 * MB);
  const [minAgeDays, setMinAgeDays] = useState(0);
  const [query, setQuery] = useState('');

  const results = useMemo(() => {
    const base = filterLargeAndStaleFiles(volume, {
      minSizeBytes,
      minAgeDays,
    });
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (n) => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q),
    );
  }, [volume, minSizeBytes, minAgeDays, query]);

  const totalBytes = useMemo(
    () => results.reduce((sum, n) => sum + n.size, 0),
    [results],
  );

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              Large &amp; Stale File Explorer
            </h2>
            <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
              Spot forgotten videos, backups, disk images, and archives. Protected OS paths are excluded automatically.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {formatBytes(totalBytes)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {formatCount(results.length)} matching files
            </div>
          </div>
        </div>

        {/* Filter bar */}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
            {SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.bytes}
                type="button"
                onClick={() => setMinSizeBytes(opt.bytes)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  minSizeBytes === opt.bytes
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
            {AGE_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setMinAgeDays(opt.days)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  minAgeDays === opt.days
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter filename or path..."
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-[12px] text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      </div>

      {/* Results table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3">File</th>
                <th className="px-3 py-2.5">Category</th>
                <th className="px-3 py-2.5 text-right">Size</th>
                <th className="hidden px-3 py-2.5 text-right sm:table-cell">Last Modified</th>
                <th className="py-2.5 pl-3 pr-4 text-right">Cleanup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {results.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    No files match those size and age thresholds.
                  </td>
                </tr>
              ) : (
                results.slice(0, 120).map((node) => {
                  const isQueued = queuedIds.has(node.id);
                  return (
                    <tr
                      key={node.id}
                      className={`h-[44px] transition-colors ${
                        isQueued
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="max-w-[400px] py-2 pl-4 pr-3">
                        <button
                          type="button"
                          onClick={() => onInspectFolder(node.parentId ?? volume.rootId)}
                          className="block max-w-full truncate font-medium text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400 text-left"
                        >
                          {node.name}
                        </button>
                        <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {node.path}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[12px] text-slate-600 dark:text-slate-300">
                        {CATEGORY_META[node.category].shortLabel}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatBytes(node.size)}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums sm:table-cell">
                        {formatDateShort(node.lastModified)} · {formatRelativeAge(node.lastModified)}
                      </td>
                      <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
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
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
