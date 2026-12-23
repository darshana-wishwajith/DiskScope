import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { checkProtectedPath } from './src/engine/guardrails.ts';
import { assessDeletionSafety } from './src/engine/safetyEngine.ts';
import { analyzeFileOffline } from './src/engine/offlineAnalyzer.ts';
import type {
  AiConnectionTestResult,
  AiMode,
  AppSettings,
  BenchmarkResult,
  CleanupEngine,
  DevicesResponse,
  DriveType,
  FileAnalysisSummary,
  HealthStatus,
  LogicalDriveInfo,
  OperatingSystem,
  QuickDirectoryInfo,
  SafetyAssessment,
  SmartHealthInfo,
  StorageDeviceInfo,
  TelemetryDeviceSample,
  TelemetryPacket,
} from './src/engine/types.ts';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PARTIAL_CHUNK_BYTES = 64 * 1024;
const VIRTUAL_LINUX_MOUNTS = new Set(['/proc', '/sys', '/dev', '/run']);
const TRASH_ROOT = path.join(os.tmpdir(), 'diskscope-session-trash');
const AI_MODEL = 'gemini-helium';
const SETTINGS_DIR = path.join(os.homedir(), '.diskscope');
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json');

interface PersistedSettings {
  aiMode: AiMode;
  savedApiKey: string;
  safetyStrictMode: boolean;
  blockHighRiskByDefault: boolean;
  lastTestedOk: boolean | null;
  lastTestedAt: number | null;
}

const DEFAULT_PERSISTED_SETTINGS: PersistedSettings = {
  aiMode: 'auto',
  savedApiKey: '',
  safetyStrictMode: true,
  blockHighRiskByDefault: true,
  lastTestedOk: null,
  lastTestedAt: null,
};

let cachedSettings: PersistedSettings | null = null;
const analysisCache = new Map<string, { value: FileAnalysisSummary; expiresAt: number }>();

function loadPersistedSettings(): PersistedSettings {
  if (cachedSettings) return cachedSettings;
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    const mode = parsed.aiMode === 'ai' || parsed.aiMode === 'offline' || parsed.aiMode === 'auto'
      ? parsed.aiMode
      : 'auto';
    cachedSettings = {
      aiMode: mode,
      savedApiKey: typeof parsed.savedApiKey === 'string' ? parsed.savedApiKey.trim() : '',
      safetyStrictMode: typeof parsed.safetyStrictMode === 'boolean' ? parsed.safetyStrictMode : true,
      blockHighRiskByDefault:
        typeof parsed.blockHighRiskByDefault === 'boolean' ? parsed.blockHighRiskByDefault : true,
      lastTestedOk: typeof parsed.lastTestedOk === 'boolean' ? parsed.lastTestedOk : null,
      lastTestedAt: typeof parsed.lastTestedAt === 'number' ? parsed.lastTestedAt : null,
    };
    return cachedSettings;
  } catch {
    cachedSettings = { ...DEFAULT_PERSISTED_SETTINGS };
    return cachedSettings;
  }
}

async function savePersistedSettings(next: PersistedSettings): Promise<void> {
  cachedSettings = next;
  await fsp.mkdir(SETTINGS_DIR, { recursive: true, mode: 0o700 });
  await fsp.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    await fsp.chmod(SETTINGS_FILE, 0o600);
  } catch {
    // Windows ACLs handle user-profile isolation
  }
}

function resolveApiKey(settings: PersistedSettings): { key: string; source: 'saved' | 'env' | 'none' } {
  if (settings.savedApiKey && settings.savedApiKey.trim().length > 0) {
    return { key: settings.savedApiKey.trim(), source: 'saved' };
  }
  const envKey = (process.env.GEMINI_API_KEY || '').trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return { key: envKey, source: 'env' };
  }
  return { key: '', source: 'none' };
}

function maskKey(key: string): string | null {
  if (!key) return null;
  if (key.length <= 6) return '••••••';
  return `••••${key.slice(-4)}`;
}

function toPublicSettings(settings: PersistedSettings): AppSettings {
  const { key, source } = resolveApiKey(settings);
  return {
    aiMode: settings.aiMode,
    hasApiKey: source !== 'none',
    keySource: source,
    maskedKey: maskKey(key),
    lastTestedOk: settings.lastTestedOk,
    lastTestedAt: settings.lastTestedAt,
    safetyStrictMode: settings.safetyStrictMode,
    blockHighRiskByDefault: settings.blockHighRiskByDefault,
    model: AI_MODEL,
  };
}

function formatAiError(err: unknown): string {
  const msg = (err as Error)?.message || String(err);
  if (/API_KEY_INVALID|invalid.*api.?key|API key not valid/i.test(msg)) {
    return 'Invalid API key. Check your key in Settings.';
  }
  if (/PERMISSION_DENIED|403/i.test(msg)) {
    return 'API key permission denied. Verify the key is active in Settings.';
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(msg)) {
    return 'AI quota or rate limit reached. Try again shortly or use Offline mode.';
  }
  if (/timeout|timed out|abort/i.test(msg)) {
    return 'AI request timed out. Check your internet connection.';
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network/i.test(msg)) {
    return 'No internet connection or AI service unreachable.';
  }
  return msg.slice(0, 180) || 'AI analysis failed.';
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readContextSafely(targetPath: string, isDir: boolean): Promise<{
  siblings: string[];
  childrenSample: string[];
  symlinkTargetProtected: boolean;
  symlinkTarget?: string;
}> {
  const hostOs = getHostOS();
  let siblings: string[] = [];
  let childrenSample: string[] = [];
  let symlinkTargetProtected = false;
  let symlinkTarget: string | undefined;

  try {
    const resolved = path.resolve(targetPath);
    const st = await fsp.lstat(resolved);
    if (st.isSymbolicLink()) {
      const real = await fsp.realpath(resolved).catch(() => fsp.readlink(resolved));
      symlinkTarget = String(real);
      const linkGuard = checkProtectedPath(symlinkTarget, hostOs);
      if (linkGuard.isProtected) {
        symlinkTargetProtected = true;
      }
    }

    const parent = path.dirname(resolved);
    const parentEntries = await fsp.readdir(parent).catch(() => [] as string[]);
    const selfName = path.basename(resolved);
    siblings = parentEntries.filter((n) => n !== selfName).slice(0, 32);

    if (isDir || st.isDirectory()) {
      const childEntries = await fsp.readdir(resolved).catch(() => [] as string[]);
      childrenSample = childEntries.slice(0, 24);
    }
  } catch {
    // Target may only exist in browser-scanned tree or be inaccessible
  }

  return { siblings, childrenSample, symlinkTargetProtected, symlinkTarget };
}

async function runGeminiFileAnalysis(params: {
  apiKey: string;
  targetPath: string;
  name: string;
  isDir: boolean;
  size: number;
  os: OperatingSystem;
  category?: string;
  extension?: string;
  fileCount?: number;
  siblings: string[];
  childrenSample: string[];
  safety: SafetyAssessment;
}): Promise<Omit<FileAnalysisSummary, 'usedMode' | 'requestedMode' | 'model' | 'fallbackReason' | 'safety' | 'analyzedAt'>> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const prompt = [
    `Analyze this ${params.isDir ? 'directory' : 'file'} before the user decides whether to delete it.`,
    `OS: ${params.os}`,
    `Path: ${params.targetPath}`,
    `Name: ${params.name}`,
    `Size: ${params.size} bytes`,
    params.extension ? `Extension: ${params.extension}` : null,
    params.category ? `Detected category: ${params.category}` : null,
    params.fileCount ? `Contains roughly ${params.fileCount} files` : null,
    params.siblings.length > 0 ? `Nearby sibling items: ${params.siblings.slice(0, 16).join(', ')}` : null,
    params.childrenSample.length > 0 ? `Items inside this folder: ${params.childrenSample.slice(0, 16).join(', ')}` : null,
    `Safety engine verdict: ${params.safety.verdict} (${params.safety.title})`,
  ]
    .filter(Boolean)
    .join('\n');

  const interaction = await withTimeout(
    ai.interactions.create({
      model: AI_MODEL,
      system_instruction:
        'You are a senior systems engineer inside DiskScope, a desktop storage analyzer and safe cleaner. Explain clearly and concisely in plain English what a file or folder is, which software owns or uses it, its purpose for that software, what dependencies rely on it, and the exact effect of deleting it (including whether apps can crash or regenerate it). Be accurate and cautious — never tell a user a critical OS or runtime file is safe to delete.',
      input: prompt,
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            whatIsIt: { type: 'string', description: '1-2 sentence explanation of what this file or directory is.' },
            associatedSoftware: { type: 'string', description: 'Software, framework, or OS component that owns or uses it.' },
            purpose: { type: 'string', description: 'What purpose this file/folder serves for that software.' },
            dependencies: {
              type: 'array',
              items: { type: 'string' },
              description: '2-4 short items naming software components, libraries, or features that depend on it.',
            },
            deletionEffect: { type: 'string', description: 'Exact consequence if the user deletes it.' },
            recommendation: { type: 'string', description: 'Clear 1-sentence recommendation (Safe to delete / Review carefully / Keep / Blocked).' },
            regeneratesAutomatically: { type: 'boolean', description: 'Whether the owning software automatically recreates this if deleted.' },
          },
          required: [
            'whatIsIt',
            'associatedSoftware',
            'purpose',
            'dependencies',
            'deletionEffect',
            'recommendation',
            'regeneratesAutomatically',
          ],
        },
      },
    }),
    12000,
    'Gemini analysis',
  );

  const rawJson = interaction.output_text?.trim();
  if (!rawJson) {
    throw new Error('AI returned an empty response.');
  }
  const parsed = JSON.parse(rawJson) as {
    whatIsIt?: string;
    associatedSoftware?: string;
    purpose?: string;
    dependencies?: string[];
    deletionEffect?: string;
    recommendation?: string;
    regeneratesAutomatically?: boolean;
  };

  if (!parsed.whatIsIt || !parsed.deletionEffect) {
    throw new Error('AI response was incomplete.');
  }

  return {
    path: params.targetPath,
    name: params.name,
    isDir: params.isDir,
    size: params.size,
    whatIsIt: String(parsed.whatIsIt),
    associatedSoftware: String(parsed.associatedSoftware || params.safety.associatedSoftware || 'Unknown software'),
    purpose: String(parsed.purpose || params.safety.reason),
    dependencies: Array.isArray(parsed.dependencies) && parsed.dependencies.length > 0
      ? parsed.dependencies.slice(0, 6).map((d) => String(d))
      : params.safety.dependencies,
    deletionEffect:
      params.safety.verdict === 'blocked'
        ? params.safety.deletionEffect
        : String(parsed.deletionEffect),
    recommendation:
      params.safety.verdict === 'blocked'
        ? 'Blocked — DiskScope prevents deleting this critical file.'
        : String(parsed.recommendation || 'Review carefully before deleting.'),
    regeneratesAutomatically:
      params.safety.verdict === 'blocked' ? false : Boolean(parsed.regeneratesAutomatically),
  };
}

function getHostOS(): OperatingSystem {
  const p = process.platform;
  if (p === 'win32') return 'windows';
  if (p === 'darwin') return 'macos';
  return 'linux';
}

interface TrashRecord {
  entryId: string;
  items: Array<{ originalPath: string; trashPath: string; isDir: boolean; size: number }>;
}

const serverTrashRecords = new Map<string, TrashRecord>();

// Real-time I/O byte tracker incremented strictly by real disk operations in this server.
const ioTracker = {
  readBytes: 0,
  writeBytes: 0,
  readOps: 0,
  writeOps: 0,
  scanBytes: 0,
};

let cachedDevices: DevicesResponse | null = null;
let cachedDevicesAt = 0;

function emptyHealth(summary: string): SmartHealthInfo {
  return {
    status: 'unavailable',
    source: 'none',
    summary,
    temperatureC: null,
    wearPercent: null,
    powerOnHours: null,
    powerCycles: null,
    reallocatedSectors: null,
    uncorrectableErrors: null,
    mediaErrors: null,
    hostReadsBytes: null,
    hostWritesBytes: null,
    firmware: null,
  };
}

function calcPct(used: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

async function getStatFsBytes(targetPath: string): Promise<{ total: number; used: number; free: number } | null> {
  try {
    const stat = await fsp.statfs(targetPath);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    const used = Math.max(0, total - free);
    return { total, used, free };
  } catch {
    return null;
  }
}

interface DfMount {
  source: string;
  fileSystem: string;
  mountPath: string;
  total: number;
  used: number;
  free: number;
  isReadOnly: boolean;
}

function extractJsonFromOutput(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return '';
  const firstArr = cleaned.indexOf('[');
  const firstObj = cleaned.indexOf('{');
  let start = -1;
  if (firstArr >= 0 && firstObj >= 0) start = Math.min(firstArr, firstObj);
  else start = Math.max(firstArr, firstObj);
  if (start < 0) return '';
  return cleaned.slice(start);
}

interface WinPerfSample {
  timestamp: number;
  disks: Array<{
    name: string;
    readBps: number;
    writeBps: number;
    readIops: number;
    writeIops: number;
  }>;
  temps: Record<string, number>;
}

// Single persistent PowerShell process on Windows for low-CPU, real-time per-disk throughput & temperature
class WindowsTelemetryCollector {
  private proc: ChildProcess | null = null;
  private subscribers = 0;
  private buffer = '';
  private latest: WinPerfSample | null = null;
  private listeners = new Set<(sample: WinPerfSample) => void>();
  private cleanupRegistered = false;

  subscribe(cb: (sample: WinPerfSample) => void): () => void {
    this.subscribers++;
    this.listeners.add(cb);
    if (!this.proc) this.start();
    if (!this.cleanupRegistered) {
      this.cleanupRegistered = true;
      process.once('exit', () => this.stop());
    }
    return () => {
      this.subscribers = Math.max(0, this.subscribers - 1);
      this.listeners.delete(cb);
      if (this.subscribers === 0) this.stop();
    };
  }

  getLatest(): WinPerfSample | null {
    return this.latest;
  }

  private start() {
    if (this.proc || getHostOS() !== 'windows') return;
    const script = `
      $ErrorActionPreference = 'SilentlyContinue'
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      $tick = 0
      $cachedTemps = @{}
      while ($true) {
        $disks = @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | ForEach-Object {
          @{
            name = [string]$_.Name
            r = [double]$_.DiskReadBytesPersec
            w = [double]$_.DiskWriteBytesPersec
            ri = [double]$_.DiskReadsPersec
            wi = [double]$_.DiskWritesPersec
          }
        })
        if (($tick % 10) -eq 0) {
          $newTemps = @{}
          foreach ($pd in @(Get-PhysicalDisk)) {
            $rel = $null
            try { $rel = Get-StorageReliabilityCounter -PhysicalDisk $pd -ErrorAction SilentlyContinue } catch {}
            if ($rel -and $rel.Temperature -gt 0 -and $rel.Temperature -lt 150) {
              $newTemps[[string]$pd.DeviceId] = [int]$rel.Temperature
            }
          }
          $cachedTemps = $newTemps
        }
        $tick++
        $out = @{
          ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
          disks = $disks
          temps = $cachedTemps
        } | ConvertTo-Json -Compress -Depth 4
        Write-Output $out
        Start-Sleep -Milliseconds 1000
      }
    `;
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      this.proc = child;
      this.buffer = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        this.buffer += chunk;
        const lines = this.buffer.split(/\r?\n/);
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
          const jsonStr = extractJsonFromOutput(line);
          if (!jsonStr) continue;
          try {
            const parsed = JSON.parse(jsonStr);
            const sample: WinPerfSample = {
              timestamp: typeof parsed.ts === 'number' ? parsed.ts : Date.now(),
              disks: (Array.isArray(parsed.disks) ? parsed.disks : parsed.disks ? [parsed.disks] : []).map(
                (d: { name?: string; r?: number; w?: number; ri?: number; wi?: number }) => ({
                  name: String(d?.name ?? ''),
                  readBps: Math.max(0, Number(d?.r) || 0),
                  writeBps: Math.max(0, Number(d?.w) || 0),
                  readIops: Math.max(0, Number(d?.ri) || 0),
                  writeIops: Math.max(0, Number(d?.wi) || 0),
                }),
              ),
              temps: parsed.temps && typeof parsed.temps === 'object' ? parsed.temps : {},
            };
            this.latest = sample;
            for (const fn of this.listeners) fn(sample);
          } catch {
            // Skip malformed line
          }
        }
      });
      child.on('exit', () => {
        if (this.proc === child) this.proc = null;
      });
      child.on('error', () => {
        if (this.proc === child) this.proc = null;
      });
    } catch {
      this.proc = null;
    }
  }

  stop() {
    if (!this.proc) return;
    try {
      this.proc.kill();
    } catch {
      // Ignore
    }
    this.proc = null;
    this.buffer = '';
  }
}

const windowsTelemetry = new WindowsTelemetryCollector();

async function probeWindowsSmartCtl(diskIndex: string): Promise<SmartHealthInfo | null> {
  if (!/^\d+$/.test(diskIndex)) return null;
  try {
    const { stdout } = await execFileAsync('smartctl', ['-j', '-H', '-A', '-i', `/dev/pd${diskIndex}`], {
      timeout: 3500,
      windowsHide: true,
    });
    const jsonStr = extractJsonFromOutput(stdout);
    if (!jsonStr) return null;
    const j = JSON.parse(jsonStr);
    const passed = j?.smart_status?.passed;
    const temp = typeof j?.temperature?.current === 'number' && j.temperature.current > 0 ? j.temperature.current : null;
    const nvmeLog = j?.nvme_smart_health_information_log;
    const wear = typeof nvmeLog?.percentage_used === 'number' ? nvmeLog.percentage_used : null;
    const poh =
      typeof j?.power_on_time?.hours === 'number'
        ? j.power_on_time.hours
        : typeof nvmeLog?.power_on_hours === 'number'
          ? nvmeLog.power_on_hours
          : null;
    const cycles =
      typeof j?.power_cycle_count === 'number'
        ? j.power_cycle_count
        : typeof nvmeLog?.power_cycles === 'number'
          ? nvmeLog.power_cycles
          : null;
    const mediaErrors = typeof nvmeLog?.media_errors === 'number' ? nvmeLog.media_errors : null;
    let realloc: number | null = null;
    let uncorr: number | null = null;
    if (Array.isArray(j?.ata_smart_attributes?.table)) {
      for (const a of j.ata_smart_attributes.table) {
        if (a?.id === 5 && typeof a?.raw?.value === 'number') realloc = a.raw.value;
        if ((a?.id === 187 || a?.id === 198) && typeof a?.raw?.value === 'number') {
          uncorr = (uncorr ?? 0) + a.raw.value;
        }
      }
    }
    if (passed === undefined && temp === null && wear === null && poh === null) return null;
    const status: HealthStatus =
      passed === false
        ? 'critical'
        : (realloc ?? 0) > 0 || (mediaErrors ?? 0) > 0 || (wear ?? 0) >= 90 || (temp ?? 0) >= 65
          ? 'warning'
          : passed === true
            ? 'healthy'
            : 'unavailable';
    return {
      status,
      source: 'smartctl',
      summary:
        status === 'healthy'
          ? 'SMART self-assessment passed (smartctl)'
          : status === 'warning'
            ? 'Warning threshold reached on SMART attributes'
            : status === 'critical'
              ? 'SMART reported imminent failure — back up immediately'
              : 'SMART telemetry read via smartctl',
      temperatureC: temp,
      wearPercent: wear,
      powerOnHours: poh,
      powerCycles: cycles,
      reallocatedSectors: realloc,
      uncorrectableErrors: uncorr,
      mediaErrors,
      hostReadsBytes: typeof nvmeLog?.data_units_read === 'number' ? nvmeLog.data_units_read * 512_000 : null,
      hostWritesBytes: typeof nvmeLog?.data_units_written === 'number' ? nvmeLog.data_units_written * 512_000 : null,
      firmware: typeof j?.firmware_version === 'string' ? j.firmware_version : null,
    };
  } catch {
    return null;
  }
}

async function readProcMountsFallback(): Promise<DfMount[]> {
  const mounts: DfMount[] = [];
  const seen = new Set<string>();
  const skipTypes = new Set(['proc', 'sysfs', 'devpts', 'cgroup', 'cgroup2', 'mqueue', 'securityfs', 'debugfs', 'tracefs', 'pstore', 'configfs', 'fusectl', 'binfmt_misc', 'hugetlbfs']);

  try {
    const raw = await fsp.readFile('/proc/mounts', 'utf8');
    for (const line of raw.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const source = parts[0];
      const mountPath = parts[1].replace(/\\040/g, ' ');
      const fsType = parts[2];
      if (!mountPath || seen.has(mountPath) || skipTypes.has(fsType)) continue;
      if (
        mountPath === '/dev' ||
        mountPath === '/dev/shm' ||
        mountPath.startsWith('/dev/') ||
        mountPath.startsWith('/proc') ||
        mountPath.startsWith('/sys')
      ) {
        continue;
      }

      const fsBytes = await getStatFsBytes(mountPath);
      if (!fsBytes || fsBytes.total <= 0) continue;
      seen.add(mountPath);

      let isReadOnly = false;
      try {
        await fsp.access(mountPath, fs.constants.W_OK);
      } catch {
        isReadOnly = true;
      }

      mounts.push({
        source,
        fileSystem: fsType,
        mountPath,
        total: fsBytes.total,
        used: fsBytes.used,
        free: fsBytes.free,
        isReadOnly,
      });
    }
  } catch {
    // /proc/mounts unavailable
  }

  return mounts;
}

async function readUnixMounts(): Promise<DfMount[]> {
  const hostOs = getHostOS();
  let stdout = '';
  let hasTypeCol = hostOs !== 'macos';

  if (hasTypeCol) {
    try {
      const res = await execFileAsync('df', ['-PkT'], { timeout: 5000 });
      stdout = res.stdout;
    } catch (err) {
      stdout = (err as { stdout?: string })?.stdout ?? '';
    }
  }

  if (!stdout.trim()) {
    hasTypeCol = false;
    try {
      const res = await execFileAsync('df', ['-Pk'], { timeout: 5000 });
      stdout = res.stdout;
    } catch (err) {
      stdout = (err as { stdout?: string })?.stdout ?? '';
    }
  }

  const mounts: DfMount[] = [];
  const seen = new Set<string>();
  const lines = stdout.split('\n').slice(1);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (hasTypeCol ? parts.length < 7 : parts.length < 6) continue;
    const source = parts[0];
    const fsType = hasTypeCol ? parts[1] : source === 'none' ? 'overlay' : source.split('/').pop() || 'fs';
    const blocksKb = Number(hasTypeCol ? parts[2] : parts[1]);
    const usedKb = Number(hasTypeCol ? parts[3] : parts[2]);
    const availKb = Number(hasTypeCol ? parts[4] : parts[3]);
    const mountPath = parts.slice(hasTypeCol ? 6 : 5).join(' ');
    if (!mountPath || seen.has(mountPath)) continue;
    if (
      mountPath === '/dev' ||
      mountPath === '/dev/shm' ||
      mountPath.startsWith('/proc') ||
      mountPath.startsWith('/sys')
    ) {
      continue;
    }
    if (!Number.isFinite(blocksKb) || blocksKb <= 0) continue;
    seen.add(mountPath);

    let isReadOnly = false;
    try {
      await fsp.access(mountPath, fs.constants.W_OK);
    } catch {
      isReadOnly = true;
    }

    mounts.push({
      source,
      fileSystem: fsType,
      mountPath,
      total: blocksKb * 1024,
      used: usedKb * 1024,
      free: availKb * 1024,
      isReadOnly,
    });
  }

  // Fallback to pure Node.js /proc/mounts + statfs if df failed or returned empty (e.g. minimal/BusyBox container)
  if (mounts.length === 0 && hostOs === 'linux') {
    const procMounts = await readProcMountsFallback();
    for (const m of procMounts) {
      if (!seen.has(m.mountPath)) {
        seen.add(m.mountPath);
        mounts.push(m);
      }
    }
  }

  return mounts;
}

async function readLinuxSysfsTemp(devName: string): Promise<number | null> {
  const base = path.join('/sys/block', devName, 'device');
  const candidates = [path.join(base, 'hwmon')];
  try {
    for (const hwmonRoot of candidates) {
      const dirs = await fsp.readdir(hwmonRoot);
      for (const d of dirs) {
        const tempFile = path.join(hwmonRoot, d, 'temp1_input');
        try {
          const raw = await fsp.readFile(tempFile, 'utf8');
          const milli = Number(raw.trim());
          if (Number.isFinite(milli) && milli > 0 && milli < 200_000) {
            return Math.round(milli / 1000);
          }
        } catch {
          // Try next
        }
      }
    }
  } catch {
    // No hwmon exposed
  }
  return null;
}

async function probeLinuxSmart(devPath: string, devName: string): Promise<SmartHealthInfo> {
  const sysTemp = await readLinuxSysfsTemp(devName);

  // Attempt smartctl JSON first
  try {
    const { stdout } = await execFileAsync('smartctl', ['-j', '-H', '-A', '-i', devPath], {
      timeout: 4500,
    });
    const j = JSON.parse(stdout);
    const passed = j?.smart_status?.passed;
    const temp = typeof j?.temperature?.current === 'number' ? j.temperature.current : sysTemp;
    const nvmeLog = j?.nvme_smart_health_information_log;
    const wear =
      typeof nvmeLog?.percentage_used === 'number' ? nvmeLog.percentage_used : null;
    const poh =
      typeof j?.power_on_time?.hours === 'number'
        ? j.power_on_time.hours
        : typeof nvmeLog?.power_on_hours === 'number'
          ? nvmeLog.power_on_hours
          : null;
    const cycles =
      typeof j?.power_cycle_count === 'number'
        ? j.power_cycle_count
        : typeof nvmeLog?.power_cycles === 'number'
          ? nvmeLog.power_cycles
          : null;
    const mediaErrors =
      typeof nvmeLog?.media_errors === 'number' ? nvmeLog.media_errors : null;

    let realloc: number | null = null;
    let uncorr: number | null = null;
    const attrs = j?.ata_smart_attributes?.table;
    if (Array.isArray(attrs)) {
      for (const a of attrs) {
        if (a?.id === 5 && typeof a?.raw?.value === 'number') realloc = a.raw.value;
        if ((a?.id === 187 || a?.id === 198) && typeof a?.raw?.value === 'number') {
          uncorr = (uncorr ?? 0) + a.raw.value;
        }
      }
    }

    const status: HealthStatus =
      passed === false
        ? 'critical'
        : (realloc ?? 0) > 0 || (mediaErrors ?? 0) > 0 || (wear ?? 0) >= 90 || (temp ?? 0) >= 65
          ? 'warning'
          : passed === true
            ? 'healthy'
            : 'unavailable';

    return {
      status,
      source: 'smartctl',
      summary:
        status === 'healthy'
          ? 'SMART self-assessment passed'
          : status === 'warning'
            ? 'Warning threshold reached on SMART attributes'
            : status === 'critical'
              ? 'SMART reported imminent failure — back up immediately'
              : 'SMART attributes unavailable',
      temperatureC: temp,
      wearPercent: wear,
      powerOnHours: poh,
      powerCycles: cycles,
      reallocatedSectors: realloc,
      uncorrectableErrors: uncorr,
      mediaErrors,
      hostReadsBytes:
        typeof nvmeLog?.data_units_read === 'number'
          ? nvmeLog.data_units_read * 512_000
          : null,
      hostWritesBytes:
        typeof nvmeLog?.data_units_written === 'number'
          ? nvmeLog.data_units_written * 512_000
          : null,
      firmware: typeof j?.firmware_version === 'string' ? j.firmware_version : null,
    };
  } catch {
    // Fall back to nvme-cli or sysfs temperature
  }

  if (devName.startsWith('nvme')) {
    try {
      const { stdout } = await execFileAsync('nvme', ['smart-log', devPath, '-o', 'json'], {
        timeout: 4000,
      });
      const n = JSON.parse(stdout);
      const tempK = typeof n?.temperature === 'number' ? n.temperature : null;
      const temp = tempK && tempK > 200 ? Math.round(tempK - 273.15) : sysTemp;
      const wear = typeof n?.percent_used === 'number' ? n.percent_used : null;
      const mediaErr = typeof n?.media_errors === 'number' ? n.media_errors : null;
      const critWarn = typeof n?.critical_warning === 'number' ? n.critical_warning : 0;
      const status: HealthStatus =
        critWarn > 0 ? 'critical' : (wear ?? 0) >= 90 || (mediaErr ?? 0) > 0 ? 'warning' : 'healthy';
      return {
        status,
        source: 'nvme-cli',
        summary:
          status === 'healthy'
            ? 'NVMe SMART log healthy'
            : status === 'warning'
              ? 'NVMe wear or media error warning'
              : 'NVMe critical warning active',
        temperatureC: temp,
        wearPercent: wear,
        powerOnHours: typeof n?.power_on_hours === 'number' ? n.power_on_hours : null,
        powerCycles: typeof n?.power_cycles === 'number' ? n.power_cycles : null,
        reallocatedSectors: null,
        uncorrectableErrors: null,
        mediaErrors: mediaErr,
        hostReadsBytes:
          typeof n?.data_units_read === 'number' ? n.data_units_read * 512_000 : null,
        hostWritesBytes:
          typeof n?.data_units_written === 'number' ? n.data_units_written * 512_000 : null,
        firmware: null,
      };
    } catch {
      // Fall through
    }
  }

  if (sysTemp !== null) {
    return {
      ...emptyHealth('Thermal sensor readable; install smartctl for full SMART diagnostics.'),
      source: 'sysfs',
      temperatureC: sysTemp,
    };
  }

  return emptyHealth('SMART diagnostics require smartctl/nvme-cli or administrator privileges.');
}

interface LsblkNode {
  name?: string;
  kname?: string;
  type?: string;
  size?: number | string;
  model?: string | null;
  serial?: string | null;
  tran?: string | null;
  rota?: boolean | number;
  rm?: boolean | number;
  fstype?: string | null;
  mountpoint?: string | null;
  label?: string | null;
  children?: LsblkNode[];
}

function collectLsblkPartitions(
  node: LsblkNode,
  mountMap: Map<string, DfMount>,
  out: LogicalDriveInfo[],
) {
  if (node.mountpoint && node.mountpoint !== '[SWAP]') {
    const df = mountMap.get(node.mountpoint);
    const total = df?.total || Number(node.size || 0);
    const used = df?.used ?? 0;
    const free = df?.free ?? Math.max(0, total - used);
    out.push({
      id: `part:${node.kname || node.name}:${node.mountpoint}`,
      label: node.label || (node.mountpoint === '/' ? 'Root (/)' : node.mountpoint),
      devicePath: `/dev/${node.kname || node.name}`,
      mountPath: node.mountpoint,
      fileSystem: node.fstype || df?.fileSystem || 'unknown',
      totalCapacityBytes: total,
      usedBytes: used,
      freeBytes: free,
      allocatedPercent: calcPct(used, total),
      isSystem: node.mountpoint === '/' || node.mountpoint.startsWith('/boot'),
      isReadOnly: df?.isReadOnly ?? false,
    });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectLsblkPartitions(child, mountMap, out);
    }
  }
}

async function discoverStorageDevices(): Promise<DevicesResponse> {
  const hostOs = getHostOS();
  const cwd = path.resolve(process.cwd());
  const home = path.resolve(os.homedir());
  const tmp = path.resolve(os.tmpdir());
  const kernel = os.release();
  const virtualizedHint = /gvisor|microsoft|wsl/i.test(kernel);

  const devices: StorageDeviceInfo[] = [];
  let sensorNote: string | null = null;

  if (hostOs === 'windows') {
    const mappedLetters = new Set<string>();
    try {
      const psScript = `
        $ErrorActionPreference = 'SilentlyContinue'
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8

        # Optional WMI root/wmi SMART attribute fallback (works on SATA/NVMe when run elevated)
        $wmiSmart = @{}
        $wmiFail = @{}
        try {
          foreach ($fp in @(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction SilentlyContinue)) {
            $wmiFail[[string]$fp.InstanceName] = [bool]$fp.PredictFailure
          }
          foreach ($sd in @(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_ATAPISmartData -ErrorAction SilentlyContinue)) {
            $raw = $sd.VendorSpecific
            if ($raw -and $raw.Length -ge 362) {
              $parsed = @{ Temp = $null; Poh = $null; Cycles = $null; Realloc = $null; Uncorr = $null; Wear = $null }
              for ($i = 2; $i + 11 -lt 362; $i += 12) {
                $id = [int]$raw[$i]
                if ($id -eq 0) { continue }
                $val = [int64]$raw[$i + 5] + ([int64]$raw[$i + 6] -shl 8) + ([int64]$raw[$i + 7] -shl 16) + ([int64]$raw[$i + 8] -shl 24)
                $norm = [int]$raw[$i + 3]
                if ($id -eq 194 -or $id -eq 190) {
                  $t = [int]($raw[$i + 5])
                  if ($t -gt 0 -and $t -lt 120) { $parsed.Temp = $t }
                } elseif ($id -eq 9) {
                  $parsed.Poh = $val
                } elseif ($id -eq 12) {
                  $parsed.Cycles = $val
                } elseif ($id -eq 5) {
                  $parsed.Realloc = $val
                } elseif ($id -eq 198 -or $id -eq 187) {
                  if ($null -eq $parsed.Uncorr) { $parsed.Uncorr = $val } else { $parsed.Uncorr += $val }
                } elseif ($id -eq 231 -or $id -eq 233) {
                  if ($norm -ge 0 -and $norm -le 100) { $parsed.Wear = 100 - $norm }
                }
              }
              $wmiSmart[[string]$sd.InstanceName] = $parsed
            }
          }
        } catch {}

        # Build physical disk lookup from Get-PhysicalDisk (provides SSD/HDD MediaType & BusType & SMART)
        $physMap = @{}
        foreach ($pd in @(Get-PhysicalDisk)) {
          $rel = $null
          try { $rel = Get-StorageReliabilityCounter -PhysicalDisk $pd -ErrorAction SilentlyContinue } catch {}
          $key = [string]$pd.DeviceId
          $physMap[$key] = @{
            FriendlyName = [string]$pd.FriendlyName
            MediaType = [string]$pd.MediaType
            BusType = [string]$pd.BusType
            Size = [int64]$pd.Size
            Serial = [string]$pd.SerialNumber
            Firmware = [string]$pd.FirmwareVersion
            HealthStatus = [string]$pd.HealthStatus
            Temp = if ($rel -and $rel.Temperature -gt 0 -and $rel.Temperature -lt 150) { [int]$rel.Temperature } else { $null }
            Wear = if ($rel -and $null -ne $rel.Wear) { [int]$rel.Wear } else { $null }
            PowerOnHours = if ($rel -and $null -ne $rel.PowerOnHours) { [int64]$rel.PowerOnHours } else { $null }
            PowerCycles = $null
            Realloc = $null
            ReadErr = if ($rel -and $null -ne $rel.ReadErrorsUncorrected) { [int64]$rel.ReadErrorsUncorrected } else { $null }
            WriteErr = if ($rel -and $null -ne $rel.WriteErrorsUncorrected) { [int64]$rel.WriteErrorsUncorrected } else { $null }
          }
        }

        # Enumerate ALL disks via Win32_DiskDrive (works without admin rights, includes USB/SD/external)
        $disks = @()
        $cimDisks = @(Get-CimInstance Win32_DiskDrive)
        foreach ($cd in $cimDisks) {
          $idx = [string]$cd.Index
          $meta = $physMap[$idx]
          $parts = @()
          foreach ($dp in @(Get-CimAssociatedInstance -InputObject $cd -ResultClassName Win32_DiskPartition)) {
            foreach ($ld in @(Get-CimAssociatedInstance -InputObject $dp -ResultClassName Win32_LogicalDisk)) {
              if ($ld -and $ld.DeviceID) {
                $parts += [PSCustomObject]@{
                  Letter = ([string]$ld.DeviceID).TrimEnd(':')
                  Label = [string]$ld.VolumeName
                  FileSystem = [string]$ld.FileSystem
                  Size = [int64]$ld.Size
                  Free = [int64]$ld.FreeSpace
                  DriveType = [int]$ld.DriveType
                }
              }
            }
          }

          # Fallback: match partitions via Get-Partition if CIM association returned empty
          if ($parts.Count -eq 0 -and $idx -match '^\\d+$') {
            foreach ($pt in @(Get-Partition -DiskNumber ([uint32]$idx) -ErrorAction SilentlyContinue)) {
              $vol = $pt | Get-Volume -ErrorAction SilentlyContinue
              if ($vol -and $vol.DriveLetter) {
                $parts += [PSCustomObject]@{
                  Letter = [string]$vol.DriveLetter
                  Label = [string]$vol.FileSystemLabel
                  FileSystem = [string]$vol.FileSystem
                  Size = [int64]$vol.Size
                  Free = [int64]$vol.SizeRemaining
                  DriveType = 3
                }
              }
            }
          }

          # Enrich missing SMART attributes via WMI root\wmi match on PNPDeviceID prefix
          $pnp = [string]$cd.PNPDeviceID
          $wm = $null
          $wf = $null
          if ($pnp) {
            foreach ($k in $wmiSmart.Keys) {
              if ($k -like "$pnp*" -or $pnp -like "$k*") { $wm = $wmiSmart[$k]; break }
            }
            foreach ($k in $wmiFail.Keys) {
              if ($k -like "$pnp*" -or $pnp -like "$k*") { $wf = $wmiFail[$k]; break }
            }
          }
          $effTemp = if ($meta -and $null -ne $meta.Temp) { $meta.Temp } elseif ($wm -and $null -ne $wm.Temp) { $wm.Temp } else { $null }
          $effWear = if ($meta -and $null -ne $meta.Wear) { $meta.Wear } elseif ($wm -and $null -ne $wm.Wear) { $wm.Wear } else { $null }
          $effPoh = if ($meta -and $null -ne $meta.PowerOnHours) { $meta.PowerOnHours } elseif ($wm -and $null -ne $wm.Poh) { $wm.Poh } else { $null }
          $effCycles = if ($wm -and $null -ne $wm.Cycles) { $wm.Cycles } else { $null }
          $effRealloc = if ($wm -and $null -ne $wm.Realloc) { $wm.Realloc } else { $null }
          $effUncorr = if ($meta -and ($null -ne $meta.ReadErr -or $null -ne $meta.WriteErr)) {
            [int64](if ($meta.ReadErr) { $meta.ReadErr } else { 0 }) + [int64](if ($meta.WriteErr) { $meta.WriteErr } else { 0 })
          } elseif ($wm -and $null -ne $wm.Uncorr) { $wm.Uncorr } else { $null }
          $effHealth = if ($wf -eq $true) { 'Pred Fail' } elseif ($meta -and $meta.HealthStatus) { $meta.HealthStatus } else { [string]$cd.Status }

          $disks += [PSCustomObject]@{
            DeviceId = $idx
            FriendlyName = if ($meta -and $meta.FriendlyName) { $meta.FriendlyName } else { [string]$cd.Model }
            InterfaceType = [string]$cd.InterfaceType
            CimMediaType = [string]$cd.MediaType
            MediaType = if ($meta -and $meta.MediaType) { $meta.MediaType } else { [string]$cd.MediaType }
            BusType = if ($meta -and $meta.BusType) { $meta.BusType } else { [string]$cd.InterfaceType }
            Size = if ($meta -and $meta.Size -gt 0) { $meta.Size } else { [int64]$cd.Size }
            Serial = if ($meta -and $meta.Serial) { $meta.Serial } else { [string]$cd.SerialNumber }
            Firmware = if ($meta -and $meta.Firmware) { $meta.Firmware } else { [string]$cd.FirmwareRevision }
            HealthStatus = $effHealth
            Temp = $effTemp
            Wear = $effWear
            PowerOnHours = $effPoh
            PowerCycles = $effCycles
            Realloc = $effRealloc
            Uncorr = $effUncorr
            ReadErr = if ($meta) { $meta.ReadErr } else { $null }
            WriteErr = if ($meta) { $meta.WriteErr } else { $null }
            Partitions = @($parts)
          }
        }

        # Also return ALL logical disks (fixed, removable USB/SD, network) so none are ever missed
        $logicalAll = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3,4 -and $_.Size -gt 0 } | ForEach-Object {
          [PSCustomObject]@{
            Letter = ([string]$_.DeviceID).TrimEnd(':')
            Label = [string]$_.VolumeName
            FileSystem = [string]$_.FileSystem
            Size = [int64]$_.Size
            Free = [int64]$_.FreeSpace
            DriveType = [int]$_.DriveType
          }
        })

        ConvertTo-Json -InputObject @{ disks = $disks; logical = $logicalAll } -Depth 6 -Compress
      `;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      );
      const jsonStr = extractJsonFromOutput(stdout);
      const root = jsonStr ? JSON.parse(jsonStr) : { disks: [], logical: [] };
      const list = Array.isArray(root?.disks) ? root.disks : root?.disks ? [root.disks] : [];
      const allLogical = Array.isArray(root?.logical)
        ? root.logical
        : root?.logical
          ? [root.logical]
          : [];

      for (const d of list) {
        if (!d?.FriendlyName && !d?.DeviceId) continue;
        const devIdx = String(d.DeviceId ?? devices.length);
        const bus = String(d.BusType || d.InterfaceType || 'SATA');
        const media = String(d.MediaType || d.CimMediaType || 'Unspecified');
        const rawName = String(d.FriendlyName || `Disk ${devIdx}`).trim();
        const isInternalBus = /\b(nvme|sata|raid|sas|ide|pcie)\b/i.test(bus);
        const isExternal = isInternalBus
          ? false
          : /usb|thunderbolt|sd|mmc|removable|external/i.test(`${bus} ${d.InterfaceType ?? ''} ${media}`);
        const kind: DriveType = isExternal
          ? 'external'
          : /nvme/i.test(`${bus} ${rawName}`)
            ? 'nvme'
            : /ssd|solid state/i.test(`${media} ${rawName}`)
              ? 'ssd'
              : /hdd|hard disk|fixed hard/i.test(media) && !/ssd|nvme/i.test(rawName)
                ? 'hdd'
                : 'ssd';

        const rawParts = Array.isArray(d.Partitions)
          ? d.Partitions
          : d.Partitions
            ? [d.Partitions]
            : [];
        const logicalDrives: LogicalDriveInfo[] = [];
        for (const p of rawParts as Array<{ Letter?: string; Label?: string; FileSystem?: string; Size?: number; Free?: number }>) {
          const letter = String(p?.Letter || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1);
          if (!letter || mappedLetters.has(letter)) continue;
          mappedLetters.add(letter);
          const total = Number(p.Size || 0);
          const free = Number(p.Free || 0);
          const used = Math.max(0, total - free);
          const driveRoot = `${letter}:\\`;
          logicalDrives.push({
            id: `win:${letter}`,
            label: p.Label ? `${p.Label} (${letter}:)` : `Local Disk (${letter}:)`,
            devicePath: driveRoot,
            mountPath: driveRoot,
            fileSystem: p.FileSystem || 'NTFS',
            totalCapacityBytes: total,
            usedBytes: used,
            freeBytes: free,
            allocatedPercent: calcPct(used, total),
            isSystem: letter === 'C',
            isReadOnly: false,
          });
        }

        const totalCap = Number(d.Size || logicalDrives.reduce((s, l) => s + l.totalCapacityBytes, 0));
        const usedCap = logicalDrives.reduce((s, l) => s + l.usedBytes, 0);
        const freeCap = logicalDrives.reduce((s, l) => s + l.freeBytes, 0);
        const hs = String(d.HealthStatus || '').toLowerCase();
        let healthStatus: HealthStatus =
          hs === 'healthy' || hs === 'ok'
            ? 'healthy'
            : hs === 'warning' || hs === 'degraded'
              ? 'warning'
              : hs === 'unhealthy' || hs === 'pred fail' || hs === 'error'
                ? 'critical'
                : 'unavailable';
        const tempC = typeof d.Temp === 'number' && d.Temp > 0 ? d.Temp : null;

        let health: SmartHealthInfo = {
          status: healthStatus,
          source: 'powershell',
          summary:
            healthStatus === 'healthy'
              ? tempC === null
                ? 'Windows reported Healthy. Run terminal as Administrator (or install smartctl) for temperature, wear %, and power-on hours.'
                : 'Windows Storage SMART telemetry active'
              : healthStatus === 'warning'
                ? 'Windows Storage reported Warning'
                : healthStatus === 'critical'
                  ? 'Windows Storage reported Unhealthy'
                  : 'Health status unavailable (run as Administrator or install smartctl)',
          temperatureC: tempC,
          wearPercent: typeof d.Wear === 'number' ? d.Wear : null,
          powerOnHours: typeof d.PowerOnHours === 'number' ? d.PowerOnHours : null,
          powerCycles: typeof d.PowerCycles === 'number' ? d.PowerCycles : null,
          reallocatedSectors: typeof d.Realloc === 'number' ? d.Realloc : null,
          uncorrectableErrors:
            typeof d.Uncorr === 'number'
              ? d.Uncorr
              : typeof d.ReadErr === 'number' || typeof d.WriteErr === 'number'
                ? (d.ReadErr || 0) + (d.WriteErr || 0)
                : null,
          mediaErrors: null,
          hostReadsBytes: null,
          hostWritesBytes: null,
          firmware: typeof d.Firmware === 'string' && d.Firmware.trim() ? d.Firmware.trim() : null,
        };

        // Optional smartctl enrichment on Windows when temp or SMART details are missing
        if (health.temperatureC === null || health.powerOnHours === null) {
          const smart = await probeWindowsSmartCtl(devIdx);
          if (smart) {
            health = {
              ...health,
              ...smart,
              status: smart.status !== 'unavailable' ? smart.status : health.status,
              temperatureC: smart.temperatureC ?? health.temperatureC,
              wearPercent: smart.wearPercent ?? health.wearPercent,
              firmware: smart.firmware ?? health.firmware,
            };
          }
        }

        devices.push({
          id: `phys:${devIdx}`,
          name: rawName,
          model: rawName,
          devicePath: `\\\\.\\PhysicalDrive${devIdx}`,
          kind,
          busType: bus.toUpperCase(),
          isExternal,
          isVirtual: false,
          serial: typeof d.Serial === 'string' && d.Serial.trim() ? d.Serial.trim() : null,
          totalCapacityBytes: totalCap,
          usedBytes: usedCap,
          freeBytes: freeCap,
          allocatedPercent: calcPct(usedCap, totalCap),
          health,
          logicalDrives,
        });
      }

      // Attach any unmapped real Win32_LogicalDisk volumes (USB/SD/virtual/network) with true filesystem & label
      const unmapped = allLogical.filter((l: { Letter?: string }) => {
        const letter = String(l?.Letter || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1);
        return letter && !mappedLetters.has(letter);
      });
      for (const l of unmapped as Array<{ Letter: string; Label?: string; FileSystem?: string; Size?: number; Free?: number; DriveType?: number }>) {
        const letter = String(l.Letter).replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1);
        mappedLetters.add(letter);
        const total = Number(l.Size || 0);
        const free = Number(l.Free || 0);
        const used = Math.max(0, total - free);
        const driveRoot = `${letter}:\\`;
        const isRemovable = l.DriveType === 2;
        const isNetwork = l.DriveType === 4;
        const isCloudOrVirtual =
          /@|google\s*drive|onedrive|dropbox|icloud|mega|box\s*drive|pcloud|webdav|virtual/i.test(
            String(l.Label || ''),
          );
        const label = l.Label
          ? `${l.Label} (${letter}:)`
          : isNetwork
            ? `Network Drive (${letter}:)`
            : isRemovable
              ? `Removable Drive (${letter}:)`
              : `Local Disk (${letter}:)`;
        devices.push({
          id: `vol:${letter}`,
          name: label,
          model: isCloudOrVirtual
            ? 'Cloud / Virtual Drive'
            : isNetwork
              ? 'Network share'
              : isRemovable
                ? 'Removable volume'
                : 'Logical volume',
          devicePath: driveRoot,
          kind: isCloudOrVirtual || isNetwork ? 'virtual' : isRemovable ? 'external' : 'ssd',
          busType: isCloudOrVirtual
            ? 'CLOUD'
            : isNetwork
              ? 'SMB'
              : isRemovable
                ? 'USB'
                : (l.FileSystem || 'NTFS').toUpperCase(),
          isExternal: isRemovable || isNetwork,
          isVirtual: isNetwork || isCloudOrVirtual,
          serial: null,
          totalCapacityBytes: total,
          usedBytes: used,
          freeBytes: free,
          allocatedPercent: calcPct(used, total),
          health: emptyHealth(
            isCloudOrVirtual
              ? 'Cloud-synced virtual drive; SMART hardware telemetry does not apply.'
              : 'SMART telemetry is not exposed for this logical/removable volume.',
          ),
          logicalDrives: [
            {
              id: `win:${letter}`,
              label,
              devicePath: driveRoot,
              mountPath: driveRoot,
              fileSystem: l.FileSystem || (isCloudOrVirtual ? 'CLOUD' : 'Unknown'),
              totalCapacityBytes: total,
              usedBytes: used,
              freeBytes: free,
              allocatedPercent: calcPct(used, total),
              isSystem: letter === 'C',
              isReadOnly: false,
            },
          ],
        });
      }

      if (devices.length > 0 && devices.every((d) => d.health.temperatureC === null)) {
        sensorNote =
          'Disk temperature & NVMe/SATA wear counters require running your terminal/app as Administrator on Windows (or installing smartmontools). Capacity, health status, and live read/write speeds are active.';
      }
    } catch {
      sensorNote = 'Unable to query Windows disk cmdlets; falling back to drive-letter detection.';
    }

    // Last-resort fallback: enumerate real Windows drive letters via statfs
    if (devices.length === 0) {
      const logicalDrives: LogicalDriveInfo[] = [];
      for (let code = 65; code <= 90; code++) {
        const letter = String.fromCharCode(code);
        const driveRoot = `${letter}:\\`;
        const fsBytes = await getStatFsBytes(driveRoot);
        if (!fsBytes || fsBytes.total <= 0) continue;
        logicalDrives.push({
          id: `win:${letter}`,
          label: `Local Disk (${letter}:)`,
          devicePath: driveRoot,
          mountPath: driveRoot,
          fileSystem: 'NTFS',
          totalCapacityBytes: fsBytes.total,
          usedBytes: fsBytes.used,
          freeBytes: fsBytes.free,
          allocatedPercent: calcPct(fsBytes.used, fsBytes.total),
          isSystem: letter === 'C',
          isReadOnly: false,
        });
      }
      if (logicalDrives.length > 0) {
        const totalCap = logicalDrives.reduce((s, l) => s + l.totalCapacityBytes, 0);
        const usedCap = logicalDrives.reduce((s, l) => s + l.usedBytes, 0);
        const freeCap = logicalDrives.reduce((s, l) => s + l.freeBytes, 0);
        sensorNote =
          sensorNote ??
          'Physical controller metadata requires administrator permissions. Showing detected Windows volumes.';
        devices.push({
          id: 'phys:win-volumes',
          name: 'Windows Storage Volumes',
          model: os.hostname(),
          devicePath: logicalDrives[0].mountPath,
          kind: 'ssd',
          busType: 'LOCAL',
          isExternal: false,
          isVirtual: false,
          serial: null,
          totalCapacityBytes: totalCap,
          usedBytes: usedCap,
          freeBytes: freeCap,
          allocatedPercent: calcPct(usedCap, totalCap),
          health: emptyHealth(sensorNote),
          logicalDrives,
        });
      }
    }
  } else if (hostOs === 'linux') {
    const mounts = await readUnixMounts();
    const mountMap = new Map(mounts.map((m) => [m.mountPath, m]));

    try {
      const { stdout } = await execFileAsync(
        'lsblk',
        ['-J', '-b', '-o', 'NAME,KNAME,PKNAME,TYPE,SIZE,MODEL,SERIAL,TRAN,ROTA,RM,FSTYPE,MOUNTPOINT,LABEL'],
        { timeout: 5000 },
      );
      const parsed = JSON.parse(stdout || '{"blockdevices":[]}');
      const blockDevices: LsblkNode[] = Array.isArray(parsed?.blockdevices)
        ? parsed.blockdevices
        : [];

      for (const bd of blockDevices) {
        if (bd.type !== 'disk') continue;
        const devName = bd.name || bd.kname || 'disk';
        const devPath = `/dev/${devName}`;
        const tran = (bd.tran || '').toLowerCase();
        const isRemovable = bd.rm === true || bd.rm === 1;
        const isRota = bd.rota === true || bd.rota === 1;
        const isExternal =
          isRemovable || tran === 'usb' || tran === 'thunderbolt' || tran === 'mmc';
        const kind: DriveType = isExternal
          ? 'external'
          : tran === 'nvme' || devName.startsWith('nvme')
            ? 'nvme'
            : isRota
              ? 'hdd'
              : 'ssd';

        const logicalDrives: LogicalDriveInfo[] = [];
        collectLsblkPartitions(bd, mountMap, logicalDrives);

        const totalCapacity = Number(bd.size || 0);
        const usedBytes = logicalDrives.reduce((s, l) => s + l.usedBytes, 0);
        const freeBytes = logicalDrives.reduce((s, l) => s + l.freeBytes, 0);
        const health = await probeLinuxSmart(devPath, devName);

        devices.push({
          id: `phys:${devName}`,
          name: (bd.model || devName).trim(),
          model: (bd.model || devName).trim(),
          devicePath: devPath,
          kind,
          busType: (bd.tran || (devName.startsWith('nvme') ? 'NVMe' : 'SATA')).toUpperCase(),
          isExternal,
          isVirtual: false,
          serial: bd.serial?.trim() || null,
          totalCapacityBytes: totalCapacity,
          usedBytes,
          freeBytes,
          allocatedPercent: calcPct(usedBytes, totalCapacity),
          health,
          logicalDrives,
        });
      }
    } catch {
      // lsblk unavailable — will fall back to real mounted filesystems below
    }

    if (devices.length === 0) {
      // Last-resort direct Node.js statfs probe so a running Linux host never reports 0 devices
      if (mounts.length === 0) {
        const probePaths = Array.from(new Set(['/', tmp, cwd]));
        for (const p of probePaths) {
          const fsBytes = await getStatFsBytes(p);
          if (!fsBytes || fsBytes.total <= 0) continue;
          let isReadOnly = false;
          try {
            await fsp.access(p, fs.constants.W_OK);
          } catch {
            isReadOnly = true;
          }
          mounts.push({
            source: p,
            fileSystem: 'fs',
            mountPath: p,
            total: fsBytes.total,
            used: fsBytes.used,
            free: fsBytes.free,
            isReadOnly,
          });
        }
      }

      if (mounts.length > 0) {
        sensorNote = virtualizedHint
          ? `Virtualized kernel (${kernel}) hides physical SSD/HDD controllers, SMART health, and thermal sensors. Showing real mounted filesystems.`
          : 'No physical block devices exposed to this process. Showing real mounted filesystems.';

        const logicalDrives: LogicalDriveInfo[] = mounts.map((m) => ({
          id: `mount:${m.mountPath}`,
          label: m.mountPath === '/' ? 'Root Filesystem (/)' : m.mountPath,
          devicePath: m.source === 'none' ? m.fileSystem : m.source,
          mountPath: m.mountPath,
          fileSystem: m.fileSystem,
          totalCapacityBytes: m.total,
          usedBytes: m.used,
          freeBytes: m.free,
          allocatedPercent: calcPct(m.used, m.total),
          isSystem: m.mountPath === '/',
          isReadOnly: m.isReadOnly,
        }));

        // Deduplicate capacity when overlay/tmp mounts share the same virtual backing pool
        const rootMount = mounts.find((m) => m.mountPath === '/') ?? mounts[0];
        const total = rootMount.total;
        const used = rootMount.used;
        const free = rootMount.free;

        devices.push({
          id: 'virtual:host-fs',
          name: virtualizedHint ? 'Host Virtual Filesystem' : 'Mounted Filesystem Pool',
          model: `${os.hostname()} (${kernel})`,
          devicePath: rootMount.mountPath,
          kind: 'virtual',
          busType: rootMount.fileSystem.toUpperCase(),
          isExternal: false,
          isVirtual: true,
          serial: null,
          totalCapacityBytes: total,
          usedBytes: used,
          freeBytes: free,
          allocatedPercent: calcPct(used, total),
          health: emptyHealth(sensorNote),
          logicalDrives,
        });
      }
    }
  } else {
    // macOS real mounts (separate internal volumes from /Volumes/* external drives)
    const mounts = await readUnixMounts();
    const internalMounts = mounts.filter((m) => !m.mountPath.startsWith('/Volumes/'));
    const externalMounts = mounts.filter((m) => m.mountPath.startsWith('/Volumes/'));

    const toLogical = (m: DfMount): LogicalDriveInfo => ({
      id: `mount:${m.mountPath}`,
      label: m.mountPath === '/' ? 'Macintosh HD (/)' : path.basename(m.mountPath) || m.mountPath,
      devicePath: m.source,
      mountPath: m.mountPath,
      fileSystem: m.fileSystem,
      totalCapacityBytes: m.total,
      usedBytes: m.used,
      freeBytes: m.free,
      allocatedPercent: calcPct(m.used, m.total),
      isSystem: m.mountPath === '/',
      isReadOnly: m.isReadOnly,
    });

    const rootMount = internalMounts.find((m) => m.mountPath === '/') ?? internalMounts[0];
    if (rootMount) {
      devices.push({
        id: 'phys:mac-root',
        name: 'Primary Disk',
        model: rootMount.source,
        devicePath: rootMount.source,
        kind: 'nvme',
        busType: 'APFS',
        isExternal: false,
        isVirtual: false,
        serial: null,
        totalCapacityBytes: rootMount.total,
        usedBytes: rootMount.used,
        freeBytes: rootMount.free,
        allocatedPercent: calcPct(rootMount.used, rootMount.total),
        health: emptyHealth('Install smartmontools (brew install smartmontools) for SMART health & temperature.'),
        logicalDrives: internalMounts.map(toLogical),
      });
    }

    for (const ext of externalMounts) {
      const label = path.basename(ext.mountPath) || ext.mountPath;
      devices.push({
        id: `ext:${ext.mountPath}`,
        name: label,
        model: ext.source,
        devicePath: ext.source,
        kind: 'external',
        busType: 'EXTERNAL',
        isExternal: true,
        isVirtual: false,
        serial: null,
        totalCapacityBytes: ext.total,
        usedBytes: ext.used,
        freeBytes: ext.free,
        allocatedPercent: calcPct(ext.used, ext.total),
        health: emptyHealth('External volume SMART telemetry requires smartmontools or USB-SAT bridge support.'),
        logicalDrives: [toLogical(ext)],
      });
    }
  }

  // Real quick-access directories (workspace, home, tmp)
  const quickCandidates = [
    { label: `Workspace (${path.basename(cwd)})`, dir: cwd },
    { label: `Home (${path.basename(home) || 'home'})`, dir: home },
    { label: 'Temp Directory', dir: tmp },
  ];
  const seenDirs = new Set<string>();
  const quickDirs: QuickDirectoryInfo[] = [];
  for (const q of quickCandidates) {
    if (seenDirs.has(q.dir)) continue;
    try {
      await fsp.access(q.dir, fs.constants.R_OK);
      const fsBytes = await getStatFsBytes(q.dir);
      seenDirs.add(q.dir);
      quickDirs.push({
        id: `dir:${q.dir}`,
        label: q.label,
        mountPath: q.dir,
        fileSystem: hostOs === 'macos' ? 'APFS' : hostOs === 'windows' ? 'NTFS' : 'overlay',
        totalCapacityBytes: fsBytes?.total ?? 0,
        usedBytes: fsBytes?.used ?? 0,
        freeBytes: fsBytes?.free ?? 0,
      });
    } catch {
      // Skip inaccessible directory
    }
  }

  const response: DevicesResponse = {
    os: hostOs,
    hostname: os.hostname(),
    kernel,
    defaultPath: cwd,
    virtualized: devices.length > 0 && devices.every((d) => d.isVirtual),
    sensorNote,
    devices,
    quickDirs,
    scannedAt: Date.now(),
  };

  if (devices.length > 0) {
    cachedDevices = response;
    cachedDevicesAt = Date.now();
  }
  return response;
}

async function readProcSelfIo(): Promise<{ rchar: number; wchar: number; syscr: number; syscw: number } | null> {
  try {
    const raw = await fsp.readFile('/proc/self/io', 'utf8');
    let rchar = 0;
    let wchar = 0;
    let syscr = 0;
    let syscw = 0;
    for (const line of raw.split('\n')) {
      const [k, v] = line.split(':');
      if (!k || !v) continue;
      const n = Number(v.trim());
      if (!Number.isFinite(n)) continue;
      if (k === 'rchar') rchar = n;
      else if (k === 'wchar') wchar = n;
      else if (k === 'syscr') syscr = n;
      else if (k === 'syscw') syscw = n;
    }
    return { rchar, wchar, syscr, syscw };
  } catch {
    return null;
  }
}

interface DiskstatCounter {
  readsCompleted: number;
  sectorsRead: number;
  writesCompleted: number;
  sectorsWritten: number;
}

async function readLinuxDiskstats(knownDevNames: Set<string>): Promise<Map<string, DiskstatCounter> | null> {
  try {
    const raw = await fsp.readFile('/proc/diskstats', 'utf8');
    const map = new Map<string, DiskstatCounter>();
    for (const line of raw.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) continue;
      const name = parts[2];
      if (!knownDevNames.has(name)) continue;
      map.set(name, {
        readsCompleted: Number(parts[3]) || 0,
        sectorsRead: Number(parts[5]) || 0,
        writesCompleted: Number(parts[7]) || 0,
        sectorsWritten: Number(parts[9]) || 0,
      });
    }
    return map;
  } catch {
    return null;
  }
}

async function computeFileSha256(filePath: string, size: number, partialOnly: boolean): Promise<string> {
  if (partialOnly && size > PARTIAL_CHUNK_BYTES * 2) {
    const handle = await fsp.open(filePath, 'r');
    try {
      const headBuf = Buffer.alloc(PARTIAL_CHUNK_BYTES);
      const tailBuf = Buffer.alloc(PARTIAL_CHUNK_BYTES);
      const headRead = await handle.read(headBuf, 0, PARTIAL_CHUNK_BYTES, 0);
      const tailRead = await handle.read(tailBuf, 0, PARTIAL_CHUNK_BYTES, Math.max(0, size - PARTIAL_CHUNK_BYTES));
      ioTracker.readBytes += headRead.bytesRead + tailRead.bytesRead;
      ioTracker.readOps += 2;
      const h = crypto.createHash('sha256');
      h.update(headBuf.subarray(0, headRead.bytesRead));
      h.update(tailBuf.subarray(0, tailRead.bytesRead));
      return h.digest('hex').slice(0, 16);
    } finally {
      await handle.close();
    }
  }

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      ioTracker.readBytes += chunk.length;
      ioTracker.readOps += 1;
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').slice(0, 16)));
  });
}

async function clearReadOnlyRecursive(target: string, isDir: boolean, maxDepth = 6): Promise<void> {
  try {
    await fsp.chmod(target, isDir ? 0o777 : 0o666);
  } catch {
    // Best effort only
  }
  if (!isDir || maxDepth <= 0) return;
  try {
    const entries = await fsp.readdir(target, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(target, entry.name);
      await clearReadOnlyRecursive(full, entry.isDirectory(), maxDepth - 1);
    }
  } catch {
    // Best effort only
  }
}

function formatCleanupError(err: unknown): string {
  const e = err as NodeJS.ErrnoException;
  const code = e?.code || '';
  if (code === 'EBUSY' || code === 'ETXTBSY') {
    return 'File or folder is currently in use by another app.';
  }
  if (code === 'EPERM' || code === 'EACCES') {
    return 'Permission denied. Close apps using this item or run DiskScope as Administrator.';
  }
  if (code === 'ENOENT') {
    return 'Item no longer exists on disk.';
  }
  if (code === 'ENOSPC') {
    return 'Not enough free space to stage this item in Trash.';
  }
  if (code === 'EROFS') {
    return 'Drive is mounted read-only.';
  }
  if (code === 'EXDEV') {
    return 'Cross-drive move failed. Try Permanent Delete or run the desktop app.';
  }
  return e?.message || 'Unknown filesystem error.';
}

function isSameDriveRoot(a: string, b: string): boolean {
  const ra = path.parse(path.resolve(a)).root.toLowerCase();
  const rb = path.parse(path.resolve(b)).root.toLowerCase();
  return ra === rb;
}

async function moveToWindowsRecycleBin(target: string, isDir: boolean): Promise<void> {
  if (/[\r\n\0]/.test(target)) {
    throw new Error('Target path contains invalid control characters.');
  }
  const script = isDir
    ? "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:DISKSCOPE_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')"
    : "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:DISKSCOPE_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')";
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 60000,
    windowsHide: true,
    env: { ...process.env, DISKSCOPE_TRASH_TARGET: target },
  });
}

async function removePermanentSafe(target: string, isDir: boolean): Promise<void> {
  try {
    await fsp.rm(target, { recursive: isDir, force: true, maxRetries: 2, retryDelay: 80 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      await clearReadOnlyRecursive(target, isDir);
      await fsp.rm(target, { recursive: isDir, force: true, maxRetries: 2, retryDelay: 80 });
      return;
    }
    throw err;
  }
}

async function moveCrossDeviceSafe(src: string, dest: string, isDir: boolean): Promise<void> {
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV') {
      await fsp.cp(src, dest, { recursive: isDir, preserveTimestamps: true });
      await removePermanentSafe(src, isDir);
      return;
    }
    if (code === 'EPERM' || code === 'EACCES') {
      await clearReadOnlyRecursive(src, isDir);
      try {
        await fsp.rename(src, dest);
        return;
      } catch (retryErr) {
        if ((retryErr as NodeJS.ErrnoException)?.code === 'EXDEV') {
          await fsp.cp(src, dest, { recursive: isDir, preserveTimestamps: true });
          await removePermanentSafe(src, isDir);
          return;
        }
        throw retryErr;
      }
    }
    throw err;
  }
}

interface CleanupItemInput {
  path: string;
  bytes?: number;
  name?: string;
}

interface CleanupItemEvent {
  path: string;
  requestedPath: string;
  name: string;
  bytes: number;
  status: 'removed' | 'blocked' | 'error';
  detail?: string;
  processedTargets: number;
  totalTargets: number;
  freedBytes: number;
  removedCount: number;
  blockedCount: number;
  errorCount: number;
}

interface CleanupResultPayload {
  entryId: string | null;
  engine: CleanupEngine;
  removed: string[];
  requestedRemoved: string[];
  blocked: Array<{ path: string; reason: string }>;
  errors: Array<{ path: string; message: string }>;
  freedBytes: number;
  elapsedMs: number;
}

async function runCleanupOperation(params: {
  rawItems: CleanupItemInput[];
  mode: 'trash' | 'permanent';
  allowHighRisk?: boolean;
  onTrashItem?: (targetPath: string) => Promise<void>;
  shouldAbort?: () => boolean;
  onStart?: (info: { engine: CleanupEngine; totalTargets: number; totalBytes: number }) => void;
  onItem?: (event: CleanupItemEvent) => void;
}): Promise<CleanupResultPayload> {
  const startedAt = performance.now();
  const hostOs = getHostOS();
  const cwd = path.resolve(process.cwd());
  const settings = loadPersistedSettings();
  const { mode, allowHighRisk = false, onTrashItem, shouldAbort, onStart, onItem } = params;

  const items = params.rawItems.filter((it) => typeof it?.path === 'string' && it.path.trim().length > 0);
  const totalTargets = items.length;
  const totalBytes = items.reduce((sum, it) => sum + (Number.isFinite(it.bytes) ? Math.max(0, Number(it.bytes)) : 0), 0);

  const usesNativeRecycleBin = mode === 'trash' && typeof onTrashItem === 'function';
  const engine: CleanupEngine =
    mode === 'permanent'
      ? 'permanent'
      : usesNativeRecycleBin
        ? 'recycle-bin'
        : 'session-trash';

  onStart?.({ engine, totalTargets, totalBytes });

  const removed: string[] = [];
  const requestedRemoved: string[] = [];
  const blocked: Array<{ path: string; reason: string }> = [];
  const errors: Array<{ path: string; message: string }> = [];
  const trashItems: TrashRecord['items'] = [];
  const entryId = `trash-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const createdTrashDirs = new Set<string>();
  let usedRecycleBinFallback = false;

  let processedTargets = 0;
  let freedBytes = 0;
  let removedCount = 0;
  let blockedCount = 0;
  let errorCount = 0;

  const ensureTrashDir = async (dir: string) => {
    if (createdTrashDirs.has(dir)) return;
    await fsp.mkdir(dir, { recursive: true });
    createdTrashDirs.add(dir);
  };

  for (const item of items) {
    if (shouldAbort?.()) break;
    const requestedPath = item.path;
    const target = path.resolve(requestedPath);
    const displayName = item.name || path.basename(target) || target;
    const estimatedBytes = Number.isFinite(item.bytes) ? Math.max(0, Number(item.bytes)) : 0;

    // Pre-delete Safety Engine check (runs even if user explicitly commanded deletion)
    let isDirHint = false;
    let symlinkTargetProtected = false;
    let symlinkTarget: string | undefined;
    let siblings: string[] = [];
    try {
      const preStat = await fsp.lstat(target);
      isDirHint = preStat.isDirectory();
      if (preStat.isSymbolicLink()) {
        const real = await fsp.realpath(target).catch(() => fsp.readlink(target));
        symlinkTarget = String(real);
        if (checkProtectedPath(symlinkTarget, hostOs).isProtected) {
          symlinkTargetProtected = true;
        }
      }
      const parentList = await fsp.readdir(path.dirname(target)).catch(() => [] as string[]);
      const selfBase = path.basename(target);
      siblings = parentList.filter((n) => n !== selfBase).slice(0, 32);
    } catch {
      // Missing/inaccessible file will still be checked by static rules and reported cleanly below
    }

    const safety = assessDeletionSafety(target, hostOs, {
      isDir: isDirHint,
      siblings,
      strictMode: settings.safetyStrictMode,
      symlinkTargetProtected,
      symlinkTarget,
    });

    if (safety.verdict === 'blocked') {
      const reason = `Safety Engine blocked: ${safety.title}. ${safety.deletionEffect}`;
      blocked.push({ path: target, reason });
      processedTargets += 1;
      blockedCount += 1;
      onItem?.({
        path: target,
        requestedPath,
        name: displayName,
        bytes: estimatedBytes,
        status: 'blocked',
        detail: reason,
        processedTargets,
        totalTargets,
        freedBytes,
        removedCount,
        blockedCount,
        errorCount,
      });
      continue;
    }

    if (safety.verdict === 'high-risk' && settings.blockHighRiskByDefault && !allowHighRisk) {
      const reason = `High-risk software file (${safety.title}). Confirm override in Cleanup Queue to delete.`;
      blocked.push({ path: target, reason });
      processedTargets += 1;
      blockedCount += 1;
      onItem?.({
        path: target,
        requestedPath,
        name: displayName,
        bytes: estimatedBytes,
        status: 'blocked',
        detail: reason,
        processedTargets,
        totalTargets,
        freedBytes,
        removedCount,
        blockedCount,
        errorCount,
      });
      continue;
    }

    if (target === cwd) {
      const reason = 'Cannot delete the active application directory.';
      blocked.push({ path: target, reason });
      processedTargets += 1;
      blockedCount += 1;
      onItem?.({
        path: target,
        requestedPath,
        name: displayName,
        bytes: estimatedBytes,
        status: 'blocked',
        detail: reason,
        processedTargets,
        totalTargets,
        freedBytes,
        removedCount,
        blockedCount,
        errorCount,
      });
      continue;
    }

    try {
      const st = await fsp.lstat(target);
      const isDir = st.isDirectory();
      const recordedSize = isDir ? estimatedBytes : Math.max(st.size, estimatedBytes);

      if (mode === 'trash') {
        if (usesNativeRecycleBin && onTrashItem) {
          try {
            await onTrashItem(target);
          } catch (trashErr) {
            const code = (trashErr as NodeJS.ErrnoException)?.code;
            if (code === 'EPERM' || code === 'EACCES') {
              await clearReadOnlyRecursive(target, isDir);
              await onTrashItem(target);
            } else {
              throw trashErr;
            }
          }
        } else if (hostOs === 'windows' && !isSameDriveRoot(target, TRASH_ROOT)) {
          // Avoid copying gigabytes across drives into a nearly-full C:\Temp folder.
          try {
            await moveToWindowsRecycleBin(target, isDir);
            usedRecycleBinFallback = true;
          } catch {
            const driveRoot = path.parse(target).root;
            const sameDriveDir = path.join(driveRoot, '.diskscope-trash', entryId);
            await ensureTrashDir(sameDriveDir);
            const dest = path.join(sameDriveDir, `${crypto.randomBytes(4).toString('hex')}-${path.basename(target)}`);
            await moveCrossDeviceSafe(target, dest, isDir);
            trashItems.push({ originalPath: target, trashPath: dest, isDir, size: recordedSize });
          }
        } else {
          const entryDir = path.join(TRASH_ROOT, entryId);
          await ensureTrashDir(entryDir);
          const dest = path.join(entryDir, `${crypto.randomBytes(4).toString('hex')}-${path.basename(target)}`);
          await moveCrossDeviceSafe(target, dest, isDir);
          trashItems.push({ originalPath: target, trashPath: dest, isDir, size: recordedSize });
        }
      } else {
        await removePermanentSafe(target, isDir);
      }

      ioTracker.writeOps += 1;
      removed.push(target);
      requestedRemoved.push(requestedPath);
      processedTargets += 1;
      removedCount += 1;
      freedBytes += recordedSize;

      onItem?.({
        path: target,
        requestedPath,
        name: displayName,
        bytes: recordedSize,
        status: 'removed',
        processedTargets,
        totalTargets,
        freedBytes,
        removedCount,
        blockedCount,
        errorCount,
      });
    } catch (err) {
      const message = formatCleanupError(err);
      errors.push({ path: target, message });
      processedTargets += 1;
      errorCount += 1;
      onItem?.({
        path: target,
        requestedPath,
        name: displayName,
        bytes: estimatedBytes,
        status: 'error',
        detail: message,
        processedTargets,
        totalTargets,
        freedBytes,
        removedCount,
        blockedCount,
        errorCount,
      });
    }
  }

  const finalEngine: CleanupEngine =
    mode === 'permanent'
      ? 'permanent'
      : usesNativeRecycleBin || (usedRecycleBinFallback && trashItems.length === 0)
        ? 'recycle-bin'
        : 'session-trash';

  if (mode === 'trash' && trashItems.length > 0) {
    serverTrashRecords.set(entryId, { entryId, items: trashItems });
  }

  return {
    entryId: mode === 'trash' && trashItems.length > 0 ? entryId : null,
    engine: finalEngine,
    removed,
    requestedRemoved,
    blocked,
    errors,
    freedBytes,
    elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}

export interface StartServerOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  production?: boolean;
  onTrashItem?: (targetPath: string) => Promise<void>;
}

export async function startDiskScopeServer(options: StartServerOptions = {}) {
  const port = options.port ?? PORT;
  const host = options.host ?? HOST;
  const isProd = options.production ?? process.env.NODE_ENV === 'production';
  const onTrashItem = options.onTrashItem;
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use('/api', (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  });

  // 1. Real physical storage devices (SSD / NVMe / HDD / External / Virtual) + logical drives + SMART health
  app.get('/api/devices', async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1';
      if (!force && cachedDevices && Date.now() - cachedDevicesAt < 8000) {
        res.json(cachedDevices);
        return;
      }
      const payload = await discoverStorageDevices();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Failed to detect storage devices' });
    }
  });

  // Backwards-compatible flat drives endpoint
  app.get('/api/drives', async (_req: Request, res: Response) => {
    try {
      const dev = await discoverStorageDevices();
      res.json({
        os: dev.os,
        hostname: dev.hostname,
        defaultPath: dev.defaultPath,
        drives: [
          ...dev.quickDirs.map((q) => ({ ...q, kind: 'directory' as const })),
          ...dev.devices.flatMap((d) =>
            d.logicalDrives.map((l) => ({
              id: l.id,
              label: l.label,
              mountPath: l.mountPath,
              fileSystem: l.fileSystem,
              totalCapacityBytes: l.totalCapacityBytes,
              usedBytes: l.usedBytes,
              freeBytes: l.freeBytes,
              kind: 'mount' as const,
            })),
          ),
        ],
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Failed to read mounted drives' });
    }
  });

  // 2. Real-time hardware telemetry SSE stream (read/write MB/s, IOPS, temperature)
  app.get('/api/telemetry/stream', async (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const devInfo = cachedDevices ?? (await discoverStorageDevices());
    const knownDevNames = new Set(
      devInfo.devices.filter((d) => !d.isVirtual).map((d) => path.basename(d.devicePath)),
    );

    let prevDiskstats = knownDevNames.size > 0 ? await readLinuxDiskstats(knownDevNames) : null;
    let prevProcIo = await readProcSelfIo();
    let prevAppIo = { ...ioTracker };
    let prevTime = performance.now();

    const unsubscribeWin =
      getHostOS() === 'windows' ? windowsTelemetry.subscribe(() => {}) : null;

    let ticking = false;
    const tick = async () => {
      if (closed || res.writableEnded || ticking) return;
      ticking = true;
      try {
      const now = performance.now();
      const dtSec = Math.max(0.25, (now - prevTime) / 1000);
      prevTime = now;

      const currentDev = cachedDevices ?? devInfo;
      const deviceSamples: TelemetryDeviceSample[] = [];
      let totalReadBps = 0;
      let totalWriteBps = 0;
      let totalReadIops = 0;
      let totalWriteIops = 0;
      let source: TelemetryPacket['source'] = 'unavailable';

      // Real scan tracker delta
      const scanDelta = Math.max(0, ioTracker.scanBytes - prevAppIo.scanBytes);
      const activeScanBps = scanDelta / dtSec;

      if (knownDevNames.size > 0 && prevDiskstats) {
        const cur = await readLinuxDiskstats(knownDevNames);
        if (cur) {
          source = 'diskstats';
          for (const d of currentDev.devices) {
            const devName = path.basename(d.devicePath);
            const p = prevDiskstats.get(devName);
            const c = cur.get(devName);
            const readBps = p && c ? Math.max(0, ((c.sectorsRead - p.sectorsRead) * 512) / dtSec) : 0;
            const writeBps = p && c ? Math.max(0, ((c.sectorsWritten - p.sectorsWritten) * 512) / dtSec) : 0;
            const readIops = p && c ? Math.max(0, (c.readsCompleted - p.readsCompleted) / dtSec) : 0;
            const writeIops = p && c ? Math.max(0, (c.writesCompleted - p.writesCompleted) / dtSec) : 0;
            const temp = (await readLinuxSysfsTemp(devName)) ?? d.health.temperatureC;

            totalReadBps += readBps;
            totalWriteBps += writeBps;
            totalReadIops += readIops;
            totalWriteIops += writeIops;

            deviceSamples.push({
              deviceId: d.id,
              readBytesPerSec: Math.round(readBps),
              writeBytesPerSec: Math.round(writeBps),
              readIops: Math.round(readIops),
              writeIops: Math.round(writeIops),
              temperatureC: temp,
              healthStatus: d.health.status,
            });
          }
          prevDiskstats = cur;
        }
      } else if (getHostOS() === 'windows') {
        const sample = windowsTelemetry.getLatest();
        if (sample && sample.disks.length > 0) {
          source = 'diskstats';
          const totalEntry = sample.disks.find((d) => d.name === '_Total');
          if (totalEntry) {
            totalReadBps = totalEntry.readBps;
            totalWriteBps = totalEntry.writeBps;
            totalReadIops = totalEntry.readIops;
            totalWriteIops = totalEntry.writeIops;
          }
          for (const d of currentDev.devices) {
            const idxMatch = d.id.match(/^phys:(\d+)$/);
            const idx = idxMatch ? idxMatch[1] : null;
            const diskEntry = idx
              ? sample.disks.find((entry) => new RegExp(`^${idx}\\b`).test(entry.name))
              : undefined;
            const rBps = diskEntry?.readBps ?? 0;
            const wBps = diskEntry?.writeBps ?? 0;
            const rIops = diskEntry?.readIops ?? 0;
            const wIops = diskEntry?.writeIops ?? 0;
            if (!totalEntry) {
              totalReadBps += rBps;
              totalWriteBps += wBps;
              totalReadIops += rIops;
              totalWriteIops += wIops;
            }
            const liveTemp = idx && typeof sample.temps[idx] === 'number' ? sample.temps[idx] : d.health.temperatureC;
            deviceSamples.push({
              deviceId: d.id,
              readBytesPerSec: Math.round(rBps),
              writeBytesPerSec: Math.round(wBps),
              readIops: Math.round(rIops),
              writeIops: Math.round(wIops),
              temperatureC: liveTemp,
              healthStatus: d.health.status,
            });
          }
        } else {
          source = 'process-io';
          totalReadBps = Math.max(0, ioTracker.readBytes - prevAppIo.readBytes) / dtSec;
          totalWriteBps = Math.max(0, ioTracker.writeBytes - prevAppIo.writeBytes) / dtSec;
          totalReadIops = Math.max(0, ioTracker.readOps - prevAppIo.readOps) / dtSec;
          totalWriteIops = Math.max(0, ioTracker.writeOps - prevAppIo.writeOps) / dtSec;
          for (const d of currentDev.devices) {
            deviceSamples.push({
              deviceId: d.id,
              readBytesPerSec: Math.round(totalReadBps / Math.max(1, currentDev.devices.length)),
              writeBytesPerSec: Math.round(totalWriteBps / Math.max(1, currentDev.devices.length)),
              readIops: Math.round(totalReadIops / Math.max(1, currentDev.devices.length)),
              writeIops: Math.round(totalWriteIops / Math.max(1, currentDev.devices.length)),
              temperatureC: d.health.temperatureC,
              healthStatus: d.health.status,
            });
          }
        }
      } else {
        // Container / sandbox honest real I/O via /proc/self/io + DiskScope I/O tracker
        const curProcIo = await readProcSelfIo();
        const appReadDelta = Math.max(0, ioTracker.readBytes - prevAppIo.readBytes);
        const appWriteDelta = Math.max(0, ioTracker.writeBytes - prevAppIo.writeBytes);
        const appReadOps = Math.max(0, ioTracker.readOps - prevAppIo.readOps);
        const appWriteOps = Math.max(0, ioTracker.writeOps - prevAppIo.writeOps);

        if (curProcIo && prevProcIo) {
          source = 'process-io';
          const procReadDelta = Math.max(0, curProcIo.rchar - prevProcIo.rchar);
          const procWriteDelta = Math.max(0, curProcIo.wchar - prevProcIo.wchar);
          const procROps = Math.max(0, curProcIo.syscr - prevProcIo.syscr);
          const procWOps = Math.max(0, curProcIo.syscw - prevProcIo.syscw);

          totalReadBps = Math.max(procReadDelta, appReadDelta) / dtSec;
          totalWriteBps = Math.max(procWriteDelta, appWriteDelta) / dtSec;
          totalReadIops = Math.max(procROps, appReadOps) / dtSec;
          totalWriteIops = Math.max(procWOps, appWriteOps) / dtSec;
          prevProcIo = curProcIo;
        } else {
          source = 'process-io';
          totalReadBps = appReadDelta / dtSec;
          totalWriteBps = appWriteDelta / dtSec;
          totalReadIops = appReadOps / dtSec;
          totalWriteIops = appWriteOps / dtSec;
        }

        for (const d of currentDev.devices) {
          deviceSamples.push({
            deviceId: d.id,
            readBytesPerSec: Math.round(totalReadBps / Math.max(1, currentDev.devices.length)),
            writeBytesPerSec: Math.round(totalWriteBps / Math.max(1, currentDev.devices.length)),
            readIops: Math.round(totalReadIops / Math.max(1, currentDev.devices.length)),
            writeIops: Math.round(totalWriteIops / Math.max(1, currentDev.devices.length)),
            temperatureC: d.health.temperatureC,
            healthStatus: d.health.status,
          });
        }
      }

      prevAppIo = { ...ioTracker };

      const packet: TelemetryPacket = {
        timestamp: Date.now(),
        source,
        totalReadBytesPerSec: Math.round(totalReadBps),
        totalWriteBytesPerSec: Math.round(totalWriteBps),
        totalReadIops: Math.round(totalReadIops),
        totalWriteIops: Math.round(totalWriteIops),
        activeScanBytesPerSec: Math.round(activeScanBps),
        devices: deviceSamples,
      };

      if (!closed && !res.writableEnded) {
        res.write(`event: telemetry\ndata: ${JSON.stringify(packet)}\n\n`);
      }
      } finally {
        ticking = false;
      }
    };

    void tick();
    const timer = setInterval(() => {
      void tick();
    }, 1000);

    req.on('close', () => {
      clearInterval(timer);
      unsubscribeWin?.();
    });
  });

  // 3. Real non-destructive sequential Read/Write speed test on a temp file
  app.post('/api/benchmark', async (req: Request, res: Response) => {
    const requestedDir = typeof req.body?.mountPath === 'string' ? req.body.mountPath : os.tmpdir();
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId : 'default';
    const sizeMb = Math.min(64, Math.max(4, Number(req.body?.sizeMb) || 16));
    const totalBytes = sizeMb * 1024 * 1024;
    const chunkSize = 1024 * 1024;

    const candidateDirs = Array.from(new Set([requestedDir, os.tmpdir()]));
    const writeBuf = crypto.randomBytes(chunkSize);
    const readBuf = Buffer.allocUnsafe(chunkSize);

    let lastErr: Error | null = null;
    for (const dir of candidateDirs) {
      let benchDir = dir;
      try {
        await fsp.access(dir, fs.constants.W_OK);
        const st = await fsp.stat(dir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }

      const tempFile = path.join(benchDir, `.diskscope-bench-${crypto.randomBytes(6).toString('hex')}.tmp`);
      const startAll = performance.now();
      try {
        // Sequential write
        const wStart = performance.now();
        const wh = await fsp.open(tempFile, 'w');
        try {
          for (let offset = 0; offset < totalBytes; offset += chunkSize) {
            const { bytesWritten } = await wh.write(writeBuf, 0, chunkSize, offset);
            ioTracker.writeBytes += bytesWritten;
            ioTracker.writeOps += 1;
          }
          await wh.sync();
        } finally {
          await wh.close();
        }
        const wElapsedSec = Math.max(0.001, (performance.now() - wStart) / 1000);

        // Sequential read
        const rStart = performance.now();
        const rh = await fsp.open(tempFile, 'r');
        try {
          for (let offset = 0; offset < totalBytes; offset += chunkSize) {
            const { bytesRead } = await rh.read(readBuf, 0, chunkSize, offset);
            ioTracker.readBytes += bytesRead;
            ioTracker.readOps += 1;
            if (bytesRead === 0) break;
          }
        } finally {
          await rh.close();
        }
        const rElapsedSec = Math.max(0.001, (performance.now() - rStart) / 1000);

        const result: BenchmarkResult = {
          deviceId,
          targetPath: benchDir,
          blockSizeBytes: totalBytes,
          writeBytesPerSec: Math.round(totalBytes / wElapsedSec),
          readBytesPerSec: Math.round(totalBytes / rElapsedSec),
          elapsedMs: Math.round(performance.now() - startAll),
          timestamp: Date.now(),
        };
        res.json(result);
        return;
      } catch (err) {
        lastErr = err as Error;
        // On Windows C:\ root (EPERM/EACCES) or restricted mounts (/proc), fall back to os.tmpdir()
        if (dir !== os.tmpdir()) {
          continue;
        }
        break;
      } finally {
        await fsp.rm(tempFile, { force: true }).catch(() => {});
      }
    }

    res.status(500).json({ error: lastErr?.message || 'Speed benchmark failed' });
  });

  // 4. High-speed real-time streaming filesystem scan (SSE)
  // Concurrent BFS worker pool + batched parallel lstat + live incremental batches
  const WINDOWS_SKIP_DIRS = new Set([
    '$recycle.bin',
    'system volume information',
    'recovery',
    'config.msi',
  ]);

  app.get('/api/scan/stream', async (req: Request, res: Response) => {
    const rawRequested = String(req.query.path || process.cwd()).trim();
    const unquoted =
      (rawRequested.startsWith('"') && rawRequested.endsWith('"') && rawRequested.length >= 2) ||
      (rawRequested.startsWith("'") && rawRequested.endsWith("'") && rawRequested.length >= 2)
        ? rawRequested.slice(1, -1).trim()
        : rawRequested;
    const hostOs = getHostOS();
    let expandedPath = unquoted;
    if (expandedPath === '~' || expandedPath.startsWith('~/') || expandedPath.startsWith('~\\')) {
      expandedPath = path.join(os.homedir(), expandedPath.slice(1));
    }
    if (hostOs === 'windows') {
      expandedPath = expandedPath.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (full, key: string) => {
        const val = process.env[key];
        return val ? val : full;
      });
      if (/^[a-zA-Z]:$/.test(expandedPath)) {
        expandedPath = `${expandedPath}\\`;
      }
    }
    const maxNodes = Math.min(250_000, Math.max(1000, Number(req.query.maxNodes) || 100_000));
    const rootPath = path.resolve(expandedPath || process.cwd());

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    const onClose = () => {
      if (!res.writableEnded) aborted = true;
    };
    req.on('close', onClose);
    res.on('close', onClose);

    const emit = (event: string, data: unknown): boolean => {
      if (aborted || res.writableEnded) return false;
      return res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const waitForDrain = () =>
      new Promise<void>((resolve) => {
        if (aborted || res.writableEnded) {
          resolve();
          return;
        }
        const done = () => {
          res.off('drain', done);
          res.off('close', done);
          resolve();
        };
        res.once('drain', done);
        res.once('close', done);
      });

    try {
      const rootStat = await fsp.lstat(rootPath);
      if (!rootStat.isDirectory()) {
        emit('error', { message: `Path is not a directory: ${rootPath}` });
        res.end();
        return;
      }

      const start = performance.now();
      const fsBytes = await getStatFsBytes(rootPath);
      const devSnapshot = cachedDevices ?? (await discoverStorageDevices());
      let matchedDevice: StorageDeviceInfo | undefined;
      let matchedFs = hostOs === 'macos' ? 'APFS' : hostOs === 'windows' ? 'NTFS' : 'ext4';
      let longestMount = -1;
      const rootCompare = hostOs === 'windows' ? rootPath.toLowerCase() : rootPath;
      for (const dev of devSnapshot.devices) {
        for (const l of dev.logicalDrives) {
          const mountCompare = hostOs === 'windows' ? l.mountPath.toLowerCase() : l.mountPath;
          if (rootCompare.startsWith(mountCompare) && l.mountPath.length > longestMount) {
            longestMount = l.mountPath.length;
            matchedDevice = dev;
            matchedFs = l.fileSystem;
          }
        }
      }

      type StreamNode = {
        id: number;
        parentId: number | null;
        name: string;
        path: string;
        isDir: boolean;
        size: number;
        lastModified: number;
      };

      const rootNode: StreamNode = {
        id: 0,
        parentId: null,
        name: rootPath === '/' ? '/' : path.basename(rootPath) || rootPath,
        path: rootPath,
        isDir: true,
        size: 0,
        lastModified: rootStat.mtimeMs,
      };

      const metaBase = {
        id: `live:${rootPath}`,
        label: rootPath === '/' ? 'Root Filesystem (/)' : path.basename(rootPath) || rootPath,
        mountPath: rootPath,
        os: hostOs,
        driveType: matchedDevice?.kind ?? 'virtual',
        fileSystem: matchedFs,
        totalCapacityBytes: fsBytes?.total ?? 0,
      };

      emit('meta', {
        ...metaBase,
        rootNode,
        maxNodes,
      });

      // Shared scan state (single-threaded JS event loop, safe across concurrent async workers)
      const queue: Array<{ id: number; dirPath: string }> = [{ id: 0, dirPath: rootPath }];
      let qIdx = 0;
      let nextId = 1;
      let filesScanned = 0;
      let foldersScanned = 1;
      let bytesScanned = 0;
      let totalNodes = 1;
      let truncated = false;
      let latestPath = rootPath;
      let pendingBatch: StreamNode[] = [];
      let emittedAnyBatch = false;
      let lastEmit = performance.now();
      let activeWorkers = 0;

      const buildProgress = (phase: 'enumerating' | 'indexing', pathOverride?: string) => {
        const elapsedMs = Math.max(1, performance.now() - start);
        const pending = Math.max(0, queue.length - qIdx) + activeWorkers;
        const capRatio = totalNodes / maxNodes;
        const bfsRatio = totalNodes / Math.max(1, totalNodes + pending * 5);
        const rawPct = Math.max(capRatio * 96, bfsRatio * 94);
        return {
          phase,
          percent: Math.min(97, Math.max(4, Math.round(rawPct))),
          filesScanned,
          foldersScanned,
          bytesScanned,
          filesPerSecond: Math.round((filesScanned / elapsedMs) * 1000),
          currentPath: pathOverride ?? latestPath,
          elapsedMs,
        };
      };

      const flushBatch = async (force = false) => {
        if (aborted) return;
        const now = performance.now();
        const elapsedSinceEmit = now - lastEmit;
        const shouldEmitFirst = !emittedAnyBatch && (pendingBatch.length >= 40 || elapsedSinceEmit >= 90);
        const shouldEmitNext =
          emittedAnyBatch && (pendingBatch.length >= 600 || elapsedSinceEmit >= 220);

        if (pendingBatch.length > 0 && (force || shouldEmitFirst || shouldEmitNext)) {
          const batchToSend = pendingBatch;
          pendingBatch = [];
          emittedAnyBatch = true;
          lastEmit = now;
          const ok = emit('batch', {
            nodes: batchToSend,
            stats: buildProgress('enumerating'),
          });
          if (!ok && !aborted) {
            await waitForDrain();
          }
          // Yield to event loop so Stop signals, telemetry, and API calls stay instantaneous
          await new Promise<void>((resolve) => setImmediate(resolve));
        } else if (pendingBatch.length === 0 && elapsedSinceEmit >= 250 && !force) {
          lastEmit = now;
          emit('progress', buildProgress('enumerating'));
        }
      };

      // Wake sleepers when new subdirectories are enqueued or work finishes
      let waiters: Array<() => void> = [];
      const notifyAll = () => {
        if (waiters.length === 0) return;
        const list = waiters;
        waiters = [];
        for (const fn of list) fn();
      };
      const waitForWork = () =>
        new Promise<void>((resolve) => {
          waiters.push(resolve);
        });

      // Bounded adaptive concurrency avoids saturating libuv's thread pool or thrashing HDDs/SSDs
      const cpuCount = os.cpus().length || 2;
      const STAT_CHUNK_SIZE = 10;
      const WORKER_COUNT = Math.min(6, Math.max(2, Math.floor(cpuCount / 2)));
      const isWin = hostOs === 'windows';
      const fallbackDirTime = Date.now();

      const processDirectory = async (current: { id: number; dirPath: string }) => {
        if (aborted || truncated) return;
        if (hostOs === 'linux' && rootPath === '/' && VIRTUAL_LINUX_MOUNTS.has(current.dirPath)) {
          return;
        }

        let entries: fs.Dirent[];
        try {
          entries = await fsp.readdir(current.dirPath, { withFileTypes: true });
        } catch {
          return;
        }
        if (aborted || truncated) return;

        latestPath = current.dirPath;
        const fileEntries: Array<{ name: string; fullPath: string }> = [];

        // Enqueue subdirectories immediately without expensive per-dir lstat syscalls
        for (let i = 0; i < entries.length; i++) {
          if (aborted) return;
          if (totalNodes >= maxNodes) {
            truncated = true;
            break;
          }
          const dirent = entries[i];
          if (dirent.isSymbolicLink()) continue;

          const name = dirent.name;
          const fullPath = path.join(current.dirPath, name);

          if (dirent.isDirectory()) {
            if (isWin && WINDOWS_SKIP_DIRS.has(name.toLowerCase())) continue;
            if (hostOs === 'linux' && rootPath === '/' && VIRTUAL_LINUX_MOUNTS.has(fullPath)) {
              continue;
            }
            const id = nextId++;
            totalNodes++;
            foldersScanned++;
            const dirNode: StreamNode = {
              id,
              parentId: current.id,
              name,
              path: fullPath,
              isDir: true,
              size: 0,
              lastModified: fallbackDirTime,
            };
            pendingBatch.push(dirNode);
            queue.push({ id, dirPath: fullPath });
          } else if (dirent.isFile()) {
            fileEntries.push({ name, fullPath });
          }
        }

        if (queue.length > qIdx) notifyAll();
        await flushBatch(false);

        // Stat files in parallel batches for dramatic speedup on Windows NTFS & SSDs
        for (let i = 0; i < fileEntries.length; i += STAT_CHUNK_SIZE) {
          if (aborted || totalNodes >= maxNodes) {
            if (totalNodes >= maxNodes) truncated = true;
            break;
          }
          const remainingBudget = maxNodes - totalNodes;
          const end = Math.min(fileEntries.length, i + STAT_CHUNK_SIZE, i + remainingBudget);
          const slice = fileEntries.slice(i, end);

          const results = await Promise.all(
            slice.map(async (item) => {
              try {
                const st = await fsp.lstat(item.fullPath);
                return { item, size: st.size, mtime: st.mtimeMs };
              } catch {
                return null;
              }
            }),
          );

          if (aborted) return;

          for (let j = 0; j < results.length; j++) {
            const r = results[j];
            if (!r) continue;
            if (totalNodes >= maxNodes) {
              truncated = true;
              break;
            }
            const fileNode: StreamNode = {
              id: nextId++,
              parentId: current.id,
              name: r.item.name,
              path: r.item.fullPath,
              isDir: false,
              size: r.size,
              lastModified: r.mtime,
            };
            pendingBatch.push(fileNode);
            totalNodes++;
            filesScanned++;
            bytesScanned += r.size;
            ioTracker.scanBytes += r.size;
            ioTracker.readOps += 1;
            latestPath = r.item.fullPath;
          }

          await flushBatch(false);
        }
      };

      const runWorker = async () => {
        while (!aborted && !truncated) {
          if (qIdx < queue.length) {
            const current = queue[qIdx++];
            // Periodically compact consumed queue slots to keep RAM usage flat on huge drives
            if (qIdx >= 1024 && qIdx * 2 >= queue.length) {
              queue.splice(0, qIdx);
              qIdx = 0;
            }
            activeWorkers++;
            try {
              await processDirectory(current);
            } finally {
              activeWorkers--;
            }
            continue;
          }
          if (activeWorkers === 0) break;
          await waitForWork();
        }
        notifyAll();
      };

      // Emit an immediate initial progress tick before workers start
      emit('progress', buildProgress('enumerating', rootPath));

      await Promise.all(Array.from({ length: WORKER_COUNT }, () => runWorker()));

      if (aborted) {
        res.end();
        return;
      }

      // Flush any trailing nodes before signaling completion
      await flushBatch(true);

      const durationMs = Math.max(1, performance.now() - start);
      emit('complete', {
        meta: {
          ...metaBase,
          totalCapacityBytes: metaBase.totalCapacityBytes || Math.max(bytesScanned, 1),
          usedBytes: bytesScanned,
          durationMs,
          filesScanned,
          foldersScanned,
          filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
          truncated,
        },
      });
      res.end();
    } catch (err) {
      emit('error', { message: (err as Error).message || 'Failed to scan directory' });
      res.end();
    }
  });

  // 5. Real 3-stage duplicate detection
  app.post('/api/duplicates', async (req: Request, res: Response) => {
    const start = performance.now();
    try {
      const items = (req.body?.files ?? []) as Array<{ id: number; path: string; size: number }>;
      const minSize = Math.max(1, Number(req.body?.minSizeBytes) || 1024);

      const sizeBuckets = new Map<number, Array<{ id: number; path: string; size: number }>>();
      let totalFilesExamined = 0;

      for (const item of items) {
        if (!item || typeof item.path !== 'string' || item.size < minSize) continue;
        totalFilesExamined++;
        const list = sizeBuckets.get(item.size);
        if (list) list.push(item);
        else sizeBuckets.set(item.size, [item]);
      }

      let uniqueSizeEliminated = 0;
      let sizeBucketCandidates = 0;
      let bytesSkippedByPipeline = 0;
      const sizeCandidates: Array<{ id: number; path: string; size: number }> = [];

      for (const bucket of sizeBuckets.values()) {
        if (bucket.length < 2) {
          uniqueSizeEliminated += 1;
          bytesSkippedByPipeline += bucket[0].size;
        } else {
          sizeBucketCandidates += bucket.length;
          for (const f of bucket) sizeCandidates.push(f);
        }
      }

      const partialBuckets = new Map<string, { partialHash: string; items: Array<{ id: number; path: string; size: number }> }>();
      for (const f of sizeCandidates) {
        try {
          const pHash = await computeFileSha256(f.path, f.size, true);
          if (f.size > PARTIAL_CHUNK_BYTES * 2) {
            bytesSkippedByPipeline += f.size - PARTIAL_CHUNK_BYTES * 2;
          }
          const key = `${f.size}:${pHash}`;
          const existing = partialBuckets.get(key);
          if (existing) existing.items.push(f);
          else partialBuckets.set(key, { partialHash: pHash, items: [f] });
        } catch {
          // Skip unreadable file
        }
      }

      let partialHashEliminated = 0;
      let partialHashCandidates = 0;
      let confirmedDuplicateFiles = 0;
      let totalWastedBytes = 0;
      const groups: Array<{
        groupId: string;
        fileSize: number;
        partialHash: string;
        fullHash: string;
        nodeIds: number[];
        wastedBytes: number;
        stageConfirmed: 'partial+full';
      }> = [];

      for (const entry of partialBuckets.values()) {
        if (entry.items.length < 2) {
          partialHashEliminated += 1;
          continue;
        }
        partialHashCandidates += entry.items.length;

        const fullBuckets = new Map<string, Array<{ id: number; path: string; size: number }>>();
        for (const f of entry.items) {
          try {
            const fHash = await computeFileSha256(f.path, f.size, false);
            const list = fullBuckets.get(fHash);
            if (list) list.push(f);
            else fullBuckets.set(fHash, [f]);
          } catch {
            // Skip unreadable
          }
        }

        for (const [fHash, matches] of fullBuckets.entries()) {
          if (matches.length < 2) continue;
          const fileSize = matches[0].size;
          const wastedBytes = fileSize * (matches.length - 1);
          confirmedDuplicateFiles += matches.length - 1;
          totalWastedBytes += wastedBytes;
          groups.push({
            groupId: `dup-${fileSize}-${fHash}`,
            fileSize,
            partialHash: entry.partialHash,
            fullHash: fHash,
            nodeIds: matches.map((m) => m.id),
            wastedBytes,
            stageConfirmed: 'partial+full',
          });
        }
      }

      groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
      res.json({
        groups,
        stats: {
          totalFilesExamined,
          uniqueSizeEliminated,
          sizeBucketCandidates,
          partialHashEliminated,
          partialHashCandidates,
          confirmedGroups: groups.length,
          confirmedDuplicateFiles,
          totalWastedBytes,
          bytesSkippedByPipeline,
          elapsedMs: Math.max(0.1, performance.now() - start),
        },
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Duplicate scan failed' });
    }
  });

  // 6. Safe real cleanup with server-side Safety Engine, native Trash hook, and zero cross-drive copies
  app.post('/api/cleanup', async (req: Request, res: Response) => {
    const rawTargets = Array.isArray(req.body?.targets)
      ? req.body.targets
      : Array.isArray(req.body?.items)
        ? req.body.items
        : [];
    const sizes = (req.body?.sizes && typeof req.body.sizes === 'object' ? req.body.sizes : {}) as Record<string, number>;
    const mode = req.body?.mode === 'permanent' ? 'permanent' : 'trash';
    const allowHighRisk = req.body?.allowHighRisk === true;

    const rawItems: CleanupItemInput[] = rawTargets
      .map((entry: unknown) => {
        if (typeof entry === 'string') {
          return { path: entry, bytes: sizes[entry] ?? 0 };
        }
        if (entry && typeof entry === 'object' && 'path' in entry) {
          const obj = entry as { path?: unknown; bytes?: unknown; name?: unknown };
          if (typeof obj.path !== 'string') return null;
          return {
            path: obj.path,
            bytes: typeof obj.bytes === 'number' ? obj.bytes : sizes[obj.path] ?? 0,
            name: typeof obj.name === 'string' ? obj.name : undefined,
          };
        }
        return null;
      })
      .filter((x: CleanupItemInput | null): x is CleanupItemInput => Boolean(x));

    try {
      const result = await runCleanupOperation({
        rawItems,
        mode,
        allowHighRisk,
        onTrashItem,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: formatCleanupError(err) });
    }
  });

  // 6b. Real-time streaming cleanup (SSE over POST) for live per-item progress & animations
  app.post('/api/cleanup/stream', async (req: Request, res: Response) => {
    const rawItemsInput = Array.isArray(req.body?.items)
      ? req.body.items
      : Array.isArray(req.body?.targets)
        ? req.body.targets
        : [];
    const mode = req.body?.mode === 'permanent' ? 'permanent' : 'trash';
    const allowHighRisk = req.body?.allowHighRisk === true;

    const rawItems: CleanupItemInput[] = rawItemsInput
      .map((entry: unknown) => {
        if (typeof entry === 'string') return { path: entry, bytes: 0 };
        if (entry && typeof entry === 'object' && 'path' in entry) {
          const obj = entry as { path?: unknown; bytes?: unknown; name?: unknown };
          if (typeof obj.path !== 'string') return null;
          return {
            path: obj.path,
            bytes: typeof obj.bytes === 'number' ? obj.bytes : 0,
            name: typeof obj.name === 'string' ? obj.name : undefined,
          };
        }
        return null;
      })
      .filter((x: CleanupItemInput | null): x is CleanupItemInput => Boolean(x));

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    const sendEvent = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runCleanupOperation({
        rawItems,
        mode,
        allowHighRisk,
        onTrashItem,
        shouldAbort: () => closed,
        onStart: (info) => sendEvent('start', info),
        onItem: (ev) => sendEvent('item', ev),
      });
      sendEvent('complete', result);
    } catch (err) {
      sendEvent('error', { message: formatCleanupError(err) });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // 8. AI & Safety Settings (API key stays strictly server-side, never returned raw)
  app.get('/api/settings', (_req: Request, res: Response) => {
    const settings = loadPersistedSettings();
    res.json(toPublicSettings(settings));
  });

  app.post('/api/settings', async (req: Request, res: Response) => {
    try {
      const current = loadPersistedSettings();
      const next: PersistedSettings = { ...current };

      if (req.body?.aiMode === 'auto' || req.body?.aiMode === 'ai' || req.body?.aiMode === 'offline') {
        next.aiMode = req.body.aiMode;
      }
      if (typeof req.body?.safetyStrictMode === 'boolean') {
        next.safetyStrictMode = req.body.safetyStrictMode;
      }
      if (typeof req.body?.blockHighRiskByDefault === 'boolean') {
        next.blockHighRiskByDefault = req.body.blockHighRiskByDefault;
      }
      if (req.body?.clearApiKey === true) {
        next.savedApiKey = '';
        next.lastTestedOk = null;
        next.lastTestedAt = null;
        analysisCache.clear();
      } else if (typeof req.body?.apiKey === 'string') {
        const trimmed = req.body.apiKey.trim();
        if (trimmed.length > 0) {
          if (trimmed.length < 10 || trimmed.length > 256 || /\s/.test(trimmed)) {
            res.status(400).json({ error: 'API key format looks invalid. Paste your full Gemini API key without spaces.' });
            return;
          }
          next.savedApiKey = trimmed;
          next.lastTestedOk = null;
          next.lastTestedAt = null;
          analysisCache.clear();
        }
      }

      await savePersistedSettings(next);
      res.json(toPublicSettings(next));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Failed to save settings' });
    }
  });

  // 8b. Validate active AI API key & internet connectivity
  app.post('/api/settings/test-ai', async (_req: Request, res: Response) => {
    const settings = loadPersistedSettings();
    const { key, source } = resolveApiKey(settings);
    const start = performance.now();

    if (!key) {
      const payload: AiConnectionTestResult = {
        ok: false,
        latencyMs: 0,
        model: AI_MODEL,
        keySource: 'none',
        error: 'No Gemini API key configured. Save a key below or use Offline mode.',
      };
      res.json(payload);
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey: key,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      await withTimeout(
        ai.interactions.create({
          model: AI_MODEL,
          input: 'Reply with OK',
          generation_config: { thinking_level: 'minimal' },
          store: false,
        }),
        10000,
        'Connection test',
      );
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      await savePersistedSettings({
        ...settings,
        lastTestedOk: true,
        lastTestedAt: Date.now(),
      });
      const payload: AiConnectionTestResult = {
        ok: true,
        latencyMs,
        model: AI_MODEL,
        keySource: source,
      };
      res.json(payload);
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      await savePersistedSettings({
        ...settings,
        lastTestedOk: false,
        lastTestedAt: Date.now(),
      });
      const payload: AiConnectionTestResult = {
        ok: false,
        latencyMs,
        model: AI_MODEL,
        keySource: source,
        error: formatAiError(err),
      };
      res.json(payload);
    }
  });

  // 9. File / Directory Impact & Safety Analyzer (Auto / AI / Offline)
  app.post('/api/analyze', async (req: Request, res: Response) => {
    const rawPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (!rawPath) {
      res.status(400).json({ error: 'File or directory path is required.' });
      return;
    }
    const isDir = Boolean(req.body?.isDir);
    const size = typeof req.body?.size === 'number' && Number.isFinite(req.body.size) ? Math.max(0, req.body.size) : 0;
    const osName: OperatingSystem =
      req.body?.os === 'windows' || req.body?.os === 'macos' || req.body?.os === 'linux'
        ? req.body.os
        : getHostOS();
    const name = typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim()
      : path.basename(rawPath) || rawPath;
    const category = typeof req.body?.category === 'string' ? req.body.category : undefined;
    const extension = typeof req.body?.extension === 'string' ? req.body.extension : undefined;
    const fileCount = typeof req.body?.fileCount === 'number' ? req.body.fileCount : undefined;
    const clientSiblings = Array.isArray(req.body?.siblings)
      ? req.body.siblings.filter((s: unknown): s is string => typeof s === 'string').slice(0, 32)
      : [];

    const settings = loadPersistedSettings();
    const requestedMode: AiMode =
      req.body?.mode === 'auto' || req.body?.mode === 'ai' || req.body?.mode === 'offline'
        ? req.body.mode
        : settings.aiMode;

    const fsContext = await readContextSafely(rawPath, isDir);
    const mergedSiblings = fsContext.siblings.length > 0 ? fsContext.siblings : clientSiblings;
    const safety = assessDeletionSafety(rawPath, osName, {
      isDir,
      siblings: mergedSiblings,
      strictMode: settings.safetyStrictMode,
      symlinkTargetProtected: fsContext.symlinkTargetProtected,
      symlinkTarget: fsContext.symlinkTarget,
    });

    const offlineSummary = () => ({
      ...analyzeFileOffline(
        {
          path: rawPath,
          name,
          isDir,
          size,
          os: osName,
          category,
          extension,
          fileCount,
          siblings: mergedSiblings,
          childrenSample: fsContext.childrenSample,
          strictMode: settings.safetyStrictMode,
          symlinkTargetProtected: fsContext.symlinkTargetProtected,
          symlinkTarget: fsContext.symlinkTarget,
        },
        safety,
      ),
      requestedMode,
    });

    // Offline mode: strictly local, zero external requests
    if (requestedMode === 'offline') {
      res.json(offlineSummary());
      return;
    }

    const cacheKey = `${requestedMode}|${osName}|${rawPath}|${size}|${settings.safetyStrictMode}`;
    const cached = analysisCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.value);
      return;
    }

    const { key } = resolveApiKey(settings);
    if (!key) {
      if (requestedMode === 'auto') {
        const fallback = offlineSummary();
        fallback.fallbackReason = 'Auto mode switched to Offline: No Gemini API key configured.';
        res.json(fallback);
        return;
      }
      res.status(400).json({
        error: 'No Gemini API key configured. Add your API key in Settings or switch to Offline/Auto mode.',
        safety,
      });
      return;
    }

    try {
      const aiFields = await runGeminiFileAnalysis({
        apiKey: key,
        targetPath: rawPath,
        name,
        isDir,
        size,
        os: osName,
        category,
        extension,
        fileCount,
        siblings: mergedSiblings,
        childrenSample: fsContext.childrenSample,
        safety,
      });
      const summary: FileAnalysisSummary = {
        ...aiFields,
        usedMode: 'ai',
        requestedMode,
        model: AI_MODEL,
        fallbackReason: null,
        safety,
        analyzedAt: Date.now(),
      };
      if (analysisCache.size > 150) {
        const oldestKey = analysisCache.keys().next().value;
        if (oldestKey) analysisCache.delete(oldestKey);
      }
      analysisCache.set(cacheKey, { value: summary, expiresAt: Date.now() + 5 * 60 * 1000 });
      res.json(summary);
    } catch (err) {
      const reason = formatAiError(err);
      if (requestedMode === 'auto') {
        const fallback = offlineSummary();
        fallback.fallbackReason = `Auto mode switched to Offline: ${reason}`;
        res.json(fallback);
        return;
      }
      res.status(502).json({
        error: reason,
        safety,
      });
    }
  });

  // 7. Restore real files from session Trash (EXDEV-safe)
  app.post('/api/restore', async (req: Request, res: Response) => {
    const entryId = String(req.body?.entryId || '');
    const record = serverTrashRecords.get(entryId);
    if (!record) {
      res.status(404).json({ error: 'Trash entry not found or already restored.' });
      return;
    }

    const restored: string[] = [];
    const errors: Array<{ path: string; message: string }> = [];
    const trashDirs = new Set<string>();

    for (const item of record.items) {
      try {
        trashDirs.add(path.dirname(item.trashPath));
        await fsp.mkdir(path.dirname(item.originalPath), { recursive: true });
        await moveCrossDeviceSafe(item.trashPath, item.originalPath, item.isDir);
        ioTracker.writeOps += 1;
        restored.push(item.originalPath);
      } catch (err) {
        errors.push({ path: item.originalPath, message: formatCleanupError(err) });
      }
    }

    for (const dir of trashDirs) {
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup of empty staging folder
      }
    }

    serverTrashRecords.delete(entryId);
    res.json({ restored, errors });
  });

  // Ensure unmatched /api/* routes always return JSON 404 instead of SPA HTML fallback
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  if (isProd) {
    const distDir = path.resolve(options.staticDir ?? path.join(process.cwd(), 'dist'));
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = await new Promise<import('node:http').Server>((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on('error', reject);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const urlHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const url = `http://${urlHost}:${actualPort}`;
  console.log(`DiskScope live server listening on ${url}`);

  return {
    app,
    server,
    port: actualPort,
    url,
    close: async () => {
      windowsTelemetry.stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

const isDirectRun =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  (typeof process !== 'undefined' &&
    Boolean(process.argv[1]) &&
    /server\.(ts|js|mjs|cjs)$/.test(path.basename(process.argv[1])));

if (isDirectRun) {
  startDiskScopeServer().catch((err) => {
    console.error('Failed to start DiskScope server:', err);
    process.exit(1);
  });
}
