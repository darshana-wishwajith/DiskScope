import { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder,
  Layers,
  List,
  Minus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  CATEGORY_META,
  type ArenaNode,
  type FileCategory,
  type ScanVolume,
} from '../engine/types';
import {
  collectVolumeJunkTargets,
  getCleanupReason,
  groupNodesByCategory,
  groupNodesByParentDir,
  selectSmartCleanPreset,
} from '../engine/cleanup';
import { formatBytes, formatCount, formatRelativeAge } from '../engine/format';

const JUNK_CATEGORIES: FileCategory[] = ['caches', 'temp', 'logs', 'build', 'installers'];
type SmartViewMode = 'category' | 'folder' | 'separate';

interface SmartCleanViewProps {
  volume: ScanVolume;
  queuedIds: Set<number>;
  onToggleQueue: (id: number) => void;
  onBatchQueue: (ids: number[], label: string) => void;
  onBatchUnqueue: (ids: number[]) => void;
  onQuickCleanSafe: () => void;
  onInspectFolder: (folderId: number) => void;
}

export function SmartCleanView({
  volume,
  queuedIds,
  onToggleQueue,
  onBatchQueue,
  onBatchUnqueue,
  onQuickCleanSafe,
  onInspectFolder,
}: SmartCleanViewProps) {
  const [activeCat, setActiveCat] = useState<FileCategory | 'all'>('all');
  const [viewMode, setViewMode] = useState<SmartViewMode>('category');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const lastClickedRef = useRef<number | null>(null);

  const allTargets = useMemo(() => collectVolumeJunkTargets(volume), [volume]);

  const bucketed = useMemo(() => {
    const map = new Map<FileCategory, { items: ArenaNode[]; totalBytes: number; fileCount: number }>();
    for (const c of JUNK_CATEGORIES) {
      map.set(c, { items: [], totalBytes: 0, fileCount: 0 });
    }
    for (const node of allTargets) {
      const entry = map.get(node.category);
      if (entry) {
        entry.items.push(node);
        entry.totalBytes += node.size;
        entry.fileCount += node.isDir ? node.fileCount : 1;
      }
    }
    return map;
  }, [allTargets]);

  const presets = useMemo(() => {
    const safeIds = selectSmartCleanPreset(volume, 'safe');
    const buildIds = selectSmartCleanPreset(volume, 'build');
    const installerIds = selectSmartCleanPreset(volume, 'installers');
    const sumBytes = (ids: number[]) =>
      ids.reduce((acc, id) => acc + (volume.nodes.get(id)?.size ?? 0), 0);
    return {
      safe: { ids: safeIds, bytes: sumBytes(safeIds) },
      build: { ids: buildIds, bytes: sumBytes(buildIds) },
      installers: { ids: installerIds, bytes: sumBytes(installerIds) },
    };
  }, [volume]);

  const visibleItems = useMemo(() => {
    if (activeCat === 'all') return allTargets;
    return allTargets.filter((n) => n.category === activeCat);
  }, [allTargets, activeCat]);

  const categoryGroups = useMemo(() => groupNodesByCategory(visibleItems), [visibleItems]);
  const folderGroups = useMemo(
    () => groupNodesByParentDir(volume, visibleItems),
    [volume, visibleItems],
  );

  const visibleSelectableIds = useMemo(
    () => visibleItems.filter((n) => !n.isProtected).map((n) => n.id),
    [visibleItems],
  );
  const selectedVisibleIds = useMemo(
    () => visibleSelectableIds.filter((id) => queuedIds.has(id)),
    [visibleSelectableIds, queuedIds],
  );
  const allVisibleSelected =
    visibleSelectableIds.length > 0 &&
    selectedVisibleIds.length === visibleSelectableIds.length;
  const someVisibleSelected = selectedVisibleIds.length > 0 && !allVisibleSelected;

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleRowClick = (
    node: ArenaNode,
    index: number,
    list: ArenaNode[],
    shiftKey: boolean,
  ) => {
    if (node.isProtected) return;
    if (shiftKey && lastClickedRef.current !== null) {
      const start = Math.min(lastClickedRef.current, index);
      const end = Math.max(lastClickedRef.current, index);
      const willQueue = !queuedIds.has(node.id);
      const ids: number[] = [];
      for (let i = start; i <= end; i++) {
        if (list[i] && !list[i].isProtected) ids.push(list[i].id);
      }
      if (willQueue) onBatchQueue(ids, `${ids.length} items`);
      else onBatchUnqueue(ids);
    } else {
      onToggleQueue(node.id);
    }
    lastClickedRef.current = index;
  };

  const renderItemRow = (item: ArenaNode, idx: number, list: ArenaNode[]) => {
    const isQueued = queuedIds.has(item.id);
    const meta = CATEGORY_META[item.category];

    return (
      <tr
        key={item.id}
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
            aria-label={`Select ${item.name}`}
            onClick={(e) => handleRowClick(item, idx, list, e.shiftKey)}
            className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${
              isQueued
                ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                : 'border-zinc-300 bg-white hover:border-blue-500 dark:border-zinc-600 dark:bg-zinc-900'
            }`}
          >
            {isQueued && <Check className="h-3 w-3 stroke-[2.5]" />}
          </button>
        </td>
        <td className="max-w-[380px] py-2 pl-2 pr-3">
          <div className="flex items-center gap-2 min-w-0">
            {item.isDir ? (
              <Folder className="h-4 w-4 shrink-0" style={{ color: meta.colorLight }} />
            ) : (
              <FileIcon className="h-4 w-4 shrink-0 text-zinc-400" />
            )}
            <div className="min-w-0">
              <button
                type="button"
                onClick={() =>
                  onInspectFolder(item.isDir ? item.id : item.parentId ?? volume.rootId)
                }
                className="block max-w-full truncate font-medium text-zinc-900 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400 text-left"
              >
                {item.name}
              </button>
              <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {item.path}
              </div>
            </div>
          </div>
        </td>
        <td
          className="hidden whitespace-nowrap px-3 py-2 text-[12px] text-zinc-600 dark:text-zinc-300 sm:table-cell"
          title={getCleanupReason(item)}
        >
          <span>{meta.shortLabel}</span>
          <span aria-hidden="true" className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span
            className={
              item.safety === 'safe'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }
          >
            {item.safety === 'safe' ? 'Safe' : 'Review'}
          </span>
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
          {formatBytes(item.size)}
        </td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums md:table-cell">
          {formatCount(item.fileCount)}
        </td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums lg:table-cell">
          {formatRelativeAge(item.lastModified)}
        </td>
        <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
          <button
            type="button"
            onClick={(e) => handleRowClick(item, idx, list, e.shiftKey)}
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
      {/* Guided One-Click Preset Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Smart Cleanup
          </h2>
          <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">
            Select safe clutter in one click, or review items grouped by category, by folder, or separately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={presets.safe.ids.length === 0}
            onClick={() => onBatchQueue(presets.safe.ids, 'safe caches, temp, and logs')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <span>Select Safe ({formatBytes(presets.safe.bytes)})</span>
          </button>

          {presets.build.ids.length > 0 && (
            <button
              type="button"
              onClick={() => onBatchQueue(presets.build.ids, 'regenerable build folders')}
              className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-zinc-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              Select Build ({formatBytes(presets.build.bytes)})
            </button>
          )}

          <button
            type="button"
            disabled={presets.safe.ids.length === 0}
            onClick={onQuickCleanSafe}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-[12px] font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" />
            <span>Clean Safe Now ({formatBytes(presets.safe.bytes)})</span>
          </button>
        </div>
      </div>

      {/* Category Summary Filter Strip */}
      <div className="grid grid-cols-1 divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-5 dark:divide-zinc-800 dark:border-zinc-800 dark:bg-[#13161B]">
        {JUNK_CATEGORIES.map((cat) => {
          const meta = CATEGORY_META[cat];
          const entry = bucketed.get(cat) ?? { items: [], totalBytes: 0, fileCount: 0 };
          const isActive = activeCat === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setActiveCat((prev) => (prev === cat ? 'all' : cat))}
              className={`flex flex-col items-start p-4 text-left transition-colors ${
                isActive
                  ? 'bg-blue-50/70 dark:bg-blue-950/30'
                  : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-zinc-600 dark:text-zinc-300">
                  {meta.label}
                </span>
                <span
                  className={`text-[11px] font-medium ${
                    meta.defaultSafety === 'safe'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {meta.defaultSafety === 'safe' ? 'Safe' : 'Review'}
                </span>
              </div>
              <div className="mt-2 font-mono text-xl font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                {formatBytes(entry.totalBytes)}
              </div>
              <div className="mt-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                {entry.items.length} group{entry.items.length === 1 ? '' : 's'} · {formatCount(entry.fileCount)} files
              </div>
            </button>
          );
        })}
      </div>

      {/* Grouped vs Folder vs Separate Items Panel */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
              <span>{activeCat === 'all' ? 'All Cleanup Candidates' : CATEGORY_META[activeCat].label}</span>
              <span className="font-mono text-[12px] font-normal text-zinc-500 dark:text-zinc-400 tabular-nums">
                {visibleItems.length} item{visibleItems.length === 1 ? '' : 's'}
              </span>
            </div>
            {activeCat !== 'all' && (
              <button
                type="button"
                onClick={() => setActiveCat('all')}
                className="text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                Show all
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Review Mode Switch */}
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-800">
              {(
                [
                  { id: 'category', label: 'By Category', icon: Layers },
                  { id: 'folder', label: 'By Folder', icon: Folder },
                  { id: 'separate', label: 'Separate', icon: List },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setViewMode(opt.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      viewMode === opt.id
                        ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                        : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {visibleSelectableIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (allVisibleSelected) onBatchUnqueue(visibleSelectableIds);
                  else onBatchQueue(visibleSelectableIds, 'visible cleanup items');
                }}
                className="rounded-md border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {allVisibleSelected ? 'Unselect all' : 'Select all shown'}
              </button>
            )}
          </div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
            No unnecessary files detected in this category.
          </div>
        ) : viewMode === 'category' ? (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {categoryGroups.map((group) => {
              const meta = CATEGORY_META[group.category];
              const key = `cat:${group.category}`;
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
                        aria-label={`Select all ${meta.label}`}
                        onClick={() => {
                          if (allSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, meta.label);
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
                        <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                          {meta.label}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            group.safety === 'safe'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {group.safety === 'safe' ? 'Safe' : 'Review'}
                        </span>
                        <span className="font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                          · {formatBytes(group.totalBytes)} · {group.items.length} item{group.items.length === 1 ? '' : 's'}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="hidden max-w-[320px] truncate text-[11px] text-zinc-500 lg:inline dark:text-zinc-400">
                        {meta.description}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (allSelected) onBatchUnqueue(group.selectableIds);
                          else onBatchQueue(group.selectableIds, meta.label);
                        }}
                        className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        {allSelected ? 'Unselect group' : `Select group (${formatBytes(group.totalBytes)})`}
                      </button>
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[13px]">
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {group.items.map((item, idx) => renderItemRow(item, idx, group.items))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : viewMode === 'folder' ? (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {folderGroups.map((group) => {
              const key = `dir:${group.dirPath}`;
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
                        aria-label={`Select all cleanup items in ${group.dirName}`}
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
                        <div className="min-w-0">
                          <span className="font-semibold text-[13px] text-zinc-900 dark:text-zinc-100">
                            {group.dirName}
                          </span>
                          <span className="ml-2 hidden truncate font-mono text-[11px] text-zinc-500 sm:inline dark:text-zinc-400">
                            {group.dirPath}
                          </span>
                        </div>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] text-zinc-600 dark:text-zinc-300 tabular-nums">
                        {formatBytes(group.totalBytes)} · {group.items.length} item{group.items.length === 1 ? '' : 's'}
                      </span>
                      {group.safeIds.length > 0 && group.safeIds.length < group.selectableIds.length && (
                        <button
                          type="button"
                          onClick={() => onBatchQueue(group.safeIds, `safe items in ${group.dirName}`)}
                          className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
                        >
                          Safe only
                        </button>
                      )}
                      {group.dirId !== null && (
                        <button
                          type="button"
                          onClick={() => onInspectFolder(group.dirId!)}
                          className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          Open
                        </button>
                      )}
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[13px]">
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {group.items.map((item, idx) => renderItemRow(item, idx, group.items))}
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
                      aria-label="Select all visible cleanup items"
                      onClick={() => {
                        if (allVisibleSelected) onBatchUnqueue(visibleSelectableIds);
                        else onBatchQueue(visibleSelectableIds, 'all visible cleanup items');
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
                  <th className="py-2.5 pl-2 pr-3">Location</th>
                  <th className="hidden px-3 py-2.5 sm:table-cell">Category</th>
                  <th className="px-3 py-2.5 text-right">Size</th>
                  <th className="hidden px-3 py-2.5 text-right md:table-cell">Files</th>
                  <th className="hidden px-3 py-2.5 text-right lg:table-cell">Modified</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {visibleItems.map((item, idx) => renderItemRow(item, idx, visibleItems))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
