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

const NODE_W = 136;
const NODE_H = 60;
const ROW_H = 150;
const SLOT_W = 200;

const MASTERY_STYLE: Record<string, { fill: string; stroke: string; label: string; glyph: string }> = {
  mastered: { fill: "#d1fae5", stroke: "#10b981", label: "已掌握", glyph: "✓" },
  partial: { fill: "#fef3c7", stroke: "#f59e0b", label: "待复习", glyph: "◐" },
  unknown: { fill: "#f1f5f9", stroke: "#94a3b8", label: "未学", glyph: "" },
};

/** 核心类型节点用专属描边色：公式紫、论文蓝，图谱中一眼可辨 */
const KIND_STROKE: Record<string, string> = {
  formula: "#7c3aed",
  paper: "#2563eb",
};

function strokeFor(node: KnowledgeNode): string {
  return KIND_STROKE[node.kind || ""] || MASTERY_STYLE[node.mastery]?.stroke || "#94a3b8";
}

function trunc(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function hoursText(h: number): string {
  return Number.isInteger(h) ? `${h}h` : `${h}h`;
}

function nodeLine2(node: KnowledgeNode): string {
  const parts = [`⏱${hoursText(node.estHours)}`];
  if (node.importance === "core") parts.push("核心");
  const glyph = MASTERY_STYLE[node.mastery]?.glyph;
  if (glyph) parts.push(glyph);
  return parts.join(" · ");
}

const MIN_SCALE = 0.3;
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

  // 多点触控：pointerId → 最近坐标；双指捏合时记录手势起点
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
    const maxCount = Math.max(1, ...Array.from(byLevel.values()).map((a) => a.length));
    const cw = Math.max(420, maxCount * SLOT_W + 40);
    const ch = (maxLevel + 1) * ROW_H + 20;
    const positioned = nodes.map((n) => {
      const lv = level.get(n.id) ?? 0;
      const group = byLevel.get(lv)!;
      const idx = group.indexOf(n);
      const slotW = cw / group.length;
      return {
        node: n,
        level: lv,
        x: idx * slotW + slotW / 2 - NODE_W / 2,
        y: lv * ROW_H + 28,
      };
    });
    const posById = new Map(positioned.map((p) => [p.node.id, p]));
    const idByName = new Map(nodes.map((n) => [n.name.toLowerCase().replace(/\s+/g, ""), n.id]));
    // 直线连线：前置节点底部中点 → 当前节点顶部中点
    const edges: { from: { x: number; y: number }; to: { x: number; y: number }; dashed: boolean }[] = [];
    for (const n of nodes) {
      const target = posById.get(n.id);
      if (!target) continue;
      for (const p of n.prereqs || []) {
        const pid = idByName.get(p.toLowerCase().replace(/\s+/g, ""));
        const src = pid ? posById.get(pid) : undefined;
        if (!src) continue;
        edges.push({
          from: { x: src.x + NODE_W / 2, y: src.y + NODE_H },
          to: { x: target.x + NODE_W / 2, y: target.y },
          dashed: true,
        });
      }
    }
    return { positioned, edges, canvasW: cw, canvasH: ch };
  }, [nodes]);

  // 初始缩放：适配容器宽度
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const w = el.clientWidth - 20;
    setScale(Math.min(1, Math.max(MIN_SCALE, w / canvasW)));
    setOffset({ x: 10, y: 10 });
    scaleRef.current = Math.min(1, Math.max(MIN_SCALE, w / canvasW));
  }, [canvasW]);

  function midOf(): { x: number; y: number } {
    const pts = Array.from(pointers.current.values());
    return {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2,
    };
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
      // 进入双指捏合：记录手势起点，结束单指拖动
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
      // 双指：缩放（以两指间距比例）+ 双指中点位移平移
      const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinch.current.scale * (distOf() / pinch.current.dist)));
      const mid = midOf();
      setScale(newScale);
      scaleRef.current = newScale;
      setOffset({
        x: pinch.current.offset.x + (mid.x - pinch.current.mid.x),
        y: pinch.current.offset.y + (mid.y - pinch.current.mid.y),
      });
      offsetRef.current = {
        x: pinch.current.offset.x + (mid.x - pinch.current.mid.x),
        y: pinch.current.offset.y + (mid.y - pinch.current.mid.y),
      };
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
    // 双指松开一指后，剩余单指继续作为拖动起点
    if (pointers.current.size === 1) {
      const p = Array.from(pointers.current.values())[0];
      pan.current = { x: p.x, y: p.y, ox: offsetRef.current.x, oy: offsetRef.current.y, moved: true };
    }
    if (pointers.current.size === 0) {
      // 延迟清除 suppressTap，让 click 事件（在 pointerup 之后触发）能读到
      setTimeout(() => {
        suppressTap.current = false;
        pan.current = null;
      }, 50);
    }
  }

  function openIfTap(node: KnowledgeNode) {
    if (suppressTap.current) return;
    onOpen(node);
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
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
              </marker>
            </defs>
            {edges.map((e, i) => (
              <line
                key={i}
                x1={e.from.x}
                y1={e.from.y}
                x2={e.to.x}
                y2={e.to.y}
                stroke={e.dashed ? "#94a3b8" : "#cbd5e1"}
                strokeWidth="1.8"
                markerEnd="url(#arrow)"
              />
            ))}
            {positioned.map((p) => {
              const st = MASTERY_STYLE[p.node.mastery] || MASTERY_STYLE.unknown;
              const stroke = strokeFor(p.node);
              const isFormula = p.node.kind === "formula";
              return (
                <g
                  key={p.node.id}
                  transform={`translate(${p.x}, ${p.y})`}
                  onClick={() => openIfTap(p.node)}
                  style={{ cursor: "pointer" }}
                >
                  <rect
                    width={NODE_W}
                    height={NODE_H}
                    rx="12"
                    fill={st.fill}
                    stroke={stroke}
                    strokeWidth={isFormula ? 2.6 : p.node.importance === "core" ? 2.2 : 1.2}
                  />
                  {isFormula && <circle cx={NODE_W - 10} cy={10} r="8" fill="#7c3aed" />}
                  {isFormula && (
                    <text x={NODE_W - 10} y={13.5} fontSize="10" fill="#ffffff" textAnchor="middle" fontWeight="bold">
                      ∑
                    </text>
                  )}
                  <text x="9" y="19" fontSize="12">
                    {KIND_ICON[p.node.kind || "concept"]}
                  </text>
                  <text x="9" y="37" fontSize="12" fill="#0f172a" fontWeight="700">
                    {trunc(p.node.name, 10)}
                  </text>
                  <text x="9" y="53" fontSize="10.5" fill="#475569">
                    {nodeLine2(p.node)}
                  </text>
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
          aria-label="适应屏幕"
          onClick={() => {
            const el = containerRef.current;
            const w = el ? el.clientWidth - 20 : 370;
            setScale(Math.min(1, Math.max(MIN_SCALE, w / canvasW)));
            setOffset({ x: 10, y: 10 });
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
        <span className="ml-auto">🧩概念 🧠模型 ∑公式 📄论文 🛠工具 · 拖动平移 · 双指缩放</span>
      </div>
    </div>
  );
}
