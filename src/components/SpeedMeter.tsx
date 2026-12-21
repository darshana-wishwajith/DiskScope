import { useEffect, useState } from 'react';
import { formatBytes } from '../engine/format';
import type { BenchmarkResult } from '../engine/types';

interface SpeedMeterProps {
  result: BenchmarkResult | null;
  testing: boolean;
  label?: string;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

function pickScaleMax(peakBps: number): { maxBps: number; ticks: Array<{ ratio: number; label: string }> } {
  if (peakBps <= 250 * MB) {
    return {
      maxBps: 300 * MB,
      ticks: [
        { ratio: 0, label: '0' },
        { ratio: 1 / 3, label: '100' },
        { ratio: 2 / 3, label: '200' },
        { ratio: 1, label: '300 MB/s' },
      ],
    };
  }
  if (peakBps <= 650 * MB) {
    return {
      maxBps: 750 * MB,
      ticks: [
        { ratio: 0, label: '0' },
        { ratio: 1 / 3, label: '250' },
        { ratio: 2 / 3, label: '500' },
        { ratio: 1, label: '750 MB/s' },
      ],
    };
  }
  if (peakBps <= 1.8 * GB) {
    return {
      maxBps: 2 * GB,
      ticks: [
        { ratio: 0, label: '0' },
        { ratio: 0.25, label: '500M' },
        { ratio: 0.5, label: '1G' },
        { ratio: 0.75, label: '1.5G' },
        { ratio: 1, label: '2 GB/s' },
      ],
    };
  }
  if (peakBps <= 3.6 * GB) {
    return {
      maxBps: 4 * GB,
      ticks: [
        { ratio: 0, label: '0' },
        { ratio: 0.25, label: '1G' },
        { ratio: 0.5, label: '2G' },
        { ratio: 0.75, label: '3G' },
        { ratio: 1, label: '4 GB/s' },
      ],
    };
  }
  return {
    maxBps: 8 * GB,
    ticks: [
      { ratio: 0, label: '0' },
      { ratio: 0.25, label: '2G' },
      { ratio: 0.5, label: '4G' },
      { ratio: 0.75, label: '6G' },
      { ratio: 1, label: '8 GB/s' },
    ],
  };
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

interface DialProps {
  title: string;
  bytesPerSec: number | null;
  maxBps: number;
  ticks: Array<{ ratio: number; label: string }>;
  accentClass: string;
  accentHex: string;
  testing: boolean;
  sweepRatio: number;
}

function SpeedDial({
  title,
  bytesPerSec,
  maxBps,
  ticks,
  accentClass,
  accentHex,
  testing,
  sweepRatio,
}: DialProps) {
  const cx = 120;
  const cy = 114;
  const r = 82;
  const startAngle = 165;
  const totalSweep = 210;
  const endAngle = startAngle + totalSweep;

  const targetRatio =
    testing
      ? sweepRatio
      : bytesPerSec !== null && maxBps > 0
        ? Math.max(0, Math.min(1, bytesPerSec / maxBps))
        : 0;

  const needleAngle = startAngle + totalSweep * targetRatio;
  const needleTip = polarToCartesian(cx, cy, r - 10, needleAngle);
  const activeEndAngle = Math.max(startAngle + 0.5, needleAngle);
  const bgArc = describeArc(cx, cy, r, startAngle, endAngle);
  const valueArc = describeArc(cx, cy, r, startAngle, activeEndAngle);

  return (
    <div className="flex flex-col items-center rounded-md border border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#13161B]">
      <div className="flex w-full items-center justify-between text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">
        <span>{title}</span>
        <span className="font-mono text-[10px] font-normal text-zinc-400 dark:text-zinc-500">
          {testing ? 'Measuring...' : 'Sequential'}
        </span>
      </div>

      <svg
        viewBox="0 0 240 156"
        className="mt-1 h-[142px] w-full max-w-[260px] select-none"
        role="img"
        aria-label={`${title} speed gauge${bytesPerSec !== null ? ` at ${formatBytes(bytesPerSec)} per second` : ''}`}
      >
        {/* Background track */}
        <path
          d={bgArc}
          fill="none"
          stroke="currentColor"
          className="text-zinc-200 dark:text-zinc-800"
          strokeWidth={12}
          strokeLinecap="round"
        />

        {/* Active speed arc */}
        {targetRatio > 0.005 && (
          <path
            d={valueArc}
            fill="none"
            stroke={accentHex}
            strokeWidth={12}
            strokeLinecap="round"
            style={{
              opacity: testing ? 0.55 : 1,
              transition: testing
                ? 'd 140ms linear, opacity 200ms ease'
                : 'all 600ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />
        )}

        {/* Scale tick marks and labels */}
        {ticks.map((tick) => {
          const ang = startAngle + totalSweep * tick.ratio;
          const inner = polarToCartesian(cx, cy, r - 18, ang);
          const outer = polarToCartesian(cx, cy, r - 10, ang);
          const labelPt = polarToCartesian(cx, cy, r + 17, ang);
          const anchor =
            tick.ratio <= 0.15 ? 'start' : tick.ratio >= 0.85 ? 'end' : 'middle';
          return (
            <g key={tick.label}>
              <line
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                stroke="currentColor"
                className="text-zinc-400 dark:text-zinc-600"
                strokeWidth={1.5}
              />
              <text
                x={labelPt.x}
                y={labelPt.y + 3}
                textAnchor={anchor}
                className="fill-zinc-500 font-mono text-[9.5px] dark:fill-zinc-400"
              >
                {tick.label}
              </text>
            </g>
          );
        })}

        {/* Instrument needle */}
        <line
          x1={cx}
          y1={cy}
          x2={needleTip.x}
          y2={needleTip.y}
          stroke="currentColor"
          className="text-zinc-900 dark:text-zinc-100"
          strokeWidth={2.5}
          strokeLinecap="round"
          style={{
            transition: testing
              ? 'all 140ms linear'
              : 'all 600ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
        <circle
          cx={cx}
          cy={cy}
          r={5.5}
          fill={accentHex}
          className="stroke-white dark:stroke-[#13161B]"
          strokeWidth={2}
        />

        {/* Digital center readout */}
        <text
          x={cx}
          y={140}
          textAnchor="middle"
          className={`font-mono text-[16px] font-bold tabular-nums ${accentClass}`}
        >
          {testing ? 'Testing...' : bytesPerSec !== null ? `${formatBytes(bytesPerSec)}/s` : '—'}
        </text>
      </svg>
    </div>
  );
}

export function SpeedMeter({ result, testing, label }: SpeedMeterProps) {
  const [sweepPhase, setSweepPhase] = useState(0);

  useEffect(() => {
    if (!testing) {
      setSweepPhase(0);
      return;
    }
    const start = performance.now();
    const id = window.setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      // Gentle physical dial sweep while the real sequential benchmark runs
      setSweepPhase(0.22 + 0.52 * (0.5 + 0.5 * Math.sin(elapsed * 4.2)));
    }, 80);
    return () => window.clearInterval(id);
  }, [testing]);

  const peak = Math.max(result?.readBytesPerSec ?? 0, result?.writeBytesPerSec ?? 0);
  const { maxBps, ticks } = pickScaleMax(testing ? 1.2 * GB : peak);

  return (
    <div className="space-y-2.5 border-t border-zinc-200/80 bg-zinc-50/70 px-4 py-3.5 sm:pl-14 dark:border-zinc-800/80 dark:bg-[#0F1216]">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 max-w-2xl">
        <SpeedDial
          title="Sequential Read"
          bytesPerSec={result?.readBytesPerSec ?? null}
          maxBps={maxBps}
          ticks={ticks}
          accentHex="#2563EB"
          accentClass="fill-blue-700 dark:fill-blue-400"
          testing={testing}
          sweepRatio={sweepPhase}
        />
        <SpeedDial
          title="Sequential Write"
          bytesPerSec={result?.writeBytesPerSec ?? null}
          maxBps={maxBps}
          ticks={ticks}
          accentHex="#D97706"
          accentClass="fill-amber-700 dark:fill-amber-400"
          testing={testing}
          sweepRatio={Math.max(0.1, 1 - sweepPhase * 0.85)}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
        {testing ? (
          <span>Running real sequential write/read test on {label ?? 'target drive'}...</span>
        ) : result ? (
          <>
            <span>Path: <strong className="text-zinc-700 dark:text-zinc-200">{result.targetPath}</strong></span>
            <span>Payload: {formatBytes(result.blockSizeBytes)}</span>
            <span>Elapsed: {result.elapsedMs} ms</span>
          </>
        ) : null}
      </div>
    </div>
  );
}
