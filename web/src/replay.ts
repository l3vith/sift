import {
  buildKnowledgeGraph,
  DATASET_ID,
  type SerializedGraph,
} from "./knowledgeGraph.ts";
import type { Plan } from "./trace.ts";
import {
  evaluateScenarioDetailed,
  type EvidenceGraphInput,
} from "../../shared/engine.ts";

// Project the curated graph's report and observation edges into engine inputs.
// The original graph still supplies the evidence and links in version 1 receipts.
export function assess(graph: SerializedGraph, excluded: string[]) {
  const { nodes, edges } = graph.elements;
  const removed = new Set(excluded);
  const sources = nodes.filter(({ data }) => data.kind === "source");
  const observations = nodes.filter(({ data }) => data.kind === "observation");
  const dependencies = edges
    .filter(({ data }) => data.relation === "shares_data")
    .map(({ data }) => {
      const report = edges.find(
        (e) => e.data.relation === "reports" && e.data.target === data.source,
      );
      if (!report) throw Error("Missing source route");
      return {
        id: data.id,
        anchorId: report.data.id,
        source: report.data.source,
        claim: data.source,
        observation: data.target,
      };
    });
  const input: EvidenceGraphInput = {
    run: { snapshotVersion: 1, mode: "fixture", status: "complete", gaps: [] },
    sources: sources.map(({ data }) => ({ id: data.id, accessStatus: "accessible" })),
    observations: observations.map(({ data }) => ({ id: data.id, independenceStatus: "shared" })),
    claims: nodes.filter(({ data }) => data.kind === "claim")
      .map(({ data }) => ({ id: data.id, kind: "empirical" })),
    anchors: dependencies.map(({ anchorId, source, claim }) => ({
      id: anchorId,
      sourceRevisionId: source,
      verification: nodes.find(({ data }) => data.id === claim)?.data.verification === "verified"
        ? "verified" : "unverified",
      access: "direct",
    })),
    links: [],
    analyses: [],
    routes: dependencies.map(({ id, anchorId, claim, observation }) => ({
      id,
      claimId: claim,
      side: "support",
      routeKind: "empirical",
      requiredAnchorIds: [anchorId],
      requiredObservationIds: [observation],
      requiredAnalysisIds: [],
      requiredLinkIds: [],
      scopeConditions: [],
      assumptions: [],
      grounding: {
        status: "grounded",
        leafAnchorIds: [anchorId],
        visitedPathIds: [],
        cycleDetected: false,
      },
    })),
  };
  const { scenario, independentObservationCount } = evaluateScenarioDetailed(input, {
    hiddenSourceIds: input.sources.map(({ id }) => id).filter((id) => removed.has(id)),
    excludedObservationIds: input.observations.map(({ id }) => id).filter((id) => removed.has(id)),
  });
  const changes = new Map(scenario.clauseChanges.map((change) => [change.claimId, change]));
  const routes = dependencies.map(({ id, source, claim, observation }) => {
    const change = changes.get(claim)!;
    const broken = change.brokenRoutes.find((route) => route.routeId === id);
    const state = change.survivingSupportRouteIds.includes(id)
      ? "Available"
      : broken?.brokenByKind === "source" ? "Hidden" : "Requires reanalysis";
    return { source, claim, observation, state };
  });
  return {
    routes,
    documents: sources.length - scenario.hiddenSourceIds.length,
    usable: scenario.clauseChanges.reduce((count, change) => count + change.survivingSupportRouteIds.length, 0),
    observations: independentObservationCount,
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
