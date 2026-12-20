import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { CATEGORY_META, type ScanVolume, type TreemapRect } from '../engine/types';
import { computeSquarifiedTreemap } from '../engine/layouts';
import { formatBytes, formatCount, formatPercent } from '../engine/format';

interface TreemapViewProps {
  volume: ScanVolume;
  folderId: number;
  isDark: boolean;
  hoveredNodeId: number | null;
  queuedIds: Set<number>;
  onHover: (id: number | null) => void;
  onOpenFolder: (id: number) => void;
  onToggleQueue: (id: number) => void;
  height?: number;
}

export function TreemapView({
  volume,
  folderId,
  isDark,
  hoveredNodeId,
  queuedIds,
  onHover,
  onOpenFolder,
  onToggleQueue,
  height = 340,
}: TreemapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(640);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [hoveredRect, setHoveredRect] = useState<TreemapRect | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(240, Math.floor(el.clientWidth));
      setWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rects = useMemo(
    () =>
      computeSquarifiedTreemap(volume.nodes, folderId, width, height, {
        maxVisibleBlocks: 36,
        minAreaRatio: 0.004,
      }),
    [volume, folderId, width, height],
  );

  const activeRect = useMemo(() => {
    if (hoveredRect) return hoveredRect;
    if (hoveredNodeId === null) return null;
    return rects.find((r) => !r.isOtherBucket && r.nodeId === hoveredNodeId) ?? null;
  }, [hoveredRect, hoveredNodeId, rects]);

  const gap = 2;

  return (
    <div
      ref={containerRef}
      className="relative w-full select-none overflow-hidden rounded-lg bg-slate-100/80 dark:bg-slate-900/70"
      style={{ height }}
      onMouseLeave={() => {
        setHoveredRect(null);
        setPointerPos(null);
        onHover(null);
      }}
      onMouseMove={(e) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }}
    >
      {rects.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">
          This folder contains no allocated bytes.
        </div>
      ) : (
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Squarified storage allocation treemap"
          className="block"
        >
          {rects.map((r) => {
            const rw = Math.max(0, r.w - gap);
            const rh = Math.max(0, r.h - gap);
            const rx = r.x + gap / 2;
            const ry = r.y + gap / 2;
            if (rw <= 0.5 || rh <= 0.5) return null;

            const meta = CATEGORY_META[r.category];
            const baseFill = isDark ? meta.colorDark : meta.colorLight;
            const isHovered =
              (!r.isOtherBucket && hoveredNodeId === r.nodeId) ||
              (r.isOtherBucket && hoveredRect?.isOtherBucket);
            const isQueued = !r.isOtherBucket && queuedIds.has(r.nodeId);

            const canShowTitle = rw >= 66 && rh >= 26;
            const canShowSize = rw >= 66 && rh >= 46;
            const fillOpacity = isHovered
              ? 0.96
              : r.isOtherBucket
                ? isDark
                  ? 0.34
                  : 0.28
                : isDark
                  ? 0.72
                  : 0.82;

            return (
              <g
                key={r.isOtherBucket ? 'other-bucket' : r.nodeId}
                className={r.isOtherBucket ? 'cursor-default' : 'cursor-pointer'}
                onMouseEnter={() => {
                  setHoveredRect(r);
                  onHover(r.isOtherBucket ? null : r.nodeId);
                }}
                onClick={(e) => {
                  if (r.isOtherBucket) return;
                  if (e.shiftKey) {
                    onToggleQueue(r.nodeId);
                  } else if (r.isDir) {
                    onOpenFolder(r.nodeId);
                  } else {
                    onToggleQueue(r.nodeId);
                  }
                }}
              >
                <rect
                  x={rx}
                  y={ry}
                  width={rw}
                  height={rh}
                  rx={4}
                  ry={4}
                  fill={baseFill}
                  fillOpacity={fillOpacity}
                  stroke={
                    isQueued
                      ? '#FFFFFF'
                      : isHovered
                        ? isDark
                          ? '#F8FAFC'
                          : '#0F172A'
                        : isDark
                          ? '#0B1120'
                          : '#FFFFFF'
                  }
                  strokeWidth={isQueued ? 2.2 : isHovered ? 1.8 : 0.75}
                  strokeDasharray={r.isOtherBucket ? '3 2' : isQueued ? '4 2' : undefined}
                  style={{ transition: 'fill-opacity 140ms ease, stroke-width 140ms ease' }}
                />

                {canShowTitle && (
                  <foreignObject x={rx + 6} y={ry + 5} width={Math.max(0, rw - 12)} height={Math.max(0, rh - 10)}>
                    <div className="pointer-events-none flex h-full flex-col justify-between overflow-hidden text-white">
                      <div className="flex items-center gap-1 min-w-0">
                        {r.isProtected && <Lock className="h-3 w-3 shrink-0 opacity-90" />}
                        <span className="truncate text-[11px] font-semibold leading-tight drop-shadow-sm">
                          {r.name}
                        </span>
                      </div>
                      {canShowSize && (
                        <div className="flex items-baseline justify-between gap-1 font-mono text-[10px] leading-tight text-white/90 tabular-nums">
                          <span className="truncate">{formatBytes(r.size)}</span>
                          <span className="shrink-0 opacity-80">{formatPercent(r.percent)}</span>
                        </div>
                      )}
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
        </svg>
      )}

      {activeRect && pointerPos && (
        <div
          className="pointer-events-none absolute z-20 w-60 rounded-lg border border-slate-200 bg-white/95 px-3 py-2.5 text-xs shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/95"
          style={{
            left: Math.min(Math.max(8, pointerPos.x + 14), Math.max(8, width - 252)),
            top: Math.min(Math.max(8, pointerPos.y + 14), Math.max(8, height - 116)),
          }}
        >
          <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
            {activeRect.isProtected && <Lock className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />}
            <span className="truncate">{activeRect.name}</span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span>{CATEGORY_META[activeRect.category].label}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatBytes(activeRect.size)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatPercent(activeRect.percent)}</span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-mono tabular-nums">{formatCount(activeRect.fileCount)} files</span>
            <span>
              {activeRect.isOtherBucket
                ? 'See list below'
                : activeRect.isProtected
                  ? 'Protected OS path'
                  : activeRect.isDir
                    ? 'Click open · Shift queue'
                    : queuedIds.has(activeRect.nodeId)
                      ? 'Click to unqueue'
                      : 'Click to queue'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
