export type OperatingSystem = 'windows' | 'macos' | 'linux';
export type DriveType = 'nvme' | 'ssd' | 'hdd' | 'external' | 'virtual';
export type ScanSource = 'server-live' | 'local-fs-access' | 'local-webkit' | 'test-fixture';
export type HealthStatus = 'healthy' | 'warning' | 'critical' | 'unavailable';

export interface LogicalDriveInfo {
  id: string;
  label: string;
  devicePath: string;
  mountPath: string;
  fileSystem: string;
  totalCapacityBytes: number;
  usedBytes: number;
  freeBytes: number;
  allocatedPercent: number;
  isSystem: boolean;
  isReadOnly: boolean;
}

export interface SmartHealthInfo {
  status: HealthStatus;
  source: 'smartctl' | 'nvme-cli' | 'powershell' | 'sysfs' | 'none';
  summary: string;
  temperatureC: number | null;
  wearPercent: number | null;
  powerOnHours: number | null;
  powerCycles: number | null;
  reallocatedSectors: number | null;
  uncorrectableErrors: number | null;
  mediaErrors: number | null;
  hostReadsBytes: number | null;
  hostWritesBytes: number | null;
  firmware: string | null;
}

export interface StorageDeviceInfo {
  id: string;
  name: string;
  model: string;
  devicePath: string;
  kind: DriveType;
  busType: string;
  isExternal: boolean;
  isVirtual: boolean;
  serial: string | null;
  totalCapacityBytes: number;
  usedBytes: number;
  freeBytes: number;
  allocatedPercent: number;
  health: SmartHealthInfo;
  logicalDrives: LogicalDriveInfo[];
}

export interface QuickDirectoryInfo {
  id: string;
  label: string;
  mountPath: string;
  fileSystem: string;
  totalCapacityBytes: number;
  usedBytes: number;
  freeBytes: number;
}

export interface DevicesResponse {
  os: OperatingSystem;
  hostname: string;
  kernel: string;
  defaultPath: string;
  virtualized: boolean;
  sensorNote: string | null;
  devices: StorageDeviceInfo[];
  quickDirs: QuickDirectoryInfo[];
  scannedAt: number;
}

export interface TelemetryDeviceSample {
  deviceId: string;
  readBytesPerSec: number;
  writeBytesPerSec: number;
  readIops: number;
  writeIops: number;
  temperatureC: number | null;
  healthStatus: HealthStatus;
}

export interface TelemetryPacket {
  timestamp: number;
  source: 'diskstats' | 'iostat' | 'windows-perf' | 'process-io' | 'unavailable';
  totalReadBytesPerSec: number;
  totalWriteBytesPerSec: number;
  totalReadIops: number;
  totalWriteIops: number;
  activeScanBytesPerSec: number;
  devices: TelemetryDeviceSample[];
}

export interface BenchmarkResult {
  deviceId: string;
  targetPath: string;
  blockSizeBytes: number;
  writeBytesPerSec: number;
  readBytesPerSec: number;
  elapsedMs: number;
  timestamp: number;
}

export interface RealDriveInfo {
  id: string;
  label: string;
  mountPath: string;
  fileSystem: string;
  totalCapacityBytes: number;
  usedBytes: number;
  freeBytes: number;
  kind: 'mount' | 'directory';
}

export type FileCategory =
  | 'system'
  | 'caches'
  | 'temp'
  | 'logs'
  | 'build'
  | 'installers'
  | 'media'
  | 'archives'
  | 'documents'
  | 'code'
  | 'other';

export type JunkKind = 'cache' | 'temp' | 'log' | 'build' | 'installer' | null;
export type SafetyLevel = 'safe' | 'caution' | 'protected' | 'keep';
export type DeleteMode = 'trash' | 'permanent';

export interface ArenaNode {
  id: number;
  parentId: number | null;
  name: string;
  path: string;
  isDir: boolean;
  /** Total bytes including descendants for directories; file byte size for files. */
  size: number;
  /** File byte size for files, 0 for directories. */
  selfSize: number;
  fileCount: number;
  dirCount: number;
  /** Unix epoch timestamp in milliseconds. */
  lastModified: number;
  extension: string;
  category: FileCategory;
  junkKind: JunkKind;
  safety: SafetyLevel;
  isProtected: boolean;
  protectedReason: string | null;
  protectedRuleId: string | null;
  childrenIds: number[];
  /** Deterministic content fingerprint seed for test verification. */
  contentKey?: string;
  /** Present when scanning real local files in browser. */
  fileHandle?: File;
}

export interface ScanStats {
  durationMs: number;
  filesScanned: number;
  foldersScanned: number;
  bytesScanned: number;
  filesPerSecond: number;
  peakNodesInMemory: number;
  engineLabel: string;
  truncated?: boolean;
}

export interface ScanProgress {
  phase: 'enumerating' | 'indexing' | 'classifying' | 'hashing' | 'done';
  percent: number;
  filesScanned: number;
  foldersScanned: number;
  bytesScanned: number;
  filesPerSecond: number;
  currentPath: string;
  elapsedMs: number;
}

export interface CategorySummary {
  category: FileCategory;
  label: string;
  bytes: number;
  fileCount: number;
  reclaimableBytes: number;
  percentOfUsed: number;
  colorLight: string;
  colorDark: string;
}

export interface ScanVolume {
  id: string;
  label: string;
  mountPath: string;
  os: OperatingSystem;
  driveType: DriveType;
  fileSystem: string;
  totalCapacityBytes: number;
  usedBytes: number;
  rootId: number;
  scanSource: ScanSource;
  scannedAt: number;
  scanStats: ScanStats;
  /** Flat arena indexed by node.id. Deleted nodes are removed from map during cleanup. */
  nodes: Map<number, ArenaNode>;
  /** Ordered list of all active node IDs for fast linear scans. */
  nodeIds: number[];
}

export interface TreemapRect {
  nodeId: number;
  isOtherBucket: boolean;
  groupedIds?: number[];
  name: string;
  path: string;
  size: number;
  percent: number;
  category: FileCategory;
  isDir: boolean;
  isProtected: boolean;
  safety: SafetyLevel;
  fileCount: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SunburstArc {
  nodeId: number;
  parentId: number | null;
  name: string;
  path: string;
  depth: number;
  size: number;
  percentOfRoot: number;
  category: FileCategory;
  isDir: boolean;
  isProtected: boolean;
  safety: SafetyLevel;
  startAngle: number;
  endAngle: number;
  innerRadius: number;
  outerRadius: number;
  d: string;
  labelAngle: number;
  labelRadius: number;
  showLabel: boolean;
}

export interface DuplicateGroup {
  groupId: string;
  fileSize: number;
  partialHash: string;
  fullHash: string;
  nodeIds: number[];
  wastedBytes: number;
  stageConfirmed: 'partial+full';
}

export interface DuplicatePipelineStats {
  totalFilesExamined: number;
  uniqueSizeEliminated: number;
  sizeBucketCandidates: number;
  partialHashEliminated: number;
  partialHashCandidates: number;
  confirmedGroups: number;
  confirmedDuplicateFiles: number;
  totalWastedBytes: number;
  bytesSkippedByPipeline: number;
  elapsedMs: number;
}

export interface DuplicatePipelineResult {
  groups: DuplicateGroup[];
  stats: DuplicatePipelineStats;
}

export interface CleanupResolution {
  /** Minimal covering roots (never contains both ancestor and descendant). */
  effectiveIds: number[];
  /** Selected IDs shadowed because one of their ancestors is already queued. */
  shadowedIds: number[];
  /** Rejected IDs blocked by protected system path guardrails. */
  rejectedProtectedIds: number[];
  /** True deduplicated bytes that will be reclaimed. */
  totalReclaimBytes: number;
  /** Number of actual files (including inside queued directories) removed. */
  totalFilesAffected: number;
  /** Breakdown by safety level. */
  safeBytes: number;
  cautionBytes: number;
  keepBytes: number;
}

export type CleanupEngine = 'recycle-bin' | 'session-trash' | 'permanent' | 'view-only';

export interface CleanupItemLog {
  path: string;
  name: string;
  bytes: number;
  status: 'removed' | 'blocked' | 'error';
  detail?: string;
  at: number;
}

export interface CleanupJobState {
  phase: 'cleaning' | 'complete';
  mode: DeleteMode;
  engine: CleanupEngine;
  totalTargets: number;
  totalBytes: number;
  processedTargets: number;
  freedBytes: number;
  removedCount: number;
  blockedCount: number;
  errorCount: number;
  currentPath: string;
  currentName: string;
  recentItems: CleanupItemLog[];
  entryId: string | null;
  elapsedMs: number;
}

export interface TrashEntry {
  id: string;
  removedAt: number;
  mode: DeleteMode;
  engine?: CleanupEngine;
  freedBytes: number;
  fileCount: number;
  rootNodes: ArenaNode[];
  /** Snapshot of all removed nodes (roots + descendants) to support undo restore. */
  removedSnapshot: ArenaNode[];
  /** Parent linkages before deletion so undo restores exact hierarchy. */
  parentLinks: Array<{ parentId: number; childId: number }>;
}

export type AiMode = 'auto' | 'ai' | 'offline';
export type SafetyVerdict = 'blocked' | 'high-risk' | 'caution' | 'safe';

export interface SafetyAssessment {
  verdict: SafetyVerdict;
  ruleId: string | null;
  title: string;
  reason: string;
  associatedSoftware: string | null;
  deletionEffect: string;
  dependencies: string[];
  canOverride: boolean;
  confidence: 'high' | 'medium';
}

export interface FileAnalysisSummary {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  usedMode: 'ai' | 'offline';
  requestedMode: AiMode;
  model: string | null;
  fallbackReason: string | null;
  whatIsIt: string;
  associatedSoftware: string;
  purpose: string;
  dependencies: string[];
  deletionEffect: string;
  recommendation: string;
  regeneratesAutomatically: boolean;
  safety: SafetyAssessment;
  analyzedAt: number;
}

export interface AppSettings {
  aiMode: AiMode;
  hasApiKey: boolean;
  keySource: 'saved' | 'env' | 'none';
  maskedKey: string | null;
  lastTestedOk: boolean | null;
  lastTestedAt: number | null;
  safetyStrictMode: boolean;
  blockHighRiskByDefault: boolean;
  model: string;
}

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  keySource: 'saved' | 'env' | 'none';
  error?: string;
}

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'dev-mode';

export interface AppUpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface AppUpdateState {
  status: AppUpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  progress: AppUpdateProgress | null;
  lastCheckedAt: number | null;
  error: string | null;
  packaged: boolean;
}

export interface DiskScopeDesktopBridge {
  isElectron: true;
  platform: string;
  version: string;
  pickFolder?: () => Promise<string | null>;
  updater?: {
    getState: () => Promise<AppUpdateState>;
    checkForUpdates: () => Promise<AppUpdateState>;
    downloadUpdate: () => Promise<AppUpdateState>;
    installUpdate: () => Promise<boolean>;
    onStateChange: (callback: (state: AppUpdateState) => void) => () => void;
  };
}

declare global {
  interface Window {
    diskscopeDesktop?: DiskScopeDesktopBridge;
  }
}

export type WorkspaceTab =
  | 'analyzer'
  | 'devices'
  | 'smart-clean'
  | 'duplicates'
  | 'large-stale'
  | 'guardrails'
  | 'settings';

export type VisualizerLayout = 'dual' | 'treemap' | 'sunburst';

export interface CategoryMeta {
  id: FileCategory;
  label: string;
  shortLabel: string;
  description: string;
  colorLight: string;
  colorDark: string;
  textLight: string;
  textDark: string;
  defaultSafety: SafetyLevel;
}

export const CATEGORY_META: Record<FileCategory, CategoryMeta> = {
  system: {
    id: 'system',
    label: 'System Protected',
    shortLabel: 'System',
    description: 'Operating system binaries, libraries, and kernel files locked from cleanup.',
    colorLight: '#DC2626',
    colorDark: '#EF4444',
    textLight: 'text-red-700',
    textDark: 'dark:text-red-400',
    defaultSafety: 'protected',
  },
  caches: {
    id: 'caches',
    label: 'Caches',
    shortLabel: 'Cache',
    description: 'Browser, package manager, shader, and app caches that regenerate automatically.',
    colorLight: '#16A34A',
    colorDark: '#22C55E',
    textLight: 'text-emerald-700',
    textDark: 'dark:text-emerald-400',
    defaultSafety: 'safe',
  },
  temp: {
    id: 'temp',
    label: 'Temporary Files',
    shortLabel: 'Temp',
    description: 'Scratch files, crash dumps, and abandoned installer temp directories.',
    colorLight: '#0D9488',
    colorDark: '#14B8A6',
    textLight: 'text-teal-700',
    textDark: 'dark:text-teal-400',
    defaultSafety: 'safe',
  },
  logs: {
    id: 'logs',
    label: 'Logs',
    shortLabel: 'Logs',
    description: 'Rotated application, service, and build log files.',
    colorLight: '#0284C7',
    colorDark: '#38BDF8',
    textLight: 'text-sky-700',
    textDark: 'dark:text-sky-400',
    defaultSafety: 'safe',
  },
  build: {
    id: 'build',
    label: 'Build Artifacts',
    shortLabel: 'Build',
    description: 'Regenerable dependency folders and compiled outputs (node_modules, dist, target).',
    colorLight: '#D97706',
    colorDark: '#F59E0B',
    textLight: 'text-amber-700',
    textDark: 'dark:text-amber-400',
    defaultSafety: 'caution',
  },
  installers: {
    id: 'installers',
    label: 'Installers & ISOs',
    shortLabel: 'Installers',
    description: 'Downloaded setup executables, DMG disk images, MSI packages, and OS ISOs.',
    colorLight: '#EA580C',
    colorDark: '#FB923C',
    textLight: 'text-orange-700',
    textDark: 'dark:text-orange-400',
    defaultSafety: 'caution',
  },
  media: {
    id: 'media',
    label: 'Media & Creative',
    shortLabel: 'Media',
    description: 'Videos, raw photos, audio projects, and rendered assets.',
    colorLight: '#4F46E5',
    colorDark: '#818CF8',
    textLight: 'text-indigo-700',
    textDark: 'dark:text-indigo-400',
    defaultSafety: 'keep',
  },
  archives: {
    id: 'archives',
    label: 'Archives & Backups',
    shortLabel: 'Archives',
    description: 'Compressed archives, VM snapshots, and disk backups.',
    colorLight: '#7C3AED',
    colorDark: '#A78BFA',
    textLight: 'text-violet-700',
    textDark: 'dark:text-violet-400',
    defaultSafety: 'keep',
  },
  documents: {
    id: 'documents',
    label: 'Documents',
    shortLabel: 'Docs',
    description: 'Office documents, PDFs, notes, and personal records.',
    colorLight: '#2563EB',
    colorDark: '#60A5FA',
    textLight: 'text-blue-700',
    textDark: 'dark:text-blue-400',
    defaultSafety: 'keep',
  },
  code: {
    id: 'code',
    label: 'Source Code',
    shortLabel: 'Code',
    description: 'Git repositories, source files, notebooks, and configuration.',
    colorLight: '#475569',
    colorDark: '#94A3B8',
    textLight: 'text-zinc-700',
    textDark: 'dark:text-zinc-300',
    defaultSafety: 'keep',
  },
  other: {
    id: 'other',
    label: 'Other Files',
    shortLabel: 'Other',
    description: 'Uncategorized application data and binary assets.',
    colorLight: '#64748B',
    colorDark: '#64748B',
    textLight: 'text-zinc-600',
    textDark: 'dark:text-zinc-400',
    defaultSafety: 'keep',
  },
};
