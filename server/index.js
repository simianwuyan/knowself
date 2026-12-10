import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getSettings,
  saveSettings,
  listProjects,
  getProject,
  saveProject,
  deleteProject,
  newId,
} from "./store.js";
import {
  generateTree,
  expandNode,
  recommendResources,
  testConnection,
  analyzePaper,
  compareNodes,
  generateStudyCard,
  smartLiterature,
  nodeChat,
  compareChat,
  reviewKnowledge,
} from "./ai.js";
import { mergePaperAnalysis } from "../shared/merge.ts";
import { addRefinement, appendResources, mergeGeneratedTree } from "../shared/project-updates.ts";
import { PAPER_ABSTRACT_LIMIT, PAPER_BODY_LIMIT } from "../shared/paper-excerpts.ts";
import { mergeKnowledgeSelection } from "../shared/knowledge-inventory.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, "..", "dist");
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.use(express.json({ limit: "2mb" }));

const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const ok = (res, data) => res.json({ ok: true, data });

function requireLatest(value, message) {
  if (!value) throw Object.assign(new Error(message), { status: 404 });
  return value;
}

// ---------- settings ----------

app.get("/api/settings", (req, res) => {
  const s = getSettings();
  ok(res, {
    baseUrl: s.baseUrl,
    model: s.model,
    useMock: s.useMock,
    hasKey: Boolean(s.apiKey),
    isMock: s.useMock || !s.apiKey || !s.baseUrl,
  });
});

app.put("/api/settings", wrap(async (req, res) => {
  const { baseUrl, apiKey, model, useMock } = req.body || {};
  const patch = {};
  if (typeof baseUrl === "string") patch.baseUrl = baseUrl.trim();
  if (typeof model === "string") patch.model = model.trim();
  if (typeof useMock === "boolean") patch.useMock = useMock;
  // apiKey 为空字符串时表示清除；undefined 表示不修改
  if (typeof apiKey === "string") patch.apiKey = apiKey.trim();
  const next = saveSettings(patch);
  ok(res, {
    baseUrl: next.baseUrl,
    model: next.model,
    useMock: next.useMock,
    hasKey: Boolean(next.apiKey),
    isMock: next.useMock || !next.apiKey || !next.baseUrl,
  });
}));

app.post("/api/settings/test", wrap(async (req, res) => {
  const overrides = {};
  if (typeof req.body?.baseUrl === "string" && req.body.baseUrl.trim())
    overrides.baseUrl = req.body.baseUrl.trim();
  if (typeof req.body?.apiKey === "string" && req.body.apiKey.trim())
    overrides.apiKey = req.body.apiKey.trim();
  if (typeof req.body?.model === "string" && req.body.model.trim())
    overrides.model = req.body.model.trim();
  const result = await testConnection(overrides);
  ok(res, result);
}));

// ---------- projects ----------

app.get("/api/projects", (req, res) => ok(res, listProjects()));

app.post("/api/projects", wrap(async (req, res) => {
  const { direction, background = "", goal = "", paper } = req.body || {};
  if (!direction || !direction.trim()) {
    return res.status(400).json({ error: "请填写科研方向" });
  }
  const now = Date.now();
  const project = {
    id: newId(),
    title: direction.trim().slice(0, 40),
    direction: direction.trim(),
    background: String(background || "").trim(),
    goal: String(goal || "").trim(),
    summary: "",
    nodes: [],
    // 论文精读计划：保存来源论文（generate 时走论文 prompt）
    paper:
      paper && paper.title
        ? {
            title: String(paper.title).slice(0, 300),
            authors: Array.isArray(paper.authors) ? paper.authors.map(String).slice(0, 10) : [],
            year: paper.year,
            venue: paper.venue,
            abstract: typeof paper.abstract === "string" ? paper.abstract.slice(0, PAPER_ABSTRACT_LIMIT) : undefined,
            extraText: typeof paper.extraText === "string" ? paper.extraText.slice(0, PAPER_BODY_LIMIT) : undefined,
            doi: typeof paper.doi === "string" ? paper.doi.slice(0, 500) : undefined,
            arxivId: typeof paper.arxivId === "string" ? paper.arxivId.slice(0, 30) : undefined,
            refs: Array.isArray(paper.refs)
              ? paper.refs
                  .filter((r) => r && typeof r.title === "string")
                  .slice(0, 50)
                  .map((r) => ({ title: String(r.title).slice(0, 300), year: r.year }))
              : [],
            source: paper.source === "text" ? "text" : "openalex",
          }
        : undefined,
    createdAt: now,
    updatedAt: now,
  };
  saveProject(project);
  ok(res, project);
}));

app.get("/api/projects/:id", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  ok(res, project);
}));

app.post("/api/projects/:id/knowledge/review", wrap(async (req, res) => {
  const project = requireLatest(getProject(req.params.id), "项目不存在");
  ok(res, await reviewKnowledge(project, req.body));
}));

app.post("/api/projects/:id/knowledge", wrap(async (req, res) => {
  const project = requireLatest(getProject(req.params.id), "项目不存在");
  const result = mergeKnowledgeSelection(project, req.body);
  if (result.count) saveProject(project);
  ok(res, { project, ...result });
}));

app.patch("/api/projects/:id", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const { title } = req.body || {};
  if (typeof title === "string" && title.trim()) project.title = title.trim().slice(0, 60);
  saveProject(project);
  ok(res, project);
}));

app.delete("/api/projects/:id", wrap(async (req, res) => {
  deleteProject(req.params.id);
  ok(res, null);
}));

// 生成/重新生成知识清单
app.post("/api/projects/:id/generate", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const tree = await generateTree({
    direction: project.direction,
    background: project.background,
    goal: project.goal,
    paper: project.paper,
  });
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  mergeGeneratedTree(latest, project, tree);
  saveProject(latest);
  ok(res, latest);
}));

// 新增节点
app.post("/api/projects/:id/nodes", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const { name, description = "", importance = "recommended", prereqs = [], estHours = 5, kind, fromPaper } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "请填写知识点名称" });
  project.nodes.push({
    id: newId(),
    name: name.trim().slice(0, 80),
    description: String(description || "").trim(),
    importance: ["core", "recommended", "extension"].includes(importance) ? importance : "recommended",
    kind: ["concept", "model", "formula", "paper", "tool"].includes(kind) ? kind : undefined,
    fromPaper: typeof fromPaper === "string" && fromPaper.trim() ? fromPaper.trim() : undefined,
    prereqs: Array.isArray(prereqs) ? prereqs.filter((p) => typeof p === "string") : [],
    estHours: Math.max(0, Math.round(Number(estHours)) || 5),
    resources: [],
    mastery: "unknown",
  });
  saveProject(project);
  ok(res, project);
}));

// 更新节点（掌握状态 / 内容编辑）
app.patch("/api/projects/:id/nodes/:nodeId", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const { mastery, name, description, estHours } = req.body || {};
  if (mastery !== undefined) {
    if (!["unknown", "partial", "mastered"].includes(mastery)) {
      return res.status(400).json({ error: "非法的掌握状态" });
    }
    node.mastery = mastery;
  }
  if (typeof name === "string" && name.trim()) node.name = name.trim().slice(0, 80);
  if (typeof description === "string") node.description = description.trim();
  if (estHours !== undefined) node.estHours = Math.max(0, Math.round(Number(estHours)) || 0);
  saveProject(project);
  ok(res, project);
}));

// 删除节点
app.delete("/api/projects/:id/nodes/:nodeId", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const before = project.nodes.length;
  project.nodes = project.nodes.filter((n) => n.id !== req.params.nodeId);
  if (project.nodes.length === before) return res.status(404).json({ error: "节点不存在" });
  saveProject(project);
  ok(res, project);
}));

// AI 分析论文并合并进项目
app.post("/api/projects/:id/analyze-paper", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const { meta, extraText } = req.body || {};
  if (!meta || !meta.title) return res.status(400).json({ error: "缺少论文题录" });
  const analysis = await analyzePaper({
    meta,
    direction: project.direction,
    extraText: typeof extraText === "string" ? extraText : undefined,
  });
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const outcome = mergePaperAnalysis(latest, analysis, meta);
  saveProject(latest);
  ok(res, { project: latest, addedCount: outcome.addedCount, skipped: outcome.skipped });
}));

// AI 生成知识点学习卡（概括 + 自测题），保存到节点
app.post("/api/projects/:id/nodes/:nodeId/study", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const card = await generateStudyCard(node, project);
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const target = requireLatest(latest.nodes.find((n) => n.id === req.params.nodeId), "节点不存在");
  if (!target.study || target.study.generatedAt <= card.generatedAt) target.study = card;
  saveProject(latest);
  ok(res, latest);
}));

// 智能文献推荐：真实引文网络（前置）+ 关键词检索 → AI「前置/拓展」分类
app.post("/api/projects/:id/smart-literature", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.body?.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const query = typeof req.body?.query === "string" && req.body.query.trim() ? req.body.query.trim() : undefined;
  const result = await smartLiterature(node, project, query);
  ok(res, result);
}));

// 与 AI 讨论知识点（对话存于节点）
app.post("/api/projects/:id/nodes/:nodeId/chat", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const message = String(req.body?.message || "").trim();
  if (!message) return res.status(400).json({ error: "消息不能为空" });
  const history = Array.isArray(node.chat) ? node.chat.slice(-10) : [];
  const reply = await nodeChat(node, project, history, message);
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const target = requireLatest(latest.nodes.find((n) => n.id === req.params.nodeId), "节点不存在");
  target.chat = [
    ...(target.chat || []),
    { role: "user", content: message, ts: Date.now() },
    { role: "assistant", content: reply, ts: Date.now() },
  ].slice(-40);
  saveProject(latest);
  ok(res, { project: latest, reply });
}));

// 与 AI 讨论已保存的对比（对话存于对比记录）
app.post("/api/projects/:id/comparisons/:cid/chat", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const comp = (project.comparisons || []).find((c) => c.id === req.params.cid);
  if (!comp) return res.status(404).json({ error: "对比记录不存在" });
  const message = String(req.body?.message || "").trim();
  if (!message) return res.status(400).json({ error: "消息不能为空" });
  const history = Array.isArray(comp.chat) ? comp.chat.slice(-10) : [];
  const reply = await compareChat(comp.nodeNames, comp.text, history, message);
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const target = requireLatest(latest.comparisons?.find((c) => c.id === req.params.cid), "对比记录不存在");
  target.chat = [
    ...(target.chat || []),
    { role: "user", content: message, ts: Date.now() },
    { role: "assistant", content: reply, ts: Date.now() },
  ].slice(-40);
  saveProject(latest);
  ok(res, { project: latest, reply });
}));

// 未保存对比的临时讨论（不落库）
app.post("/api/projects/:id/compare-chat", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const { nodeNames, compareText, history, message } = req.body || {};
  if (!message || !String(message).trim()) return res.status(400).json({ error: "消息不能为空" });
  const reply = await compareChat(
    Array.isArray(nodeNames) ? nodeNames : [],
    String(compareText || ""),
    Array.isArray(history) ? history.slice(-10) : [],
    String(message)
  );
  ok(res, { reply });
}));

// AI 对比知识点（不落库）
app.post("/api/projects/:id/compare", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const nodeIds = Array.isArray(req.body?.nodeIds) ? req.body.nodeIds : [];
  const nodes = nodeIds
    .map((id) => project.nodes.find((n) => n.id === id))
    .filter(Boolean);
  if (nodes.length < 2) return res.status(400).json({ error: "请选择 2~4 个知识点" });
  const result = await compareNodes(nodes);
  ok(res, result);
}));

// 保存对比记录
app.post("/api/projects/:id/comparisons", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const { nodeNames, text, questions, chat } = req.body || {};
  if (!Array.isArray(nodeNames) || !text) {
    return res.status(400).json({ error: "参数不完整" });
  }
  if (!project.comparisons) project.comparisons = [];
  project.comparisons.unshift({
    id: newId(),
    nodeNames,
    text: String(text),
    questions: Array.isArray(questions)
      ? questions
          .filter((q) => q && typeof q.q === "string" && typeof q.a === "string")
          .slice(0, 5)
          .map((q) => ({ q: String(q.q).slice(0, 300), a: String(q.a).slice(0, 800) }))
      : undefined,
    chat: Array.isArray(chat)
      ? chat
          .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .slice(-40)
          .map((m) => ({ role: m.role, content: m.content.slice(0, 4000), ts: Number(m.ts) || Date.now() }))
      : undefined,
    createdAt: Date.now(),
  });
  saveProject(project);
  ok(res, project);
}));

// 删除对比记录
app.delete("/api/projects/:id/comparisons/:cid", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  project.comparisons = (project.comparisons || []).filter((c) => c.id !== req.params.cid);
  saveProject(project);
  ok(res, project);
}));

// AI 细化节点：原节点保留，子节点排在原节点之前
app.post("/api/projects/:id/nodes/:nodeId/expand", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  if (node.expanded) return ok(res, project);
  const { children } = await expandNode(node, project);
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const target = requireLatest(latest.nodes.find((n) => n.id === req.params.nodeId), "节点不存在");
  addRefinement(latest, target, children);
  saveProject(latest);
  ok(res, latest);
}));

// AI 推荐更多资料：追加到节点
app.post("/api/projects/:id/nodes/:nodeId/resources", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const { resources } = await recommendResources(node, project);
  const latest = requireLatest(getProject(req.params.id), "项目不存在");
  const target = requireLatest(latest.nodes.find((n) => n.id === req.params.nodeId), "节点不存在");
  appendResources(target, resources);
  saveProject(latest);
  ok(res, latest);
}));

// 手动追加一条资料（如收藏的文献）
app.post("/api/projects/:id/nodes/:nodeId/resources/add", wrap(async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: "项目不存在" });
  const node = project.nodes.find((n) => n.id === req.params.nodeId);
  if (!node) return res.status(404).json({ error: "节点不存在" });
  const { title, type = "paper", note = "", url, pdfUrl } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "资料标题为空" });
  appendResources(node, [{
    title: title.trim(),
    type: ["book", "course", "paper", "tutorial"].includes(type) ? type : "paper",
    note: String(note || "").trim(),
    url: typeof url === "string" && url.trim() ? url.trim() : undefined,
    pdfUrl: typeof pdfUrl === "string" && pdfUrl.trim() ? pdfUrl.trim() : undefined,
  }]);
  saveProject(project);
  ok(res, project);
}));

// ---------- 静态托管 & SPA 回退 ----------

app.use(express.static(DIST_DIR));
app.get(/^\/(?!api(\/|$)).*/, (req, res) => {
  const indexFile = path.join(DIST_DIR, "index.html");
  if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
  res
    .status(503)
    .send("前端尚未构建：请先运行 npm run build，或开发模式下访问 http://localhost:5173");
});

// ---------- 错误处理 & 启动 ----------

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.status === 400 || err.status === 404) return res.status(err.status).json({ error: err.message });
  console.error("[API Error]", err.message);
  res.status(500).json({ error: err.message || "服务器内部错误" });
});

function lanAddresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) result.push(iface.address);
    }
  }
  return result;
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`\n✦ KnowSelf 服务已启动`);
  console.log(`  本机访问:   http://localhost:${PORT}`);
  for (const ip of lanAddresses()) {
    console.log(`  手机访问:   http://${ip}:${PORT}  （需与电脑同一局域网）`);
  }
  console.log("");
});
