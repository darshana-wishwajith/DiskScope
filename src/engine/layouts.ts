import type { ArenaNode, SunburstArc, TreemapRect } from './types';

interface TreemapInputItem {
  nodeId: number;
  isOtherBucket: boolean;
  groupedIds?: number[];
  name: string;
  path: string;
  size: number;
  category: ArenaNode['category'];
  isDir: boolean;
  isProtected: boolean;
  safety: ArenaNode['safety'];
  fileCount: number;
}

interface LayoutBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function worstAspectRatio(row: number[], shortSide: number, totalArea: number): number {
  if (row.length === 0 || shortSide <= 0 || totalArea <= 0) return Infinity;
  let sum = 0;
  let maxVal = -Infinity;
  let minVal = Infinity;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    sum += v;
    if (v > maxVal) maxVal = v;
    if (v < minVal) minVal = v;
  }
  const s2 = sum * sum;
  const side2 = shortSide * shortSide;
  return Math.max((side2 * maxVal) / s2, s2 / (side2 * minVal));
}

function layoutRow(
  items: TreemapInputItem[],
  areas: number[],
  box: LayoutBox,
  totalSize: number,
  out: TreemapRect[],
): LayoutBox {
  let rowArea = 0;
  for (let i = 0; i < areas.length; i++) rowArea += areas[i];

  const horizontal = box.w >= box.h;
  if (horizontal) {
    const rowWidth = box.h > 0 ? rowArea / box.h : 0;
    let cursorY = box.y;
    for (let i = 0; i < items.length; i++) {
      const itemH = rowWidth > 0 ? areas[i] / rowWidth : 0;
      const item = items[i];
      out.push({
        nodeId: item.nodeId,
        isOtherBucket: item.isOtherBucket,
        groupedIds: item.groupedIds,
        name: item.name,
        path: item.path,
        size: item.size,
        percent: totalSize > 0 ? item.size / totalSize : 0,
        category: item.category,
        isDir: item.isDir,
        isProtected: item.isProtected,
        safety: item.safety,
        fileCount: item.fileCount,
        x: box.x,
        y: cursorY,
        w: rowWidth,
        h: itemH,
      });
      cursorY += itemH;
    }
    return { x: box.x + rowWidth, y: box.y, w: Math.max(0, box.w - rowWidth), h: box.h };
  }

  const rowHeight = box.w > 0 ? rowArea / box.w : 0;
  let cursorX = box.x;
  for (let i = 0; i < items.length; i++) {
    const itemW = rowHeight > 0 ? areas[i] / rowHeight : 0;
    const item = items[i];
    out.push({
      nodeId: item.nodeId,
      isOtherBucket: item.isOtherBucket,
      groupedIds: item.groupedIds,
      name: item.name,
      path: item.path,
      size: item.size,
      percent: totalSize > 0 ? item.size / totalSize : 0,
      category: item.category,
      isDir: item.isDir,
      isProtected: item.isProtected,
      safety: item.safety,
      fileCount: item.fileCount,
      x: cursorX,
      y: box.y,
      w: itemW,
      h: rowHeight,
    });
    cursorX += itemW;
  }
  return { x: box.x, y: box.y + rowHeight, w: box.w, h: Math.max(0, box.h - rowHeight) };
}

/**
 * Computes a viewport-culled squarified treemap (Bruls-Huizing-van Wijk) for
 * the direct children of a directory, folding tiny dust slices into a single
 * "Other small items" bucket to guarantee 60 FPS DOM/SVG performance.
 */
export function computeSquarifiedTreemap(
  nodes: Map<number, ArenaNode>,
  folderId: number,
  width: number,
  height: number,
  options?: { maxVisibleBlocks?: number; minAreaRatio?: number },
): TreemapRect[] {
  const folder = nodes.get(folderId);
  if (!folder || width <= 0 || height <= 0) return [];

  const maxVisibleBlocks = options?.maxVisibleBlocks ?? 36;
  const minAreaRatio = options?.minAreaRatio ?? 0.0045;

  const rawChildren: ArenaNode[] = [];
  for (const cid of folder.childrenIds) {
    const child = nodes.get(cid);
    if (child && child.size > 0) {
      rawChildren.push(child);
    }
  }
  if (rawChildren.length === 0) return [];

  rawChildren.sort((a, b) => b.size - a.size);
  const totalSize = rawChildren.reduce((acc, c) => acc + c.size, 0);
  if (totalSize <= 0) return [];

  const items: TreemapInputItem[] = [];
  let otherBytes = 0;
  let otherFiles = 0;
  const otherIds: number[] = [];

  for (let i = 0; i < rawChildren.length; i++) {
    const child = rawChildren[i];
    const ratio = child.size / totalSize;
    if (i < maxVisibleBlocks - 1 && ratio >= minAreaRatio) {
      items.push({
        nodeId: child.id,
        isOtherBucket: false,
        name: child.name,
        path: child.path,
        size: child.size,
        category: child.category,
        isDir: child.isDir,
        isProtected: child.isProtected,
        safety: child.safety,
        fileCount: child.fileCount,
      });
    } else {
      otherBytes += child.size;
      otherFiles += child.fileCount;
      otherIds.push(child.id);
    }
  }

  if (otherBytes > 0) {
    items.push({
      nodeId: -1,
      isOtherBucket: true,
      groupedIds: otherIds,
      name: `${otherIds.length} smaller item${otherIds.length === 1 ? '' : 's'}`,
      path: folder.path,
      size: otherBytes,
      category: 'other',
      isDir: false,
      isProtected: false,
      safety: 'keep',
      fileCount: otherFiles,
    });
    items.sort((a, b) => b.size - a.size);
  }

  const totalArea = width * height;
  const areas = items.map((item) => (item.size / totalSize) * totalArea);
  const rects: TreemapRect[] = [];

  let box: LayoutBox = { x: 0, y: 0, w: width, h: height };
  let idx = 0;

  while (idx < items.length) {
    const shortSide = Math.min(box.w, box.h);
    const rowItems: TreemapInputItem[] = [items[idx]];
    const rowAreas: number[] = [areas[idx]];
    let currentWorst = worstAspectRatio(rowAreas, shortSide, totalArea);
    idx++;

    while (idx < items.length) {
      const nextAreas = [...rowAreas, areas[idx]];
      const nextWorst = worstAspectRatio(nextAreas, shortSide, totalArea);
      if (nextWorst <= currentWorst) {
        rowItems.push(items[idx]);
        rowAreas.push(areas[idx]);
        currentWorst = nextWorst;
        idx++;
      } else {
        break;
      }
    }

    box = layoutRow(rowItems, rowAreas, box, totalSize, rects);
  }

  return rects;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleRad: number) {
  return {
    x: cx + radius * Math.cos(angleRad - Math.PI / 2),
    y: cy + radius * Math.sin(angleRad - Math.PI / 2),
  };
}

export function describeSunburstArc(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
): string {
  const span = endAngle - startAngle;
  if (span <= 0.0001) return '';

  // Avoid degenerate SVG arc when a single item fills nearly 360 degrees.
  const clampedEnd = span >= Math.PI * 2 - 0.001 ? startAngle + Math.PI * 2 - 0.001 : endAngle;
  const largeArcFlag = clampedEnd - startAngle > Math.PI ? 1 : 0;

  const p1 = polarToCartesian(cx, cy, outerRadius, startAngle);
  const p2 = polarToCartesian(cx, cy, outerRadius, clampedEnd);
  const p3 = polarToCartesian(cx, cy, innerRadius, clampedEnd);
  const p4 = polarToCartesian(cx, cy, innerRadius, startAngle);

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerRadius.toFixed(2)} ${outerRadius.toFixed(2)} 0 ${largeArcFlag} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 ${largeArcFlag} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * Generates concentric radial arcs up to `maxDepth` rings for the active folder.
 * Sub-threshold micro-slices are skipped to preserve crisp geometry and speed.
 */
export function computeSunburstArcs(
  nodes: Map<number, ArenaNode>,
  rootFolderId: number,
  options?: {
    size?: number;
    innerHoleRadius?: number;
    maxDepth?: number;
    minAngleRad?: number;
  },
): SunburstArc[] {
  const root = nodes.get(rootFolderId);
  if (!root || root.size <= 0) return [];

  const size = options?.size ?? 360;
  const cx = size / 2;
  const cy = size / 2;
  const outerMax = size / 2 - 8;
  const innerHole = options?.innerHoleRadius ?? Math.round(size * 0.19);
  const maxDepth = options?.maxDepth ?? 3;
  const minAngleRad = options?.minAngleRad ?? 0.032; // ~1.8 degrees
  const ringGap = 2.5;
  const ringThickness = (outerMax - innerHole - ringGap * (maxDepth - 1)) / maxDepth;

  const arcs: SunburstArc[] = [];

  const queue: Array<{
    node: ArenaNode;
    depth: number;
    startAngle: number;
    endAngle: number;
  }> = [];

  let cursor = 0;
  for (const cid of root.childrenIds) {
    const child = nodes.get(cid);
    if (!child || child.size <= 0) continue;
    const span = (child.size / root.size) * Math.PI * 2;
    if (span >= minAngleRad) {
      queue.push({ node: child, depth: 1, startAngle: cursor, endAngle: cursor + span });
    }
    cursor += span;
  }

  let head = 0;
  while (head < queue.length) {
    const { node, depth, startAngle, endAngle } = queue[head++];
    const innerRadius = innerHole + (depth - 1) * (ringThickness + ringGap);
    const outerRadius = innerRadius + ringThickness;
    const span = endAngle - startAngle;
    const d = describeSunburstArc(cx, cy, innerRadius, outerRadius, startAngle, endAngle);

    arcs.push({
      nodeId: node.id,
      parentId: node.parentId,
      name: node.name,
      path: node.path,
      depth,
      size: node.size,
      percentOfRoot: root.size > 0 ? node.size / root.size : 0,
      category: node.category,
      isDir: node.isDir,
      isProtected: node.isProtected,
      safety: node.safety,
      startAngle,
      endAngle,
      innerRadius,
      outerRadius,
      d,
      labelAngle: (startAngle + endAngle) / 2,
      labelRadius: (innerRadius + outerRadius) / 2,
      showLabel: span > 0.34 && depth <= 2,
    });

    if (node.isDir && depth < maxDepth && node.childrenIds.length > 0 && node.size > 0) {
      let childCursor = startAngle;
      for (const cid of node.childrenIds) {
        const child = nodes.get(cid);
        if (!child || child.size <= 0) continue;
        const childSpan = (child.size / node.size) * span;
        if (childSpan >= minAngleRad) {
          queue.push({
            node: child,
            depth: depth + 1,
            startAngle: childCursor,
            endAngle: childCursor + childSpan,
          });
        }
        childCursor += childSpan;
      }
    }
  }

  return arcs;
}
