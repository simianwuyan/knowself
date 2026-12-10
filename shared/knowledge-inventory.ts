import { normName } from "./merge.ts";
import type {
  KnowledgeNode, KnowledgeReview, KnowledgeReviewRequest, KnowledgeSelection,
  Project,
} from "./types.ts";

export const KNOWLEDGE_NOTES_LIMIT = 6000;
export const KNOWLEDGE_NAME_LIMIT = 100;

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function names(value: unknown): string[] {
  return Array.isArray(value)
    ? value.slice(0, 16).map(item => text(item, KNOWLEDGE_NAME_LIMIT)).filter(Boolean)
    : [];
}

function byName(nodes: KnowledgeNode[]) {
  const result = new Map<string, KnowledgeNode>();
  for (const node of nodes) {
    const key = normName(node.name);
    if (!result.has(key)) result.set(key, node);
  }
  return result;
}

export function learnedNodes(project: Project) {
  return project.nodes.filter(node => node.learnedFrom || node.mastery === "partial" || node.mastery === "mastered");
}

function inputError(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

export function readKnowledgeReview(value: unknown): KnowledgeReviewRequest {
  const input = value as Partial<KnowledgeReviewRequest> | null;
  if (input?.kind === "expansion") return { kind: "expansion" };
  if (input?.kind === "inventory") {
    const notes = text(input.notes, KNOWLEDGE_NOTES_LIMIT);
    if (notes) return { kind: "inventory", notes };
    inputError("请先填写已学内容或学习笔记");
  }
  return inputError("未知的知识盘点操作");
}

export function normalizeKnowledgeReview(
  project: Project,
  kind: KnowledgeReviewRequest["kind"],
  input: unknown,
  notes = ""
): KnowledgeReview {
  const raw = Array.isArray(input) ? input as Record<string, unknown>[] : [];
  const existing = byName(project.nodes);
  const confirmed = byName(learnedNodes(project));
  const seen = new Set<string>();
  if (kind === "expansion") {
    const items: Extract<KnowledgeReview, { kind: "expansion" }>["items"] = [];
    for (const item of raw.slice(0, 16)) {
      const name = text(item?.name, KNOWLEDGE_NAME_LIMIT);
      const key = normName(name);
      if (!key || seen.has(key) || existing.has(key)) continue;
      const related = [...new Set(names(item.related).map(label => confirmed.get(normName(label))?.name))].filter(
        (label): label is string => Boolean(label)
      );
      const reason = text(item.reason, 400);
      if (!related.length || !reason) continue;
      const hours = typeof item.estHours === "number" && Number.isFinite(item.estHours) ? item.estHours : 1;
      seen.add(key);
      items.push({
        name, reason, related,
        description: text(item.description, 400),
        kind: item.kind === "foundation" || item.kind === "apply" ? item.kind : "deepen",
        prereqs: names(item.prereqs).flatMap(label => {
          const match = confirmed.get(normName(label));
          return match ? [match.name] : [];
        }),
        estHours: Math.max(0.5, Math.min(12, Math.round(hours * 2) / 2)),
      });
      if (items.length === 5) break;
    }
    return { kind, items };
  }

  const items: Extract<KnowledgeReview, { kind: "inventory" }>["items"] = [];
  const aliases = new Map<string, string>();
  const normalizedNotes = notes.replace(/\s+/g, " ");
  for (const item of raw.slice(0, 24)) {
    const label = text(item?.name, KNOWLEDGE_NAME_LIMIT);
    const evidence = text(item?.evidence, 240).replace(/\s+/g, " ");
    if (!label || !evidence || !normalizedNotes.includes(evidence)) continue;
    const match = existing.get(normName(label)) ?? existing.get(normName(text(item.existingName, KNOWLEDGE_NAME_LIMIT)));
    const name = match?.name ?? label;
    const key = normName(name);
    aliases.set(normName(label), name);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ name, evidence, description: text(item.description, 400), prereqs: names(item.prereqs), existingId: match?.id });
  }
  for (const item of items) {
    item.prereqs = [...new Set(item.prereqs.flatMap(label => {
      const match = aliases.get(normName(label)) ?? confirmed.get(normName(label))?.name;
      return match && normName(match) !== normName(item.name) ? [match] : [];
    }))];
  }
  return { kind, items };
}

function hasPrerequisite(node: KnowledgeNode, target: KnowledgeNode, known: Map<string, KnowledgeNode>) {
  const visited = new Set<string>();
  const stack = [node];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.id === target.id) return true;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    for (const prereq of current.prereqs || []) {
      const match = known.get(normName(prereq));
      if (match) stack.push(match);
    }
  }
  return false;
}

export function mergeKnowledgeSelection(project: Project, value: unknown) {
  const input = value as KnowledgeSelection | null;
  if (!input || (input.kind !== "inventory" && input.kind !== "expansion") || !Array.isArray(input.items)) {
    return inputError("请选择要保存的知识点");
  }
  if (!input.items.length || input.items.length > (input.kind === "inventory" ? 24 : 5)) {
    return inputError("知识点数量超出可保存范围");
  }
  const known = byName(project.nodes);
  const existingById = new Map(project.nodes.map(node => [node.id, node]));
  const targets = new Map<KnowledgeNode, string[]>();
  if (input.kind === "inventory") {
    const source = input.source === "notes" ? "notes" : "manual";
    for (const item of input.items) {
      if (item?.existingId && !existingById.has(item.existingId)) {
        return inputError("原知识点已移除，请重新整理后再确认");
      }
      if (!text(item?.name, KNOWLEDGE_NAME_LIMIT)) return inputError("请填写知识点名称");
    }
    for (const item of input.items) {
      const name = text(item.name, KNOWLEDGE_NAME_LIMIT);
      const key = normName(name);
      let node = item.existingId ? existingById.get(item.existingId) : known.get(key);
      if (!node) {
        node = {
          id: crypto.randomUUID(), name, description: text(item.description, 400),
          kind: "concept", importance: "recommended", prereqs: [], resources: [],
          mastery: "unknown", estHours: 1,
        };
        project.nodes.push(node);
        known.set(key, node);
      }
      node.learnedFrom ??= source;
      if (item.mastery === "unknown" || item.mastery === "partial" || item.mastery === "mastered") {
        node.mastery = item.mastery;
      }
      targets.set(node, names(item.prereqs));
    }
  } else {
    const review = normalizeKnowledgeReview(project, "expansion", input.items);
    if (review.kind === "expansion") {
      for (const suggestion of review.items) {
        const node: KnowledgeNode = {
          id: crypto.randomUUID(), name: suggestion.name,
          description: [suggestion.description, `建议理由：${suggestion.reason}`].filter(Boolean).join("\n"),
          kind: "concept", importance: suggestion.kind === "foundation" ? "core" : "recommended",
          prereqs: [], resources: [], mastery: "unknown", estHours: suggestion.estHours,
        };
        project.nodes.push(node);
        known.set(normName(node.name), node);
        targets.set(node, suggestion.prereqs);
      }
    }
  }
  const learned = byName(learnedNodes(project));
  let skippedCycles = 0;
  for (const [node, prereqs] of targets) {
    const existing = new Set((node.prereqs || []).map(normName));
    for (const name of prereqs) {
      const prereq = learned.get(normName(name));
      if (!prereq || prereq.id === node.id || existing.has(normName(prereq.name))) continue;
      if (hasPrerequisite(prereq, node, known)) {
        skippedCycles++;
      } else {
        (node.prereqs ??= []).push(prereq.name);
        existing.add(normName(prereq.name));
      }
    }
  }
  return { count: targets.size, skippedCycles };
}
