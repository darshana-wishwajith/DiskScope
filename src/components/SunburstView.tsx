import { useMemo } from 'react';
import { ArrowUp, Lock } from 'lucide-react';
import { CATEGORY_META, type ScanVolume } from '../engine/types';
import { computeSunburstArcs } from '../engine/layouts';
import { formatBytes, formatCount, formatPercent } from '../engine/format';

interface SunburstViewProps {
  volume: ScanVolume;
  folderId: number;
  isDark: boolean;
  hoveredNodeId: number | null;
  queuedIds: Set<number>;
  onHover: (id: number | null) => void;
  onOpenFolder: (id: number) => void;
  onStepUp: () => void;
  onToggleQueue: (id: number) => void;
  size?: number;
}

export function SunburstView({
  volume,
  folderId,
  isDark,
  hoveredNodeId,
  queuedIds,
  onHover,
  onOpenFolder,
  onStepUp,
  onToggleQueue,
  size = 320,
}: SunburstViewProps) {
  const folder = volume.nodes.get(folderId);
  const canStepUp = folder?.parentId !== null && folder?.parentId !== undefined;

  const arcs = useMemo(
    () =>
      computeSunburstArcs(volume.nodes, folderId, {
        size,
        innerHoleRadius: Math.round(size * 0.21),
        maxDepth: 3,
        minAngleRad: 0.032,
      }),
    [volume, folderId, size],
  );

  const hoveredArc = useMemo(
    () => (hoveredNodeId !== null ? arcs.find((a) => a.nodeId === hoveredNodeId) ?? null : null),
    [arcs, hoveredNodeId],
  );

  const activeNode =
    hoveredNodeId !== null ? volume.nodes.get(hoveredNodeId) ?? folder : folder;
  const shareOfFolder =
    hoveredNodeId !== null && folder && folder.size > 0 && activeNode
      ? activeNode.size / folder.size
      : 1;

  const cx = size / 2;
  const cy = size / 2;
  const holeR = Math.round(size * 0.21) - 4;

  return (
    <div
      className="relative flex w-full flex-col items-center justify-center rounded-lg bg-slate-100/80 py-2 dark:bg-slate-900/70"
      style={{ minHeight: size + 16 }}
      onMouseLeave={() => onHover(null)}
    >
      {arcs.length === 0 ? (
        <div className="text-sm text-slate-500 dark:text-slate-400">
          No allocated subdirectories to chart.
        </div>
      ) : (
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label="Concentric sunburst disk allocation chart"
          className="max-w-full"
        >
          {arcs.map((arc) => {
            const meta = CATEGORY_META[arc.category];
            const fill = isDark ? meta.colorDark : meta.colorLight;
            const isHovered = hoveredNodeId === arc.nodeId;
            const isQueued = queuedIds.has(arc.nodeId);
            const depthAlpha = arc.depth === 1 ? 0.86 : arc.depth === 2 ? 0.68 : 0.52;

            return (
              <path
                key={arc.nodeId}
                d={arc.d}
                fill={fill}
                fillOpacity={isHovered ? 1 : depthAlpha}
                stroke={
                  isQueued
                    ? isDark
                      ? '#F8FAFC'
                      : '#0F172A'
                    : isHovered
                      ? isDark
                        ? '#F8FAFC'
                        : '#0F172A'
                      : isDark
                        ? '#0B1120'
                        : '#FFFFFF'
                }
                strokeWidth={isQueued ? 2 : isHovered ? 1.8 : 1}
                className="cursor-pointer"
                style={{ transition: 'fill-opacity 140ms ease' }}
                onMouseEnter={() => onHover(arc.nodeId)}
                onClick={(e) => {
                  if (e.shiftKey || !arc.isDir) {
                    onToggleQueue(arc.nodeId);
                  } else {
                    onOpenFolder(arc.nodeId);
                  }
                }}
              >
                <title>
                  {`${arc.name} · ${formatBytes(arc.size)} (${formatPercent(arc.percentOfRoot)})`}
                </title>
              </path>
            );
          })}

          {/* Center hub readout + click to step up */}
          <circle
            cx={cx}
            cy={cy}
            r={holeR}
            className={
              canStepUp
                ? 'cursor-pointer fill-white stroke-slate-200 transition-colors hover:fill-slate-50 dark:fill-slate-900 dark:stroke-slate-700 dark:hover:fill-slate-800'
                : 'fill-white stroke-slate-200 dark:fill-slate-900 dark:stroke-slate-800'
            }
            strokeWidth={1}
            onClick={() => {
              if (canStepUp) onStepUp();
            }}
          />

          <foreignObject
            x={cx - holeR + 10}
            y={cy - holeR + 10}
            width={Math.max(0, (holeR - 10) * 2)}
            height={Math.max(0, (holeR - 10) * 2)}
          >
            <div className="pointer-events-none flex h-full flex-col items-center justify-center text-center leading-tight">
              {activeNode?.isProtected && hoveredNodeId !== null && (
                <Lock className="mb-0.5 h-3 w-3 text-red-600 dark:text-red-400" />
              )}
              <div className="max-w-full truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatBytes(activeNode?.size ?? 0)}
              </div>
              <div className="mt-0.5 max-w-full truncate px-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                {activeNode?.name ?? 'Root'}
              </div>
              <div className="mt-0.5 flex items-center gap-1 font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                {hoveredArc ? (
                  <span>{formatPercent(shareOfFolder)}</span>
                ) : canStepUp ? (
                  <>
                    <ArrowUp className="h-2.5 w-2.5" />
                    <span>Up</span>
                  </>
                ) : (
                  <span>{formatCount(activeNode?.fileCount ?? 0)} files</span>
                )}
              </div>
            </div>
          </foreignObject>
        </svg>
      )}
    </div>
  );
}
