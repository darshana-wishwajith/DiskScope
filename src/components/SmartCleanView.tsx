import { useMemo, useState } from 'react';
import { Check, Folder, File as FileIcon, Plus, ShieldCheck } from 'lucide-react';
import {
  CATEGORY_META,
  type ArenaNode,
  type FileCategory,
  type ScanVolume,
} from '../engine/types';
import { formatBytes, formatCount, formatRelativeAge } from '../engine/format';

const JUNK_CATEGORIES: FileCategory[] = ['caches', 'temp', 'logs', 'build', 'installers'];

interface SmartCleanViewProps {
  volume: ScanVolume;
  queuedIds: Set<number>;
  onToggleQueue: (id: number) => void;
  onBatchQueue: (ids: number[], label: string) => void;
  onInspectFolder: (folderId: number) => void;
}

export function SmartCleanView({
  volume,
  queuedIds,
  onToggleQueue,
  onBatchQueue,
  onInspectFolder,
}: SmartCleanViewProps) {
  const [activeCat, setActiveCat] = useState<FileCategory | 'all'>('all');

  const bucketed = useMemo(() => {
    const map = new Map<FileCategory, { items: ArenaNode[]; totalBytes: number; fileCount: number }>();
    for (const c of JUNK_CATEGORIES) {
      map.set(c, { items: [], totalBytes: 0, fileCount: 0 });
    }

    // Collect highest non-protected junk nodes (avoid listing every file inside node_modules separately).
    const junkDirSet = new Set<number>();
    for (const id of volume.nodeIds) {
      const node = volume.nodes.get(id);
      if (!node || node.isProtected || !node.junkKind) continue;
      if (node.isDir && (node.category === 'build' || node.category === 'caches' || node.category === 'temp' || node.category === 'logs')) {
        // Check if any ancestor is already a junk dir
        let ancestorIsJunk = false;
        let p = node.parentId;
        while (p !== null) {
          const pn = volume.nodes.get(p);
          if (pn && !pn.isProtected && pn.junkKind) {
            ancestorIsJunk = true;
            break;
          }
          p = pn?.parentId ?? null;
        }
        if (!ancestorIsJunk) {
          junkDirSet.add(id);
          const entry = map.get(node.category);
          if (entry) {
            entry.items.push(node);
            entry.totalBytes += node.size;
            entry.fileCount += node.fileCount;
          }
        }
      }
    }

    for (const id of volume.nodeIds) {
      const node = volume.nodes.get(id);
      if (!node || node.isDir || node.isProtected || !node.junkKind) continue;
      // Skip if covered by a top-level junk directory
      let covered = false;
      let p = node.parentId;
      while (p !== null) {
        if (junkDirSet.has(p)) {
          covered = true;
          break;
        }
        p = volume.nodes.get(p)?.parentId ?? null;
      }
      if (covered) continue;

      const entry = map.get(node.category);
      if (entry) {
        entry.items.push(node);
        entry.totalBytes += node.size;
        entry.fileCount += 1;
      }
    }

    for (const entry of map.values()) {
      entry.items.sort((a, b) => b.size - a.size);
    }

    return map;
  }, [volume]);

  const safeIds = useMemo(() => {
    const ids: number[] = [];
    for (const cat of ['caches', 'temp', 'logs'] as FileCategory[]) {
      const entry = bucketed.get(cat);
      if (!entry) continue;
      for (const item of entry.items) {
        if (!item.isProtected) ids.push(item.id);
      }
    }
    return ids;
  }, [bucketed]);

  const safeBytes = useMemo(() => {
    let sum = 0;
    for (const cat of ['caches', 'temp', 'logs'] as FileCategory[]) {
      sum += bucketed.get(cat)?.totalBytes ?? 0;
    }
    return sum;
  }, [bucketed]);

  const visibleItems = useMemo(() => {
    const list: ArenaNode[] = [];
    for (const cat of JUNK_CATEGORIES) {
      if (activeCat !== 'all' && activeCat !== cat) continue;
      const entry = bucketed.get(cat);
      if (entry) list.push(...entry.items);
    }
    return list.sort((a, b) => b.size - a.size);
  }, [bucketed, activeCat]);

  return (
    <div className="space-y-5">
      {/* Header action bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#111827]">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Smart Cleanup Categories
          </h2>
          <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
            Automatically grouped caches, temporary scratch data, logs, regenerable build folders, and installers.
          </p>
        </div>
        <button
          type="button"
          disabled={safeIds.length === 0}
          onClick={() => onBatchQueue(safeIds, 'all safe caches, temp, and logs')}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
        >
          <ShieldCheck className="h-4 w-4" />
          <span>Queue All Safe ({formatBytes(safeBytes)})</span>
        </button>
      </div>

      {/* Category summary strip (single-elevation hairline grid) */}
      <div className="grid grid-cols-1 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-5 dark:divide-slate-800 dark:border-slate-800 dark:bg-[#111827]">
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
                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-slate-600 dark:text-slate-300">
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
              <div className="mt-2 font-mono text-xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatBytes(entry.totalBytes)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {entry.items.length} group{entry.items.length === 1 ? '' : 's'} · {formatCount(entry.fileCount)} files
              </div>
            </button>
          );
        })}
      </div>

      {/* Items table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2 text-[13px] font-medium text-slate-900 dark:text-slate-100">
            <span>{activeCat === 'all' ? 'All Detected Junk Groups' : CATEGORY_META[activeCat].label}</span>
            <span className="font-mono text-[12px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
              {visibleItems.length} items
            </span>
          </div>
          {activeCat !== 'all' && (
            <button
              type="button"
              onClick={() => setActiveCat('all')}
              className="text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Show all categories
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3">Location</th>
                <th className="px-3 py-2.5">Category</th>
                <th className="px-3 py-2.5 text-right">Size</th>
                <th className="hidden px-3 py-2.5 text-right sm:table-cell">Files</th>
                <th className="hidden px-3 py-2.5 text-right md:table-cell">Modified</th>
                <th className="py-2.5 pl-3 pr-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {visibleItems.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    No cleanup items remain in this category.
                  </td>
                </tr>
              ) : (
                visibleItems.map((item) => {
                  const isQueued = queuedIds.has(item.id);
                  const meta = CATEGORY_META[item.category];
                  return (
                    <tr
                      key={item.id}
                      className={`h-[44px] transition-colors ${
                        isQueued
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="max-w-[380px] py-2 pl-4 pr-3">
                        <div className="flex items-center gap-2 min-w-0">
                          {item.isDir ? (
                            <Folder className="h-4 w-4 shrink-0" style={{ color: meta.colorLight }} />
                          ) : (
                            <FileIcon className="h-4 w-4 shrink-0 text-slate-400" />
                          )}
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() =>
                                onInspectFolder(item.isDir ? item.id : item.parentId ?? volume.rootId)
                              }
                              className="block max-w-full truncate font-medium text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400 text-left"
                            >
                              {item.name}
                            </button>
                            <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {item.path}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[12px] text-slate-600 dark:text-slate-300">
                        <span>{meta.shortLabel}</span>
                        <span aria-hidden="true" className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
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
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatBytes(item.size)}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums sm:table-cell">
                        {formatCount(item.fileCount)}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-right font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums md:table-cell">
                        {formatRelativeAge(item.lastModified)}
                      </td>
                      <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => onToggleQueue(item.id)}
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
