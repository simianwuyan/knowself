import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { KnowledgeNode } from "../types";
import { EXPANDED_NODE_HEIGHT, NODE_HEIGHT, layoutKnowledgeGraph } from "../graph-layout";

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
const EDGE_COLORS = {
  default: "#64748b",
  prerequisite: "#1d4ed8",
  dependent: "#7e22ce",
  suggestion: "#6366f1",
};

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

function nodeLine2(node: KnowledgeNode): string {
  const parts = [`⏱${node.estHours}h`];
  if (node.importance === "core") parts.push("核心");
  const glyph = MASTERY_STYLE[node.mastery]?.glyph;
  if (glyph) parts.push(glyph);
  return parts.join(" · ");
}

function nodeWidth(node: KnowledgeNode): number {
  return Math.min(MAX_W, Math.max(MIN_W, textWidth(node.name, NAME_FONT) + 42));
}

function fitText(text: string, width: number, size: number) {
  let line = "";
  for (const character of text) {
    if (textWidth(line + character, size) > width) break;
    line += character;
  }
  return line;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;

function initialViewport(width: number, canvasWidth: number) {
  const scale = Math.min(1, Math.max(MIN_SCALE, (width - 20) / canvasWidth));
  return { scale, offset: { x: Math.max(10, (width - canvasWidth * scale) / 2), y: 10 } };
}

export default function KnowledgeGraph({
  nodes,
  onOpen,
  learnedView = false,
  previewIds,
}: {
  nodes: KnowledgeNode[];
  onOpen: (node: KnowledgeNode) => void;
  learnedView?: boolean;
  previewIds?: ReadonlySet<string>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 10, y: 10 });
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  scaleRef.current = scale;
  offsetRef.current = offset;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const markerId = useId().replace(/:/g, "");

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{
    dist: number;
    scale: number;
    mid: { x: number; y: number };
    offset: { x: number; y: number };
  } | null>(null);
  const pan = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppressTap = useRef(false);

  const { positioned, edges, canvasW, canvasH } = useMemo(
    () => layoutKnowledgeGraph(nodes, nodeWidth),
    [nodes]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const view = initialViewport(el.clientWidth, canvasW);
    setScale(view.scale);
    setOffset(view.offset);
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
    (e.target as Element).setPointerCapture?.(e.pointerId);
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
    if (suppressTap.current || pan.current?.moved) return;
    // 点击节点：展开/收起完整信息；展开后可点「详情」进入学习面板
    setSelectedId((cur) => (cur === node.id ? null : node.id));
  }

  const renderedEdges = edges.map((edge) => {
    const preview = !!previewIds?.has(edge.targetId);
    const highlighted = edge.targetId === selectedId || edge.sourceId === selectedId;
    const kind: keyof typeof EDGE_COLORS = edge.targetId === selectedId ? "prerequisite"
      : edge.sourceId === selectedId ? "dependent" : preview ? "suggestion" : "default";
    return { ...edge, kind, preview, highlighted };
  }).sort((a, b) => Number(a.highlighted) - Number(b.highlighted));

  return (
    <div>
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
                {Object.entries(EDGE_COLORS).map(([kind, color]) => (
                  <marker
                    key={kind}
                    id={`${markerId}-${kind}`}
                    viewBox="0 0 10 10"
                    refX="10"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
                  </marker>
                ))}
              </defs>
              {renderedEdges.map((edge) => (
                <path
                  key={JSON.stringify([edge.sourceId, edge.targetId])}
                  d={edge.path(selectedId)}
                  stroke={EDGE_COLORS[edge.kind]}
                  strokeWidth={edge.highlighted ? 2.6 : 1.8}
                  strokeDasharray={edge.backwards || edge.preview ? "5 4" : undefined}
                  opacity={selectedId && !edge.highlighted ? 0.2 : 1}
                  fill="none"
                  markerEnd={`url(#${markerId}-${edge.kind})`}
                  pointerEvents="none"
                />
              ))}
              {/* 未选中节点先渲染；选中（展开）节点最后渲染置顶 */}
              {positioned
                .slice()
                .sort((a, b) => (a.node.id === selectedId ? 1 : 0) - (b.node.id === selectedId ? 1 : 0))
                .map((p) => {
                  const node = p.node;
                  const expanded = node.id === selectedId;
                  const isPreview = !!previewIds?.has(node.id);
                  const w = p.w;
                  const h = expanded ? EXPANDED_NODE_HEIGHT : NODE_HEIGHT;
                  const st = MASTERY_STYLE[node.mastery] || MASTERY_STYLE.unknown;
                  const stroke = strokeFor(node);
                  const isFormula = node.kind === "formula";
                  const firstLine = fitText(node.name, w - 42, NAME_FONT);
                  const rest = node.name.slice(firstLine.length).trimStart();
                  const secondLine = fitText(rest, w - 28, NAME_FONT);
                  const nameLines = expanded && rest
                    ? [firstLine, secondLine === rest ? secondLine : `${secondLine}…`]
                    : [rest ? `${firstLine}…` : firstLine];
                  const description = fitText(node.description || "", w - 28, 10);
                  return (
                    <g key={node.id} transform={`translate(${p.x}, ${p.y})`} style={{ cursor: "pointer" }}>
                      <title>{node.name}</title>
                      <rect
                        width={w}
                        height={h}
                        rx="12"
                        fill={isPreview ? "#eef2ff" : st.fill}
                        stroke={isPreview ? EDGE_COLORS.suggestion : stroke}
                        strokeDasharray={isPreview ? "5 4" : undefined}
                        strokeWidth={isFormula ? 2.6 : node.importance === "core" ? 2.2 : 1.2}
                        role="button"
                        tabIndex={0}
                        aria-label={node.name}
                        aria-expanded={expanded}
                        className="outline-none focus-visible:outline-2 focus-visible:outline-blue-600"
                        onClick={() => handleNodeTap(node)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleNodeTap(node);
                          }
                        }}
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
                          {li === 0 && KIND_ICON[node.kind || "concept"]}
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
                              {description === node.description ? description : `${description}…`}
                            </text>
                          )}
                          <text
                            x="9"
                            y={h - 8}
                            fontSize="10.5"
                            fill="#4f46e5"
                            fontWeight="600"
                            style={{ textDecoration: "underline" }}
                            role="button"
                            tabIndex={0}
                              aria-label={`查看${node.name}${isPreview ? "建议" : "详情"}`}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              if (!suppressTap.current && !pan.current?.moved) onOpen(node);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                onOpen(node);
                              }
                            }}
                          >
                              {isPreview ? "建议 →" : "详情 →"}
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
              const view = initialViewport(containerRef.current?.clientWidth ?? 390, canvasW);
              setScale(view.scale);
              setOffset(view.offset);
            }}
            className="h-9 w-9 rounded-full bg-white text-[10px] font-bold text-slate-600 shadow-md active:bg-slate-100"
          >
            复位
          </button>
        </div>
      </div>

      {/* 图例 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-slate-500">
        {Object.entries(MASTERY_STYLE).map(([k, v]) => (
          <span key={k} className="flex items-center gap-1">
            <span
              className="inline-block h-2.5 w-2.5 rounded-[3px]"
              style={{ background: v.fill, border: `1.5px solid ${v.stroke}` }}
            />
            {learnedView && k === "unknown" ? "待自评" : v.label}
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
        {selectedId && (
          <>
            <span className="font-medium text-blue-700">前置连线</span>
            <span className="font-medium text-purple-700">后续连线</span>
          </>
        )}
        {!!previewIds?.size && <span className="font-medium text-indigo-700">虚线为建议关联</span>}
        <span className="ml-auto">点节点查看依赖 · 拖动平移 · 双指缩放</span>
      </div>
    </div>
  );
}
