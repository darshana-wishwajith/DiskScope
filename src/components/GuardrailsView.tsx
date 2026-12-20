import { useMemo, useState } from 'react';
import { CheckCircle2, Lock, ShieldAlert } from 'lucide-react';
import { GUARDRAIL_RULES, checkProtectedPath } from '../engine/guardrails';
import type { OperatingSystem, ScanVolume } from '../engine/types';
import { formatBytes } from '../engine/format';

interface GuardrailsViewProps {
  volume: ScanVolume;
}

export function GuardrailsView({ volume }: GuardrailsViewProps) {
  const [testPath, setTestPath] = useState(
    volume.os === 'windows'
      ? 'C:\\Windows\\System32\\ntoskrnl.exe'
      : volume.os === 'macos'
        ? '/System/Library/CoreServices'
        : '/etc/fstab',
  );
  const [testOs, setTestOs] = useState<OperatingSystem>(volume.os);

  const checkResult = useMemo(
    () => checkProtectedPath(testPath, testOs),
    [testPath, testOs],
  );

  const protectedInVolume = useMemo(() => {
    const items = [];
    for (const id of volume.nodeIds) {
      const node = volume.nodes.get(id);
      if (!node || !node.isProtected) continue;
      // Show top-level protected nodes only so the list stays concise
      const parent = node.parentId !== null ? volume.nodes.get(node.parentId) : null;
      if (!parent || !parent.isProtected) {
        items.push(node);
      }
    }
    return items.sort((a, b) => b.size - a.size);
  }, [volume]);

  const protectedBytes = useMemo(
    () => protectedInVolume.reduce((acc, n) => acc + n.size, 0),
    [protectedInVolume],
  );

  return (
    <div className="space-y-5">
      {/* Intro + Live Path Tester */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              Protected System Path Guardrails
            </h2>
            <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
              Enforced at both UI and core engine levels (and mirrored in Electron&apos;s main process IPC handler) to prevent accidental OS damage.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-base font-semibold text-red-700 dark:text-red-400">
              {formatBytes(protectedBytes)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              locked on {volume.label}
            </div>
          </div>
        </div>

        {/* Interactive path tester */}
        <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={testOs}
              onChange={(e) => setTestOs(e.target.value as OperatingSystem)}
              aria-label="Target operating system"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
              <option value="linux">Linux</option>
            </select>
            <input
              type="text"
              value={testPath}
              onChange={(e) => setTestPath(e.target.value)}
              placeholder="Test any file or directory path..."
              className="min-w-[240px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[12px] text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div
            className={`mt-2.5 flex items-center gap-2 text-[12px] ${
              checkResult.isProtected
                ? 'text-red-700 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {checkResult.isProtected ? (
              <>
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong className="font-semibold">Blocked:</strong> {checkResult.reason}
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong className="font-semibold">Allowed:</strong> Not matched by any critical system path rule.
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Currently locked paths on active volume */}
      {protectedInVolume.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
          <div className="border-b border-slate-200 px-4 py-3 text-[13px] font-medium text-slate-900 dark:border-slate-800 dark:text-slate-100">
            Locked Locations Detected in {volume.label}
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {protectedInVolume.map((node) => (
              <div
                key={node.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                    <span className="font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100">
                      {node.path}
                    </span>
                  </div>
                  <div className="mt-0.5 pl-5 text-[12px] text-slate-500 dark:text-slate-400">
                    {node.protectedReason}
                  </div>
                </div>
                <span className="font-mono text-[12px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                  {formatBytes(node.size)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Full cross-platform ruleset */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="border-b border-slate-200 px-4 py-3 text-[13px] font-medium text-slate-900 dark:border-slate-800 dark:text-slate-100">
          Cross-Platform Protection Ruleset ({GUARDRAIL_RULES.length} rules)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3">Rule</th>
                <th className="px-3 py-2.5">OS</th>
                <th className="px-3 py-2.5">Protected Pattern</th>
                <th className="py-2.5 pl-3 pr-4">Rationale</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {GUARDRAIL_RULES.map((rule) => (
                <tr key={rule.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                  <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium text-slate-900 dark:text-slate-100">
                    {rule.label}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-[12px] capitalize text-slate-600 dark:text-slate-300">
                    {rule.os === 'all' ? 'All OS' : rule.os === 'macos' ? 'macOS' : rule.os}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {rule.pattern}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-[12px] text-slate-500 dark:text-slate-400">
                    {rule.reason}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
