import { normName } from "./merge.ts";
import type { KnowledgeNode, Project, Resource, TreeResult } from "./types.ts";

export function markProjectUpdated(project: Project) {
  project.updatedAt = Math.max(Date.now(), (Number(project.updatedAt) || 0) + 1);
}

export function appendResources(node: KnowledgeNode, resources: Resource[]) {
  const existing = node.resources || [];
  const titles = new Set(existing.map((resource) => normName(resource.title)));
  node.resources = [...existing];
  for (const resource of resources) {
    const title = normName(resource.title);
    if (titles.has(title)) continue;
    titles.add(title);
    node.resources.push(resource);
  }
}

export function mergeGeneratedTree(project: Project, before: Project, tree: TreeResult) {
  const byName = new Map<string, KnowledgeNode>();
  const survivingIds = new Set(project.nodes.map((node) => node.id));
  const removedNames = new Set(
    before.nodes.filter((node) => !survivingIds.has(node.id)).map((node) => normName(node.name))
  );
  for (const node of project.nodes) {
    const name = normName(node.name);
    if (!byName.has(name)) byName.set(name, node);
  }
  for (const suggestion of tree.nodes) {
    const name = normName(suggestion.name);
    if (byName.has(name)) {
      const existing = byName.get(name)!;
      if (
        !existing.excerptSource &&
        suggestion.excerptSource &&
        (!existing.excerpt || existing.excerpt === suggestion.excerpt)
      ) {
        existing.excerpt = suggestion.excerpt;
        existing.excerptSource = suggestion.excerptSource;
      }
    } else if (!removedNames.has(name)) {
      const node: KnowledgeNode = { ...suggestion, id: crypto.randomUUID(), mastery: "unknown" };
      project.nodes.push(node);
      byName.set(name, node);
    }
  }
  if (!before.nodes.length && project.title === before.title) {
    project.title = tree.title || project.title;
  }
  project.summary = tree.summary || project.summary;
}

export function addRefinement(
  project: Project,
  parent: KnowledgeNode,
  children: TreeResult["nodes"]
) {
  if (parent.expanded) return;

  const occupiedNames = new Set(project.nodes.map((node) => normName(node.name)));
  const parentName = normName(parent.name);
  const refinements = new Map<string, KnowledgeNode>();
  for (const child of children) {
    const key = normName(child.name);
    if (!key || key === parentName || refinements.has(key)) continue;
    let name = child.name;
    for (let suffix = 1; occupiedNames.has(normName(name)); suffix++) {
      name = `${child.name}（${parent.name}${suffix === 1 ? "" : ` · ${suffix}`}）`;
    }
    occupiedNames.add(normName(name));
    refinements.set(key, { ...child, name, id: crypto.randomUUID(), mastery: "unknown" });
  }
  if (!refinements.size) throw new Error("AI 未返回可添加的子知识点，请重试");

  const upstream = (parent.prereqs || []).filter((name) => normName(name) !== parentName);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function addPrerequisites(key: string) {
    if (visiting.has(key)) throw new Error("AI 返回的子知识点存在循环依赖，请重试");
    if (visited.has(key)) return;
    visiting.add(key);
    const node = refinements.get(key)!;
    const prereqs = new Set(upstream);
    for (const name of node.prereqs || []) {
      const dependency = normName(name);
      if (dependency === key || !refinements.has(dependency)) continue;
      addPrerequisites(dependency);
      prereqs.add(refinements.get(dependency)!.name);
    }
    node.prereqs = [...prereqs];
    visiting.delete(key);
    visited.add(key);
  }
  for (const key of refinements.keys()) addPrerequisites(key);

  const newNodes = [...refinements.values()];
  parent.prereqs = [...new Set([...upstream, ...newNodes.map((node) => node.name)])];
  parent.expanded = true;
  project.nodes.splice(project.nodes.indexOf(parent), 0, ...newNodes);
}
