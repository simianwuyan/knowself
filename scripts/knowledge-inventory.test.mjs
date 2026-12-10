import assert from "node:assert/strict";
import test from "node:test";
import { reviewKnowledgeAI } from "../shared/ai-client.ts";
import { learnedNodes, mergeKnowledgeSelection, normalizeKnowledgeReview } from "../shared/knowledge-inventory.ts";
import { computeRoute } from "../src/route.ts";

const node = (id, name, mastery = "unknown", prereqs = []) => ({
  id, name, mastery, prereqs, resources: [], description: "", importance: "recommended", estHours: 1,
});

test("confirmed notes merge into existing nodes, preserve mastery, and omit unselected dependencies", () => {
  const existing = { ...node("old", "线性回归", "mastered"), resources: [{ title: "Saved reference" }] };
  const project = { nodes: [existing] };
  const text = "做过线性回归练习；看过模型评估和最小二乘。";
  const preview = normalizeKnowledgeReview(project, "inventory", [
    { name: "OLS 模型", existingName: "线性回归", evidence: "做过线性回归练习" },
    { name: "最小二乘", evidence: "看过模型评估和最小二乘" },
    { name: "模型评估", prereqs: ["OLS 模型", "最小二乘"], evidence: "看过模型评估和最小二乘" },
    { name: "幻觉节点", evidence: "完全不存在的原文" },
  ], text);
  assert.deepEqual(preview.items.map(item => item.name), ["线性回归", "最小二乘", "模型评估"]);
  assert.equal(learnedNodes(project).length, 1);
  const [first, , third] = preview.items;
  const result = mergeKnowledgeSelection(project, { kind: "inventory", source: "notes", items: [first, third] });
  assert.equal(result.count, 2);
  assert.equal(project.nodes.length, 2);
  assert.equal(project.nodes[0], existing);
  assert.equal(existing.mastery, "mastered");
  assert.equal(existing.resources[0].title, "Saved reference");
  assert.deepEqual(project.nodes[1].prereqs, ["线性回归"]);
  assert.equal(project.nodes[1].mastery, "unknown");
  assert.equal(learnedNodes(project).length, 2);
});

test("confirmation skips cycles and fails atomically if a mapped node was deleted", () => {
  const project = { nodes: [node("a", "A", "partial"), node("b", "B", "mastered", ["A"])] };
  const items = [{ name: "New topic" }, { name: "Gone", existingId: "removed" }];
  assert.throws(() => mergeKnowledgeSelection(project, { kind: "inventory", source: "notes", items }), /已移除/);
  assert.equal(project.nodes.length, 2);
  const result = mergeKnowledgeSelection(project, {
    kind: "inventory", source: "manual", items: [{ name: "A", prereqs: ["B"] }],
  });
  assert.equal(result.skippedCycles, 1);
  assert.deepEqual(project.nodes[0].prereqs, []);
});

test("only adopted suggestions enter the route and repeat adoption cannot duplicate them", () => {
  const project = { nodes: [node("a", "A", "partial"), node("pending", "In the plan")] };
  const items = [
    { name: "Practice A", reason: "Practice what you have learned", related: ["A"], prereqs: ["A", "In the plan"] },
    { name: "Unchosen", reason: "Apply A", related: ["A"], prereqs: [] },
    { name: "In the plan", reason: "Known", related: ["A"] },
    { name: "Unsupported", reason: "Missing", related: ["In the plan"] },
  ];
  const review = normalizeKnowledgeReview(project, "expansion", items);
  assert.deepEqual(review.items.map(item => item.name), ["Practice A", "Unchosen"]);
  assert.equal(project.nodes.length, 2);
  const selected = { kind: "expansion", items: review.items.slice(0, 1) };
  assert.equal(mergeKnowledgeSelection(project, selected).count, 1);
  assert.equal(mergeKnowledgeSelection(project, selected).count, 0);
  const practice = project.nodes.find(item => item.name === "Practice A");
  assert.deepEqual(practice.prereqs, ["A"]);
  assert.equal(practice.mastery, "unknown");
  assert.equal(learnedNodes(project).length, 1);
  assert.ok(!project.nodes.some(item => item.name === "Unchosen"));
  assert.ok(computeRoute(project.nodes).stages[1].nodes.includes(practice));
});

test("real provider path supplies the project direction and separates learned nodes from planned items", async t => {
  const project = {
    direction: "Statistical modeling",
    goal: "Review a paper",
    nodes: [node("known", "Regression", "partial"), node("planned", "Intervals")],
  };
  const notes = "Worked through a regression example.";
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const context = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    assert.equal(context.direction, project.direction);
    assert.deepEqual(context.learned, [{ name: "Regression", mastery: "partial" }]);
    assert.deepEqual(context.planned, ["Intervals"]);
    const content = JSON.stringify({ items: context.notes === notes ? [
      { name: "Regression", evidence: "Worked through a regression example" },
    ] : [
      { name: "Residual diagnostics", related: ["Regression"], reason: "Check model fit", kind: "deepen" },
    ] });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const settings = { baseUrl: "https://fixture.invalid/v1", apiKey: "fixture", model: "fixture" };
  const inventory = await reviewKnowledgeAI(settings, false, project, { kind: "inventory", notes });
  const expansion = await reviewKnowledgeAI(settings, false, project, { kind: "expansion" });
  assert.equal(inventory.items[0].existingId, "known");
  assert.equal(expansion.items[0].name, "Residual diagnostics");
  assert.equal(project.nodes.length, 2);
});
