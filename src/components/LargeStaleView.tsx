import { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  List,
  Minus,
  Search,
} from 'lucide-react';
import { CATEGORY_META, type ArenaNode, type ScanVolume } from '../engine/types';
import {
  filterLargeAndStaleFiles,
  getCleanupReason,
  groupNodesByParentDir,
} from '../engine/cleanup';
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
  onBatchQueue: (ids: number[], label: string) => void;
  onBatchUnqueue: (ids: number[]) => void;
  onInspectFolder: (folderId: number) => void;
}

const SIZE_OPTIONS = [
  { label: '> 10 MB', bytes: 10 * MB },
  { label: '> 100 MB', bytes: 100 * MB },
  { label: '> 500 MB', bytes: 500 * MB },
  { label: '> 1 GB', bytes: 1 * GB },
  { label: '> 5 GB', bytes: 5 * GB },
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
  onBatchQueue,
  onBatchUnqueue,
  onInspectFolder,
}: LargeStaleViewProps) {
  const [minSizeBytes, setMinSizeBytes] = useState(100 * MB);
  const [minAgeDays, setMinAgeDays] = useState(0);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'separate' | 'folder'>('separate');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const lastClickedRef = useRef<number | null>(null);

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

  const capped = useMemo(() => results.slice(0, 200), [results]);
  const folderGroups = useMemo(
    () => groupNodesByParentDir(volume, capped),
    [volume, capped],
  );

  const totalBytes = useMemo(
    () => results.reduce((sum, n) => sum + n.size, 0),
    [results],
  );

  const visibleSelectableIds = useMemo(
    () => capped.filter((n) => !n.isProtected).map((n) => n.id),
    [capped],
  );
  const selectedVisibleIds = useMemo(
    () => visibleSelectableIds.filter((id) => queuedIds.has(id)),
    [visibleSelectableIds, queuedIds],
  );
  const allVisibleSelected =
    visibleSelectableIds.length > 0 &&
    selectedVisibleIds.length === visibleSelectableIds.length;
  const someVisibleSelected = selectedVisibleIds.length > 0 && !allVisibleSelected;

  const safeVisibleIds = useMemo(
    () => capped.filter((n) => !n.isProtected && n.safety === 'safe').map((n) => n.id),
    [capped],
  );

  const handleRowClick = (
    node: ArenaNode,
    idx: number,
    list: ArenaNode[],
    shiftKey: boolean,
  ) => {
    if (node.isProtected) return;
    if (shiftKey && lastClickedRef.current !== null) {
      const start = Math.min(lastClickedRef.current, idx);
      const end = Math.max(lastClickedRef.current, idx);
      const willQueue = !queuedIds.has(node.id);
      const ids: number[] = [];
      for (let i = start; i <= end; i++) {
        if (list[i] && !list[i].isProtected) ids.push(list[i].id);
      }
      if (willQueue) onBatchQueue(ids, `${ids.length} large files`);
      else onBatchUnqueue(ids);
    } else {
      onToggleQueue(node.id);
    }
    lastClickedRef.current = idx;
  };

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderRow = (node: ArenaNode, idx: number, list: ArenaNode[]) => {
    const isQueued = queuedIds.has(node.id);
    return (
      <tr
        key={node.id}
        className={`h-[44px] transition-colors ${
          isQueued
            ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
            : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
        }`}
      >
        <td className="w-10 py-2 pl-4 pr-1">
          <button
            type="button"
            role="checkbox"
            aria-checked={isQueued}
            aria-label={`Select ${node.name}`}
            onClick={(e) => handleRowClick(node, idx, list, e.shiftKey)}
            className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${
              isQueued
                ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
            }`}
          >
            {isQueued && <Check className="h-3 w-3 stroke-[2.5]" />}
          </button>
        </td>
        <td className="max-w-[400px] py-2 pl-2 pr-3">
          <button
            type="button"
            onClick={() => onInspectFolder(node.parentId ?? volume.rootId)}
            className="block max-w-full truncate font-medium text-zinc-900 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400 text-left"
          >
            {node.name}
          </button>
          <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            {node.path}
          </div>
        </td>
        <td
          className="whitespace-nowrap px-3 py-2 text-[12px] text-zinc-600 dark:text-zinc-300"
          title={getCleanupReason(node)}
        >
          <span>{CATEGORY_META[node.category].shortLabel}</span>
          {node.safety === 'safe' && (
            <>
              <span aria-hidden="true" className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
              <span className="text-emerald-700 dark:text-emerald-400">Safe</span>
            </>
          )}
          {node.safety === 'caution' && (
            <>
              <span aria-hidden="true" className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
              <span className="text-amber-700 dark:text-amber-400">Review</span>
            </>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
          {formatBytes(node.size)}
        </td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums sm:table-cell">
          {formatDateShort(node.lastModified)} · {formatRelativeAge(node.lastModified)}
        </td>
        <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
          <button
            type="button"
            onClick={(e) => handleRowClick(node, idx, list, e.shiftKey)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              isQueued
                ? 'bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500'
                : 'border border-zinc-200 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
            }`}
          >
            {isQueued ? 'Queued' : 'Queue'}
          </button>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Large &amp; Stale File Explorer
            </h2>
            <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">
              Review large or forgotten files individually or grouped by folder. Protected OS paths are excluded automatically.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {formatBytes(totalBytes)}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {formatCount(results.length)} matching file{results.length === 1 ? '' : 's'}
            </div>
          </div>
        </div>

        {/* Filter bar */}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <div className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800/80">
            {SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.bytes}
                type="button"
                onClick={() => setMinSizeBytes(opt.bytes)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  minSizeBytes === opt.bytes
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800/80">
            {AGE_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setMinAgeDays(opt.days)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  minAgeDays === opt.days
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -tranzinc-y-1/2 text-zinc-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter filename or path..."
              className="w-full rounded-lg border border-zinc-200 bg-white py-1.5 pl-8 pr-3 text-[12px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
        </div>
      </div>

      {/* Results panel */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-800">
            <button
              type="button"
              onClick={() => setViewMode('separate')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'separate'
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>Separate</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('folder')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'folder'
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <Folder className="h-3.5 w-3.5" />
              <span>By Folder</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {safeVisibleIds.length > 0 && (
              <button
                type="button"
                onClick={() => onBatchQueue(safeVisibleIds, 'safe large files')}
                className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
              >
                Select Safe ({safeVisibleIds.length})
              </button>
            )}
            {visibleSelectableIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (allVisibleSelected) onBatchUnqueue(visibleSelectableIds);
                  else onBatchQueue(visibleSelectableIds, 'matching large & stale files');
                }}
                className="rounded-md border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {allVisibleSelected ? 'Unselect all' : `Select all shown (${visibleSelectableIds.length})`}
              </button>
            )}
          </div>
        </div>

        {capped.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
            No files match those size and age thresholds.
          </div>
        ) : viewMode === 'folder' ? (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {folderGroups.map((group) => {
              const key = `lg:${group.dirPath}`;
              const isCollapsed = collapsed.has(key);
              const selectedCount = group.selectableIds.filter((id) => queuedIds.has(id)).length;
              const allSelected =
                group.selectableIds.length > 0 && selectedCount === group.selectableIds.length;
              const someSelected = selectedCount > 0 && !allSelected;

              return (
                <div key={key}>
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-50/70 px-4 py-2.5 dark:bg-zinc-900/60">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                        aria-label={`Select all files in ${group.dirName}`}
                        onClick={() => {
                          if (allSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, group.dirName);
                        }}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          allSelected || someSelected
                            ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                            : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
                        }`}
                      >
                        {allSelected ? (
                          <Check className="h-3 w-3 stroke-[2.5]" />
                        ) : someSelected ? (
                          <Minus className="h-3 w-3 stroke-[2.5]" />
                        ) : null}
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleCollapse(key)}
                        className="flex min-w-0 items-center gap-1.5 text-left"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                        )}
                        <Folder className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                        <span className="font-semibold text-[13px] text-zinc-900 dark:text-zinc-100">
                          {group.dirName}
                        </span>
                        <span className="hidden truncate font-mono text-[11px] text-zinc-500 sm:inline dark:text-zinc-400">
                          {group.dirPath}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] text-zinc-600 dark:text-zinc-300 tabular-nums">
                        {formatBytes(group.totalBytes)} · {group.items.length} file{group.items.length === 1 ? '' : 's'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (allSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, group.dirName);
                        }}
                        className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        {allSelected ? 'Unselect folder' : 'Select folder'}
                      </button>
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[13px]">
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {group.items.map((node, idx) => renderRow(node, idx, group.items))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50/70 text-[12px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                  <th className="w-10 py-2.5 pl-4 pr-1">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={allVisibleSelected ? true : someVisibleSelected ? 'mixed' : false}
                      aria-label="Select all visible files"
                      onClick={() => {
                        if (allVisibleSelected) onBatchUnqueue(visibleSelectableIds);
                        else onBatchQueue(visibleSelectableIds, 'visible large & stale files');
                      }}
                      className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${
                        allVisibleSelected || someVisibleSelected
                          ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                          : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
                      }`}
                    >
                      {allVisibleSelected ? (
                        <Check className="h-3 w-3 stroke-[2.5]" />
                      ) : someVisibleSelected ? (
                        <Minus className="h-3 w-3 stroke-[2.5]" />
                      ) : null}
                    </button>
                  </th>
                  <th className="py-2.5 pl-2 pr-3">File</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5 text-right">Size</th>
                  <th className="hidden px-3 py-2.5 text-right sm:table-cell">Last Modified</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">Cleanup</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {capped.map((node, idx) => renderRow(node, idx, capped))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
