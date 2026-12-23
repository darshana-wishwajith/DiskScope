import { useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
  WifiOff,
  Zap,
  AlertTriangle,
} from 'lucide-react';
import type { AiConnectionTestResult, AiMode, AppSettings, AppUpdateState } from '../engine/types';
import { SAFETY_RULES } from '../engine/safetyEngine';
import { GUARDRAIL_RULES } from '../engine/guardrails';
import { formatBytes, formatDateShort } from '../engine/format';

interface SettingsViewProps {
  settings: AppSettings | null;
  loading: boolean;
  onUpdateSettings: (patch: {
    aiMode?: AiMode;
    apiKey?: string;
    clearApiKey?: boolean;
    safetyStrictMode?: boolean;
    blockHighRiskByDefault?: boolean;
  }) => Promise<AppSettings>;
  onTestAi: () => Promise<AiConnectionTestResult>;
  onOpenGuardrails: () => void;
  updateState: AppUpdateState | null;
  isDesktopApp: boolean;
  onCheckUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
}

const MODE_OPTIONS: Array<{
  id: AiMode;
  title: string;
  subtitle: string;
  detail: string;
  icon: typeof Zap;
}> = [
  {
    id: 'auto',
    title: 'Auto Mode',
    subtitle: 'Recommended',
    detail:
      'Uses Gemini AI when a valid API key and internet connection are working. Automatically switches to the Offline Engine if anything fails.',
    icon: Zap,
  },
  {
    id: 'ai',
    title: 'AI Mode',
    subtitle: 'Gemini Online',
    detail:
      'Always requests deep AI context about what software uses each file, its dependencies, and deletion impact. Shows an error if offline or unconfigured.',
    icon: Sparkles,
  },
  {
    id: 'offline',
    title: 'Offline Mode',
    subtitle: 'Local Algorithm',
    detail:
      'Instant local analysis using DiskScope’s built-in software knowledge base and sibling/folder heuristics. Makes zero external network calls.',
    icon: WifiOff,
  },
];

export function SettingsView({
  settings,
  loading,
  onUpdateSettings,
  onTestAi,
  onOpenGuardrails,
  updateState,
  isDesktopApp,
  onCheckUpdates,
  onDownloadUpdate,
  onInstallUpdate,
}: SettingsViewProps) {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<AiConnectionTestResult | null>(null);

  if (loading && !settings) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
        <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-blue-400" />
      </div>
    );
  }

  const activeMode: AiMode = settings?.aiMode ?? 'auto';
  const totalRules = GUARDRAIL_RULES.length + SAFETY_RULES.length;

  const handleModeChange = async (mode: AiMode) => {
    setSaving(true);
    setFeedback(null);
    try {
      await onUpdateSettings({ aiMode: mode });
      setFeedback({
        tone: 'ok',
        text: `Switched analysis engine to ${mode === 'auto' ? 'Auto' : mode === 'ai' ? 'AI' : 'Offline'} mode.`,
      });
    } catch (err) {
      setFeedback({ tone: 'err', text: (err as Error).message || 'Could not update mode.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setFeedback({ tone: 'err', text: 'Paste a Gemini API key before saving.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    setTestResult(null);
    try {
      await onUpdateSettings({ apiKey: trimmed });
      setApiKeyInput('');
      setFeedback({ tone: 'ok', text: 'API key saved securely on this local backend.' });
    } catch (err) {
      setFeedback({ tone: 'err', text: (err as Error).message || 'Failed to save API key.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    setSaving(true);
    setFeedback(null);
    setTestResult(null);
    try {
      await onUpdateSettings({ clearApiKey: true });
      setFeedback({ tone: 'ok', text: 'Saved API key removed.' });
    } catch (err) {
      setFeedback({ tone: 'err', text: (err as Error).message || 'Failed to remove API key.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await onTestAi();
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        model: settings?.model ?? 'gemini-helium',
        keySource: settings?.keySource ?? 'none',
        error: (err as Error).message || 'Connection test failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleToggle = async (field: 'safetyStrictMode' | 'blockHighRiskByDefault', nextVal: boolean) => {
    setSaving(true);
    setFeedback(null);
    try {
      await onUpdateSettings({ [field]: nextVal });
    } catch (err) {
      setFeedback({ tone: 'err', text: (err as Error).message || 'Failed to update safety setting.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-lg border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <h1 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          Settings &amp; Intelligence
        </h1>
        <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">
          Choose how DiskScope analyzes selected files before deletion and configure pre-delete safety protection.
        </p>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-[12px] ${
            feedback.tone === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
              : 'border-red-200 bg-red-50/70 text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200'
          }`}
        >
          {feedback.tone === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Analysis Mode Selector */}
      <section className="rounded-lg border border-zinc-200 bg-white px-5 py-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            File Summary Analysis Mode
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {MODE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = activeMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={saving}
                onClick={() => void handleModeChange(opt.id)}
                className={`flex flex-col rounded-lg border p-4 text-left transition-all ${
                  selected
                    ? 'border-blue-600 bg-blue-50/60 ring-1 ring-blue-600/30 dark:border-blue-500 dark:bg-blue-950/30 dark:ring-blue-500/30'
                    : 'border-zinc-200 bg-zinc-50/40 hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/40 dark:hover:border-zinc-700'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon
                      className={`h-4 w-4 ${
                        selected ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-500 dark:text-zinc-400'
                      }`}
                    />
                    <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      {opt.title}
                    </span>
                  </div>
                  <span
                    className={`font-mono text-[10px] font-medium ${
                      selected ? 'text-blue-700 dark:text-blue-300' : 'text-zinc-400 dark:text-zinc-500'
                    }`}
                  >
                    {selected ? 'Active' : opt.subtitle}
                  </span>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {opt.detail}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Gemini API Key Configuration */}
      <section className="rounded-lg border border-zinc-200 bg-white px-5 py-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-zinc-600 dark:text-zinc-400" />
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              AI API Key (Gemini)
            </h2>
          </div>
          <span
            className={`font-mono text-[11px] font-medium ${
              settings?.hasApiKey
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            {settings?.keySource === 'saved'
              ? `Saved locally · ${settings.maskedKey}`
              : settings?.keySource === 'env'
                ? `Environment key active · ${settings.maskedKey}`
                : 'Not configured'}
          </span>
        </div>

        <p className="text-[12px] text-zinc-600 dark:text-zinc-400">
          Required only for AI Mode (or online summaries in Auto Mode). Your key is stored only on DiskScope’s local backend (<code className="font-mono">~/.diskscope/settings.json</code>) and never sent to the browser. Model:{' '}
          <span className="font-mono text-zinc-800 dark:text-zinc-200">
            {settings?.model ?? 'gemini-helium'}
          </span>
          .
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                settings?.hasApiKey
                  ? 'Paste a new key to replace the active one…'
                  : 'Paste your Gemini API key…'
              }
              autoComplete="off"
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 py-2 pl-3 pr-9 font-mono text-[12px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <button
              type="button"
              onClick={() => setShowKey((s) => !s)}
              aria-label={showKey ? 'Hide API key' : 'Show API key'}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <button
            type="button"
            disabled={saving || !apiKeyInput.trim()}
            onClick={() => void handleSaveKey()}
            className="rounded-lg bg-blue-600 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap dark:bg-blue-500 dark:hover:bg-blue-600"
          >
            Save Key
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>Test Connection</span>
          </button>
          {settings?.keySource === 'saved' && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleRemoveKey()}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-[12px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 whitespace-nowrap dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/30"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Remove</span>
            </button>
          )}
        </div>

        {/* Live Connection Test Result */}
        {testResult ? (
          <div
            className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-[12px] ${
              testResult.ok
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200'
            }`}
          >
            {testResult.ok ? (
              <>
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Connected to <span className="font-mono">{testResult.model}</span> in{' '}
                  <span className="font-mono tabular-nums">{testResult.latencyMs} ms</span>. AI summaries are ready.
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {testResult.error}{' '}
                  {activeMode === 'auto' && 'Auto Mode will automatically fall back to Offline Mode.'}
                </span>
              </>
            )}
          </div>
        ) : settings?.lastTestedAt ? (
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
            Last tested {formatDateShort(settings.lastTestedAt)} ·{' '}
            {settings.lastTestedOk ? 'Connected' : 'Unavailable (using Offline fallback in Auto Mode)'}
          </p>
        ) : null}
      </section>

      {/* Pre-Delete Safety Engine Controls */}
      <section className="rounded-lg border border-zinc-200 bg-white px-5 py-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Pre-Delete Safety Engine
            </h2>
          </div>
          <button
            type="button"
            onClick={onOpenGuardrails}
            className="text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Test paths &amp; view all {totalRules} rules
          </button>
        </div>

        <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <div className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                Strict Software &amp; OS Protection
              </div>
              <p className="text-[12px] text-zinc-500 dark:text-zinc-400">
                Hard-blocks core OS folders, drivers, registry hives, package caches, and critical app runtimes even if you explicitly command deletion.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.safetyStrictMode ?? true}
              onClick={() => void handleToggle('safetyStrictMode', !(settings?.safetyStrictMode ?? true))}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                (settings?.safetyStrictMode ?? true)
                  ? 'bg-emerald-600 dark:bg-emerald-500'
                  : 'bg-zinc-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  (settings?.safetyStrictMode ?? true) ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <div className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                Require Override for High-Risk Software Files
              </div>
              <p className="text-[12px] text-zinc-500 dark:text-zinc-400">
                Blocks app executables, shared libraries (<code className="font-mono">.dll/.so</code>), databases, VM disks, and browser passwords unless you confirm an explicit override checkbox in the Cleanup Queue.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.blockHighRiskByDefault ?? true}
              onClick={() =>
                void handleToggle('blockHighRiskByDefault', !(settings?.blockHighRiskByDefault ?? true))
              }
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                (settings?.blockHighRiskByDefault ?? true)
                  ? 'bg-emerald-600 dark:bg-emerald-500'
                  : 'bg-zinc-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  (settings?.blockHighRiskByDefault ?? true) ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      </section>

      {/* Software Updates (Desktop Auto-Updater) */}
      <section className="rounded-lg border border-zinc-200 bg-white px-5 py-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Software Updates
            </h2>
          </div>
          <span className="font-mono text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            v{updateState?.currentVersion ?? window.diskscopeDesktop?.version ?? '1.2.0'} ·{' '}
            {isDesktopApp ? 'GitHub Releases' : 'Browser Preview'}
          </span>
        </div>

        {!isDesktopApp ? (
          <p className="text-[12px] text-zinc-600 dark:text-zinc-400">
            Automatic updates run inside the installed DiskScope Windows desktop app. It checks GitHub Releases on launch and supports one-click download and restart to install.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 text-[12px] text-zinc-600 dark:text-zinc-400">
                {updateState?.status === 'checking' && (
                  <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Checking GitHub Releases for updates…
                  </span>
                )}
                {updateState?.status === 'not-available' && (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    You are on the latest version (v{updateState.currentVersion}).
                  </span>
                )}
                {updateState?.status === 'available' && (
                  <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
                    <Download className="h-3.5 w-3.5" />
                    Version <strong className="font-mono">v{updateState.latestVersion}</strong> is ready to download.
                  </span>
                )}
                {updateState?.status === 'downloading' && (
                  <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Downloading v{updateState.latestVersion}…{' '}
                    <span className="font-mono tabular-nums">
                      {Math.round(updateState.progress?.percent ?? 0)}%
                      {updateState.progress && updateState.progress.total > 0
                        ? ` (${formatBytes(updateState.progress.transferred)} / ${formatBytes(updateState.progress.total)})`
                        : ''}
                    </span>
                  </span>
                )}
                {updateState?.status === 'downloaded' && (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Version <strong className="font-mono">v{updateState.latestVersion}</strong> is downloaded. Restart to apply the update.
                  </span>
                )}
                {updateState?.status === 'dev-mode' && (
                  <span>
                    Running in development mode. Auto-update checks activate automatically in the packaged Windows installer.
                  </span>
                )}
                {updateState?.status === 'error' && (
                  <span className="inline-flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{updateState.error || 'Could not check for updates.'}</span>
                  </span>
                )}
                {(!updateState || updateState.status === 'idle') && (
                  <span>
                    DiskScope checks GitHub Releases automatically shortly after launch and lets you download and install updates in one click.
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {updateState?.status === 'available' && (
                  <button
                    type="button"
                    onClick={onDownloadUpdate}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-blue-700 whitespace-nowrap dark:bg-blue-500 dark:hover:bg-blue-600"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download v{updateState.latestVersion}</span>
                  </button>
                )}

                {updateState?.status === 'downloaded' && (
                  <button
                    type="button"
                    onClick={onInstallUpdate}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap dark:bg-emerald-500 dark:hover:bg-emerald-600"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restart &amp; Install</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={updateState?.status === 'checking' || updateState?.status === 'downloading'}
                  onClick={onCheckUpdates}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${updateState?.status === 'checking' ? 'animate-spin' : ''}`}
                  />
                  <span>Check for Updates</span>
                </button>
              </div>
            </div>

            {updateState?.status === 'downloading' && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-150 dark:bg-blue-500"
                  style={{ width: `${Math.max(3, Math.round(updateState.progress?.percent ?? 0))}%` }}
                />
              </div>
            )}

            {updateState?.releaseNotes && (
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Release Notes · v{updateState.latestVersion}
                </div>
                <pre className="whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {updateState.releaseNotes}
                </pre>
              </div>
            )}

            {updateState?.lastCheckedAt && (
              <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                Last checked {formatDateShort(updateState.lastCheckedAt)}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
