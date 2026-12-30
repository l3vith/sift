import {
  evaluateScenarioDetailed,
  type BoundedCutResult,
  type IndependentOriginsSummary,
} from "../../shared/engine.ts";
import type {
  Analysis,
  Anchor,
  AnchorLocator,
  ClauseStatus,
  EvidenceGap,
  InvestigationSnapshot,
  Observation,
  SourceRevision,
} from "../../shared/types.ts";
import type {
  AnchorContextCues,
  AnchorContextSnippet,
  AnchorContextTable,
  AnchorInspection,
  LiveComparisonRow,
  LiveInvestigationBundle,
  LiveRejectedAnswerClause,
  LiveUnknownItem,
} from "../../shared/live.ts";

export type LiveNodeKind =
  | "claim"
  | "source"
  | "anchor"
  | "observation"
  | "analysis";

export type LiveEdgeRelation =
  | "supports"
  | "challenges"
  | "reports"
  | "uses"
  | "depends_on"
  | "reuses"
  | "cites"
  | "reanalyzes"
  | "mentions"
  | "contextualizes";

export interface LiveNodeData {
  id: string;
  kind: LiveNodeKind;
  label: string;
  shortLabel: string;
  statement: string;
  reason: string;
  status: string | null;
  requiresReanalysis: boolean;
  verification: string;
  access: string;
  shared: boolean;
  provisional: boolean;
  unavailable: boolean;
  badge: string;
  sourceId?: string | null;
  anchorId?: string | null;
  observationId?: string | null;
  analysisId?: string | null;
  claimId?: string | null;
  locatorLabel?: string | null;
  sourceTitle?: string | null;
  sourceUrl?: string | null;
  rawExcerpt?: string | null;
  independenceStatus?: string | null;
  reusedFromObservationId?: string | null;
}

export interface LiveEdgeData {
  id: string;
  source: string;
  target: string;
  relation: LiveEdgeRelation;
  label: string;
  note: string;
  provisional: boolean;
  validationState: string;
  anchorIds: string[];
  routeId?: string | null;
}

export interface BaselineClaimState {
  claimId: string;
  status: ClauseStatus | "unknown";
  requiresReanalysis: boolean;
  access: string | null;
  survivingSupportRouteIds: string[];
  survivingChallengeRouteIds: string[];
  brokenRouteCount: number;
  routeCount: number;
}

export interface SharedObservationGroup {
  rootObservationId: string;
  memberObservationIds: string[];
  independenceStatus: string;
  dependentRouteIds: string[];
}

export interface LiveGraphModel {
  runId: string;
  version: number;
  nodes: LiveNodeData[];
  edges: LiveEdgeData[];
  claimIds: string[];
  baselineByClaim: Record<string, BaselineClaimState>;
  sharedObservationIds: string[];
  sharedObservationGroups: SharedObservationGroup[];
}

export interface LiveGraphBuildOptions {
  independentOrigins?: IndependentOriginsSummary | null;
}

export interface Position {
  x: number;
  y: number;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1))}…` : clean;
}

export function formatMediaMs(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(totalMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const millis = totalMs % 1000;
  const base = `${minutes}:${String(seconds).padStart(2, "0")}`;
  return millis > 0 ? `${base}.${String(millis).padStart(3, "0")}` : base;
}

export function formatLiveLocator(locator: AnchorLocator): string {
  switch (locator.kind) {
    case "pdf": {
      const folio =
        locator.printedFolio !== null &&
        locator.printedFolio !== undefined &&
        locator.printedFolio !== ""
          ? ` (printed folio ${locator.printedFolio})`
          : "";
      return `PDF page ${locator.page}${folio}${locator.box ? " · coordinate box recorded" : ""}`;
    }
    case "html":
      return `HTML section "${locator.heading}" (offsets ${locator.startOffset}–${locator.endOffset})`;
    case "media": {
      const channel = locator.channel ? `${locator.channel} ` : "";
      const frame =
        locator.frameTimeMs !== null && locator.frameTimeMs !== undefined
          ? ` · frame ${formatMediaMs(locator.frameTimeMs)}`
          : "";
      return `${channel}${formatMediaMs(locator.startMs)}–${formatMediaMs(locator.endMs)}${frame}`;
    }
    case "table": {
      const units = locator.units ? ` (${locator.units})` : "";
      const header = locator.columnHeader ? ` · ${locator.columnHeader}` : "";
      return `Table${locator.tableId ? ` ${locator.tableId}` : ""} row ${locator.row} col ${locator.column}${header}${units}`;
    }
  }
}

export function formatRelationLabel(relation: string): string {
  switch (relation) {
    case "supports":
      return "Supports";
    case "challenges":
      return "Challenges";
    case "reports":
      return "Reports";
    case "uses":
    case "uses_observation":
      return "Uses";
    case "depends_on":
      return "Depends on";
    case "reuses":
    case "copies":
      return "Reuses";
    case "reanalyzes":
      return "Reanalyzes";
    case "mentions":
      return "Mentions";
    case "contextualizes":
      return "Contextualizes";
    case "cites":
      return "Cites";
    default:
      return relation;
  }
}

export function buildAnchorOpenUrlWeb(
  source: SourceRevision | null | undefined,
  locator: AnchorLocator,
): string | null {
  const rawUrl = source?.canonicalUrl;
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const base = parsed.href.split("#")[0];
  if (locator.kind === "pdf") {
    return locator.page >= 1 ? `${base}#page=${locator.page}` : base;
  }
  if (locator.kind === "media") {
    const startSec = (locator.startMs / 1000).toFixed(3).replace(/\.?0+$/, "");
    const endSec = (locator.endMs / 1000).toFixed(3).replace(/\.?0+$/, "");
    return `${base}#t=${startSec},${endSec}`;
  }
  if (locator.kind === "table" && locator.page && locator.page >= 1) {
    return `${base}#page=${locator.page}`;
  }
  return base;
}

function baselineScenarioFrom(snapshot: InvestigationSnapshot) {
  const stored = snapshot.scenarios.find(
    (s) => s.id === "scen:baseline" || s.mode === "baseline",
  );
  if (stored) return stored;
  try {
    return evaluateScenarioDetailed(snapshot, {
      id: "scen:baseline",
      mode: "baseline",
    }).scenario;
  } catch {
    return null;
  }
}

export function buildLiveGraph(
  snapshot: InvestigationSnapshot,
  options: LiveGraphBuildOptions = {},
): LiveGraphModel {
  const baseline = baselineScenarioFrom(snapshot);
  const clauseChanges = new Map(
    (baseline?.clauseChanges ?? []).map((change) => [change.claimId, change]),
  );
  const routeCountsByClaim = new Map<string, number>();
  for (const route of snapshot.routes) {
    routeCountsByClaim.set(
      route.claimId,
      (routeCountsByClaim.get(route.claimId) ?? 0) + 1,
    );
  }

  const nodes: LiveNodeData[] = [];
  const nodeById = new Map<string, LiveNodeData>();
  const addNode = (node: LiveNodeData) => {
    if (nodeById.has(node.id)) return;
    nodes.push(node);
    nodeById.set(node.id, node);
  };

  const sourcesById = new Map<string, SourceRevision>(
    snapshot.sources.map((s) => [s.id, s]),
  );
  const provenanceGroups: SharedObservationGroup[] = (
    options.independentOrigins?.provenanceGroups ?? []
  ).map((g) => ({
    rootObservationId: g.rootObservationId,
    memberObservationIds: [...g.memberObservationIds],
    independenceStatus: g.independenceStatus,
    dependentRouteIds: [...g.dependentRouteIds],
  }));
  const groupedShared = new Set<string>();
  for (const group of provenanceGroups) {
    if (group.independenceStatus === "shared" || group.memberObservationIds.length > 1) {
      for (const id of group.memberObservationIds) groupedShared.add(id);
    }
  }

  for (const source of snapshot.sources) {
    const unavailable = source.accessStatus !== "accessible";
    addNode({
      id: source.id,
      kind: "source",
      label: source.title || source.id,
      shortLabel: truncate(source.title || source.id, 42),
      statement: [
        source.publisher ?? "Publisher not recorded",
        source.publishedAt ?? null,
        source.canonicalUrl ?? source.uploadId ?? null,
      ]
        .filter(Boolean)
        .join(" · "),
      reason: `Source revision · ${source.mediaType} · ${source.contentDigest.slice(0, 24)}`,
      status: null,
      requiresReanalysis: false,
      verification: inaccessibleLabel(source.accessStatus),
      access: source.accessStatus,
      shared: false,
      provisional: false,
      unavailable,
      badge: source.accessStatus,
      sourceId: source.id,
      sourceTitle: source.title,
      sourceUrl: source.canonicalUrl,
    });
  }

  for (const anchor of snapshot.anchors) {
    const source = sourcesById.get(anchor.sourceRevisionId) ?? null;
    const unavailable =
      !source ||
      source.accessStatus !== "accessible" ||
      anchor.verification !== "verified" ||
      anchor.access !== "direct";
    addNode({
      id: anchor.id,
      kind: "anchor",
      label: `${source?.title ?? anchor.sourceRevisionId} · ${formatLiveLocator(anchor.locator)}`,
      shortLabel: truncate(formatLiveLocator(anchor.locator), 42),
      statement: anchor.rawExcerpt,
      reason: `Passage verification: ${anchor.verification} · access: ${anchor.access}`,
      status: null,
      requiresReanalysis: false,
      verification: anchor.verification,
      access: anchor.access,
      shared: false,
      provisional: anchor.verification !== "verified",
      unavailable,
      badge: `${anchor.verification} · ${anchor.access}`,
      sourceId: anchor.sourceRevisionId,
      anchorId: anchor.id,
      locatorLabel: formatLiveLocator(anchor.locator),
      sourceTitle: source?.title ?? null,
      sourceUrl: source?.canonicalUrl ?? null,
      rawExcerpt: anchor.rawExcerpt,
    });
  }

  for (const observation of snapshot.observations) {
    const shared =
      observation.independenceStatus === "shared" ||
      Boolean(observation.reusedFromObservationId) ||
      groupedShared.has(observation.id);
    addNode({
      id: observation.id,
      kind: "observation",
      label: observation.label,
      shortLabel: truncate(observation.label, 42),
      statement: [
        observation.instrument ?? "Instrument not recorded",
        observation.target ?? "Target not recorded",
        observation.timeWindow?.label ??
          observation.timeWindow?.start ??
          "Time window not recorded",
      ].join(" · "),
      reason: `Independence: ${observation.independenceStatus}${
        observation.reusedFromObservationId
          ? ` · reuses ${observation.reusedFromObservationId}`
          : ""
      }`,
      status: null,
      requiresReanalysis: false,
      verification: "observation",
      access: observation.independenceStatus,
      shared,
      provisional: observation.independenceStatus === "unknown",
      unavailable: false,
      badge: observation.independenceStatus,
      observationId: observation.id,
      independenceStatus: observation.independenceStatus,
      reusedFromObservationId: observation.reusedFromObservationId ?? null,
    });
  }

  for (const analysis of snapshot.analyses) {
    addNode({
      id: analysis.id,
      kind: "analysis",
      label: analysis.label,
      shortLabel: truncate(analysis.label, 42),
      statement: analysis.method,
      reason: `Output: ${truncate(analysis.output, 180)}${
        analysis.assumptions.length
          ? ` · Assumptions: ${analysis.assumptions.join("; ")}`
          : ""
      }`,
      status: null,
      requiresReanalysis: false,
      verification: "analysis",
      access: "recorded",
      shared: false,
      provisional: false,
      unavailable: false,
      badge: "analysis",
      analysisId: analysis.id,
    });
  }

  const baselineByClaim: Record<string, BaselineClaimState> = {};
  const claimIds: string[] = [];
  for (const claim of snapshot.claims) {
    claimIds.push(claim.id);
    const change = clauseChanges.get(claim.id);
    const state: BaselineClaimState = {
      claimId: claim.id,
      status: change?.status ?? "unknown",
      requiresReanalysis: change?.requiresReanalysis ?? false,
      access: change?.access ?? null,
      survivingSupportRouteIds: [...(change?.survivingSupportRouteIds ?? [])],
      survivingChallengeRouteIds: [
        ...(change?.survivingChallengeRouteIds ?? []),
      ],
      brokenRouteCount: change?.brokenRoutes.length ?? 0,
      routeCount: routeCountsByClaim.get(claim.id) ?? 0,
    };
    baselineByClaim[claim.id] = state;
    addNode({
      id: claim.id,
      kind: "claim",
      label: claim.normalizedProposition,
      shortLabel: truncate(claim.normalizedProposition, 42),
      statement: `${claim.normalizedProposition}${
        claim.scope ? ` · Scope: ${claim.scope}` : ""
      }`,
      reason: `Kind: ${claim.kind} · Modality: ${claim.modality}${
        claim.time ? ` · Time: ${claim.time}` : ""
      }${claim.metric ? ` · Metric: ${claim.metric}` : ""}`,
      status: state.status,
      requiresReanalysis: state.requiresReanalysis,
      verification: "claim",
      access: state.access ?? "none",
      shared: false,
      provisional: state.status === "unknown",
      unavailable: state.access === "none",
      badge: claimStatusLabel(state),
      claimId: claim.id,
    });
  }

  const edges: LiveEdgeData[] = [];
  const edgeByKey = new Map<string, LiveEdgeData>();
  const addEdge = (edge: Omit<LiveEdgeData, "id">) => {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) return;
    if (edge.source === edge.target) return;
    const key = `${edge.source}|${edge.target}|${edge.relation}`;
    const existing = edgeByKey.get(key);
    if (existing) {
      existing.provisional = existing.provisional && edge.provisional;
      existing.anchorIds = Array.from(
        new Set([...existing.anchorIds, ...edge.anchorIds]),
      );
      if (edge.routeId) {
        existing.routeId = existing.routeId
          ? [existing.routeId, edge.routeId].filter((v, i, arr) => arr.indexOf(v) === i).join(",")
          : edge.routeId;
      }
      if (edge.note && !existing.note.includes(edge.note)) {
        existing.note = existing.note ? `${existing.note} · ${edge.note}` : edge.note;
      }
      return;
    }
    const created: LiveEdgeData = {
      id: `e:${edge.source}->${edge.target}:${edge.relation}`,
      ...edge,
    };
    edges.push(created);
    edgeByKey.set(key, created);
  };

  // Source -> passage containment edges.
  for (const anchor of snapshot.anchors) {
    addEdge({
      source: anchor.sourceRevisionId,
      target: anchor.id,
      relation: "reports",
      label: "Reports",
      note: "Source document contains this passage.",
      provisional: anchor.verification !== "verified",
      validationState: anchor.verification,
      anchorIds: [anchor.id],
    });
  }

  // Snapshot links with explicit relation labels.
  const linkRelationMap: Record<string, LiveEdgeRelation> = {
    supports: "supports",
    challenges: "challenges",
    reports: "reports",
    uses_observation: "uses",
    cites: "cites",
    copies: "reuses",
    reanalyzes: "reanalyzes",
    mentions: "mentions",
    contextualizes: "contextualizes",
  };
  for (const link of snapshot.links) {
    const relation = linkRelationMap[link.relation] ?? "mentions";
    addEdge({
      source: link.from.id,
      target: link.to.id,
      relation,
      label: formatRelationLabel(relation),
      note: `${link.rationale}${
        link.validationState !== "accepted"
          ? ` · validation: ${link.validationState}`
          : ""
      }`,
      provisional: link.validationState !== "accepted",
      validationState: link.validationState,
      anchorIds: [...link.anchorIds],
    });
  }

  const analysisById = new Map<string, Analysis>(
    snapshot.analyses.map((a) => [a.id, a]),
  );
  const observationById = new Map<string, Observation>(
    snapshot.observations.map((o) => [o.id, o]),
  );

  // Route dependency edges: claim -> analysis/observation/anchor, analysis -> observation.
  for (const route of snapshot.routes) {
    const empirical = route.routeKind === "empirical";
    const relation: LiveEdgeRelation = empirical
      ? route.side === "support"
        ? "supports"
        : "challenges"
      : "reports";
    const label = formatRelationLabel(relation);
    const provisional = route.grounding.status !== "grounded" || route.grounding.cycleDetected;
    const routeNote = `Route ${route.id} · ${route.side} · ${route.routeKind} · ${route.grounding.status}`;
    for (const anchorId of route.requiredAnchorIds) {
      addEdge({
        source: route.claimId,
        target: anchorId,
        relation,
        label,
        note: routeNote,
        provisional,
        validationState: route.grounding.status,
        anchorIds: [anchorId],
        routeId: route.id,
      });
    }
    for (const analysisId of route.requiredAnalysisIds) {
      addEdge({
        source: route.claimId,
        target: analysisId,
        relation: "depends_on",
        label: "Depends on",
        note: routeNote,
        provisional,
        validationState: route.grounding.status,
        anchorIds: [],
        routeId: route.id,
      });
      const analysis = analysisById.get(analysisId);
      if (analysis) {
        for (const obsId of analysis.requiredObservationIds) {
          addEdge({
            source: analysis.id,
            target: obsId,
            relation: "uses",
            label: "Uses",
            note: "Analysis uses this observation.",
            provisional: false,
            validationState: "accepted",
            anchorIds: analysis.methodAnchorIds,
            routeId: route.id,
          });
        }
      }
    }
    for (const obsId of route.requiredObservationIds) {
      addEdge({
        source: route.claimId,
        target: obsId,
        relation: "depends_on",
        label: "Depends on",
        note: routeNote,
        provisional,
        validationState: route.grounding.status,
        anchorIds: [],
        routeId: route.id,
      });
      const observation = observationById.get(obsId);
      if (observation?.reusedFromObservationId) {
        addEdge({
          source: observation.id,
          target: observation.reusedFromObservationId,
          relation: "reuses",
          label: "Reuses",
          note: "Observation reuses the same underlying origin.",
          provisional: false,
          validationState: "recorded",
          anchorIds: [...observation.identityAnchorIds],
        });
      }
    }
  }

  // Observation reuse pointers not already covered by routes.
  for (const observation of snapshot.observations) {
    if (observation.reusedFromObservationId) {
      addEdge({
        source: observation.id,
        target: observation.reusedFromObservationId,
        relation: "reuses",
        label: "Reuses",
        note: "Observation reuses the same underlying origin.",
        provisional: false,
        validationState: "recorded",
        anchorIds: [...observation.identityAnchorIds],
      });
    }
  }

  const sharedObservationIds = nodes
    .filter((n) => n.kind === "observation" && n.shared)
    .map((n) => n.id);

  return {
    runId: snapshot.run.id,
    version: snapshot.run.snapshotVersion,
    nodes,
    edges,
    claimIds,
    baselineByClaim,
    sharedObservationIds,
    sharedObservationGroups: provenanceGroups,
  };
}

function inaccessibleLabel(status: SourceRevision["accessStatus"]): string {
  return status === "accessible" ? "accessible" : status;
}

export function claimStatusLabel(state: BaselineClaimState): string {
  if (state.status === "unresolved" && state.routeCount === 0) {
    return "Insufficient evidence";
  }
  switch (state.status) {
    case "supported":
      return "Supported";
    case "challenged":
      return "Challenged";
    case "disputed":
      return "Disputed";
    case "unresolved":
      return "Unresolved";
    default:
      return "Unresolved";
  }
}

export function computeLiveLayout(model: LiveGraphModel): Record<string, Position> {
  const columns: Record<LiveNodeKind, number> = {
    source: 0,
    anchor: 300,
    analysis: 600,
    observation: 900,
    claim: 1200,
  };
  const counters: Record<LiveNodeKind, number> = {
    source: 0,
    anchor: 0,
    analysis: 0,
    observation: 0,
    claim: 0,
  };
  const positions: Record<string, Position> = {};
  for (const node of model.nodes) {
    const row = counters[node.kind];
    counters[node.kind] += 1;
    const rowHeight = node.kind === "claim" ? 150 : node.kind === "source" ? 110 : 120;
    positions[node.id] = {
      x: columns[node.kind],
      y: row * rowHeight,
    };
  }
  return positions;
}

export interface VisibilityOptions {
  focusId?: string | null;
  expandedIds?: ReadonlySet<string> | readonly string[];
  showAll?: boolean;
}

export function computeVisibleNodeIds(
  model: LiveGraphModel,
  options: VisibilityOptions = {},
): Set<string> {
  const allIds = new Set(model.nodes.map((n) => n.id));
  if (options.showAll) return allIds;
  const focusId =
    options.focusId && allIds.has(options.focusId)
      ? options.focusId
      : model.claimIds[0] ?? model.nodes[0]?.id ?? null;
  if (!focusId) return new Set();
  const neighbors = new Map<string, Set<string>>();
  for (const node of model.nodes) neighbors.set(node.id, new Set());
  for (const edge of model.edges) {
    if (!neighbors.has(edge.source) || !neighbors.has(edge.target)) continue;
    neighbors.get(edge.source)!.add(edge.target);
    neighbors.get(edge.target)!.add(edge.source);
  }
  const expanded = new Set(
    options.expandedIds ? Array.from(options.expandedIds) : [],
  );
  const visible = new Set<string>([focusId]);
  for (const peer of neighbors.get(focusId) ?? []) visible.add(peer);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...visible]) {
      if (!expanded.has(id)) continue;
      for (const peer of neighbors.get(id) ?? []) {
        if (!visible.has(peer)) {
          visible.add(peer);
          changed = true;
        }
      }
    }
  }
  return visible;
}

export type LiveKindFilter = LiveNodeKind | "all";

export function filterLiveGraph(
  model: LiveGraphModel,
  options: { query?: string; kind?: LiveKindFilter } = {},
): Set<string> {
  const query = (options.query ?? "").trim().toLowerCase();
  const kind = options.kind ?? "all";
  const matches = new Set<string>();
  for (const node of model.nodes) {
    if (kind !== "all" && node.kind !== kind) continue;
    if (query) {
      const haystack = [
        node.id,
        node.label,
        node.shortLabel,
        node.statement,
        node.reason,
        node.badge,
        node.locatorLabel ?? "",
        node.sourceTitle ?? "",
        node.rawExcerpt ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    matches.add(node.id);
  }
  return matches;
}

export interface HighlightSets {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

function edgesBetween(
  model: LiveGraphModel,
  nodeIds: ReadonlySet<string>,
  routeIds?: ReadonlySet<string>,
): Set<string> {
  const edgeIds = new Set<string>();
  for (const edge of model.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    if (routeIds) {
      if (edge.relation === "reuses" || edge.relation === "reports") {
        edgeIds.add(edge.id);
        continue;
      }
      const edgeRoutes = (edge.routeId ?? "").split(",").filter(Boolean);
      if (edgeRoutes.some((id) => routeIds.has(id))) edgeIds.add(edge.id);
      continue;
    }
    edgeIds.add(edge.id);
  }
  return edgeIds;
}

export interface PathHighlightOptions {
  claimId?: string | null;
  clauseAnchorIds?: readonly string[];
  clauseRouteIds?: readonly string[];
}

export function highlightEvidencePath(
  model: LiveGraphModel,
  options: PathHighlightOptions,
): HighlightSets {
  const nodeById = new Map(model.nodes.map((n) => [n.id, n]));
  const anchorIds = new Set(options.clauseAnchorIds ?? []);
  const routeIds = new Set(options.clauseRouteIds ?? []);
  const claimId = options.claimId ?? null;

  const matchedRoutes = model.edges
    .filter((edge) => Boolean(edge.routeId))
    .map((edge) => edge.routeId!.split(","))
    .flat();
  const routeIdSet = new Set(matchedRoutes);

  const nodeIds = new Set<string>();
  const includedRouteIds = new Set<string>();

  if (anchorIds.size > 0 || routeIds.size > 0) {
    for (const anchorId of anchorIds) {
      if (nodeById.has(anchorId)) nodeIds.add(anchorId);
      const anchorNode = nodeById.get(anchorId);
      if (anchorNode?.sourceId && nodeById.has(anchorNode.sourceId)) {
        nodeIds.add(anchorNode.sourceId);
      }
    }
    for (const edge of model.edges) {
      const edgeRoutes = (edge.routeId ?? "").split(",").filter(Boolean);
      const routeMatches = edgeRoutes.some(
        (r) => routeIdSet.has(r) && (routeIds.size === 0 || routeIds.has(r)),
      );
      const anchorMatches =
        edge.anchorIds.some((a) => anchorIds.has(a)) &&
        (claimId ? edge.target === claimId || edge.source === claimId || edge.relation !== "reports" : true);
      if (routeMatches || anchorMatches) {
        for (const r of edgeRoutes) {
          if (routeIds.size === 0 || routeIds.has(r)) includedRouteIds.add(r);
        }
        nodeIds.add(edge.source);
        nodeIds.add(edge.target);
      }
    }
    for (const id of options.clauseRouteIds ?? []) includedRouteIds.add(id);
    if (claimId && nodeById.has(claimId)) nodeIds.add(claimId);
  } else if (claimId && nodeById.has(claimId)) {
    nodeIds.add(claimId);
    for (const edge of model.edges) {
      const edgeRoutes = (edge.routeId ?? "").split(",").filter(Boolean);
      if (edge.source === claimId || edge.target === claimId || edgeRoutes.length > 0) {
        const touchesClaim =
          edge.source === claimId ||
          edge.target === claimId ||
          (edge.target &&
            nodeById.get(edge.target)?.kind !== "claim" &&
            edgeRoutes.length > 0 &&
            edgeRoutes.every((r) => {
              const claimEdge = model.edges.some(
                (e) =>
                  e.routeId?.split(",").includes(r) && e.source === claimId,
              );
              return claimEdge;
            }));
        if (touchesClaim) {
          nodeIds.add(edge.source);
          nodeIds.add(edge.target);
          for (const r of edgeRoutes) includedRouteIds.add(r);
        }
      }
    }
  }

  // Ensure sources of included anchors are visible.
  for (const id of [...nodeIds]) {
    const node = nodeById.get(id);
    if (node?.kind === "anchor" && node.sourceId) nodeIds.add(node.sourceId);
  }

  const edgeIds = edgesBetween(
    model,
    nodeIds,
    includedRouteIds.size > 0 ? includedRouteIds : undefined,
  );
  return { nodeIds, edgeIds };
}

export function highlightSharedObservations(model: LiveGraphModel): HighlightSets {
  const shared = new Set(model.sharedObservationIds);
  for (const group of model.sharedObservationGroups) {
    if (
      group.independenceStatus === "shared" ||
      group.memberObservationIds.length > 1
    ) {
      for (const id of group.memberObservationIds) shared.add(id);
    }
  }
  const nodeIds = new Set(shared);
  const edgeIds = new Set<string>();
  for (const edge of model.edges) {
    const touchesShared = shared.has(edge.source) || shared.has(edge.target);
    if (touchesShared && edge.relation === "reuses") {
      edgeIds.add(edge.id);
      nodeIds.add(edge.source);
      nodeIds.add(edge.target);
    }
  }
  return { nodeIds, edgeIds };
}

export interface AnchorInspectorView {
  anchorId: string;
  sourceId: string;
  sourceTitle: string;
  publisher: string | null;
  author: string | null;
  publishedAt: string | null;
  sourceUrl: string | null;
  openUrl: string | null;
  mediaType: string | null;
  accessStatus: string;
  rightsNote: string | null;
  excerpt: string;
  verification: string;
  access: string;
  verified: boolean;
  locatorKind: AnchorLocator["kind"];
  locatorLabel: string;
  pdf: {
    page: number;
    printedFolio: string | null;
    box: { x: number; y: number; width: number; height: number } | null;
    folioDistinctFromPage: boolean;
  } | null;
  html: {
    heading: string;
    startOffset: number;
    endOffset: number;
  } | null;
  media: {
    startMs: number;
    endMs: number;
    frameTimeMs: number | null;
    sourceTimeMs: number | null;
    channel: string | null;
    timestampLabel: string;
    openUrl: string | null;
  } | null;
  table: AnchorContextTable | null;
  context: AnchorContextSnippet | null;
  cues: AnchorContextCues | null;
  limitations: string[];
  relatedRoutes: Array<{
    routeId: string;
    claimId: string;
    side: string;
    routeKind: string;
    groundingStatus: string;
  }>;
  relatedLinks: Array<{
    linkId: string;
    relation: string;
    label: string;
    validationState: string;
    rationale: string;
    fromId: string;
    toId: string;
  }>;
  relationshipSummary: string;
}

export function resolveAnchorInspectorView(
  snapshot: InvestigationSnapshot,
  anchorId: string,
  options: {
    remote?: AnchorInspection | null;
    selectedClaimId?: string | null;
    contextStatus?: "idle" | "loading" | "loaded" | "unavailable" | "error";
  } = {},
): AnchorInspectorView | null {
  const anchor: Anchor | undefined = snapshot.anchors.find((a) => a.id === anchorId);
  if (!anchor) return null;
  const source: SourceRevision | null =
    snapshot.sources.find((s) => s.id === anchor.sourceRevisionId) ?? null;
  const remote = options.remote ?? null;
  const selectedClaimId = options.selectedClaimId ?? null;

  const limitations: string[] = [];
  if (remote?.limitations) {
    for (const l of remote.limitations) limitations.push(l);
  } else {
    if (!source) limitations.push("Source record is missing from this snapshot.");
    else if (source.accessStatus !== "accessible") {
      limitations.push(
        `Source access is recorded as "${source.accessStatus}"${
          source.rightsNote ? ` (${source.rightsNote})` : ""
        }; full source access is unavailable in this environment.`,
      );
    }
    if (anchor.verification !== "verified") {
      limitations.push(
        `Passage verification is "${anchor.verification}"; only a verified direct passage counts as grounded evidence.`,
      );
    }
    if (anchor.access !== "direct") {
      limitations.push(
        `Anchor access is recorded as "${anchor.access}"; direct passage access is unavailable.`,
      );
    }
    if (source?.accessStatus === "accessible" && options.contextStatus !== "loading") {
      if (options.contextStatus === "error") {
        limitations.push(
          "The local backend could not supply stored source context; showing the stored excerpt and locator only.",
        );
      } else if (options.contextStatus === "unavailable") {
        limitations.push(
          "Stored source context is unavailable for this run; showing the stored excerpt and locator only.",
        );
      }
    }
  }

  const locator = anchor.locator;
  const openUrl =
    buildAnchorOpenUrlWeb(source, locator) ?? remote?.openUrl ?? null;

  const relatedRoutesAll = snapshot.routes.filter(
    (r) =>
      r.requiredAnchorIds.includes(anchorId) ||
      r.grounding.leafAnchorIds.includes(anchorId) ||
      r.requiredAnalysisIds.some((analysisId) =>
        snapshot.analyses.some(
          (a) => a.id === analysisId && a.methodAnchorIds.includes(anchorId),
        ),
      ),
  );
  const relatedRoutes = selectedClaimId
    ? relatedRoutesAll.filter((r) => r.claimId === selectedClaimId)
    : relatedRoutesAll;
  const relatedAnalysisIds = new Set(
    relatedRoutes.flatMap((r) => r.requiredAnalysisIds),
  );
  const relatedLinksAll = snapshot.links.filter(
    (l) =>
      l.anchorIds.includes(anchorId) ||
      (l.from.kind === "analysis" && relatedAnalysisIds.has(l.from.id)),
  );
  const relatedLinks = selectedClaimId
    ? relatedLinksAll.filter(
        (l) =>
          l.from.id === selectedClaimId ||
          l.to.id === selectedClaimId ||
          (l.from.kind === "analysis" &&
            snapshot.routes.some(
              (r) =>
                r.claimId === selectedClaimId &&
                r.requiredAnalysisIds.includes(l.from.id),
            )),
      )
    : relatedLinksAll;

  let relationshipSummary = "This passage is recorded in the snapshot but not linked to the selected claim.";
  if (relatedRoutes.length > 0) {
    const route = relatedRoutes[0];
    relationshipSummary = `${
      route.side === "support" ? "Supports" : "Challenges"
    } claim via route ${route.id} (${route.routeKind}, ${route.grounding.status}).`;
  } else if (relatedLinks.length > 0) {
    const link = relatedLinks[0];
    relationshipSummary = `${formatRelationLabel(link.relation)} · ${
      link.validationState
    }${selectedClaimId ? ` for claim ${selectedClaimId}` : ""}.`;
  }

  const remoteTable = remote?.table ?? null;
  const table: AnchorContextTable | null =
    locator.kind === "table"
      ? remoteTable ?? {
          caption: null,
          headers: [],
          rowHeader: locator.rowHeader ?? null,
          columnHeader: locator.columnHeader,
          value: anchor.rawExcerpt,
          units: locator.units ?? null,
          denominator: locator.denominator ?? null,
          footnotes: [...(locator.footnotes ?? [])],
        }
      : null;

  return {
    anchorId: anchor.id,
    sourceId: anchor.sourceRevisionId,
    sourceTitle: source?.title ?? "Source title not recorded",
    publisher: source?.publisher ?? null,
    author: remote?.author ?? null,
    publishedAt: source?.publishedAt ?? null,
    sourceUrl: source?.canonicalUrl ?? null,
    openUrl,
    mediaType: source?.mediaType ?? null,
    accessStatus: source?.accessStatus ?? "unavailable",
    rightsNote: source?.rightsNote ?? null,
    excerpt: anchor.rawExcerpt,
    verification: anchor.verification,
    access: anchor.access,
    verified:
      anchor.verification === "verified" &&
      anchor.access === "direct" &&
      source?.accessStatus === "accessible",
    locatorKind: locator.kind,
    locatorLabel: formatLiveLocator(locator),
    pdf:
      locator.kind === "pdf"
        ? {
            page: locator.page,
            printedFolio: locator.printedFolio ?? null,
            box: locator.box ?? null,
            folioDistinctFromPage:
              locator.printedFolio !== null &&
              locator.printedFolio !== undefined &&
              locator.printedFolio !== "" &&
              locator.printedFolio !== String(locator.page),
          }
        : null,
    html:
      locator.kind === "html"
        ? {
            heading: locator.heading,
            startOffset: locator.startOffset,
            endOffset: locator.endOffset,
          }
        : null,
    media:
      locator.kind === "media"
        ? {
            startMs: locator.startMs,
            endMs: locator.endMs,
            frameTimeMs: locator.frameTimeMs ?? null,
            sourceTimeMs: locator.sourceTimeMs ?? null,
            channel: locator.channel ?? null,
            timestampLabel: `${formatMediaMs(locator.startMs)}–${formatMediaMs(locator.endMs)}`,
            openUrl,
          }
        : null,
    table,
    context: remote?.context ?? null,
    cues: remote?.cues ?? null,
    limitations,
    relatedRoutes: relatedRoutes.map((r) => ({
      routeId: r.id,
      claimId: r.claimId,
      side: r.side,
      routeKind: r.routeKind,
      groundingStatus: r.grounding.status,
    })),
    relatedLinks: relatedLinks.map((l) => ({
      linkId: l.id,
      relation: l.relation,
      label: formatRelationLabel(l.relation),
      validationState: l.validationState,
      rationale: l.rationale,
      fromId: l.from.id,
      toId: l.to.id,
    })),
    relationshipSummary,
  };
}

export interface ComparisonClaimView {
  claimId: string;
  proposition: string;
  scope: string;
  kind: string;
  modality: string;
  statusLabel: string;
  requiresReanalysis: boolean;
  routeCount: number;
  survivingSupportCount: number;
  survivingChallengeCount: number;
}

export interface ComparisonObservationView {
  id: string;
  label: string;
  instrument: string | null;
  target: string | null;
  independenceStatus: string;
  reusedFromObservationId: string | null;
  shared: boolean;
  routeIds: string[];
}

export interface LiveComparisonView {
  claims: ComparisonClaimView[];
  supportRows: LiveComparisonRow[];
  challengeRows: LiveComparisonRow[];
  contextRows: LiveComparisonRow[];
  otherRows: LiveComparisonRow[];
  observations: ComparisonObservationView[];
  sharedGroups: SharedObservationGroup[];
  independentObservationCount: number | null;
  unknowns: LiveUnknownItem[];
  gaps: EvidenceGap[];
  rejectedClauses: LiveRejectedAnswerClause[];
  cuts: BoundedCutResult[];
}

export function buildComparisonView(
  snapshot: InvestigationSnapshot | null | undefined,
  bundle: Pick<
    LiveInvestigationBundle,
    | "comparison"
    | "unknowns"
    | "gaps"
    | "rejectedAnswerClauses"
    | "cuts"
    | "independentOrigins"
  >,
): LiveComparisonView {
  const rows = bundle.comparison ?? [];
  const supportRows = rows.filter((r) => r.role === "support");
  const challengeRows = rows.filter((r) => r.role === "challenge");
  const contextRows = rows.filter((r) => r.role === "context");
  const otherRows = rows.filter((r) => r.role === "attribution");

  const provenanceGroups: SharedObservationGroup[] = (
    bundle.independentOrigins?.provenanceGroups ?? []
  ).map((g) => ({
    rootObservationId: g.rootObservationId,
    memberObservationIds: [...g.memberObservationIds],
    independenceStatus: g.independenceStatus,
    dependentRouteIds: [...g.dependentRouteIds],
  }));
  const sharedIds = new Set<string>();
  for (const group of provenanceGroups) {
    if (group.independenceStatus === "shared" || group.memberObservationIds.length > 1) {
      for (const id of group.memberObservationIds) sharedIds.add(id);
    }
  }

  const observations: ComparisonObservationView[] = (snapshot?.observations ?? []).map(
    (obs) => ({
      id: obs.id,
      label: obs.label,
      instrument: obs.instrument,
      target: obs.target,
      independenceStatus: obs.independenceStatus,
      reusedFromObservationId: obs.reusedFromObservationId ?? null,
      shared:
        obs.independenceStatus === "shared" ||
        Boolean(obs.reusedFromObservationId) ||
        sharedIds.has(obs.id),
      routeIds: (snapshot?.routes ?? [])
        .filter(
          (r) =>
            r.requiredObservationIds.includes(obs.id) ||
            r.requiredAnalysisIds.some((aId) =>
              (snapshot?.analyses ?? []).some(
                (a) => a.id === aId && a.requiredObservationIds.includes(obs.id),
              ),
            ),
        )
        .map((r) => r.id),
    }),
  );

  let claims: ComparisonClaimView[] = [];
  if (snapshot) {
    const model = buildLiveGraph(snapshot, {
      independentOrigins: bundle.independentOrigins,
    });
    claims = snapshot.claims.map((claim) => {
      const state = model.baselineByClaim[claim.id];
      return {
        claimId: claim.id,
        proposition: claim.normalizedProposition,
        scope: claim.scope,
        kind: claim.kind,
        modality: claim.modality,
        statusLabel: state ? claimStatusLabel(state) : "Unresolved",
        requiresReanalysis: state?.requiresReanalysis ?? false,
        routeCount: state?.routeCount ?? 0,
        survivingSupportCount: state?.survivingSupportRouteIds.length ?? 0,
        survivingChallengeCount:
          state?.survivingChallengeRouteIds.length ?? 0,
      };
    });
  }

  return {
    claims,
    supportRows,
    challengeRows,
    contextRows,
    otherRows,
    observations,
    sharedGroups: provenanceGroups,
    independentObservationCount:
      bundle.independentOrigins?.independentObservationCount ?? null,
    unknowns: bundle.unknowns ?? [],
    gaps: bundle.gaps ?? [],
    rejectedClauses: bundle.rejectedAnswerClauses ?? [],
    cuts: bundle.cuts ?? [],
  };
}
