import { useId, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type {
  KnowledgeReviewRequest, KnowledgeSelection, KnowledgeSuggestion, LearnedKnowledgeItem,
  Mastery,
} from "../../shared/types";
import { KNOWLEDGE_NAME_LIMIT, KNOWLEDGE_NOTES_LIMIT, learnedNodes } from "../../shared/knowledge-inventory";
import { normName } from "../../shared/merge";
import type { KnowledgeNode, Project } from "../types";
import { reviewKnowledge, saveKnowledge } from "../api";
import { useToast } from "../toast";
import KnowledgeGraph from "./KnowledgeGraph";

const FIELD = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus-visible:outline-indigo-600";
const PRIMARY = "rounded-xl bg-indigo-600 px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-50";
const SECONDARY = "rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-50";
const CATEGORY: Record<KnowledgeSuggestion["kind"], string> = {
  foundation: "补基础", deepen: "深化", apply: "应用",
};

function MasteryPicker({ label, existing, value, onChange }: {
  label: string;
  existing: boolean;
  value?: Mastery;
  onChange: (value: Mastery | undefined) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={event => onChange((event.target.value || undefined) as Mastery | undefined)}
      className={FIELD}
    >
      <option value="">{existing ? "保留现有掌握度" : "留待自评"}</option>
      {existing && <option value="unknown">待自评</option>}
      <option value="partial">部分掌握</option>
      <option value="mastered">已掌握</option>
    </select>
  );
}

export default function KnowledgeWorkspace({ active, project, isMock, onProject, onOpen, onRoute }: {
  active: boolean;
  project: Project;
  isMock: boolean;
  onProject: (project: Project) => void;
  onOpen: (node: KnowledgeNode) => void;
  onRoute: () => void;
}) {
  const toast = useToast();
  const elementId = useId();
  const [entry, setEntry] = useState<"manual" | "notes" | null>(null);
  const [manual, setManual] = useState<LearnedKnowledgeItem>({ name: "", prereqs: [] });
  const [notes, setNotes] = useState("");
  const [inventory, setInventory] = useState<LearnedKnowledgeItem[]>([]);
  const [checkedInventory, setCheckedInventory] = useState(new Set<string>());
  const [omittedPrereqs, setOmittedPrereqs] = useState(new Set<string>());
  const [suggestions, setSuggestions] = useState<KnowledgeSuggestion[]>([]);
  const [checkedSuggestions, setCheckedSuggestions] = useState(new Set<string>());
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [working, setWorking] = useState<"inventory" | "expansion" | "save" | null>(null);
  const [added, setAdded] = useState(false);

  const known = useMemo(() => learnedNodes(project), [project]);
  const plannedNames = useMemo(() => new Set(project.nodes.map(node => normName(node.name))), [project.nodes]);
  const visibleSuggestions = useMemo(
    () => suggestions.filter(item => !plannedNames.has(normName(item.name))),
    [suggestions, plannedNames]
  );
  const preview = useMemo(() => showSuggestions ? visibleSuggestions.map((item): KnowledgeNode => ({
    id: `${elementId}-suggestion-${item.name}`,
    name: item.name,
    description: item.reason,
    prereqs: item.related,
    importance: "extension",
    mastery: "unknown",
    estHours: item.estHours,
    resources: [],
  })) : [], [elementId, showSuggestions, visibleSuggestions]);
  const previewIds = useMemo(() => new Set(preview.map(node => node.id)), [preview]);
  const graphNodes = useMemo(() => [...known, ...preview], [known, preview]);

  if (!active) return null;

  const activeEntry = entry ?? (known.length ? null : "manual");
  const savedName = plannedNames.has(normName(manual.name));
  const selectedInventory = inventory.filter(item => checkedInventory.has(item.name));
  const selectedSuggestions = visibleSuggestions.filter(item => checkedSuggestions.has(item.name));

  function toggleSelection(name: string, update: typeof setCheckedInventory) {
    update(current => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function analyze(input: KnowledgeReviewRequest) {
    if (working) return;
    setWorking(input.kind);
    try {
      const result = await reviewKnowledge(project.id, input);
      if (result.kind === "inventory") {
        setInventory(result.items);
        setCheckedInventory(new Set(result.items.map(item => item.name)));
        setOmittedPrereqs(new Set());
        if (!result.items.length) toast("没有找到可核对的已学知识点，可以手动添加。", "info");
      } else {
        setSuggestions(result.items);
        setCheckedSuggestions(new Set());
        if (!result.items.length) toast("暂无可添加的拓展建议，补充已学内容后可以再分析。", "info");
        else requestAnimationFrame(() => document.getElementById(`${elementId}-suggestions`)?.scrollIntoView({ block: "start" }));
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "分析失败，请重试", "error");
    } finally {
      setWorking(null);
    }
  }

  async function commit(input: KnowledgeSelection) {
    if (working) return false;
    setWorking("save");
    try {
      const result = await saveKnowledge(project.id, input);
      onProject(result.project);
      if (input.kind === "inventory") {
        toast(
          `已保存 ${result.count} 个已学知识点${result.skippedCycles ? `，跳过 ${result.skippedCycles} 条循环前置关系` : ""}`,
          "success"
        );
      } else {
        setAdded(result.count > 0);
        toast(result.count ? `已将 ${result.count} 项建议加入路线` : "所选建议已存在或关联的知识点已变更", result.count ? "success" : "info");
      }
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "保存失败，请重试", "error");
      return false;
    } finally {
      setWorking(null);
    }
  }

  async function submitManual(event: FormEvent) {
    event.preventDefault();
    if (!manual.name.trim()) return;
    if (await commit({ kind: "inventory", source: "manual", items: [manual] })) {
      setManual({ name: "", prereqs: [] });
    }
  }

  async function confirmInventory() {
    const items = selectedInventory.map(item => ({
      ...item,
      prereqs: item.prereqs.filter(prereq => !omittedPrereqs.has(JSON.stringify([item.name, prereq]))),
    }));
    if (await commit({ kind: "inventory", source: "notes", items })) {
      setInventory([]);
      setCheckedInventory(new Set());
      setNotes("");
      setEntry(null);
    }
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">已学知识 <span className="text-slate-500">· {known.length} 项</span></h2>
        <button className={PRIMARY} type="button" disabled={!!working || !known.length}
          onClick={() => void analyze({ kind: "expansion" })}>
          {working === "expansion" ? "正在分析…" : "AI 分析拓展"}
        </button>
      </header>

      <section className="rounded-2xl border border-slate-200 bg-white p-3.5">
        <div className="flex flex-wrap gap-2">
          <button className={SECONDARY} type="button" aria-expanded={activeEntry === "manual"} disabled={!!working}
            onClick={() => setEntry(activeEntry === "manual" ? null : "manual")}>手动添加</button>
          <button className={SECONDARY} type="button" aria-expanded={activeEntry === "notes"} disabled={!!working}
            onClick={() => setEntry(activeEntry === "notes" ? null : "notes")}>粘贴笔记</button>
        </div>
        {activeEntry === "manual" && (
          <form onSubmit={submitManual} className="mt-3 space-y-2.5">
            <label className="block text-xs font-medium text-slate-600">
              已学知识点
              <input className={`${FIELD} mt-1`} value={manual.name} maxLength={KNOWLEDGE_NAME_LIMIT} required
                disabled={!!working} placeholder="如概率分布、线性回归" list={`${elementId}-known`}
                onChange={event => setManual({ ...manual, name: event.target.value, mastery: undefined })} />
            </label>
            <datalist id={`${elementId}-known`}>{project.nodes.map(node => <option key={node.id} value={node.name} />)}</datalist>
            <fieldset className="grid gap-2 sm:grid-cols-2" disabled={!!working}>
              <MasteryPicker label="手动添加的掌握度" existing={savedName} value={manual.mastery}
                onChange={mastery => setManual({ ...manual, mastery })} />
              {known.length > 0 && (
                <select className={FIELD} aria-label="选择前置知识" value={manual.prereqs[0] || ""}
                  onChange={event => setManual({ ...manual, prereqs: event.target.value ? [event.target.value] : [] })}>
                  <option value="">选择前置知识（可选）</option>
                  {known.filter(node => normName(node.name) !== normName(manual.name)).map(node => (
                    <option key={node.id} value={node.name}>{node.name}</option>
                  ))}
                </select>
              )}
            </fieldset>
            <button className={PRIMARY} type="submit" disabled={!!working || !manual.name.trim()}>保存已学知识</button>
          </form>
        )}
        {activeEntry === "notes" && (
          <div className="mt-3 space-y-2.5">
            <label className="block text-xs font-medium text-slate-600">
              学习笔记或做过的项目
              <textarea className={`${FIELD} mt-1`} rows={3} value={notes} maxLength={KNOWLEDGE_NOTES_LIMIT}
                disabled={!!working} placeholder="如：看过概率分布，做过一个用线性回归预测销量的练习。"
                onChange={event => {
                  setNotes(event.target.value);
                  setInventory([]);
                }} />
            </label>
            <button className={PRIMARY} type="button" disabled={!!working || !notes.trim()}
              onClick={() => void analyze({ kind: "inventory", notes })}>
              {working === "inventory" ? "正在整理…" : "AI 整理已学知识"}
            </button>
            {!!inventory.length && (
              <fieldset className="space-y-2" disabled={!!working}>
                <legend className="mb-2 text-sm font-semibold">确认盘点结果</legend>
                {inventory.map(item => (
                  <div key={item.name} className="space-y-2 rounded-xl bg-slate-50 p-3">
                    <label className="flex items-start gap-2 text-sm font-medium">
                      <input className="mt-1 accent-indigo-600" type="checkbox" checked={checkedInventory.has(item.name)}
                        onChange={() => toggleSelection(item.name, setCheckedInventory)} />
                      <span>{item.name}{item.existingId && <span className="ml-2 text-xs font-normal text-slate-500">沿用已有节点</span>}</span>
                    </label>
                    {item.evidence && <p className="text-xs text-slate-500">笔记片段 · {item.evidence}</p>}
                    {!!item.prereqs.length && (
                      <ul className="space-y-1 text-xs text-slate-600">
                        {item.prereqs.map(prereq => {
                          const relation = JSON.stringify([item.name, prereq]);
                          return (
                            <li key={prereq}>
                              <label className="flex gap-2">
                                <input type="checkbox" className="accent-indigo-600"
                                  checked={!omittedPrereqs.has(relation)} disabled={!checkedInventory.has(item.name)}
                                  onChange={() => toggleSelection(relation, setOmittedPrereqs)} />
                                建议前置 · {prereq}
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <MasteryPicker label={`${item.name}的掌握度`} existing={!!item.existingId} value={item.mastery}
                      onChange={mastery => setInventory(current => current.map(row => row.name === item.name ? { ...row, mastery } : row))} />
                  </div>
                ))}
                <button className={PRIMARY} type="button" disabled={!selectedInventory.length || !!working}
                  onClick={() => void confirmInventory()}>确认保存 {selectedInventory.length} 项</button>
              </fieldset>
            )}
          </div>
        )}
      </section>

      {(!!visibleSuggestions.length || added) && (
        <section id={`${elementId}-suggestions`} className="scroll-mt-36 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">AI 拓展建议{isMock ? "（演示）" : ""}</h3>
            {!!visibleSuggestions.length && (
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" className="accent-indigo-600" checked={showSuggestions}
                  onChange={event => {
                    const checked = event.target.checked;
                    setShowSuggestions(checked);
                    if (checked) requestAnimationFrame(() =>
                      document.getElementById(`${elementId}-graph`)?.scrollIntoView({ block: "start" })
                    );
                  }} />在图谱中预览
              </label>
            )}
          </div>
          {visibleSuggestions.map((item) => (
            <label key={item.name} id={`${elementId}-suggestion-${item.name}`}
              className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <input className="mt-1 accent-indigo-600" type="checkbox" checked={checkedSuggestions.has(item.name)}
                aria-label={`选择${item.name}`} disabled={!!working}
                onChange={() => toggleSelection(item.name, setCheckedSuggestions)} />
              <div className="min-w-0 space-y-1">
                <p className="break-words text-sm font-semibold">{item.name}</p>
                <p className="text-xs font-medium text-indigo-700">{CATEGORY[item.kind]} · 约 {item.estHours} 小时</p>
                <p className="text-xs leading-relaxed text-slate-700">{item.reason}</p>
                {item.description && <p className="text-xs leading-relaxed text-slate-600">{item.description}</p>}
                <p className="text-xs text-slate-500">关联已学 · {item.related.join("、")}</p>
                {!!item.prereqs.length && <p className="text-xs text-slate-500">学习前置 · {item.prereqs.join("、")}</p>}
              </div>
            </label>
          ))}
          <div className="flex flex-wrap gap-2">
            {!!visibleSuggestions.length && (
              <button className={PRIMARY} type="button" disabled={!!working || !selectedSuggestions.length}
                onClick={() => void commit({ kind: "expansion", items: selectedSuggestions })}>
                将 {selectedSuggestions.length} 项加入路线
              </button>
            )}
            {added && <button className={SECONDARY} type="button" onClick={onRoute}>查看学习路线</button>}
          </div>
        </section>
      )}

      {!!known.length && (
        <div id={`${elementId}-graph`} className="scroll-mt-36">
          <KnowledgeGraph nodes={graphNodes} learnedView previewIds={previewIds} onOpen={node => {
            if (!previewIds.has(node.id)) {
              onOpen(node);
              return;
            }
            const card = document.getElementById(node.id);
            card?.scrollIntoView({ block: "center" });
            card?.querySelector("input")?.focus({ preventScroll: true });
          }} />
        </div>
      )}
    </section>
  );
}
