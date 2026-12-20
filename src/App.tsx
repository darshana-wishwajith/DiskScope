import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Folder,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Layers,
  Loader2,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  CATEGORY_META,
  type DeleteMode,
  type FileCategory,
  type RealDriveInfo,
  type ScanProgress,
  type ScanVolume,
  type TrashEntry,
  type VisualizerLayout,
  type WorkspaceTab,
} from './engine/types';
import {
  applyDeletionToVolume,
  getAncestors,
  getCategoryBreakdown,
  restoreSnapshotToVolume,
} from './engine/arenaTree';
import { resolveCleanupQueue } from './engine/cleanup';
import {
  executeServerCleanup,
  fetchRealDrives,
  restoreServerTrash,
  scanLiveServerPath,
} from './engine/liveScanner';
import {
  scanFromFileList,
  scanWithDirectoryPicker,
  supportsDirectoryPicker,
} from './engine/localScanner';
import {
  formatBytes,
  formatCount,
  formatDuration,
  formatPercent,
} from './engine/format';
import { TreemapView } from './components/TreemapView';
import { SunburstView } from './components/SunburstView';
import { FileListTable } from './components/FileListTable';
import { SmartCleanView } from './components/SmartCleanView';
import { DuplicatesView } from './components/DuplicatesView';
import { LargeStaleView } from './components/LargeStaleView';
import { GuardrailsView } from './components/GuardrailsView';
import { CleanupDrawer } from './components/CleanupDrawer';

interface ToastMessage {
  id: number;
  text: string;
  undoEntryId?: string;
}

const THEME_STORAGE_KEY = 'diskscope:theme';

function getInitialDark(): boolean {
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('dark');
  }
  return false;
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(getInitialDark);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('analyzer');
  const [visualizerLayout, setVisualizerLayout] = useState<VisualizerLayout>('dual');

  // Real-time host drives & active scanned volume (NO dummy/simulated initial data)
  const [drives, setDrives] = useState<RealDriveInfo[]>([]);
  const [hostname, setHostname] = useState<string>('');
  const [drivesLoading, setDrivesLoading] = useState(true);
  const [volume, setVolume] = useState<ScanVolume | null>(null);
  const [scanning, setScanning] = useState(true);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [customPath, setCustomPath] = useState('');

  // Drill-down & filter state
  const [folderId, setFolderId] = useState<number>(0);
  const [hoveredNodeId, setHoveredNodeId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<FileCategory | 'all'>('all');

  // Cleanup Queue & Trash Undo Log
  const [queuedIds, setQueuedIds] = useState<Set<number>>(() => new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [trashHistory, setTrashHistory] = useState<TrashEntry[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  // Apply dual theme class to <html> and persist
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [isDark]);

  const showToast = useCallback((text: string, undoEntryId?: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, undoEntryId });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, undoEntryId ? 6500 : 3400);
  }, []);

  const startLiveScan = useCallback(
    async (targetPath: string) => {
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;

      setMobileNavOpen(false);
      setScanning(true);
      setScanError(null);
      setHoveredNodeId(null);
      setScanProgress({
        phase: 'enumerating',
        percent: 4,
        filesScanned: 0,
        foldersScanned: 1,
        bytesScanned: 0,
        filesPerSecond: 0,
        currentPath: targetPath,
        elapsedMs: 0,
      });

      try {
        const next = await scanLiveServerPath(
          targetPath,
          (p) => setScanProgress(p),
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setVolume(next);
        setFolderId(next.rootId);
        setQueuedIds(new Set());
        setTrashHistory([]);
        setSearchQuery('');
        setCategoryFilter('all');
        setCustomPath(next.mountPath);
        showToast(
          `Scanned ${formatCount(next.scanStats.filesScanned)} real files in ${formatDuration(next.scanStats.durationMs)}`,
        );
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setScanError((err as Error).message || 'Unable to scan the requested path.');
      } finally {
        if (!controller.signal.aborted) {
          setScanning(false);
          setScanProgress(null);
        }
      }
    },
    [showToast],
  );

  // Initial real-time boot: fetch mounted drives and auto-scan default live directory
  const initializeLiveSession = useCallback(async () => {
    setDrivesLoading(true);
    setScanning(true);
    setScanError(null);
    try {
      const data = await fetchRealDrives();
      setDrives(data.drives);
      setHostname(data.hostname);
      setDrivesLoading(false);
      if (data.defaultPath) {
        await startLiveScan(data.defaultPath);
      } else if (data.drives.length > 0) {
        await startLiveScan(data.drives[0].mountPath);
      } else {
        setScanning(false);
      }
    } catch (err) {
      setDrivesLoading(false);
      setScanning(false);
      setScanError(
        (err as Error).message ||
          'Live backend unavailable. Use "Scan Local Folder" to analyze files directly from your computer.',
      );
    }
  }, [startLiveScan]);

  useEffect(() => {
    void initializeLiveSession();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [initializeLiveSession]);

  // Derived data memoized over active real volume
  const breadcrumbs = useMemo(
    () => (volume ? getAncestors(volume.nodes, folderId) : []),
    [volume, folderId],
  );
  const currentFolder = volume
    ? volume.nodes.get(folderId) ?? volume.nodes.get(volume.rootId)
    : undefined;
  const canStepUp =
    currentFolder?.parentId !== null && currentFolder?.parentId !== undefined;

  const breakdown = useMemo(
    () => (volume ? getCategoryBreakdown(volume) : []),
    [volume],
  );

  const stats = useMemo(() => {
    let safeBytes = 0;
    let reviewBytes = 0;
    let protectedBytes = 0;
    for (const c of breakdown) {
      if (c.category === 'caches' || c.category === 'temp' || c.category === 'logs') {
        safeBytes += c.bytes;
      } else if (c.category === 'build' || c.category === 'installers') {
        reviewBytes += c.bytes;
      } else if (c.category === 'system') {
        protectedBytes += c.bytes;
      }
    }
    return { safeBytes, reviewBytes, protectedBytes };
  }, [breakdown]);

  const cleanupResolution = useMemo(
    () =>
      volume
        ? resolveCleanupQueue(volume, queuedIds)
        : {
            effectiveIds: [],
            shadowedIds: [],
            rejectedProtectedIds: [],
            totalReclaimBytes: 0,
            totalFilesAffected: 0,
            safeBytes: 0,
            cautionBytes: 0,
            keepBytes: 0,
          },
    [volume, queuedIds],
  );

  // Keyboard navigation: Escape / Backspace steps up one folder
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (drawerOpen) {
        if (e.key === 'Escape') setDrawerOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (activeTab === 'analyzer' && currentFolder?.parentId !== null && currentFolder?.parentId !== undefined) {
          e.preventDefault();
          setFolderId(currentFolder.parentId);
          setHoveredNodeId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, currentFolder, drawerOpen]);

  const handleScanLocalFolder = async () => {
    setMobileNavOpen(false);
    if (supportsDirectoryPicker()) {
      try {
        scanAbortRef.current?.abort();
        setScanning(true);
        setScanError(null);
        const next = await scanWithDirectoryPicker((p) => setScanProgress(p));
        setVolume(next);
        setFolderId(next.rootId);
        setQueuedIds(new Set());
        setTrashHistory([]);
        setSearchQuery('');
        setCategoryFilter('all');
        setActiveTab('analyzer');
        showToast(
          `Scanned "${next.label}" (${formatCount(next.scanStats.filesScanned)} files in ${formatDuration(next.scanStats.durationMs)})`,
        );
        return;
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === 'AbortError') {
          setScanning(false);
          setScanProgress(null);
          return;
        }
        setScanning(false);
        setScanProgress(null);
        fileInputRef.current?.click();
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleFileListSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    scanAbortRef.current?.abort();
    setScanning(true);
    setScanError(null);
    try {
      const next = await scanFromFileList(fileList, (p) => setScanProgress(p));
      setVolume(next);
      setFolderId(next.rootId);
      setQueuedIds(new Set());
      setTrashHistory([]);
      setSearchQuery('');
      setCategoryFilter('all');
      setActiveTab('analyzer');
      showToast(
        `Scanned "${next.label}" (${formatCount(next.scanStats.filesScanned)} files in ${formatDuration(next.scanStats.durationMs)})`,
      );
    } catch (err) {
      setScanError((err as Error).message || 'Failed to read selected folder.');
    } finally {
      setScanning(false);
      setScanProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleToggleQueue = (id: number) => {
    if (!volume) return;
    const node = volume.nodes.get(id);
    if (!node) return;
    if (node.isProtected || id === volume.rootId) {
      showToast(`Protected path blocked: ${node.protectedReason ?? 'System file'}`);
      return;
    }
    setQueuedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchQueue = (ids: number[], label: string) => {
    if (!volume) return;
    let added = 0;
    let blocked = 0;
    setQueuedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        const node = volume.nodes.get(id);
        if (!node) continue;
        if (node.isProtected) {
          blocked++;
          continue;
        }
        if (!next.has(id)) {
          next.add(id);
          added++;
        }
      }
      return next;
    });
    if (added > 0) {
      showToast(`Queued ${added} item${added === 1 ? '' : 's'} from ${label}`);
    } else if (blocked > 0) {
      showToast(`Blocked ${blocked} protected system path${blocked === 1 ? '' : 's'}`);
    } else {
      showToast('All matching items are already in the cleanup queue');
    }
  };

  const handleExecuteCleanup = async (mode: DeleteMode) => {
    if (!volume || cleanupResolution.effectiveIds.length === 0) return;

    const targetIds = cleanupResolution.effectiveIds;
    const targetPaths = targetIds
      .map((id) => volume.nodes.get(id)?.path)
      .filter((p): p is string => Boolean(p));

    if (volume.scanSource === 'server-live') {
      try {
        const res = await executeServerCleanup(targetPaths, mode);
        const removedSet = new Set(res.removed);
        const deletedNodeIds = targetIds.filter((id) => {
          const p = volume.nodes.get(id)?.path;
          return p && removedSet.has(p);
        });

        if (deletedNodeIds.length > 0) {
          const outcome = applyDeletionToVolume(volume, deletedNodeIds);
          const entryId = res.entryId ?? `local-${Date.now()}`;
          const entry: TrashEntry = {
            id: entryId,
            removedAt: Date.now(),
            mode,
            freedBytes: outcome.freedBytes,
            fileCount: outcome.removedFileCount,
            rootNodes: outcome.rootNodes,
            removedSnapshot: outcome.removedSnapshot,
            parentLinks: outcome.parentLinks,
          };
          setVolume(outcome.nextVolume);
          if (!outcome.nextVolume.nodes.has(folderId)) {
            setFolderId(outcome.nextVolume.rootId);
          }
          setTrashHistory((prev) => [entry, ...prev].slice(0, 12));
          showToast(
            `${mode === 'trash' ? 'Moved to Trash' : 'Deleted'} ${formatBytes(outcome.freedBytes)} (${res.removed.length} target${res.removed.length === 1 ? '' : 's'})`,
            mode === 'trash' && res.entryId ? res.entryId : undefined,
          );
        } else if (res.blocked.length > 0) {
          showToast(`Blocked: ${res.blocked[0].reason}`);
        } else if (res.errors.length > 0) {
          showToast(`Cleanup failed: ${res.errors[0].message}`);
        }
      } catch (err) {
        showToast((err as Error).message || 'Failed to execute cleanup.');
      } finally {
        setQueuedIds(new Set());
        setHoveredNodeId(null);
        setDrawerOpen(false);
      }
      return;
    }

    // Browser-sandboxed local folder: remove from active analysis view safely
    const outcome = applyDeletionToVolume(volume, targetIds);
    const entryId = `view-${Date.now()}`;
    setVolume(outcome.nextVolume);
    if (!outcome.nextVolume.nodes.has(folderId)) {
      setFolderId(outcome.nextVolume.rootId);
    }
    setTrashHistory((prev) =>
      [
        {
          id: entryId,
          removedAt: Date.now(),
          mode: 'trash' as DeleteMode,
          freedBytes: outcome.freedBytes,
          fileCount: outcome.removedFileCount,
          rootNodes: outcome.rootNodes,
          removedSnapshot: outcome.removedSnapshot,
          parentLinks: outcome.parentLinks,
        },
        ...prev,
      ].slice(0, 12),
    );
    setQueuedIds(new Set());
    setHoveredNodeId(null);
    setDrawerOpen(false);
    showToast(
      `Removed ${formatBytes(outcome.freedBytes)} from view (export script to delete locally)`,
      entryId,
    );
  };

  const handleRestoreEntry = async (entryId: string) => {
    if (!volume) return;
    const entry = trashHistory.find((e) => e.id === entryId);
    if (!entry) return;

    if (volume.scanSource === 'server-live') {
      try {
        await restoreServerTrash(entryId);
      } catch (err) {
        showToast((err as Error).message || 'Failed to restore files from Trash.');
        return;
      }
    }

    const restored = restoreSnapshotToVolume(
      volume,
      entry.removedSnapshot,
      entry.parentLinks,
    );
    setVolume(restored);
    setTrashHistory((prev) => prev.filter((e) => e.id !== entryId));
    showToast(`Restored ${formatBytes(entry.freedBytes)} (${formatCount(entry.fileCount)} files)`);
  };

  const handleInspectFolder = (targetFolderId: number) => {
    if (volume?.nodes.has(targetFolderId)) {
      setFolderId(targetFolderId);
      setActiveTab('analyzer');
      setHoveredNodeId(null);
    }
  };

  const navItems: Array<{ id: WorkspaceTab; label: string; icon: typeof LayoutGrid; meta?: string }> = [
    { id: 'analyzer', label: 'Analyzer', icon: LayoutGrid },
    {
      id: 'smart-clean',
      label: 'Smart Clean',
      icon: Sparkles,
      meta: volume ? formatBytes(stats.safeBytes) : undefined,
    },
    { id: 'duplicates', label: 'Duplicates', icon: Copy },
    { id: 'large-stale', label: 'Large & Stale', icon: SlidersHorizontal },
    { id: 'guardrails', label: 'Guardrails', icon: Shield },
  ];

  const capacityUsedRatio =
    volume && volume.totalCapacityBytes > 0
      ? Math.min(1, volume.usedBytes / volume.totalCapacityBytes)
      : 0;

  return (
    <div className="flex h-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#0B1120] dark:text-slate-100">
      {/* Hidden webkitdirectory fallback input for scanning user's own PC folders */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => handleFileListSelected(e.target.files)}
      />

      {/* Mobile sidebar backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/40 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Left Sidebar (260px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[260px] shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 dark:border-slate-800 dark:bg-[#111827] ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand */}
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white dark:bg-blue-500">
              <HardDrive className="h-4 w-4" />
            </div>
            <span className="font-display text-[16px] font-bold tracking-tight text-slate-900 whitespace-nowrap dark:text-slate-100">
              DiskScope
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="rounded-md p-1 text-slate-400 hover:text-slate-700 lg:hidden dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation + Real Drives */}
        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          <nav className="space-y-0.5" aria-label="Primary workspace navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!volume}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                    active
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.meta && (
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {item.meta}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Real Mounted Volumes & Directories */}
          <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-center justify-between px-2">
              <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400">
                Real Volumes
              </span>
              {hostname && (
                <span className="max-w-[115px] truncate font-mono text-[10px] text-slate-400 dark:text-slate-500">
                  {hostname}
                </span>
              )}
            </div>

            {drivesLoading ? (
              <div className="space-y-1.5 px-1">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-12 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800/60"
                  />
                ))}
              </div>
            ) : drives.length === 0 ? (
              <p className="px-2 text-[11px] text-slate-500 dark:text-slate-400">
                No host volumes returned. Choose a local folder below.
              </p>
            ) : (
              <div className="space-y-1.5">
                {drives.map((drive) => {
                  const isSelected = volume?.mountPath === drive.mountPath && volume?.scanSource === 'server-live';
                  return (
                    <button
                      key={drive.id}
                      type="button"
                      disabled={scanning}
                      onClick={() => startLiveScan(drive.mountPath)}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-60 ${
                        isSelected
                          ? 'border-blue-600/40 bg-blue-50/50 dark:border-blue-500/40 dark:bg-blue-950/30'
                          : 'border-transparent hover:bg-slate-100/80 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 min-w-0">
                          {drive.kind === 'mount' ? (
                            <HardDrive className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          ) : (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          )}
                          <span className="truncate text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                            {drive.label}
                          </span>
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {drive.totalCapacityBytes > 0
                          ? `${formatBytes(drive.usedBytes)} / ${formatBytes(drive.totalCapacityBytes)}`
                          : drive.mountPath}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Scan custom absolute host path */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (customPath.trim()) void startLiveScan(customPath.trim());
              }}
              className="mt-2 flex items-center gap-1"
            >
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder="Path (e.g. /tmp)"
                className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={scanning || !customPath.trim()}
                className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Scan
              </button>
            </form>

            {/* Browser local folder picker (scans user's own PC!) */}
            <button
              type="button"
              disabled={scanning}
              onClick={handleScanLocalFolder}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <FolderOpen className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>Scan Local Folder</span>
            </button>
          </div>
        </div>

        {/* Footer Summary + Standalone Electron PDF Download */}
        <div className="space-y-2 border-t border-slate-200 px-4 py-3 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
          {volume && (
            <div className="flex items-center justify-between font-mono tabular-nums">
              <span>{formatCount(volume.scanStats.filesScanned)} files</span>
              <span>{formatDuration(volume.scanStats.durationMs)}</span>
            </div>
          )}
          <a
            href="/DiskScope-Electron-Desktop-Guide.pdf"
            download="DiskScope-Electron-Desktop-Guide.pdf"
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>Electron Guide (PDF)</span>
          </a>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:px-6 dark:border-slate-800 dark:bg-[#111827]">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Menu className="h-4 w-4" />
            </button>

            {volume && activeTab === 'analyzer' ? (
              <div className="flex min-w-0 items-center gap-1 text-[13px]">
                <button
                  type="button"
                  disabled={!canStepUp}
                  onClick={() => {
                    if (currentFolder?.parentId !== null && currentFolder?.parentId !== undefined) {
                      setFolderId(currentFolder.parentId);
                    }
                  }}
                  aria-label="Up one folder"
                  className="mr-1 rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <div key={crumb.id} className="flex items-center gap-1 shrink-0">
                        {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-300 dark:text-slate-600" />}
                        <button
                          type="button"
                          onClick={() => setFolderId(crumb.id)}
                          className={`rounded px-1.5 py-0.5 text-[13px] whitespace-nowrap transition-colors ${
                            isLast
                              ? 'font-semibold text-slate-900 dark:text-slate-100'
                              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                          }`}
                        >
                          {idx === 0 ? volume.label : crumb.name}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="truncate font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                {volume ? navItems.find((n) => n.id === activeTab)?.label : 'Loading Real Storage Data'}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={scanning || !volume || volume.scanSource !== 'server-live'}
              onClick={() => {
                if (volume?.scanSource === 'server-live') void startLiveScan(volume.mountPath);
              }}
              title="Re-scan active path"
              aria-label="Re-scan active path"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              disabled={!volume}
              onClick={() => setDrawerOpen(true)}
              className="inline-flex h-8 items-center gap-2 rounded-lg bg-blue-600 px-3 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Queue</span>
              <span className="font-mono text-[11px] opacity-90 tabular-nums">
                {cleanupResolution.effectiveIds.length > 0
                  ? `${cleanupResolution.effectiveIds.length} · ${formatBytes(cleanupResolution.totalReclaimBytes)}`
                  : '0'}
              </span>
            </button>
          </div>
        </header>

        {/* Live Scan Progress Strip (when rescanning an already loaded volume) */}
        {volume && scanning && scanProgress && (
          <div className="shrink-0 border-b border-blue-200 bg-blue-50 px-4 py-2 text-[12px] text-blue-900 lg:px-6 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span className="font-medium capitalize">{scanProgress.phase}</span>
                <span aria-hidden="true" className="opacity-50">·</span>
                <span className="truncate font-mono text-[11px] opacity-80">{scanProgress.currentPath}</span>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums shrink-0">
                <span>{formatCount(scanProgress.filesScanned)} files</span>
                <span>{formatCount(scanProgress.filesPerSecond)} files/s</span>
                <span>{scanProgress.percent}%</span>
              </div>
            </div>
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-blue-200/70 dark:bg-blue-900/70">
              <div
                className="h-full rounded-full bg-blue-600 transition-all duration-150 dark:bg-blue-400"
                style={{ width: `${scanProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Scrollable Workspace Viewport */}
        <main className="flex-1 overflow-y-auto px-4 py-5 lg:px-6">
          <div className="mx-auto max-w-[1440px] space-y-5">
            {/* Initial Loading State — shown strictly until real data finishes loading */}
            {!volume && scanning && (
              <div className="flex min-h-[65vh] flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-[#111827]">
                <Loader2 className="h-8 w-8 animate-spin text-blue-600 dark:text-blue-400" />
                <h1 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Scanning real storage allocation...
                </h1>
                <p className="mt-1 max-w-md truncate font-mono text-[12px] text-slate-500 dark:text-slate-400">
                  {scanProgress?.currentPath ?? 'Reading mounted drives and directory entries'}
                </p>

                <div className="mt-6 w-full max-w-md">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all duration-150 dark:bg-blue-500"
                      style={{ width: `${Math.max(4, scanProgress?.percent ?? 4)}%` }}
                    />
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-[12px] text-slate-600 dark:text-slate-300 tabular-nums">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatCount(scanProgress?.filesScanned ?? 0)}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">files</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatBytes(scanProgress?.bytesScanned ?? 0)}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">scanned</div>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatCount(scanProgress?.filesPerSecond ?? 0)}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">files/s</div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Real Error State (never falls back to dummy data) */}
            {!volume && !scanning && scanError && (
              <div className="flex min-h-[55vh] flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-[#111827]">
                <AlertCircle className="h-8 w-8 text-red-600 dark:text-red-400" />
                <h1 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Unable to load live disk data
                </h1>
                <p className="mt-1.5 max-w-md text-[13px] text-slate-600 dark:text-slate-400">
                  {scanError}
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void initializeLiveSession()}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Retry Live Scan</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleScanLocalFolder}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-[13px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    <FolderOpen className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Scan Local Folder</span>
                  </button>
                </div>
              </div>
            )}

            {/* Empty Loaded State */}
            {!volume && !scanning && !scanError && (
              <div className="flex min-h-[55vh] flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-[#111827]">
                <FolderOpen className="h-8 w-8 text-slate-400" />
                <h1 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Select a real volume or folder to scan
                </h1>
                <p className="mt-1 max-w-md text-[13px] text-slate-500 dark:text-slate-400">
                  Pick any mounted drive from the sidebar or scan a local folder directly from your computer.
                </p>
                <button
                  type="button"
                  onClick={handleScanLocalFolder}
                  className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>Scan Local Folder</span>
                </button>
              </div>
            )}

            {/* Real-Time Error Banner when rescanning while keeping previous real data */}
            {volume && scanError && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/80 px-4 py-2.5 text-[12px] text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                <span>{scanError}</span>
                <button
                  type="button"
                  onClick={() => setScanError(null)}
                  className="text-red-600 hover:text-red-900 dark:text-red-400"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Truncation Notice for massive mounts */}
            {volume?.scanStats.truncated && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-4 py-2 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                Deep scan stopped at the {formatCount(volume.scanStats.peakNodesInMemory)}-entry safety cap to keep the interface responsive. Drill into or scan a specific subfolder path for exact sub-directory totals.
              </div>
            )}

            {/* Populated Real-Data Workspace */}
            {volume && activeTab === 'analyzer' && (
              <>
                <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
                  <div className="grid grid-cols-2 divide-x divide-y divide-slate-200 md:grid-cols-4 md:divide-y-0 dark:divide-slate-800">
                    <div className="p-4">
                      <div className="text-[12px] text-slate-500 dark:text-slate-400">Scanned Bytes</div>
                      <div className="mt-1 font-mono text-xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatBytes(volume.usedBytes)}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {volume.scanSource === 'server-live' && volume.totalCapacityBytes > 0
                          ? `of ${formatBytes(volume.totalCapacityBytes)} (${formatPercent(capacityUsedRatio)})`
                          : `${formatCount(volume.scanStats.filesScanned)} real files`}
                      </div>
                    </div>

                    <div className="p-4">
                      <div className="text-[12px] text-slate-500 dark:text-slate-400">Safe to Clean</div>
                      <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatBytes(stats.safeBytes)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Caches · Temp · Logs
                      </div>
                    </div>

                    <div className="p-4">
                      <div className="text-[12px] text-slate-500 dark:text-slate-400">Reviewable</div>
                      <div className="mt-1 font-mono text-xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                        {formatBytes(stats.reviewBytes)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Build outputs · Installers
                      </div>
                    </div>

                    <div className="p-4">
                      <div className="text-[12px] text-slate-500 dark:text-slate-400">Protected System</div>
                      <div className="mt-1 font-mono text-xl font-semibold text-red-700 dark:text-red-400 tabular-nums">
                        {formatBytes(stats.protectedBytes)}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatDuration(volume.scanStats.durationMs)} · {formatCount(volume.scanStats.filesPerSecond)} files/s
                      </div>
                    </div>
                  </div>

                  {/* Proportional category bar */}
                  <div className="border-t border-slate-200 px-4 py-3 dark:border-slate-800">
                    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      {breakdown.map((cat) => (
                        <button
                          key={cat.category}
                          type="button"
                          title={`${cat.label}: ${formatBytes(cat.bytes)} (${formatPercent(cat.percentOfUsed)})`}
                          onClick={() =>
                            setCategoryFilter((prev) =>
                              prev === cat.category ? 'all' : cat.category,
                            )
                          }
                          className="h-full transition-opacity hover:opacity-80"
                          style={{
                            width: `${Math.max(0.5, cat.percentOfUsed * 100)}%`,
                            backgroundColor: isDark ? cat.colorDark : cat.colorLight,
                          }}
                        />
                      ))}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                      {breakdown.slice(0, 7).map((cat) => (
                        <button
                          key={cat.category}
                          type="button"
                          onClick={() =>
                            setCategoryFilter((prev) =>
                              prev === cat.category ? 'all' : cat.category,
                            )
                          }
                          className={`inline-flex items-center gap-1.5 transition-opacity ${
                            categoryFilter !== 'all' && categoryFilter !== cat.category
                              ? 'opacity-40 hover:opacity-80'
                              : 'opacity-100'
                          }`}
                        >
                          <span
                            className="h-2 w-2 rounded-sm shrink-0"
                            style={{ backgroundColor: isDark ? cat.colorDark : cat.colorLight }}
                          />
                          <span className="text-slate-600 dark:text-slate-300">{cat.label}</span>
                          <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatBytes(cat.bytes)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                {/* Visualization Toolbar + Dual / Single Visuals */}
                <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-[13px]">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {currentFolder?.id === volume.rootId ? volume.label : currentFolder?.name}
                      </span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                      <span className="font-mono text-[12px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatBytes(currentFolder?.size ?? 0)} · {formatCount(currentFolder?.fileCount ?? 0)} files
                      </span>
                    </div>

                    <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
                      {(
                        [
                          { id: 'dual', label: 'Dual View' },
                          { id: 'treemap', label: 'Treemap' },
                          { id: 'sunburst', label: 'Sunburst' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setVisualizerLayout(opt.id)}
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                            visualizerLayout === opt.id
                              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          {opt.id === 'dual' && <Layers className="h-3.5 w-3.5" />}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {visualizerLayout === 'dual' && (
                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                      <div className="xl:col-span-8">
                        <TreemapView
                          volume={volume}
                          folderId={folderId}
                          isDark={isDark}
                          hoveredNodeId={hoveredNodeId}
                          queuedIds={queuedIds}
                          onHover={setHoveredNodeId}
                          onOpenFolder={(id) => {
                            setFolderId(id);
                            setHoveredNodeId(null);
                          }}
                          onToggleQueue={handleToggleQueue}
                          height={336}
                        />
                      </div>
                      <div className="flex items-center justify-center xl:col-span-4">
                        <SunburstView
                          volume={volume}
                          folderId={folderId}
                          isDark={isDark}
                          hoveredNodeId={hoveredNodeId}
                          queuedIds={queuedIds}
                          onHover={setHoveredNodeId}
                          onOpenFolder={(id) => {
                            setFolderId(id);
                            setHoveredNodeId(null);
                          }}
                          onStepUp={() => {
                            if (currentFolder?.parentId !== null && currentFolder?.parentId !== undefined) {
                              setFolderId(currentFolder.parentId);
                            }
                          }}
                          onToggleQueue={handleToggleQueue}
                          size={320}
                        />
                      </div>
                    </div>
                  )}

                  {visualizerLayout === 'treemap' && (
                    <TreemapView
                      volume={volume}
                      folderId={folderId}
                      isDark={isDark}
                      hoveredNodeId={hoveredNodeId}
                      queuedIds={queuedIds}
                      onHover={setHoveredNodeId}
                      onOpenFolder={(id) => {
                        setFolderId(id);
                        setHoveredNodeId(null);
                      }}
                      onToggleQueue={handleToggleQueue}
                      height={410}
                    />
                  )}

                  {visualizerLayout === 'sunburst' && (
                    <div className="flex justify-center">
                      <div className="w-full max-w-[460px]">
                        <SunburstView
                          volume={volume}
                          folderId={folderId}
                          isDark={isDark}
                          hoveredNodeId={hoveredNodeId}
                          queuedIds={queuedIds}
                          onHover={setHoveredNodeId}
                          onOpenFolder={(id) => {
                            setFolderId(id);
                            setHoveredNodeId(null);
                          }}
                          onStepUp={() => {
                            if (currentFolder?.parentId !== null && currentFolder?.parentId !== undefined) {
                              setFolderId(currentFolder.parentId);
                            }
                          }}
                          onToggleQueue={handleToggleQueue}
                          size={380}
                        />
                      </div>
                    </div>
                  )}
                </section>

                {/* Synchronized Drill-Down File List */}
                <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-slate-900 dark:text-slate-100">
                      <span>Directory Contents</span>
                      {categoryFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setCategoryFilter('all')}
                          className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                        >
                          <span>{CATEGORY_META[categoryFilter].shortLabel}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search current folder..."
                        className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-[12px] text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  <FileListTable
                    volume={volume}
                    folderId={folderId}
                    searchQuery={searchQuery}
                    categoryFilter={categoryFilter}
                    hoveredNodeId={hoveredNodeId}
                    queuedIds={queuedIds}
                    onHover={setHoveredNodeId}
                    onOpenFolder={(id) => {
                      setFolderId(id);
                      setHoveredNodeId(null);
                    }}
                    onToggleQueue={handleToggleQueue}
                    onResetFilters={() => {
                      setSearchQuery('');
                      setCategoryFilter('all');
                    }}
                  />
                </section>
              </>
            )}

            {volume && activeTab === 'smart-clean' && (
              <SmartCleanView
                volume={volume}
                queuedIds={queuedIds}
                onToggleQueue={handleToggleQueue}
                onBatchQueue={handleBatchQueue}
                onInspectFolder={handleInspectFolder}
              />
            )}

            {volume && activeTab === 'duplicates' && (
              <DuplicatesView
                volume={volume}
                queuedIds={queuedIds}
                onToggleQueue={handleToggleQueue}
                onBatchQueue={handleBatchQueue}
                onInspectFolder={handleInspectFolder}
              />
            )}

            {volume && activeTab === 'large-stale' && (
              <LargeStaleView
                volume={volume}
                queuedIds={queuedIds}
                onToggleQueue={handleToggleQueue}
                onInspectFolder={handleInspectFolder}
              />
            )}

            {volume && activeTab === 'guardrails' && <GuardrailsView volume={volume} />}
          </div>
        </main>
      </div>

      {/* Cleanup Queue Slide-Over Drawer */}
      {volume && (
        <CleanupDrawer
          open={drawerOpen}
          volume={volume}
          resolution={cleanupResolution}
          trashHistory={trashHistory}
          onClose={() => setDrawerOpen(false)}
          onRemoveFromQueue={(id) =>
            setQueuedIds((prev) => {
              const next = new Set(prev);
              next.delete(id);
              return next;
            })
          }
          onClearQueue={() => setQueuedIds(new Set())}
          onExecuteCleanup={(mode) => void handleExecuteCleanup(mode)}
          onRestoreEntry={(id) => void handleRestoreEntry(id)}
        />
      )}

      {/* Toast Notification with Optional Undo */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-[13px] text-slate-900 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          <span>{toast.text}</span>
          {toast.undoEntryId && (
            <button
              type="button"
              onClick={() => {
                void handleRestoreEntry(toast.undoEntryId!);
                setToast(null);
              }}
              className="font-semibold text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
