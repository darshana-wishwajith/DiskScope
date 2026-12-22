import type { OperatingSystem, SafetyAssessment, SafetyVerdict } from './types.js';
import { normalizePathSlashes } from './format.js';
import { checkProtectedPath } from './guardrails.js';

export interface SafetyRule {
  id: string;
  os: OperatingSystem | 'all';
  verdict: Exclude<SafetyVerdict, 'safe'>;
  title: string;
  pattern: string;
  associatedSoftware: string;
  reason: string;
  deletionEffect: string;
  dependencies: string[];
  matcher: (ctx: SafetyMatchContext) => boolean;
}

export interface SafetyMatchContext {
  normLower: string;
  baseLower: string;
  extLower: string;
  isDir: boolean;
  os: OperatingSystem;
  siblingsLower: Set<string>;
}

export interface SafetyCheckOptions {
  isDir?: boolean;
  siblings?: string[];
  strictMode?: boolean;
  symlinkTargetProtected?: boolean;
  symlinkTarget?: string;
}

function startsWithSeg(p: string, prefix: string): boolean {
  const np = prefix.toLowerCase().replace(/\/$/, '');
  return p === np || p.startsWith(`${np}/`);
}

function hasSeg(p: string, seg: string): boolean {
  const s = seg.toLowerCase();
  return p.includes(`/${s}/`) || p.endsWith(`/${s}`) || p === s;
}

function hasAnyExt(ext: string, list: string[]): boolean {
  return list.includes(ext);
}

const RUNTIME_DLL_REGEX =
  /^(vcruntime\d+(_\d+)?|msvcp\d+(_\d+)?|msvcr\d+|ucrtbase|kernel32|ntdll|user32|gdi32|advapi32|ole32|shell32|ws2_32|comctl32|libssl.*|libcrypto.*|python\d+|jvm|chrome|electron|ffmpeg|d3dcompiler_\d+|dxcompiler|dxil|vulkan-1)\.dll$/i;

const CRITICAL_APP_BINARIES = new Set([
  'app.asar',
  'resources.pak',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'icudtl.dat',
  'v8_context_snapshot.bin',
  'snapshot_blob.bin',
  'node.exe',
  'python.exe',
  'pythonw.exe',
  'electron.exe',
  'java.exe',
  'javaw.exe',
  'git.exe',
  'powershell.exe',
  'cmd.exe',
  'explorer.exe',
  'svchost.exe',
]);

const PROJECT_MANIFEST_FILES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.toml',
  'cargo.lock',
  'requirements.txt',
  'pyproject.toml',
  'pipfile.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'go.mod',
  'go.sum',
  'composer.json',
  'gemfile',
  'gemfile.lock',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'tsconfig.json',
  'vite.config.ts',
  'vite.config.js',
]);

export const SAFETY_RULES: SafetyRule[] = [
  // ---- BLOCKED (hard stop even if user explicitly commands deletion) ----
  {
    id: 'safe-win-system-dirs',
    os: 'windows',
    verdict: 'blocked',
    title: 'Core Windows System Directory',
    pattern: 'System32 · SysWOW64 · WinSxS · DriverStore',
    associatedSoftware: 'Microsoft Windows Operating System',
    reason: 'Essential kernel binaries, device drivers, and Windows component store.',
    deletionEffect: 'Windows can fail to boot, blue-screen immediately, or lose critical hardware drivers.',
    dependencies: ['Windows Kernel', 'Hardware Drivers', 'All Win32 & .NET Applications'],
    matcher: (c) =>
      hasSeg(c.normLower, 'system32') ||
      hasSeg(c.normLower, 'syswow64') ||
      hasSeg(c.normLower, 'winsxs') ||
      hasSeg(c.normLower, 'driverstore') ||
      startsWithSeg(c.normLower, 'c:/windows/servicing'),
  },
  {
    id: 'safe-win-registry-hives',
    os: 'windows',
    verdict: 'blocked',
    title: 'Windows User Registry Hive',
    pattern: 'NTUSER.DAT · UsrClass.dat · SOFTWARE · SYSTEM',
    associatedSoftware: 'Windows Registry & User Profile Service',
    reason: 'Stores user settings, file associations, startup entries, and installed app metadata.',
    deletionEffect: 'Corrupts your Windows user profile, logs you into a temporary profile, or breaks installed software.',
    dependencies: ['Windows Sign-In', 'Explorer Shell', 'Installed App Settings'],
    matcher: (c) =>
      c.baseLower.startsWith('ntuser.dat') ||
      c.baseLower.startsWith('usrclass.dat') ||
      c.baseLower === 'bootmgr' ||
      c.baseLower === 'bcd',
  },
  {
    id: 'safe-win-installer-cache',
    os: 'windows',
    verdict: 'blocked',
    title: 'Windows Installer & Package Cache',
    pattern: 'Windows\\Installer · ProgramData\\Package Cache',
    associatedSoftware: 'Windows Installer (MSI) & Visual C++ / .NET Redistributables',
    reason: 'Cached installer packages used to repair, update, and uninstall software cleanly.',
    deletionEffect: 'Installed apps, Visual C++ runtimes, and updates can become impossible to repair or uninstall.',
    dependencies: ['Control Panel Uninstall', 'App Repair / Updates', 'Visual Studio / SDKs'],
    matcher: (c) =>
      startsWithSeg(c.normLower, 'c:/windows/installer') ||
      startsWithSeg(c.normLower, 'c:/programdata/package cache'),
  },
  {
    id: 'safe-win-crypto-protect',
    os: 'windows',
    verdict: 'blocked',
    title: 'Windows Security & Credential Store',
    pattern: 'Microsoft\\Crypto · Microsoft\\Protect · Microsoft\\Credentials',
    associatedSoftware: 'Windows DPAPI & Credential Manager',
    reason: 'Stores encryption master keys and saved system/browser passwords.',
    deletionEffect: 'Permanently locks you out of saved passwords, encrypted files, and signed-in app tokens.',
    dependencies: ['Credential Manager', 'Browser Saved Logins', 'EFS Encrypted Files'],
    matcher: (c) =>
      c.normLower.includes('/microsoft/crypto') ||
      c.normLower.includes('/microsoft/protect') ||
      c.normLower.includes('/microsoft/credentials'),
  },
  {
    id: 'safe-win-kernel-driver',
    os: 'windows',
    verdict: 'blocked',
    title: 'Kernel Driver File (.sys)',
    pattern: '*.sys inside system or driver folders',
    associatedSoftware: 'Windows Hardware Driver Stack',
    reason: 'Low-level kernel driver loaded directly by Windows for hardware or security features.',
    deletionEffect: 'Can crash the PC with a Blue Screen (BSOD) or disable storage, Wi-Fi, GPU, or audio hardware.',
    dependencies: ['Windows Boot Loader', 'Plug and Play Manager'],
    matcher: (c) =>
      c.extLower === '.sys' &&
      (startsWithSeg(c.normLower, 'c:/windows') ||
        c.normLower.includes('/drivers/') ||
        c.normLower.includes('/program files')),
  },
  {
    id: 'safe-mac-keychains',
    os: 'macos',
    verdict: 'blocked',
    title: 'macOS Keychain & Launch Services',
    pattern: 'Keychains · /Library/LaunchDaemons',
    associatedSoftware: 'macOS Security Framework & launchd',
    reason: 'Stores saved passwords, certificates, and core background daemon definitions.',
    deletionEffect: 'Breaks app authentication, deletes saved passwords, or disables background services.',
    dependencies: ['Safari & Mail Auth', 'Code Signing Verification', 'System Daemons'],
    matcher: (c) =>
      hasSeg(c.normLower, 'keychains') || startsWithSeg(c.normLower, '/library/launchdaemons'),
  },
  {
    id: 'safe-linux-pkg-db',
    os: 'linux',
    verdict: 'blocked',
    title: 'Linux Package Manager Database',
    pattern: '/var/lib/dpkg · /var/lib/apt · /var/lib/rpm · /var/lib/systemd',
    associatedSoftware: 'System Package Manager & systemd',
    reason: 'Tracks installed packages, shared library dependencies, and service units.',
    deletionEffect: 'Breaks apt/rpm package management, updates, and system service startup.',
    dependencies: ['apt / dpkg / rpm', 'systemd Services', 'Security Updates'],
    matcher: (c) =>
      startsWithSeg(c.normLower, '/var/lib/dpkg') ||
      startsWithSeg(c.normLower, '/var/lib/apt') ||
      startsWithSeg(c.normLower, '/var/lib/rpm') ||
      startsWithSeg(c.normLower, '/var/lib/systemd'),
  },
  {
    id: 'safe-app-runtime-core',
    os: 'all',
    verdict: 'blocked',
    title: 'Core Software Runtime Dependency',
    pattern: 'vcruntime*.dll · msvcp*.dll · app.asar · resources.pak · icudtl.dat',
    associatedSoftware: 'C/C++ Runtime, Electron, Chromium, or Language Runtime',
    reason: 'Shared runtime library or packaged application bundle loaded on every app launch.',
    deletionEffect: 'The software owning this file will crash immediately on startup with a missing module error.',
    dependencies: ['Host Executable', 'Dynamic Loader / Runtime Engine'],
    matcher: (c) =>
      !c.isDir && (RUNTIME_DLL_REGEX.test(c.baseLower) || CRITICAL_APP_BINARIES.has(c.baseLower)),
  },
  {
    id: 'safe-git-core',
    os: 'all',
    verdict: 'blocked',
    title: 'Git Repository Internals',
    pattern: '.git/ · .git/objects · .git/HEAD · .git/config',
    associatedSoftware: 'Git Version Control',
    reason: 'Contains commit history, branches, remotes, and staging database.',
    deletionEffect: 'Permanently destroys repository history, branches, and uncommitted object recovery.',
    dependencies: ['Git CLI', 'IDE Source Control', 'Remote Push/Pull'],
    matcher: (c) =>
      c.normLower.endsWith('/.git') ||
      c.normLower.includes('/.git/objects') ||
      c.normLower.endsWith('/.git/head') ||
      c.normLower.endsWith('/.git/config') ||
      c.normLower.endsWith('/.git/index'),
  },
  {
    id: 'safe-crypto-keys',
    os: 'all',
    verdict: 'blocked',
    title: 'Private Cryptographic / SSH Keys',
    pattern: '.ssh · .gnupg · id_rsa · id_ed25519',
    associatedSoftware: 'OpenSSH / GPG Authentication',
    reason: 'Private keys authenticating your machine to GitHub, servers, and encrypted archives.',
    deletionEffect: 'Locks you out of SSH servers, Git remotes, and encrypted data with no undo.',
    dependencies: ['SSH Client', 'Git over SSH', 'GPG Decryption'],
    matcher: (c) =>
      hasSeg(c.normLower, '.ssh') ||
      hasSeg(c.normLower, '.gnupg') ||
      /^id_(rsa|ed25519|ecdsa|dsa)$/.test(c.baseLower),
  },

  // ---- HIGH-RISK (can crash working apps or lose irreplaceable user data; requires explicit override) ----
  {
    id: 'risk-browser-profile-data',
    os: 'all',
    verdict: 'high-risk',
    title: 'Browser Profile Data (Passwords / Bookmarks / History)',
    pattern: 'Login Data · Bookmarks · Cookies · places.sqlite · key4.db',
    associatedSoftware: 'Web Browser (Chrome, Edge, Brave, Firefox)',
    reason: 'Stores saved logins, bookmarks, active sessions, or browsing history.',
    deletionEffect: 'Logs you out of websites and permanently wipes saved bookmarks, history, or passwords.',
    dependencies: ['Browser Profile', 'Autofill & Saved Passwords', 'Extensions State'],
    matcher: (c) =>
      /(google\/chrome|microsoft\/edge|bravesoftware|mozilla\/firefox|opera software)/i.test(c.normLower) &&
      !c.normLower.includes('/cache') &&
      !c.normLower.includes('/code cache') &&
      !c.normLower.includes('/gpucache') &&
      !c.normLower.includes('/service worker/cachestorage') &&
      ['login data', 'bookmarks', 'history', 'cookies', 'web data', 'preferences', 'places.sqlite', 'key4.db', 'logins.json', 'cookies.sqlite', 'cert9.db'].includes(c.baseLower),
  },
  {
    id: 'risk-app-executable-dir',
    os: 'all',
    verdict: 'high-risk',
    title: 'Installed Application Executable or Library',
    pattern: '*.dll · *.so · *.dylib · *.exe alongside app binaries',
    associatedSoftware: 'Installed Desktop Application',
    reason: 'Dynamic library or executable that sits inside an active application folder.',
    deletionEffect: 'Deleting this file will likely cause the owning software to crash or refuse to launch.',
    dependencies: ['Sibling Application Executables', 'Plugin / Extension Loader'],
    matcher: (c) => {
      if (c.isDir) return false;
      if (hasAnyExt(c.extLower, ['.dll', '.so', '.dylib'])) return true;
      if (c.extLower === '.exe') {
        const looksLikeInstaller =
          c.normLower.includes('/downloads/') ||
          /(setup|install|installer|update|updater)/i.test(c.baseLower);
        const insideAppDir =
          c.normLower.includes('/appdata/local/programs/') ||
          c.normLower.includes('/program files') ||
          c.normLower.includes('/bin/') ||
          c.normLower.includes('/tools/') ||
          c.normLower.includes('/apps/') ||
          c.normLower.includes('/opt/') ||
          (c.siblingsLower.size > 0 && Array.from(c.siblingsLower).some((s) => s.endsWith('.dll') || s.endsWith('.pak')));
        return !looksLikeInstaller && insideAppDir;
      }
      return false;
    },
  },
  {
    id: 'risk-app-database',
    os: 'all',
    verdict: 'high-risk',
    title: 'Application Database / Persistent Store',
    pattern: '*.sqlite · *.db · *.mdb · *.accdb · state.vscdb',
    associatedSoftware: 'Desktop App, IDE, or Local Database Engine',
    reason: 'Structured local database storing app state, workspace history, or user records.',
    deletionEffect: 'Can crash the software on startup or permanently erase saved app data and history.',
    dependencies: ['Application Data Layer', 'Workspace / Sync Index'],
    matcher: (c) =>
      !c.isDir &&
      !c.normLower.includes('/cache') &&
      !c.normLower.includes('/tmp/') &&
      !c.normLower.includes('/temp/') &&
      (hasAnyExt(c.extLower, ['.sqlite', '.sqlite3', '.db', '.mdb', '.accdb', '.vscdb']) ||
        c.baseLower === 'state.vscdb'),
  },
  {
    id: 'risk-env-secrets',
    os: 'all',
    verdict: 'high-risk',
    title: 'Environment Configuration / Certificate File',
    pattern: '.env · .env.* · *.pem · *.pfx · *.p12 · *.key',
    associatedSoftware: 'Local Development Server or TLS/Auth Service',
    reason: 'Contains runtime configuration, API credentials, or signing certificates.',
    deletionEffect: 'Running apps or local dev servers will fail to start or lose authentication access.',
    dependencies: ['App Startup Config', 'TLS / Code Signing', 'External API Connections'],
    matcher: (c) =>
      !c.isDir &&
      (c.baseLower === '.env' ||
        (c.baseLower.startsWith('.env.') && c.baseLower !== '.env.example') ||
        hasAnyExt(c.extLower, ['.pem', '.key', '.pfx', '.p12', '.jks', '.keystore'])),
  },
  {
    id: 'risk-vm-docker-disk',
    os: 'all',
    verdict: 'high-risk',
    title: 'Virtual Machine / WSL / Docker Disk Image',
    pattern: '*.vhdx · *.vdi · *.vmdk · *.qcow2 · /var/lib/docker/volumes',
    associatedSoftware: 'WSL2, Docker Desktop, VirtualBox, or VMware',
    reason: 'Virtual hard drive storing an entire Linux distro, containers, or VM filesystem.',
    deletionEffect: 'Permanently destroys all containers, databases, and files inside the virtual machine or WSL distro.',
    dependencies: ['WSL2 Distribution', 'Docker Volumes & Images', 'VM Snapshots'],
    matcher: (c) =>
      hasAnyExt(c.extLower, ['.vhdx', '.vdi', '.vmdk', '.qcow2', '.hdd']) ||
      c.normLower.includes('/docker/volumes') ||
      c.normLower.includes('/docker/wsl'),
  },
  {
    id: 'risk-steam-game-files',
    os: 'all',
    verdict: 'high-risk',
    title: 'Installed Game Files Directory',
    pattern: 'steamapps/common · Epic Games',
    associatedSoftware: 'Steam / Epic Games Launcher',
    reason: 'Installed game binaries, assets, and runtime dependencies.',
    deletionEffect: 'Breaks the installed game until verified/re-downloaded (tens of gigabytes).',
    dependencies: ['Game Launcher Manifest', 'Save / Mod Integrations'],
    matcher: (c) =>
      c.normLower.includes('/steamapps/common') ||
      c.normLower.includes('/epic games/'),
  },
  {
    id: 'risk-project-manifest',
    os: 'all',
    verdict: 'high-risk',
    title: 'Project Manifest / Build Configuration',
    pattern: 'package.json · lockfiles · Cargo.toml · pom.xml · tsconfig.json',
    associatedSoftware: 'Software Development Project',
    reason: 'Defines project dependencies, build scripts, and locked library versions.',
    deletionEffect: 'Breaks builds, prevents reinstalling dependencies, and can crash development tooling.',
    dependencies: ['Package Manager', 'Build Pipeline', 'IDE Language Server'],
    matcher: (c) => !c.isDir && PROJECT_MANIFEST_FILES.has(c.baseLower),
  },
  {
    id: 'risk-appdata-program',
    os: 'windows',
    verdict: 'high-risk',
    title: 'Per-User Installed Program Folder',
    pattern: 'AppData\\Local\\Programs\\',
    associatedSoftware: 'User-Scope Windows Application (VS Code, Electron apps, Python)',
    reason: 'Contains installed program executables and libraries for your user account.',
    deletionEffect: 'Crashes or uninstalls the app abruptly while leaving broken shortcuts and registry entries.',
    dependencies: ['Start Menu Shortcuts', 'PATH / CLI Shims', 'App Extensions'],
    matcher: (c) => c.normLower.includes('/appdata/local/programs/'),
  },
  {
    id: 'risk-vscode-extensions',
    os: 'all',
    verdict: 'high-risk',
    title: 'Editor Extensions or User Settings',
    pattern: '.vscode/extensions · Code/User/settings.json',
    associatedSoftware: 'Visual Studio Code / Cursor',
    reason: 'Installed editor extensions, keybindings, snippets, or personal settings.',
    deletionEffect: 'Removes installed plugins or resets editor configuration; requires reinstalling extensions.',
    dependencies: ['IDE Tooling', 'Language Servers', 'Custom Keybindings'],
    matcher: (c) =>
      c.normLower.includes('/.vscode/extensions') ||
      (c.normLower.includes('/code/user/') &&
        ['settings.json', 'keybindings.json', 'snippets'].includes(c.baseLower)),
  },
];

export function assessDeletionSafety(
  rawPath: string,
  os: OperatingSystem,
  options: SafetyCheckOptions = {},
): SafetyAssessment {
  const strictMode = options.strictMode ?? true;
  const isDir = options.isDir ?? false;
  const norm = normalizePathSlashes(rawPath).replace(/\/+$/, '');
  const normLower = norm.toLowerCase();
  const segments = norm.split('/').filter(Boolean);
  const baseName = segments[segments.length - 1] ?? rawPath;
  const baseLower = baseName.toLowerCase();
  const dotIdx = baseLower.lastIndexOf('.');
  const extLower = !isDir && dotIdx > 0 ? baseLower.slice(dotIdx) : '';
  const siblingsLower = new Set((options.siblings ?? []).map((s) => s.toLowerCase()));

  // 1. Check symlink target first so a shortcut can never bypass protection
  const resolvedTargetProtected =
    options.symlinkTargetProtected ||
    (options.symlinkTarget ? checkProtectedPath(options.symlinkTarget, os).isProtected : false);
  if (resolvedTargetProtected) {
    return {
      verdict: 'blocked',
      ruleId: 'safe-symlink-target',
      title: 'Protected Symlink Target',
      reason: `This link points to a protected location (${options.symlinkTarget || 'system path'}).`,
      associatedSoftware: 'Operating System / Linked Software',
      deletionEffect: 'Following or removing this link risks damaging the protected target it references.',
      dependencies: ['Linked System Path'],
      canOverride: false,
      confidence: 'high',
    };
  }

  // 2. Existing base OS guardrails (root drives, C:\Windows, Program Files, /System, /etc, etc.)
  const baseGuard = checkProtectedPath(rawPath, os);
  if (baseGuard.isProtected) {
    return {
      verdict: 'blocked',
      ruleId: baseGuard.ruleId,
      title: 'Protected System Location',
      reason: baseGuard.reason ?? 'Critical operating system or application path.',
      associatedSoftware:
        os === 'windows'
          ? 'Microsoft Windows Operating System'
          : os === 'macos'
            ? 'macOS Operating System'
            : 'Linux Operating System',
      deletionEffect: 'Deleting this path can crash the operating system or permanently break installed software.',
      dependencies: ['Operating System Kernel', 'System Services'],
      canOverride: false,
      confidence: 'high',
    };
  }

  const ctx: SafetyMatchContext = {
    normLower,
    baseLower,
    extLower,
    isDir,
    os,
    siblingsLower,
  };

  // 3. Expanded software-crash & dependency rules
  for (const rule of SAFETY_RULES) {
    if (rule.os !== 'all' && rule.os !== os) continue;
    if (rule.matcher(ctx)) {
      const verdict: SafetyVerdict =
        rule.verdict === 'blocked' && !strictMode ? 'high-risk' : rule.verdict;
      return {
        verdict,
        ruleId: rule.id,
        title: rule.title,
        reason: rule.reason,
        associatedSoftware: rule.associatedSoftware,
        deletionEffect: rule.deletionEffect,
        dependencies: rule.dependencies,
        canOverride: verdict !== 'blocked',
        confidence: 'high',
      };
    }
  }

  // 4. Caution: build artifacts, dependencies, installers, downloads
  //    Evaluated before generic tmp/temp so projects inside /tmp still warn properly.
  if (
    hasSeg(normLower, 'node_modules') ||
    hasSeg(normLower, '.next') ||
    hasSeg(normLower, 'dist') ||
    hasSeg(normLower, 'build') ||
    hasSeg(normLower, 'target') ||
    hasSeg(normLower, '.gradle') ||
    hasSeg(normLower, '.turbo') ||
    hasSeg(normLower, 'venv') ||
    hasSeg(normLower, '.venv') ||
    hasSeg(normLower, 'deriveddata') ||
    hasAnyExt(extLower, ['.msi', '.dmg', '.iso', '.pkg', '.deb', '.rpm', '.appimage'])
  ) {
    return {
      verdict: 'caution',
      ruleId: 'caution-regenerable-artifact',
      title: 'Regenerable Artifact or Installer',
      reason: 'Build output, downloaded dependency cache, or software installer package.',
      associatedSoftware: inferSoftwareHint(normLower),
      deletionEffect: 'Usually safe, but projects will need a reinstall/rebuild before running again.',
      dependencies: ['Build Tool / Package Manager'],
      canOverride: true,
      confidence: 'medium',
    };
  }

  // 5. Safe cache / temp / logs / crash dumps
  if (
    hasSeg(normLower, 'temp') ||
    hasSeg(normLower, 'tmp') ||
    hasSeg(normLower, 'cache') ||
    hasSeg(normLower, 'caches') ||
    hasSeg(normLower, 'gpucache') ||
    hasSeg(normLower, 'code cache') ||
    hasSeg(normLower, 'cacheddata') ||
    hasSeg(normLower, 'npm-cache') ||
    hasSeg(normLower, '_cacache') ||
    hasSeg(normLower, 'crashdumps') ||
    hasSeg(normLower, 'minidump') ||
    hasSeg(normLower, 'logs') ||
    hasSeg(normLower, '__pycache__') ||
    hasSeg(normLower, '.pytest_cache') ||
    hasSeg(normLower, 'softwaredistribution/download') ||
    hasAnyExt(extLower, ['.tmp', '.temp', '.dmp', '.log', '.bak', '.old'])
  ) {
    return {
      verdict: 'safe',
      ruleId: 'safe-regenerable-cache',
      title: 'Safe Regenerable File or Folder',
      reason: 'Recognized temporary, cache, crash dump, or rotated log location.',
      associatedSoftware: inferSoftwareHint(normLower),
      deletionEffect: 'Safe to remove. The owning app will recreate needed cache or temp entries automatically.',
      dependencies: ['No critical runtime dependencies'],
      canOverride: true,
      confidence: 'high',
    };
  }

  // 6. Default: user data / unknown — review carefully before deleting
  return {
    verdict: 'caution',
    ruleId: null,
    title: 'General File or Directory',
    reason: 'Not matched by a known OS protection rule or a verified safe-cache rule.',
    associatedSoftware: inferSoftwareHint(normLower),
    deletionEffect: 'May contain personal documents, media, or custom app data. Verify you still do not need it before deleting.',
    dependencies: ['Inspect file purpose before permanently removing'],
    canOverride: true,
    confidence: 'medium',
  };
}

function inferSoftwareHint(normLower: string): string | null {
  if (normLower.includes('google/chrome') || normLower.includes('chrome')) return 'Google Chrome';
  if (normLower.includes('microsoft/edge')) return 'Microsoft Edge';
  if (normLower.includes('bravesoftware')) return 'Brave Browser';
  if (normLower.includes('firefox') || normLower.includes('mozilla')) return 'Mozilla Firefox';
  if (normLower.includes('discord')) return 'Discord';
  if (normLower.includes('slack')) return 'Slack';
  if (normLower.includes('spotify')) return 'Spotify';
  if (normLower.includes('teams')) return 'Microsoft Teams';
  if (normLower.includes('steam')) return 'Steam';
  if (normLower.includes('nvidia')) return 'NVIDIA Graphics Driver';
  if (normLower.includes('amd')) return 'AMD Graphics Driver';
  if (normLower.includes('npm-cache') || normLower.includes('_cacache') || normLower.includes('node_modules')) return 'Node.js / npm';
  if (normLower.includes('.gradle')) return 'Gradle / Android Studio';
  if (normLower.includes('.cargo')) return 'Rust / Cargo';
  if (normLower.includes('pycache') || normLower.includes('venv') || normLower.includes('pip')) return 'Python';
  if (normLower.includes('code/') || normLower.includes('.vscode')) return 'Visual Studio Code';
  if (normLower.includes('jetbrains')) return 'JetBrains IDE';
  if (normLower.includes('softwaredistribution')) return 'Windows Update';
  if (normLower.includes('docker')) return 'Docker';
  if (normLower.includes('wsl')) return 'Windows Subsystem for Linux (WSL)';
  return null;
}
