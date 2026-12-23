import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eraser,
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
  Settings,
  Shield,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  Usb,
  X,
} from 'lucide-react';
import {
  CATEGORY_META,
  type AiMode,
  type AppSettings,
  type AppUpdateState,
  type ArenaNode,
  type CleanupEngine,
  type CleanupItemLog,
  type CleanupJobState,
  type DeleteMode,
  type DevicesResponse,
  type FileCategory,
  type OperatingSystem,
  type ScanProgress,
  type ScanVolume,
  type StorageDeviceInfo,
  type TelemetryPacket,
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
import { resolveCleanupQueue, selectSmartCleanPreset } from './engine/cleanup';
import {
  fetchAppSettings,
  fetchStorageDevices,
  restoreServerTrash,
  scanLiveServerPath,
  streamServerCleanup,
  subscribeTelemetry,
  testAiConnection,
  updateAppSettings,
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
import { DevicesView } from './components/DevicesView';
import { CleanupDrawer } from './components/CleanupDrawer';
import { SettingsView } from './components/SettingsView';
import { FileInspectorDrawer } from './components/FileInspectorDrawer';
import { UpdateBanner } from './components/UpdateBanner';
import { ThroughputChart, type ThroughputPoint } from './components/TelemetryCharts';

interface ToastMessage {
  id: number;
  text: string;
  undoEntryId?: string;
}

const THEME_STORAGE_KEY = 'diskscope:theme';
const MAX_TELEMETRY_POINTS = 60;

function getInitialDark(): boolean {
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('dark');
  }
  return false;
}

function shortDeviceKind(dev: StorageDeviceInfo): string {
  switch (dev.kind) {
    case 'nvme':
      return 'NVMe';
    case 'ssd':
      return 'SSD';
    case 'hdd':
      return 'HDD';
    case 'external':
      return 'External';
    case 'virtual':
      return 'Host';
    default:
      return 'Disk';
  }
}

function normalizePathKey(rawPath: string, hostOs: OperatingSystem): string {
  let norm = rawPath.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (norm.length > 1 && norm.endsWith('/') && !/^[a-zA-Z]:\/$/.test(norm)) {
    norm = norm.slice(0, -1);
  }
  return hostOs === 'windows' ? norm.toLowerCase() : norm;
}

function normalizeScanInputPath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^[a-zA-Z]:$/.test(cleaned)) {
    cleaned = `${cleaned}\\`;
  }
  return cleaned;
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(getInitialDark);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('analyzer');
  const [visualizerLayout, setVisualizerLayout] = useState<VisualizerLayout>('dual');

  // Real-time hardware devices, logical drives, and live telemetry (zero dummy data)
  const [devicesData, setDevicesData] = useState<DevicesResponse | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<Set<string>>(() => new Set());
  const [telemetryHistory, setTelemetryHistory] = useState<ThroughputPoint[]>([]);
  const [deviceTelemetryHistory, setDeviceTelemetryHistory] = useState<Record<string, ThroughputPoint[]>>({});
  const [latestTelemetry, setLatestTelemetry] = useState<TelemetryPacket | null>(null);

  const [volume, setVolume] = useState<ScanVolume | null>(null);
  const [scanning, setScanning] = useState(true);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [customPath, setCustomPath] = useState('');

  // Drill-down navigation history & filter state
  const [folderId, setFolderId] = useState<number>(0);
  const [navHistory, setNavHistory] = useState<number[]>([0]);
  const [navIndex, setNavIndex] = useState<number>(0);
  const [copiedPath, setCopiedPath] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<FileCategory | 'all'>('all');

  // Cleanup Queue, Active Job & Trash Undo Log
  const [queuedIds, setQueuedIds] = useState<Set<number>>(() => new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cleanupJob, setCleanupJob] = useState<CleanupJobState | null>(null);
  const [trashHistory, setTrashHistory] = useState<TrashEntry[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Settings & AI / Offline File Inspector
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [inspectedNode, setInspectedNode] = useState<ArenaNode | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateState | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);

  useEffect(() => {
    const updater = window.diskscopeDesktop?.updater;
    if (!updater) return;
    let active = true;
    void updater
      .getState()
      .then((state) => {
        if (active && state) setAppUpdate(state);
      })
      .catch(() => {});
    const unsubscribe = updater.onStateChange((state) => {
      if (active && state) setAppUpdate(state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleCheckForUpdates = useCallback(() => {
    const updater = window.diskscopeDesktop?.updater;
    if (!updater) return;
    setDismissedUpdateVersion(null);
    void updater
      .checkForUpdates()
      .then((state) => {
        if (state) setAppUpdate(state);
      })
      .catch(() => {});
  }, []);

  const handleDownloadUpdate = useCallback(() => {
    const updater = window.diskscopeDesktop?.updater;
    if (!updater) return;
    void updater
      .downloadUpdate()
      .then((state) => {
        if (state) setAppUpdate(state);
      })
      .catch(() => {});
  }, []);

  const handleInstallUpdate = useCallback(() => {
    const updater = window.diskscopeDesktop?.updater;
    if (!updater) return;
    void updater.installUpdate().catch(() => {});
  }, []);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const stopScanRef = useRef<AbortController | null>(null);

  // Sync dual theme class to <html>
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

  // Load persisted AI / safety settings from local backend on mount
  const reloadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const next = await fetchAppSettings();
      setAppSettings(next);
    } catch {
      // Fall back to safe defaults when running without live backend
      setAppSettings({
        aiMode: 'auto',
        hasApiKey: false,
        keySource: 'none',
        maskedKey: null,
        lastTestedOk: null,
        lastTestedAt: null,
        safetyStrictMode: true,
        blockHighRiskByDefault: true,
        model: 'gemini-helium',
      });
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadSettings();
  }, [reloadSettings]);

  // Subscribe to real-time read/write throughput & temperature telemetry stream
  useEffect(() => {
    const unsubscribe = subscribeTelemetry((packet) => {
      setLatestTelemetry(packet);
      const firstTemp =
        packet.devices.find((d) => d.temperatureC !== null)?.temperatureC ?? null;
      setTelemetryHistory((prev) => {
        const next: ThroughputPoint[] = [
          ...prev,
          {
            timestamp: packet.timestamp,
            readBps: packet.totalReadBytesPerSec,
            writeBps: packet.totalWriteBytesPerSec,
            tempC: firstTemp,
          },
        ];
        return next.length > MAX_TELEMETRY_POINTS
          ? next.slice(next.length - MAX_TELEMETRY_POINTS)
          : next;
      });
      if (packet.devices.length > 0) {
        setDeviceTelemetryHistory((prev) => {
          const updated: Record<string, ThroughputPoint[]> = { ...prev };
          for (const d of packet.devices) {
            const list = updated[d.deviceId] ?? [];
            const nextList: ThroughputPoint[] = [
              ...list,
              {
                timestamp: packet.timestamp,
                readBps: d.readBytesPerSec,
                writeBps: d.writeBytesPerSec,
                tempC: d.temperatureC,
              },
            ];
            updated[d.deviceId] =
              nextList.length > MAX_TELEMETRY_POINTS
                ? nextList.slice(nextList.length - MAX_TELEMETRY_POINTS)
                : nextList;
          }
          return updated;
        });
      }
    });
    return () => unsubscribe();
  }, []);

  const showToast = useCallback((text: string, undoEntryId?: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, undoEntryId });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, undoEntryId ? 6500 : 3400);
  }, []);

  const refreshDevices = useCallback(
    async (force = false, silentError = false) => {
      setDevicesLoading(true);
      setDevicesError(null);
      try {
        const data = await fetchStorageDevices(force);
        setDevicesData(data);
        setDevicesError(null);
        setExpandedDeviceIds((prev) => {
          if (prev.size > 0) return prev;
          // Auto-expand first physical storage device so logical drives are immediately visible
          const next = new Set<string>();
          if (data.devices[0]) next.add(data.devices[0].id);
          return next;
        });
        return data;
      } catch (err) {
        const msg = (err as Error).message || 'Unable to detect storage devices.';
        setDevicesError(msg);
        if (!silentError) {
          showToast(msg);
        }
        throw err;
      } finally {
        setDevicesLoading(false);
      }
    },
    [showToast],
  );

  const stopActiveScan = useCallback(() => {
    if (stopScanRef.current && !stopScanRef.current.signal.aborted) {
      stopScanRef.current.abort();
      return;
    }
    // Fallback for local picker / before live stream exists
    scanAbortRef.current?.abort();
    setScanning(false);
    setScanProgress(null);
  }, []);

  const startLiveScan = useCallback(
    async (targetPath: string) => {
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      const stopController = new AbortController();
      scanAbortRef.current = controller;
      stopScanRef.current = stopController;

      setMobileNavOpen(false);
      setScanning(true);
      setScanError(null);
      setHoveredNodeId(null);
      setQueuedIds(new Set());
      setTrashHistory([]);
      setSearchQuery('');
      setCategoryFilter('all');
      setCustomPath(targetPath);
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

      let receivedFirstBatch = false;

      try {
        const next = await scanLiveServerPath(
          targetPath,
          (p) => {
            startTransition(() => setScanProgress(p));
          },
          controller.signal,
          {
            stopSignal: stopController.signal,
            onBatch: (partial) => {
              if (controller.signal.aborted) return;
              startTransition(() => {
                setVolume(partial);
                if (!receivedFirstBatch) {
                  receivedFirstBatch = true;
                  setFolderId(partial.rootId);
                  setNavHistory([partial.rootId]);
                  setNavIndex(0);
                } else {
                  setFolderId((curr) => (partial.nodes.has(curr) ? curr : partial.rootId));
                }
              });
            },
          },
        );
        if (controller.signal.aborted) return;
        setVolume(next);
        setFolderId((curr) => {
          const valid = receivedFirstBatch && next.nodes.has(curr);
          if (!valid) {
            setNavHistory([next.rootId]);
            setNavIndex(0);
            return next.rootId;
          }
          return curr;
        });
        setCustomPath(next.mountPath);
        if (next.scanStats.engineLabel.includes('stopped early')) {
          showToast(
            `Stopped at ${formatCount(next.scanStats.filesScanned)} files (${formatBytes(next.usedBytes)}) — ready to clean`,
          );
        } else {
          showToast(
            `Scanned ${formatCount(next.scanStats.filesScanned)} files in ${formatDuration(next.scanStats.durationMs)}`,
          );
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setScanError((err as Error).message || 'Unable to scan the requested path.');
      } finally {
        if (stopScanRef.current === stopController) {
          stopScanRef.current = null;
        }
        if (!controller.signal.aborted) {
          setScanning(false);
          setScanProgress(null);
        }
      }
    },
    [showToast],
  );

  // Initial real-time boot: auto-detect storage devices + logical drives and scan default directory
  const initializeLiveSession = useCallback(async () => {
    setScanning(true);
    setScanError(null);
    try {
      let data: DevicesResponse;
      try {
        data = await refreshDevices(false, true);
      } catch {
        // One brief retry covers a live dev server finishing restart right as the tab loads
        await new Promise((r) => window.setTimeout(r, 600));
        data = await refreshDevices(false, true);
      }
      const firstPath =
        data.defaultPath ||
        data.devices[0]?.logicalDrives[0]?.mountPath ||
        data.quickDirs[0]?.mountPath;
      if (firstPath) {
        await startLiveScan(firstPath);
      } else {
        setScanning(false);
      }
    } catch (err) {
      setScanning(false);
      setScanError(
        (err as Error).message ||
          'Live backend unavailable. Use "Scan Local Folder" to analyze files directly from your computer.',
      );
    }
  }, [refreshDevices, startLiveScan]);

  useEffect(() => {
    void initializeLiveSession();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [initializeLiveSession]);

  const toggleDeviceExpand = (id: string) => {
    setExpandedDeviceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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

  const navigateToFolder = useCallback(
    (targetId: number) => {
      if (!volume || !volume.nodes.has(targetId) || targetId === folderId) return;
      setFolderId(targetId);
      setHoveredNodeId(null);
      setNavHistory((prev) => {
        const sliced = prev.slice(0, navIndex + 1);
        if (sliced[sliced.length - 1] === targetId) return sliced;
        return [...sliced, targetId];
      });
      setNavIndex((prev) => prev + 1);
    },
    [volume, folderId, navIndex],
  );

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navHistory.length - 1;

  const handleGoBack = useCallback(() => {
    if (!volume || navIndex <= 0) return;
    let idx = navIndex - 1;
    while (idx >= 0 && !volume.nodes.has(navHistory[idx])) {
      idx--;
    }
    if (idx >= 0) {
      setNavIndex(idx);
      setFolderId(navHistory[idx]);
      setHoveredNodeId(null);
    }
  }, [volume, navHistory, navIndex]);

  const handleGoForward = useCallback(() => {
    if (!volume || navIndex >= navHistory.length - 1) return;
    let idx = navIndex + 1;
    while (idx < navHistory.length && !volume.nodes.has(navHistory[idx])) {
      idx++;
    }
    if (idx < navHistory.length) {
      setNavIndex(idx);
      setFolderId(navHistory[idx]);
      setHoveredNodeId(null);
    }
  }, [volume, navHistory, navIndex]);

  const handleCopyCurrentPath = useCallback(async () => {
    const text = currentFolder?.path ?? volume?.mountPath;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPath(true);
      showToast('Copied current directory path');
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      showToast('Unable to copy path to clipboard');
    }
  }, [currentFolder, volume, showToast]);

  // Keyboard navigation: Alt+Left Back, Alt+Right Forward, Escape / Backspace Up
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (drawerOpen) {
        if (e.key === 'Escape') setDrawerOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (activeTab !== 'analyzer') return;
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleGoBack();
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleGoForward();
        return;
      }
      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (
          currentFolder?.parentId !== null &&
          currentFolder?.parentId !== undefined
        ) {
          e.preventDefault();
          navigateToFolder(currentFolder.parentId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, currentFolder, drawerOpen, handleGoBack, handleGoForward, navigateToFolder]);

  const handleScanLocalFolder = async () => {
    setMobileNavOpen(false);
    // In Electron desktop mode, use the native OS folder dialog so real absolute paths,
    // streaming low-resource scanning, AI/Offline inspection, and Recycle Bin cleanup all work.
    if (window.diskscopeDesktop?.isElectron && typeof window.diskscopeDesktop.pickFolder === 'function') {
      try {
        const pickedPath = await window.diskscopeDesktop.pickFolder();
        if (!pickedPath) return;
        const normalized = normalizeScanInputPath(pickedPath);
        if (!normalized) return;
        setCustomPath(normalized);
        setActiveTab('analyzer');
        await startLiveScan(normalized);
        return;
      } catch (err) {
        setScanError((err as Error).message || 'Could not open native folder picker.');
        return;
      }
    }
    if (supportsDirectoryPicker()) {
      try {
        scanAbortRef.current?.abort();
        setScanning(true);
        setScanError(null);
        const next = await scanWithDirectoryPicker((p) => setScanProgress(p));
        setVolume(next);
        setFolderId(next.rootId);
        setNavHistory([next.rootId]);
        setNavIndex(0);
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
      setNavHistory([next.rootId]);
      setNavIndex(0);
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

  const handleBatchUnqueue = (ids: number[]) => {
    if (ids.length === 0) return;
    setQueuedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  const handleQuickCleanSafe = () => {
    if (!volume) return;
    const safeIds = selectSmartCleanPreset(volume, 'safe');
    if (safeIds.length === 0) {
      showToast('No safe cache, temporary, or log files detected.');
      return;
    }
    setQueuedIds((prev) => {
      const next = new Set(prev);
      for (const id of safeIds) next.add(id);
      return next;
    });
    setDrawerOpen(true);
  };

  const handleExecuteCleanup = async (mode: DeleteMode, allowHighRisk = false) => {
    if (!volume || cleanupResolution.effectiveIds.length === 0) return;

    const targetIds = cleanupResolution.effectiveIds;
    const targetNodes = targetIds
      .map((id) => volume.nodes.get(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));
    if (targetNodes.length === 0) return;

    const totalBytes = targetNodes.reduce((sum, n) => sum + n.size, 0);
    const startTime = performance.now();
    const initialEngine: CleanupEngine =
      volume.scanSource !== 'server-live'
        ? 'view-only'
        : mode === 'permanent'
          ? 'permanent'
          : 'session-trash';

    setDrawerOpen(true);
    setHoveredNodeId(null);
    setCleanupJob({
      phase: 'cleaning',
      mode,
      engine: initialEngine,
      totalTargets: targetNodes.length,
      totalBytes,
      processedTargets: 0,
      freedBytes: 0,
      removedCount: 0,
      blockedCount: 0,
      errorCount: 0,
      currentPath: targetNodes[0]?.path ?? '',
      currentName: targetNodes[0]?.name ?? '',
      recentItems: [],
      entryId: null,
      elapsedMs: 0,
    });

    if (volume.scanSource === 'server-live') {
      const items = targetNodes.map((n) => ({
        path: n.path,
        bytes: n.size,
        name: n.name,
      }));
      const startedAtMs = Date.now();
      let liveEngine: CleanupEngine = initialEngine;
      const streamedLogs: CleanupItemLog[] = [];

      try {
        const res = await streamServerCleanup(items, mode, {
          allowHighRisk,
          onStart: (ev) => {
            liveEngine = ev.engine;
            setCleanupJob((prev) =>
              prev
                ? {
                    ...prev,
                    engine: ev.engine,
                    totalTargets: ev.totalTargets,
                    totalBytes: ev.totalBytes || totalBytes,
                  }
                : prev,
            );
          },
          onItem: (ev) => {
            const logEntry: CleanupItemLog = {
              path: ev.path,
              name: ev.name,
              bytes: ev.bytes,
              status: ev.status,
              detail: ev.detail,
              at: Date.now(),
            };
            streamedLogs.unshift(logEntry);
            if (streamedLogs.length > 80) streamedLogs.length = 80;
            setCleanupJob((prev) =>
              prev
                ? {
                    ...prev,
                    processedTargets: ev.processedTargets,
                    totalTargets: ev.totalTargets,
                    freedBytes: ev.freedBytes,
                    removedCount: ev.removedCount,
                    blockedCount: ev.blockedCount,
                    errorCount: ev.errorCount,
                    currentPath: ev.path,
                    currentName: ev.name,
                    recentItems: [...streamedLogs],
                  }
                : prev,
            );
          },
        });

        const finalEngine: CleanupEngine = res.engine ?? liveEngine;
        const removedKeys = new Set<string>();
        for (const p of res.removed ?? []) removedKeys.add(normalizePathKey(p, volume.os));
        for (const p of res.requestedRemoved ?? []) removedKeys.add(normalizePathKey(p, volume.os));

        const deletedNodeIds = targetNodes
          .filter((n) => removedKeys.has(normalizePathKey(n.path, volume.os)))
          .map((n) => n.id);
        const deletedIdSet = new Set(deletedNodeIds);

        let effectiveFreedBytes = res.freedBytes ?? 0;

        if (deletedNodeIds.length > 0) {
          const outcome = applyDeletionToVolume(volume, deletedNodeIds);
          effectiveFreedBytes = Math.max(outcome.freedBytes, res.freedBytes ?? 0);
          const entryId = res.entryId ?? `clean-${Date.now()}`;
          const entry: TrashEntry = {
            id: entryId,
            removedAt: Date.now(),
            mode,
            engine: finalEngine,
            freedBytes: effectiveFreedBytes,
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
          setQueuedIds((prev) => {
            const next = new Set(prev);
            for (const id of deletedIdSet) next.delete(id);
            // Also drop shadowed descendants whose ancestor was deleted
            for (const id of prev) {
              if (!outcome.nextVolume.nodes.has(id)) next.delete(id);
            }
            return next;
          });
        }

        // If server returned via fallback /api/cleanup (without streaming events), populate logs now
        if (streamedLogs.length === 0) {
          const now = Date.now();
          for (const n of targetNodes) {
            if (deletedIdSet.has(n.id)) {
              streamedLogs.push({ path: n.path, name: n.name, bytes: n.size, status: 'removed', at: now });
            }
          }
          for (const b of res.blocked) {
            streamedLogs.push({
              path: b.path,
              name: b.path.split(/[\\/]/).pop() || b.path,
              bytes: 0,
              status: 'blocked',
              detail: b.reason,
              at: now,
            });
          }
          for (const e of res.errors) {
            streamedLogs.push({
              path: e.path,
              name: e.path.split(/[\\/]/).pop() || e.path,
              bytes: 0,
              status: 'error',
              detail: e.message,
              at: now,
            });
          }
        }

        setCleanupJob({
          phase: 'complete',
          mode,
          engine: finalEngine,
          totalTargets: targetNodes.length,
          totalBytes,
          processedTargets: res.removed.length + res.blocked.length + res.errors.length,
          freedBytes: effectiveFreedBytes,
          removedCount: deletedNodeIds.length,
          blockedCount: res.blocked.length,
          errorCount: res.errors.length,
          currentPath: '',
          currentName: '',
          recentItems: [...streamedLogs],
          entryId: finalEngine === 'session-trash' ? res.entryId : null,
          elapsedMs: res.elapsedMs ?? Math.max(1, Date.now() - startedAtMs),
        });
      } catch (err) {
        const message = (err as Error).message || 'Failed to execute cleanup.';
        setCleanupJob((prev) =>
          prev
            ? {
                ...prev,
                phase: 'complete',
                errorCount: Math.max(1, prev.errorCount + 1),
                elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
                recentItems: [
                  {
                    path: volume.mountPath,
                    name: 'Cleanup interrupted',
                    bytes: 0,
                    status: 'error',
                    detail: message,
                    at: Date.now(),
                  },
                  ...prev.recentItems,
                ],
              }
            : null,
        );
      }
      return;
    }

    // Browser-sandboxed local folder: step smoothly so removal feedback is clear and honest
    const stepCount = Math.min(targetNodes.length, 24);
    const stepDelay = Math.max(24, Math.round(480 / Math.max(1, stepCount)));
    let freedSoFar = 0;
    const logs: CleanupItemLog[] = [];

    for (let i = 0; i < targetNodes.length; i++) {
      const node = targetNodes[i];
      freedSoFar += node.size;
      logs.unshift({
        path: node.path,
        name: node.name,
        bytes: node.size,
        status: 'removed',
        at: Date.now(),
      });
      if (logs.length > 80) logs.length = 80;
      setCleanupJob({
        phase: 'cleaning',
        mode,
        engine: 'view-only',
        totalTargets: targetNodes.length,
        totalBytes,
        processedTargets: i + 1,
        freedBytes: freedSoFar,
        removedCount: i + 1,
        blockedCount: 0,
        errorCount: 0,
        currentPath: node.path,
        currentName: node.name,
        recentItems: [...logs],
        entryId: null,
        elapsedMs: Math.round(performance.now() - startTime),
      });
      if (i < stepCount) {
        await new Promise((r) => setTimeout(r, stepDelay));
      }
    }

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
          engine: 'view-only' as CleanupEngine,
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
    setCleanupJob({
      phase: 'complete',
      mode,
      engine: 'view-only',
      totalTargets: targetNodes.length,
      totalBytes,
      processedTargets: targetNodes.length,
      freedBytes: outcome.freedBytes,
      removedCount: targetNodes.length,
      blockedCount: 0,
      errorCount: 0,
      currentPath: '',
      currentName: '',
      recentItems: [...logs],
      entryId,
      elapsedMs: Math.max(1, Math.round(performance.now() - startTime)),
    });
  };

  const handleRestoreEntry = async (entryId: string) => {
    if (!volume) return;
    const entry = trashHistory.find((e) => e.id === entryId);
    if (!entry) return;

    if (entry.engine === 'recycle-bin') {
      showToast('Restore items moved to Windows Recycle Bin directly from the Recycle Bin.');
      return;
    }

    if (volume.scanSource === 'server-live' && (!entry.engine || entry.engine === 'session-trash')) {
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
      navigateToFolder(targetFolderId);
      setActiveTab('analyzer');
    }
  };

  const handleSelectDevicePath = (mountPath: string) => {
    const cleaned = normalizeScanInputPath(mountPath);
    if (!cleaned) return;
    setActiveTab('analyzer');
    void startLiveScan(cleaned);
  };

  const navItems: Array<{
    id: WorkspaceTab;
    label: string;
    icon: typeof LayoutGrid;
    meta?: string;
    alwaysEnabled?: boolean;
  }> = [
    { id: 'analyzer', label: 'Analyzer', icon: LayoutGrid },
    {
      id: 'devices',
      label: 'Devices & Health',
      icon: Activity,
      meta: devicesData ? `${devicesData.devices.length}` : undefined,
      alwaysEnabled: true,
    },
    {
      id: 'smart-clean',
      label: 'Smart Clean',
      icon: Eraser,
      meta: volume ? formatBytes(stats.safeBytes) : undefined,
    },
    { id: 'duplicates', label: 'Duplicates', icon: Copy },
    { id: 'large-stale', label: 'Large & Stale', icon: SlidersHorizontal },
    { id: 'guardrails', label: 'Guardrails', icon: Shield },
    { id: 'settings', label: 'Settings', icon: Settings, alwaysEnabled: true },
  ];

  const capacityUsedRatio =
    volume && volume.totalCapacityBytes > 0
      ? Math.min(1, volume.usedBytes / volume.totalCapacityBytes)
      : 0;

  return (
    <div className="flex h-full overflow-hidden bg-[#F6F7F8] text-zinc-900 dark:bg-[#0D0F12] dark:text-zinc-100">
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
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Left Sidebar (272px, crisp hairline, NO footer telemetry or PDF download) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[272px] shrink-0 flex-col border-r border-zinc-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 dark:border-zinc-800 dark:bg-[#111317] ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Minimal Instrument Wordmark */}
        <div className="flex h-13 shrink-0 items-center justify-between border-b border-zinc-200 px-4 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <img
              src="/icon.png"
              alt="DiskScope"
              className="h-6 w-6 rounded-md object-cover shrink-0"
            />
            <span className="font-display text-[15px] font-semibold tracking-tight text-zinc-900 whitespace-nowrap dark:text-zinc-100">
              DiskScope
            </span>
            <span className="font-mono text-[10px] font-medium text-zinc-400 dark:text-zinc-500">
              v1.2.0
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="rounded p-1 text-zinc-400 hover:text-zinc-700 lg:hidden dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation + Expandable Physical Storage Devices Tree */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
          <nav className="space-y-0.5" aria-label="Workspace navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!item.alwaysEnabled && !volume}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                    active
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.meta && (
                    <span
                      className={`font-mono text-[11px] tabular-nums shrink-0 ${
                        active ? 'opacity-80' : 'text-zinc-400 dark:text-zinc-500'
                      }`}
                    >
                      {item.meta}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Storage Devices Tree (SSD / NVMe / HDD / External -> expandable logical drives) */}
          <div className="space-y-1.5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <div className="flex items-center justify-between px-1.5">
              <span className="text-[11px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">
                Storage Devices
              </span>
              <button
                type="button"
                onClick={() => void refreshDevices(true).catch(() => {})}
                disabled={devicesLoading}
                title="Refresh storage devices"
                aria-label="Refresh storage devices"
                className="rounded p-0.5 text-zinc-400 hover:text-zinc-800 disabled:opacity-40 dark:hover:text-zinc-200"
              >
                <RefreshCw className={`h-3 w-3 ${devicesLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {devicesLoading && !devicesData ? (
              <div className="space-y-1.5 px-1">
                {[0, 1].map((i) => (
                  <div
                    key={i}
                    className="h-12 animate-pulse rounded-md bg-zinc-100 dark:bg-zinc-800/60"
                  />
                ))}
              </div>
            ) : (devicesData?.devices.length ?? 0) === 0 ? (
              <div className="space-y-1.5 px-1.5">
                <p
                  className={`text-[11px] leading-snug ${
                    devicesError
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {devicesError
                    ? 'Could not reach storage device service.'
                    : 'No storage devices detected.'}
                </p>
                <button
                  type="button"
                  onClick={() => void refreshDevices(true).catch(() => {})}
                  className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              </div>
            ) : (
              <div className="space-y-1">
                {devicesData!.devices.map((dev) => {
                  const isExpanded = expandedDeviceIds.has(dev.id);
                  return (
                    <div key={dev.id} className="rounded-md">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleDeviceExpand(dev.id)}
                        className="flex w-full items-start gap-1.5 rounded-md px-1.5 py-2 text-left transition-colors hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                      >
                        <span className="mt-0.5 shrink-0 text-zinc-400">
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <span className="mt-0.5 shrink-0 text-zinc-600 dark:text-zinc-300">
                          {dev.isExternal ? (
                            <Usb className="h-3.5 w-3.5" />
                          ) : (
                            <HardDrive className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
                              {dev.name}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                              {shortDeviceKind(dev)}
                            </span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            <div
                              className={`h-full rounded-full ${
                                dev.allocatedPercent >= 90
                                  ? 'bg-red-600'
                                  : dev.allocatedPercent >= 75
                                    ? 'bg-amber-500'
                                    : 'bg-blue-600 dark:bg-blue-500'
                              }`}
                              style={{ width: `${Math.max(2, dev.allocatedPercent)}%` }}
                            />
                          </div>
                          <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                            <span>{formatBytes(dev.usedBytes)} / {formatBytes(dev.totalCapacityBytes)}</span>
                            <span>
                              {dev.health.temperatureC !== null
                                ? `${dev.health.temperatureC}°C`
                                : dev.health.status === 'healthy'
                                  ? 'OK'
                                  : 'No SMART'}
                            </span>
                          </div>
                        </div>
                      </button>

                      {/* Nested logical drives inside this physical device */}
                      {isExpanded && (
                        <div className="mt-0.5 ml-5 space-y-0.5 border-l border-zinc-200 pl-2.5 dark:border-zinc-800">
                          {dev.logicalDrives.map((logical) => {
                            const active =
                              volume?.mountPath === logical.mountPath &&
                              volume?.scanSource === 'server-live';
                            return (
                              <button
                                key={logical.id}
                                type="button"
                                disabled={scanning}
                                onClick={() => handleSelectDevicePath(logical.mountPath)}
                                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors disabled:opacity-50 ${
                                  active
                                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-[11px] font-medium">
                                    {logical.label}
                                  </div>
                                  <div className="truncate font-mono text-[10px] opacity-75 tabular-nums">
                                    {logical.fileSystem} · {formatPercent(logical.allocatedPercent / 100)}
                                  </div>
                                </div>
                                <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-75">
                                  {formatBytes(logical.freeBytes)} free
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick Directories & Custom Scan */}
          <div className="space-y-1.5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <span className="block px-1.5 text-[11px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">
              Directories
            </span>
            <div className="space-y-0.5">
              {(devicesData?.quickDirs ?? []).map((dir) => {
                const active =
                  volume?.mountPath === dir.mountPath && volume?.scanSource === 'server-live';
                return (
                  <button
                    key={dir.id}
                    type="button"
                    disabled={scanning}
                    onClick={() => handleSelectDevicePath(dir.mountPath)}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors disabled:opacity-50 ${
                      active
                        ? 'bg-zinc-100 font-medium text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                        : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate">{dir.label}</span>
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = normalizeScanInputPath(customPath);
                if (cleaned) handleSelectDevicePath(cleaned);
              }}
              className="mt-2 flex items-center gap-1"
            >
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder={
                  window.diskscopeDesktop?.platform === 'win32'
                    ? 'e.g. C:\\Users\\name\\Downloads'
                    : 'Path (e.g. /tmp)'
                }
                aria-label="Custom folder path to scan"
                className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[11px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <button
                type="submit"
                disabled={scanning || !normalizeScanInputPath(customPath)}
                className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Scan
              </button>
            </form>

            <button
              type="button"
              disabled={scanning}
              onClick={handleScanLocalFolder}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              <FolderOpen className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Scan Local Folder</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Header Bar */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 bg-white px-4 lg:px-6 dark:border-zinc-800 dark:bg-[#111317]">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="rounded p-1.5 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <Menu className="h-4 w-4" />
            </button>

            {volume && activeTab === 'analyzer' ? (
              <div className="flex min-w-0 items-center gap-1 text-[13px]">
                <div className="mr-1 flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={!canGoBack}
                    onClick={handleGoBack}
                    title="Back (Alt+Left)"
                    aria-label="Go back to previous folder"
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!canGoForward}
                    onClick={handleGoForward}
                    title="Forward (Alt+Right)"
                    aria-label="Go forward to next folder"
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!canStepUp}
                    onClick={() => {
                      if (
                        currentFolder?.parentId !== null &&
                        currentFolder?.parentId !== undefined
                      ) {
                        navigateToFolder(currentFolder.parentId);
                      }
                    }}
                    title="Up one folder (Backspace)"
                    aria-label="Up one folder"
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <div key={crumb.id} className="flex items-center gap-1 shrink-0">
                        {idx > 0 && (
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-300 dark:text-zinc-600" />
                        )}
                        <button
                          type="button"
                          onClick={() => navigateToFolder(crumb.id)}
                          className={`rounded px-1.5 py-0.5 text-[13px] whitespace-nowrap transition-colors ${
                            isLast
                              ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                              : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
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
              <div className="truncate font-display text-[14px] font-semibold text-zinc-900 dark:text-zinc-100">
                {navItems.find((n) => n.id === activeTab)?.label ?? 'Storage Analyzer'}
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
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              disabled={!volume}
              onClick={() => setDrawerOpen(true)}
              className="inline-flex h-8 items-center gap-2 rounded-md bg-blue-600 px-3 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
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

        {/* Live Scan Progress Strip (non-blocking — files appear & stay usable in real time) */}
        {volume && scanning && scanProgress && (
          <div className="shrink-0 border-b border-blue-200 bg-blue-50 px-4 py-2 text-[12px] text-blue-900 lg:px-6 dark:border-blue-900/50 dark:bg-blue-950/35 dark:text-blue-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span className="font-semibold whitespace-nowrap">Live scan</span>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="truncate font-mono text-[11px] opacity-80">
                  {scanProgress.currentPath}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden items-center gap-3 font-mono text-[11px] tabular-nums sm:flex">
                  <span>{formatCount(scanProgress.filesScanned)} files</span>
                  <span>{formatBytes(scanProgress.bytesScanned)}</span>
                  <span>{formatCount(scanProgress.filesPerSecond)} files/s</span>
                  <span>{scanProgress.percent}%</span>
                </div>
                <button
                  type="button"
                  onClick={stopActiveScan}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 transition-colors hover:bg-red-50 whitespace-nowrap dark:border-red-800 dark:bg-red-950/60 dark:text-red-300 dark:hover:bg-red-900/60"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>Stop &amp; Use Results</span>
                </button>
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

        <UpdateBanner
          updateState={appUpdate}
          dismissedVersion={dismissedUpdateVersion}
          onDismiss={setDismissedUpdateVersion}
          onDownload={handleDownloadUpdate}
          onInstall={handleInstallUpdate}
          onOpenSettings={() => setActiveTab('settings')}
        />

        {/* Scrollable Workspace Viewport */}
        <main className="flex-1 overflow-y-auto px-4 py-5 lg:px-6">
          <div className="mx-auto max-w-[1440px] space-y-5">
            {/* Devices & Health view works even while initial folder scan is still running */}
            {activeTab === 'devices' && (
              <DevicesView
                devicesData={devicesData}
                devicesLoading={devicesLoading}
                devicesError={devicesError}
                telemetryHistory={telemetryHistory}
                deviceTelemetryHistory={deviceTelemetryHistory}
                latestTelemetry={latestTelemetry}
                activeScanPath={volume?.mountPath ?? null}
                scanning={scanning}
                isDark={isDark}
                onRefreshDevices={() => void refreshDevices(true).catch(() => {})}
                onScanPath={handleSelectDevicePath}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                settings={appSettings}
                loading={settingsLoading}
                onUpdateSettings={async (patch) => {
                  const updated = await updateAppSettings(patch);
                  setAppSettings(updated);
                  return updated;
                }}
                onTestAi={() => testAiConnection()}
                onOpenGuardrails={() => setActiveTab('guardrails')}
                updateState={appUpdate}
                isDesktopApp={Boolean(window.diskscopeDesktop?.isElectron)}
                onCheckUpdates={handleCheckForUpdates}
                onDownloadUpdate={handleDownloadUpdate}
                onInstallUpdate={handleInstallUpdate}
              />
            )}

            {/* Initial Loading State on Analyzer — shown strictly until real data finishes loading */}
            {activeTab !== 'devices' && activeTab !== 'settings' && !volume && scanning && (
              <div className="flex min-h-[65vh] flex-col items-center justify-center rounded-lg border border-zinc-200 bg-white px-6 py-16 text-center dark:border-zinc-800 dark:bg-[#13161B]">
                <Loader2 className="h-7 w-7 animate-spin text-blue-600 dark:text-blue-400" />
                <h1 className="mt-4 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Scanning real storage devices &amp; allocation
                </h1>
                <p className="mt-1 max-w-md truncate font-mono text-[12px] text-zinc-500 dark:text-zinc-400">
                  {scanProgress?.currentPath ?? 'Detecting SSDs, HDDs, and mounted volumes'}
                </p>

                <div className="mt-6 w-full max-w-md">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all duration-150 dark:bg-blue-500"
                      style={{ width: `${Math.max(4, scanProgress?.percent ?? 4)}%` }}
                    />
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-[12px] text-zinc-600 dark:text-zinc-300 tabular-nums">
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {formatCount(scanProgress?.filesScanned ?? 0)}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">files</div>
                    </div>
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {formatBytes(scanProgress?.bytesScanned ?? 0)}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">scanned</div>
                    </div>
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {formatCount(scanProgress?.filesPerSecond ?? 0)}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">files/s</div>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={stopActiveScan}
                  className="mt-6 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3.5 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Square className="h-3 w-3 fill-current text-red-500" />
                  <span>Stop Scan</span>
                </button>
              </div>
            )}

            {/* Real Error State */}
            {activeTab !== 'devices' && activeTab !== 'settings' && !volume && !scanning && scanError && (
              <div className="flex min-h-[55vh] flex-col items-center justify-center rounded-lg border border-zinc-200 bg-white px-6 py-16 text-center dark:border-zinc-800 dark:bg-[#13161B]">
                <AlertCircle className="h-7 w-7 text-red-600 dark:text-red-400" />
                <h1 className="mt-4 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Unable to load live disk data
                </h1>
                <p className="mt-1.5 max-w-md text-[13px] text-zinc-600 dark:text-zinc-400">
                  {scanError}
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void initializeLiveSession()}
                    className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Retry Live Scan</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleScanLocalFolder}
                    className="inline-flex items-center gap-2 rounded-md border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <FolderOpen className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>Scan Local Folder</span>
                  </button>
                </div>
              </div>
            )}

            {/* Real-Time Error Banner while preserving previous real data */}
            {volume && scanError && (
              <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50/80 px-4 py-2.5 text-[12px] text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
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

            {/* Partial / Truncation Notice */}
            {activeTab !== 'devices' && activeTab !== 'settings' && !scanning && volume?.scanStats.truncated && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/80 px-4 py-2 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                <span>
                  {volume.scanStats.engineLabel.includes('stopped early')
                    ? `Scan stopped early at ${formatCount(volume.scanStats.filesScanned)} files (${formatBytes(volume.usedBytes)}). Smart Clean, Duplicates, and Queue are ready to run on these scanned files.`
                    : `Deep scan stopped at the ${formatCount(volume.scanStats.peakNodesInMemory)}-entry safety cap. Drill into or scan a specific subfolder for exact sub-directory totals.`}
                </span>
              </div>
            )}

            {/* Populated Analyzer View */}
            {volume && activeTab === 'analyzer' && (
              <>
                {/* Current Directory Location Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="hidden text-[11px] font-medium text-zinc-500 whitespace-nowrap sm:inline dark:text-zinc-400">
                      Current
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-zinc-200/80 bg-zinc-50 px-2.5 py-1 dark:border-zinc-800 dark:bg-[#0F1216]">
                      <Folder className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                      <span className="truncate font-mono text-[12px] text-zinc-800 dark:text-zinc-100" title={currentFolder?.path ?? volume.mountPath}>
                        {currentFolder?.path ?? volume.mountPath}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="hidden font-mono text-[11px] text-zinc-500 tabular-nums sm:inline dark:text-zinc-400">
                      {formatCount(currentFolder?.childrenIds.length ?? 0)} items · {formatBytes(currentFolder?.size ?? 0)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyCurrentPath()}
                      title="Copy current directory path"
                      className="inline-flex h-7 items-center gap-1.5 rounded border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      {copiedPath ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy Path</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Top Metrics + Live Mini Throughput Strip */}
                <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="grid grid-cols-1 divide-y divide-zinc-200 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-zinc-800">
                    <div className="grid grid-cols-2 divide-x divide-y divide-zinc-200 sm:grid-cols-4 sm:divide-y-0 lg:col-span-8 dark:divide-zinc-800">
                      <div className="p-4">
                        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          Allocated Bytes
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                          {formatBytes(volume.usedBytes)}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                          {volume.scanSource === 'server-live' && volume.totalCapacityBytes > 0
                            ? `of ${formatBytes(volume.totalCapacityBytes)} (${formatPercent(capacityUsedRatio)})`
                            : `${formatCount(volume.scanStats.filesScanned)} files`}
                        </div>
                      </div>

                      <div className="p-4">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                            Safe to Clean
                          </span>
                          {stats.safeBytes > 0 && (
                            <button
                              type="button"
                              onClick={handleQuickCleanSafe}
                              className="text-[11px] font-medium text-emerald-700 hover:underline whitespace-nowrap shrink-0 dark:text-emerald-400"
                            >
                              Clean
                            </button>
                          )}
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatBytes(stats.safeBytes)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          Caches · Temp · Logs
                        </div>
                      </div>

                      <div className="p-4">
                        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          Reviewable
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                          {formatBytes(stats.reviewBytes)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          Build · Installers
                        </div>
                      </div>

                      <div className="p-4">
                        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          Protected System
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-red-700 dark:text-red-400 tabular-nums">
                          {formatBytes(stats.protectedBytes)}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                          {volume.fileSystem.toUpperCase()} · locked
                        </div>
                      </div>
                    </div>

                    {/* Live Read/Write Sparkline */}
                    <div className="flex flex-col justify-center p-3.5 lg:col-span-4">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab('devices')}
                          className="text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                        >
                          Live I/O Throughput →
                        </button>
                      </div>
                      <div className="mt-1">
                        <ThroughputChart
                          history={telemetryHistory}
                          isDark={isDark}
                          height={44}
                          compact
                        />
                      </div>
                    </div>
                  </div>

                  {/* Proportional category bar */}
                  <div className="border-t border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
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
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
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
                            className="h-2 w-2 rounded-[2px] shrink-0"
                            style={{ backgroundColor: isDark ? cat.colorDark : cat.colorLight }}
                          />
                          <span className="text-zinc-600 dark:text-zinc-300">{cat.label}</span>
                          <span className="font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                            {formatBytes(cat.bytes)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                {/* Visualization Toolbar + Dual / Single Visuals */}
                <section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-[13px]">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {currentFolder?.id === volume.rootId ? volume.label : currentFolder?.name}
                      </span>
                      <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
                      <span className="font-mono text-[12px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {formatBytes(currentFolder?.size ?? 0)} · {formatCount(currentFolder?.fileCount ?? 0)} files
                      </span>
                    </div>

                    <div className="flex items-center gap-0.5 rounded-md bg-zinc-100 p-0.5 dark:bg-zinc-800/80">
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
                          className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                            visualizerLayout === opt.id
                              ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100'
                              : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                          }`}
                        >
                          {opt.id === 'dual' && <Layers className="h-3 w-3" />}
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
                          onOpenFolder={(id) => navigateToFolder(id)}
                          onToggleQueue={handleToggleQueue}
                          height={332}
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
                          onOpenFolder={(id) => navigateToFolder(id)}
                          onStepUp={() => {
                            if (
                              currentFolder?.parentId !== null &&
                              currentFolder?.parentId !== undefined
                            ) {
                              navigateToFolder(currentFolder.parentId);
                            }
                          }}
                          onToggleQueue={handleToggleQueue}
                          size={316}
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
                      onOpenFolder={(id) => navigateToFolder(id)}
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
                          onOpenFolder={(id) => navigateToFolder(id)}
                          onStepUp={() => {
                            if (
                              currentFolder?.parentId !== null &&
                              currentFolder?.parentId !== undefined
                            ) {
                              navigateToFolder(currentFolder.parentId);
                            }
                          }}
                          onToggleQueue={handleToggleQueue}
                          size={380}
                        />
                      </div>
                    </div>
                  )}
                </section>

                {/* Synchronized Drill-Down File List with Grouped/Separate Review */}
                <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      <span>Directory Contents</span>
                      {categoryFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setCategoryFilter('all')}
                          className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200"
                        >
                          <span>{CATEGORY_META[categoryFilter].shortLabel}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search current folder..."
                        className="w-full rounded-md border border-zinc-200 bg-zinc-50 py-1.5 pl-8 pr-3 text-[12px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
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
                    onOpenFolder={(id) => navigateToFolder(id)}
                    onToggleQueue={handleToggleQueue}
                    onBatchQueue={handleBatchQueue}
                    onBatchUnqueue={handleBatchUnqueue}
                    onOpenDrawer={() => setDrawerOpen(true)}
                    onInspectNode={(node) => setInspectedNode(node)}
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
                onBatchUnqueue={handleBatchUnqueue}
                onQuickCleanSafe={handleQuickCleanSafe}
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
                onBatchQueue={handleBatchQueue}
                onBatchUnqueue={handleBatchUnqueue}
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
          cleanupJob={cleanupJob}
          safetyStrictMode={appSettings?.safetyStrictMode ?? true}
          blockHighRiskByDefault={appSettings?.blockHighRiskByDefault ?? true}
          onClose={() => {
            setDrawerOpen(false);
            if (cleanupJob?.phase === 'complete') setCleanupJob(null);
          }}
          onDismissCleanupJob={() => setCleanupJob(null)}
          onRescan={() => {
            if (volume.scanSource === 'server-live') void startLiveScan(volume.mountPath);
          }}
          onInspectNode={(node) => setInspectedNode(node)}
          onRemoveFromQueue={(id) =>
            setQueuedIds((prev) => {
              const next = new Set(prev);
              next.delete(id);
              return next;
            })
          }
          onRemoveGroupFromQueue={handleBatchUnqueue}
          onClearQueue={() => setQueuedIds(new Set())}
          onExecuteCleanup={(mode, allowHighRisk) => void handleExecuteCleanup(mode, allowHighRisk)}
          onRestoreEntry={(id) => void handleRestoreEntry(id)}
        />
      )}

      {/* AI / Offline File & Folder Impact Inspector */}
      {volume && (
        <FileInspectorDrawer
          node={inspectedNode}
          volume={volume}
          defaultMode={(appSettings?.aiMode ?? 'auto') as AiMode}
          strictMode={appSettings?.safetyStrictMode ?? true}
          isQueued={inspectedNode ? queuedIds.has(inspectedNode.id) : false}
          onClose={() => setInspectedNode(null)}
          onToggleQueue={(id) => handleToggleQueue(id)}
          onOpenSettings={() => {
            setInspectedNode(null);
            setActiveTab('settings');
          }}
        />
      )}

      {/* Compact Batch Selection Action Bar */}
      {volume && !drawerOpen && cleanupResolution.effectiveIds.length > 0 && (
        <div
          role="region"
          aria-label="Selected cleanup actions"
          className="fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-2 shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
        >
          <div className="flex items-center gap-2 text-[12px] whitespace-nowrap">
            <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {formatCount(cleanupResolution.effectiveIds.length)} queued
            </span>
            <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
            <span className="font-mono font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
              {formatBytes(cleanupResolution.totalReclaimBytes)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setQueuedIds(new Set())}
            className="text-[12px] font-medium text-zinc-500 hover:text-zinc-900 whitespace-nowrap dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0 dark:bg-blue-500 dark:hover:bg-blue-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Review &amp; Clean</span>
          </button>
        </div>
      )}

      {/* Toast Notification with Optional Undo */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed right-5 z-50 flex items-center gap-3 rounded-md border border-zinc-200 bg-white px-4 py-2.5 text-[13px] text-zinc-900 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 ${
            !drawerOpen && cleanupResolution.effectiveIds.length > 0 ? 'bottom-20' : 'bottom-5'
          }`}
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
