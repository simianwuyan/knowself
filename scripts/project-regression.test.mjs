import assert from "node:assert/strict";
import test from "node:test";
import { analyzePaperAI, generatePaperPlanAI } from "../shared/ai-client.ts";
import { addRefinement, mergeGeneratedTree } from "../shared/project-updates.ts";
import { computeRoute } from "../src/route.ts";

function node(id, name, prereqs = []) {
  return { id, name, prereqs, mastery: "unknown", importance: "core", description: "", estHours: 1, resources: [] };
}

test("regeneration merges into the current plan and keeps existing records and node identities", () => {
  const original = node("first", "Existing");
  const deleted = node("deleted", "Deleted while generating");
  const before = { title: "My plan", nodes: [original, deleted] };
  const latestNode = {
    ...original,
    mastery: "mastered",
    study: { summary: "My card", questions: [], generatedAt: 1 },
    chat: [{ role: "user", content: "My question", ts: 1 }],
    resources: [{ type: "paper", title: "My reference" }],
    excerpt: "Old saved excerpt",
  };
  const manual = node("manual", "Added while generating", ["Existing"]);
  const latest = { title: "New manual title", nodes: [latestNode, manual], comparisons: [{ id: "saved" }] };
  mergeGeneratedTree(latest, before, {
    title: "AI title",
    summary: "Updated overview",
    nodes: [node("", "existing"), deleted, node("", "Fresh", ["Existing"])],
  });
  assert.equal(latest.title, "New manual title");
  assert.equal(latest.summary, "Updated overview");
  assert.deepEqual(latest.nodes.map((item) => item.name), ["Existing", "Added while generating", "Fresh"]);
  assert.equal(latest.nodes[0], latestNode);
  assert.equal(latest.nodes[0].mastery, "mastered");
  assert.equal(latest.nodes[0].study.summary, "My card");
  assert.equal(latest.nodes[0].chat.length, 1);
  assert.equal(latest.nodes[0].resources.length, 1);
  assert.equal(latest.nodes[0].excerpt, "Old saved excerpt");
  assert.equal(latest.comparisons.length, 1);
});

test("refinement preserves the upstream-to-downstream route and can be retried without duplicates", () => {
  const parent = { ...node("parent", "Foundation", ["Intro"]), excerpt: "Existing content" };
  const dependent = node("dependent", "Application", ["Foundation"]);
  const project = { nodes: [node("intro", "Intro"), parent, dependent, node("collision", "Definitions")] };
  const children = [node("", "Definitions"), node("", "Practice", ["Definitions"])];
  addRefinement(project, parent, children);
  addRefinement(project, parent, children);
  const renamed = project.nodes.find((item) => item.name === "Definitions（Foundation）");
  const practice = project.nodes.find((item) => item.name === "Practice");
  assert.equal(project.nodes.length, 6);
  assert.equal(parent.excerpt, "Existing content");
  assert.deepEqual(practice.prereqs, ["Intro", renamed.name]);
  assert.deepEqual(dependent.prereqs, ["Foundation"]);
  const stages = computeRoute(project.nodes).stages;
  const stageOf = (id) => stages.find((stage) => stage.nodes.some((item) => item.id === id)).index;
  assert.ok(stageOf("intro") < stageOf(renamed.id));
  assert.ok(stageOf(renamed.id) < stageOf(practice.id));
  assert.ok(stageOf(practice.id) < stageOf("parent"));
  assert.ok(stageOf("parent") < stageOf("dependent"));
});

test("cyclic AI children leave the parent and its prerequisites intact", () => {
  const parent = node("parent", "Foundation", ["Intro"]);
  const project = { nodes: [parent] };
  assert.throws(() => addRefinement(project, parent, [node("", "A", ["B"]), node("", "B", ["A"])]), /循环依赖/);
  assert.deepEqual(project.nodes, [node("parent", "Foundation", ["Intro"])]);
});

test("both paper flows keep only traceable quotes, including later body text", async (t) => {
  const settings = { baseUrl: "https://fixture.invalid/v1", apiKey: "fixture", model: "fixture" };
  const meta = {
    title: "Fixture paper",
    doi: "https://doi.org/10.48550/arXiv.1234.5678",
    abstract: "The model estimates uncertainty.",
    authors: [],
    refs: [],
    source: "openalex",
  };
  const extraText = "Earlier text. ".repeat(900) + "\nIn the final experiment,\nwe measured variance.";
  const excerpts = [
    "“The model estimates uncertainty.”",
    "In the final experiment, we measured variance.",
    "The model estimates confidence.",
    "The model estimates uncertainty. In the final experiment, we measured variance.",
    "We measured variance with a different apparatus.",
  ];
  const fixtureNodes = excerpts.map((excerpt, i) => ({ ...node("", `Topic ${i}`), excerpt }));
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const prompt = JSON.parse(request.body).messages.at(-1).content;
    assert.ok(prompt.includes("we measured variance."));
    const content = JSON.stringify({
      title: meta.title,
      paperNode: { name: meta.title, excerpt: excerpts[2] },
      nodes: fixtureNodes,
      keyRefs: [],
    });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const plan = await generatePaperPlanAI(settings, false, {
    direction: meta.title,
    meta: { ...meta, extraText },
  });
  const analysis = await analyzePaperAI(settings, false, { meta, direction: meta.title, extraText });
  for (const result of [plan, analysis]) {
    assert.equal(result.nodes[0].excerpt, "The model estimates uncertainty.");
    assert.equal(result.nodes[0].excerptSource.section, "abstract");
    assert.equal(result.nodes[1].excerpt, excerpts[1]);
    assert.deepEqual(result.nodes[1].excerptSource, {
      section: "body",
      url: "https://doi.org/10.48550/arXiv.1234.5678",
    });
    assert.ok(result.nodes.slice(2).every((item) => !item.excerpt && !item.excerptSource));
  }
  assert.equal(analysis.paperNode.excerpt, undefined);
});
