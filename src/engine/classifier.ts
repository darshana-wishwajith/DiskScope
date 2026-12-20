import type { FileCategory, JunkKind, OperatingSystem, SafetyLevel } from './types';
import { extractExtension, normalizePathSlashes } from './format';
import { checkProtectedPath } from './guardrails';

export interface ClassificationResult {
  category: FileCategory;
  junkKind: JunkKind;
  safety: SafetyLevel;
  isProtected: boolean;
  protectedReason: string | null;
  protectedRuleId: string | null;
}

const BUILD_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.vite',
  '.parcel-cache',
  '.angular',
  '.svelte-kit',
  '.output',
  '.gradle',
  '.dart_tool',
  '.mypy_cache',
  '.ruff_cache',
  '.pytest_cache',
  '.terraform',
  '__pycache__',
  '.venv',
  'coverage',
  'storybook-static',
  'playwright-report',
  'test-results',
  'bazel-bin',
  'bazel-out',
  'deriveddata',
  'pods',
  'obj',
  'cmake-build-debug',
  'cmake-build-release',
]);

const CACHE_DIR_MARKERS = [
  '/caches/',
  '/cache/',
  '/.cache/',
  '/npm-cache/',
  '/_cacache/',
  '/pip/cache/',
  '/uv/cache/',
  '/bun/install/cache/',
  '/composer/cache/',
  '/nuget/packages/',
  '/cargo/registry/cache/',
  '/go-build/',
  '/huggingface/hub/',
  '/torch/hub/',
  '/shadercache/',
  '/dxcache/',
  '/gpucache/',
  '/code cache/',
  '/service worker/cachestorage/',
  '/pnpm/store/',
  '/yarn/cache/',
  '/homebrew/downloads/',
  '/softwaredistribution/download/',
  '/thumbnails/',
  '/.thumbnails/',
  '/crashpad/',
];

const TEMP_DIR_MARKERS = [
  '/temp/',
  '/tmp/',
  '/appdata/local/temp/',
  '/windows/temp/',
  '/crashdumps/',
  '/minidump/',
  '/var/tmp/',
  '/recycle.bin/',
  '/$recycle.bin/',
  '/.trash/',
];

const LOG_DIR_MARKERS = ['/logs/', '/log/', '/var/log/', '/diagnosticreports/', '/event logs/'];

const OS_CLUTTER_FILES = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);

const INSTALLER_EXTS = new Set(['dmg', 'pkg', 'msi', 'exe', 'iso', 'appimage', 'deb', 'rpm', 'msix']);
const TEMP_EXTS = new Set(['tmp', 'temp', 'bak', 'old', 'dmp', 'swp', 'part', 'crdownload', 'partial']);
const LOG_EXTS = new Set(['log', 'out', 'etl', 'trace', 'wer']);
const CACHE_EXTS = new Set(['cache', 'pch', 'ipch', 'pyc', 'pyo', 'tsbuildinfo']);
const MEDIA_EXTS = new Set([
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'prores', 'mxf',
  'png', 'jpg', 'jpeg', 'webp', 'raw', 'dng', 'cr3', 'arw', 'psd', 'tif', 'tiff', 'heic',
  'mp3', 'wav', 'flac', 'aac', 'm4a', 'aiff', 'ogg',
]);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar', 'zst', 'vhdx', 'vmdk', 'qcow2', 'img']);
const DOCUMENT_EXTS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'rtf', 'key', 'pages', 'numbers', 'epub']);
const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'swift',
  'c', 'cpp', 'h', 'hpp', 'cs', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'css', 'scss', 'sql', 'sh', 'ps1',
]);

function hasMarker(lowerPath: string, markers: string[]): boolean {
  const padded = lowerPath.endsWith('/') ? lowerPath : `${lowerPath}/`;
  return markers.some((m) => padded.includes(m));
}

function hasDirSegment(lowerPath: string, names: Set<string>): boolean {
  const parts = lowerPath.split('/');
  for (const part of parts) {
    if (names.has(part)) return true;
  }
  return false;
}

export function classifyNode(
  rawPath: string,
  name: string,
  isDir: boolean,
  os: OperatingSystem,
): ClassificationResult {
  const guard = checkProtectedPath(rawPath, os);
  if (guard.isProtected) {
    return {
      category: 'system',
      junkKind: null,
      safety: 'protected',
      isProtected: true,
      protectedReason: guard.reason,
      protectedRuleId: guard.ruleId,
    };
  }

  const lowerPath = normalizePathSlashes(rawPath).toLowerCase();
  const lowerName = name.toLowerCase();
  const ext = isDir ? '' : extractExtension(lowerName);

  // Path-based smart junk detection (applies to files & folders)
  if (
    hasMarker(lowerPath, TEMP_DIR_MARKERS) ||
    (!isDir && (TEMP_EXTS.has(ext) || OS_CLUTTER_FILES.has(lowerName)))
  ) {
    return {
      category: 'temp',
      junkKind: 'temp',
      safety: 'safe',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  if (hasMarker(lowerPath, CACHE_DIR_MARKERS) || (!isDir && CACHE_EXTS.has(ext))) {
    return {
      category: 'caches',
      junkKind: 'cache',
      safety: 'safe',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  const isRotatedLog = !isDir && /\.log\.\d+(\.gz)?$/.test(lowerName);
  if (hasMarker(lowerPath, LOG_DIR_MARKERS) || (!isDir && (LOG_EXTS.has(ext) || isRotatedLog))) {
    return {
      category: 'logs',
      junkKind: 'log',
      safety: 'safe',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  if (hasDirSegment(lowerPath, BUILD_DIR_NAMES) || (isDir && BUILD_DIR_NAMES.has(lowerName))) {
    return {
      category: 'build',
      junkKind: 'build',
      safety: 'caution',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  if (!isDir && INSTALLER_EXTS.has(ext)) {
    const inDownloads = lowerPath.includes('/downloads/') || lowerPath.includes('/installers/');
    return {
      category: 'installers',
      junkKind: inDownloads ? 'installer' : null,
      safety: inDownloads ? 'caution' : 'keep',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  if (isDir) {
    return {
      category: 'other',
      junkKind: null,
      safety: 'keep',
      isProtected: false,
      protectedReason: null,
      protectedRuleId: null,
    };
  }

  if (MEDIA_EXTS.has(ext)) {
    return { category: 'media', junkKind: null, safety: 'keep', isProtected: false, protectedReason: null, protectedRuleId: null };
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return { category: 'archives', junkKind: null, safety: 'keep', isProtected: false, protectedReason: null, protectedRuleId: null };
  }
  if (DOCUMENT_EXTS.has(ext)) {
    return { category: 'documents', junkKind: null, safety: 'keep', isProtected: false, protectedReason: null, protectedRuleId: null };
  }
  if (CODE_EXTS.has(ext)) {
    return { category: 'code', junkKind: null, safety: 'keep', isProtected: false, protectedReason: null, protectedRuleId: null };
  }

  return {
    category: 'other',
    junkKind: null,
    safety: 'keep',
    isProtected: false,
    protectedReason: null,
    protectedRuleId: null,
  };
}
