// 本地模式：数据存浏览器 localStorage，AI 由浏览器直连（无需任何服务器）
import type { Backend, KeyLockState, TestResult } from "./types";
import type {
  AISettings,
  CompareResult,
  KnowledgeNode,
  Mastery,
  Project,
  ProjectSummary,
  SettingsView,
} from "../types";
import {
  expandNodeAI,
  generateTreeAI,
  generatePaperPlanAI,
  recommendResourcesAI,
  testConnectionAI,
  analyzePaperAI,
  compareNodesAI,
  generateStudyCardAI,
  nodeChatAI,
  reviewKnowledgeAI,
  compareChatAI,
} from "../../shared/ai-client";
import { mergePaperAnalysis } from "../../shared/merge";
import { mergeKnowledgeSelection } from "../../shared/knowledge-inventory";
import { addRefinement, appendResources, markProjectUpdated, mergeGeneratedTree } from "../../shared/project-updates";
import { smartLiterature as smartLiteratureAI } from "../../shared/lit-recommend";
import { encryptWithPin, decryptWithPin } from "../crypto";

const LS_SETTINGS = "knowself:settings";
const LS_PROJECTS = "knowself:projects";
const SS_KEY_SKIP = "knowself:keySkip";

interface LocalSettings {
  baseUrl: string;
  model: string;
  useMock: boolean;
  /** 加密保存的 API Key（PIN 加密，格式 salt.iv.ct） */
  keyEnc?: string;
  /** 旧版本的明文 Key（兼容读取，重新保存后升级为加密） */
  apiKey?: string;
}

/** 解锁后的 Key 只保存在内存中，页面关闭即消失 */
let memKey: string | null = null;

function loadSettingsRaw(): LocalSettings {
  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) return { useMock: false, ...JSON.parse(raw) };
  } catch {
    /* 损坏则重置 */
  }
  return { baseUrl: "", model: "", useMock: false };
}

function saveSettingsRaw(s: LocalSettings) {
  localStorage.setItem(LS_SETTINGS, JSON.stringify(s));
}

/** 当前 Key 的锁定状态 */
export function keyLockState(): KeyLockState {
  const s = loadSettingsRaw();
  if (s.keyEnc) {
    if (memKey) return "unlocked";
    return sessionStorage.getItem(SS_KEY_SKIP) ? "none" : "locked";
  }
  if (s.apiKey) return "unlocked"; // 旧版明文，兼容可用
  return "none";
}

/** 用 PIN 解锁已加密保存的 Key（解密结果仅存内存） */
export async function unlockKey(pin: string): Promise<void> {
  const s = loadSettingsRaw();
  if (!s.keyEnc) throw new Error("未设置加密保存的 Key");
  memKey = await decryptWithPin(pin, s.keyEnc);
  sessionStorage.removeItem(SS_KEY_SKIP);
}

/** 本会话跳过解锁（进入 Mock 模式） */
export function skipUnlock(): void {
  sessionStorage.setItem(SS_KEY_SKIP, "1");
}

function currentKey(): string {
  const s = loadSettingsRaw();
  return memKey ?? s.apiKey ?? "";
}

function toView(s: LocalSettings): SettingsView {
  const hasKey = Boolean(s.keyEnc || s.apiKey || memKey);
  const legacyPlainKey = Boolean(s.apiKey && !s.keyEnc);
  const locked = keyLockState() === "locked";
  return {
    baseUrl: s.baseUrl,
    model: s.model,
    useMock: s.useMock,
    hasKey,
    legacyPlainKey,
    isMock: s.useMock || !s.baseUrl || !hasKey || locked,
  };
}

function loadAllProjects(): Record<string, Project> {
  try {
    const raw = localStorage.getItem(LS_PROJECTS);
    if (raw) return JSON.parse(raw);
  } catch {
    /* 损坏则重置 */
  }
  return {};
}

function saveAllProjects(all: Record<string, Project>) {
  localStorage.setItem(LS_PROJECTS, JSON.stringify(all));
}

function loadProject(id: string): Project {
  const p = loadAllProjects()[id];
  if (!p) throw new Error("项目不存在");
  return p;
}

function putProject(p: Project): Project {
  const all = loadAllProjects();
  all[p.id] = p;
  saveAllProjects(all);
  return p;
}

function writeProjects<T>(write: () => T): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(LS_PROJECTS, write) : Promise.resolve().then(write);
}

function commitProject(id: string, update: (project: Project) => void): Promise<Project> {
  return writeProjects(() => {
    const project = loadProject(id);
    update(project);
    markProjectUpdated(project);
    return putProject(project);
  });
}

function findNode(project: Project, id: string): KnowledgeNode {
  const node = project.nodes.find((n) => n.id === id);
  if (!node) throw new Error("节点不存在");
  return node;
}

function findComparison(project: Project, id: string) {
  const comparison = project.comparisons?.find((c) => c.id === id);
  if (!comparison) throw new Error("对比记录不存在");
  return comparison;
}

function toSummary(p: Project): ProjectSummary {
  const nodes = p.nodes || [];
  return {
    id: p.id,
    title: p.title || p.direction || "未命名项目",
    direction: p.direction || "",
    createdAt: p.createdAt || 0,
    total: nodes.length,
    mastered: nodes.filter((n) => n.mastery === "mastered").length,
    partial: nodes.filter((n) => n.mastery === "partial").length,
    remainingHours: nodes
      .filter((n) => n.mastery !== "mastered")
      .reduce((s, n) => s + (Number(n.estHours) || 0), 0),
  };
}

function settingsWith(patch?: Partial<AISettings>): { settings: AISettings; useMock: boolean } {
  const s = loadSettingsRaw();
  const settings: AISettings = {
    baseUrl: patch?.baseUrl !== undefined ? patch.baseUrl : s.baseUrl,
    apiKey: patch?.apiKey !== undefined ? patch.apiKey : currentKey(),
    model: patch?.model !== undefined ? patch.model : s.model,
  };
  return { settings, useMock: s.useMock };
}

function newId(): string {
  return crypto.randomUUID();
}

export const localBackend: Backend = {
  mode: "local",

  keyLockState,

  unlockKey,

  skipUnlock,

  async fetchSettings() {
    return toView(loadSettingsRaw());
  },

  async saveSettings(patch) {
    const s = loadSettingsRaw();
    if (typeof patch.baseUrl === "string") s.baseUrl = patch.baseUrl.trim();
    if (typeof patch.model === "string") s.model = patch.model.trim();
    if (typeof patch.useMock === "boolean") s.useMock = patch.useMock;
    if (typeof patch.apiKey === "string") {
      const k = patch.apiKey.trim();
      if (k === "") {
        // 空 = 清除
        delete s.keyEnc;
        delete s.apiKey;
        memKey = null;
        sessionStorage.removeItem(SS_KEY_SKIP);
      } else if (typeof patch.pin === "string" && patch.pin.length >= 4) {
        // 加密保存（本地模式）
        s.keyEnc = await encryptWithPin(patch.pin, k);
        delete s.apiKey;
        memKey = k;
        sessionStorage.removeItem(SS_KEY_SKIP);
      } else {
        // 无 PIN：明文保存（服务器模式习惯 / 兜底）
        s.apiKey = k;
        delete s.keyEnc;
        memKey = k;
      }
    }
    saveSettingsRaw(s);
    return toView(s);
  },

  async testConnection(patch) {
    const { settings, useMock } = settingsWith(patch);
    return testConnectionAI(settings, useMock) as Promise<TestResult>;
  },

  async fetchProjects() {
    return Object.values(loadAllProjects())
      .map(toSummary)
      .sort((a, b) => b.createdAt - a.createdAt);
  },

  async fetchProject(id) {
    return loadProject(id);
  },

  async reviewKnowledge(id, input) {
    const project = loadProject(id);
    const { settings, useMock } = settingsWith();
    return reviewKnowledgeAI(settings, useMock, project, input);
  },

  async saveKnowledge(id, input) {
    return writeProjects(() => {
      const project = loadProject(id);
      const result = mergeKnowledgeSelection(project, input);
      if (result.count) {
        markProjectUpdated(project);
        putProject(project);
      }
      return { project, ...result };
    });
  },

  async createProject(input) {
    const now = Date.now();
    const project: Project = {
      id: newId(),
      title: input.direction.trim().slice(0, 40),
      direction: input.direction.trim(),
      background: (input.background || "").trim(),
      goal: (input.goal || "").trim(),
      summary: "",
      nodes: [],
      paper: input.paper,
      createdAt: now,
      updatedAt: now,
    };
    return writeProjects(() => putProject(project));
  },

  async generateTree(id) {
    const project = loadProject(id);
    const { settings, useMock } = settingsWith();
    const tree = project.paper
      ? await generatePaperPlanAI(settings, useMock, {
          meta: project.paper,
          direction: project.direction,
          background: project.background,
          goal: project.goal,
        })
      : await generateTreeAI(settings, useMock, {
          direction: project.direction,
          background: project.background,
          goal: project.goal,
        });
    return commitProject(id, (latest) => mergeGeneratedTree(latest, project, tree));
  },

  async renameProject(id, title) {
    return commitProject(id, (project) => {
      project.title = title.trim().slice(0, 60);
    });
  },

  async deleteProject(id) {
    return writeProjects(() => {
      const all = loadAllProjects();
      delete all[id];
      saveAllProjects(all);
      return null;
    });
  },

  async setNodeMastery(pid, nid, mastery) {
    if (!["unknown", "partial", "mastered"].includes(mastery)) {
      throw new Error("非法的掌握状态");
    }
    return commitProject(pid, (project) => {
      findNode(project, nid).mastery = mastery as Mastery;
    });
  },

  async addNode(pid, input) {
    if (!input.name || !input.name.trim()) throw new Error("请填写知识点名称");
    const node: KnowledgeNode = {
      id: newId(),
      name: input.name.trim().slice(0, 80),
      description: (input.description || "").trim(),
      importance: (["core", "recommended", "extension"].includes(input.importance || "")
        ? input.importance
        : "recommended") as KnowledgeNode["importance"],
      kind: (["concept", "model", "formula", "paper", "tool"].includes(input.kind || "")
        ? input.kind
        : undefined) as KnowledgeNode["kind"] | undefined,
      fromPaper: input.fromPaper,
      prereqs: [],
      estHours: Math.max(0, Math.round(Number(input.estHours)) || 5),
      resources: [],
      mastery: "unknown",
    };
    return commitProject(pid, (project) => { project.nodes.push(node); });
  },

  async deleteNode(pid, nid) {
    return commitProject(pid, (project) => {
      findNode(project, nid);
      project.nodes = project.nodes.filter((n) => n.id !== nid);
    });
  },

  async expandNode(pid, nid) {
    const project = loadProject(pid);
    const node = findNode(project, nid);
    if (node.expanded) return project;
    const { settings, useMock } = settingsWith();
    const { children } = await expandNodeAI(settings, useMock, node, project);
    return commitProject(pid, (latest) => addRefinement(latest, findNode(latest, nid), children));
  },

  async recommendResources(pid, nid) {
    const project = loadProject(pid);
    const node = findNode(project, nid);
    const { settings, useMock } = settingsWith();
    const { resources } = await recommendResourcesAI(settings, useMock, node, project);
    return commitProject(pid, (latest) => appendResources(findNode(latest, nid), resources));
  },

  async addResource(pid, nid, resource) {
    if (!resource || !resource.title?.trim()) throw new Error("资料标题为空");
    return commitProject(pid, (project) =>
      appendResources(findNode(project, nid), [{ ...resource, title: resource.title.trim() }])
    );
  },

  async analyzePaper(pid, input) {
    const project = loadProject(pid);
    const { settings, useMock } = settingsWith();
    const analysis = await analyzePaperAI(settings, useMock, {
      meta: input.meta,
      direction: input.direction || project.direction,
      extraText: input.extraText,
    });
    return writeProjects(() => {
      const latest = loadProject(pid);
      const { addedCount, skipped } = mergePaperAnalysis(latest, analysis, input.meta);
      markProjectUpdated(latest);
      return { project: putProject(latest), addedCount, skipped };
    });
  },

  async compareNodes(pid, nodeIds) {
    const project = loadProject(pid);
    const nodes = nodeIds
      .map((id) => project.nodes.find((n) => n.id === id))
      .filter((n): n is KnowledgeNode => Boolean(n));
    const { settings, useMock } = settingsWith();
    return compareNodesAI(settings, useMock, nodes) as Promise<CompareResult>;
  },

  async smartLiterature(pid, nid, query) {
    const project = loadProject(pid);
    const node = findNode(project, nid);
    const { settings, useMock } = settingsWith();
    return smartLiteratureAI(settings, useMock, { node, project, query });
  },

  async chatWithNode(pid, nid, message) {
    const project = loadProject(pid);
    const node = findNode(project, nid);
    const msg = message.trim();
    if (!msg) throw new Error("消息不能为空");
    const { settings, useMock } = settingsWith();
    const history = (node.chat || []).slice(-10);
    const reply = await nodeChatAI(settings, useMock, { node, project, history, message: msg });
    const updated = await commitProject(pid, (latest) => {
      const target = findNode(latest, nid);
      target.chat = [
        ...(target.chat || []),
        { role: "user" as const, content: msg, ts: Date.now() },
        { role: "assistant" as const, content: reply, ts: Date.now() },
      ].slice(-40);
    });
    return { project: updated, reply };
  },

  async chatWithComparison(pid, cid, message) {
    const project = loadProject(pid);
    const comp = findComparison(project, cid);
    const msg = message.trim();
    if (!msg) throw new Error("消息不能为空");
    const { settings, useMock } = settingsWith();
    const history = (comp.chat || []).slice(-10);
    const reply = await compareChatAI(settings, useMock, {
      nodeNames: comp.nodeNames,
      compareText: comp.text,
      history,
      message: msg,
    });
    const updated = await commitProject(pid, (latest) => {
      const target = findComparison(latest, cid);
      target.chat = [
        ...(target.chat || []),
        { role: "user" as const, content: msg, ts: Date.now() },
        { role: "assistant" as const, content: reply, ts: Date.now() },
      ].slice(-40);
    });
    return { project: updated, reply };
  },

  async chatCompareEphemeral(_pid, input) {
    const { settings, useMock } = settingsWith();
    const reply = await compareChatAI(settings, useMock, {
      nodeNames: input.nodeNames,
      compareText: input.compareText,
      history: input.history,
      message: input.message,
    });
    return { reply };
  },

  async generateStudyCard(pid, nid) {
    const project = loadProject(pid);
    const node = findNode(project, nid);
    const { settings, useMock } = settingsWith();
    const card = await generateStudyCardAI(settings, useMock, node, project);
    return commitProject(pid, (latest) => {
      const target = findNode(latest, nid);
      if (!target.study || target.study.generatedAt <= card.generatedAt) target.study = card;
    });
  },

  async saveComparison(pid, input) {
    const comparison = {
      id: crypto.randomUUID(),
      nodeNames: input.nodeNames,
      text: input.text,
      questions: input.questions,
      chat: input.chat,
      createdAt: Date.now(),
    };
    return commitProject(pid, (project) => {
      (project.comparisons ??= []).unshift(comparison);
    });
  },

  async deleteComparison(pid, cid) {
    return commitProject(pid, (project) => {
      project.comparisons = (project.comparisons || []).filter((c) => c.id !== cid);
    });
  },

  async exportAll() {
    return JSON.stringify(
      {
        version: 1,
        mode: "local",
        exportedAt: new Date().toISOString(),
        settings: (() => {
          const s = loadSettingsRaw();
          // 备份不含 API Key，避免明文泄露
          return { baseUrl: s.baseUrl, model: s.model, useMock: s.useMock };
        })(),
        projects: Object.values(loadAllProjects()),
      },
      null,
      2
    );
  },

  async importAll(jsonText) {
    const parsed = JSON.parse(jsonText) as {
      projects?: Project[];
      settings?: { baseUrl?: string; model?: string; useMock?: boolean };
    };
    const projects = Array.isArray(parsed.projects) ? parsed.projects : [];
    if (!projects.length) throw new Error("备份文件中没有项目数据");
    for (const p of projects) {
      if (!p || typeof p.id !== "string" || !Array.isArray(p.nodes)) {
        throw new Error("备份文件格式不正确");
      }
    }
    const all: Record<string, Project> = {};
    for (const p of projects) all[p.id] = p;
    await writeProjects(() => saveAllProjects(all));
    if (parsed.settings) {
      const s = loadSettingsRaw();
      if (typeof parsed.settings.baseUrl === "string") s.baseUrl = parsed.settings.baseUrl;
      if (typeof parsed.settings.model === "string") s.model = parsed.settings.model;
      if (typeof parsed.settings.useMock === "boolean") s.useMock = parsed.settings.useMock;
      saveSettingsRaw(s);
    }
    return projects.length;
  },
};
