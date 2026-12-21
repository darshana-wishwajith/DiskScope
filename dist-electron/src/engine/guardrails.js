import { normalizePathSlashes } from './format.js';
function startsWithSegment(path, prefix) {
    const normPrefix = prefix.toLowerCase().replace(/\/$/, '');
    return path === normPrefix || path.startsWith(`${normPrefix}/`);
}
function containsSegment(path, segment) {
    const s = segment.toLowerCase();
    return path.includes(`/${s}/`) || path.endsWith(`/${s}`);
}
export const GUARDRAIL_RULES = [
    // Windows
    {
        id: 'win-windows-dir',
        os: 'windows',
        pattern: 'C:\\Windows\\',
        label: 'Windows OS Directory',
        reason: 'Contains core Windows kernel, drivers, DLLs, and system services.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, 'c:/windows') &&
            !startsWithSegment(p, 'c:/windows/temp') &&
            !startsWithSegment(p, 'c:/windows/softwaredistribution/download'),
    },
    {
        id: 'win-program-files',
        os: 'windows',
        pattern: 'C:\\Program Files\\ (and x86)',
        label: 'Installed Applications',
        reason: 'Managed by Windows Installer; use system uninstallers instead of raw deletion.',
        severity: 'system',
        matcher: (p) => startsWithSegment(p, 'c:/program files') ||
            startsWithSegment(p, 'c:/program files (x86)'),
    },
    {
        id: 'win-boot-efi',
        os: 'windows',
        pattern: 'pagefile.sys · hiberfil.sys · Boot',
        label: 'Windows Boot & Virtual Memory',
        reason: 'System paging, hibernation, and EFI boot files locked by the OS kernel.',
        severity: 'critical',
        matcher: (p) => p === 'c:/pagefile.sys' ||
            p === 'c:/hiberfil.sys' ||
            p === 'c:/swapfile.sys' ||
            startsWithSegment(p, 'c:/boot') ||
            startsWithSegment(p, 'c:/recovery') ||
            containsSegment(p, 'system volume information'),
    },
    {
        id: 'win-program-data-defender',
        os: 'windows',
        pattern: 'C:\\ProgramData\\Microsoft\\Windows Defender',
        label: 'Security Definitions & Engine',
        reason: 'Windows Defender security engine and real-time protection store.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, 'c:/programdata/microsoft/windows defender'),
    },
    // macOS
    {
        id: 'mac-system-sip',
        os: 'macos',
        pattern: '/System',
        label: 'macOS Sealed System Volume',
        reason: 'Protected by System Integrity Protection (SIP); required to boot macOS.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, '/system'),
    },
    {
        id: 'mac-library-apple',
        os: 'macos',
        pattern: '/Library/Apple · /Library/Extensions',
        label: 'Apple Core Frameworks & Kexts',
        reason: 'Signed system frameworks and hardware kernel extensions.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, '/library/apple') ||
            startsWithSegment(p, '/library/extensions'),
    },
    {
        id: 'mac-unix-core',
        os: 'macos',
        pattern: '/usr · /bin · /sbin · /private/etc',
        label: 'Unix Core Binaries',
        reason: 'Essential POSIX utilities, shell binaries, and system configuration.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, '/usr') ||
            startsWithSegment(p, '/bin') ||
            startsWithSegment(p, '/sbin') ||
            startsWithSegment(p, '/private/etc'),
    },
    // Linux
    {
        id: 'linux-kernel-boot',
        os: 'linux',
        pattern: '/boot · /lib · /lib64 · /proc · /sys',
        label: 'Linux Kernel & Runtime',
        reason: 'Kernel images, shared runtime libraries, and virtual kernel filesystems.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, '/boot') ||
            startsWithSegment(p, '/lib') ||
            startsWithSegment(p, '/lib64') ||
            startsWithSegment(p, '/proc') ||
            startsWithSegment(p, '/sys') ||
            startsWithSegment(p, '/dev'),
    },
    {
        id: 'linux-etc-bin',
        os: 'linux',
        pattern: '/etc · /bin · /sbin · /usr',
        label: 'Linux System Configuration & Binaries',
        reason: 'Host configuration files and system-managed executables.',
        severity: 'critical',
        matcher: (p) => startsWithSegment(p, '/etc') ||
            startsWithSegment(p, '/bin') ||
            startsWithSegment(p, '/sbin') ||
            startsWithSegment(p, '/usr'),
    },
    // Cross-platform safety guard
    {
        id: 'all-git-objects',
        os: 'all',
        pattern: '.git/objects',
        label: 'Git Repository History',
        reason: 'Deleting .git object history permanently destroys uncommitted and committed history.',
        severity: 'system',
        matcher: (p) => containsSegment(p, '.git/objects') || p.endsWith('/.git/config'),
    },
    {
        id: 'all-ssh-keys',
        os: 'all',
        pattern: '.ssh/',
        label: 'SSH Identity & Keys',
        reason: 'Contains private cryptographic keys used for authentication.',
        severity: 'system',
        matcher: (p) => containsSegment(p, '.ssh'),
    },
];
export function checkProtectedPath(rawPath, os) {
    const normalized = normalizePathSlashes(rawPath).toLowerCase().replace(/\/$/, '');
    // Never allow deleting a drive root itself.
    if (normalized === '' ||
        normalized === '/' ||
        /^[a-z]:$/.test(normalized)) {
        return {
            isProtected: true,
            ruleId: 'all-volume-root',
            reason: 'Volume root directories cannot be queued for deletion.',
        };
    }
    for (const rule of GUARDRAIL_RULES) {
        if (rule.os !== 'all' && rule.os !== os)
            continue;
        if (rule.matcher(normalized)) {
            return {
                isProtected: true,
                ruleId: rule.id,
                reason: rule.reason,
            };
        }
    }
    return {
        isProtected: false,
        ruleId: null,
        reason: null,
    };
}
