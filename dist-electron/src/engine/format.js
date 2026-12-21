const SI_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
const IEC_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
export function formatBytes(bytes, binary = false) {
    if (!Number.isFinite(bytes) || bytes <= 0)
        return '0 B';
    const base = binary ? 1024 : 1000;
    const units = binary ? IEC_UNITS : SI_UNITS;
    const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(base)), units.length - 1);
    const value = bytes / Math.pow(base, exponent);
    if (exponent === 0)
        return `${Math.round(value)} B`;
    const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(decimals)} ${units[exponent]}`;
}
export function formatCount(count) {
    if (!Number.isFinite(count) || count < 0)
        return '0';
    return Math.round(count).toLocaleString('en-US');
}
export function formatPercent(ratio) {
    if (!Number.isFinite(ratio) || ratio <= 0)
        return '0.0%';
    const pct = ratio * 100;
    if (pct < 0.1)
        return '<0.1%';
    if (pct >= 100)
        return '100%';
    return `${pct.toFixed(pct >= 10 ? 1 : 1)}%`;
}
export function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0)
        return '0 ms';
    if (ms < 1000)
        return `${Math.round(ms)} ms`;
    if (ms < 60_000)
        return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
    const mins = Math.floor(ms / 60_000);
    const secs = Math.round((ms % 60_000) / 1000);
    return `${mins}m ${secs}s`;
}
export function formatRelativeAge(timestampMs, nowMs = Date.now()) {
    const diffMs = Math.max(0, nowMs - timestampMs);
    const days = Math.floor(diffMs / 86_400_000);
    if (days === 0)
        return 'Today';
    if (days === 1)
        return '1d ago';
    if (days < 30)
        return `${days}d ago`;
    const months = Math.floor(days / 30);
    if (months < 12)
        return `${months}mo ago`;
    const years = Math.floor(days / 365);
    return `${years}y ago`;
}
export function formatDateShort(timestampMs) {
    if (!Number.isFinite(timestampMs) || timestampMs <= 0)
        return '—';
    const d = new Date(timestampMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}
export function extractExtension(filename) {
    const lastDot = filename.lastIndexOf('.');
    if (lastDot <= 0 || lastDot === filename.length - 1)
        return '';
    return filename.slice(lastDot + 1).toLowerCase();
}
export function normalizePathSlashes(path) {
    return path.replace(/\\/g, '/').replace(/\/+/g, '/');
}
export function getBaseName(path) {
    const clean = normalizePathSlashes(path).replace(/\/$/, '');
    const idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(idx + 1) : clean;
}
export const KB = 1000;
export const MB = 1_000_000;
export const GB = 1_000_000_000;
export const TB = 1_000_000_000_000;
export const DAY_MS = 86_400_000;
