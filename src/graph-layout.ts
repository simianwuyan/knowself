import { normName } from "../shared/merge.ts";
import { computeLevels } from "./route.ts";
import type { KnowledgeNode } from "./types.ts";

export const NODE_HEIGHT = 60;
export const EXPANDED_NODE_HEIGHT = 102;
const ROW_HEIGHT = EXPANDED_NODE_HEIGHT + 66;
const COLUMN_GAP = 24;
const MARGIN = 28;
const WAYPOINT_WIDTH = 8;

interface Point {
  x: number;
  y: number;
}

interface LayerItem {
  row: number;
  width: number;
  x: number;
}

interface Edge {
  source: LayerItem;
  target: LayerItem;
  sourceId: string;
  targetId: string;
  waypoints: LayerItem[];
  returnX?: number;
}

interface Segment {
  from: LayerItem;
  to: LayerItem;
}

function ranks(rows: LayerItem[][]) {
  const rank = new Map<LayerItem, number>();
  for (const row of rows) row.forEach((item, i) => rank.set(item, i));
  return rank;
}

function crossingCount(rows: LayerItem[][], segmentsByRow: Segment[][]) {
  const rank = ranks(rows);
  let count = 0;
  for (const segments of segmentsByRow) {
    for (let i = 0; i < segments.length; i++) {
      const a = segments[i];
      for (let j = i + 1; j < segments.length; j++) {
        const b = segments[j];
        const start = rank.get(a.from)! - rank.get(b.from)!;
        const end = rank.get(a.to)! - rank.get(b.to)!;
        if (start * end < 0) count++;
      }
    }
  }
  return count;
}

function orderLayers(rows: LayerItem[][], segmentsByRow: Segment[][]) {
  if (rows.length < 2) return rows;
  let best = rows.map(row => [...row]);
  let fewestCrossings = crossingCount(best, segmentsByRow);
  for (let pass = 0; pass < 6 && fewestCrossings > 0; pass++) {
    const downward = pass % 2 === 0;
    const rowIndices = rows.map((_, i) => i);
    if (!downward) rowIndices.reverse();
    for (const index of rowIndices.slice(1)) {
      const neighborIndex = index + (downward ? -1 : 1);
      const positions = new Map(rows[neighborIndex].map((item, i) => [item, (i + 0.5) / rows[neighborIndex].length]));
      const neighbors = new Map<LayerItem, number[]>();
      for (const { from, to } of segmentsByRow[Math.min(index, neighborIndex)]) {
        const item = downward ? to : from;
        const others = neighbors.get(item) || [];
        others.push(positions.get(downward ? from : to)!);
        neighbors.set(item, others);
      }
      const scores = new Map(rows[index].map((item, i) => {
        const values = neighbors.get(item);
        const score = values ? values.reduce((sum, value) => sum + value, 0) / values.length : (i + 0.5) / rows[index].length;
        return [item, score];
      }));
      rows[index].sort((a, b) => scores.get(a)! - scores.get(b)!);
    }
    const crossings = crossingCount(rows, segmentsByRow);
    if (crossings < fewestCrossings) {
      best = rows.map(row => [...row]);
      fewestCrossings = crossings;
    }
  }
  return best;
}

function rowY(row: number) {
  return MARGIN + row * ROW_HEIGHT;
}

function portPositions(edges: Edge[], incoming: boolean) {
  const groups = new Map<LayerItem, Edge[]>();
  for (const edge of edges) {
    const item = incoming ? edge.target : edge.source;
    const group = groups.get(item) || [];
    group.push(edge);
    groups.set(item, group);
  }
  const position = (edge: Edge) => edge.returnX ?? (incoming
    ? edge.waypoints[edge.waypoints.length - 1]?.x ?? edge.source.x
    : edge.waypoints[0]?.x ?? edge.target.x);
  const ports = new Map<Edge, number>();
  for (const [item, group] of groups) {
    group.sort((a, b) => position(a) - position(b));
    const spacing = Math.min(16, (item.width - 30) / Math.max(1, group.length - 1));
    group.forEach((edge, i) => {
      ports.set(edge, item.x + spacing * (i - (group.length - 1) / 2));
    });
  }
  return ports;
}

function curve(from: Point, to: Point) {
  const midY = (from.y + to.y) / 2;
  return `C ${from.x} ${midY} ${to.x} ${midY} ${to.x} ${to.y}`;
}

export function layoutKnowledgeGraph(nodes: KnowledgeNode[], nodeWidth: (node: KnowledgeNode) => number) {
  const levels = computeLevels(nodes);
  const lastRow = Math.max(0, ...levels.values());
  const rows = Array.from({ length: lastRow + 1 }, (): LayerItem[] => []);
  const segmentsByRow = Array.from({ length: lastRow }, (): Segment[] => []);
  const byId = new Map<string, LayerItem>();
  const firstIdByName = new Map<string, string>();
  for (const node of nodes) {
    const item = { row: levels.get(node.id) ?? 0, width: nodeWidth(node), x: 0 };
    rows[item.row].push(item);
    byId.set(node.id, item);
    const name = normName(node.name);
    if (!firstIdByName.has(name)) firstIdByName.set(name, node.id);
  }

  const edges: Edge[] = [];
  const backwards: Edge[] = [];
  for (const node of nodes) {
    const target = byId.get(node.id)!;
    const sourceIds = new Set((node.prereqs || []).map(name => firstIdByName.get(normName(name))));
    for (const sourceId of sourceIds) {
      if (!sourceId || sourceId === node.id) continue;
      const source = byId.get(sourceId)!;
      const edge: Edge = { source, target, sourceId, targetId: node.id, waypoints: [] };
      edges.push(edge);
      if (source.row >= target.row) {
        backwards.push(edge);
        continue;
      }
      let previous = source;
      for (let row = source.row + 1; row < target.row; row++) {
        const waypoint = { row, width: WAYPOINT_WIDTH, x: 0 };
        rows[row].push(waypoint);
        edge.waypoints.push(waypoint);
        segmentsByRow[row - 1].push({ from: previous, to: waypoint });
        previous = waypoint;
      }
      segmentsByRow[target.row - 1].push({ from: previous, to: target });
    }
  }

  const ordered = orderLayers(rows, segmentsByRow);
  const rowWidths = ordered.map(row => row.reduce((sum, item) => sum + item.width + COLUMN_GAP, 0) - COLUMN_GAP);
  const innerWidth = Math.max(0, ...rowWidths);
  ordered.forEach((row, i) => {
    let left = MARGIN + (innerWidth - rowWidths[i]) / 2;
    for (const item of row) {
      item.x = left + item.width / 2;
      left += item.width + COLUMN_GAP;
    }
  });
  backwards.forEach((edge, i) => { edge.returnX = MARGIN + innerWidth + 18 + i * 12; });
  const outgoing = portPositions(edges, false);
  const incoming = portPositions(edges, true);

  return {
    positioned: nodes.map(node => {
      const item = byId.get(node.id)!;
      return { node, x: item.x - item.width / 2, y: rowY(item.row), w: item.width };
    }),
    edges: edges.map(edge => ({
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      backwards: edge.returnX !== undefined,
      path(expandedId: string | null) {
        const from = { x: outgoing.get(edge)!, y: rowY(edge.source.row) + EXPANDED_NODE_HEIGHT };
        const startY = rowY(edge.source.row) + (expandedId === edge.sourceId ? EXPANDED_NODE_HEIGHT : NODE_HEIGHT);
        const to = { x: incoming.get(edge)!, y: rowY(edge.target.row) - 2 };
        let d = `M ${from.x} ${startY} L ${from.x} ${from.y}`;
        if (edge.returnX !== undefined) {
          const exit = { x: edge.returnX, y: from.y + 18 };
          const entry = { x: edge.returnX, y: to.y - 18 };
          return `${d} ${curve(from, exit)} L ${entry.x} ${entry.y} ${curve(entry, to)}`;
        }
        let previous = from;
        for (const waypoint of edge.waypoints) {
          const next = { x: waypoint.x, y: rowY(waypoint.row) };
          d += ` ${curve(previous, next)}`;
          previous = { x: waypoint.x, y: next.y + EXPANDED_NODE_HEIGHT };
          d += ` L ${previous.x} ${previous.y}`;
        }
        return `${d} ${curve(previous, to)}`;
      },
    })),
    canvasW: Math.max(240, innerWidth + MARGIN * 2 + backwards.length * 12),
    canvasH: rowY(lastRow) + EXPANDED_NODE_HEIGHT + MARGIN,
  };
}
