import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder,
  Layers,
  List,
  Lock,
  Minus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  CATEGORY_META,
  type ArenaNode,
  type FileCategory,
  type ScanVolume,
} from '../engine/types';
import {
  collectDirectoryCandidates,
  getCleanupReason,
  groupNodesBySafety,
  selectSafeInDirectory,
  type SafetyFilter,
} from '../engine/cleanup';
import {
  formatBytes,
  formatCount,
  formatPercent,
  formatRelativeAge,
} from '../engine/format';

type SortKey = 'name' | 'size' | 'share' | 'files' | 'modified' | 'category';
type ViewMode = 'separate' | 'grouped';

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
  onBatchQueue: (ids: number[], label: string) => void;
  onBatchUnqueue: (ids: number[]) => void;
  onOpenDrawer: () => void;
  onResetFilters: () => void;
  onInspectNode?: (node: ArenaNode) => void;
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
  onBatchQueue,
  onBatchUnqueue,
  onOpenDrawer,
  onResetFilters,
  onInspectNode,
}: FileListTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('size');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [viewMode, setViewMode] = useState<ViewMode>('separate');
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [safetyFilter, setSafetyFilter] = useState<SafetyFilter>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const lastClickedIndexRef = useRef<number | null>(null);

  useEffect(() => {
    lastClickedIndexRef.current = null;
  }, [folderId, viewMode, includeSubfolders, safetyFilter, categoryFilter, searchQuery]);

  const folder = volume.nodes.get(folderId);
  const folderSize = folder?.size ?? 0;

  // Compute safe-to-clean targets anywhere inside the current folder subtree for 1-click selection
  const safeSubtree = useMemo(() => {
    const ids = selectSafeInDirectory(volume, folderId, {
      recursive: true,
      includeReview: false,
    });
    let bytes = 0;
    for (const id of ids) {
      bytes += volume.nodes.get(id)?.size ?? 0;
    }
    return { ids, bytes };
  }, [volume, folderId]);

  const reviewSubtree = useMemo(() => {
    const allSafeAndReview = selectSafeInDirectory(volume, folderId, {
      recursive: true,
      includeReview: true,
    });
    const safeSet = new Set(safeSubtree.ids);
    const ids = allSafeAndReview.filter((id) => !safeSet.has(id));
    let bytes = 0;
    for (const id of ids) {
      bytes += volume.nodes.get(id)?.size ?? 0;
    }
    return { ids, bytes };
  }, [volume, folderId, safeSubtree.ids]);

  const { items: rawRows, totalMatched, truncated } = useMemo(() => {
    return collectDirectoryCandidates(volume, folderId, {
      recursive: includeSubfolders,
      expandMode: viewMode === 'grouped' ? 'smart' : includeSubfolders ? 'files' : 'smart',
      safetyFilter,
      categoryFilter,
      searchQuery,
      maxItems: 500,
    });
  }, [volume, folderId, includeSubfolders, viewMode, safetyFilter, categoryFilter, searchQuery]);

  const rows = useMemo(() => {
    const list = [...rawRows];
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
  }, [rawRows, sortKey, sortDir]);

  const groups = useMemo(() => groupNodesBySafety(rows), [rows]);

  const selectableVisibleIds = useMemo(
    () => rows.filter((n) => !n.isProtected && n.id !== volume.rootId).map((n) => n.id),
    [rows, volume.rootId],
  );

  const selectedVisibleIds = useMemo(
    () => selectableVisibleIds.filter((id) => queuedIds.has(id)),
    [selectableVisibleIds, queuedIds],
  );

  const selectedVisibleBytes = useMemo(
    () => selectedVisibleIds.reduce((sum, id) => sum + (volume.nodes.get(id)?.size ?? 0), 0),
    [selectedVisibleIds, volume],
  );

  const allVisibleSelected =
    selectableVisibleIds.length > 0 &&
    selectedVisibleIds.length === selectableVisibleIds.length;
  const someVisibleSelected =
    selectedVisibleIds.length > 0 && !allVisibleSelected;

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

  const handleToggleAllVisible = () => {
    if (selectableVisibleIds.length === 0) return;
    if (allVisibleSelected) {
      onBatchUnqueue(selectableVisibleIds);
    } else {
      onBatchQueue(selectableVisibleIds, folder?.name ?? 'current folder');
    }
  };

  const handleRowSelectClick = (
    node: ArenaNode,
    index: number,
    list: ArenaNode[],
    shiftKey: boolean,
  ) => {
    if (node.isProtected || node.id === volume.rootId) return;

    if (shiftKey && lastClickedIndexRef.current !== null) {
      const start = Math.min(lastClickedIndexRef.current, index);
      const end = Math.max(lastClickedIndexRef.current, index);
      const targetQueued = !queuedIds.has(node.id);
      const rangeIds: number[] = [];
      for (let i = start; i <= end; i++) {
        const candidate = list[i];
        if (candidate && !candidate.isProtected && candidate.id !== volume.rootId) {
          rangeIds.push(candidate.id);
        }
      }
      if (targetQueued) {
        onBatchQueue(rangeIds, `${rangeIds.length} selected items`);
      } else {
        onBatchUnqueue(rangeIds);
      }
    } else {
      onToggleQueue(node.id);
    }
    lastClickedIndexRef.current = index;
  };

  const toggleGroupCollapse = (id: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hasFilters =
    searchQuery.trim() !== '' || categoryFilter !== 'all' || safetyFilter !== 'all';

  const renderRow = (node: ArenaNode, index: number, list: ArenaNode[], showPathHint: boolean) => {
    const share = folderSize > 0 ? node.size / folderSize : 0;
    const isHovered = hoveredNodeId === node.id;
    const isQueued = queuedIds.has(node.id);
    const meta = CATEGORY_META[node.category];

    return (
      <tr
        key={node.id}
        onMouseEnter={() => onHover(node.id)}
        onMouseLeave={() => onHover(null)}
        className={`h-[42px] transition-colors ${
          isHovered
            ? 'bg-blue-50/70 dark:bg-blue-950/30'
            : isQueued
              ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
              : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
        }`}
      >
        <td className="w-10 py-2 pl-4 pr-1">
          {node.isProtected ? (
            <Lock
              className="h-3.5 w-3.5 text-red-600/80 dark:text-red-400/80"
              aria-label={node.protectedReason ?? 'Protected system path'}
            />
          ) : (
            <button
              type="button"
              role="checkbox"
              aria-checked={isQueued}
              aria-label={`Select ${node.name}`}
              onClick={(e) => handleRowSelectClick(node, index, list, e.shiftKey)}
              className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${
                isQueued
                  ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                  : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
              }`}
            >
              {isQueued && <Check className="h-3 w-3 stroke-[2.5]" />}
            </button>
          )}
        </td>
        <td className="max-w-[320px] py-2 pl-2 pr-3">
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
              <div className="min-w-0">
                <span className="block truncate font-medium text-zinc-900 group-hover:text-blue-600 dark:text-zinc-100 dark:group-hover:text-blue-400">
                  {node.name}
                </span>
                {showPathHint && (
                  <span className="block truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                    {node.path}
                  </span>
                )}
              </div>
            </button>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <FileIcon className="h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
              <div className="min-w-0">
                <span className="block truncate text-zinc-800 dark:text-zinc-200">
                  {node.name}
                </span>
                {showPathHint && (
                  <span className="block truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                    {node.path}
                  </span>
                )}
              </div>
            </div>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
          {formatBytes(node.size)}
        </td>
        <td className="hidden px-3 py-2 sm:table-cell">
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(2, Math.min(100, share * 100))}%`,
                  backgroundColor: meta.colorLight,
                }}
              />
            </div>
            <span className="w-11 text-right font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {formatPercent(share)}
            </span>
          </div>
        </td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-[12px] text-zinc-600 dark:text-zinc-400 md:table-cell">
          <span className="inline-flex items-center gap-1.5" title={getCleanupReason(node)}>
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
        <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums lg:table-cell">
          {formatCount(node.fileCount)}
        </td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums xl:table-cell">
          {formatRelativeAge(node.lastModified)}
        </td>
        <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
          <div className="inline-flex items-center justify-end gap-1.5">
            {onInspectNode && (
              <button
                type="button"
                onClick={() => onInspectNode(node)}
                title="Inspect purpose, dependencies & deletion impact"
                aria-label={`Inspect ${node.name}`}
                className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:text-zinc-500 dark:hover:bg-blue-950/40 dark:hover:text-blue-400"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            )}
            {node.isProtected ? (
              <span
                title={node.protectedReason ?? 'Protected system path'}
                className="text-[11px] font-medium text-red-700 dark:text-red-400"
              >
                Locked
              </span>
            ) : (
              <button
                type="button"
                onClick={(e) => handleRowSelectClick(node, index, list, e.shiftKey)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isQueued
                    ? 'bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600'
                    : 'border border-zinc-200 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                {isQueued ? 'Queued' : 'Queue'}
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div>
      {/* Directory Review & Bulk Selection Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-200 bg-zinc-50/50 px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center gap-2">
          {/* Grouped vs Separate toggle */}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-200/70 p-0.5 dark:bg-zinc-800">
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
              onClick={() => setViewMode('grouped')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'grouped'
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Grouped</span>
            </button>
          </div>

          {/* Scope toggle: direct children vs full directory subtree */}
          <button
            type="button"
            onClick={() => setIncludeSubfolders((v) => !v)}
            className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              includeSubfolders
                ? 'border-blue-600/40 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-950/40 dark:text-blue-300'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
            }`}
          >
            {includeSubfolders ? 'Including subfolders' : 'This folder only'}
          </button>

          {/* Risk-tier quick filter */}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-200/70 p-0.5 dark:bg-zinc-800">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'safe', label: 'Safe' },
                { id: 'review', label: 'Review' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSafetyFilter(opt.id)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  safetyFilter === opt.id
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* One-click directory presets */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={safeSubtree.ids.length === 0}
            onClick={() =>
              onBatchQueue(
                safeSubtree.ids,
                `safe files in ${folder?.name ?? 'folder'}`,
              )
            }
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>
              Select Safe
              {safeSubtree.ids.length > 0 ? ` (${formatBytes(safeSubtree.bytes)})` : ''}
            </span>
          </button>

          {reviewSubtree.ids.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onBatchQueue(
                  reviewSubtree.ids,
                  `reviewable files in ${folder?.name ?? 'folder'}`,
                )
              }
              className="rounded-md border border-amber-300 bg-amber-50/70 px-2.5 py-1 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-100/80 whitespace-nowrap shrink-0 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/60"
            >
              Select Review ({formatBytes(reviewSubtree.bytes)})
            </button>
          )}
        </div>
      </div>

      {/* Inline selection feedback when items in this view are queued */}
      {selectedVisibleIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-blue-50/70 px-4 py-2 text-[12px] text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
          <div className="font-mono tabular-nums">
            {formatCount(selectedVisibleIds.length)} selected in view ·{' '}
            <strong>{formatBytes(selectedVisibleBytes)}</strong>
            <span className="ml-2 font-sans text-[11px] opacity-75 hidden sm:inline">
              Tip: Hold Shift and click to select a range
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onBatchUnqueue(selectedVisibleIds)}
              className="text-[11px] font-medium text-blue-700 hover:underline dark:text-blue-300 whitespace-nowrap"
            >
              Unselect view
            </button>
            <button
              type="button"
              onClick={onOpenDrawer}
              className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
            >
              Review &amp; Clean
            </button>
          </div>
        </div>
      )}

      {truncated && (
        <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
          Showing largest 500 of {formatCount(totalMatched)} matching entries in this directory. Switch to Grouped view or filter by Safe/Review to narrow down.
        </div>
      )}

      {/* Main Content: Grouped vs Separate */}
      {rows.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
          <p>No items match your current filter in this folder.</p>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSafetyFilter('all');
                onResetFilters();
              }}
              className="mt-2 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : viewMode === 'grouped' ? (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {groups.map((group) => {
            const isCollapsed = collapsedGroups.has(group.id);
            const selectedInGroup = group.selectableIds.filter((id) => queuedIds.has(id));
            const allGroupSelected =
              group.selectableIds.length > 0 &&
              selectedInGroup.length === group.selectableIds.length;
            const someGroupSelected =
              selectedInGroup.length > 0 && !allGroupSelected;
            const toneClass =
              group.safety === 'safe'
                ? 'text-emerald-700 dark:text-emerald-400'
                : group.safety === 'caution'
                  ? 'text-amber-700 dark:text-amber-400'
                  : group.safety === 'protected'
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-zinc-700 dark:text-zinc-300';

            return (
              <div key={group.id}>
                <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-50/70 px-4 py-2.5 dark:bg-zinc-900/60">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {group.safety !== 'protected' ? (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allGroupSelected ? true : someGroupSelected ? 'mixed' : false}
                        aria-label={`Select all ${group.label}`}
                        onClick={() => {
                          if (allGroupSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, group.label);
                        }}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          allGroupSelected || someGroupSelected
                            ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                            : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
                        }`}
                      >
                        {allGroupSelected ? (
                          <Check className="h-3 w-3 stroke-[2.5]" />
                        ) : someGroupSelected ? (
                          <Minus className="h-3 w-3 stroke-[2.5]" />
                        ) : null}
                      </button>
                    ) : (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-red-600/80 dark:text-red-400/80" />
                    )}

                    <button
                      type="button"
                      onClick={() => toggleGroupCollapse(group.id)}
                      className="flex min-w-0 items-center gap-1.5 text-left"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                      )}
                      <span className={`text-[13px] font-semibold ${toneClass}`}>
                        {group.label}
                      </span>
                      <span className="font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {group.items.length} item{group.items.length === 1 ? '' : 's'} ·{' '}
                        {formatBytes(group.totalBytes)}
                      </span>
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="hidden max-w-[300px] truncate text-[11px] text-zinc-500 lg:inline dark:text-zinc-400">
                      {group.description}
                    </span>
                    {group.safety !== 'protected' && (
                      <button
                        type="button"
                        onClick={() => {
                          if (allGroupSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, group.label);
                        }}
                        className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        {allGroupSelected
                          ? 'Unselect group'
                          : `Select group (${formatBytes(group.totalBytes)})`}
                      </button>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[13px]">
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                        {group.items.map((node, idx) =>
                          renderRow(node, idx, group.items, includeSubfolders),
                        )}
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
                    disabled={selectableVisibleIds.length === 0}
                    aria-checked={allVisibleSelected ? true : someVisibleSelected ? 'mixed' : false}
                    aria-label="Select all visible items"
                    onClick={handleToggleAllVisible}
                    className={`flex h-4 w-4 items-center justify-center rounded border transition-colors disabled:opacity-40 ${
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
                <th className="py-2.5 pl-2 pr-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('name')}
                    className="inline-flex items-center gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Name</span>
                    {renderSortIcon('name')}
                  </button>
                </th>
                <th className="px-3 py-2.5 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('size')}
                    className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Size</span>
                    {renderSortIcon('size')}
                  </button>
                </th>
                <th className="hidden w-40 px-3 py-2.5 sm:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('share')}
                    className="inline-flex items-center gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Share</span>
                    {renderSortIcon('share')}
                  </button>
                </th>
                <th className="hidden px-3 py-2.5 md:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('category')}
                    className="inline-flex items-center gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Category</span>
                    {renderSortIcon('category')}
                  </button>
                </th>
                <th className="hidden px-3 py-2.5 text-right lg:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('files')}
                    className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Items</span>
                    {renderSortIcon('files')}
                  </button>
                </th>
                <th className="hidden px-3 py-2.5 text-right xl:table-cell">
                  <button
                    type="button"
                    onClick={() => toggleSort('modified')}
                    className="inline-flex items-center justify-end gap-1 whitespace-nowrap hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <span>Modified</span>
                    {renderSortIcon('modified')}
                  </button>
                </th>
                <th className="w-24 py-2.5 pl-3 pr-4 text-right">
                  <span className="whitespace-nowrap">Cleanup</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {rows.map((node, idx) => renderRow(node, idx, rows, includeSubfolders))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
