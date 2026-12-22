import type { FileAnalysisSummary, OperatingSystem, SafetyAssessment } from './types.js';
import { formatBytes, normalizePathSlashes } from './format.js';
import { assessDeletionSafety } from './safetyEngine.js';

export interface AnalyzeTargetInput {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  os: OperatingSystem;
  category?: string;
  extension?: string;
  fileCount?: number;
  siblings?: string[];
  childrenSample?: string[];
  strictMode?: boolean;
  symlinkTargetProtected?: boolean;
  symlinkTarget?: string;
}

interface OfflineKnowledgeEntry {
  test: (normLower: string, baseLower: string, extLower: string, isDir: boolean) => boolean;
  whatIsIt: string;
  associatedSoftware: string;
  purpose: string;
  dependencies: string[];
  deletionEffect: string;
  recommendation: string;
  regeneratesAutomatically: boolean;
}

const OFFLINE_KNOWLEDGE_BASE: OfflineKnowledgeEntry[] = [
  // Node / JS / Web Dev
  {
    test: (p, b, _e, d) => d && b === 'node_modules',
    whatIsIt: 'Node.js dependency folder containing third-party JavaScript and TypeScript packages.',
    associatedSoftware: 'Node.js / npm / pnpm / yarn / Vite / Electron',
    purpose: 'Stores installed libraries and build tools required to run, compile, and bundle this project.',
    dependencies: ['package.json', 'package-lock.json / pnpm-lock.yaml / yarn.lock', 'Project dev & build scripts'],
    deletionEffect: 'The project will stop running and building until you run npm install (or pnpm/yarn install) again. Source code and git history are unaffected.',
    recommendation: 'Review carefully — safe to remove for old inactive projects to save significant disk space.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b, _e, d) => d && (b === 'npm-cache' || b === '_cacache' || p.includes('/npm-cache/')),
    whatIsIt: 'Local npm package download cache.',
    associatedSoftware: 'Node.js / npm',
    purpose: 'Caches downloaded tarballs and registry metadata so repeated package installs finish faster and work offline.',
    dependencies: ['No active project runtime dependencies'],
    deletionEffect: 'Installed projects keep working normally. Future npm install runs will simply re-download packages from the registry.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b, _e, d) => d && ['.next', '.nuxt', '.vite', '.turbo', '.parcel-cache', 'dist', 'build', 'out'].includes(b),
    whatIsIt: 'Compiled build output or bundler cache directory.',
    associatedSoftware: 'Web / Frontend Build Toolchain (Vite, Next.js, Webpack, esbuild)',
    purpose: 'Holds generated JavaScript, CSS, or incremental compile caches created during development or production builds.',
    dependencies: ['Source files in src/', 'Build script in package.json'],
    deletionEffect: 'Does not harm source code. Running your build or dev server command regenerates it cleanly.',
    recommendation: 'Safe to delete unless you need the compiled release bundle right now.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b, _e, d) => d && (b === '.gradle' || p.includes('/.gradle/caches')),
    whatIsIt: 'Gradle build cache and dependency archive.',
    associatedSoftware: 'Gradle / Android Studio / Java Build Tools',
    purpose: 'Caches downloaded Android/Java dependencies and compiled task outputs for faster builds.',
    dependencies: ['build.gradle', 'Android Studio Sync'],
    deletionEffect: 'Safe for source code. The next Gradle build or Android Studio sync will re-download needed artifacts.',
    recommendation: 'Safe to delete if disk space is low (expect a slower next build).',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b, _e, d) => d && (b === '__pycache__' || b === '.pytest_cache' || b === '.mypy_cache'),
    whatIsIt: 'Python bytecode or test-runner cache directory.',
    associatedSoftware: 'Python',
    purpose: 'Stores compiled .pyc bytecode and test metadata so Python imports and tests start faster.',
    dependencies: ['Adjacent .py source files'],
    deletionEffect: 'Zero risk to source code. Python automatically recreates these files the next time scripts execute.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b, _e, d) => d && (b === 'venv' || b === '.venv'),
    whatIsIt: 'Python virtual environment directory.',
    associatedSoftware: 'Python (venv / pip / uv)',
    purpose: 'Isolates project-specific Python packages and interpreter binaries from the global system Python.',
    dependencies: ['requirements.txt / pyproject.toml', 'Scripts & notebooks referencing this environment'],
    deletionEffect: 'Scripts using this virtual environment will fail with ModuleNotFoundError until you recreate it and reinstall packages.',
    recommendation: 'Review carefully — delete only if you have a requirements file or no longer use this project.',
    regeneratesAutomatically: false,
  },
  {
    test: (p, b, _e, d) => d && b === 'target' && !p.includes('/windows/'),
    whatIsIt: 'Compiled build output directory (commonly Rust Cargo or Maven).',
    associatedSoftware: 'Rust (Cargo) / Apache Maven',
    purpose: 'Stores intermediate object files, dependency artifacts, and compiled executables.',
    dependencies: ['Cargo.toml or pom.xml'],
    deletionEffect: 'Next compile will take longer, but no source code is affected.',
    recommendation: 'Safe to delete for finished or paused projects.',
    regeneratesAutomatically: true,
  },
  // Browsers
  {
    test: (p) =>
      /(google\/chrome|microsoft\/edge|bravesoftware|mozilla\/firefox|opera software)/i.test(p) &&
      (p.includes('/cache') || p.includes('/code cache') || p.includes('/gpucache') || p.includes('/shader')),
    whatIsIt: 'Web browser temporary cache data.',
    associatedSoftware: 'Web Browser (Chrome / Edge / Brave / Firefox)',
    purpose: 'Stores downloaded images, compiled JavaScript bytecode, and GPU shader fragments to speed up repeat page loads.',
    dependencies: ['No bookmarks, passwords, or history stored here'],
    deletionEffect: 'Safe to delete. Websites may load slightly slower on the very first visit as assets re-cache. Close the browser first to avoid locked files.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b) =>
      /(google\/chrome|microsoft\/edge|bravesoftware|mozilla\/firefox)/i.test(p) &&
      ['login data', 'bookmarks', 'history', 'cookies', 'places.sqlite', 'key4.db', 'logins.json'].includes(b),
    whatIsIt: 'Active browser profile database storing personal browser data.',
    associatedSoftware: 'Web Browser (Chrome / Edge / Brave / Firefox)',
    purpose: 'Persists saved passwords, bookmarks, active sign-in cookies, or browsing history.',
    dependencies: ['Browser User Profile', 'Cloud Sync Account', 'Saved Site Logins'],
    deletionEffect: 'Permanently erases your saved browser logins, bookmarks, history, or active website sessions.',
    recommendation: 'Keep — high risk of losing personal browser data.',
    regeneratesAutomatically: false,
  },
  // Windows Internals
  {
    test: (p) => p.includes('/softwaredistribution/download'),
    whatIsIt: 'Downloaded Windows Update installer payloads.',
    associatedSoftware: 'Windows Update Service',
    purpose: 'Holds staged OS and driver update packages before or after installation.',
    dependencies: ['Windows Update (wuauserv)'],
    deletionEffect: 'Safe once updates finish installing. If an update is still pending, Windows will re-download it automatically.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p) => p.includes('/windows/temp') || p.includes('/appdata/local/temp'),
    whatIsIt: 'Operating system or per-user temporary scratch files.',
    associatedSoftware: 'Windows & Installed Applications',
    purpose: 'Short-lived files created by installers, browsers, editors, and background tools during execution.',
    dependencies: ['Active running apps may briefly lock their own current temp files'],
    deletionEffect: 'Safe to remove unused temp files. Any file currently locked by a running app is automatically skipped.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p, b) => b === 'pagefile.sys' || b === 'hiberfil.sys' || b === 'swapfile.sys',
    whatIsIt: 'Windows virtual memory or hibernation image file.',
    associatedSoftware: 'Microsoft Windows Kernel',
    purpose: 'Backs virtual RAM overflow (pagefile/swapfile) or stores full RAM state for Fast Startup and Hibernate.',
    dependencies: ['Windows Memory Manager', 'Power & Hibernation Subsystem'],
    deletionEffect: 'Cannot and must not be deleted manually; Windows locks these files while running and manages them automatically.',
    recommendation: 'Blocked — never delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p) => p.includes('/crashdumps') || p.includes('/minidump') || p.endsWith('.dmp'),
    whatIsIt: 'Application or Windows crash memory dump.',
    associatedSoftware: 'Windows Error Reporting / Installed Apps',
    purpose: 'Snapshots memory after a crash so developers can diagnose why software stopped working.',
    dependencies: ['No runtime dependencies unless actively debugging a recent crash'],
    deletionEffect: 'Safe to delete. Running software does not depend on past crash dumps.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: false,
  },
  {
    test: (p) => p.includes('/winsxs') || p.includes('/system32') || p.includes('/syswow64') || p.includes('/driverstore'),
    whatIsIt: 'Core Windows operating system binaries and side-by-side runtime store.',
    associatedSoftware: 'Microsoft Windows Operating System',
    purpose: 'Supplies system DLLs, kernel services, hardware drivers, and Windows Update servicing versions.',
    dependencies: ['Windows Boot Loader', 'All Installed Windows Software', 'Hardware Devices'],
    deletionEffect: 'Deleting files here can immediately crash Windows, cause a Blue Screen, or prevent booting altogether.',
    recommendation: 'Blocked — never delete.',
    regeneratesAutomatically: false,
  },
  {
    test: (p) => p.includes('/programdata/package cache') || p.includes('/windows/installer'),
    whatIsIt: 'Cached MSI installers and runtime redistribution packages.',
    associatedSoftware: 'Windows Installer & Visual C++ / .NET Redistributables',
    purpose: 'Allows Windows to repair, patch, and cleanly uninstall installed desktop applications.',
    dependencies: ['Add/Remove Programs', 'Software Updaters', 'Visual Studio / Game Runtimes'],
    deletionEffect: 'Removing these packages can break software repairs, updates, and future uninstalls.',
    recommendation: 'Blocked — manage via Windows Installed Apps settings instead.',
    regeneratesAutomatically: false,
  },
  // Desktop Apps & Games
  {
    test: (p) => p.includes('/discord/') && (p.includes('/cache') || p.includes('/code cache') || p.includes('/gpucache')),
    whatIsIt: 'Discord desktop client media and UI cache.',
    associatedSoftware: 'Discord',
    purpose: 'Caches avatars, images, stickers, and UI assets so channels load quickly.',
    dependencies: ['No account or message history stored locally here'],
    deletionEffect: 'Safe to delete. Discord simply re-fetches images as you browse channels.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p) => p.includes('/spotify/') && (p.includes('/storage') || p.includes('/data') || p.includes('/cache')),
    whatIsIt: 'Spotify cached audio stream chunks.',
    associatedSoftware: 'Spotify',
    purpose: 'Buffers recently streamed songs locally to reduce bandwidth usage and speed up replays.',
    dependencies: ['Offline downloaded playlists may need re-downloading'],
    deletionEffect: 'Safe for your account and playlists. Spotify will re-stream songs and re-download offline tracks if needed.',
    recommendation: 'Safe to delete (or clear inside Spotify Settings).',
    regeneratesAutomatically: true,
  },
  {
    test: (p) => p.includes('/nvidia/') || p.includes('/amd/') || p.includes('/d3dscache'),
    whatIsIt: 'GPU compiled shader cache.',
    associatedSoftware: 'DirectX / NVIDIA / AMD Graphics Drivers',
    purpose: 'Stores pre-compiled graphics shaders so games and 3D apps avoid stuttering on repeat launches.',
    dependencies: ['No personal data or driver executables'],
    deletionEffect: 'Safe to delete. Games may briefly recompile shaders and stutter on the next launch.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (p) => p.includes('/steamapps/shadercache') || p.includes('/steamapps/downloading'),
    whatIsIt: 'Steam shader cache or temporary download staging folder.',
    associatedSoftware: 'Steam',
    purpose: 'Stores pre-compiled game shaders or incomplete game download chunks.',
    dependencies: ['Incomplete Steam downloads will restart if removed'],
    deletionEffect: 'Installed games remain intact; shaders regenerate on launch and interrupted updates re-download.',
    recommendation: 'Review carefully — safe if no downloads are currently paused.',
    regeneratesAutomatically: true,
  },
  // Executables, Libraries, Containers, DBs, Media
  {
    test: (_p, b, e, d) => !d && b === 'app.asar',
    whatIsIt: 'Packaged Electron desktop application source archive.',
    associatedSoftware: 'Electron Desktop Application (e.g., VS Code, Discord, Slack, DiskScope)',
    purpose: 'Bundles the application UI, JavaScript logic, and resources required to start and run.',
    dependencies: ['Parent Electron Executable', 'resources.pak', 'Native Node Addons'],
    deletionEffect: 'Immediately crashes or prevents the owning desktop app from launching.',
    recommendation: 'Blocked — uninstall the application properly instead of deleting its archive.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.dll', '.so', '.dylib'].includes(e),
    whatIsIt: 'Shared dynamic-link library containing compiled program code.',
    associatedSoftware: 'Owning Desktop Application or Runtime',
    purpose: 'Provides reusable functions loaded at runtime by executables and plugins in the same software.',
    dependencies: ['Sibling .exe / host binary', 'Other linked libraries'],
    deletionEffect: 'Can crash the owning software on launch or when a feature loads this module ("missing library" error).',
    recommendation: 'Keep — do not delete unless uninstalling the entire owning software.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.vhdx', '.vdi', '.vmdk', '.qcow2'].includes(e),
    whatIsIt: 'Virtual hard disk image file.',
    associatedSoftware: 'WSL2, Docker Desktop, VirtualBox, or VMware',
    purpose: 'Contains an entire virtual filesystem, installed packages, databases, and user data for a VM or container host.',
    dependencies: ['Virtual Machine / WSL Distro / Docker Desktop'],
    deletionEffect: 'Permanently wipes everything inside that virtual machine, Linux distribution, or Docker volume.',
    recommendation: 'Keep — reclaim space using WSL/Docker cleanup commands instead of deleting the disk image.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.sqlite', '.sqlite3', '.db', '.mdb', '.accdb', '.vscdb'].includes(e),
    whatIsIt: 'Local structured database file.',
    associatedSoftware: 'Desktop App, IDE, Browser, or Local Service',
    purpose: 'Stores persistent application state, cached indexes, workspace history, or user records.',
    dependencies: ['Owning Application Data Layer'],
    deletionEffect: 'May crash the app or reset its saved workspace, history, or user data permanently.',
    recommendation: 'Keep or back up before deleting.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.iso', '.msi', '.dmg', '.pkg', '.deb', '.rpm', '.appimage'].includes(e),
    whatIsIt: 'Software installer package or OS disk image.',
    associatedSoftware: 'Software Setup / Installer Utility',
    purpose: 'Used to install or re-install an application or operating system.',
    dependencies: ['Not required by software once installation has already completed'],
    deletionEffect: 'Installed software keeps working normally. You would only need to re-download the installer to reinstall later.',
    recommendation: 'Review carefully — safe to delete if you already installed it.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.log', '.out', '.bak', '.old'].includes(e),
    whatIsIt: 'Application log or backup copy file.',
    associatedSoftware: 'Local Application or Background Service',
    purpose: 'Records diagnostic events, errors, or previous file backups for troubleshooting.',
    dependencies: ['No critical runtime dependency for closed logs'],
    deletionEffect: 'Does not break software execution. Historical troubleshooting logs will be cleared.',
    recommendation: 'Safe to delete.',
    regeneratesAutomatically: true,
  },
  {
    test: (_p, _b, e, d) => !d && ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.wav', '.mp3', '.flac'].includes(e),
    whatIsIt: 'Audio or video media file.',
    associatedSoftware: 'Media Player / Video or Audio Editor',
    purpose: 'Stores personal recordings, movies, screen captures, or creative project media.',
    dependencies: ['Video/audio editing projects may reference this exact path'],
    deletionEffect: 'Media cannot be recreated automatically. Editing timelines referencing it will report missing media.',
    recommendation: 'Keep unless you have confirmed it is backed up or no longer needed.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.pdf', '.docx', '.xlsx', '.pptx', '.txt', '.md', '.csv'].includes(e),
    whatIsIt: 'Document, spreadsheet, presentation, or text record.',
    associatedSoftware: 'Office Suite / Document Viewer / Editor',
    purpose: 'Stores personal, academic, or business written content.',
    dependencies: ['No OS dependency — personal data'],
    deletionEffect: 'Cannot be regenerated automatically once permanently removed.',
    recommendation: 'Review carefully before deleting.',
    regeneratesAutomatically: false,
  },
  {
    test: (_p, _b, e, d) => !d && ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2'].includes(e),
    whatIsIt: 'Compressed archive file.',
    associatedSoftware: 'Archive Utility (7-Zip, WinRAR, Windows Explorer, tar)',
    purpose: 'Bundles backups, downloads, or shared project files into a smaller compressed package.',
    dependencies: ['Verify contents are already extracted or backed up elsewhere'],
    deletionEffect: 'Any unextracted files inside will be permanently lost.',
    recommendation: 'Review carefully before deleting.',
    regeneratesAutomatically: false,
  },
];

export function analyzeFileOffline(
  input: AnalyzeTargetInput,
  precomputedSafety?: SafetyAssessment,
): FileAnalysisSummary {
  const norm = normalizePathSlashes(input.path);
  const normLower = norm.toLowerCase();
  const baseLower = input.name.toLowerCase();
  const dotIdx = baseLower.lastIndexOf('.');
  const extLower = input.isDir ? '' : (input.extension || (dotIdx > 0 ? baseLower.slice(dotIdx) : '')).toLowerCase();
  const safety =
    precomputedSafety ??
    assessDeletionSafety(input.path, input.os, {
      isDir: input.isDir,
      siblings: input.siblings,
      strictMode: input.strictMode ?? true,
      symlinkTargetProtected: input.symlinkTargetProtected,
      symlinkTarget: input.symlinkTarget,
    });

  const matched = OFFLINE_KNOWLEDGE_BASE.find((entry) =>
    entry.test(normLower, baseLower, extLower, input.isDir),
  );

  if (matched) {
    return {
      path: input.path,
      name: input.name,
      isDir: input.isDir,
      size: input.size,
      usedMode: 'offline',
      requestedMode: 'offline',
      model: null,
      fallbackReason: null,
      whatIsIt: matched.whatIsIt,
      associatedSoftware: safety.associatedSoftware || matched.associatedSoftware,
      purpose: matched.purpose,
      dependencies: matched.dependencies,
      deletionEffect:
        safety.verdict === 'blocked' ? safety.deletionEffect : matched.deletionEffect,
      recommendation:
        safety.verdict === 'blocked'
          ? 'Blocked — DiskScope prevents deleting this critical file.'
          : matched.recommendation,
      regeneratesAutomatically: matched.regeneratesAutomatically,
      safety,
      analyzedAt: Date.now(),
    };
  }

  // Dynamic fallback algorithm using path segments, siblings, children, and size
  const pathSegments = norm.split('/').filter(Boolean);
  const parentFolder = pathSegments.length >= 2 ? pathSegments[pathSegments.length - 2] : 'root directory';
  const siblingHint =
    input.siblings && input.siblings.length > 0
      ? `Located beside ${input.siblings.slice(0, 4).join(', ')}${input.siblings.length > 4 ? ` (+${input.siblings.length - 4} more)` : ''}.`
      : null;
  const childHint =
    input.isDir && input.childrenSample && input.childrenSample.length > 0
      ? `Contains items such as ${input.childrenSample.slice(0, 5).join(', ')}.`
      : null;

  const isLikelyAppFolder =
    input.isDir &&
    Boolean(
      input.childrenSample?.some((c) =>
        /\.(exe|dll|pak|asar|so|dylib)$/i.test(c),
      ),
    );

  const effectiveSoftware =
    safety.associatedSoftware ||
    (isLikelyAppFolder
      ? `Desktop application inside "${input.name}"`
      : `Stored under "${parentFolder}"`);

  const whatIsIt = input.isDir
    ? isLikelyAppFolder
      ? `Application folder (${formatBytes(input.size)}) containing executable or runtime library files.`
      : `Directory (${formatBytes(input.size)}${input.fileCount ? `, ${input.fileCount} files` : ''}) inside "${parentFolder}".`
    : `File (${formatBytes(input.size)})${extLower ? ` with extension "${extLower}"` : ''} inside "${parentFolder}".`;

  const purposeParts = [
    safety.reason,
    siblingHint,
    childHint,
  ].filter(Boolean);

  const recommendation =
    safety.verdict === 'blocked'
      ? 'Blocked — DiskScope will not delete this path.'
      : safety.verdict === 'high-risk'
        ? 'High risk — verify no running software depends on it before overriding.'
        : safety.verdict === 'safe'
          ? 'Safe to delete — typically regenerated automatically.'
          : 'Review carefully before deleting.';

  return {
    path: input.path,
    name: input.name,
    isDir: input.isDir,
    size: input.size,
    usedMode: 'offline',
    requestedMode: 'offline',
    model: null,
    fallbackReason: null,
    whatIsIt,
    associatedSoftware: effectiveSoftware,
    purpose: purposeParts.join(' '),
    dependencies: safety.dependencies,
    deletionEffect: safety.deletionEffect,
    recommendation,
    regeneratesAutomatically: safety.verdict === 'safe',
    safety,
    analyzedAt: Date.now(),
  };
}
