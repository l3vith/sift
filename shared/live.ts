import type { BoundedCutResult, IndependentOriginsSummary } from "./engine.ts";
import type {
  Anchor,
  EvidenceGap,
  InvestigationSnapshot,
  PlanApproval,
  ResearchPlan,
  RunEvent,
  RunInput,
  RunLimits,
  RunRecord,
  RunStatus,
  SourceRevision,
} from "./types.ts";

export const LIVE_RECEIPT_VERSION = "sift.investigation.v1" as const;

export type LiveRunStatus = RunStatus | "running";

export interface RunEventMetrics {
  candidates: number;
  inspectedDocuments: number;
  verifiedCitations: number;
  rejectedCitations: number;
  searchRequests: number;
  modelCalls: number;
  gaps: number;
  elapsedMs: number;
}

export type LiveRunEvent = RunEvent & {
  action?: string | null;
  metrics?: RunEventMetrics | null;
};

export interface LiveValidatedAnswerClause {
  clauseId: string;
  text: string;
  claimId: string | null;
  kind: "empirical" | "attribution" | "methodological" | "definitional";
  role: "support" | "challenge" | "context" | "attribution";
  anchorIds: string[];
  routeIds: string[];
  modality: "asserted" | "possible" | "contested" | "conditional" | "reported";
  literalFallback: boolean;
}

export interface LiveRejectedAnswerClause {
  text: string;
  claimId: string | null;
  reasonCodes: string[];
  reason: string;
}

export interface LiveComparisonRow {
  rowId: string;
  sourceId: string;
  sourceTitle: string;
  canonicalUrl: string | null;
  analysisId: string | null;
  claimId: string;
  proposition: string;
  role: "support" | "challenge" | "context" | "attribution";
  anchorId: string;
  locator: string;
  verbatimExcerpt: string;
  dataUsed: Array<{
    observationId: string;
    label: string;
    independenceStatus: "confirmed_independent" | "shared" | "unknown";
    reusedFromObservationId: string | null;
    instrument: string | null;
    eventId: string | null;
    eventDate: string | null;
    sample: string | null;
    programId: string | null;
  }>;
  originStatus: "confirmed_independent" | "shared" | "unknown" | "none";
  interpretation: string;
  caveats: string[];
  scopeMatch: "accepted" | "provisional" | "rejected";
  scopeIssues: LiveScopeIssueCode[];
}

export type LiveScopeIssueCode =
  | "MODALITY_OVERREACH"
  | "ATTRIBUTION_NOT_EMPIRICAL"
  | "NEGATION_CONFLICT"
  | "YEAR_MISMATCH"
  | "UNIT_MISMATCH"
  | "IRRELEVANT_CITATION"
  | "EMPTY_EVIDENCE"
  | "ARGUMENT_ORDER_MISMATCH"
  | "NUMBER_BINDING_MISMATCH"
  | "DIRECTION_MISMATCH"
  | "QUALIFIER_DROPPED"
  | "UNSUPPORTED_QUALIFIER"
  | "EXACT_SPAN_MISMATCH";

export interface LiveOriginPairEvaluation {
  leftProposalId: string;
  rightProposalId: string;
  leftSourceId: string;
  rightSourceId: string;
  leftObservationId: string;
  rightObservationId: string;
  result: {
    status: "shared" | "distinct" | "unknown";
    anchorIds: string[];
    reason: string;
  };
}

export interface LiveUnknownItem {
  id: string;
  kind:
    | "unresolved_origin"
    | "unverified_primary"
    | "scope_uncertainty"
    | "missing_challenge"
    | "missing_evidence"
    | "unavailable_source"
    | "origin_matcher_unavailable"
    | "unlinked_clause_dropped";
  description: string;
  relatedIds: string[];
}

export interface LiveT04Gate {
  status: "passed" | "blocked";
  unseededPrimaryFound: boolean;
  citedPrimarySourceCount: number;
  verifiedCitationCount: number;
  runStatus: RunStatus;
  challengeQueryAttempted: boolean;
  challengeQueryStatus: "not_attempted" | "completed" | "partial" | "failed" | "canceled";
  verifiedAnchorCount: number;
  redactedTraceAvailable: boolean;
  telemetryStatus: "sent" | "missing_credentials" | "failed";
  blockers: string[];
}

export interface LiveT05Gate {
  status: "passed" | "blocked";
  snapshotValid: boolean;
  primaryGrounded: boolean;
  distinctDocumentCount: number;
  competingInterpretationFound: boolean;
  challengeQueryAttempted: boolean;
  noUnlinkedEmpiricalProse: boolean;
  usedLiteralFallback: boolean;
  originMatcherAvailable: boolean;
  originMatchCount: number;
  comparisonRowCount: number;
  unknownCount: number;
  blockers: string[];
}

export interface LiveScores {
  mode: "baseline" | "agent";
  primarySourceCount: number;
  citedPrimarySourceCount: number;
  secondarySourceCount: number;
  unknownSourceCount: number;
  ingestedDocumentCount: number;
  candidateCount: number;
  verifiedAnchorCount: number;
  citedCount: number;
  verifiedCitationCount: number;
  rejectedCitationCount: number;
  anchorValidity: number | null;
  challengeAttempted: boolean;
  challengeResultCount: number;
  untrustedSourceFlags: number;
  gapCount: number;
  searchRequests: number;
  modelCalls: number;
  modelRetries: number;
  elapsedMs: number;
  partialCoverage: boolean;
}

export interface LiveInvestigationSummary {
  runId: string;
  status: LiveRunStatus;
  startedAt: string;
  completedAt: string | null;
  question: string;
  title: string;
  live: boolean;
  sourceCount: number;
  eventCount: number;
  verifiedCitationCount: number;
}

export interface LiveInvestigationBundle {
  runId: string;
  status: LiveRunStatus;
  live: boolean;
  input: RunInput;
  plan: ResearchPlan;
  approval: PlanApproval | null;
  limits: RunLimits;
  run?: RunRecord;
  snapshot?: InvestigationSnapshot | null;
  events: LiveRunEvent[];
  answer: string | null;
  verifiedCitations: Array<{
    passageId: string;
    sourceId: string;
    role: "support" | "challenge" | "context" | "attribution";
    anchor: Anchor;
    replayVerified: true;
  }>;
  rejectedCitations: Array<{ passageId: string; reason: string; quoteSnippet: string }>;
  gaps: EvidenceGap[];
  scores?: LiveScores;
  gate?: LiveT04Gate;
  t05Gate?: LiveT05Gate | null;
  comparison: LiveComparisonRow[];
  originMatches?: LiveOriginPairEvaluation[];
  independentOrigins?: IndependentOriginsSummary | null;
  answerClauses: LiveValidatedAnswerClause[];
  rejectedAnswerClauses: LiveRejectedAnswerClause[];
  unknowns: LiveUnknownItem[];
  cuts: BoundedCutResult[];
  snapshotValid: boolean;
}

export interface AnchorContextSnippet {
  before: string | null;
  after: string | null;
  section: string | null;
}

export interface AnchorContextTable {
  caption: string | null;
  headers: string[];
  rowHeader: string | null;
  columnHeader: string;
  value: string;
  units: string | null;
  denominator: string | null;
  footnotes: string[];
}

export interface AnchorContextCues {
  previous: string | null;
  matched: string[];
  next: string | null;
}

export interface AnchorInspection {
  runId: string;
  anchor: Anchor;
  source: SourceRevision | null;
  author: string | null;
  openUrl: string | null;
  table: AnchorContextTable | null;
  context: AnchorContextSnippet | null;
  cues: AnchorContextCues | null;
  limitations: string[];
  available: boolean;
}

export interface ProposeResearchResponse {
  ok: true;
  executionMode: "live";
  status: "awaiting_approval";
  input: RunInput;
  plan: ResearchPlan;
  limits: RunLimits;
}

export interface RevisePlanResponse {
  ok: true;
  plan: ResearchPlan;
  limits: RunLimits;
  invalidatedApprovals: number;
}

export interface ApproveResearchResponse {
  ok: true;
  approval: PlanApproval;
}

export interface StartResearchResponse {
  ok: true;
  runId: string;
  status: "queued";
  limits: RunLimits;
}

export interface CancelResearchResponse {
  ok: true;
  canceled: boolean;
  status: LiveRunStatus;
}

export interface ListRunsResponse {
  ok: true;
  executionMode: "live";
  runs: LiveInvestigationSummary[];
}

export interface GetInvestigationResponse {
  ok: true;
  investigation: LiveInvestigationBundle;
}

export interface GetAnchorInspectionResponse {
  ok: true;
  inspection: AnchorInspection;
}

export interface RunStreamDonePayload {
  runId: string;
  status: LiveRunStatus;
  lastSequence: number;
}

export interface LiveInvestigationReceipt {
  receiptVersion: typeof LIVE_RECEIPT_VERSION;
  exportedAt: string;
  runId: string;
  question: string | null;
  plan?: ResearchPlan;
  snapshot: InvestigationSnapshot | null | undefined;
  answer: string | null;
  answerClauses: LiveValidatedAnswerClause[];
  rejectedAnswerClauses: LiveRejectedAnswerClause[];
  comparison: LiveComparisonRow[];
  unknowns: LiveUnknownItem[];
  cuts: BoundedCutResult[];
  gate?: LiveT04Gate;
  t05Gate?: LiveT05Gate | null;
}
