import { canonicalJson, computeWorkflowDigest, type DigestiblePlanContent } from "./digest.ts";
import { deriveAllRouteGroundings, evaluateScenario } from "./engine.ts";
import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  type AnchorLocator,
  type InvestigationSnapshot,
  type PlanApproval,
  type RecordRefKind,
  type ResearchPlan,
  type RunRecord,
  type TypedEndpoint,
} from "./types.ts";

export type ValidationErrorCode =
  | "INVALID_TYPE"
  | "INVALID_VERSION"
  | "MISSING_FIELD"
  | "INVALID_FORMAT"
  | "INVALID_LOCATOR"
  | "DUPLICATE_ID"
  | "DANGLING_REFERENCE"
  | "PROPOSED_LINK_IN_ROUTE"
  | "UNAPPROVED_EXECUTION"
  | "UNGROUNDED_CYCLE_CLAIM"
  | "INVALID_INVARIANT";

export interface ValidationIssue {
  path: string;
  code: ValidationErrorCode;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationIssue[] };

const RUN_MODES = new Set(["live", "local_pack", "fixture", "replay"]);
const RUN_STATUSES = new Set([
  "drafting",
  "awaiting_approval",
  "queued",
  "investigating",
  "verifying",
  "complete",
  "partial",
  "canceled",
  "failed",
]);
const ACTIVE_OR_DONE_STATUSES = new Set([
  "queued",
  "investigating",
  "verifying",
  "complete",
  "partial",
]);
const EXECUTION_EVENT_STAGES = new Set([
  "fetch",
  "extract",
  "verify",
  "origin_match",
  "route_compile",
  "scenario",
  "report",
]);
const GAP_KINDS = new Set([
  "missing_evidence",
  "unavailable_source",
  "budget_exhausted",
  "unverified_anchor",
  "unresolved_origin",
  "requires_reanalysis",
]);
const WORKFLOW_ACTIONS = new Set([
  "input",
  "recover_clip_context",
  "search",
  "compare_methods",
  "check_observation_overlap",
  "find_smallest_cut",
  "report",
]);
const APPROVAL_STATUSES = new Set(["pending", "approved", "rejected", "stale"]);
const FACT_TRANSFORMATIONS = new Set([
  "extract",
  "filter",
  "compare",
  "merge",
  "deduplicate",
  "synthesize",
  "drop",
]);
const FACT_DECISIONS = new Set(["retained", "dropped", "merged", "split"]);
const SOURCE_STATUSES = new Set([
  "accessible",
  "restricted",
  "unavailable",
  "hidden",
  "failed",
]);
const ANCHOR_VERIFICATIONS = new Set(["verified", "unverified", "failed"]);
const ACCESS_LEVELS = new Set(["direct", "indirect", "unverified"]);
const MEDIA_CHANNELS = new Set([
  "transcript",
  "audio",
  "visual_frame",
  "caption",
]);
const CLAIM_KINDS = new Set([
  "empirical",
  "attribution",
  "methodological",
  "definitional",
]);
const CLAIM_MODALITIES = new Set([
  "asserted",
  "possible",
  "contested",
  "conditional",
  "reported",
]);
const OBSERVATION_INDEPENDENCE = new Set([
  "confirmed_independent",
  "shared",
  "unknown",
]);
const ENDPOINT_KINDS = new Set([
  "source",
  "anchor",
  "observation",
  "analysis",
  "claim",
]);
const LINK_RELATIONS = new Set([
  "reports",
  "supports",
  "challenges",
  "uses_observation",
  "cites",
  "copies",
  "reanalyzes",
  "mentions",
  "contextualizes",
]);
const LINK_VALIDATION_STATES = new Set([
  "proposed",
  "accepted",
  "rejected",
  "provisional",
]);
const ROUTE_SIDES = new Set(["support", "challenge"]);
const ROUTE_KINDS = new Set(["empirical", "attribution", "copied_report"]);
const ROUTE_GROUNDING_STATUSES = new Set([
  "grounded",
  "ungrounded_cycle",
  "missing_leaf",
]);
const SCENARIO_MODES = new Set(["baseline", "simulation", "fresh_recheck"]);
const CLAUSE_STATUSES = new Set([
  "supported",
  "challenged",
  "disputed",
  "unresolved",
]);
const BROKEN_BY_KINDS = new Set([
  "source",
  "observation",
  "analysis",
  "anchor",
  "cycle",
]);
const EVENT_STAGES = new Set([
  "plan",
  "approval",
  "fetch",
  "extract",
  "verify",
  "origin_match",
  "route_compile",
  "scenario",
  "report",
]);
const EVENT_STATUSES = new Set([
  "started",
  "completed",
  "partial",
  "skipped",
  "failed",
  "canceled",
]);
const RECORD_REF_KINDS = new Set<RecordRefKind>([
  "source",
  "anchor",
  "claim",
  "observation",
  "analysis",
  "link",
  "route",
  "scenario",
  "fact_trace",
  "plan",
]);

function safeDescribe(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return `${value}`;
  }
  return typeof value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min;
}

function isFiniteAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min;
}

function pushError(
  errors: ValidationIssue[],
  path: string,
  code: ValidationErrorCode,
  message: string,
): void {
  errors.push({ path, code, message });
}

function checkEnum(
  errors: ValidationIssue[],
  value: unknown,
  allowed: ReadonlySet<string>,
  path: string,
  label: string,
): boolean {
  if (typeof value !== "string" || !allowed.has(value)) {
    pushError(
      errors,
      path,
      "INVALID_TYPE",
      `${label} must be one of: ${Array.from(allowed).join(", ")} (got ${safeDescribe(value)}).`,
    );
    return false;
  }
  return true;
}

function checkOptionalNullableNonEmptyString(
  errors: ValidationIssue[],
  value: unknown,
  path: string,
  label: string,
): boolean {
  if (value === undefined || value === null) return true;
  if (!isNonEmptyString(value)) {
    pushError(
      errors,
      path,
      "INVALID_TYPE",
      `${label} must be a non-empty string, null, or undefined (got ${safeDescribe(value)}).`,
    );
    return false;
  }
  return true;
}

function checkOptionalNullableString(
  errors: ValidationIssue[],
  value: unknown,
  path: string,
  label: string,
): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") {
    pushError(
      errors,
      path,
      "INVALID_TYPE",
      `${label} must be a string, null, or undefined (got ${safeDescribe(value)}).`,
    );
    return false;
  }
  return true;
}

function checkStringArray(
  errors: ValidationIssue[],
  value: unknown,
  path: string,
  nonEmptyItems = true,
): value is string[] {
  if (!Array.isArray(value)) {
    pushError(
      errors,
      path,
      "INVALID_TYPE",
      `Expected an array of strings (got ${safeDescribe(value)}).`,
    );
    return false;
  }
  let valid = true;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (
      typeof item !== "string" ||
      (nonEmptyItems && item.trim().length === 0)
    ) {
      pushError(
        errors,
        `${path}[${i}]`,
        "INVALID_TYPE",
        nonEmptyItems
          ? "Expected a non-empty string."
          : "Expected a string.",
      );
      valid = false;
    }
  }
  return valid;
}

function validateLocator(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): raw is AnchorLocator {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_LOCATOR", "Locator must be an object.");
    return false;
  }

  switch (raw.kind) {
    case "pdf": {
      if (!isIntAtLeast(raw.page, 1)) {
        pushError(
          errors,
          `${path}.page`,
          "INVALID_LOCATOR",
          "PDF page must be a 1-based integer.",
        );
      }
      if (raw.printedFolio !== undefined && !isStringOrNull(raw.printedFolio)) {
        pushError(
          errors,
          `${path}.printedFolio`,
          "INVALID_LOCATOR",
          "printedFolio must be a string or null.",
        );
      }
      if (raw.box !== undefined && raw.box !== null) {
        if (!isPlainObject(raw.box)) {
          pushError(
            errors,
            `${path}.box`,
            "INVALID_LOCATOR",
            "PDF bounding box must be an object.",
          );
        } else {
          const { x, y, width, height } = raw.box;
          const validCoords =
            typeof x === "number" &&
            typeof y === "number" &&
            typeof width === "number" &&
            typeof height === "number" &&
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            Number.isFinite(width) &&
            Number.isFinite(height) &&
            x >= 0 &&
            y >= 0 &&
            width > 0 &&
            height > 0 &&
            x + width <= 1.0001 &&
            y + height <= 1.0001;
          if (!validCoords) {
            pushError(
              errors,
              `${path}.box`,
              "INVALID_LOCATOR",
              "PDF box must use normalized coordinates in [0, 1] with positive width and height.",
            );
          }
        }
      }
      return true;
    }

    case "html": {
      if (!isNonEmptyString(raw.heading)) {
        pushError(
          errors,
          `${path}.heading`,
          "INVALID_LOCATOR",
          "HTML locator requires a non-empty heading.",
        );
      }
      if (!isIntAtLeast(raw.startOffset, 0)) {
        pushError(
          errors,
          `${path}.startOffset`,
          "INVALID_LOCATOR",
          "HTML startOffset must be a non-negative integer.",
        );
      }
      if (
        !isIntAtLeast(raw.endOffset, 0) ||
        (typeof raw.startOffset === "number" && raw.endOffset < raw.startOffset)
      ) {
        pushError(
          errors,
          `${path}.endOffset`,
          "INVALID_LOCATOR",
          "HTML endOffset must be an integer >= startOffset.",
        );
      }
      return true;
    }

    case "media": {
      if (!isIntAtLeast(raw.startMs, 0)) {
        pushError(
          errors,
          `${path}.startMs`,
          "INVALID_LOCATOR",
          "Media startMs must be a non-negative integer.",
        );
      }
      if (
        !isIntAtLeast(raw.endMs, 1) ||
        (typeof raw.startMs === "number" && raw.endMs <= raw.startMs)
      ) {
        pushError(
          errors,
          `${path}.endMs`,
          "INVALID_LOCATOR",
          "Media endMs must be an integer > startMs.",
        );
      }
      if (
        raw.frameTimeMs !== undefined &&
        raw.frameTimeMs !== null &&
        !isIntAtLeast(raw.frameTimeMs, 0)
      ) {
        pushError(
          errors,
          `${path}.frameTimeMs`,
          "INVALID_LOCATOR",
          "Media frameTimeMs must be a non-negative integer or null.",
        );
      }
      if (
        raw.sourceTimeMs !== undefined &&
        raw.sourceTimeMs !== null &&
        !isIntAtLeast(raw.sourceTimeMs, 0)
      ) {
        pushError(
          errors,
          `${path}.sourceTimeMs`,
          "INVALID_LOCATOR",
          "Media sourceTimeMs must be a non-negative integer or null.",
        );
      }
      if (
        raw.channel !== undefined &&
        (typeof raw.channel !== "string" || !MEDIA_CHANNELS.has(raw.channel))
      ) {
        pushError(
          errors,
          `${path}.channel`,
          "INVALID_LOCATOR",
          `Media channel must be one of: ${Array.from(MEDIA_CHANNELS).join(", ")} (got ${safeDescribe(raw.channel)}).`,
        );
      }
      return true;
    }

    case "table": {
      if (
        raw.page !== undefined &&
        raw.page !== null &&
        !isIntAtLeast(raw.page, 1)
      ) {
        pushError(
          errors,
          `${path}.page`,
          "INVALID_LOCATOR",
          "Table page must be a 1-based integer or null.",
        );
      }
      checkOptionalNullableString(
        errors,
        raw.heading,
        `${path}.heading`,
        "Table heading",
      );
      checkOptionalNullableString(
        errors,
        raw.tableId,
        `${path}.tableId`,
        "Table tableId",
      );
      if (!isIntAtLeast(raw.row, 0)) {
        pushError(
          errors,
          `${path}.row`,
          "INVALID_LOCATOR",
          "Table row must be an integer >= 0.",
        );
      }
      if (!isIntAtLeast(raw.column, 0)) {
        pushError(
          errors,
          `${path}.column`,
          "INVALID_LOCATOR",
          "Table column must be an integer >= 0.",
        );
      }
      checkOptionalNullableString(
        errors,
        raw.rowHeader,
        `${path}.rowHeader`,
        "Table rowHeader",
      );
      if (!isNonEmptyString(raw.columnHeader)) {
        pushError(
          errors,
          `${path}.columnHeader`,
          "INVALID_LOCATOR",
          "Table locator requires a non-empty columnHeader.",
        );
      }
      if (!isStringOrNull(raw.units)) {
        pushError(
          errors,
          `${path}.units`,
          "INVALID_LOCATOR",
          "Table units must be a string or null.",
        );
      }
      checkOptionalNullableString(
        errors,
        raw.denominator,
        `${path}.denominator`,
        "Table denominator",
      );
      if (raw.footnotes !== undefined) {
        checkStringArray(errors, raw.footnotes, `${path}.footnotes`, false);
      }
      return true;
    }

    default:
      pushError(
        errors,
        `${path}.kind`,
        "INVALID_LOCATOR",
        "Locator kind must be pdf, html, media, or table.",
      );
      return false;
  }
}

function registerUniqueIds(
  errors: ValidationIssue[],
  items: unknown,
  path: string,
  validateItem: (item: unknown, itemPath: string) => void,
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(items)) {
    pushError(errors, path, "INVALID_TYPE", `${path} must be an array.`);
    return ids;
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemPath = `${path}[${i}]`;
    validateItem(item, itemPath);
    if (isPlainObject(item) && isNonEmptyString(item.id)) {
      if (ids.has(item.id)) {
        pushError(
          errors,
          `${itemPath}.id`,
          "DUPLICATE_ID",
          `Duplicate id "${item.id}" in ${path}.`,
        );
      } else {
        ids.add(item.id);
      }
    }
  }
  return ids;
}

function checkRef(
  errors: ValidationIssue[],
  id: string,
  targetSet: ReadonlySet<string>,
  path: string,
  targetLabel: string,
): void {
  if (!targetSet.has(id)) {
    pushError(
      errors,
      path,
      "DANGLING_REFERENCE",
      `Dangling reference "${id}" does not exist in ${targetLabel}.`,
    );
  }
}

function checkRefArray(
  errors: ValidationIssue[],
  ids: unknown,
  targetSet: ReadonlySet<string>,
  path: string,
  targetLabel: string,
): void {
  if (!Array.isArray(ids)) return;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (typeof id === "string") {
      checkRef(errors, id, targetSet, `${path}[${i}]`, targetLabel);
    }
  }
}

function hasExecutionArtifacts(raw: Record<string, unknown>): boolean {
  if (Array.isArray(raw.events)) {
    for (const ev of raw.events) {
      if (
        isPlainObject(ev) &&
        typeof ev.stage === "string" &&
        EXECUTION_EVENT_STAGES.has(ev.stage) &&
        ev.status !== "skipped"
      ) {
        return true;
      }
    }
  }
  if (isPlainObject(raw.run) && isPlainObject(raw.run.usage)) {
    const u = raw.run.usage;
    for (const k of [
      "citationHops",
      "inspectedDocuments",
      "searchRequests",
      "modelCalls",
    ]) {
      if (typeof u[k] === "number" && u[k] > 0) {
        return true;
      }
    }
  }
  if (Array.isArray(raw.sources) && raw.sources.length > 0) return true;
  if (Array.isArray(raw.anchors) && raw.anchors.length > 0) return true;
  if (Array.isArray(raw.routes) && raw.routes.length > 0) return true;
  return false;
}

function isDigestiblePlan(plan: Record<string, unknown>): boolean {
  if (
    typeof plan.scope !== "string" ||
    !Array.isArray(plan.clauses) ||
    !Array.isArray(plan.unresolvedTerms) ||
    !isPlainObject(plan.settings) ||
    typeof plan.settings.setup !== "boolean" ||
    typeof plan.settings.otherInstruments !== "boolean" ||
    typeof plan.settings.earlyFilter !== "boolean" ||
    !isPlainObject(plan.workflow) ||
    !Array.isArray(plan.workflow.nodes) ||
    !Array.isArray(plan.workflow.edges)
  ) {
    return false;
  }
  for (const n of plan.workflow.nodes) {
    if (
      !isPlainObject(n) ||
      typeof n.id !== "string" ||
      typeof n.action !== "string" ||
      typeof n.label !== "string" ||
      !isPlainObject(n.options)
    ) {
      return false;
    }
  }
  for (const e of plan.workflow.edges) {
    if (
      !isPlainObject(e) ||
      typeof e.id !== "string" ||
      typeof e.sourceNodeId !== "string" ||
      typeof e.sourcePort !== "string" ||
      typeof e.targetNodeId !== "string" ||
      typeof e.targetPort !== "string"
    ) {
      return false;
    }
  }
  return true;
}

function normalizeClauseChange(value: Record<string, unknown>) {
  const sortedIds = (ids: unknown) => Array.isArray(ids) ? [...ids].sort() : ids;
  const brokenRoutes = Array.isArray(value.brokenRoutes)
    ? value.brokenRoutes.map((route) => ({
        ...route,
        brokenByIds: sortedIds(route.brokenByIds),
      })).sort((a, b) => a.routeId.localeCompare(b.routeId))
    : value.brokenRoutes;
  return {
    ...value,
    survivingSupportRouteIds: sortedIds(value.survivingSupportRouteIds),
    survivingChallengeRouteIds: sortedIds(value.survivingChallengeRouteIds),
    brokenRoutes,
  };
}

/**
 * Validates a full versioned Sift evidence snapshot, including all PLAN section 5
 * record shapes, typed locators, plan content digest and approval binding, fact
 * traces, derived route grounding and cycles, scenario recomputation, and
 * cross-record referential integrity.
 */
export function validateInvestigationSnapshot(
  raw: unknown,
): ValidationResult<InvestigationSnapshot> {
  const errors: ValidationIssue[] = [];

  if (!isPlainObject(raw)) {
    pushError(errors, "$", "INVALID_TYPE", "Snapshot root must be an object.");
    return { ok: false, errors };
  }

  if (raw.contractId !== CONTRACT_ID) {
    pushError(
      errors,
      "$.contractId",
      "INVALID_VERSION",
      `contractId must equal "${CONTRACT_ID}".`,
    );
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    pushError(
      errors,
      "$.schemaVersion",
      "INVALID_VERSION",
      `schemaVersion must equal ${SCHEMA_VERSION}.`,
    );
  }

  validateRun(errors, raw.run, "$.run");
  validatePlan(errors, raw.plan, "$.plan");
  if (raw.approval !== null) {
    validateApproval(errors, raw.approval, "$.approval");
  }

  const sourceIds = registerUniqueIds(
    errors,
    raw.sources,
    "$.sources",
    (item, p) => validateSource(errors, item, p),
  );
  const anchorIds = registerUniqueIds(
    errors,
    raw.anchors,
    "$.anchors",
    (item, p) => validateAnchor(errors, item, p),
  );
  const claimIds = registerUniqueIds(
    errors,
    raw.claims,
    "$.claims",
    (item, p) => validateClaim(errors, item, p),
  );
  const observationIds = registerUniqueIds(
    errors,
    raw.observations,
    "$.observations",
    (item, p) => validateObservation(errors, item, p),
  );
  const analysisIds = registerUniqueIds(
    errors,
    raw.analyses,
    "$.analyses",
    (item, p) => validateAnalysis(errors, item, p),
  );
  const linkIds = registerUniqueIds(
    errors,
    raw.links,
    "$.links",
    (item, p) => validateLink(errors, item, p),
  );
  const routeIds = registerUniqueIds(
    errors,
    raw.routes,
    "$.routes",
    (item, p) => validateRoute(errors, item, p),
  );
  const factTraceIds = registerUniqueIds(
    errors,
    raw.factTraces,
    "$.factTraces",
    (item, p) => validateFactTrace(errors, item, p),
  );
  const scenarioIds = registerUniqueIds(
    errors,
    raw.scenarios,
    "$.scenarios",
    (item, p) => validateScenario(errors, item, p),
  );
  registerUniqueIds(errors, raw.events, "$.events", (item, p) =>
    validateEvent(errors, item, p),
  );

  const recordsHaveValidShapes = errors.length === 0;

  const collectionByEndpointKind: Record<
    TypedEndpoint["kind"],
    ReadonlySet<string>
  > = {
    source: sourceIds,
    anchor: anchorIds,
    observation: observationIds,
    analysis: analysisIds,
    claim: claimIds,
  };

  const collectionByRecordRefKind: Record<RecordRefKind, ReadonlySet<string>> = {
    source: sourceIds,
    anchor: anchorIds,
    claim: claimIds,
    observation: observationIds,
    analysis: analysisIds,
    link: linkIds,
    route: routeIds,
    scenario: scenarioIds,
    fact_trace: factTraceIds,
    plan:
      isPlainObject(raw.plan) && isNonEmptyString(raw.plan.id)
        ? new Set([raw.plan.id])
        : new Set(),
  };

  // Cross-reference & invariant checks
  if (isPlainObject(raw.run) && isPlainObject(raw.plan)) {
    if (
      isNonEmptyString(raw.run.planId) &&
      isNonEmptyString(raw.plan.id) &&
      raw.run.planId !== raw.plan.id
    ) {
      pushError(
        errors,
        "$.run.planId",
        "DANGLING_REFERENCE",
        `Run planId "${raw.run.planId}" does not match plan.id "${raw.plan.id}".`,
      );
    }
    if (Array.isArray(raw.run.gaps)) {
      for (let i = 0; i < raw.run.gaps.length; i++) {
        const gap = raw.run.gaps[i];
        if (isPlainObject(gap) && isNonEmptyString(gap.clauseId)) {
          checkRef(
            errors,
            gap.clauseId,
            claimIds,
            `$.run.gaps[${i}].clauseId`,
            "claims",
          );
        }
      }
    }
  }

  // Plan digest binding & approval enforcement
  if (isPlainObject(raw.plan) && isDigestiblePlan(raw.plan)) {
    const actualDigest = computeWorkflowDigest(
      raw.plan as unknown as DigestiblePlanContent,
    );
    if (raw.plan.workflowDigest !== actualDigest) {
      pushError(
        errors,
        "$.plan.workflowDigest",
        "INVALID_INVARIANT",
        `Plan workflowDigest "${safeDescribe(raw.plan.workflowDigest)}" does not match computed plan content digest "${actualDigest}".`,
      );
      if (isPlainObject(raw.approval) && raw.approval.status === "approved") {
        pushError(
          errors,
          "$.approval.workflowDigest",
          "UNAPPROVED_EXECUTION",
          "PlanApproval cannot remain valid when workflow content or options changed.",
        );
      }
    }
  }

  if (isPlainObject(raw.run) && isPlainObject(raw.plan)) {
    const runStatus = typeof raw.run.status === "string" ? raw.run.status : "";
    const executed =
      ACTIVE_OR_DONE_STATUSES.has(runStatus) || hasExecutionArtifacts(raw);

    if (executed) {
      if (!isPlainObject(raw.approval)) {
        pushError(
          errors,
          "$.approval",
          "UNAPPROVED_EXECUTION",
          `Run in status "${runStatus}" with execution activity requires an approved PlanApproval record.`,
        );
      } else {
        if (raw.approval.status !== "approved") {
          pushError(
            errors,
            "$.approval.status",
            "UNAPPROVED_EXECUTION",
            `Run in status "${runStatus}" cannot proceed with approval status ${safeDescribe(raw.approval.status)}.`,
          );
        }
        if (raw.approval.planId !== raw.plan.id) {
          pushError(
            errors,
            "$.approval.planId",
            "UNAPPROVED_EXECUTION",
            "PlanApproval planId does not match the current plan.",
          );
        }
        if (raw.approval.planRevision !== raw.plan.revision) {
          pushError(
            errors,
            "$.approval.planRevision",
            "UNAPPROVED_EXECUTION",
            "PlanApproval planRevision is stale for the current plan revision.",
          );
        }
        if (raw.approval.workflowDigest !== raw.plan.workflowDigest) {
          pushError(
            errors,
            "$.approval.workflowDigest",
            "UNAPPROVED_EXECUTION",
            "PlanApproval workflowDigest does not match the current plan workflowDigest.",
          );
        }
      }
    } else if (isPlainObject(raw.approval)) {
      if (
        isNonEmptyString(raw.approval.planId) &&
        isNonEmptyString(raw.plan.id) &&
        raw.approval.planId !== raw.plan.id
      ) {
        pushError(
          errors,
          "$.approval.planId",
          "DANGLING_REFERENCE",
          "PlanApproval references an unknown planId.",
        );
      }
    }
  }

  // Fact trace cross-references
  if (Array.isArray(raw.factTraces)) {
    for (let i = 0; i < raw.factTraces.length; i++) {
      const ft = raw.factTraces[i];
      if (isPlainObject(ft) && isNonEmptyString(ft.sourceAnchorId)) {
        checkRef(
          errors,
          ft.sourceAnchorId,
          anchorIds,
          `$.factTraces[${i}].sourceAnchorId`,
          "anchors",
        );
      }
    }
  }

  // Anchor -> SourceRevision
  if (Array.isArray(raw.anchors)) {
    for (let i = 0; i < raw.anchors.length; i++) {
      const anchor = raw.anchors[i];
      if (isPlainObject(anchor) && isNonEmptyString(anchor.sourceRevisionId)) {
        checkRef(
          errors,
          anchor.sourceRevisionId,
          sourceIds,
          `$.anchors[${i}].sourceRevisionId`,
          "sources",
        );
      }
    }
  }

  // Observation reuse has one parent per record and must terminate at an origin.
  const reusedFrom = new Map<string, { parentId: string; path: string }>();
  // Observation -> Anchor & Observation
  if (Array.isArray(raw.observations)) {
    for (let i = 0; i < raw.observations.length; i++) {
      const obs = raw.observations[i];
      if (!isPlainObject(obs)) continue;
      checkRefArray(
        errors,
        obs.identityAnchorIds,
        anchorIds,
        `$.observations[${i}].identityAnchorIds`,
        "anchors",
      );
      if (isNonEmptyString(obs.reusedFromObservationId)) {
        if (obs.reusedFromObservationId === obs.id) {
          pushError(
            errors,
            `$.observations[${i}].reusedFromObservationId`,
            "INVALID_INVARIANT",
            "Observation cannot reuse itself.",
          );
        } else {
          if (isNonEmptyString(obs.id)) {
            reusedFrom.set(obs.id, {
              parentId: obs.reusedFromObservationId,
              path: `$.observations[${i}].reusedFromObservationId`,
            });
          }
          checkRef(
            errors,
            obs.reusedFromObservationId,
            observationIds,
            `$.observations[${i}].reusedFromObservationId`,
            "observations",
          );
        }
      }
    }
  }

  const checkedReuseIds = new Set<string>();
  for (const id of reusedFrom.keys()) {
    const path = new Set<string>();
    let current = id;
    while (!checkedReuseIds.has(current)) {
      const reuse = reusedFrom.get(current);
      if (!reuse) break;
      if (path.has(current)) {
        pushError(errors, reuse.path, "INVALID_INVARIANT", "Observation reuse contains a cycle.");
        break;
      }
      path.add(current);
      current = reuse.parentId;
    }
    for (const member of path) checkedReuseIds.add(member);
  }

  // Analysis -> Observation & Anchor
  const analysisById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw.analyses)) {
    for (let i = 0; i < raw.analyses.length; i++) {
      const analysis = raw.analyses[i];
      if (!isPlainObject(analysis)) continue;
      if (isNonEmptyString(analysis.id)) {
        analysisById.set(analysis.id, analysis);
      }
      checkRefArray(
        errors,
        analysis.requiredObservationIds,
        observationIds,
        `$.analyses[${i}].requiredObservationIds`,
        "observations",
      );
      checkRefArray(
        errors,
        analysis.methodAnchorIds,
        anchorIds,
        `$.analyses[${i}].methodAnchorIds`,
        "anchors",
      );
      if (Array.isArray(analysis.subresults)) {
        for (let j = 0; j < analysis.subresults.length; j++) {
          const sub = analysis.subresults[j];
          if (!isPlainObject(sub)) continue;
          checkRefArray(
            errors,
            sub.requiredObservationIds,
            observationIds,
            `$.analyses[${i}].subresults[${j}].requiredObservationIds`,
            "observations",
          );
          checkRefArray(
            errors,
            sub.anchorIds,
            anchorIds,
            `$.analyses[${i}].subresults[${j}].anchorIds`,
            "anchors",
          );
        }
      }
    }
  }

  // Links -> Endpoints, Anchors, CopiedFromLink
  const linkById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw.links)) {
    for (let i = 0; i < raw.links.length; i++) {
      const link = raw.links[i];
      if (!isPlainObject(link)) continue;
      if (isNonEmptyString(link.id)) {
        linkById.set(link.id, link);
      }
      if (
        isPlainObject(link.from) &&
        typeof link.from.kind === "string" &&
        ENDPOINT_KINDS.has(link.from.kind) &&
        isNonEmptyString(link.from.id)
      ) {
        checkRef(
          errors,
          link.from.id,
          collectionByEndpointKind[link.from.kind as TypedEndpoint["kind"]],
          `$.links[${i}].from.id`,
          `${link.from.kind}s`,
        );
      }
      if (
        isPlainObject(link.to) &&
        typeof link.to.kind === "string" &&
        ENDPOINT_KINDS.has(link.to.kind) &&
        isNonEmptyString(link.to.id)
      ) {
        checkRef(
          errors,
          link.to.id,
          collectionByEndpointKind[link.to.kind as TypedEndpoint["kind"]],
          `$.links[${i}].to.id`,
          `${link.to.kind}s`,
        );
      }
      checkRefArray(
        errors,
        link.anchorIds,
        anchorIds,
        `$.links[${i}].anchorIds`,
        "anchors",
      );
      if (isNonEmptyString(link.copiedFromLinkId)) {
        if (link.copiedFromLinkId === link.id) {
          pushError(
            errors,
            `$.links[${i}].copiedFromLinkId`,
            "INVALID_INVARIANT",
            "Link cannot copy itself.",
          );
        } else {
          checkRef(
            errors,
            link.copiedFromLinkId,
            linkIds,
            `$.links[${i}].copiedFromLinkId`,
            "links",
          );
        }
      }
    }
  }

  // Routes -> Claims, Anchors, Observations, Analyses, Accepted Links, Grounding & Cycles
  const routeById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw.routes)) {
    for (const r of raw.routes) {
      if (isPlainObject(r) && isNonEmptyString(r.id)) {
        routeById.set(r.id, r);
      }
    }

    const derivedGroundings = recordsHaveValidShapes
      ? deriveAllRouteGroundings(raw as unknown as InvestigationSnapshot)
      : undefined;

    for (let i = 0; i < raw.routes.length; i++) {
      const route = raw.routes[i];
      if (!isPlainObject(route)) continue;
      const routePath = `$.routes[${i}]`;

      if (isNonEmptyString(route.claimId)) {
        checkRef(
          errors,
          route.claimId,
          claimIds,
          `${routePath}.claimId`,
          "claims",
        );
      }
      checkRefArray(
        errors,
        route.requiredAnchorIds,
        anchorIds,
        `${routePath}.requiredAnchorIds`,
        "anchors",
      );
      checkRefArray(
        errors,
        route.requiredObservationIds,
        observationIds,
        `${routePath}.requiredObservationIds`,
        "observations",
      );
      checkRefArray(
        errors,
        route.requiredAnalysisIds,
        analysisIds,
        `${routePath}.requiredAnalysisIds`,
        "analyses",
      );
      checkRefArray(
        errors,
        route.requiredLinkIds,
        linkIds,
        `${routePath}.requiredLinkIds`,
        "links",
      );

      // Joint analysis requirements must not be bypassed by omitting route.requiredObservationIds
      if (
        Array.isArray(route.requiredAnalysisIds) &&
        Array.isArray(route.requiredObservationIds)
      ) {
        const routeObsSet = new Set(
          route.requiredObservationIds.filter(
            (x): x is string => typeof x === "string",
          ),
        );
        for (const anaId of route.requiredAnalysisIds) {
          if (typeof anaId !== "string") continue;
          const ana = analysisById.get(anaId);
          if (ana && Array.isArray(ana.requiredObservationIds)) {
            for (const reqObs of ana.requiredObservationIds) {
              if (typeof reqObs === "string" && !routeObsSet.has(reqObs)) {
                pushError(
                  errors,
                  `${routePath}.requiredObservationIds`,
                  "INVALID_INVARIANT",
                  `Route "${safeDescribe(route.id)}" requires analysis "${anaId}" whose required observation "${reqObs}" is omitted from route.requiredObservationIds.`,
                );
              }
            }
          }
        }
      }

      if (Array.isArray(route.requiredLinkIds)) {
        for (let j = 0; j < route.requiredLinkIds.length; j++) {
          const linkId = route.requiredLinkIds[j];
          if (typeof linkId !== "string") continue;
          const targetLink = linkById.get(linkId);
          if (targetLink && targetLink.validationState !== "accepted") {
            pushError(
              errors,
              `${routePath}.requiredLinkIds[${j}]`,
              "PROPOSED_LINK_IN_ROUTE",
              `Link "${linkId}" has validationState ${safeDescribe(targetLink.validationState)} and cannot become an accepted route.`,
            );
          }
        }
      }

      if (isNonEmptyString(route.copiedFromRouteId)) {
        if (route.copiedFromRouteId === route.id) {
          pushError(
            errors,
            `${routePath}.copiedFromRouteId`,
            "INVALID_INVARIANT",
            "Route cannot copy itself.",
          );
        } else {
          checkRef(
            errors,
            route.copiedFromRouteId,
            routeIds,
            `${routePath}.copiedFromRouteId`,
            "routes",
          );
        }
      }

      if (Array.isArray(route.upstreamRouteIds)) {
        for (let j = 0; j < route.upstreamRouteIds.length; j++) {
          const upId = route.upstreamRouteIds[j];
          if (typeof upId === "string") {
            checkRef(
              errors,
              upId,
              routeIds,
              `${routePath}.upstreamRouteIds[${j}]`,
              "routes",
            );
          }
        }
      }

      if (isPlainObject(route.grounding)) {
        checkRefArray(
          errors,
          route.grounding.leafAnchorIds,
          anchorIds,
          `${routePath}.grounding.leafAnchorIds`,
          "anchors",
        );
        if (isNonEmptyString(route.grounding.externalGroundedRouteId)) {
          if (route.grounding.externalGroundedRouteId === route.id) {
            pushError(
              errors,
              `${routePath}.grounding.externalGroundedRouteId`,
              "INVALID_INVARIANT",
              "externalGroundedRouteId must reference a distinct route.",
            );
          } else {
            checkRef(
              errors,
              route.grounding.externalGroundedRouteId,
              routeIds,
              `${routePath}.grounding.externalGroundedRouteId`,
              "routes",
            );
          }
        }

        const leafCount = Array.isArray(route.grounding.leafAnchorIds)
          ? route.grounding.leafAnchorIds.length
          : 0;
        const derived = isNonEmptyString(route.id)
          ? derivedGroundings?.get(route.id)
          : undefined;
        const derivedLeafSet = new Set(derived?.reachableLeafAnchorIds ?? []);
        if (derived?.invalidUpstreamRouteIds.length) {
          pushError(
            errors,
            `${routePath}.upstreamRouteIds`,
            "INVALID_INVARIANT",
            `Unvalidated upstream premises: ${derived.invalidUpstreamRouteIds.join(", ")}.`,
          );
        }
        if (route.routeKind === "copied_report" && derived && !derived.directAnchorsValid) {
          pushError(errors, routePath, "INVALID_INVARIANT", derived.invalidReasons.join(" "));
        }

        if (route.grounding.status === "grounded") {
          if (leafCount === 0) {
            pushError(
              errors,
              `${routePath}.grounding.leafAnchorIds`,
              "UNGROUNDED_CYCLE_CLAIM",
              "A grounded route must terminate in at least one grounded leaf anchor.",
            );
          }
          if (derived) {
            if (!derived.directAnchorsValid || !derived.directLinksValid) {
              pushError(
                errors,
                `${routePath}.grounding.status`,
                "UNGROUNDED_CYCLE_CLAIM",
                `Route cannot be grounded: ${derived.invalidReasons.join(" ")}`,
              );
            } else if (derived.reachableLeafAnchorIds.length === 0) {
              pushError(
                errors,
                `${routePath}.grounding.status`,
                "UNGROUNDED_CYCLE_CLAIM",
                "Route claims grounded status without any verified accessible leaf path.",
              );
            }
            if (Array.isArray(route.grounding.leafAnchorIds)) {
              for (let j = 0; j < route.grounding.leafAnchorIds.length; j++) {
                const leafId = route.grounding.leafAnchorIds[j];
                if (typeof leafId === "string" && !derivedLeafSet.has(leafId)) {
                  pushError(
                    errors,
                    `${routePath}.grounding.leafAnchorIds[${j}]`,
                    "UNGROUNDED_CYCLE_CLAIM",
                    `Asserted leaf anchor "${leafId}" is not a verified accessible leaf reachable from this route's premises.`,
                  );
                }
              }
            }
            if (derived.cycleDetected && route.grounding.cycleDetected !== true) {
              pushError(
                errors,
                `${routePath}.grounding.cycleDetected`,
                "UNGROUNDED_CYCLE_CLAIM",
                "Route participates in a cycle and must record cycleDetected = true.",
              );
            }
          }
          if (derivedGroundings && isNonEmptyString(route.grounding.externalGroundedRouteId)) {
            const extDerived = derivedGroundings.get(
              route.grounding.externalGroundedRouteId,
            );
            if (!extDerived || extDerived.derivedStatus !== "grounded") {
              pushError(
                errors,
                `${routePath}.grounding.externalGroundedRouteId`,
                "UNGROUNDED_CYCLE_CLAIM",
                `externalGroundedRouteId "${route.grounding.externalGroundedRouteId}" is not grounded.`,
              );
            }
          }
        } else if (route.grounding.status === "ungrounded_cycle") {
          if (route.grounding.cycleDetected !== true) {
            pushError(
              errors,
              `${routePath}.grounding.cycleDetected`,
              "UNGROUNDED_CYCLE_CLAIM",
              "An ungrounded_cycle route must record cycleDetected = true.",
            );
          }
          if (leafCount > 0) {
            pushError(
              errors,
              `${routePath}.grounding.leafAnchorIds`,
              "UNGROUNDED_CYCLE_CLAIM",
              "An ungrounded_cycle route cannot declare grounded leaf anchors.",
            );
          }
        } else if (route.grounding.status === "missing_leaf" && leafCount > 0) {
          pushError(
            errors,
            `${routePath}.grounding.leafAnchorIds`,
            "UNGROUNDED_CYCLE_CLAIM",
            "A missing_leaf route cannot declare grounded leaf anchors.",
          );
        }
      }
    }
  }

  // Scenarios -> Sources, Observations, Analyses, Claims, Routes + deterministic recomputation
  if (Array.isArray(raw.scenarios)) {
    const runSnapshotVersion = isPlainObject(raw.run)
      ? raw.run.snapshotVersion
      : undefined;
    for (let i = 0; i < raw.scenarios.length; i++) {
      const scenario = raw.scenarios[i];
      if (!isPlainObject(scenario)) continue;
      const sPath = `$.scenarios[${i}]`;

      if (
        typeof runSnapshotVersion === "number" &&
        typeof scenario.baselineVersion === "number" &&
        scenario.baselineVersion !== runSnapshotVersion
      ) {
        pushError(
          errors,
          `${sPath}.baselineVersion`,
          "INVALID_VERSION",
          `Scenario baselineVersion (${scenario.baselineVersion}) must match run.snapshotVersion (${runSnapshotVersion}).`,
        );
      }
      if (scenario.mode === "baseline") {
        if (
          (Array.isArray(scenario.hiddenSourceIds) &&
            scenario.hiddenSourceIds.length > 0) ||
          (Array.isArray(scenario.excludedObservationIds) &&
            scenario.excludedObservationIds.length > 0) ||
          (Array.isArray(scenario.excludedAnalysisIds) &&
            scenario.excludedAnalysisIds.length > 0)
        ) {
          pushError(
            errors,
            `${sPath}.mode`,
            "INVALID_INVARIANT",
            "Baseline scenario cannot contain hidden sources or excluded observations/analyses.",
          );
        }
      }

      checkRefArray(
        errors,
        scenario.hiddenSourceIds,
        sourceIds,
        `${sPath}.hiddenSourceIds`,
        "sources",
      );
      checkRefArray(
        errors,
        scenario.excludedObservationIds,
        observationIds,
        `${sPath}.excludedObservationIds`,
        "observations",
      );
      checkRefArray(
        errors,
        scenario.excludedAnalysisIds,
        analysisIds,
        `${sPath}.excludedAnalysisIds`,
        "analyses",
      );

      const allExclusionRefsValid =
        Array.isArray(scenario.hiddenSourceIds) &&
        scenario.hiddenSourceIds.every(
          (id): id is string => typeof id === "string" && sourceIds.has(id),
        ) &&
        Array.isArray(scenario.excludedObservationIds) &&
        scenario.excludedObservationIds.every(
          (id): id is string =>
            typeof id === "string" && observationIds.has(id),
        ) &&
        Array.isArray(scenario.excludedAnalysisIds) &&
        scenario.excludedAnalysisIds.every(
          (id): id is string => typeof id === "string" && analysisIds.has(id),
        );

      let recomputedByClaimId: Map<
        string,
        InvestigationSnapshot["scenarios"][number]["clauseChanges"][number]
      > | null = null;
      if (recordsHaveValidShapes && allExclusionRefsValid) {
        try {
          const recomputed = evaluateScenario(
            raw as unknown as InvestigationSnapshot,
            {
              id: isNonEmptyString(scenario.id) ? scenario.id : "scen:check",
              mode:
                scenario.mode === "baseline" ||
                scenario.mode === "simulation" ||
                scenario.mode === "fresh_recheck"
                  ? scenario.mode
                  : "simulation",
              hiddenSourceIds: scenario.hiddenSourceIds as string[],
              excludedObservationIds: scenario.excludedObservationIds as string[],
              excludedAnalysisIds: scenario.excludedAnalysisIds as string[],
            },
          );
          recomputedByClaimId = new Map(
            recomputed.clauseChanges.map((c) => [c.claimId, c]),
          );
        } catch {
          pushError(errors, sPath, "INVALID_INVARIANT", "Scenario could not be recomputed.");
        }
      }

      if (Array.isArray(scenario.clauseChanges)) {
        const seenClaimIds = new Set<string>();
        for (let j = 0; j < scenario.clauseChanges.length; j++) {
          const cc = scenario.clauseChanges[j];
          if (!isPlainObject(cc)) continue;
          const ccPath = `${sPath}.clauseChanges[${j}]`;
          if (isNonEmptyString(cc.claimId)) {
            checkRef(errors, cc.claimId, claimIds, `${ccPath}.claimId`, "claims");
            if (seenClaimIds.has(cc.claimId)) {
              pushError(
                errors,
                `${ccPath}.claimId`,
                "DUPLICATE_ID",
                `Duplicate clauseChange for claim "${cc.claimId}" in ${sPath}.`,
              );
            } else {
              seenClaimIds.add(cc.claimId);
            }
          }
          checkRefArray(
            errors,
            cc.survivingSupportRouteIds,
            routeIds,
            `${ccPath}.survivingSupportRouteIds`,
            "routes",
          );
          checkRefArray(
            errors,
            cc.survivingChallengeRouteIds,
            routeIds,
            `${ccPath}.survivingChallengeRouteIds`,
            "routes",
          );

          // Check claim/side/grounding invariants on surviving routes
          if (Array.isArray(cc.survivingSupportRouteIds)) {
            for (let k = 0; k < cc.survivingSupportRouteIds.length; k++) {
              const rId = cc.survivingSupportRouteIds[k];
              if (typeof rId !== "string") continue;
              const r = routeById.get(rId);
              if (!r) continue;
              if (isNonEmptyString(cc.claimId) && r.claimId !== cc.claimId) {
                pushError(
                  errors,
                  `${ccPath}.survivingSupportRouteIds[${k}]`,
                  "INVALID_INVARIANT",
                  `Surviving support route "${rId}" belongs to claim ${safeDescribe(r.claimId)}, not "${cc.claimId}".`,
                );
              }
              if (r.side !== "support") {
                pushError(
                  errors,
                  `${ccPath}.survivingSupportRouteIds[${k}]`,
                  "INVALID_INVARIANT",
                  `Route "${rId}" has side ${safeDescribe(r.side)}, cannot appear in survivingSupportRouteIds.`,
                );
              }
              if (isPlainObject(r.grounding) && r.grounding.status !== "grounded") {
                pushError(
                  errors,
                  `${ccPath}.survivingSupportRouteIds[${k}]`,
                  "UNGROUNDED_CYCLE_CLAIM",
                  `Ungrounded route "${rId}" cannot appear in survivingSupportRouteIds.`,
                );
              }
            }
          }

          if (Array.isArray(cc.survivingChallengeRouteIds)) {
            for (let k = 0; k < cc.survivingChallengeRouteIds.length; k++) {
              const rId = cc.survivingChallengeRouteIds[k];
              if (typeof rId !== "string") continue;
              const r = routeById.get(rId);
              if (!r) continue;
              if (isNonEmptyString(cc.claimId) && r.claimId !== cc.claimId) {
                pushError(
                  errors,
                  `${ccPath}.survivingChallengeRouteIds[${k}]`,
                  "INVALID_INVARIANT",
                  `Surviving challenge route "${rId}" belongs to claim ${safeDescribe(r.claimId)}, not "${cc.claimId}".`,
                );
              }
              if (r.side !== "challenge") {
                pushError(
                  errors,
                  `${ccPath}.survivingChallengeRouteIds[${k}]`,
                  "INVALID_INVARIANT",
                  `Route "${rId}" has side ${safeDescribe(r.side)}, cannot appear in survivingChallengeRouteIds.`,
                );
              }
              if (isPlainObject(r.grounding) && r.grounding.status !== "grounded") {
                pushError(
                  errors,
                  `${ccPath}.survivingChallengeRouteIds[${k}]`,
                  "UNGROUNDED_CYCLE_CLAIM",
                  `Ungrounded route "${rId}" cannot appear in survivingChallengeRouteIds.`,
                );
              }
            }
          }

          if (Array.isArray(cc.brokenRoutes)) {
            for (let k = 0; k < cc.brokenRoutes.length; k++) {
              const br = cc.brokenRoutes[k];
              if (!isPlainObject(br)) continue;
              const brPath = `${ccPath}.brokenRoutes[${k}]`;
              if (isNonEmptyString(br.routeId)) {
                checkRef(
                  errors,
                  br.routeId,
                  routeIds,
                  `${brPath}.routeId`,
                  "routes",
                );
                const r = routeById.get(br.routeId);
                if (r && isNonEmptyString(cc.claimId) && r.claimId !== cc.claimId) {
                  pushError(
                    errors,
                    `${brPath}.routeId`,
                    "INVALID_INVARIANT",
                    `Broken route "${br.routeId}" belongs to claim ${safeDescribe(r.claimId)}, not "${cc.claimId}".`,
                  );
                }
              }
              if (Array.isArray(br.brokenByIds)) {
                const targetKind = br.brokenByKind;
                const refSet =
                  targetKind === "source"
                    ? sourceIds
                    : targetKind === "observation"
                      ? observationIds
                      : targetKind === "analysis"
                        ? analysisIds
                        : targetKind === "anchor"
                          ? anchorIds
                          : targetKind === "cycle"
                            ? routeIds
                            : null;
                if (refSet) {
                  checkRefArray(
                    errors,
                    br.brokenByIds,
                    refSet,
                    `${brPath}.brokenByIds`,
                    `${String(targetKind)}s`,
                  );
                }
              }
            }
          }

          // Recompute scenario clause results against baseline and exclusions
          if (recomputedByClaimId && isNonEmptyString(cc.claimId)) {
            const expected = recomputedByClaimId.get(cc.claimId);
            if (expected && canonicalJson(normalizeClauseChange(cc)) !== canonicalJson(normalizeClauseChange({ ...expected }))) {
              pushError(errors, ccPath, "INVALID_INVARIANT", "Clause change differs from the recomputed scenario.");
            }
          }
        }
        if (recomputedByClaimId && [...recomputedByClaimId.keys()].some((id) => !seenClaimIds.has(id))) {
          pushError(errors, `${sPath}.clauseChanges`, "INVALID_INVARIANT", "Scenario is missing a recomputed clause change.");
        }
      }
    }
  }

  // Events -> Run, strictly increasing sequence, referencedRecords
  if (Array.isArray(raw.events)) {
    const runId =
      isPlainObject(raw.run) && isNonEmptyString(raw.run.id) ? raw.run.id : null;
    let prevSeq = 0;
    for (let i = 0; i < raw.events.length; i++) {
      const ev = raw.events[i];
      if (!isPlainObject(ev)) continue;
      const ePath = `$.events[${i}]`;
      if (runId && isNonEmptyString(ev.runId) && ev.runId !== runId) {
        pushError(
          errors,
          `${ePath}.runId`,
          "DANGLING_REFERENCE",
          `Event runId "${ev.runId}" does not match run.id "${runId}".`,
        );
      }
      if (typeof ev.sequence === "number" && Number.isInteger(ev.sequence)) {
        if (ev.sequence <= prevSeq) {
          pushError(
            errors,
            `${ePath}.sequence`,
            "INVALID_INVARIANT",
            `Event sequence ${ev.sequence} must be strictly greater than previous sequence ${prevSeq}.`,
          );
        }
        prevSeq = ev.sequence;
      }
      if (Array.isArray(ev.referencedRecords)) {
        for (let j = 0; j < ev.referencedRecords.length; j++) {
          const ref = ev.referencedRecords[j];
          if (
            isPlainObject(ref) &&
            typeof ref.kind === "string" &&
            RECORD_REF_KINDS.has(ref.kind as RecordRefKind) &&
            isNonEmptyString(ref.id)
          ) {
            checkRef(
              errors,
              ref.id,
              collectionByRecordRefKind[ref.kind as RecordRefKind],
              `${ePath}.referencedRecords[${j}].id`,
              `${ref.kind} records`,
            );
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: raw as unknown as InvestigationSnapshot };
}

function validateRun(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): raw is RunRecord {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Run must be an object.");
    return false;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Run requires id.");
  }
  if (raw.parentRunId !== null && !isNonEmptyString(raw.parentRunId)) {
    pushError(
      errors,
      `${path}.parentRunId`,
      "INVALID_TYPE",
      "parentRunId must be a non-empty string or null.",
    );
  }
  if (!isPlainObject(raw.input)) {
    pushError(errors, `${path}.input`, "INVALID_TYPE", "input must be object.");
  } else {
    checkEnum(
      errors,
      raw.input.kind,
      new Set(["claim", "url", "upload"]),
      `${path}.input.kind`,
      "Run input kind",
    );
    if (!isNonEmptyString(raw.input.text)) {
      pushError(
        errors,
        `${path}.input.text`,
        "MISSING_FIELD",
        "Run input text must be non-empty.",
      );
    }
    checkOptionalNullableNonEmptyString(
      errors,
      raw.input.sourceUrl,
      `${path}.input.sourceUrl`,
      "Run input sourceUrl",
    );
    checkOptionalNullableNonEmptyString(
      errors,
      raw.input.uploadId,
      `${path}.input.uploadId`,
      "Run input uploadId",
    );
  }
  checkEnum(errors, raw.mode, RUN_MODES, `${path}.mode`, "Run mode");
  if (!isIsoDate(raw.startedAt)) {
    pushError(
      errors,
      `${path}.startedAt`,
      "INVALID_FORMAT",
      "startedAt must be an ISO timestamp.",
    );
  }
  if (raw.completedAt !== null && !isIsoDate(raw.completedAt)) {
    pushError(
      errors,
      `${path}.completedAt`,
      "INVALID_FORMAT",
      "completedAt must be an ISO timestamp or null.",
    );
  }
  checkEnum(errors, raw.status, RUN_STATUSES, `${path}.status`, "Run status");

  if (!isPlainObject(raw.limits)) {
    pushError(
      errors,
      `${path}.limits`,
      "INVALID_TYPE",
      "limits must be an object.",
    );
  } else {
    const lim = raw.limits;
    for (const key of [
      "maxCitationHops",
      "maxDocuments",
      "maxSearchRequests",
      "maxModelCalls",
      "maxConcurrentFetches",
      "deadlineSeconds",
    ]) {
      if (!isIntAtLeast(lim[key], 1)) {
        pushError(
          errors,
          `${path}.limits.${key}`,
          "INVALID_TYPE",
          `${key} must be an integer >= 1.`,
        );
      }
    }
  }

  if (!isPlainObject(raw.usage)) {
    pushError(
      errors,
      `${path}.usage`,
      "INVALID_TYPE",
      "usage must be an object.",
    );
  } else {
    for (const key of [
      "citationHops",
      "inspectedDocuments",
      "searchRequests",
      "modelCalls",
      "elapsedMs",
    ]) {
      if (!isFiniteAtLeast(raw.usage[key], 0)) {
        pushError(
          errors,
          `${path}.usage.${key}`,
          "INVALID_TYPE",
          `${key} must be a non-negative number.`,
        );
      }
    }
    for (const key of ["inputTokens", "outputTokens"]) {
      const val = raw.usage[key];
      if (val !== undefined && val !== null && !isFiniteAtLeast(val, 0)) {
        pushError(
          errors,
          `${path}.usage.${key}`,
          "INVALID_TYPE",
          `${key} must be a non-negative number, null, or undefined.`,
        );
      }
    }
  }

  if (!isPlainObject(raw.versions)) {
    pushError(
      errors,
      `${path}.versions`,
      "INVALID_TYPE",
      "versions must be an object.",
    );
  } else {
    if (
      raw.versions.plannerModel !== null &&
      !isNonEmptyString(raw.versions.plannerModel)
    ) {
      pushError(
        errors,
        `${path}.versions.plannerModel`,
        "INVALID_TYPE",
        "plannerModel must be a non-empty string or null.",
      );
    }
    if (
      raw.versions.verifierModel !== null &&
      !isNonEmptyString(raw.versions.verifierModel)
    ) {
      pushError(
        errors,
        `${path}.versions.verifierModel`,
        "INVALID_TYPE",
        "verifierModel must be a non-empty string or null.",
      );
    }
    if (!isNonEmptyString(raw.versions.promptVersion)) {
      pushError(
        errors,
        `${path}.versions.promptVersion`,
        "MISSING_FIELD",
        "promptVersion must be non-empty.",
      );
    }
  }

  if (!isNonEmptyString(raw.traceId)) {
    pushError(errors, `${path}.traceId`, "MISSING_FIELD", "traceId required.");
  }
  if (!isNonEmptyString(raw.planId)) {
    pushError(errors, `${path}.planId`, "MISSING_FIELD", "planId required.");
  }
  if (!isIntAtLeast(raw.snapshotVersion, 1)) {
    pushError(
      errors,
      `${path}.snapshotVersion`,
      "INVALID_TYPE",
      "snapshotVersion must be an integer >= 1.",
    );
  }
  if (!Array.isArray(raw.gaps)) {
    pushError(errors, `${path}.gaps`, "INVALID_TYPE", "gaps must be an array.");
  } else {
    for (let i = 0; i < raw.gaps.length; i++) {
      const gap = raw.gaps[i];
      const gPath = `${path}.gaps[${i}]`;
      if (!isPlainObject(gap)) {
        pushError(errors, gPath, "INVALID_TYPE", "Gap must be an object.");
        continue;
      }
      if (!isNonEmptyString(gap.id)) {
        pushError(errors, `${gPath}.id`, "MISSING_FIELD", "Gap id required.");
      }
      if (gap.clauseId !== null && !isNonEmptyString(gap.clauseId)) {
        pushError(
          errors,
          `${gPath}.clauseId`,
          "INVALID_TYPE",
          "Gap clauseId must be string or null.",
        );
      }
      checkEnum(errors, gap.kind, GAP_KINDS, `${gPath}.kind`, "Gap kind");
      if (!isNonEmptyString(gap.description)) {
        pushError(
          errors,
          `${gPath}.description`,
          "MISSING_FIELD",
          "Gap description required.",
        );
      }
      checkOptionalNullableNonEmptyString(
        errors,
        gap.nextUsefulSource,
        `${gPath}.nextUsefulSource`,
        "Gap nextUsefulSource",
      );
    }
  }
  return true;
}

function validatePlan(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): raw is ResearchPlan {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Plan must be an object.");
    return false;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Plan id required.");
  }
  if (!isIntAtLeast(raw.revision, 1)) {
    pushError(
      errors,
      `${path}.revision`,
      "INVALID_TYPE",
      "Plan revision must be an integer >= 1.",
    );
  }
  if (!isNonEmptyString(raw.workflowDigest)) {
    pushError(
      errors,
      `${path}.workflowDigest`,
      "MISSING_FIELD",
      "workflowDigest required.",
    );
  }
  if (!isNonEmptyString(raw.scope)) {
    pushError(errors, `${path}.scope`, "MISSING_FIELD", "scope required.");
  }
  checkStringArray(errors, raw.clauses, `${path}.clauses`);
  checkStringArray(errors, raw.unresolvedTerms, `${path}.unresolvedTerms`, false);
  if (!isPlainObject(raw.settings)) {
    pushError(
      errors,
      `${path}.settings`,
      "INVALID_TYPE",
      "Plan settings must be an object.",
    );
  } else {
    for (const k of ["setup", "otherInstruments", "earlyFilter"]) {
      if (typeof raw.settings[k] !== "boolean") {
        pushError(
          errors,
          `${path}.settings.${k}`,
          "INVALID_TYPE",
          `${k} must be boolean.`,
        );
      }
    }
  }
  if (!isIsoDate(raw.createdAt)) {
    pushError(
      errors,
      `${path}.createdAt`,
      "INVALID_FORMAT",
      "createdAt must be an ISO timestamp.",
    );
  }
  if (!isPlainObject(raw.workflow)) {
    pushError(
      errors,
      `${path}.workflow`,
      "INVALID_TYPE",
      "Plan workflow must be an object.",
    );
  } else {
    const nodeIds = new Set<string>();
    if (!Array.isArray(raw.workflow.nodes)) {
      pushError(
        errors,
        `${path}.workflow.nodes`,
        "INVALID_TYPE",
        "workflow.nodes must be an array.",
      );
    } else {
      for (let i = 0; i < raw.workflow.nodes.length; i++) {
        const node = raw.workflow.nodes[i];
        const nPath = `${path}.workflow.nodes[${i}]`;
        if (!isPlainObject(node)) {
          pushError(errors, nPath, "INVALID_TYPE", "Node must be an object.");
          continue;
        }
        if (!isNonEmptyString(node.id)) {
          pushError(errors, `${nPath}.id`, "MISSING_FIELD", "Node id required.");
        } else if (nodeIds.has(node.id)) {
          pushError(
            errors,
            `${nPath}.id`,
            "DUPLICATE_ID",
            `Duplicate workflow node id "${node.id}".`,
          );
        } else {
          nodeIds.add(node.id);
        }
        checkEnum(
          errors,
          node.action,
          WORKFLOW_ACTIONS,
          `${nPath}.action`,
          "Workflow action",
        );
        if (!isNonEmptyString(node.label)) {
          pushError(
            errors,
            `${nPath}.label`,
            "MISSING_FIELD",
            "Node label required.",
          );
        }
        if (!isPlainObject(node.options)) {
          pushError(
            errors,
            `${nPath}.options`,
            "INVALID_TYPE",
            "Node options must be an object.",
          );
        }
        if (
          !isPlainObject(node.position) ||
          typeof node.position.x !== "number" ||
          typeof node.position.y !== "number" ||
          !Number.isFinite(node.position.x) ||
          !Number.isFinite(node.position.y)
        ) {
          pushError(
            errors,
            `${nPath}.position`,
            "INVALID_TYPE",
            "Node position must have finite x and y.",
          );
        }
      }
    }
    if (!Array.isArray(raw.workflow.edges)) {
      pushError(
        errors,
        `${path}.workflow.edges`,
        "INVALID_TYPE",
        "workflow.edges must be an array.",
      );
    } else {
      const edgeIds = new Set<string>();
      for (let i = 0; i < raw.workflow.edges.length; i++) {
        const edge = raw.workflow.edges[i];
        const ePath = `${path}.workflow.edges[${i}]`;
        if (!isPlainObject(edge)) {
          pushError(errors, ePath, "INVALID_TYPE", "Edge must be an object.");
          continue;
        }
        if (!isNonEmptyString(edge.id)) {
          pushError(errors, `${ePath}.id`, "MISSING_FIELD", "Edge id required.");
        } else if (edgeIds.has(edge.id)) {
          pushError(
            errors,
            `${ePath}.id`,
            "DUPLICATE_ID",
            `Duplicate workflow edge id "${edge.id}".`,
          );
        } else {
          edgeIds.add(edge.id);
        }
        if (!isNonEmptyString(edge.sourceNodeId)) {
          pushError(
            errors,
            `${ePath}.sourceNodeId`,
            "MISSING_FIELD",
            "sourceNodeId required.",
          );
        } else {
          checkRef(
            errors,
            edge.sourceNodeId,
            nodeIds,
            `${ePath}.sourceNodeId`,
            "workflow nodes",
          );
        }
        if (!isNonEmptyString(edge.targetNodeId)) {
          pushError(
            errors,
            `${ePath}.targetNodeId`,
            "MISSING_FIELD",
            "targetNodeId required.",
          );
        } else {
          checkRef(
            errors,
            edge.targetNodeId,
            nodeIds,
            `${ePath}.targetNodeId`,
            "workflow nodes",
          );
        }
        if (!isNonEmptyString(edge.sourcePort)) {
          pushError(
            errors,
            `${ePath}.sourcePort`,
            "MISSING_FIELD",
            "sourcePort required.",
          );
        }
        if (!isNonEmptyString(edge.targetPort)) {
          pushError(
            errors,
            `${ePath}.targetPort`,
            "MISSING_FIELD",
            "targetPort required.",
          );
        }
      }
    }
  }
  return true;
}

function validateApproval(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): raw is PlanApproval {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "PlanApproval must be an object.");
    return false;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Approval id required.");
  }
  if (!isNonEmptyString(raw.planId)) {
    pushError(
      errors,
      `${path}.planId`,
      "MISSING_FIELD",
      "Approval planId required.",
    );
  }
  if (!isIntAtLeast(raw.planRevision, 1)) {
    pushError(
      errors,
      `${path}.planRevision`,
      "INVALID_TYPE",
      "planRevision must be integer >= 1.",
    );
  }
  if (!isNonEmptyString(raw.workflowDigest)) {
    pushError(
      errors,
      `${path}.workflowDigest`,
      "MISSING_FIELD",
      "workflowDigest required.",
    );
  }
  checkEnum(
    errors,
    raw.status,
    APPROVAL_STATUSES,
    `${path}.status`,
    "Approval status",
  );
  if (raw.decidedAt !== null && !isIsoDate(raw.decidedAt)) {
    pushError(
      errors,
      `${path}.decidedAt`,
      "INVALID_FORMAT",
      "decidedAt must be ISO timestamp or null.",
    );
  }
  if (raw.decidedBy !== null && !isNonEmptyString(raw.decidedBy)) {
    pushError(
      errors,
      `${path}.decidedBy`,
      "INVALID_TYPE",
      "decidedBy must be non-empty string or null.",
    );
  }
  if (!isStringOrNull(raw.note)) {
    pushError(
      errors,
      `${path}.note`,
      "INVALID_TYPE",
      "note must be string or null.",
    );
  }
  return true;
}

function validateFactTrace(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "FactTrace must be an object.");
    return;
  }
  for (const field of ["id", "factId", "stepId", "stepTitle", "reason", "destination"]) {
    if (!isNonEmptyString(raw[field])) {
      pushError(
        errors,
        `${path}.${field}`,
        "MISSING_FIELD",
        `${field} must be a non-empty string.`,
      );
    }
  }
  if (!isIntAtLeast(raw.stepIndex, 0)) {
    pushError(
      errors,
      `${path}.stepIndex`,
      "INVALID_TYPE",
      "stepIndex must be an integer >= 0.",
    );
  }
  checkStringArray(errors, raw.inputIds, `${path}.inputIds`, false);
  checkStringArray(errors, raw.outputIds, `${path}.outputIds`, false);
  if (raw.sourceAnchorId !== null && !isNonEmptyString(raw.sourceAnchorId)) {
    pushError(
      errors,
      `${path}.sourceAnchorId`,
      "INVALID_TYPE",
      "sourceAnchorId must be a non-empty string or null.",
    );
  }
  checkEnum(
    errors,
    raw.transformation,
    FACT_TRANSFORMATIONS,
    `${path}.transformation`,
    "Fact transformation",
  );
  checkEnum(
    errors,
    raw.decision,
    FACT_DECISIONS,
    `${path}.decision`,
    "Fact decision",
  );
  if (raw.userOverride !== undefined && raw.userOverride !== null) {
    if (!isPlainObject(raw.userOverride)) {
      pushError(
        errors,
        `${path}.userOverride`,
        "INVALID_TYPE",
        "userOverride must be an object or null.",
      );
    } else {
      if (!isNonEmptyString(raw.userOverride.overriddenBy)) {
        pushError(
          errors,
          `${path}.userOverride.overriddenBy`,
          "MISSING_FIELD",
          "overriddenBy required.",
        );
      }
      if (!isIsoDate(raw.userOverride.overriddenAt)) {
        pushError(
          errors,
          `${path}.userOverride.overriddenAt`,
          "INVALID_FORMAT",
          "overriddenAt must be an ISO timestamp.",
        );
      }
      checkEnum(
        errors,
        raw.userOverride.previousDecision,
        FACT_DECISIONS,
        `${path}.userOverride.previousDecision`,
        "previousDecision",
      );
      if (!isNonEmptyString(raw.userOverride.reason)) {
        pushError(
          errors,
          `${path}.userOverride.reason`,
          "MISSING_FIELD",
          "override reason required.",
        );
      }
    }
  }
}

function validateSource(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Source must be an object.");
    return;
  }
  for (const field of ["id", "title", "contentDigest", "mediaType", "rightsNote"]) {
    if (!isNonEmptyString(raw[field])) {
      pushError(
        errors,
        `${path}.${field}`,
        "MISSING_FIELD",
        `${field} must be a non-empty string.`,
      );
    }
  }
  if (!isStringOrNull(raw.canonicalUrl) || !isStringOrNull(raw.uploadId)) {
    pushError(
      errors,
      path,
      "INVALID_TYPE",
      "canonicalUrl and uploadId must each be string or null.",
    );
  } else if (!isNonEmptyString(raw.canonicalUrl) && !isNonEmptyString(raw.uploadId)) {
    pushError(
      errors,
      path,
      "MISSING_FIELD",
      "SourceRevision requires at least one of canonicalUrl or uploadId.",
    );
  }
  if (!isStringOrNull(raw.publisher)) {
    pushError(
      errors,
      `${path}.publisher`,
      "INVALID_TYPE",
      "publisher must be string or null.",
    );
  }
  if (raw.publishedAt !== null && !isIsoDate(raw.publishedAt)) {
    pushError(
      errors,
      `${path}.publishedAt`,
      "INVALID_FORMAT",
      "publishedAt must be ISO date/timestamp or null.",
    );
  }
  if (raw.accessedAt !== null && !isIsoDate(raw.accessedAt)) {
    pushError(
      errors,
      `${path}.accessedAt`,
      "INVALID_FORMAT",
      "accessedAt must be ISO date/timestamp or null.",
    );
  }
  checkEnum(
    errors,
    raw.accessStatus,
    SOURCE_STATUSES,
    `${path}.accessStatus`,
    "Source accessStatus",
  );
}

function validateAnchor(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Anchor must be an object.");
    return;
  }
  for (const field of ["id", "sourceRevisionId", "rawExcerpt", "normalizedMatch"]) {
    if (!isNonEmptyString(raw[field])) {
      pushError(
        errors,
        `${path}.${field}`,
        "MISSING_FIELD",
        `${field} must be a non-empty string.`,
      );
    }
  }
  validateLocator(errors, raw.locator, `${path}.locator`);
  checkEnum(
    errors,
    raw.verification,
    ANCHOR_VERIFICATIONS,
    `${path}.verification`,
    "Anchor verification",
  );
  checkEnum(
    errors,
    raw.access,
    ACCESS_LEVELS,
    `${path}.access`,
    "Anchor access",
  );
}

function validateClaim(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Claim must be an object.");
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Claim id required.");
  }
  if (!isPlainObject(raw.inputSpan)) {
    pushError(
      errors,
      `${path}.inputSpan`,
      "INVALID_TYPE",
      "inputSpan must be an object.",
    );
  } else {
    if (!isNonEmptyString(raw.inputSpan.text)) {
      pushError(
        errors,
        `${path}.inputSpan.text`,
        "MISSING_FIELD",
        "inputSpan.text required.",
      );
    }
    if (!isIntAtLeast(raw.inputSpan.startOffset, 0)) {
      pushError(
        errors,
        `${path}.inputSpan.startOffset`,
        "INVALID_TYPE",
        "startOffset must be >= 0.",
      );
    }
    if (
      !isIntAtLeast(raw.inputSpan.endOffset, 1) ||
      (typeof raw.inputSpan.startOffset === "number" &&
        raw.inputSpan.endOffset <= raw.inputSpan.startOffset)
    ) {
      pushError(
        errors,
        `${path}.inputSpan.endOffset`,
        "INVALID_TYPE",
        "endOffset must be > startOffset.",
      );
    }
  }
  if (!isNonEmptyString(raw.normalizedProposition)) {
    pushError(
      errors,
      `${path}.normalizedProposition`,
      "MISSING_FIELD",
      "normalizedProposition required.",
    );
  }
  if (!isNonEmptyString(raw.scope)) {
    pushError(errors, `${path}.scope`, "MISSING_FIELD", "scope required.");
  }
  if (!isStringOrNull(raw.time)) {
    pushError(
      errors,
      `${path}.time`,
      "INVALID_TYPE",
      "time must be string or null.",
    );
  }
  if (!isStringOrNull(raw.metric)) {
    pushError(
      errors,
      `${path}.metric`,
      "INVALID_TYPE",
      "metric must be string or null.",
    );
  }
  checkEnum(
    errors,
    raw.modality,
    CLAIM_MODALITIES,
    `${path}.modality`,
    "Claim modality",
  );
  checkEnum(errors, raw.kind, CLAIM_KINDS, `${path}.kind`, "Claim kind");
  checkOptionalNullableString(
    errors,
    raw.attributedSpeaker,
    `${path}.attributedSpeaker`,
    "Claim attributedSpeaker",
  );
}

function validateObservation(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Observation must be an object.");
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(
      errors,
      `${path}.id`,
      "MISSING_FIELD",
      "Observation id required.",
    );
  }
  if (!isNonEmptyString(raw.label)) {
    pushError(
      errors,
      `${path}.label`,
      "MISSING_FIELD",
      "Observation label required.",
    );
  }
  if (!isStringOrNull(raw.datasetOrEventId)) {
    pushError(
      errors,
      `${path}.datasetOrEventId`,
      "INVALID_TYPE",
      "datasetOrEventId must be string or null.",
    );
  }
  if (!isStringOrNull(raw.instrument)) {
    pushError(
      errors,
      `${path}.instrument`,
      "INVALID_TYPE",
      "instrument must be string or null.",
    );
  }
  if (!isStringOrNull(raw.target)) {
    pushError(
      errors,
      `${path}.target`,
      "INVALID_TYPE",
      "target must be string or null.",
    );
  }
  if (raw.timeWindow !== null) {
    if (!isPlainObject(raw.timeWindow)) {
      pushError(
        errors,
        `${path}.timeWindow`,
        "INVALID_TYPE",
        "timeWindow must be object or null.",
      );
    } else {
      if (!isStringOrNull(raw.timeWindow.start)) {
        pushError(
          errors,
          `${path}.timeWindow.start`,
          "INVALID_TYPE",
          "timeWindow.start must be string or null.",
        );
      }
      if (!isStringOrNull(raw.timeWindow.end)) {
        pushError(
          errors,
          `${path}.timeWindow.end`,
          "INVALID_TYPE",
          "timeWindow.end must be string or null.",
        );
      }
      checkOptionalNullableString(
        errors,
        raw.timeWindow.label,
        `${path}.timeWindow.label`,
        "Observation timeWindow label",
      );
    }
  }
  checkStringArray(errors, raw.identityAnchorIds, `${path}.identityAnchorIds`);
  checkEnum(
    errors,
    raw.independenceStatus,
    OBSERVATION_INDEPENDENCE,
    `${path}.independenceStatus`,
    "Observation independenceStatus",
  );
  checkOptionalNullableNonEmptyString(
    errors,
    raw.reusedFromObservationId,
    `${path}.reusedFromObservationId`,
    "reusedFromObservationId",
  );
}

function validateAnalysis(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Analysis must be an object.");
    return;
  }
  for (const field of ["id", "label", "method", "output"]) {
    if (!isNonEmptyString(raw[field])) {
      pushError(
        errors,
        `${path}.${field}`,
        "MISSING_FIELD",
        `${field} must be a non-empty string.`,
      );
    }
  }
  checkStringArray(
    errors,
    raw.requiredObservationIds,
    `${path}.requiredObservationIds`,
  );
  checkStringArray(errors, raw.assumptions, `${path}.assumptions`, false);
  checkStringArray(errors, raw.methodAnchorIds, `${path}.methodAnchorIds`);
  if (!Array.isArray(raw.subresults)) {
    pushError(
      errors,
      `${path}.subresults`,
      "INVALID_TYPE",
      "subresults must be an array.",
    );
  } else {
    const subIds = new Set<string>();
    for (let i = 0; i < raw.subresults.length; i++) {
      const sub = raw.subresults[i];
      const sPath = `${path}.subresults[${i}]`;
      if (!isPlainObject(sub)) {
        pushError(errors, sPath, "INVALID_TYPE", "Subresult must be object.");
        continue;
      }
      if (!isNonEmptyString(sub.id)) {
        pushError(errors, `${sPath}.id`, "MISSING_FIELD", "id required.");
      } else if (subIds.has(sub.id)) {
        pushError(
          errors,
          `${sPath}.id`,
          "DUPLICATE_ID",
          `Duplicate subresult id "${sub.id}".`,
        );
      } else {
        subIds.add(sub.id);
      }
      if (!isNonEmptyString(sub.label)) {
        pushError(errors, `${sPath}.label`, "MISSING_FIELD", "label required.");
      }
      if (!isNonEmptyString(sub.output)) {
        pushError(
          errors,
          `${sPath}.output`,
          "MISSING_FIELD",
          "output required.",
        );
      }
      checkStringArray(
        errors,
        sub.requiredObservationIds,
        `${sPath}.requiredObservationIds`,
      );
      checkStringArray(errors, sub.anchorIds, `${sPath}.anchorIds`);
    }
  }
}

function validateEndpoint(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Endpoint must be an object.");
    return;
  }
  checkEnum(errors, raw.kind, ENDPOINT_KINDS, `${path}.kind`, "Endpoint kind");
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Endpoint id required.");
  }
}

function validateLink(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Link must be an object.");
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Link id required.");
  }
  validateEndpoint(errors, raw.from, `${path}.from`);
  validateEndpoint(errors, raw.to, `${path}.to`);
  checkEnum(
    errors,
    raw.relation,
    LINK_RELATIONS,
    `${path}.relation`,
    "Link relation",
  );
  checkStringArray(errors, raw.anchorIds, `${path}.anchorIds`);
  if (!isNonEmptyString(raw.rationale)) {
    pushError(
      errors,
      `${path}.rationale`,
      "MISSING_FIELD",
      "Link rationale required.",
    );
  }
  checkEnum(
    errors,
    raw.validationState,
    LINK_VALIDATION_STATES,
    `${path}.validationState`,
    "Link validationState",
  );
  checkOptionalNullableNonEmptyString(
    errors,
    raw.copiedFromLinkId,
    `${path}.copiedFromLinkId`,
    "copiedFromLinkId",
  );
}

function validateRoute(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Route must be an object.");
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Route id required.");
  }
  if (!isNonEmptyString(raw.claimId)) {
    pushError(
      errors,
      `${path}.claimId`,
      "MISSING_FIELD",
      "Route claimId required.",
    );
  }
  checkEnum(errors, raw.side, ROUTE_SIDES, `${path}.side`, "Route side");
  checkEnum(
    errors,
    raw.routeKind,
    ROUTE_KINDS,
    `${path}.routeKind`,
    "Route kind",
  );
  checkStringArray(errors, raw.requiredAnchorIds, `${path}.requiredAnchorIds`);
  checkStringArray(
    errors,
    raw.requiredObservationIds,
    `${path}.requiredObservationIds`,
  );
  checkStringArray(
    errors,
    raw.requiredAnalysisIds,
    `${path}.requiredAnalysisIds`,
  );
  checkStringArray(errors, raw.requiredLinkIds, `${path}.requiredLinkIds`);
  checkStringArray(errors, raw.scopeConditions, `${path}.scopeConditions`, false);
  checkStringArray(errors, raw.assumptions, `${path}.assumptions`, false);
  checkOptionalNullableNonEmptyString(
    errors,
    raw.copiedFromRouteId,
    `${path}.copiedFromRouteId`,
    "copiedFromRouteId",
  );
  if (raw.upstreamRouteIds !== undefined) {
    checkStringArray(errors, raw.upstreamRouteIds, `${path}.upstreamRouteIds`);
  }
  if (!isPlainObject(raw.grounding)) {
    pushError(
      errors,
      `${path}.grounding`,
      "INVALID_TYPE",
      "Route grounding must be an object.",
    );
  } else {
    checkEnum(
      errors,
      raw.grounding.status,
      ROUTE_GROUNDING_STATUSES,
      `${path}.grounding.status`,
      "Grounding status",
    );
    checkStringArray(
      errors,
      raw.grounding.leafAnchorIds,
      `${path}.grounding.leafAnchorIds`,
    );
    checkStringArray(
      errors,
      raw.grounding.visitedPathIds,
      `${path}.grounding.visitedPathIds`,
    );
    if (typeof raw.grounding.cycleDetected !== "boolean") {
      pushError(
        errors,
        `${path}.grounding.cycleDetected`,
        "INVALID_TYPE",
        "cycleDetected must be boolean.",
      );
    }
    checkOptionalNullableNonEmptyString(
      errors,
      raw.grounding.externalGroundedRouteId,
      `${path}.grounding.externalGroundedRouteId`,
      "externalGroundedRouteId",
    );
  }
}

function validateScenario(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Scenario must be an object.");
    return;
  }
  if (!isNonEmptyString(raw.id)) {
    pushError(errors, `${path}.id`, "MISSING_FIELD", "Scenario id required.");
  }
  if (!isIntAtLeast(raw.baselineVersion, 1)) {
    pushError(
      errors,
      `${path}.baselineVersion`,
      "INVALID_TYPE",
      "baselineVersion must be an integer >= 1.",
    );
  }
  checkEnum(
    errors,
    raw.mode,
    SCENARIO_MODES,
    `${path}.mode`,
    "Scenario mode",
  );
  checkStringArray(errors, raw.hiddenSourceIds, `${path}.hiddenSourceIds`);
  checkStringArray(
    errors,
    raw.excludedObservationIds,
    `${path}.excludedObservationIds`,
  );
  checkStringArray(
    errors,
    raw.excludedAnalysisIds,
    `${path}.excludedAnalysisIds`,
  );

  if (!Array.isArray(raw.clauseChanges)) {
    pushError(
      errors,
      `${path}.clauseChanges`,
      "INVALID_TYPE",
      "clauseChanges must be an array.",
    );
  } else {
    for (let i = 0; i < raw.clauseChanges.length; i++) {
      const cc = raw.clauseChanges[i];
      const ccPath = `${path}.clauseChanges[${i}]`;
      if (!isPlainObject(cc)) {
        pushError(
          errors,
          ccPath,
          "INVALID_TYPE",
          "clauseChange must be an object.",
        );
        continue;
      }
      if (!isNonEmptyString(cc.claimId)) {
        pushError(
          errors,
          `${ccPath}.claimId`,
          "MISSING_FIELD",
          "claimId required.",
        );
      }
      checkEnum(
        errors,
        cc.status,
        CLAUSE_STATUSES,
        `${ccPath}.status`,
        "Clause status",
      );
      if (typeof cc.requiresReanalysis !== "boolean") {
        pushError(
          errors,
          `${ccPath}.requiresReanalysis`,
          "INVALID_TYPE",
          "requiresReanalysis must be boolean.",
        );
      }
      checkEnum(
        errors,
        cc.access,
        new Set(["direct", "indirect", "unverified", "none"]),
        `${ccPath}.access`,
        "Clause access",
      );
      checkStringArray(
        errors,
        cc.survivingSupportRouteIds,
        `${ccPath}.survivingSupportRouteIds`,
      );
      checkStringArray(
        errors,
        cc.survivingChallengeRouteIds,
        `${ccPath}.survivingChallengeRouteIds`,
      );
      if (!Array.isArray(cc.brokenRoutes)) {
        pushError(
          errors,
          `${ccPath}.brokenRoutes`,
          "INVALID_TYPE",
          "brokenRoutes must be an array.",
        );
      } else {
        for (let j = 0; j < cc.brokenRoutes.length; j++) {
          const br = cc.brokenRoutes[j];
          const brPath = `${ccPath}.brokenRoutes[${j}]`;
          if (!isPlainObject(br)) {
            pushError(
              errors,
              brPath,
              "INVALID_TYPE",
              "brokenRoute must be an object.",
            );
            continue;
          }
          if (!isNonEmptyString(br.routeId)) {
            pushError(
              errors,
              `${brPath}.routeId`,
              "MISSING_FIELD",
              "routeId required.",
            );
          }
          checkEnum(
            errors,
            br.brokenByKind,
            BROKEN_BY_KINDS,
            `${brPath}.brokenByKind`,
            "brokenByKind",
          );
          checkStringArray(errors, br.brokenByIds, `${brPath}.brokenByIds`);
          if (!isNonEmptyString(br.reason)) {
            pushError(
              errors,
              `${brPath}.reason`,
              "MISSING_FIELD",
              "reason required.",
            );
          }
        }
      }
    }
  }
}

function validateEvent(
  errors: ValidationIssue[],
  raw: unknown,
  path: string,
): void {
  if (!isPlainObject(raw)) {
    pushError(errors, path, "INVALID_TYPE", "Event must be an object.");
    return;
  }
  for (const field of ["id", "runId", "safeSummary"]) {
    if (!isNonEmptyString(raw[field])) {
      pushError(
        errors,
        `${path}.${field}`,
        "MISSING_FIELD",
        `${field} must be a non-empty string.`,
      );
    }
  }
  if (!isIntAtLeast(raw.sequence, 1)) {
    pushError(
      errors,
      `${path}.sequence`,
      "INVALID_TYPE",
      "Event sequence must be an integer >= 1.",
    );
  }
  checkEnum(errors, raw.stage, EVENT_STAGES, `${path}.stage`, "Event stage");
  checkEnum(
    errors,
    raw.status,
    EVENT_STATUSES,
    `${path}.status`,
    "Event status",
  );
  if (!isFiniteAtLeast(raw.elapsedMs, 0)) {
    pushError(
      errors,
      `${path}.elapsedMs`,
      "INVALID_TYPE",
      "elapsedMs must be >= 0.",
    );
  }
  checkOptionalNullableString(
    errors,
    raw.failureCode,
    `${path}.failureCode`,
    "Event failureCode",
  );
  if (!Array.isArray(raw.referencedRecords)) {
    pushError(
      errors,
      `${path}.referencedRecords`,
      "INVALID_TYPE",
      "referencedRecords must be an array.",
    );
  } else {
    for (let i = 0; i < raw.referencedRecords.length; i++) {
      const ref = raw.referencedRecords[i];
      const rPath = `${path}.referencedRecords[${i}]`;
      if (!isPlainObject(ref)) {
        pushError(
          errors,
          rPath,
          "INVALID_TYPE",
          "referencedRecord must be an object.",
        );
        continue;
      }
      checkEnum(
        errors,
        ref.kind,
        RECORD_REF_KINDS,
        `${rPath}.kind`,
        "RecordRef kind",
      );
      if (!isNonEmptyString(ref.id)) {
        pushError(
          errors,
          `${rPath}.id`,
          "MISSING_FIELD",
          "RecordRef id required.",
        );
      }
    }
  }
}
