import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  File as FileIcon,
  Folder,
  Lock,
  Plus,
} from 'lucide-react';
import {
  CATEGORY_META,
  type ArenaNode,
  type FileCategory,
  type ScanVolume,
} from '../engine/types';
import {
  formatBytes,
  formatCount,
  formatPercent,
  formatRelativeAge,
} from '../engine/format';

type SortKey = 'name' | 'size' | 'share' | 'files' | 'modified' | 'category';

interface FileListTableProps {
  volume: ScanVolume;
  folderId: number;
  searchQuery: string;
  categoryFilter: FileCategory | 'all';
  hoveredNodeId: number | null;
  queuedIds: Set<number>;
  onHover: (id: number | null) => void;
  onOpenFolder: (id: number) => void;
  onToggleQueue: (id: number) => void;
  onResetFilters: () => void;
}

export function FileListTable({
  volume,
  folderId,
  searchQuery,
  categoryFilter,
  hoveredNodeId,
  queuedIds,
  onHover,
  onOpenFolder,
  onToggleQueue,
  onResetFilters,
}: FileListTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('size');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const folder = volume.nodes.get(folderId);
  const folderSize = folder?.size ?? 0;

  const rows = useMemo(() => {
    if (!folder) return [];
    const q = searchQuery.trim().toLowerCase();
    const list: ArenaNode[] = [];
    for (const cid of folder.childrenIds) {
      const node = volume.nodes.get(cid);
      if (!node) continue;
      if (categoryFilter !== 'all' && node.category !== categoryFilter) continue;
      if (q && !node.name.toLowerCase().includes(q) && !node.path.toLowerCase().includes(q)) {
        continue;
      }
      list.push(node);
    }

    const mult = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      switch (sortKey) {
        case 'name':
          return a.name.localeCompare(b.name) * mult;
        case 'files':
          return (a.fileCount - b.fileCount) * mult;
        case 'modified':
          return (a.lastModified - b.lastModified) * mult;
        case 'category':
          return CATEGORY_META[a.category].label.localeCompare(CATEGORY_META[b.category].label) * mult;
        case 'share':
        case 'size':
        default:
          return (a.size - b.size) * mult;
      }
    });
    return list;
  }, [volume, folder, searchQuery, categoryFilter, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' || key === 'category' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="h-3 w-3 opacity-40" />;
    return sortDir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />;
  };

  const hasFilters = searchQuery.trim() !== '' || categoryFilter !== 'all';

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50/70 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
            <th className="py-2.5 pl-4 pr-3">
              <button
                type="button"
                onClick={() => toggleSort('name')}
                className="inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Name</span>
                {renderSortIcon('name')}
              </button>
            </th>
            <th className="px-3 py-2.5 text-right">
              <button
                type="button"
                onClick={() => toggleSort('size')}
                className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Size</span>
                {renderSortIcon('size')}
              </button>
            </th>
            <th className="hidden w-40 px-3 py-2.5 sm:table-cell">
              <button
                type="button"
                onClick={() => toggleSort('share')}
                className="inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Share</span>
                {renderSortIcon('share')}
              </button>
            </th>
            <th className="hidden px-3 py-2.5 md:table-cell">
              <button
                type="button"
                onClick={() => toggleSort('category')}
                className="inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Category</span>
                {renderSortIcon('category')}
              </button>
            </th>
            <th className="hidden px-3 py-2.5 text-right lg:table-cell">
              <button
                type="button"
                onClick={() => toggleSort('files')}
                className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Items</span>
                {renderSortIcon('files')}
              </button>
            </th>
            <th className="hidden px-3 py-2.5 text-right xl:table-cell">
              <button
                type="button"
                onClick={() => toggleSort('modified')}
                className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-slate-900 dark:hover:text-slate-100"
              >
                <span>Modified</span>
                {renderSortIcon('modified')}
              </button>
            </th>
            <th className="w-28 py-2.5 pl-3 pr-4 text-right">
              <span className="whitespace-nowrap">Cleanup</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                <p>No items match your current filter in this folder.</p>
                {hasFilters && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="mt-2 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    Reset filters
                  </button>
                )}
              </td>
            </tr>
          ) : (
            rows.map((node) => {
              const share = folderSize > 0 ? node.size / folderSize : 0;
              const isHovered = hoveredNodeId === node.id;
              const isQueued = queuedIds.has(node.id);
              const meta = CATEGORY_META[node.category];

              return (
                <tr
                  key={node.id}
                  onMouseEnter={() => onHover(node.id)}
                  onMouseLeave={() => onHover(null)}
                  className={`h-[40px] transition-colors ${
                    isHovered
                      ? 'bg-blue-50/70 dark:bg-blue-950/30'
                      : isQueued
                        ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <td className="max-w-[300px] py-2 pl-4 pr-3">
                    {node.isDir ? (
                      <button
                        type="button"
                        onClick={() => onOpenFolder(node.id)}
                        className="group flex w-full items-center gap-2 text-left min-w-0"
                      >
                        <Folder
                          className="h-4 w-4 shrink-0"
                          style={{ color: meta.colorLight }}
                        />
                        <span className="truncate font-medium text-slate-900 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                          {node.name}
                        </span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">
                        <FileIcon className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                        <span className="truncate text-slate-800 dark:text-slate-200">
                          {node.name}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatBytes(node.size)}
                  </td>
                  <td className="hidden px-3 py-2 sm:table-cell">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(2, Math.min(100, share * 100))}%`,
                            backgroundColor: meta.colorLight,
                          }}
                        />
                      </div>
                      <span className="w-11 text-right font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatPercent(share)}
                      </span>
                    </div>
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2 text-[12px] text-slate-600 dark:text-slate-400 md:table-cell">
                    <span className="inline-flex items-center gap-1.5">
                      <span>{meta.shortLabel}</span>
                      {node.safety === 'safe' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 dark:text-emerald-400">Safe</span>
                        </>
                      )}
                      {node.safety === 'caution' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-700 dark:text-amber-400">Review</span>
                        </>
                      )}
                    </span>
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums lg:table-cell">
                    {formatCount(node.fileCount)}
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums xl:table-cell">
                    {formatRelativeAge(node.lastModified)}
                  </td>
                  <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
                    {node.isProtected ? (
                      <span
                        title={node.protectedReason ?? 'Protected system path'}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700 dark:text-red-400"
                      >
                        <Lock className="h-3 w-3" />
                        <span>Locked</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onToggleQueue(node.id)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          isQueued
                            ? 'bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600'
                            : 'border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {isQueued ? (
                          <>
                            <Check className="h-3 w-3" />
                            <span>Queued</span>
                          </>
                        ) : (
                          <>
                            <Plus className="h-3 w-3" />
                            <span>Queue</span>
                          </>
                        )}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
