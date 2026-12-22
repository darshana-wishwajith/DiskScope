import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, ShieldAlert } from 'lucide-react';
import { GUARDRAIL_RULES } from '../engine/guardrails';
import { SAFETY_RULES, assessDeletionSafety } from '../engine/safetyEngine';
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
    () => assessDeletionSafety(testPath, testOs),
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

  const verdictTone =
    checkResult.verdict === 'blocked'
      ? 'text-red-700 dark:text-red-400'
      : checkResult.verdict === 'high-risk'
        ? 'text-amber-700 dark:text-amber-400'
        : checkResult.verdict === 'safe'
          ? 'text-emerald-700 dark:text-emerald-400'
          : 'text-zinc-700 dark:text-zinc-300';

  return (
    <div className="space-y-5">
      {/* Intro + Live Safety Engine Tester */}
      <div className="rounded-lg border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Pre-Delete Safety Engine &amp; Guardrails
            </h2>
            <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">
              Runs automatically in both the UI and backend before every deletion — blocking OS, driver, and core software runtime files even if deletion is explicitly commanded.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-base font-semibold text-red-700 dark:text-red-400">
              {formatBytes(protectedBytes)}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              locked on {volume.label}
            </div>
          </div>
        </div>

        {/* Interactive path tester */}
        <div className="mt-4 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={testOs}
              onChange={(e) => setTestOs(e.target.value as OperatingSystem)}
              aria-label="Target operating system"
              className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12px] font-medium text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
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
              className="min-w-[240px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-[12px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div className={`mt-3 space-y-1 text-[12px] ${verdictTone}`}>
            <div className="flex items-center gap-2">
              {checkResult.verdict === 'blocked' ? (
                <Lock className="h-3.5 w-3.5 shrink-0" />
              ) : checkResult.verdict === 'high-risk' ? (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              ) : checkResult.verdict === 'safe' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                <strong className="font-semibold uppercase">
                  {checkResult.verdict.replace('-', ' ')}:
                </strong>{' '}
                {checkResult.title}
                {checkResult.associatedSoftware ? ` · ${checkResult.associatedSoftware}` : ''}
              </span>
            </div>
            <p className="pl-5 text-zinc-600 dark:text-zinc-400">
              {checkResult.deletionEffect}
            </p>
          </div>
        </div>
      </div>

      {/* Currently locked paths on active volume */}
      {protectedInVolume.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="border-b border-zinc-200 px-4 py-3 text-[13px] font-medium text-zinc-900 dark:border-zinc-800 dark:text-zinc-100">
            Locked Locations Detected in {volume.label}
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {protectedInVolume.map((node) => (
              <div
                key={node.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                    <span className="font-mono text-[12px] font-medium text-zinc-900 dark:text-zinc-100">
                      {node.path}
                    </span>
                  </div>
                  <div className="mt-0.5 pl-5 text-[12px] text-zinc-500 dark:text-zinc-400">
                    {node.protectedReason}
                  </div>
                </div>
                <span className="font-mono text-[12px] font-medium text-zinc-700 dark:text-zinc-300 tabular-nums">
                  {formatBytes(node.size)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Software-Crash & Runtime Dependency Safety Rules */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="border-b border-zinc-200 px-4 py-3 text-[13px] font-medium text-zinc-900 dark:border-zinc-800 dark:text-zinc-100">
          Software Integrity &amp; Dependency Rules ({SAFETY_RULES.length} rules)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50/70 text-[12px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                <th className="py-2.5 pl-4 pr-3">Rule</th>
                <th className="px-3 py-2.5">Action</th>
                <th className="px-3 py-2.5">Protected Pattern</th>
                <th className="py-2.5 pl-3 pr-4">Deletion Impact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {SAFETY_RULES.map((rule) => (
                <tr key={rule.id} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-800/30">
                  <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium text-zinc-900 dark:text-zinc-100">
                    <div>{rule.title}</div>
                    <div className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
                      {rule.associatedSoftware}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-[11px] font-semibold uppercase">
                    <span
                      className={
                        rule.verdict === 'blocked'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }
                    >
                      {rule.verdict === 'blocked' ? 'Hard Block' : 'High Risk'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                    {rule.pattern}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-[12px] text-zinc-500 dark:text-zinc-400">
                    {rule.deletionEffect}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Base OS path ruleset */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="border-b border-zinc-200 px-4 py-3 text-[13px] font-medium text-zinc-900 dark:border-zinc-800 dark:text-zinc-100">
          Base Operating System Path Rules ({GUARDRAIL_RULES.length} rules)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50/70 text-[12px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                <th className="py-2.5 pl-4 pr-3">Rule</th>
                <th className="px-3 py-2.5">OS</th>
                <th className="px-3 py-2.5">Protected Pattern</th>
                <th className="py-2.5 pl-3 pr-4">Rationale</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {GUARDRAIL_RULES.map((rule) => (
                <tr key={rule.id} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-800/30">
                  <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium text-zinc-900 dark:text-zinc-100">
                    {rule.label}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-[12px] capitalize text-zinc-600 dark:text-zinc-300">
                    {rule.os === 'all' ? 'All OS' : rule.os === 'macos' ? 'macOS' : rule.os}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                    {rule.pattern}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-[12px] text-zinc-500 dark:text-zinc-400">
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

