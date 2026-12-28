import { facts, steps, trace, type Plan } from "./trace.ts";

export const SCHEMA_VERSION = 1 as const;
export const DATASET_ID = "k2-18b-sample" as const;
export const STORAGE_PREFIX = "sift:knowledge-graph:v1:" as const;

export type NodeKind = "source" | "observation" | "claim";
export type VerificationState = "evidence" | "verified" | "unverified";
export type RetentionState =
  "n/a" | "retained" | "dropped" | "preview" | "not_in_brief";

export type EdgeRelation =
  | "reports"
  | "supports"
  | "shares_data"
  | "duplicates"
  | "challenges"
  | "lacks_support";

export type FilterKey =
  "all" | "verified" | "unverified" | "sources" | "dropped";

export interface SourceRef {
  id: string;
  page: number;
  label: string;
  section: string;
}

export interface FactTraceStep {
  stepIndex: number;
  stepTitle: string;
  kept: boolean;
  why: string;
}

export interface Position {
  x: number;
  y: number;
}

export interface GraphNodeData {
  id: string;
  label: string;
  shortLabel: string;
  kind: NodeKind;
  verification: VerificationState;
  retention: RetentionState;
  plannedRetention?: "retained" | "dropped";
  factId?: string;
  sourceIndex?: 0 | 1;
  sources: SourceRef[];
  statement: string;
  reason: string;
  droppedAtStep?: string;
  stepTrace?: FactTraceStep[];
}

export interface GraphEdgeData {
  id: string;
  source: string;
  target: string;
  relation: EdgeRelation;
  label: string;
  note: string;
}

export interface GraphMetadata {
  version: typeof SCHEMA_VERSION;
  dataset: typeof DATASET_ID;
  planKey: string;
  plan: { setup: boolean; other: boolean; earlyFilter: boolean };
  mode: "preview" | "approved";
  savedAt: string;
}

export interface SerializedGraph {
  meta: GraphMetadata;
  elements: {
    nodes: Array<{ data: GraphNodeData; position: Position }>;
    edges: Array<{ data: GraphEdgeData }>;
  };
}

export interface GraphCacheLoadResult {
  graph: SerializedGraph;
  restored: boolean;
  warning: string | null;
}

export const SOURCES: readonly [SourceRef, SourceRef] = [
  {
    id: "2504.12267",
    page: 3,
    label: "Original study",
    section: "Methods section",
  },
  {
    id: "2505.13407",
    page: 2,
    label: "Reanalysis",
    section: "Section 2",
  },
];

const FACT_SHORT_LABELS: Readonly<Record<string, string>> = {
  miri: "MIRI transit\nanalyzed",
  program: "Program 2722\n(original)",
  setup: "F560W / FASTR1\nsetup",
  reuse: "Same MIRI\ntransit reused",
  other: "NIRISS &\nNIRSpec added",
  duplicate: "Program 2722\n(reanalysis)",
};

const FACT_TITLES: Readonly<Record<string, string>> = {
  miri: "MIRI transit analyzed",
  program: "Program 2722 (original study)",
  setup: "F560W filter and FASTR1 readout",
  reuse: "Same MIRI transit reused",
  other: "NIRISS and NIRSpec included",
  duplicate: "Program 2722 (reanalysis)",
};

const CANDIDATE_CLAIMS: ReadonlyArray<{
  id: string;
  shortLabel: string;
  label: string;
  statement: string;
  reason: string;
  sources: SourceRef[];
}> = [
  {
    id: "cand:separate-transit",
    shortLabel: "Separate MIRI\ntransit?",
    label: "Candidate: Reanalysis used a separate MIRI transit",
    statement:
      "The joint reanalysis observed a second, independent MIRI transit of K2-18 b.",
    reason:
      "Unsupported candidate claim. Both papers reference JWST GO 2722 and the reanalysis explicitly connects the prior MIRI analysis with one transit per instrument. Individual exposure files have not been compared.",
    sources: [SOURCES[0], SOURCES[1]],
  },
  {
    id: "cand:independent-life",
    shortLabel: "Two independent\nconfirmations?",
    label: "Candidate: Two independent confirmations of biosignatures",
    statement:
      "Two separate teams independently confirmed biological activity on K2-18 b.",
    reason:
      "Unsupported candidate claim. Both analyses rely on the same MIRI transit, and the reanalysis finds insufficient evidence for the proposed molecules. Two analyses do not create two independent observations.",
    sources: [SOURCES[0], SOURCES[1]],
  },
  {
    id: "cand:biosig-confirmed",
    shortLabel: "Life confirmed\non K2-18 b?",
    label: "Candidate: Life confirmed on K2-18 b",
    statement: "Biological activity on K2-18 b has been confirmed.",
    reason:
      "Unsupported candidate claim. Neither paper establishes life: the original study reports a possible molecular signal and the joint reanalysis finds insufficient evidence for it.",
    sources: [SOURCES[0], SOURCES[1]],
  },
];

export const DEFAULT_POSITIONS: Readonly<Record<string, Position>> = {
  "src:original": { x: 0, y: 120 },
  "src:reanalysis": { x: 0, y: 470 },
  "fact:setup": { x: 265, y: 0 },
  "fact:miri": { x: 265, y: 120 },
  "fact:program": { x: 265, y: 240 },
  "fact:duplicate": { x: 265, y: 360 },
  "fact:reuse": { x: 265, y: 480 },
  "fact:other": { x: 265, y: 600 },
  "obs:miri-2722": { x: 565, y: 240 },
  "cand:separate-transit": { x: 830, y: 410 },
  "cand:independent-life": { x: 1095, y: 245 },
  "cand:biosig-confirmed": { x: 830, y: 575 },
};

const EDGE_DEFS: ReadonlyArray<GraphEdgeData> = [
  {
    id: "e:orig-miri",
    source: "src:original",
    target: "fact:miri",
    relation: "reports",
    label: "reports",
    note: "Methods section records the MIRI transit analysis.",
  },
  {
    id: "e:orig-program",
    source: "src:original",
    target: "fact:program",
    relation: "reports",
    label: "reports",
    note: "Methods section cites JWST GO 2722.",
  },
  {
    id: "e:orig-setup",
    source: "src:original",
    target: "fact:setup",
    relation: "reports",
    label: "reports",
    note: "Methods section records F560W and FASTR1 setup details.",
  },
  {
    id: "e:rean-reuse",
    source: "src:reanalysis",
    target: "fact:reuse",
    relation: "reports",
    label: "reports",
    note: "Section 2 connects the reanalysis to the same MIRI transit.",
  },
  {
    id: "e:rean-other",
    source: "src:reanalysis",
    target: "fact:other",
    relation: "reports",
    label: "reports",
    note: "Section 2 also lists NIRISS and NIRSpec observations.",
  },
  {
    id: "e:rean-dup",
    source: "src:reanalysis",
    target: "fact:duplicate",
    relation: "reports",
    label: "reports",
    note: "Reanalysis cites program 2722 in its methods section.",
  },
  {
    id: "e:miri-obs",
    source: "fact:miri",
    target: "obs:miri-2722",
    relation: "shares_data",
    label: "uses transit",
    note: "Identifies the underlying MIRI transit observation.",
  },
  {
    id: "e:program-obs",
    source: "fact:program",
    target: "obs:miri-2722",
    relation: "supports",
    label: "GO 2722",
    note: "Links the original claim to JWST program 2722.",
  },
  {
    id: "e:setup-obs",
    source: "fact:setup",
    target: "obs:miri-2722",
    relation: "supports",
    label: "setup",
    note: "Describes instrument settings for that transit; does not establish replication.",
  },
  {
    id: "e:reuse-obs",
    source: "fact:reuse",
    target: "obs:miri-2722",
    relation: "shares_data",
    label: "same transit",
    note: "Reanalysis depends on the same MIRI transit as the original study.",
  },
  {
    id: "e:dup-program",
    source: "fact:duplicate",
    target: "fact:program",
    relation: "duplicates",
    label: "same ID",
    note: "Repeated program ID cannot establish a second independent observation.",
  },
  {
    id: "e:reuse-sep",
    source: "fact:reuse",
    target: "cand:separate-transit",
    relation: "challenges",
    label: "challenges",
    note: "Reusing the same MIRI transit contradicts the claim of a separate transit.",
  },
  {
    id: "e:dup-sep",
    source: "fact:duplicate",
    target: "cand:separate-transit",
    relation: "challenges",
    label: "no new transit",
    note: "Repeating GO 2722 does not establish a second transit observation.",
  },
  {
    id: "e:obs-indep",
    source: "obs:miri-2722",
    target: "cand:independent-life",
    relation: "challenges",
    label: "shared input",
    note: "A shared observation prevents treating the two analyses as independent confirmations.",
  },
  {
    id: "e:sep-indep",
    source: "cand:separate-transit",
    target: "cand:independent-life",
    relation: "lacks_support",
    label: "unproven",
    note: "Claiming independent confirmation would require a distinct observation not present here.",
  },
  {
    id: "e:rean-bio",
    source: "src:reanalysis",
    target: "cand:biosig-confirmed",
    relation: "challenges",
    label: "insufficient",
    note: "Reanalysis finds insufficient evidence for the proposed molecular signal.",
  },
  {
    id: "e:indep-bio",
    source: "cand:independent-life",
    target: "cand:biosig-confirmed",
    relation: "lacks_support",
    label: "unsupported",
    note: "Unverified candidate inference; neither paper confirms life on K2-18 b.",
  },
];

const VALID_KINDS = new Set<NodeKind>(["source", "observation", "claim"]);
const VALID_VERIFICATIONS = new Set<VerificationState>([
  "evidence",
  "verified",
  "unverified",
]);
const VALID_RETENTIONS = new Set<RetentionState>([
  "n/a",
  "retained",
  "dropped",
  "preview",
  "not_in_brief",
]);
const VALID_RELATIONS = new Set<EdgeRelation>([
  "reports",
  "supports",
  "shares_data",
  "duplicates",
  "challenges",
  "lacks_support",
]);

function normalizePlan(plan: Plan): {
  setup: boolean;
  other: boolean;
  earlyFilter: boolean;
} {
  return {
    setup: Boolean(plan.setup),
    other: Boolean(plan.other),
    earlyFilter: plan.earlyFilter === true,
  };
}

export function planKey(plan: Plan): string {
  const n = normalizePlan(plan);
  return `${DATASET_ID}:v${SCHEMA_VERSION}:setup=${n.setup ? 1 : 0}:other=${n.other ? 1 : 0}:early=${n.earlyFilter ? 1 : 0}`;
}

export function storageKey(plan: Plan): string {
  return `${STORAGE_PREFIX}${planKey(plan)}`;
}

function isFiniteCoord(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) < 100000
  );
}

function sanitizePosition(
  nodeId: string,
  overrides?: Readonly<Record<string, Position>>,
): Position {
  const candidate = overrides?.[nodeId];
  if (candidate && isFiniteCoord(candidate.x) && isFiniteCoord(candidate.y)) {
    return {
      x: Math.round(candidate.x * 100) / 100,
      y: Math.round(candidate.y * 100) / 100,
    };
  }
  return DEFAULT_POSITIONS[nodeId] ?? { x: 0, y: 0 };
}

export function buildKnowledgeGraph(
  plan: Plan,
  approved: boolean,
  positionOverrides?: Readonly<Record<string, Position>>,
): SerializedGraph {
  const normalized = normalizePlan(plan);
  const records = trace(normalized);
  const nodes: Array<{ data: GraphNodeData; position: Position }> = [];

  nodes.push({
    data: {
      id: "src:original",
      shortLabel: "Original study\narXiv:2504.12267",
      label: "Original study (arXiv:2504.12267)",
      kind: "source",
      verification: "evidence",
      retention: "n/a",
      sourceIndex: 0,
      sources: [SOURCES[0]],
      statement:
        "Primary methods record analyzed a MIRI transit from JWST program 2722 and discussed a possible molecular signal.",
      reason:
        "Document evidence node. Hiding a publication changes access to its report; excluding an observation affects dependent empirical routes.",
    },
    position: sanitizePosition("src:original", positionOverrides),
  });

  nodes.push({
    data: {
      id: "src:reanalysis",
      shortLabel: "Joint reanalysis\narXiv:2505.13407",
      label: "Joint reanalysis (arXiv:2505.13407)",
      kind: "source",
      verification: "evidence",
      retention: "n/a",
      sourceIndex: 1,
      sources: [SOURCES[1]],
      statement:
        "Competing analysis examines MIRI alongside NIRISS and NIRSpec under JWST GO 2722 and finds insufficient evidence for the proposed molecules.",
      reason:
        "Document evidence node providing the competing analysis. Connects back to the same MIRI transit.",
    },
    position: sanitizePosition("src:reanalysis", positionOverrides),
  });

  nodes.push({
    data: {
      id: "obs:miri-2722",
      shortLabel: "JWST GO 2722\nMIRI transit",
      label: "JWST GO 2722 · MIRI transit",
      kind: "observation",
      verification: "evidence",
      retention: "n/a",
      sources: [SOURCES[0], SOURCES[1]],
      statement:
        "Shared MIRI transit observation referenced by both papers under JWST program 2722 (one transit per instrument reported).",
      reason:
        "Observation node kept separate from publications and analyses. Individual exposure files were not compared in this sample.",
    },
    position: sanitizePosition("obs:miri-2722", positionOverrides),
  });

  for (const fact of facts) {
    const sourceIndex: 0 | 1 = fact.source === 0 ? 0 : 1;
    const stepTrace: FactTraceStep[] = [];
    let droppedAtStep: string | undefined;

    for (let i = 0; i < records.length; i++) {
      const entry = records[i].find((row) => row.id === fact.id);
      if (!entry) continue;
      stepTrace.push({
        stepIndex: i,
        stepTitle: steps[i]?.title ?? `Step ${i + 1}`,
        kept: entry.kept,
        why: entry.why,
      });
      if (!entry.kept && !droppedAtStep) {
        droppedAtStep = steps[i]?.title ?? `Step ${i + 1}`;
      }
    }

    const reportEntry = records[3]?.find((row) => row.id === fact.id);
    const plannedRetention: "retained" | "dropped" =
      reportEntry?.kept === true ? "retained" : "dropped";

    const lastTrace = stepTrace[stepTrace.length - 1];
    const id = `fact:${fact.id}`;

    nodes.push({
      data: {
        id,
        shortLabel: FACT_SHORT_LABELS[fact.id] ?? fact.id,
        label: FACT_TITLES[fact.id] ?? fact.text,
        kind: "claim",
        // Sample verification is distinct from brief retention:
        // dropping a verified detail from the brief never marks it unverified.
        verification: "verified",
        retention: approved ? plannedRetention : "preview",
        plannedRetention,
        factId: fact.id,
        sourceIndex,
        sources: [SOURCES[sourceIndex]],
        statement: fact.text,
        reason: lastTrace?.why ?? fact.reason,
        ...(droppedAtStep ? { droppedAtStep } : {}),
        stepTrace,
      },
      position: sanitizePosition(id, positionOverrides),
    });
  }

  for (const cand of CANDIDATE_CLAIMS) {
    nodes.push({
      data: {
        id: cand.id,
        shortLabel: cand.shortLabel,
        label: cand.label,
        kind: "claim",
        verification: "unverified",
        retention: "not_in_brief",
        sources: [...cand.sources],
        statement: cand.statement,
        reason: cand.reason,
      },
      position: sanitizePosition(cand.id, positionOverrides),
    });
  }

  return {
    meta: {
      version: SCHEMA_VERSION,
      dataset: DATASET_ID,
      planKey: planKey(normalized),
      plan: normalized,
      mode: approved ? "approved" : "preview",
      savedAt: new Date().toISOString(),
    },
    elements: {
      nodes,
      edges: EDGE_DEFS.map((edge) => ({ data: { ...edge } })),
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidSourceRef(value: unknown): value is SourceRef {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.page === "number" &&
    Number.isInteger(value.page) &&
    value.page > 0 &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    typeof value.section === "string" &&
    value.section.length > 0
  );
}

export function validateCachedGraph(
  raw: unknown,
  expectedPlan: Plan,
  expectedNodeIds?: ReadonlySet<string>,
  expectedEdgeIds?: ReadonlySet<string>,
): { ok: true; value: SerializedGraph } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Cached graph is not an object." };
  }

  const meta = raw.meta;
  if (!isPlainObject(meta)) {
    return { ok: false, error: "Cached graph is missing metadata." };
  }

  const normalized = normalizePlan(expectedPlan);
  const expectedKey = planKey(normalized);

  if (meta.version !== SCHEMA_VERSION) {
    return { ok: false, error: "Cached graph schema version mismatch." };
  }
  if (meta.dataset !== DATASET_ID) {
    return { ok: false, error: "Cached graph dataset mismatch." };
  }
  if (meta.planKey !== expectedKey) {
    return { ok: false, error: "Cached graph plan key mismatch." };
  }
  if (!isPlainObject(meta.plan)) {
    return { ok: false, error: "Cached graph is missing plan snapshot." };
  }
  if (
    meta.plan.setup !== normalized.setup ||
    meta.plan.other !== normalized.other ||
    meta.plan.earlyFilter !== normalized.earlyFilter
  ) {
    return { ok: false, error: "Cached graph plan settings do not match." };
  }
  if (meta.mode !== "preview" && meta.mode !== "approved") {
    return { ok: false, error: "Cached graph mode is invalid." };
  }
  if (
    typeof meta.savedAt !== "string" ||
    Number.isNaN(Date.parse(meta.savedAt))
  ) {
    return { ok: false, error: "Cached graph timestamp is invalid." };
  }

  const elements = raw.elements;
  if (!isPlainObject(elements)) {
    return { ok: false, error: "Cached graph is missing elements." };
  }
  if (!Array.isArray(elements.nodes) || !Array.isArray(elements.edges)) {
    return { ok: false, error: "Cached graph elements must be arrays." };
  }

  const seenNodeIds = new Set<string>();
  const validatedNodes: Array<{ data: GraphNodeData; position: Position }> = [];

  for (const item of elements.nodes) {
    if (
      !isPlainObject(item) ||
      !isPlainObject(item.data) ||
      !isPlainObject(item.position)
    ) {
      return { ok: false, error: "Cached graph contains a malformed node." };
    }
    const { data, position } = item;
    if (typeof data.id !== "string" || !data.id.length) {
      return { ok: false, error: "Cached node is missing a valid id." };
    }
    if (seenNodeIds.has(data.id)) {
      return { ok: false, error: `Duplicate node id "${data.id}" in cache.` };
    }
    if (expectedNodeIds && !expectedNodeIds.has(data.id)) {
      return { ok: false, error: `Unexpected node id "${data.id}" in cache.` };
    }
    if (!isFiniteCoord(position.x) || !isFiniteCoord(position.y)) {
      return { ok: false, error: `Invalid position for node "${data.id}".` };
    }
    if (!VALID_KINDS.has(data.kind as NodeKind)) {
      return { ok: false, error: `Invalid kind for node "${data.id}".` };
    }
    if (!VALID_VERIFICATIONS.has(data.verification as VerificationState)) {
      return {
        ok: false,
        error: `Invalid verification state for "${data.id}".`,
      };
    }
    if (!VALID_RETENTIONS.has(data.retention as RetentionState)) {
      return { ok: false, error: `Invalid retention state for "${data.id}".` };
    }
    if (
      typeof data.label !== "string" ||
      typeof data.shortLabel !== "string" ||
      typeof data.statement !== "string" ||
      typeof data.reason !== "string"
    ) {
      return { ok: false, error: `Missing text fields on node "${data.id}".` };
    }
    if (!Array.isArray(data.sources) || !data.sources.every(isValidSourceRef)) {
      return {
        ok: false,
        error: `Invalid source references on node "${data.id}".`,
      };
    }
    if (
      data.plannedRetention !== undefined &&
      data.plannedRetention !== "retained" &&
      data.plannedRetention !== "dropped"
    ) {
      return {
        ok: false,
        error: `Invalid plannedRetention on node "${data.id}".`,
      };
    }
    if (data.stepTrace !== undefined) {
      if (!Array.isArray(data.stepTrace)) {
        return { ok: false, error: `Invalid stepTrace on node "${data.id}".` };
      }
      for (const st of data.stepTrace) {
        if (
          !isPlainObject(st) ||
          typeof st.stepIndex !== "number" ||
          typeof st.stepTitle !== "string" ||
          typeof st.kept !== "boolean" ||
          typeof st.why !== "string"
        ) {
          return {
            ok: false,
            error: `Malformed stepTrace entry on "${data.id}".`,
          };
        }
      }
    }

    seenNodeIds.add(data.id);
    validatedNodes.push({
      data: data as unknown as GraphNodeData,
      position: { x: position.x, y: position.y },
    });
  }

  if (expectedNodeIds && seenNodeIds.size !== expectedNodeIds.size) {
    return { ok: false, error: "Cached graph is missing expected nodes." };
  }

  const seenEdgeIds = new Set<string>();
  const validatedEdges: Array<{ data: GraphEdgeData }> = [];

  for (const item of elements.edges) {
    if (!isPlainObject(item) || !isPlainObject(item.data)) {
      return { ok: false, error: "Cached graph contains a malformed edge." };
    }
    const { data } = item;
    if (typeof data.id !== "string" || !data.id.length) {
      return { ok: false, error: "Cached edge is missing a valid id." };
    }
    if (seenEdgeIds.has(data.id)) {
      return { ok: false, error: `Duplicate edge id "${data.id}" in cache.` };
    }
    if (expectedEdgeIds && !expectedEdgeIds.has(data.id)) {
      return { ok: false, error: `Unexpected edge id "${data.id}" in cache.` };
    }
    if (
      typeof data.source !== "string" ||
      typeof data.target !== "string" ||
      !seenNodeIds.has(data.source) ||
      !seenNodeIds.has(data.target)
    ) {
      return {
        ok: false,
        error: `Edge "${data.id}" references a missing node.`,
      };
    }
    if (!VALID_RELATIONS.has(data.relation as EdgeRelation)) {
      return { ok: false, error: `Invalid relation on edge "${data.id}".` };
    }
    if (typeof data.label !== "string" || typeof data.note !== "string") {
      return { ok: false, error: `Missing text fields on edge "${data.id}".` };
    }

    seenEdgeIds.add(data.id);
    validatedEdges.push({ data: data as unknown as GraphEdgeData });
  }

  if (expectedEdgeIds && seenEdgeIds.size !== expectedEdgeIds.size) {
    return { ok: false, error: "Cached graph is missing expected edges." };
  }

  return {
    ok: true,
    value: {
      meta: {
        version: SCHEMA_VERSION,
        dataset: DATASET_ID,
        planKey: expectedKey,
        plan: normalized,
        mode: meta.mode,
        savedAt: meta.savedAt,
      },
      elements: {
        nodes: validatedNodes,
        edges: validatedEdges,
      },
    },
  };
}

export function extractPositions(
  graph: SerializedGraph,
): Record<string, Position> {
  const map: Record<string, Position> = {};
  for (const node of graph.elements.nodes) {
    map[node.data.id] = { x: node.position.x, y: node.position.y };
  }
  return map;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadCachedGraph(
  plan: Plan,
  approved: boolean,
): GraphCacheLoadResult {
  const baseline = buildKnowledgeGraph(plan, approved);
  const storage = getStorage();
  if (!storage) {
    return { graph: baseline, restored: false, warning: null };
  }

  const key = storageKey(plan);
  let rawText: string | null = null;
  try {
    rawText = storage.getItem(key);
  } catch {
    return { graph: baseline, restored: false, warning: null };
  }

  if (!rawText) {
    return { graph: baseline, restored: false, warning: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore cleanup failure
    }
    return {
      graph: baseline,
      restored: false,
      warning: "Invalid cached JSON was cleared; default layout restored.",
    };
  }

  const expectedNodeIds = new Set(
    baseline.elements.nodes.map((n) => n.data.id),
  );
  const expectedEdgeIds = new Set(
    baseline.elements.edges.map((e) => e.data.id),
  );
  const check = validateCachedGraph(
    parsed,
    plan,
    expectedNodeIds,
    expectedEdgeIds,
  );

  if (!check.ok) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore cleanup failure
    }
    return {
      graph: baseline,
      restored: false,
      warning: `${check.error} Default layout restored.`,
    };
  }

  // Always rebuild epistemic node/edge fields from trace(plan) + approved so
  // stale or altered caches can never override verification or retention state.
  const graph = buildKnowledgeGraph(
    plan,
    approved,
    extractPositions(check.value),
  );
  return { graph, restored: true, warning: null };
}

export function saveCachedGraph(graph: SerializedGraph): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const key = storageKey(graph.meta.plan);
    storage.setItem(key, JSON.stringify(graph));
    return true;
  } catch {
    return false;
  }
}

export function clearCachedGraph(plan: Plan): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey(plan));
  } catch {
    // Ignore storage removal errors
  }
}

export function matchesFilter(
  node: GraphNodeData,
  filter: FilterKey,
  query: string,
): boolean {
  const byFilter = (() => {
    switch (filter) {
      case "all":
        return true;
      case "verified":
        return node.kind === "claim" && node.verification === "verified";
      case "unverified":
        return node.kind === "claim" && node.verification === "unverified";
      case "sources":
        return node.kind === "source" || node.kind === "observation";
      case "dropped":
        return (
          node.kind === "claim" &&
          node.factId !== undefined &&
          (node.retention === "dropped" ||
            (node.retention === "preview" &&
              node.plannedRetention === "dropped"))
        );
    }
  })();

  if (!byFilter) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const haystack = [
    node.id,
    node.label,
    node.shortLabel,
    node.statement,
    node.reason,
    node.factId ?? "",
    ...node.sources.map((s) => `${s.id} ${s.label} p.${s.page}`),
  ]
    .join(" ")
    .toLowerCase();

  return haystack.includes(q);
}

export function countByFilter(
  nodes: ReadonlyArray<{ data: GraphNodeData }>,
): Record<FilterKey, number> {
  return {
    all: nodes.length,
    verified: nodes.filter((n) => matchesFilter(n.data, "verified", "")).length,
    unverified: nodes.filter((n) => matchesFilter(n.data, "unverified", ""))
      .length,
    sources: nodes.filter((n) => matchesFilter(n.data, "sources", "")).length,
    dropped: nodes.filter((n) => matchesFilter(n.data, "dropped", "")).length,
  };
}

export function formatVerification(verification: VerificationState): string {
  switch (verification) {
    case "verified":
      return "Verified (sample)";
    case "unverified":
      return "Unverified candidate";
    case "evidence":
      return "Evidence node";
  }
}

export function formatRetention(
  retention: RetentionState,
  plannedRetention?: "retained" | "dropped",
): string {
  switch (retention) {
    case "retained":
      return "Retained in brief";
    case "dropped":
      return "Dropped from brief";
    case "preview":
      return plannedRetention === "dropped"
        ? "Preview · would drop"
        : "Preview · would retain";
    case "not_in_brief":
      return "Not in brief";
    case "n/a":
      return "Evidence input";
  }
}

export function formatRelation(relation: EdgeRelation): string {
  switch (relation) {
    case "reports":
      return "Reports";
    case "supports":
      return "Supports";
    case "shares_data":
      return "Shares observation";
    case "duplicates":
      return "Duplicates ID";
    case "challenges":
      return "Challenges";
    case "lacks_support":
      return "Lacks support";
  }
}
