import { useMemo, useState } from 'react';
import { Thermometer } from 'lucide-react';
import { formatBytes } from '../engine/format';

export interface ThroughputPoint {
  timestamp: number;
  readBps: number;
  writeBps: number;
  tempC: number | null;
}

function formatRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  return `${formatBytes(bps)}/s`;
}

function buildPolyline(
  values: number[],
  maxVal: number,
  width: number,
  height: number,
  padLeft: number,
  padRight: number,
  padTop: number,
  padBottom: number,
): string {
  if (values.length === 0) return '';
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;
  const denom = Math.max(1, values.length - 1);
  return values
    .map((v, i) => {
      const x = padLeft + (i / denom) * innerW;
      const ratio = maxVal > 0 ? Math.min(1, Math.max(0, v / maxVal)) : 0;
      const y = padTop + (1 - ratio) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function buildArea(
  values: number[],
  maxVal: number,
  width: number,
  height: number,
  padLeft: number,
  padRight: number,
  padTop: number,
  padBottom: number,
): string {
  if (values.length === 0) return '';
  const line = buildPolyline(values, maxVal, width, height, padLeft, padRight, padTop, padBottom);
  const innerW = width - padLeft - padRight;
  const baseY = (height - padBottom).toFixed(1);
  const firstX = padLeft.toFixed(1);
  const lastX = (padLeft + innerW).toFixed(1);
  return `M ${firstX},${baseY} L ${line.replace(/ /g, ' L ')} L ${lastX},${baseY} Z`;
}

export function ThroughputChart({
  history,
  isDark,
  height = 160,
  compact = false,
  sourceLabel,
}: {
  history: ThroughputPoint[];
  isDark: boolean;
  height?: number;
  compact?: boolean;
  sourceLabel?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 560;
  const padLeft = compact ? 8 : 56;
  const padRight = 10;
  const padTop = 10;
  const padBottom = compact ? 8 : 22;

  const { readVals, writeVals, maxVal, latestRead, latestWrite, peakRead, peakWrite } = useMemo(() => {
    const padded = history.length > 0 ? history : [{ timestamp: Date.now(), readBps: 0, writeBps: 0, tempC: null }];
    const reads = padded.map((p) => p.readBps);
    const writes = padded.map((p) => p.writeBps);
    const maxR = Math.max(0, ...reads);
    const maxW = Math.max(0, ...writes);
    const rawMax = Math.max(maxR, maxW, 64 * 1024);
    // Clean scale rounding
    const scaleMax = rawMax * 1.18;
    return {
      readVals: reads,
      writeVals: writes,
      maxVal: scaleMax,
      latestRead: reads[reads.length - 1] ?? 0,
      latestWrite: writes[writes.length - 1] ?? 0,
      peakRead: maxR,
      peakWrite: maxW,
    };
  }, [history]);

  const readColor = isDark ? '#60A5FA' : '#2563EB';
  const writeColor = isDark ? '#F59E0B' : '#D97706';
  const gridColor = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)';
  const labelColor = isDark ? '#94A3B8' : '#64748B';

  const readLine = buildPolyline(readVals, maxVal, width, height, padLeft, padRight, padTop, padBottom);
  const writeLine = buildPolyline(writeVals, maxVal, width, height, padLeft, padRight, padTop, padBottom);
  const readArea = buildArea(readVals, maxVal, width, height, padLeft, padRight, padTop, padBottom);
  const writeArea = buildArea(writeVals, maxVal, width, height, padLeft, padRight, padTop, padBottom);

  const innerH = height - padTop - padBottom;
  const innerW = width - padLeft - padRight;
  const activePoint = hoverIdx !== null && history[hoverIdx] ? history[hoverIdx] : null;
  const activeX =
    hoverIdx !== null && history.length > 1
      ? padLeft + (hoverIdx / (history.length - 1)) * innerW
      : null;

  return (
    <div className="w-full">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: readColor }} />
            <span className="text-zinc-500 dark:text-zinc-400">Read</span>
            <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {formatRate(activePoint ? activePoint.readBps : latestRead)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: writeColor }} />
            <span className="text-zinc-500 dark:text-zinc-400">Write</span>
            <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {formatRate(activePoint ? activePoint.writeBps : latestWrite)}
            </span>
          </div>
        </div>
        <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          {sourceLabel ? `${sourceLabel} · ` : ''}
          Peak R {formatRate(peakRead)} / W {formatRate(peakWrite)}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full overflow-visible"
        style={{ height }}
        role="img"
        aria-label="Real-time disk read and write throughput graph"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          if (history.length < 2) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width;
          const clamped = Math.min(1, Math.max(0, (relX - padLeft) / innerW));
          setHoverIdx(Math.round(clamped * (history.length - 1)));
        }}
      >
        {/* Horizontal gridlines */}
        {[0, 0.5, 1].map((t) => {
          const y = padTop + (1 - t) * innerH;
          return (
            <g key={t}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke={gridColor}
                strokeWidth={1}
              />
              {!compact && (
                <text
                  x={padLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9.5"
                  fill={labelColor}
                  fontFamily="var(--font-mono)"
                >
                  {t === 0 ? '0' : formatBytes(maxVal * t).replace(' ', '')}
                </text>
              )}
            </g>
          );
        })}

        {readVals.length > 1 && (
          <>
            <path d={readArea} fill={readColor} fillOpacity={isDark ? 0.14 : 0.1} />
            <path d={writeArea} fill={writeColor} fillOpacity={isDark ? 0.12 : 0.08} />
            <polyline
              points={readLine}
              fill="none"
              stroke={readColor}
              strokeWidth={1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <polyline
              points={writeLine}
              fill="none"
              stroke={writeColor}
              strokeWidth={1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        )}

        {activeX !== null && (
          <line
            x1={activeX}
            y1={padTop}
            x2={activeX}
            y2={height - padBottom}
            stroke={isDark ? 'rgba(226,232,240,0.35)' : 'rgba(15,23,42,0.28)'}
            strokeWidth={1}
            strokeDasharray="3 2"
          />
        )}

        {!compact && (
          <>
            <text
              x={padLeft}
              y={height - 5}
              fontSize="9.5"
              fill={labelColor}
              fontFamily="var(--font-mono)"
            >
              -60s
            </text>
            <text
              x={width - padRight}
              y={height - 5}
              textAnchor="end"
              fontSize="9.5"
              fill={labelColor}
              fontFamily="var(--font-mono)"
            >
              now
            </text>
          </>
        )}
      </svg>
    </div>
  );
}

export function TemperatureChart({
  history,
  isDark,
  height = 160,
  unavailableReason,
}: {
  history: ThroughputPoint[];
  isDark: boolean;
  height?: number;
  unavailableReason?: string | null;
}) {
  const valid = useMemo(
    () => history.filter((p): p is ThroughputPoint & { tempC: number } => p.tempC !== null),
    [history],
  );

  if (valid.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-md border border-dashed border-zinc-200 px-4 text-center dark:border-zinc-800"
        style={{ height: height + 26 }}
      >
        <Thermometer className="h-5 w-5 text-zinc-400 dark:text-zinc-500" />
        <p className="mt-2 text-[12px] font-medium text-zinc-700 dark:text-zinc-300">
          Thermal sensor unavailable
        </p>
        <p className="mt-0.5 max-w-xs text-[11px] text-zinc-500 dark:text-zinc-400">
          {unavailableReason ?? 'Host kernel does not expose drive temperature sensors here. Run on Windows, macOS, or bare-metal Linux with SMART access.'}
        </p>
      </div>
    );
  }

  const width = 420;
  const padLeft = 38;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 22;
  const innerH = height - padTop - padBottom;
  const vals = valid.map((v) => v.tempC);
  const current = vals[vals.length - 1];
  const minT = Math.min(20, Math.floor(Math.min(...vals) - 5));
  const maxT = Math.max(70, Math.ceil(Math.max(...vals) + 5));
  const range = Math.max(10, maxT - minT);

  const line = vals
    .map((t, i) => {
      const x = padLeft + (i / Math.max(1, vals.length - 1)) * (width - padLeft - padRight);
      const y = padTop + (1 - (t - minT) / range) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const warnY = padTop + (1 - (60 - minT) / range) * innerH;
  const strokeColor = current >= 65 ? '#DC2626' : current >= 55 ? '#D97706' : isDark ? '#34D399' : '#059669';
  const gridColor = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)';
  const labelColor = isDark ? '#94A3B8' : '#64748B';

  return (
    <div className="w-full">
      <div className="mb-2 flex items-baseline justify-between gap-2 text-[12px]">
        <span className="text-zinc-500 dark:text-zinc-400">Temperature</span>
        <span className="font-mono text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
          {current}°C
          <span className="ml-2 text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
            min {Math.min(...vals)}° · max {Math.max(...vals)}°
          </span>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full"
        style={{ height }}
        role="img"
        aria-label="Real-time drive temperature graph"
      >
        {[minT, Math.round((minT + maxT) / 2), maxT].map((tick) => {
          const y = padTop + (1 - (tick - minT) / range) * innerH;
          return (
            <g key={tick}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} stroke={gridColor} strokeWidth={1} />
              <text x={padLeft - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill={labelColor} fontFamily="var(--font-mono)">
                {tick}°
              </text>
            </g>
          );
        })}

        {warnY >= padTop && warnY <= height - padBottom && (
          <line
            x1={padLeft}
            y1={warnY}
            x2={width - padRight}
            y2={warnY}
            stroke={isDark ? 'rgba(248,113,113,0.45)' : 'rgba(220,38,38,0.4)'}
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}

        <polyline
          points={line}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        <text x={padLeft} y={height - 5} fontSize="9.5" fill={labelColor} fontFamily="var(--font-mono)">
          -60s
        </text>
        <text x={width - padRight} y={height - 5} textAnchor="end" fontSize="9.5" fill={labelColor} fontFamily="var(--font-mono)">
          now
        </text>
      </svg>
    </div>
  );
}
