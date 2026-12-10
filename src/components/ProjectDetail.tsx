import { useEffect, useMemo, useState } from "react";
import type { ChatMessage, Comparison, Mastery, PaperMeta, PaperRef, Project } from "../types";
import type { LiteratureItem } from "../../shared/lit-recommend";
import {
  addNode,
  addResource,
  analyzePaper,
  chatCompareEphemeral,
  chatWithComparison,
  chatWithNode,
  compareNodes,
  deleteComparison,
  deleteNode,
  deleteProject,
  expandNode,
  fetchProject,
  fetchSettings,
  generateStudyCard,
  generateTree,
  recommendResources,
  renameProject,
  saveComparison,
  setNodeMastery,
} from "../api";
import { computeRoute, importanceLabel } from "../route";
import { useToast } from "../toast";
import NodeCard from "./NodeCard";
import NodeSheet from "./NodeSheet";
import KnowledgeGraph from "./KnowledgeGraph";
import LiteraturePanel from "./LiteraturePanel";
import PaperImportDialog from "./PaperImportDialog";
import ComparisonSheet from "./ComparisonSheet";

const IMPORTANCE_CLS: Record<string, string> = {
  core: "bg-rose-50 text-rose-600",
  recommended: "bg-sky-50 text-sky-600",
  extension: "bg-slate-100 text-slate-500",
};

function exportMarkdown(project: Project) {
  const { stages } = computeRoute(project.nodes);
  const lines: string[] = [
    `# ${project.title} · 学习路线`,
    "",
    `> 科研方向：${project.direction}`,
    "",
  ];
  if (project.summary) lines.push(project.summary, "");
  if (stages.length === 0) {
    lines.push("_当前没有需要学习的内容（全部已掌握）_");
  }
  for (const stage of stages) {
    lines.push(`## 阶段 ${stage.index}`, "");
    for (const n of stage.nodes) {
      lines.push(
        `- [${n.mastery === "mastered" ? "x" : " "}] **${n.name}**（${importanceLabel(n.importance)}，约 ${n.estHours}h）`
      );
      if (n.description) lines.push(`  - ${n.description}`);
      if (n.prereqs.length) lines.push(`  - 前置：${n.prereqs.join("、")}`);
      for (const r of n.resources) {
        const link = r.pdfUrl || r.url;
        lines.push(
          `  - 资料[${r.type}] 《${r.title}》${link ? `(${link})` : ""}${r.note ? `—— ${r.note}` : ""}`
        );
      }
    }
    lines.push("");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${project.title}-学习路线.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ProjectDetail({ id }: { id: string }) {
  const toast = useToast();
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"route" | "graph" | "all">("route");
  const [sheetNodeId, setSheetNodeId] = useState<string | null>(null);
  const [litNodeId, setLitNodeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [comparison, setComparison] = useState<{
    nodeNames: string[];
    text: string;
    questions: { q: string; a: string }[];
  } | null>(null);
  const [compsOpen, setCompsOpen] = useState(false);
  const [viewComp, setViewComp] = useState<Comparison | null>(null);
  const [isMock, setIsMock] = useState(false);
  const [newCompChat, setNewCompChat] = useState<ChatMessage[]>([]);

  function applyProject(next: Project) {
    setProject((current) => current && current.updatedAt > next.updatedAt ? current : next);
  }

  useEffect(() => {
    fetchSettings()
      .then((s) => setIsMock(s.isMock))
      .catch(() => setIsMock(false));
  }, [id]);

  const route = useMemo(
    () => (project ? computeRoute(project.nodes) : null),
    [project]
  );

  useEffect(() => {
    let cancelled = false;
    fetchProject(id)
      .then((p) => {
        if (!cancelled) {
          applyProject(p);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const sheetNode =
    project && sheetNodeId ? project.nodes.find((n) => n.id === sheetNodeId) : null;
  const litNode =
    project && litNodeId ? project.nodes.find((n) => n.id === litNodeId) : null;

  async function run(fn: () => Promise<Project>, okMsg?: string) {
    setBusy(true);
    try {
      const p = await fn();
      applyProject(p);
      if (okMsg) toast(okMsg, "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败", "error");
    } finally {
      setBusy(false);
    }
  }

  async function regenerate() {
    if (
      project?.nodes.length &&
      !window.confirm("AI 会补充缺少的知识点并更新概览。已有知识点和学习记录会保留。继续？")
    )
      return;
    setGenerating(true);
    try {
      const p = await generateTree(id);
      applyProject(p);
      toast("知识清单已更新", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "生成失败", "error");
    } finally {
      setGenerating(false);
      setMenuOpen(false);
    }
  }

  async function doRename() {
    if (!project) return;
    const title = window.prompt("修改计划名称", project.title);
    if (!title || !title.trim() || title.trim() === project.title) return;
    try {
      const p = await renameProject(id, title.trim());
      applyProject(p);
      toast("已重命名", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "重命名失败", "error");
    }
  }

  async function doDeleteProject() {
    if (!project) return;
    if (!window.confirm(`确定删除学习计划「${project.title}」？此操作不可恢复。`)) return;
    try {
      await deleteProject(id);
      toast("已删除", "success");
      window.location.hash = "#/";
    } catch (e) {
      toast(e instanceof Error ? e.message : "删除失败", "error");
    }
  }

  async function handleAnalyze(input: { meta: PaperMeta; extraText?: string }) {
    setBusy(true);
    try {
      const result = await analyzePaper(id, {
        meta: input.meta,
        direction: project?.direction || "",
        extraText: input.extraText,
      });
      applyProject(result.project);
      return { addedCount: result.addedCount, skipped: result.skipped };
    } finally {
      setBusy(false);
    }
  }

  async function handleCompare() {
    if (selectedIds.length < 2) {
      toast("请至少勾选 2 个知识点", "error");
      return;
    }
    setBusy(true);
    try {
      const result = await compareNodes(id, selectedIds);
      const nodeNames = selectedIds
        .map((nid) => project?.nodes.find((n) => n.id === nid)?.name || "")
        .filter(Boolean);
      setComparison({ nodeNames, text: result.text, questions: result.questions || [] });
      setNewCompChat([]);
      setCompareMode(false);
      setSelectedIds([]);
    } catch (e) {
      toast(e instanceof Error ? e.message : "对比失败", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveComparison() {
    if (!comparison) return;
    setBusy(true);
    try {
      const p = await saveComparison(id, {
        nodeNames: comparison.nodeNames,
        text: comparison.text,
        questions: comparison.questions,
        chat: newCompChat,
      });
      applyProject(p);
      setComparison(null);
      setNewCompChat([]);
      toast("对比已保存（含讨论记录）", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setBusy(false);
    }
  }

  /** 对比自测完成后：由用户选择是否更新全部对比知识点的掌握度 */
  function handleComparisonMastery(m: Mastery | "keep", names: string[]) {
    if (m === "keep") {
      toast("已保持现状，未更改掌握程度", "info");
      return;
    }
    const ids = (project?.nodes || [])
      .filter((n) => names.includes(n.name))
      .map((n) => n.id);
    if (!ids.length) return;
    void run(async () => {
      let last: Project | undefined;
      for (const nid of ids) last = await setNodeMastery(id, nid, m);
      return last!;
    }, `${ids.length} 个知识点已更新为「${m === "mastered" ? "已掌握" : "部分掌握"}」`);
  }

  function handleAddRefNode(ref: PaperRef) {
    const paperName = project?.nodes.find((n) => n.id === sheetNodeId)?.name || "";
    void run(
      () =>
        addNode(id, {
          name: ref.title,
          description: `《${paperName}》的必读引文`,
          importance: "recommended",
          estHours: 3,
          kind: "paper",
          fromPaper: paperName || undefined,
        }),
      "引文已加入学习路线"
    );
  }

  function handleGenerateStudy() {
    if (!sheetNodeId) return;
    void run(() => generateStudyCard(id, sheetNodeId), "学习卡已生成");
  }

  /** 知识点 AI 讨论：后端追加消息并返回更新后的项目 */
  function handleNodeChat(message: string) {
    if (!sheetNodeId) return;
    void run(async () => {
      const r = await chatWithNode(id, sheetNodeId, message);
      return r.project;
    });
  }

  /** 已保存对比的 AI 讨论 */
  function handleComparisonChat(cid: string, message: string) {
    void run(async () => {
      const r = await chatWithComparison(id, cid, message);
      return r.project;
    });
  }

  /** 新对比（未保存）的临时讨论 */
  function handleNewCompChat(message: string) {
    if (!comparison) return;
    void (async () => {
      setBusy(true);
      try {
        const r = await chatCompareEphemeral(id, {
          nodeNames: comparison.nodeNames,
          compareText: comparison.text,
          history: newCompChat,
          message,
        });
        setNewCompChat((msgs) => [
          ...msgs,
          { role: "user", content: message, ts: Date.now() },
          { role: "assistant", content: r.reply, ts: Date.now() },
        ]);
      } catch (e) {
        toast(e instanceof Error ? e.message : "发送失败", "error");
      } finally {
        setBusy(false);
      }
    })();
  }

  if (error) {
    return (
      <div className="p-6 pt-16 text-center">
        <p className="text-sm text-rose-600">{error}</p>
        <a href="#/" className="mt-4 inline-block text-sm text-indigo-600">
          返回首页
        </a>
      </div>
    );
  }

  if (!project || !route) {
    return <p className="py-20 text-center text-sm text-slate-400">加载中…</p>;
  }

  const { stats } = route;

  return (
    <div className="flex min-h-full flex-col">
      {/* 顶栏 */}
      <header className="sticky top-0 z-20 bg-slate-900 px-3 pb-4 pt-[max(1rem,env(safe-area-inset-top))] text-white">
        <div className="flex items-center gap-1">
          <a href="#/" aria-label="返回" className="rounded-full p-2 active:bg-white/10">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </a>
          <button onClick={doRename} className="min-w-0 flex-1 text-left">
            <h1 className="truncate text-lg font-semibold">{project.title}</h1>
            <p className="truncate text-xs text-slate-400">{project.direction}</p>
          </button>
          <div className="relative">
            <button
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="更多操作"
              className="rounded-full p-2 text-slate-300 active:bg-white/10"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="12" cy="19" r="1.6" />
              </svg>
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 z-20 mt-1 w-44 overflow-hidden rounded-xl bg-white text-sm text-slate-700 shadow-xl">
                  <button
                    onClick={() => {
                      setImportOpen(true);
                      setMenuOpen(false);
                    }}
                    className="block w-full px-4 py-3 text-left active:bg-slate-100"
                  >
                    📄 从论文导入知识点
                  </button>
                  <button
                    onClick={() => {
                      setCompsOpen(true);
                      setMenuOpen(false);
                    }}
                    className="block w-full px-4 py-3 text-left active:bg-slate-100"
                  >
                    📋 对比记录（{(project.comparisons || []).length}）
                  </button>
                  <button
                    onClick={() => {
                      exportMarkdown(project);
                      setMenuOpen(false);
                    }}
                    className="block w-full px-4 py-3 text-left active:bg-slate-100"
                  >
                    📤 导出 Markdown
                  </button>
                  <button
                    onClick={regenerate}
                    disabled={generating}
                    className="block w-full px-4 py-3 text-left active:bg-slate-100 disabled:opacity-50"
                  >
                    🔄 AI 重新生成
                  </button>
                  <button
                    onClick={doDeleteProject}
                    className="block w-full px-4 py-3 text-left text-rose-600 active:bg-rose-50"
                  >
                    🗑 删除计划
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* 进度 */}
        <div className="mt-3 px-1">
          <div className="flex items-center justify-between text-xs text-slate-300">
            <span>
              已掌握 {stats.mastered}/{stats.total}
              {stats.partial > 0 && ` · 待复习 ${stats.partial}`}
            </span>
            <span>剩余约 {stats.remainingHours} 小时</span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-emerald-400 transition-all"
              style={{ width: `${stats.progressPct}%` }}
            />
          </div>
        </div>
      </header>

      {generating && (
        <div className="flex items-center justify-center gap-3 bg-indigo-50 py-3 text-xs text-indigo-700">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-300 border-t-indigo-600" />
          AI 正在重新生成知识清单…
        </div>
      )}

      {/* 摘要 */}
      {project.summary && (
        <div className="mx-4 mt-4 rounded-2xl bg-indigo-50/70 p-4 text-xs leading-relaxed text-indigo-900">
          <span className="mr-1 font-semibold">AI 概览</span>
          {project.summary}
        </div>
      )}

      {/* 空状态 */}
      {project.nodes.length === 0 && (
        <div className="mt-10 px-8 text-center">
          <div className="text-4xl">✨</div>
          <p className="mt-3 text-sm text-slate-500">知识清单尚未生成</p>
          <button
            onClick={regenerate}
            className="mt-4 rounded-full bg-indigo-600 px-6 py-2.5 text-sm font-medium text-white active:bg-indigo-700"
          >
            立即生成
          </button>
        </div>
      )}

      {/* Tab 切换 */}
      {project.nodes.length > 0 && (
        <>
          <div className="sticky top-[104px] z-10 mt-4 bg-slate-50/95 px-4 py-2 backdrop-blur">
            <div className="flex rounded-xl bg-slate-200/60 p-1">
              {(
                [
                  ["route", `路线`],
                  ["graph", "图谱"],
                  ["all", `全部（${project.nodes.length}）`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setTab(key)}
                  className={`flex-1 rounded-lg py-2 text-xs font-medium transition-colors ${
                    tab === key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <main className="flex-1 space-y-6 px-4 pb-24 pt-2">
            {tab === "route" && (
              <>
                {route.warnings.map((w, i) => (
                  <div
                    key={i}
                    className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-700"
                  >
                    ⚠️ {w}
                  </div>
                ))}
                {route.stages.length === 0 ? (
                  <div className="mt-12 rounded-2xl bg-white p-8 text-center shadow-sm">
                    <div className="text-4xl">🎉</div>
                    <p className="mt-3 text-sm font-medium">全部知识点都已掌握！</p>
                    <p className="mt-1 text-xs text-slate-400">
                      可以在「AI 重新生成」中规划更进阶的内容
                    </p>
                  </div>
                ) : (
                  route.stages.map((stage) => (
                    <section key={stage.index}>
                      <div className="mb-2 flex items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                          {stage.index}
                        </span>
                        <h3 className="text-sm font-bold">阶段 {stage.index}</h3>
                        <span className="text-xs text-slate-400">
                          {stage.nodes.length} 项 · 约{" "}
                          {stage.nodes.reduce((s, n) => s + n.estHours, 0)}h
                        </span>
                      </div>
                      <div className="space-y-2.5">
                        {stage.nodes.map((n) => (
                          <NodeCard
                            key={n.id}
                            node={n}
                            busy={busy}
                            onOpen={() => setSheetNodeId(n.id)}
                            onMasteryChange={(m: Mastery) =>
                              run(() => setNodeMastery(id, n.id, m))
                            }
                          />
                        ))}
                      </div>
                    </section>
                  ))
                )}
              </>
            )}

            {tab === "graph" && (
              <KnowledgeGraph
                nodes={project.nodes}
                onOpen={(n) => setSheetNodeId(n.id)}
              />
            )}

            {tab === "all" && (
              <>
                <button
                  onClick={() => {
                    setCompareMode((v) => !v);
                    setSelectedIds([]);
                  }}
                  className={`w-full rounded-xl border py-2.5 text-xs font-medium ${
                    compareMode
                      ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                      : "border-slate-300 bg-white text-slate-600"
                  }`}
                >
                  {compareMode ? "✓ 对比选择中（勾选 2~4 个知识点）· 点击退出" : "⚖️ 选择知识点进行异同对比"}
                </button>
                {(["core", "recommended", "extension"] as const).map((imp) => {
                  const group = project.nodes.filter((n) => n.importance === imp);
                  if (!group.length) return null;
                  return (
                    <section key={imp}>
                      <div className="mb-2 flex items-center gap-2">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${IMPORTANCE_CLS[imp]}`}
                        >
                          {importanceLabel(imp)}
                        </span>
                        <span className="text-xs text-slate-400">{group.length} 项</span>
                      </div>
                      <div className="space-y-2.5">
                        {compareMode
                          ? group.map((n) => {
                              const checked = selectedIds.includes(n.id);
                              return (
                                <button
                                  key={n.id}
                                  onClick={() =>
                                    setSelectedIds((ids) =>
                                      checked
                                        ? ids.filter((x) => x !== n.id)
                                        : ids.length >= 4
                                          ? ids
                                          : [...ids, n.id]
                                    )
                                  }
                                  className={`flex w-full items-center gap-3 rounded-2xl p-3.5 text-left shadow-sm ${
                                    checked ? "bg-indigo-50 ring-1 ring-indigo-400" : "bg-white"
                                  }`}
                                >
                                  <span
                                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold ${
                                      checked
                                        ? "border-indigo-600 bg-indigo-600 text-white"
                                        : "border-slate-300 bg-white text-transparent"
                                    }`}
                                  >
                                    ✓
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{n.name}</span>
                                  <span className="shrink-0 text-xs text-slate-400">{n.estHours}h</span>
                                </button>
                              );
                            })
                          : group.map((n) => (
                              <NodeCard
                                key={n.id}
                                node={n}
                                busy={busy}
                                onOpen={() => setSheetNodeId(n.id)}
                                onMasteryChange={(m: Mastery) =>
                                  run(() => setNodeMastery(id, n.id, m))
                                }
                              />
                            ))}
                      </div>
                    </section>
                  );
                })}
              </>
            )}
          </main>
        </>
      )}

      {/* 节点详情抽屉 */}
      {sheetNode && (
        <NodeSheet
          node={sheetNode}
          allNodes={project.nodes}
          busy={busy}
          onClose={() => setSheetNodeId(null)}
          onMasteryChange={(m) => run(() => setNodeMastery(id, sheetNode.id, m))}
          onJumpNode={(n) => setSheetNodeId(n.id)}
          onExpand={() => {
            if (
              window.confirm(
                `在「${sheetNode.name}」之前安排子知识点？现有前置关系和学习记录会保留。`
              )
            ) {
              void run(() => expandNode(id, sheetNode.id), "已细化");
            }
          }}
          onMoreResources={() => run(() => recommendResources(id, sheetNode.id), "资料已追加")}
          onLiterature={() => {
            setLitNodeId(sheetNode.id);
            setSheetNodeId(null);
          }}
          onAddRefNode={handleAddRefNode}
          onGenerateStudy={handleGenerateStudy}
          onSendChat={handleNodeChat}
          onDelete={() => {
            if (window.confirm(`删除知识点「${sheetNode.name}」？`)) {
              run(() => deleteNode(id, sheetNode.id), "已删除").then(() =>
                setSheetNodeId(null)
              );
            }
          }}
        />
      )}

      {/* 文献检索面板 */}
      {litNode && (
        <LiteraturePanel
          node={litNode}
          project={project}
          savedTitles={(litNode.resources || []).map((r) => r.title)}
          busy={busy}
          onClose={() => setLitNodeId(null)}
          onSave={(item: LiteratureItem) =>
            run(() =>
              addResource(id, litNode.id, {
                title: item.title,
                type: "paper",
                note: [
                  item.why,
                  item.authors[0] ? `${item.authors[0]} 等` : "",
                  item.year ? String(item.year) : "",
                  item.citations !== undefined ? `被引 ${item.citations}` : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
                url: item.landingUrl,
                pdfUrl: item.pdfUrl,
              })
            )
          }
        />
      )}
      {/* 对比模式浮条 */}
      {compareMode && selectedIds.length >= 2 && (
        <div className="safe-bottom fixed inset-x-0 bottom-0 z-30 mx-auto max-w-2xl px-4 pb-5">
          <div className="flex items-center gap-2 rounded-2xl bg-slate-900 p-3 shadow-xl">
            <span className="min-w-0 flex-1 truncate px-1 text-xs text-slate-300">
              已选 {selectedIds.length}/4
            </span>
            <button
              onClick={() => setSelectedIds([])}
              className="rounded-xl px-3 py-2.5 text-xs text-slate-300 active:bg-white/10"
            >
              重选
            </button>
            <button
              onClick={handleCompare}
              disabled={busy}
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white active:bg-indigo-700 disabled:bg-slate-600"
            >
              {busy ? "对比中…" : "⚖️ AI 对比"}
            </button>
          </div>
        </div>
      )}

      {/* 论文导入对话框 */}
      {importOpen && (
        <PaperImportDialog
          direction={project.direction}
          isMock={isMock}
          onClose={() => setImportOpen(false)}
          onAnalyze={handleAnalyze}
        />
      )}

      {/* 新对比结果 */}
      {comparison && (
        <ComparisonSheet
          nodeNames={comparison.nodeNames}
          text={comparison.text}
          questions={comparison.questions}
          mode="new"
          busy={busy}
          chat={newCompChat}
          onSendChat={handleNewCompChat}
          onClose={() => setComparison(null)}
          onSave={handleSaveComparison}
          onSetMasteryBoth={(m) => handleComparisonMastery(m, comparison.nodeNames)}
          currentAllMastered={comparison.nodeNames.every(
            (n) => project.nodes.find((x) => x.name === n)?.mastery === "mastered"
          )}
          currentAllPartial={comparison.nodeNames.every(
            (x) =>
              project.nodes.find((n) => n.name === x)?.mastery === "partial" ||
              project.nodes.find((n) => n.name === x)?.mastery === "mastered"
          )}
        />
      )}

      {/* 对比记录列表 */}
      {compsOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <div className="fade-enter absolute inset-0 bg-black/40" onClick={() => setCompsOpen(false)} />
          <div className="sheet-enter relative mx-auto max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white pb-8">
            <div className="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-white/95 px-5 pb-3 pt-4 backdrop-blur">
              <h3 className="text-base font-bold">📋 对比记录</h3>
              <button
                onClick={() => setCompsOpen(false)}
                aria-label="关闭"
                className="rounded-full bg-slate-100 p-2 text-slate-500 active:bg-slate-200"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="space-y-2.5 px-5 pt-4">
              {(project.comparisons || []).length === 0 && (
                <p className="py-10 text-center text-sm text-slate-400">
                  还没有对比记录；在「全部清单」勾选 2~4 个知识点即可生成对比
                </p>
              )}
              {(project.comparisons || []).map((c) => (
                <div key={c.id} className="rounded-2xl bg-slate-50 p-4">
                  <p className="text-sm font-semibold leading-snug">{c.nodeNames.join(" × ")}</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {new Date(c.createdAt).toLocaleString("zh-CN")}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => {
                        setViewComp(c);
                        setCompsOpen(false);
                      }}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white active:bg-indigo-700"
                    >
                      查看
                    </button>
                    <button
                      onClick={() => void run(() => deleteComparison(id, c.id), "已删除")}
                      className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 active:bg-rose-50"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 查看已保存的对比 */}
      {viewComp && (
        <ComparisonSheet
          nodeNames={viewComp.nodeNames}
          text={viewComp.text}
          questions={viewComp.questions}
          mode="view"
          busy={busy}
          chat={viewComp.chat}
          onSendChat={(m) => handleComparisonChat(viewComp.id, m)}
          onClose={() => setViewComp(null)}
          onDelete={() => {
            const cid = viewComp.id;
            void run(() => deleteComparison(id, cid), "已删除").then(() => setViewComp(null));
          }}
          onSetMasteryBoth={(m) => handleComparisonMastery(m, viewComp.nodeNames)}
          currentAllMastered={viewComp.nodeNames.every(
            (n) => project.nodes.find((x) => x.name === n)?.mastery === "mastered"
          )}
          currentAllPartial={viewComp.nodeNames.every(
            (x) =>
              project.nodes.find((n) => n.name === x)?.mastery === "partial" ||
              project.nodes.find((n) => n.name === x)?.mastery === "mastered"
          )}
        />
      )}
    </div>
  );
}
