import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { KnowledgeNode } from "../types";
import { computeLevels } from "../route";

const KIND_ICON: Record<string, string> = {
  concept: "🧩",
  model: "🧠",
  formula: "∑",
  paper: "📄",
  tool: "🛠",
};

const NAME_FONT = 12;
const MIN_W = 130;
const MAX_W = 340;
const ROW_H = 150;
const LEVEL_GAP = 26;
const NODE_H = 60; // 常规节点高度
const NODE_H_EXP = 86; // 展开（选中）节点高度

function trunc(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

const MASTERY_STYLE: Record<string, { fill: string; stroke: string; label: string; glyph: string }> = {
  mastered: { fill: "#d1fae5", stroke: "#10b981", label: "已掌握", glyph: "✓" },
  partial: { fill: "#fef3c7", stroke: "#f59e0b", label: "待复习", glyph: "◐" },
  unknown: { fill: "#f1f5f9", stroke: "#94a3b8", label: "未学", glyph: "" },
};

const KIND_STROKE: Record<string, string> = {
  formula: "#7c3aed",
  paper: "#2563eb",
};

function strokeFor(node: KnowledgeNode): string {
  return KIND_STROKE[node.kind || ""] || MASTERY_STYLE[node.mastery]?.stroke || "#94a3b8";
}

/** 估算文本像素宽度：全角字符按 1 倍字号，半角按 0.62 */
function textWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    w += /[\u2E80-\u9FFF\uF900-\uFFEF\u3000-\u303F]/.test(ch) ? fontSize : fontSize * 0.62;
  }
  return w;
}

function hoursText(h: number): string {
  return Number.isInteger(h) ? `${h}h` : `${h}h`;
}

function nodeHeight(expanded: boolean): number {
  return expanded ? NODE_H_EXP : NODE_H;
}

function nodeLine2(node: KnowledgeNode): string {
  const parts = [`⏱${hoursText(node.estHours)}`];
  if (node.importance === "core") parts.push("核心");
  const glyph = MASTERY_STYLE[node.mastery]?.glyph;
  if (glyph) parts.push(glyph);
  return parts.join(" · ");
}

/** 节点宽度：恰好容纳完整名称（不出现省略号），超长时封顶（展开态换行显示） */
function nodeWidth(node: KnowledgeNode, expanded: boolean): number {
  const base = 9 + 18 + textWidth(node.name, NAME_FONT) + 16;
  if (!expanded) return Math.min(MAX_W, Math.max(MIN_W, base));
  return Math.min(MAX_W, Math.max(MIN_W, base + 30));
}

/** 带圆角的多段折线路径（正交走线：竖→横→竖，横段走在层间空隙，避免穿节点） */
function roundedPath(points: { x: number; y: number }[], r = 9): string {
  if (points.length < 2) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const corner = points[i];
    const next = points[i + 1];
    const lenIn = Math.hypot(corner.x - prev.x, corner.y - prev.y);
    const lenOut = Math.hypot(next.x - corner.x, next.y - corner.y);
    const rr = Math.min(r, lenIn / 2, lenOut / 2);
    const inDir = { x: (corner.x - prev.x) / (lenIn || 1), y: (corner.y - prev.y) / (lenIn || 1) };
    const outDir = { x: (next.x - corner.x) / (lenOut || 1), y: (next.y - corner.y) / (lenOut || 1) };
    d += ` L ${corner.x - inDir.x * rr} ${corner.y - inDir.y * rr}`;
    d += ` Q ${corner.x} ${corner.y}, ${corner.x + outDir.x * rr} ${corner.y + outDir.y * rr}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;

export default function KnowledgeGraph({
  nodes,
  onOpen,
}: {
  nodes: KnowledgeNode[];
  onOpen: (node: KnowledgeNode) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 10, y: 10 });
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  scaleRef.current = scale;
  offsetRef.current = offset;

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{
    dist: number;
    scale: number;
    mid: { x: number; y: number };
    offset: { x: number; y: number };
  } | null>(null);
  const pan = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppressTap = useRef(false);

  const { positioned, edges, canvasW, canvasH } = useMemo(() => {
    const level = computeLevels(nodes);
    const byLevel = new Map<number, KnowledgeNode[]>();
    for (const n of nodes) {
      const lv = level.get(n.id) ?? 0;
      if (!byLevel.has(lv)) byLevel.set(lv, []);
      byLevel.get(lv)!.push(n);
    }
    const maxLevel = Math.max(0, ...Array.from(byLevel.keys()));
    const idByName = new Map(nodes.map((n) => [n.name.toLowerCase().replace(/\s+/g, ""), n.id]));

    // 层内排序（重心法）：按上游父节点的 x 均值排布，减少连线交叉
    const widthOf = new Map(nodes.map((n) => [n.id, nodeWidth(n, false)]));
    const order: Map<number, KnowledgeNode[]> = new Map();
    for (let lv = 0; lv <= maxLevel; lv++) order.set(lv, [...(byLevel.get(lv) || [])]);
    const posTmp = new Map<string, number>(); // node.id → x（布局过程中暂存）
    for (let lv = 0; lv <= maxLevel; lv++) {
      const group = order.get(lv)!;
      const parentAvg = new Map<string, number>();
      for (const n of group) {
        const parents = (n.prereqs || [])
          .map((p) => idByName.get(p.toLowerCase().replace(/\s+/g, "")))
          .filter(Boolean) as string[];
        const xs = parents.map((pid) => posTmp.get(pid)).filter((x): x is number => x !== undefined);
        parentAvg.set(n.id, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : -1);
      }
      group.sort((a, b) => {
        const ax = parentAvg.get(a.id) ?? -1;
        const bx = parentAvg.get(b.id) ?? -1;
        return ax === -1 && bx === -1 ? a.name.localeCompare(b.name) : ax - bx;
      });
      // 依次排布并记录 x
      let cursor = 0;
      for (const n of group) {
        const w = widthOf.get(n.id)!;
        posTmp.set(n.id, cursor + w / 2);
        cursor += w + LEVEL_GAP;
      }
    }

    // 画布宽度：各层总宽的最大值
    let cw = 420;
    for (let lv = 0; lv <= maxLevel; lv++) {
      const group = order.get(lv)!;
      const total = group.reduce((s, n) => s + widthOf.get(n.id)! + LEVEL_GAP, 0);
      cw = Math.max(cw, total + 20);
    }
    const ch = (maxLevel + 1) * ROW_H + 30;

    const positioned = nodes.map((n) => {
      const lv = level.get(n.id) ?? 0;
      const group = order.get(lv)!;
      const idx = group.indexOf(n);
      let cursor = 0;
      for (let i = 0; i < idx; i++) cursor += widthOf.get(group[i].id)! + LEVEL_GAP;
      const w = widthOf.get(n.id)!;
      return { node: n, level: lv, x: cursor + w / 2 - w / 2, y: lv * ROW_H + 30, w };
    });
    // x 需要“左对齐累积”，positioned 里直接用 cursor（起点），下面统一改为存左上角
    for (const p of positioned) {
      const group = order.get(p.level)!;
      const idx = group.indexOf(p.node);
      let cursor = 0;
      for (let i = 0; i < idx; i++) cursor += widthOf.get(group[i].id)! + LEVEL_GAP;
      p.x = cursor;
    }

    const posById = new Map(positioned.map((p) => [p.node.id, p]));
    const inLevelIndex = new Map<string, number>();
    for (const group of order.values()) group.forEach((n, i) => inLevelIndex.set(n.id, i));

    // 正交走线 + 分道：
    // - 同一目标节点的多条线按源位置排序后提前汇聚到该节点中轴主干（不同高度合并，主干不重合其他线）
    // - 不同目标节点的水平通道按其在层内的序号错开高度，互不重合
    const byTarget = new Map<string, { sx: number; sy: number }[]>();
    for (const n of nodes) {
      for (const p of n.prereqs || []) {
        const pid = idByName.get(p.toLowerCase().replace(/\s+/g, ""));
        const src = pid ? posById.get(pid) : undefined;
        if (!src) continue;
        const list = byTarget.get(n.id) || [];
        list.push({ sx: src.x + widthOf.get(src.node.id)! / 2, sy: src.y + NODE_H });
        byTarget.set(n.id, list);
      }
    }
    const edges: { d: string }[] = [];
    for (const [tid, list] of byTarget) {
      const target = posById.get(tid)!;
      const tw = widthOf.get(tid)!;
      const tx = target.x + tw / 2;
      const ty = target.y - 6;
      const levelIdx = inLevelIndex.get(tid) || 0;
      const sorted = list.slice().sort((a, b) => a.sx - b.sx);
      sorted.forEach((s, k) => {
        // 通道高度：目标行上方空隙内（90px）；不同目标按层内序号错开，同目标的不同来源再分层
        const laneY = target.y - 18 - ((levelIdx % 4) * 8 + k * 9);
        if (Math.abs(s.sx - tx) < 4) {
          edges.push({ d: `M ${s.sx} ${s.sy} L ${tx} ${ty}` });
          return;
        }
        edges.push({
          d: roundedPath(
            [
              { x: s.sx, y: s.sy },
              { x: s.sx, y: laneY },
              { x: tx, y: laneY },
              { x: tx, y: ty },
            ],
            9
          ),
        });
      });
    }
    return { positioned, edges, canvasW: cw, canvasH: ch };
  }, [nodes]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const w = el.clientWidth - 20;
    const s = Math.min(1, Math.max(MIN_SCALE, w / canvasW));
    setScale(s);
    scaleRef.current = s;
    setOffset({ x: 10, y: 10 });
    offsetRef.current = { x: 10, y: 10 };
  }, [canvasW]);

  function midOf(): { x: number; y: number } {
    const pts = Array.from(pointers.current.values());
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  }
  function distOf(): number {
    const pts = Array.from(pointers.current.values());
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    return Math.max(1, Math.hypot(dx, dy));
  }

  function onPointerDown(e: ReactPointerEvent) {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      pan.current = { x: 0, y: 0, ox: 0, oy: 0, moved: true };
      pinch.current = {
        dist: distOf(),
        scale: scaleRef.current,
        mid: midOf(),
        offset: offsetRef.current,
      };
      suppressTap.current = true;
    } else if (pointers.current.size === 1) {
      suppressTap.current = false;
      pan.current = { x: e.clientX, y: e.clientY, ox: offsetRef.current.x, oy: offsetRef.current.y, moved: false };
    }
  }

  function onPointerMove(e: ReactPointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2 && pinch.current) {
      const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinch.current.scale * (distOf() / pinch.current.dist)));
      const mid = midOf();
      const nx = pinch.current.offset.x + (mid.x - pinch.current.mid.x);
      const ny = pinch.current.offset.y + (mid.y - pinch.current.mid.y);
      setScale(newScale);
      scaleRef.current = newScale;
      setOffset({ x: nx, y: ny });
      offsetRef.current = { x: nx, y: ny };
      return;
    }
    if (pan.current) {
      const dx = e.clientX - pan.current.x;
      const dy = e.clientY - pan.current.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) pan.current.moved = true;
      setOffset({ x: pan.current.ox + dx, y: pan.current.oy + dy });
      offsetRef.current = { x: pan.current.ox + dx, y: pan.current.oy + dy };
    }
  }

  function onPointerUp(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 1) {
      const p = Array.from(pointers.current.values())[0];
      pan.current = { x: p.x, y: p.y, ox: offsetRef.current.x, oy: offsetRef.current.y, moved: true };
    }
    if (pointers.current.size === 0) {
      setTimeout(() => {
        suppressTap.current = false;
        pan.current = null;
      }, 50);
    }
  }

  function handleNodeTap(node: KnowledgeNode) {
    if (suppressTap.current) return;
    // 点击节点：展开/收起完整信息；展开后可点「详情」进入学习面板
    setSelectedId((cur) => (cur === node.id ? null : node.id));
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="h-[62vh] touch-none overflow-hidden rounded-2xl bg-slate-100/70"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div style={{ width: canvasW * scale, height: canvasH * scale, position: "relative" }}>
          <svg
            width={canvasW}
            height={canvasH}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              transformOrigin: "0 0",
            }}
          >
            <defs>
              <marker
                id="arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
              </marker>
            </defs>
            {edges.map((e, i) => (
              <path key={i} d={e.d} stroke="#94a3b8" strokeWidth="1.8" fill="none" markerEnd="url(#arrow)" />
            ))}
            {/* 未选中节点先渲染；选中（展开）节点最后渲染置顶 */}
            {positioned
              .slice()
              .sort((a, b) => (a.node.id === selectedId ? 1 : 0) - (b.node.id === selectedId ? 1 : 0))
              .map((p) => {
                const node = p.node;
                const expanded = node.id === selectedId;
                const w = expanded ? nodeWidth(node, true) : nodeWidth(node, false);
                const h = nodeHeight(expanded);
                const st = MASTERY_STYLE[node.mastery] || MASTERY_STYLE.unknown;
                const stroke = strokeFor(node);
                const isFormula = node.kind === "formula";
                // 名称换行（展开态且超长时两行显示完整名称）
                const nameFits = textWidth(node.name, NAME_FONT) <= w - 46;
                const nameLines = expanded && !nameFits ? [trunc(node.name, 14), node.name.slice(14)] : [node.name];
                return (
                  <g key={node.id} transform={`translate(${p.x}, ${p.y})`} style={{ cursor: "pointer" }}>
                    <rect
                      width={w}
                      height={h}
                      rx="12"
                      fill={st.fill}
                      stroke={stroke}
                      strokeWidth={isFormula ? 2.6 : node.importance === "core" ? 2.2 : 1.2}
                      onClick={() => handleNodeTap(node)}
                    />
                    {isFormula && <circle cx={w - 10} cy={10} r="8" fill="#7c3aed" pointerEvents="none" />}
                    {isFormula && (
                      <text x={w - 10} y={13.5} fontSize="10" fill="#ffffff" textAnchor="middle" fontWeight="bold" pointerEvents="none">
                        ∑
                      </text>
                    )}
                    {nameLines.map((line, li) => (
                      <text
                        key={li}
                        x="9"
                        y={20 + li * 14}
                        fontSize={NAME_FONT}
                        fill="#0f172a"
                        fontWeight="700"
                        pointerEvents="none"
                      >
                        {KIND_ICON[node.kind || "concept"]}
                        {line}
                      </text>
                    ))}
                    {!expanded && (
                      <text x="9" y="53" fontSize="10.5" fill="#475569" pointerEvents="none">
                        {nodeLine2(node)}
                      </text>
                    )}
                    {expanded && (
                      <>
                        <text x="9" y={20 + nameLines.length * 14 + 8} fontSize="10.5" fill="#475569" pointerEvents="none">
                          {nodeLine2(node)}
                        </text>
                        {node.description && (
                          <text x="9" y={20 + nameLines.length * 14 + 24} fontSize="10" fill="#64748b" pointerEvents="none">
                            {trunc(node.description, Math.floor(w / 7.5))}
                          </text>
                        )}
                        <text
                          x="9"
                          y={h - 8}
                          fontSize="10.5"
                          fill="#4f46e5"
                          fontWeight="600"
                          style={{ textDecoration: "underline" }}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onOpen(node);
                          }}
                        >
                          详情 →
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
          </svg>
        </div>
      </div>

      {/* 缩放按钮 */}
      <div className="absolute bottom-3 right-3 flex flex-col gap-1.5">
        <button
          aria-label="放大"
          onClick={() => setScale((s) => Math.min(MAX_SCALE, s + 0.2))}
          className="h-9 w-9 rounded-full bg-white text-lg font-bold text-slate-600 shadow-md active:bg-slate-100"
        >
          +
        </button>
        <button
          aria-label="缩小"
          onClick={() => setScale((s) => Math.max(MIN_SCALE, s - 0.2))}
          className="h-9 w-9 rounded-full bg-white text-lg font-bold text-slate-600 shadow-md active:bg-slate-100"
        >
          −
        </button>
        <button
          aria-label="复位视图"
          onClick={() => {
            const el = containerRef.current;
            const w = el ? el.clientWidth - 20 : 370;
            const s = Math.min(1, Math.max(MIN_SCALE, w / canvasW));
            setScale(s);
            scaleRef.current = s;
            setOffset({ x: 10, y: 10 });
            offsetRef.current = { x: 10, y: 10 };
          }}
          className="h-9 w-9 rounded-full bg-white text-[10px] font-bold text-slate-600 shadow-md active:bg-slate-100"
        >
          复位
        </button>
      </div>

      {/* 图例 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-slate-500">
        {Object.entries(MASTERY_STYLE).map(([k, v]) => (
          <span key={k} className="flex items-center gap-1">
            <span
              className="inline-block h-2.5 w-2.5 rounded-[3px]"
              style={{ background: v.fill, border: `1.5px solid ${v.stroke}` }}
            />
            {v.label}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ border: "2px solid #7c3aed" }} />
          核心公式
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ border: "2px solid #2563eb" }} />
          论文/引文
        </span>
        <span className="ml-auto">点节点展开全文 · 拖动平移 · 双指缩放</span>
      </div>
    </div>
  );
}
