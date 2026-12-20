import { buildArenaNodes, type ArenaNodeInput } from './arenaTree';
import { DAY_MS, GB, MB } from './format';
import type { DriveType, OperatingSystem, ScanProgress, ScanVolume } from './types';

export interface DriveProfile {
  id: string;
  label: string;
  subtitle: string;
  mountPath: string;
  os: OperatingSystem;
  driveType: DriveType;
  fileSystem: string;
  totalCapacityBytes: number;
}

export const SIMULATED_DRIVE_PROFILES: DriveProfile[] = [
  {
    id: 'win-nvme-1tb',
    label: 'Workstation NVMe (C:)',
    subtitle: '1 TB NVMe SSD · Windows · Dev & Creative',
    mountPath: 'C:\\',
    os: 'windows',
    driveType: 'nvme',
    fileSystem: 'NTFS',
    totalCapacityBytes: 1000 * GB,
  },
  {
    id: 'win-hdd-2tb',
    label: 'Archive HDD (D:)',
    subtitle: '2 TB SATA HDD · Windows · Media & Backups',
    mountPath: 'D:\\',
    os: 'windows',
    driveType: 'hdd',
    fileSystem: 'NTFS',
    totalCapacityBytes: 2000 * GB,
  },
  {
    id: 'mac-ssd-512gb',
    label: 'MacBook SSD (Macintosh HD)',
    subtitle: '512 GB Apple NVMe · macOS · Engineering',
    mountPath: '/',
    os: 'macos',
    driveType: 'nvme',
    fileSystem: 'APFS',
    totalCapacityBytes: 512 * GB,
  },
];

function createSeededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

class TreeBuilder {
  private inputs: ArenaNodeInput[] = [];
  private nextId = 0;
  private sep: string;
  private nowMs: number;
  public files = 0;
  public dirs = 0;
  public bytes = 0;

  constructor(rootPath: string, sep: string, nowMs: number) {
    this.sep = sep;
    this.nowMs = nowMs;
    this.inputs.push({
      id: 0,
      parentId: null,
      name: rootPath,
      path: rootPath,
      isDir: true,
      size: 0,
      lastModified: nowMs,
    });
    this.nextId = 1;
    this.dirs = 1;
  }

  private join(parentPath: string, name: string): string {
    if (parentPath.endsWith(this.sep)) return `${parentPath}${name}`;
    return `${parentPath}${this.sep}${name}`;
  }

  dir(parentId: number, name: string, ageDays = 2): number {
    const parent = this.inputs[parentId];
    const id = this.nextId++;
    this.inputs.push({
      id,
      parentId,
      name,
      path: this.join(parent.path, name),
      isDir: true,
      size: 0,
      lastModified: this.nowMs - ageDays * DAY_MS,
    });
    this.dirs++;
    return id;
  }

  file(
    parentId: number,
    name: string,
    size: number,
    ageDays: number,
    contentKey?: string,
  ): number {
    const parent = this.inputs[parentId];
    const id = this.nextId++;
    const rounded = Math.max(512, Math.round(size));
    this.inputs.push({
      id,
      parentId,
      name,
      path: this.join(parent.path, name),
      isDir: false,
      size: rounded,
      lastModified: this.nowMs - ageDays * DAY_MS,
      contentKey,
    });
    this.files++;
    this.bytes += rounded;
    return id;
  }

  build(): ArenaNodeInput[] {
    return this.inputs;
  }
}

function buildWindowsNvme(nowMs: number): TreeBuilder {
  const rng = createSeededRng(42019);
  const t = new TreeBuilder('C:\\', '\\', nowMs);

  // Protected Windows OS
  const win = t.dir(0, 'Windows', 90);
  const sys32 = t.dir(win, 'System32', 120);
  t.file(sys32, 'ntoskrnl.exe', 12.4 * MB, 180);
  t.file(sys32, 'shell32.dll', 9.2 * MB, 180);
  const driverStore = t.dir(sys32, 'DriverStore', 60);
  t.file(driverStore, 'nvlddmkm.sys', 18.4 * GB, 75);
  t.file(driverStore, 'd3d12_runtime.cab', 6.8 * GB, 110);
  const winSxS = t.dir(win, 'WinSxS', 40);
  t.file(winSxS, 'manifests-amd64.pack', 14.2 * GB, 55);
  t.file(winSxS, 'servicing-payload.bin', 9.6 * GB, 48);

  const softDist = t.dir(win, 'SoftwareDistribution', 12);
  const wuDownload = t.dir(softDist, 'Download', 12);
  t.file(wuDownload, 'windows11-kb5048667.esd', 4.6 * GB, 14);
  t.file(wuDownload, 'feature-update-delta.cab', 2.3 * GB, 32);

  const winTemp = t.dir(win, 'Temp', 4);
  t.file(winTemp, 'cbs-install-scratch.tmp', 1.4 * GB, 18);
  t.file(winTemp, 'msi-rollback-9812.tmp', 820 * MB, 41);

  t.file(0, 'pagefile.sys', 24 * GB, 1);
  t.file(0, 'hiberfil.sys', 12.8 * GB, 1);

  const pf = t.dir(0, 'Program Files', 30);
  t.file(t.dir(pf, 'Adobe Creative Cloud', 45), 'photoshop-core.pak', 22.4 * GB, 50);
  t.file(t.dir(pf, 'Docker', 20), 'docker-desktop.vhdx', 14.8 * GB, 20);
  t.file(t.dir(pf, 'Microsoft Visual Studio', 60), 'toolchain-msvc.pak', 19.2 * GB, 60);
  t.file(t.dir(pf, 'NVIDIA Corporation', 35), 'cuda-toolkit.bin', 11.4 * GB, 35);

  // User data & dev workspace
  const users = t.dir(0, 'Users', 2);
  const dev = t.dir(users, 'alex', 2);

  // AppData caches, temp, logs
  const appData = t.dir(dev, 'AppData', 1);
  const local = t.dir(appData, 'Local', 1);
  const temp = t.dir(local, 'Temp', 1);
  t.file(temp, 'adobe-media-cache-01.tmp', 3.4 * GB, 22);
  t.file(temp, 'electron-updater-old.tmp', 1.2 * GB, 95);
  t.file(temp, 'chrome-unpack-8921.temp', 940 * MB, 19);
  for (let i = 0; i < 24; i++) {
    t.file(temp, `worker-${i + 100}.tmp`, (35 + rng() * 140) * MB, Math.floor(5 + rng() * 150));
  }

  const crashDumps = t.dir(local, 'CrashDumps', 28);
  t.file(crashDumps, 'blender.exe.18422.dmp', 1.9 * GB, 34);
  t.file(crashDumps, 'node.exe.9912.dmp', 1.1 * GB, 62);
  t.file(crashDumps, 'unreal-editor.dmp', 3.2 * GB, 118);

  const npmCache = t.dir(local, 'npm-cache', 3);
  const cacache = t.dir(npmCache, '_cacache', 3);
  t.file(cacache, 'content-v2-index.pack', 4.8 * GB, 8);
  t.file(cacache, 'tarball-archive-2026.pack', 3.6 * GB, 42);

  const gpuCache = t.dir(local, 'ShaderCache', 4);
  t.file(gpuCache, 'dx12-pipeline-cache.bin', 5.2 * GB, 11);
  t.file(gpuCache, 'vulkan-shaders.cache', 2.9 * GB, 29);

  const chromeCache = t.dir(t.dir(local, 'Google', 2), 'Cache', 2);
  t.file(chromeCache, 'http-media-cache.bin', 4.1 * GB, 4);
  t.file(chromeCache, 'service-worker-bundle.cache', 2.4 * GB, 15);

  const logs = t.dir(local, 'Logs', 1);
  for (let i = 0; i < 18; i++) {
    t.file(logs, `service-2026-${String(i + 1).padStart(2, '0')}.log`, (90 + rng() * 320) * MB, Math.floor(1 + rng() * 210));
  }

  const ssh = t.dir(dev, '.ssh', 310);
  t.file(ssh, 'id_ed25519', 4096, 310);
  t.file(ssh, 'known_hosts', 8192, 12);

  // Projects with heavy node_modules, target, dist
  const projects = t.dir(dev, 'Projects', 1);
  const projNames = [
    { name: 'disk-analyzer-legacy', nm: 6.4 * GB, dist: 1.8 * GB, age: 245 },
    { name: 'realtime-analytics-web', nm: 4.9 * GB, dist: 2.1 * GB, age: 16 },
    { name: 'rust-indexer-core', nm: 1.1 * GB, dist: 14.6 * GB, age: 42, target: true },
    { name: 'marketing-site-v3', nm: 3.7 * GB, dist: 1.4 * GB, age: 185 },
    { name: 'mobile-companion-app', nm: 5.3 * GB, dist: 3.2 * GB, age: 94 },
    { name: 'internal-admin-ui', nm: 4.2 * GB, dist: 980 * MB, age: 120 },
  ];

  for (const p of projNames) {
    const pDir = t.dir(projects, p.name, p.age);
    const src = t.dir(pDir, 'src', p.age);
    t.file(src, 'index.ts', (8 + rng() * 28) * MB, p.age);
    t.file(src, 'engine-bundle.ts', (4 + rng() * 14) * MB, p.age);

    const nm = t.dir(pDir, 'node_modules', p.age);
    t.file(nm, 'electron-prebuilt.bin', p.nm * 0.42, p.age);
    t.file(nm, 'typescript-compiler-pack.js', p.nm * 0.31, p.age);
    t.file(nm, 'webpack-vendor-cache.js', p.nm * 0.27, p.age);

    const outDir = t.dir(pDir, p.target ? 'target' : 'dist', p.age);
    t.file(outDir, p.target ? 'debug-artifacts.rlib' : 'production-bundle.js', p.dist * 0.65, p.age);
    t.file(outDir, p.target ? 'release-symbols.pdb' : 'sourcemaps.map', p.dist * 0.35, p.age);
  }

  // Shared duplicate cluster #1 (large installer ISO mirrored across 3 folders)
  const dl = t.dir(dev, 'Downloads', 3);
  t.file(dl, 'ubuntu-24.04-desktop-amd64.iso', 5.9 * GB, 212, 'ubuntu24-iso-head#full-v1');
  t.file(dl, 'ubuntu-24.04-desktop-amd64 (1).iso', 5.9 * GB, 68, 'ubuntu24-iso-head#full-v1');
  // Partial-hash near-miss decoy (same size, same head, different full body!)
  t.file(dl, 'ubuntu-24.04-custom-remaster.iso', 5.9 * GB, 19, 'ubuntu24-iso-head#full-custom');
  t.file(dl, 'CUDA_12.6_Setup.exe', 3.4 * GB, 198, 'cuda126-exe#v1');
  t.file(dl, 'DockerDesktopInstaller.exe', 1.15 * GB, 152);
  t.file(dl, 'DaVinci_Resolve_19.zip', 4.8 * GB, 286, 'davinci-zip#v1');
  t.file(dl, 'FigmaSetup-x64.exe', 210 * MB, 310);

  // Videos & Creative (with intentional duplicates!)
  const videos = t.dir(dev, 'Videos', 5);
  const rawShoot = t.dir(videos, '4K_Product_Shoot', 24);
  t.file(rawShoot, 'A001_master_cut.mov', 38.4 * GB, 24);
  t.file(rawShoot, 'A002_broll_gimbal.mov', 27.6 * GB, 25);
  t.file(rawShoot, 'A003_drone_aerial.mov', 19.8 * GB, 29);
  t.file(rawShoot, 'Keynote_Export_Final.mp4', 8.4 * GB, 145, 'keynote-mp4#final');
  t.file(videos, 'ScreenRecordings_Archive.mp4', 14.2 * GB, 260);
  t.file(videos, 'Conference_Talk_Master.mkv', 22.8 * GB, 390);

  const docs = t.dir(dev, 'Documents', 2);
  const backups = t.dir(docs, 'Backups', 88);
  t.file(backups, 'ubuntu-24.04-backup.iso', 5.9 * GB, 180, 'ubuntu24-iso-head#full-v1');
  t.file(backups, 'Keynote_Export_Copy.mp4', 8.4 * GB, 90, 'keynote-mp4#final');
  t.file(backups, 'DaVinci_Resolve_19_Backup.zip', 4.8 * GB, 200, 'davinci-zip#v1');
  t.file(backups, 'database-dump-2025.sql.gz', 11.2 * GB, 415);
  t.file(backups, 'design-system-assets.tar.gz', 16.5 * GB, 195);
  t.file(backups, 'client-raw-photos-q3.zip', 28.4 * GB, 305);

  const vms = t.dir(dev, 'VirtualMachines', 65);
  t.file(vms, 'linux-dev-box.vhdx', 64.2 * GB, 45);
  t.file(vms, 'windows-sandbox.vhdx', 42.8 * GB, 220);

  // Steam / Games (real user space hog)
  const games = t.dir(0, 'Games', 12);
  t.file(t.dir(games, 'FlightSimData', 40), 'scenery-world-pack.pak', 88.6 * GB, 40);
  t.file(t.dir(games, 'ShaderBuilds', 12), 'directx-shaders.cache', 6.4 * GB, 15);

  return t;
}

function buildWindowsHdd(nowMs: number): TreeBuilder {
  const rng = createSeededRng(99103);
  const t = new TreeBuilder('D:\\', '\\', nowMs);

  const media = t.dir(0, 'MediaLibrary', 18);
  const cinema = t.dir(media, 'Cinema_4K', 180);
  t.file(cinema, 'Documentary_Master_ProRes.mov', 142 * GB, 310);
  t.file(cinema, 'Feature_Short_ColorGrade.mov', 96 * GB, 265);
  t.file(cinema, 'Festival_Screener.mp4', 18.4 * GB, 220, 'screener-mp4#v1');
  t.file(cinema, 'Behind_The_Scenes_RAW.mxf', 112 * GB, 480);

  const photos = t.dir(media, 'RAW_Photography', 30);
  const years = [2023, 2024, 2025, 2026];
  for (const yr of years) {
    const yDir = t.dir(photos, String(yr), (2026 - yr) * 365 + 20);
    for (let q = 1; q <= 4; q++) {
      const size = (18 + rng() * 32) * GB;
      t.file(yDir, `shoot-${yr}-Q${q}.dng`, size, (2026 - yr) * 365 + q * 45);
    }
  }

  const backups = t.dir(0, 'SystemBackups', 14);
  t.file(backups, 'workstation-image-2025-Q1.vhdx', 184 * GB, 620);
  t.file(backups, 'workstation-image-2026-Q1.vhdx', 216 * GB, 240);
  t.file(backups, 'nas-mirror-snapshot.tar.zst', 128 * GB, 195);
  t.file(backups, 'Festival_Screener_Archive.mp4', 18.4 * GB, 190, 'screener-mp4#v1');
  t.file(backups, 'Festival_Screener_Copy.mp4', 18.4 * GB, 80, 'screener-mp4#v1');
  t.file(backups, 'legacy-photos-bundle.zip', 64 * GB, 510, 'legacy-photos#v1');
  t.file(backups, 'legacy-photos-duplicate.zip', 64 * GB, 320, 'legacy-photos#v1');

  const downloads = t.dir(0, 'Downloads', 45);
  t.file(downloads, 'windows-server-2025.iso', 6.8 * GB, 405);
  t.file(downloads, 'debian-12-dvd.iso', 4.1 * GB, 290);
  t.file(downloads, 'sample-pack-lossless.zip', 24.5 * GB, 210);

  const recycle = t.dir(0, '$Recycle.Bin', 60);
  t.file(recycle, 'deleted-renders-2025.tmp', 32.4 * GB, 95);
  t.file(recycle, 'old-proxies-dump.tmp', 18.6 * GB, 140);

  const logs = t.dir(0, 'Logs', 10);
  for (let i = 0; i < 12; i++) {
    t.file(logs, `robocopy-backup-${i + 1}.log`, (400 + rng() * 900) * MB, 30 + i * 25);
  }

  return t;
}

function buildMacSsd(nowMs: number): TreeBuilder {
  const rng = createSeededRng(77123);
  const t = new TreeBuilder('/', '/', nowMs);

  const sys = t.dir(0, 'System', 180);
  t.file(t.dir(sys, 'Library', 180), 'CoreServices.car', 24.6 * GB, 180);
  const usr = t.dir(0, 'usr', 180);
  t.file(t.dir(usr, 'lib', 180), 'dyld_shared_cache_arm64e', 8.4 * GB, 180);

  const users = t.dir(0, 'Users', 1);
  const alex = t.dir(users, 'alex', 1);

  const lib = t.dir(alex, 'Library', 1);
  const caches = t.dir(lib, 'Caches', 2);
  t.file(t.dir(caches, 'Google', 2), 'chrome-cache.bin', 6.4 * GB, 3);
  t.file(t.dir(caches, 'pip', 25), 'http-wheels.cache', 4.9 * GB, 38);
  t.file(t.dir(caches, 'Homebrew', 14), 'downloads-archive.tar', 7.2 * GB, 24);
  t.file(t.dir(caches, 'DockerDesktop', 10), 'buildx-cache.bin', 11.4 * GB, 16);

  const devDir = t.dir(lib, 'Developer', 4);
  const xcode = t.dir(devDir, 'Xcode', 4);
  const derived = t.dir(xcode, 'DerivedData', 4);
  t.file(derived, 'AppSuite-arm64-index.bin', 24.8 * GB, 8);
  t.file(derived, 'Simulator-Previews.cache', 16.4 * GB, 22);

  const logs = t.dir(lib, 'Logs', 3);
  for (let i = 0; i < 10; i++) {
    t.file(logs, `diagnostic-${i + 1}.log`, (180 + rng() * 420) * MB, 5 + i * 28);
  }

  const projects = t.dir(alex, 'Code', 2);
  const repos = ['electron-studio', 'design-tokens', 'rust-scanner', 'ios-capture'];
  for (const repo of repos) {
    const r = t.dir(projects, repo, 5);
    t.file(t.dir(r, 'src', 3), 'main.ts', (12 + rng() * 40) * MB, 3);
    const nm = t.dir(r, repo === 'rust-scanner' ? 'target' : 'node_modules', 14);
    t.file(nm, 'artifacts.pack', (4.5 + rng() * 8.5) * GB, Math.floor(14 + rng() * 140));
  }

  const dl = t.dir(alex, 'Downloads', 5);
  t.file(dl, 'Xcode_16.2.xip', 3.9 * GB, 145, 'xcode-xip#v1');
  t.file(dl, 'Xcode_16.2_copy.xip', 3.9 * GB, 42, 'xcode-xip#v1');
  t.file(dl, 'Figma-arm64.dmg', 180 * MB, 230);
  t.file(dl, 'Blender-4.3-arm64.dmg', 460 * MB, 165);
  t.file(dl, 'ScreenFlow-Demo.mov', 11.4 * GB, 110, 'demo-mov#v1');

  const movies = t.dir(alex, 'Movies', 18);
  t.file(movies, 'FinalCut_Library.fcpbundle', 92.4 * GB, 18);
  t.file(movies, 'ScreenFlow-Demo-Backup.mov', 11.4 * GB, 48, 'demo-mov#v1');
  t.file(movies, 'Export_2025_Raw.mov', 34.8 * GB, 320);

  const docs = t.dir(alex, 'Documents', 12);
  t.file(docs, 'product-assets-archive.zip', 18.6 * GB, 240);
  t.file(docs, 'quarterly-decks.key', 2.4 * GB, 42);

  return t;
}

export function buildSimulatedVolumeSync(
  profileId: string,
  nowMs = Date.now(),
): ScanVolume {
  const profile =
    SIMULATED_DRIVE_PROFILES.find((p) => p.id === profileId) ?? SIMULATED_DRIVE_PROFILES[0];
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let builder: TreeBuilder;
  if (profile.id === 'win-hdd-2tb') builder = buildWindowsHdd(nowMs);
  else if (profile.id === 'mac-ssd-512gb') builder = buildMacSsd(nowMs);
  else builder = buildWindowsNvme(nowMs);

  const inputs = builder.build();
  const { nodes, nodeIds, rootId } = buildArenaNodes(inputs, profile.os);
  const usedBytes = nodes.get(rootId)?.size ?? 0;
  const elapsed = Math.max(
    1,
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  );

  return {
    id: profile.id,
    label: profile.label,
    mountPath: profile.mountPath,
    os: profile.os,
    driveType: profile.driveType,
    fileSystem: profile.fileSystem,
    totalCapacityBytes: profile.totalCapacityBytes,
    usedBytes,
    rootId,
    scanSource: 'simulator',
    scannedAt: nowMs,
    scanStats: {
      durationMs: elapsed,
      filesScanned: builder.files,
      foldersScanned: builder.dirs,
      bytesScanned: usedBytes,
      filesPerSecond: Math.round((builder.files / elapsed) * 1000),
      peakNodesInMemory: nodeIds.length,
      engineLabel: 'Flat Arena Indexer',
    },
    nodes,
    nodeIds,
  };
}

export async function scanSimulatedVolume(
  profileId: string,
  onProgress?: (progress: ScanProgress) => void,
): Promise<ScanVolume> {
  const profile =
    SIMULATED_DRIVE_PROFILES.find((p) => p.id === profileId) ?? SIMULATED_DRIVE_PROFILES[0];
  const start = performance.now();

  const stages: Array<{ phase: ScanProgress['phase']; pct: number; label: string; delay: number }> = [
    { phase: 'enumerating', pct: 28, label: `${profile.mountPath}Users`, delay: 75 },
    { phase: 'indexing', pct: 64, label: `${profile.mountPath}Projects`, delay: 80 },
    { phase: 'classifying', pct: 90, label: 'Applying junk rules & guardrails', delay: 65 },
  ];

  const volume = buildSimulatedVolumeSync(profile.id);
  const totalFiles = volume.scanStats.filesScanned;
  const totalFolders = volume.scanStats.foldersScanned;

  for (const s of stages) {
    await new Promise((r) => setTimeout(r, s.delay));
    const elapsedMs = Math.max(1, performance.now() - start);
    const scannedNow = Math.round((totalFiles * s.pct) / 100);
    onProgress?.({
      phase: s.phase,
      percent: s.pct,
      filesScanned: scannedNow,
      foldersScanned: Math.round((totalFolders * s.pct) / 100),
      bytesScanned: Math.round((volume.usedBytes * s.pct) / 100),
      filesPerSecond: Math.round((scannedNow / elapsedMs) * 1000),
      currentPath: s.label,
      elapsedMs,
    });
  }

  const finalMs = Math.max(1, performance.now() - start);
  volume.scanStats.durationMs = finalMs;
  volume.scanStats.filesPerSecond = Math.round((totalFiles / finalMs) * 1000);

  onProgress?.({
    phase: 'done',
    percent: 100,
    filesScanned: totalFiles,
    foldersScanned: totalFolders,
    bytesScanned: volume.usedBytes,
    filesPerSecond: volume.scanStats.filesPerSecond,
    currentPath: profile.mountPath,
    elapsedMs: finalMs,
  });

  return volume;
}
