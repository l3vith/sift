export const CONTRACT_ID = "sift.evidence.v1" as const;
export const SCHEMA_VERSION = 1 as const;

export type RunMode = "live" | "local_pack" | "fixture" | "replay";

export type RunStatus =
  | "drafting"
  | "awaiting_approval"
  | "queued"
  | "investigating"
  | "verifying"
  | "complete"
  | "partial"
  | "canceled"
  | "failed";

export interface RunInput {
  kind: "claim" | "url" | "upload";
  text: string;
  sourceUrl?: string | null;
  uploadId?: string | null;
}

export interface RunLimits {
  maxCitationHops: number;
  maxDocuments: number;
  maxSearchRequests: number;
  maxModelCalls: number;
  maxConcurrentFetches: number;
  deadlineSeconds: number;
}

export interface RunUsage {
  citationHops: number;
  inspectedDocuments: number;
  searchRequests: number;
  modelCalls: number;
  elapsedMs: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export interface ModelVersions {
  plannerModel: string | null;
  verifierModel: string | null;
  promptVersion: string;
}

export type EvidenceGapKind =
  | "missing_evidence"
  | "unavailable_source"
  | "budget_exhausted"
  | "unverified_anchor"
  | "unresolved_origin"
  | "requires_reanalysis";

export interface EvidenceGap {
  id: string;
  clauseId: string | null;
  kind: EvidenceGapKind;
  description: string;
  nextUsefulSource?: string | null;
}

export interface RunRecord {
  id: string;
  parentRunId: string | null;
  input: RunInput;
  mode: RunMode;
  startedAt: string;
  completedAt: string | null;
  status: RunStatus;
  limits: RunLimits;
  usage: RunUsage;
  versions: ModelVersions;
  traceId: string;
  planId: string;
  gaps: EvidenceGap[];
  snapshotVersion: number;
}

export type WorkflowActionType =
  | "input"
  | "recover_clip_context"
  | "search"
  | "compare_methods"
  | "check_observation_overlap"
  | "find_smallest_cut"
  | "report";

export interface WorkflowNodeRecord {
  id: string;
  action: WorkflowActionType;
  label: string;
  options: Record<string, unknown>;
  position: { x: number; y: number };
}

export interface WorkflowEdgeRecord {
  id: string;
  sourceNodeId: string;
  sourcePort: string;
  targetNodeId: string;
  targetPort: string;
}

export interface ResearchPlan {
  id: string;
  revision: number;
  workflowDigest: string;
  scope: string;
  clauses: string[];
  unresolvedTerms: string[];
  settings: {
    setup: boolean;
    otherInstruments: boolean;
    earlyFilter: boolean;
  };
  workflow: {
    nodes: WorkflowNodeRecord[];
    edges: WorkflowEdgeRecord[];
  };
  createdAt: string;
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "stale";

export interface PlanApproval {
  id: string;
  planId: string;
  planRevision: number;
  workflowDigest: string;
  status: ApprovalStatus;
  decidedAt: string | null;
  decidedBy: string | null;
  note: string | null;
}

export type FactDecision = "retained" | "dropped" | "merged" | "split";

export type FactTransformation =
  | "extract"
  | "filter"
  | "compare"
  | "merge"
  | "deduplicate"
  | "synthesize"
  | "drop";

export interface FactUserOverride {
  overriddenBy: string;
  overriddenAt: string;
  previousDecision: FactDecision;
  reason: string;
}

export interface FactTraceRecord {
  id: string;
  factId: string;
  stepId: string;
  stepIndex: number;
  stepTitle: string;
  inputIds: string[];
  outputIds: string[];
  sourceAnchorId: string | null;
  transformation: FactTransformation;
  decision: FactDecision;
  reason: string;
  destination: string;
  userOverride?: FactUserOverride | null;
}

export type SourceAccessStatus =
  | "accessible"
  | "restricted"
  | "unavailable"
  | "hidden"
  | "failed";

export interface SourceRevision {
  id: string;
  canonicalUrl: string | null;
  uploadId: string | null;
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  accessedAt: string | null;
  contentDigest: string;
  mediaType: string;
  accessStatus: SourceAccessStatus;
  rightsNote: string;
}

export interface NormalizedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfLocator {
  kind: "pdf";
  page: number;
  printedFolio?: string | null;
  box?: NormalizedBox | null;
}

export interface HtmlLocator {
  kind: "html";
  heading: string;
  startOffset: number;
  endOffset: number;
}

export interface MediaLocator {
  kind: "media";
  startMs: number;
  endMs: number;
  frameTimeMs?: number | null;
  sourceTimeMs?: number | null;
  channel?: "transcript" | "audio" | "visual_frame" | "caption";
}

export interface TableLocator {
  kind: "table";
  page?: number | null;
  heading?: string | null;
  tableId?: string | null;
  row: number;
  column: number;
  rowHeader?: string | null;
  columnHeader: string;
  units: string | null;
  denominator?: string | null;
  footnotes?: string[];
}

export type AnchorLocator =
  | PdfLocator
  | HtmlLocator
  | MediaLocator
  | TableLocator;

export type AnchorVerification = "verified" | "unverified" | "failed";
export type AccessLevel = "direct" | "indirect" | "unverified";

export interface Anchor {
  id: string;
  sourceRevisionId: string;
  rawExcerpt: string;
  normalizedMatch: string;
  locator: AnchorLocator;
  verification: AnchorVerification;
  access: AccessLevel;
}

export type ClaimKind =
  | "empirical"
  | "attribution"
  | "methodological"
  | "definitional";

export type ClaimModality =
  | "asserted"
  | "possible"
  | "contested"
  | "conditional"
  | "reported";

export interface InputSpan {
  text: string;
  startOffset: number;
  endOffset: number;
}

export interface Claim {
  id: string;
  inputSpan: InputSpan;
  normalizedProposition: string;
  scope: string;
  time: string | null;
  metric: string | null;
  modality: ClaimModality;
  kind: ClaimKind;
  attributedSpeaker?: string | null;
}

export type ObservationIndependence =
  | "confirmed_independent"
  | "shared"
  | "unknown";

export interface ObservationTimeWindow {
  start: string | null;
  end: string | null;
  label?: string | null;
}

export interface Observation {
  id: string;
  datasetOrEventId: string | null;
  label: string;
  instrument: string | null;
  target: string | null;
  timeWindow: ObservationTimeWindow | null;
  identityAnchorIds: string[];
  independenceStatus: ObservationIndependence;
  reusedFromObservationId?: string | null;
}

export interface AnalysisSubresult {
  id: string;
  label: string;
  output: string;
  requiredObservationIds: string[];
  anchorIds: string[];
}

export interface Analysis {
  id: string;
  label: string;
  method: string;
  requiredObservationIds: string[];
  output: string;
  assumptions: string[];
  methodAnchorIds: string[];
  subresults: AnalysisSubresult[];
}

export type EndpointKind =
  | "source"
  | "anchor"
  | "observation"
  | "analysis"
  | "claim";

export interface TypedEndpoint {
  kind: EndpointKind;
  id: string;
}

export type LinkRelation =
  | "reports"
  | "supports"
  | "challenges"
  | "uses_observation"
  | "cites"
  | "copies"
  | "reanalyzes"
  | "mentions"
  | "contextualizes";

export type LinkValidationState =
  | "proposed"
  | "accepted"
  | "rejected"
  | "provisional";

export interface EvidenceLink {
  id: string;
  from: TypedEndpoint;
  to: TypedEndpoint;
  relation: LinkRelation;
  anchorIds: string[];
  rationale: string;
  validationState: LinkValidationState;
  copiedFromLinkId?: string | null;
}

export type RouteSide = "support" | "challenge";
export type RouteKind = "empirical" | "attribution" | "copied_report";
export type RouteGroundingStatus =
  | "grounded"
  | "ungrounded_cycle"
  | "missing_leaf";

export interface RouteGrounding {
  status: RouteGroundingStatus;
  leafAnchorIds: string[];
  visitedPathIds: string[];
  cycleDetected: boolean;
  externalGroundedRouteId?: string | null;
}

export interface EvidenceRoute {
  id: string;
  claimId: string;
  side: RouteSide;
  routeKind: RouteKind;
  requiredAnchorIds: string[];
  requiredObservationIds: string[];
  requiredAnalysisIds: string[];
  requiredLinkIds: string[];
  scopeConditions: string[];
  assumptions: string[];
  copiedFromRouteId?: string | null;
  upstreamRouteIds?: string[];
  grounding: RouteGrounding;
}

export type ClauseStatus =
  | "supported"
  | "challenged"
  | "disputed"
  | "unresolved";

export type ScenarioMode = "baseline" | "simulation" | "fresh_recheck";

export interface BrokenRouteDetail {
  routeId: string;
  brokenByKind: "source" | "observation" | "analysis" | "anchor" | "cycle";
  brokenByIds: string[];
  reason: string;
}

export interface ClauseScenarioChange {
  claimId: string;
  status: ClauseStatus;
  requiresReanalysis: boolean;
  access: AccessLevel | "none";
  survivingSupportRouteIds: string[];
  survivingChallengeRouteIds: string[];
  brokenRoutes: BrokenRouteDetail[];
}

export interface Scenario {
  id: string;
  baselineVersion: number;
  mode: ScenarioMode;
  hiddenSourceIds: string[];
  excludedObservationIds: string[];
  excludedAnalysisIds: string[];
  clauseChanges: ClauseScenarioChange[];
}

export type EventStage =
  | "plan"
  | "approval"
  | "fetch"
  | "extract"
  | "verify"
  | "origin_match"
  | "route_compile"
  | "scenario"
  | "report";

export type EventStatus =
  | "started"
  | "completed"
  | "partial"
  | "skipped"
  | "failed"
  | "canceled";

export type RecordRefKind =
  | "source"
  | "anchor"
  | "claim"
  | "observation"
  | "analysis"
  | "link"
  | "route"
  | "scenario"
  | "fact_trace"
  | "plan";

export interface EventRecordRef {
  kind: RecordRefKind;
  id: string;
}

export interface RunEvent {
  id: string;
  runId: string;
  sequence: number;
  stage: EventStage;
  status: EventStatus;
  elapsedMs: number;
  safeSummary: string;
  referencedRecords: EventRecordRef[];
  failureCode?: string | null;
}

export interface InvestigationSnapshot {
  contractId: typeof CONTRACT_ID;
  schemaVersion: typeof SCHEMA_VERSION;
  run: RunRecord;
  plan: ResearchPlan;
  approval: PlanApproval | null;
  factTraces: FactTraceRecord[];
  sources: SourceRevision[];
  anchors: Anchor[];
  claims: Claim[];
  observations: Observation[];
  analyses: Analysis[];
  links: EvidenceLink[];
  routes: EvidenceRoute[];
  scenarios: Scenario[];
  events: RunEvent[];
}
