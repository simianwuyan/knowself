import assert from "node:assert/strict";
import test from "node:test";
import { EXPANDED_NODE_HEIGHT, NODE_HEIGHT, layoutKnowledgeGraph } from "../src/graph-layout.ts";

const node = (name, prereqs = []) => ({ id: name, name, prereqs });
const layout = nodes => layoutKnowledgeGraph(nodes, () => 150);

function commands(edge, selected = null) {
  return edge.path(selected).match(/[MLC][^MLC]+/g).map(command => ({
    type: command[0],
    coordinates: command.slice(1).trim().split(/\s+/).map(Number),
  }));
}

test("reorders nodes with crossing dependencies within the same two rows", () => {
  const { positioned } = layout([node("A"), node("B"), node("C", ["B"]), node("D", ["A"])]);
  const x = new Map(positioned.map(item => [item.node.id, item.x]));
  assert.ok((x.get("A") - x.get("B")) * (x.get("D") - x.get("C")) > 0);
});

test("separates outgoing and incoming ports, ignoring duplicate and missing prerequisites", () => {
  const { edges } = layout([
    node("Start A"), node("Start B"), node("One", ["Start A", "Start B", "STARTA", "missing"]),
    node("Two", ["Start A", "Start B"]),
  ]);
  assert.equal(edges.length, 4);
  const outgoing = edges.filter(edge => edge.sourceId === "Start A").map(edge => commands(edge)[0].coordinates[0]);
  const incoming = edges.filter(edge => edge.targetId === "One").map(edge => commands(edge).at(-1).coordinates.at(-2));
  assert.equal(new Set(outgoing).size, 2);
  assert.equal(new Set(incoming).size, 2);
});

test("a multi-row edge uses a reserved lane clear of even expanded cards", () => {
  const { positioned, edges } = layout([
    node("A"), node("B", ["A"]), node("C", ["B"]), node("D", ["C", "A"]),
  ]);
  const edge = edges.find(edge => edge.sourceId === "A" && edge.targetId === "D");
  const path = commands(edge);
  const laneXs = path.filter(part => part.type === "L").slice(1).map(part => part.coordinates[0]);
  assert.equal(laneXs.length, 2);
  for (const [i, id] of ["B", "C"].entries()) {
    const card = positioned.find(item => item.node.id === id);
    assert.ok(laneXs[i] < card.x || laneXs[i] > card.x + card.w);
  }
  const source = positioned.find(item => item.node.id === "A");
  assert.equal(path[0].coordinates[1], source.y + NODE_HEIGHT);
  assert.equal(commands(edge, "A")[0].coordinates[1], source.y + EXPANDED_NODE_HEIGHT);
});

test("a cyclic project keeps every dependency, with returning edges outside the cards", () => {
  const { positioned, edges, canvasW } = layout([node("A", ["C"]), node("B", ["A"]), node("C", ["B"])]);
  assert.equal(edges.length, 3);
  const returning = edges.filter(edge => edge.backwards);
  const rightmostCard = Math.max(...positioned.map(item => item.x + item.w));
  assert.ok(returning.length);
  for (const edge of returning) {
    const laneX = commands(edge).filter(part => part.type === "L").at(-1).coordinates[0];
    assert.ok(laneX > rightmostCard && laneX < canvasW);
  }
});
