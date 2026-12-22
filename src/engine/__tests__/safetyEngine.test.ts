import test from 'node:test';
import assert from 'node:assert/strict';
import { assessDeletionSafety, SAFETY_RULES } from '../safetyEngine.ts';
import { analyzeFileOffline } from '../offlineAnalyzer.ts';

test('safetyEngine exports rich rule definitions', () => {
  assert.ok(SAFETY_RULES.length >= 10, 'expected comprehensive safety rules');
  for (const rule of SAFETY_RULES) {
    assert.ok(rule.id.length > 0);
    assert.ok(rule.title.length > 0);
    assert.ok(rule.deletionEffect.length > 0);
  }
});

test('safetyEngine hard-blocks critical OS, registry, installer, runtime, and credential paths', () => {
  const blockedCases: Array<{ path: string; os: 'windows' | 'macos' | 'linux'; isDir?: boolean }> = [
    { path: 'C:\\Windows\\System32\\kernel32.dll', os: 'windows' },
    { path: 'C:\\Users\\Alice\\NTUSER.DAT', os: 'windows' },
    { path: 'C:\\Windows\\Installer\\1234abcd.msi', os: 'windows' },
    { path: 'C:\\ProgramData\\Package Cache\\{ABC-123}', os: 'windows', isDir: true },
    { path: 'C:\\Program Files\\MyApp\\vcruntime140.dll', os: 'windows' },
    { path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\DiskScope\\resources\\app.asar', os: 'windows' },
    { path: 'C:\\Users\\Alice\\repo\\.git\\objects', os: 'windows', isDir: true },
    { path: '/home/alice/.ssh/id_rsa', os: 'linux' },
    { path: '/etc/systemd/system/app.service', os: 'linux' },
    { path: '/var/lib/dpkg/status', os: 'linux' },
    { path: '/Users/alice/Library/Keychains/login.keychain-db', os: 'macos' },
    { path: '/Library/LaunchDaemons/com.example.plist', os: 'macos' },
    { path: 'C:\\Windows\\System32\\drivers\\disk.sys', os: 'windows' },
  ];

  for (const tc of blockedCases) {
    const res = assessDeletionSafety(tc.path, tc.os, { isDir: tc.isDir, strictMode: true });
    assert.equal(res.verdict, 'blocked', `expected blocked for ${tc.path}, got ${res.verdict}`);
    assert.equal(res.canOverride, false, `expected non-overridable block for ${tc.path}`);
    assert.ok(res.reason.length > 0, `expected explanation reason for ${tc.path}`);
    assert.ok(res.deletionEffect.length > 0, `expected deletionEffect for ${tc.path}`);
  }
});

test('safetyEngine blocks symlinks pointing into protected targets', () => {
  const res = assessDeletionSafety('C:\\Users\\Alice\\Temp\\shortcut-to-sys', 'windows', {
    symlinkTarget: 'C:\\Windows\\System32\\drivers',
    strictMode: true,
  });
  assert.equal(res.verdict, 'blocked');
  assert.equal(res.canOverride, false);
  assert.ok(res.title.toLowerCase().includes('symlink') || res.title.toLowerCase().includes('windows'));
});

test('safetyEngine flags high-risk application binaries, databases, VMs, and manifests', () => {
  const highRiskCases: Array<{ path: string; os: 'windows' | 'macos' | 'linux'; isDir?: boolean }> = [
    { path: 'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data', os: 'windows' },
    { path: 'C:\\Users\\Alice\\AppData\\Roaming\\Code\\User\\globalStorage\\state.vscdb', os: 'windows' },
    { path: 'D:\\Tools\\Editor\\custom-plugin.dll', os: 'windows' },
    { path: 'D:\\Tools\\Editor\\launcher.exe', os: 'windows' },
    { path: 'D:\\VMs\\Ubuntu\\disk.vhdx', os: 'windows' },
    { path: '/home/alice/project/.env', os: 'linux' },
    { path: '/home/alice/project/package.json', os: 'linux' },
    { path: 'D:\\SteamLibrary\\steamapps\\common\\MyGame', os: 'windows', isDir: true },
  ];

  for (const tc of highRiskCases) {
    const res = assessDeletionSafety(tc.path, tc.os, { isDir: tc.isDir, strictMode: true });
    assert.equal(res.verdict, 'high-risk', `expected high-risk for ${tc.path}, got ${res.verdict}`);
    assert.equal(res.canOverride, true, `expected overridable high-risk for ${tc.path}`);
    assert.ok(
      res.associatedSoftware && res.associatedSoftware.length > 0,
      `expected associatedSoftware for ${tc.path}`,
    );
  }
});

test('safetyEngine marks caches, temp files, logs, and crash dumps as safe', () => {
  const safeCases: Array<{ path: string; os: 'windows' | 'macos' | 'linux'; isDir?: boolean }> = [
    { path: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\tmp1234.tmp', os: 'windows' },
    { path: 'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache', os: 'windows', isDir: true },
    { path: '/var/log/app-debug.log', os: 'linux' },
    { path: 'C:\\Users\\Alice\\AppData\\Local\\CrashDumps\\app.dmp', os: 'windows' },
  ];

  for (const tc of safeCases) {
    const res = assessDeletionSafety(tc.path, tc.os, { isDir: tc.isDir, strictMode: true });
    assert.equal(res.verdict, 'safe', `expected safe for ${tc.path}, got ${res.verdict}`);
    assert.equal(res.canOverride, true);
  }
});

test('safetyEngine strictMode=false downgrades software runtime blocks to high-risk while keeping OS paths blocked', () => {
  const runtimeRes = assessDeletionSafety('D:\\Apps\\MyTool\\vcruntime140.dll', 'windows', {
    strictMode: false,
  });
  assert.equal(runtimeRes.verdict, 'high-risk');
  assert.equal(runtimeRes.canOverride, true);

  const osRes = assessDeletionSafety('C:\\Windows\\System32\\ntoskrnl.exe', 'windows', {
    strictMode: false,
  });
  assert.equal(osRes.verdict, 'blocked');
  assert.equal(osRes.canOverride, false);
});

test('offlineAnalyzer produces rich structured impact summaries with zero network access', () => {
  const targets = [
    {
      path: 'D:\\Projects\\WebApp\\node_modules',
      name: 'node_modules',
      isDir: true,
      os: 'windows' as const,
      sizeBytes: 420_000_000,
      siblings: ['package.json', 'src', 'tsconfig.json'],
    },
    {
      path: 'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache',
      name: 'Cache',
      isDir: true,
      os: 'windows' as const,
      sizeBytes: 900_000_000,
    },
    {
      path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\DiskScope\\resources\\app.asar',
      name: 'app.asar',
      isDir: false,
      os: 'windows' as const,
      sizeBytes: 18_000_000,
    },
    {
      path: 'D:\\CustomApp\\helper.dll',
      name: 'helper.dll',
      isDir: false,
      os: 'windows' as const,
      sizeBytes: 2_400_000,
      siblings: ['CustomApp.exe', 'README.txt'],
    },
    {
      path: 'D:\\Misc\\mystery-data.bin',
      name: 'mystery-data.bin',
      isDir: false,
      os: 'windows' as const,
      sizeBytes: 512_000,
      siblings: ['launcher.exe', 'config.json'],
    },
  ];

  for (const t of targets) {
    const summary = analyzeFileOffline({
      path: t.path,
      name: t.name,
      isDir: t.isDir,
      os: t.os,
      size: t.sizeBytes,
      siblings: t.siblings,
      strictMode: true,
    });
    assert.equal(summary.usedMode, 'offline');
    assert.ok(summary.whatIsIt.length > 10, `whatIsIt missing for ${t.name}`);
    assert.ok(summary.associatedSoftware.length > 0, `associatedSoftware missing for ${t.name}`);
    assert.ok(summary.purpose.length > 10, `purpose missing for ${t.name}`);
    assert.ok(summary.dependencies.length > 0, `dependencies missing for ${t.name}`);
    assert.ok(summary.deletionEffect.length > 10, `deletionEffect missing for ${t.name}`);
    assert.ok(summary.recommendation.length > 10, `recommendation missing for ${t.name}`);
    assert.ok(summary.safety.verdict.length > 0);
  }
});
