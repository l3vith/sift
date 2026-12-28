import {
  buildKnowledgeGraph,
  DATASET_ID,
  type SerializedGraph,
} from "./knowledgeGraph.ts";
import type { Plan } from "./trace.ts";

// Recompute access and dependence, never the underlying scientific analysis.
export function assess(graph: SerializedGraph, excluded: string[]) {
  const { nodes, edges } = graph.elements;
  const removed = new Set(excluded);
  const routes = edges
    .filter(({ data }) => data.relation === "shares_data")
    .map(({ data }) => {
      const report = edges.find(
        (e) => e.data.relation === "reports" && e.data.target === data.source,
      );
      if (!report) throw Error("Missing source route");
      const source = report.data.source;
      const observation = data.target;
      const state = removed.has(source)
        ? "Hidden"
        : removed.has(observation)
          ? "Requires reanalysis"
          : "Available";
      return { source, claim: data.source, observation, state };
    });
  const available = routes.filter((r) => r.state === "Available");
  const visible = nodes.filter(
    (n) => n.data.kind === "source" && !removed.has(n.data.id),
  );
  return {
    routes,
    documents: visible.length,
    usable: available.length,
    observations: new Set(available.map((r) => r.observation)).size,
  };
}
export function receipt(plan: Plan, excluded: string[]) {
  const graph = buildKnowledgeGraph(plan, true);
  const inputs = graph.elements.nodes
    .filter((n) => n.data.kind !== "claim")
    .map((n) => n.data.id);
  if (excluded.some((id) => !inputs.includes(id)))
    throw Error("Unknown exclusion");
  return {
    version: 1,
    dataset: DATASET_ID,
    plan: graph.meta.plan,
    excluded: [...new Set(excluded)].sort(),
    baseline: assess(graph, []),
    scenario: assess(graph, excluded),
    evidence: graph.elements.nodes.map((n) => n.data),
    links: graph.elements.edges.map((e) => e.data),
  };
}
