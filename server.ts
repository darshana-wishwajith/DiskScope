import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkProtectedPath } from './src/engine/guardrails.ts';
import type {
  BenchmarkResult,
  DevicesResponse,
  DriveType,
  HealthStatus,
  LogicalDriveInfo,
  OperatingSystem,
  QuickDirectoryInfo,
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
    try {
      const psScript = `
        $ErrorActionPreference = 'SilentlyContinue'
        $disks = @(Get-PhysicalDisk | ForEach-Object {
          $d = $_
          $rel = $null
          try { $rel = Get-StorageReliabilityCounter -PhysicalDisk $d -ErrorAction SilentlyContinue } catch {}
          $parts = @()
          try {
            $diskNum = $null
            if ($d.DeviceId -match '^\\d+$') { $diskNum = [uint32]$d.DeviceId }
            $diskObj = if ($null -ne $diskNum) { Get-Disk -Number $diskNum -ErrorAction SilentlyContinue } else { $null }
            if ($diskObj) {
              $parts = @(Get-Partition -DiskNumber $diskObj.Number -ErrorAction SilentlyContinue | ForEach-Object {
                $vol = $_ | Get-Volume -ErrorAction SilentlyContinue
                if ($vol -and $vol.DriveLetter) {
                  [PSCustomObject]@{
                    Letter = [string]$vol.DriveLetter
                    Label = [string]$vol.FileSystemLabel
                    FileSystem = [string]$vol.FileSystem
                    Size = [int64]$vol.Size
                    Free = [int64]$vol.SizeRemaining
                  }
                }
              })
            }
          } catch {}
          [PSCustomObject]@{
            DeviceId = [string]$d.DeviceId
            FriendlyName = [string]$d.FriendlyName
            MediaType = [string]$d.MediaType
            BusType = [string]$d.BusType
            Size = [int64]$d.Size
            Serial = [string]$d.SerialNumber
            Firmware = [string]$d.FirmwareVersion
            HealthStatus = [string]$d.HealthStatus
            Temp = if ($rel -and $rel.Temperature -gt 0) { [int]$rel.Temperature } else { $null }
            Wear = if ($rel -and $null -ne $rel.Wear) { [int]$rel.Wear } else { $null }
            PowerOnHours = if ($rel -and $null -ne $rel.PowerOnHours) { [int64]$rel.PowerOnHours } else { $null }
            ReadErr = if ($rel -and $null -ne $rel.ReadErrorsUncorrected) { [int64]$rel.ReadErrorsUncorrected } else { $null }
            WriteErr = if ($rel -and $null -ne $rel.WriteErrorsUncorrected) { [int64]$rel.WriteErrorsUncorrected } else { $null }
            Partitions = @($parts)
          }
        })
        ConvertTo-Json -InputObject $disks -Depth 5 -Compress
      `;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      );
      const parsed = JSON.parse(stdout || '[]');
      const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      const mappedLetters = new Set<string>();
      for (const d of list) {
        if (!d?.FriendlyName) continue;
        const bus = String(d.BusType || 'SATA');
        const media = String(d.MediaType || 'Unspecified');
        const isExternal = /usb|thunderbolt|sd|mmc/i.test(bus);
        const kind: DriveType = isExternal
          ? 'external'
          : /nvme/i.test(bus)
            ? 'nvme'
            : /ssd/i.test(media)
              ? 'ssd'
              : /hdd/i.test(media)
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
          if (!letter) continue;
          mappedLetters.add(letter);
          const total = Number(p.Size || 0);
          const free = Number(p.Free || 0);
          const used = Math.max(0, total - free);
          const root = `${letter}:\\`;
          logicalDrives.push({
            id: `win:${letter}`,
            label: p.Label ? `${p.Label} (${letter}:)` : `Local Disk (${letter}:)`,
            devicePath: root,
            mountPath: root,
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
        const healthStatus: HealthStatus =
          hs === 'healthy' ? 'healthy' : hs === 'warning' ? 'warning' : hs === 'unhealthy' ? 'critical' : 'unavailable';
        const tempC = typeof d.Temp === 'number' && d.Temp > 0 ? d.Temp : null;

        devices.push({
          id: `phys:${d.DeviceId}`,
          name: d.FriendlyName,
          model: d.FriendlyName,
          devicePath: `\\\\.\\PhysicalDrive${d.DeviceId}`,
          kind,
          busType: bus,
          isExternal,
          isVirtual: false,
          serial: d.Serial?.trim() || null,
          totalCapacityBytes: totalCap,
          usedBytes: usedCap,
          freeBytes: freeCap,
          allocatedPercent: calcPct(usedCap, totalCap),
          health: {
            status: healthStatus,
            source: 'powershell',
            summary:
              healthStatus === 'healthy'
                ? tempC === null
                  ? 'Windows Storage reported Healthy (run as Administrator for temperature/wear SMART counters)'
                  : 'Windows Storage reported Healthy'
                : healthStatus === 'warning'
                  ? 'Windows Storage reported Warning'
                  : healthStatus === 'critical'
                    ? 'Windows Storage reported Unhealthy'
                    : 'Health status unavailable',
            temperatureC: tempC,
            wearPercent: typeof d.Wear === 'number' ? d.Wear : null,
            powerOnHours: typeof d.PowerOnHours === 'number' ? d.PowerOnHours : null,
            powerCycles: null,
            reallocatedSectors: null,
            uncorrectableErrors:
              typeof d.ReadErr === 'number' || typeof d.WriteErr === 'number'
                ? (d.ReadErr || 0) + (d.WriteErr || 0)
                : null,
            mediaErrors: null,
            hostReadsBytes: null,
            hostWritesBytes: null,
            firmware: d.Firmware?.trim() || null,
          },
          logicalDrives,
        });
      }

      // Attach any Windows drive letters not mapped by Get-Disk (e.g., non-admin USB drives)
      if (devices.length > 0) {
        const extraLogical: LogicalDriveInfo[] = [];
        for (let code = 65; code <= 90; code++) {
          const letter = String.fromCharCode(code);
          if (mappedLetters.has(letter)) continue;
          const root = `${letter}:\\`;
          const fsBytes = await getStatFsBytes(root);
          if (!fsBytes || fsBytes.total <= 0) continue;
          extraLogical.push({
            id: `win:${letter}`,
            label: `Local Disk (${letter}:)`,
            devicePath: root,
            mountPath: root,
            fileSystem: 'NTFS',
            totalCapacityBytes: fsBytes.total,
            usedBytes: fsBytes.used,
            freeBytes: fsBytes.free,
            allocatedPercent: calcPct(fsBytes.used, fsBytes.total),
            isSystem: letter === 'C',
            isReadOnly: false,
          });
        }
        if (extraLogical.length > 0) {
          const totalCap = extraLogical.reduce((s, l) => s + l.totalCapacityBytes, 0);
          const usedCap = extraLogical.reduce((s, l) => s + l.usedBytes, 0);
          const freeCap = extraLogical.reduce((s, l) => s + l.freeBytes, 0);
          devices.push({
            id: 'phys:win-extra',
            name: 'Additional Windows Volumes',
            model: os.hostname(),
            devicePath: extraLogical[0].mountPath,
            kind: 'external',
            busType: 'VOLUME',
            isExternal: true,
            isVirtual: false,
            serial: null,
            totalCapacityBytes: totalCap,
            usedBytes: usedCap,
            freeBytes: freeCap,
            allocatedPercent: calcPct(usedCap, totalCap),
            health: emptyHealth('Unmapped volume (run as Administrator for controller & SMART details).'),
            logicalDrives: extraLogical,
          });
        }
      }
    } catch {
      sensorNote = 'Unable to query Windows physical disk cmdlets; showing mounted volumes only.';
    }

    // Fallback: enumerate real Windows drive letters via statfs / PSDrive if physical disk query returned nothing
    if (devices.length === 0) {
      const logicalDrives: LogicalDriveInfo[] = [];
      for (let code = 65; code <= 90; code++) {
        const letter = String.fromCharCode(code);
        const root = `${letter}:\\`;
        const fsBytes = await getStatFsBytes(root);
        if (!fsBytes || fsBytes.total <= 0) continue;
        logicalDrives.push({
          id: `win:${letter}`,
          label: `Local Disk (${letter}:)`,
          devicePath: root,
          mountPath: root,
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

async function moveCrossDeviceSafe(src: string, dest: string, isDir: boolean): Promise<void> {
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      await fsp.cp(src, dest, { recursive: isDir, preserveTimestamps: true });
      await fsp.rm(src, { recursive: isDir, force: true });
    } else {
      throw err;
    }
  }
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.use('/api', (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store');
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
        try {
          const { stdout } = await execFileAsync(
            'powershell.exe',
            [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-Command',
              `Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -eq '_Total' } | Select-Object DiskReadBytesPersec,DiskWriteBytesPersec,DiskReadsPersec,DiskWritesPersec | ConvertTo-Json -Compress`,
            ],
            { timeout: 2500, windowsHide: true },
          );
          const perf = JSON.parse(stdout || '{}');
          if (perf && typeof perf.DiskReadBytesPersec === 'number') {
            source = 'diskstats';
            totalReadBps = Math.max(0, Number(perf.DiskReadBytesPersec) || 0);
            totalWriteBps = Math.max(0, Number(perf.DiskWriteBytesPersec) || 0);
            totalReadIops = Math.max(0, Number(perf.DiskReadsPersec) || 0);
            totalWriteIops = Math.max(0, Number(perf.DiskWritesPersec) || 0);
          }
        } catch {
          // Fall back to app I/O deltas below
        }
        if (source === 'unavailable') {
          source = 'process-io';
          totalReadBps = Math.max(0, ioTracker.readBytes - prevAppIo.readBytes) / dtSec;
          totalWriteBps = Math.max(0, ioTracker.writeBytes - prevAppIo.writeBytes) / dtSec;
          totalReadIops = Math.max(0, ioTracker.readOps - prevAppIo.readOps) / dtSec;
          totalWriteIops = Math.max(0, ioTracker.writeOps - prevAppIo.writeOps) / dtSec;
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
    });
  });

  // 3. Real non-destructive sequential Read/Write speed test on a temp file
  app.post('/api/benchmark', async (req: Request, res: Response) => {
    const requestedDir = typeof req.body?.mountPath === 'string' ? req.body.mountPath : os.tmpdir();
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId : 'default';
    const sizeMb = Math.min(64, Math.max(4, Number(req.body?.sizeMb) || 16));
    const totalBytes = sizeMb * 1024 * 1024;
    const chunkSize = 1024 * 1024;

    let benchDir = os.tmpdir();
    try {
      await fsp.access(requestedDir, fs.constants.W_OK);
      const st = await fsp.stat(requestedDir);
      if (st.isDirectory()) benchDir = requestedDir;
    } catch {
      benchDir = os.tmpdir();
    }

    const tempFile = path.join(benchDir, `.diskscope-bench-${crypto.randomBytes(6).toString('hex')}.tmp`);
    const writeBuf = crypto.randomBytes(chunkSize);
    const readBuf = Buffer.allocUnsafe(chunkSize);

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
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Speed benchmark failed' });
    } finally {
      await fsp.rm(tempFile, { force: true }).catch(() => {});
    }
  });

  // 4. Real-time streaming filesystem scan (SSE) with O(1) BFS queue
  app.get('/api/scan/stream', async (req: Request, res: Response) => {
    const requestedPath = String(req.query.path || process.cwd());
    const maxNodes = Math.min(180_000, Math.max(1000, Number(req.query.maxNodes) || 60_000));
    const rootPath = path.resolve(requestedPath);
    const hostOs = getHostOS();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    req.on('close', () => {
      aborted = true;
    });

    const emit = (event: string, data: unknown) => {
      if (aborted || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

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
      for (const dev of devSnapshot.devices) {
        for (const l of dev.logicalDrives) {
          if (rootPath.startsWith(l.mountPath) && l.mountPath.length > longestMount) {
            longestMount = l.mountPath.length;
            matchedDevice = dev;
            matchedFs = l.fileSystem;
          }
        }
      }

      const nodes: Array<{
        id: number;
        parentId: number | null;
        name: string;
        path: string;
        isDir: boolean;
        size: number;
        lastModified: number;
      }> = [
        {
          id: 0,
          parentId: null,
          name: rootPath === '/' ? '/' : path.basename(rootPath) || rootPath,
          path: rootPath,
          isDir: true,
          size: 0,
          lastModified: rootStat.mtimeMs,
        },
      ];

      // O(1) index-cursor BFS queue instead of O(n) Array.shift()
      const queue: Array<{ id: number; dirPath: string }> = [{ id: 0, dirPath: rootPath }];
      let qIdx = 0;
      let nextId = 1;
      let filesScanned = 0;
      let foldersScanned = 1;
      let bytesScanned = 0;
      let truncated = false;
      let lastEmit = performance.now();

      emit('progress', {
        phase: 'enumerating',
        percent: 5,
        filesScanned: 0,
        foldersScanned: 1,
        bytesScanned: 0,
        filesPerSecond: 0,
        currentPath: rootPath,
        elapsedMs: 1,
      });

      while (qIdx < queue.length && !aborted) {
        if (nodes.length >= maxNodes) {
          truncated = true;
          break;
        }
        const current = queue[qIdx++];

        if (hostOs === 'linux' && VIRTUAL_LINUX_MOUNTS.has(current.dirPath) && rootPath === '/') {
          continue;
        }

        let dir: fs.Dir;
        try {
          dir = await fsp.opendir(current.dirPath, { bufferSize: 128 });
        } catch {
          continue;
        }

        try {
          for await (const dirent of dir) {
            if (aborted) break;
            if (nodes.length >= maxNodes) {
              truncated = true;
              break;
            }
            if (dirent.isSymbolicLink()) continue;

            const fullPath = path.join(current.dirPath, dirent.name);
            if (hostOs === 'linux' && VIRTUAL_LINUX_MOUNTS.has(fullPath) && rootPath === '/') {
              continue;
            }

            if (dirent.isDirectory()) {
              const id = nextId++;
              let mtime = Date.now();
              try {
                const st = await fsp.lstat(fullPath);
                mtime = st.mtimeMs;
                ioTracker.readOps += 1;
              } catch {
                // Keep fallback mtime
              }
              nodes.push({
                id,
                parentId: current.id,
                name: dirent.name,
                path: fullPath,
                isDir: true,
                size: 0,
                lastModified: mtime,
              });
              foldersScanned++;
              queue.push({ id, dirPath: fullPath });
            } else if (dirent.isFile()) {
              try {
                const st = await fsp.lstat(fullPath);
                nodes.push({
                  id: nextId++,
                  parentId: current.id,
                  name: dirent.name,
                  path: fullPath,
                  isDir: false,
                  size: st.size,
                  lastModified: st.mtimeMs,
                });
                filesScanned++;
                bytesScanned += st.size;
                ioTracker.scanBytes += st.size;
                ioTracker.readOps += 1;
              } catch {
                continue;
              }
            }

            const now = performance.now();
            if (now - lastEmit >= 65) {
              const elapsedMs = Math.max(1, now - start);
              const pending = queue.length - qIdx;
              const pct = Math.min(95, Math.round((nodes.length / Math.max(1, nodes.length + pending * 4)) * 92));
              emit('progress', {
                phase: 'enumerating',
                percent: Math.max(6, pct),
                filesScanned,
                foldersScanned,
                bytesScanned,
                filesPerSecond: Math.round((filesScanned / elapsedMs) * 1000),
                currentPath: fullPath,
                elapsedMs,
              });
              lastEmit = now;
            }
          }
        } catch {
          // Directory read interrupted or permission error
        }
      }

      if (aborted) {
        res.end();
        return;
      }

      const durationMs = Math.max(1, performance.now() - start);
      emit('progress', {
        phase: 'indexing',
        percent: 98,
        filesScanned,
        foldersScanned,
        bytesScanned,
        filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
        currentPath: 'Finalizing flat arena index',
        elapsedMs: durationMs,
      });

      emit('complete', {
        meta: {
          id: `live:${rootPath}`,
          label: rootPath === '/' ? 'Root Filesystem (/)' : path.basename(rootPath) || rootPath,
          mountPath: rootPath,
          os: hostOs,
          driveType: matchedDevice?.kind ?? 'virtual',
          fileSystem: matchedFs,
          totalCapacityBytes: fsBytes?.total ?? Math.max(bytesScanned, 1),
          usedBytes: bytesScanned,
          durationMs,
          filesScanned,
          foldersScanned,
          filesPerSecond: Math.round((filesScanned / durationMs) * 1000),
          truncated,
        },
        nodes,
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

  // 6. Safe real cleanup with server-side guardrails & EXDEV-safe session Trash
  app.post('/api/cleanup', async (req: Request, res: Response) => {
    const targets = (req.body?.targets ?? []) as string[];
    const mode = req.body?.mode === 'permanent' ? 'permanent' : 'trash';
    const hostOs = getHostOS();
    const cwd = path.resolve(process.cwd());

    const removed: string[] = [];
    const blocked: Array<{ path: string; reason: string }> = [];
    const errors: Array<{ path: string; message: string }> = [];
    const trashItems: TrashRecord['items'] = [];
    const entryId = `trash-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    if (mode === 'trash') {
      await fsp.mkdir(path.join(TRASH_ROOT, entryId), { recursive: true });
    }

    for (const raw of targets) {
      if (typeof raw !== 'string') continue;
      const target = path.resolve(raw);
      const guard = checkProtectedPath(target, hostOs);
      if (guard.isProtected) {
        blocked.push({ path: target, reason: guard.reason ?? 'Protected system path' });
        continue;
      }
      if (target === cwd) {
        blocked.push({ path: target, reason: 'Cannot delete the active application directory.' });
        continue;
      }

      try {
        const st = await fsp.lstat(target);
        if (mode === 'trash') {
          const dest = path.join(TRASH_ROOT, entryId, `${crypto.randomBytes(4).toString('hex')}-${path.basename(target)}`);
          await moveCrossDeviceSafe(target, dest, st.isDirectory());
          trashItems.push({ originalPath: target, trashPath: dest, isDir: st.isDirectory(), size: st.size });
        } else {
          await fsp.rm(target, { recursive: true, force: true });
        }
        ioTracker.writeOps += 1;
        removed.push(target);
      } catch (err) {
        errors.push({ path: target, message: (err as Error).message });
      }
    }

    if (mode === 'trash' && trashItems.length > 0) {
      serverTrashRecords.set(entryId, { entryId, items: trashItems });
    }

    res.json({
      entryId: mode === 'trash' && trashItems.length > 0 ? entryId : null,
      removed,
      blocked,
      errors,
    });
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

    for (const item of record.items) {
      try {
        await fsp.mkdir(path.dirname(item.originalPath), { recursive: true });
        await moveCrossDeviceSafe(item.trashPath, item.originalPath, item.isDir);
        ioTracker.writeOps += 1;
        restored.push(item.originalPath);
      } catch (err) {
        errors.push({ path: item.originalPath, message: (err as Error).message });
      }
    }

    serverTrashRecords.delete(entryId);
    res.json({ restored, errors });
  });

  // Ensure unmatched /api/* routes always return JSON 404 instead of SPA HTML fallback
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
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

  app.listen(PORT, HOST, () => {
    console.log(`DiskScope live server listening on http://${HOST}:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start DiskScope server:', err);
  process.exit(1);
});
