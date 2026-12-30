import { randomUUID } from "node:crypto";
import { computeWorkflowDigest, type DigestiblePlanContent } from "../../shared/digest.ts";
import type {
  PlanApproval,
  ResearchPlan,
  RunInput,
  RunLimits,
} from "../../shared/types.ts";

export const DEFAULT_RUN_LIMITS: Readonly<RunLimits> = Object.freeze({
  maxCitationHops: 2,
  maxDocuments: 8,
  maxSearchRequests: 6,
  maxModelCalls: 12,
  maxConcurrentFetches: 2,
  deadlineSeconds: 75,
});

/**
 * Server-side hard ceiling for all run limits. Neither plans nor executions
 * may exceed these finite positive integer bounds.
 */
export const SERVER_MAX_LIMITS: Readonly<RunLimits> = Object.freeze({
  maxCitationHops: 4,
  maxDocuments: 16,
  maxSearchRequests: 12,
  maxModelCalls: 24,
  maxConcurrentFetches: 4,
  deadlineSeconds: 300,
});

export const RUN_LIMIT_KEYS: readonly (keyof RunLimits)[] = Object.freeze([
  "maxCitationHops",
  "maxDocuments",
  "maxSearchRequests",
  "maxModelCalls",
  "maxConcurrentFetches",
  "deadlineSeconds",
]);

const RUN_LIMIT_KEY_SET = new Set<string>(RUN_LIMIT_KEYS);

export const MAX_INPUT_TEXT_LENGTH = 4000;
export const MAX_INPUT_URL_LENGTH = 2000;
export const DEFAULT_HTTP_APPROVAL_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_HTTP_REGISTRY_MAX_ENTRIES = 500;

export type ApprovalCheckErrorCode =
  | "APPROVAL_MISSING"
  | "APPROVAL_NOT_GRANTED"
  | "APPROVAL_STALE"
  | "PLAN_DIGEST_MISMATCH"
  | "INPUT_MISMATCH"
  | "LIMIT_INVALID"
  | "LIMIT_EXCEEDED"
  | "APPROVAL_ALREADY_USED"
  | "APPROVAL_IN_FLIGHT"
  | "APPROVAL_UNKNOWN";

export class PlanApprovalError extends Error {
  readonly code: ApprovalCheckErrorCode;

  constructor(code: ApprovalCheckErrorCode, message: string) {
    super(message);
    this.name = "PlanApprovalError";
    this.code = code;
  }
}

export interface BoundPlanInput {
  kind: RunInput["kind"];
  text: string;
  sourceUrl: string | null;
  uploadId: string | null;
}

export interface PlanExecutionBinding {
  input: BoundPlanInput;
  maxLimits: RunLimits;
}

export interface ExecutionApprovalClaim {
  input: RunInput;
  plan: ResearchPlan;
  approval: PlanApproval;
  limits: RunLimits;
  release: () => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toRunInput(bound: BoundPlanInput): RunInput {
  return {
    kind: bound.kind,
    text: bound.text,
    ...(bound.sourceUrl !== null ? { sourceUrl: bound.sourceUrl } : {}),
    ...(bound.uploadId !== null ? { uploadId: bound.uploadId } : {}),
  };
}

function validateHttpUrl(rawUrl: string, label: string): void {
  if (rawUrl.length > MAX_INPUT_URL_LENGTH) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${label} exceeds maximum length (${MAX_INPUT_URL_LENGTH}).`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PlanApprovalError("INPUT_MISMATCH", `Invalid ${label} URL format.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${label} must use http:// or https:// scheme.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${label} must not contain embedded credentials.`,
    );
  }
}

/**
 * Validates and preserves exact input fields (kind, text, sourceUrl, uploadId)
 * without normalizing away meaningful URL or question differences.
 */
export function validateAndNormalizeRunInput(input: RunInput): BoundPlanInput {
  if (!isPlainObject(input)) {
    throw new PlanApprovalError("INPUT_MISMATCH", "Run input must be an object.");
  }
  if (input.kind !== "claim" && input.kind !== "url" && input.kind !== "upload") {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `Unsupported run input kind: "${String(input.kind)}".`,
    );
  }
  if (typeof input.text !== "string" || input.text.trim().length === 0) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      "Run input text must be a non-empty string.",
    );
  }
  if (input.text.length > MAX_INPUT_TEXT_LENGTH) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `Run input text exceeds maximum length (${MAX_INPUT_TEXT_LENGTH}).`,
    );
  }

  let sourceUrl: string | null = null;
  if (input.sourceUrl !== undefined && input.sourceUrl !== null) {
    if (typeof input.sourceUrl !== "string" || input.sourceUrl.trim().length === 0) {
      throw new PlanApprovalError(
        "INPUT_MISMATCH",
        "Run input sourceUrl must be a non-empty string when provided.",
      );
    }
    validateHttpUrl(input.sourceUrl, "sourceUrl");
    sourceUrl = input.sourceUrl;
  } else if (input.kind === "url") {
    const candidate = input.text.trim();
    validateHttpUrl(candidate, "sourceUrl");
    sourceUrl = candidate;
  }

  let uploadId: string | null = null;
  if (input.uploadId !== undefined && input.uploadId !== null) {
    if (typeof input.uploadId !== "string" || input.uploadId.trim().length === 0) {
      throw new PlanApprovalError(
        "INPUT_MISMATCH",
        "Run input uploadId must be a non-empty string when provided.",
      );
    }
    uploadId = input.uploadId;
  }

  return {
    kind: input.kind,
    text: input.text,
    sourceUrl,
    uploadId,
  };
}

export function buildInputNodeBindingOptions(
  bound: BoundPlanInput,
  maxLimits: RunLimits,
): Record<string, unknown> {
  return {
    inputKind: bound.kind,
    inputText: bound.text,
    ...(bound.sourceUrl !== null ? { sourceUrl: bound.sourceUrl } : {}),
    ...(bound.uploadId !== null ? { uploadId: bound.uploadId } : {}),
    maxLimits: { ...maxLimits },
  };
}

function validatePositiveBoundedInt(
  key: keyof RunLimits,
  raw: unknown,
  maxAllowed: number,
  sourceLabel: string,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 1) {
    throw new PlanApprovalError(
      "LIMIT_INVALID",
      `${sourceLabel}.${key} must be a finite positive integer.`,
    );
  }
  const serverCap = SERVER_MAX_LIMITS[key];
  if (raw > serverCap) {
    throw new PlanApprovalError(
      "LIMIT_EXCEEDED",
      `${sourceLabel}.${key} (${raw}) exceeds server-side hard ceiling (${serverCap}).`,
    );
  }
  if (raw > maxAllowed) {
    throw new PlanApprovalError(
      "LIMIT_EXCEEDED",
      `${sourceLabel}.${key} (${raw}) exceeds approved plan limit (${maxAllowed}).`,
    );
  }
  return raw;
}

function rejectUnknownLimitKeys(rawObj: Record<string, unknown>, sourceLabel: string): void {
  for (const key of Object.keys(rawObj)) {
    if (!RUN_LIMIT_KEY_SET.has(key) && rawObj[key] !== undefined) {
      throw new PlanApprovalError(
        "LIMIT_INVALID",
        `Unknown limit key "${key}" in ${sourceLabel}.`,
      );
    }
  }
}

export function resolveProposalLimits(requested?: Partial<RunLimits>): RunLimits {
  if (requested === undefined) {
    return { ...DEFAULT_RUN_LIMITS };
  }
  if (!isPlainObject(requested)) {
    throw new PlanApprovalError("LIMIT_INVALID", "Proposed limits must be an object.");
  }
  const rawObj = requested as Record<string, unknown>;
  rejectUnknownLimitKeys(rawObj, "limits");
  const resolved: RunLimits = { ...DEFAULT_RUN_LIMITS };
  for (const key of RUN_LIMIT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawObj, key) && rawObj[key] !== undefined) {
      resolved[key] = validatePositiveBoundedInt(key, rawObj[key], SERVER_MAX_LIMITS[key], "limits");
    }
  }
  return resolved;
}

function validateCompleteLimits(raw: unknown, sourceLabel: string): RunLimits {
  if (!isPlainObject(raw)) {
    throw new PlanApprovalError("LIMIT_INVALID", `${sourceLabel} must be an object with all limit keys.`);
  }
  rejectUnknownLimitKeys(raw, sourceLabel);
  const out = {} as RunLimits;
  for (const key of RUN_LIMIT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) {
      throw new PlanApprovalError("LIMIT_INVALID", `${sourceLabel}.${key} is required.`);
    }
    out[key] = validatePositiveBoundedInt(key, raw[key], SERVER_MAX_LIMITS[key], sourceLabel);
  }
  return out;
}

export function resolveExecutionLimits(
  planMaxLimits: RunLimits,
  requested?: Partial<RunLimits>,
): RunLimits {
  const approvedMax = validateCompleteLimits(planMaxLimits, "plan.maxLimits");
  if (requested === undefined) {
    return { ...approvedMax };
  }
  if (!isPlainObject(requested)) {
    throw new PlanApprovalError("LIMIT_INVALID", "Execution limits must be an object.");
  }
  const rawObj = requested as Record<string, unknown>;
  rejectUnknownLimitKeys(rawObj, "limits");
  const resolved: RunLimits = { ...approvedMax };
  for (const key of RUN_LIMIT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawObj, key) && rawObj[key] !== undefined) {
      resolved[key] = validatePositiveBoundedInt(key, rawObj[key], approvedMax[key], "limits");
    }
  }
  return resolved;
}

export function extractPlanExecutionBinding(plan: ResearchPlan): PlanExecutionBinding {
  if (!plan || !isPlainObject(plan) || !isPlainObject(plan.workflow) || !Array.isArray(plan.workflow.nodes)) {
    throw new PlanApprovalError("PLAN_DIGEST_MISMATCH", "Plan workflow structure is invalid.");
  }
  const inputNodes = plan.workflow.nodes.filter((n) => n && n.action === "input");
  if (inputNodes.length !== 1) {
    throw new PlanApprovalError(
      "PLAN_DIGEST_MISMATCH",
      `Plan must contain exactly one input node; found ${inputNodes.length}.`,
    );
  }
  const opts = inputNodes[0].options;
  if (!isPlainObject(opts)) {
    throw new PlanApprovalError(
      "PLAN_DIGEST_MISMATCH",
      "Plan input node is missing bound input and limit options.",
    );
  }
  const input = validateAndNormalizeRunInput({
    kind: opts.inputKind as RunInput["kind"],
    text: opts.inputText as string,
    ...(opts.sourceUrl !== undefined ? { sourceUrl: opts.sourceUrl as string | null } : {}),
    ...(opts.uploadId !== undefined ? { uploadId: opts.uploadId as string | null } : {}),
  });
  const maxLimits = validateCompleteLimits(opts.maxLimits, "plan.input.maxLimits");
  return { input, maxLimits };
}

export function assertBoundInputsMatch(
  expected: BoundPlanInput,
  actual: BoundPlanInput,
  contextLabel = "Execution input",
): void {
  if (expected.kind !== actual.kind) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${contextLabel} kind ("${actual.kind}") does not match approved plan kind ("${expected.kind}").`,
    );
  }
  if (expected.text !== actual.text) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${contextLabel} text does not match the exact text bound to the approved plan.`,
    );
  }
  if (expected.sourceUrl !== actual.sourceUrl) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${contextLabel} sourceUrl does not match the exact URL bound to the approved plan.`,
    );
  }
  if (expected.uploadId !== actual.uploadId) {
    throw new PlanApprovalError(
      "INPUT_MISMATCH",
      `${contextLabel} uploadId does not match the exact uploadId bound to the approved plan.`,
    );
  }
}

interface IssuedApprovalRecord {
  approval: PlanApproval;
  planId: string;
  planRevision: number;
  workflowDigest: string;
  binding: PlanExecutionBinding;
  inFlight: boolean;
  consumed: boolean;
}

/**
 * In-process single-use, concurrency-safe ledger for minted PlanApproval records.
 * Any forged/unknown, replayed, or concurrently in-flight approval fails closed.
 */
export class ApprovalLedger {
  private readonly records = new Map<string, IssuedApprovalRecord>();

  recordIssued(
    approval: PlanApproval,
    plan: ResearchPlan,
    binding: PlanExecutionBinding,
  ): void {
    this.records.set(approval.id, {
      approval: structuredClone(approval),
      planId: plan.id,
      planRevision: plan.revision,
      workflowDigest: plan.workflowDigest,
      binding: structuredClone(binding),
      inFlight: false,
      consumed: false,
    });
  }

  claim(
    approval: PlanApproval,
    plan: ResearchPlan,
    boundInput: BoundPlanInput,
  ): { approval: PlanApproval; release: () => void } {
    const rec = this.records.get(approval.id);
    if (!rec) {
      throw new PlanApprovalError(
        "APPROVAL_UNKNOWN",
        "Execution blocked: approval ID was not issued by this server/process.",
      );
    }
    if (rec.consumed) {
      throw new PlanApprovalError(
        "APPROVAL_ALREADY_USED",
        "Execution blocked: this approval has already been consumed. Grant explicit new consent to run again.",
      );
    }
    if (rec.inFlight) {
      throw new PlanApprovalError(
        "APPROVAL_IN_FLIGHT",
        "Execution blocked: this approval is already in use by a concurrent run.",
      );
    }
    if (
      rec.planId !== plan.id ||
      rec.planRevision !== plan.revision ||
      rec.workflowDigest !== plan.workflowDigest ||
      rec.approval.workflowDigest !== approval.workflowDigest ||
      rec.approval.planId !== approval.planId ||
      rec.approval.planRevision !== approval.planRevision
    ) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Execution blocked: approval does not match the issued server record for this plan.",
      );
    }
    assertBoundInputsMatch(rec.binding.input, boundInput, "Execution input");

    // Atomic synchronous transition before any await.
    rec.inFlight = true;
    let released = false;
    return {
      approval: structuredClone(rec.approval),
      release: () => {
        if (released) return;
        released = true;
        rec.inFlight = false;
        rec.consumed = true;
      },
    };
  }
}

export const defaultApprovalLedger = new ApprovalLedger();

export function approveResearchPlan(
  plan: ResearchPlan,
  options: { decidedBy?: string; note?: string; ledger?: ApprovalLedger } = {},
): PlanApproval {
  const expectedDigest = computeWorkflowDigest(plan as DigestiblePlanContent);
  if (plan.workflowDigest !== expectedDigest) {
    throw new PlanApprovalError(
      "PLAN_DIGEST_MISMATCH",
      `Plan workflowDigest (${plan.workflowDigest}) does not match computed digest (${expectedDigest}).`,
    );
  }
  const binding = extractPlanExecutionBinding(plan);
  const approval: PlanApproval = {
    id: `approval:${randomUUID()}`,
    planId: plan.id,
    planRevision: plan.revision,
    workflowDigest: expectedDigest,
    status: "approved",
    decidedAt: new Date().toISOString(),
    decidedBy: options.decidedBy ?? "local-user",
    note: options.note ?? "Explicit approval bound to workflow digest, input, and budget.",
  };
  const ledger = options.ledger ?? defaultApprovalLedger;
  ledger.recordIssued(approval, plan, binding);
  return structuredClone(approval);
}

export function verifyPlanApproval(
  plan: ResearchPlan,
  approval: PlanApproval | null | undefined,
  input?: RunInput,
  limits?: Partial<RunLimits>,
): { binding: PlanExecutionBinding; resolvedLimits: RunLimits } {
  const expectedDigest = computeWorkflowDigest(plan as DigestiblePlanContent);
  if (plan.workflowDigest !== expectedDigest) {
    throw new PlanApprovalError(
      "PLAN_DIGEST_MISMATCH",
      `Plan digest mismatch: stored ${plan.workflowDigest}, computed ${expectedDigest}.`,
    );
  }
  if (!approval) {
    throw new PlanApprovalError(
      "APPROVAL_MISSING",
      "Execution blocked: an approved plan is required before running research tools.",
    );
  }
  if (approval.status !== "approved") {
    throw new PlanApprovalError(
      "APPROVAL_NOT_GRANTED",
      `Execution blocked: approval status is "${approval.status}", expected "approved".`,
    );
  }
  if (
    approval.planId !== plan.id ||
    approval.planRevision !== plan.revision ||
    approval.workflowDigest !== expectedDigest
  ) {
    throw new PlanApprovalError(
      "APPROVAL_STALE",
      "Execution blocked: approval does not match the current plan ID, revision, or workflow digest.",
    );
  }
  const binding = extractPlanExecutionBinding(plan);
  if (input !== undefined) {
    const normalizedInput = validateAndNormalizeRunInput(input);
    assertBoundInputsMatch(binding.input, normalizedInput, "Execution input");
  }
  const resolvedLimits = resolveExecutionLimits(binding.maxLimits, limits);
  return { binding, resolvedLimits };
}

export function verifyAndClaimExecutionApproval(
  params: {
    plan: ResearchPlan;
    approval: PlanApproval | null | undefined;
    input: RunInput;
    limits?: Partial<RunLimits>;
  },
  ledger: ApprovalLedger = defaultApprovalLedger,
): ExecutionApprovalClaim {
  const { binding, resolvedLimits } = verifyPlanApproval(
    params.plan,
    params.approval,
    params.input,
    params.limits,
  );
  const claimed = ledger.claim(params.approval!, params.plan, binding.input);
  return {
    input: toRunInput(binding.input),
    plan: structuredClone(params.plan),
    approval: claimed.approval,
    limits: resolvedLimits,
    release: claimed.release,
  };
}

interface HttpProposalRecord {
  plan: ResearchPlan;
  binding: PlanExecutionBinding;
  createdAtMs: number;
  expiresAtMs: number;
}

interface HttpApprovalRecord {
  approval: PlanApproval;
  planId: string;
  planRevision: number;
  workflowDigest: string;
  binding: PlanExecutionBinding;
  createdAtMs: number;
  expiresAtMs: number;
  inFlight: boolean;
  consumed: boolean;
}

export interface HttpApprovalRegistryOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
  ledger?: ApprovalLedger;
}

/**
 * Server-owned HTTP proposal & single-use approval registry.
 * Clients cannot forge approval IDs, mutate inputs/URLs/budgets after approval,
 * or replay a used approval under a new client-chosen ID.
 */
export class HttpApprovalRegistry {
  private readonly proposals = new Map<string, HttpProposalRecord>();
  private readonly approvals = new Map<string, HttpApprovalRecord>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly ledger: ApprovalLedger;

  constructor(options: HttpApprovalRegistryOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_HTTP_APPROVAL_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_HTTP_REGISTRY_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());
    this.ledger = options.ledger ?? defaultApprovalLedger;
  }

  private pruneExpired(): void {
    const t = this.now();
    for (const [id, rec] of this.proposals) {
      if (rec.expiresAtMs <= t) {
        this.proposals.delete(id);
      }
    }
    for (const [id, rec] of this.approvals) {
      if (!rec.inFlight && rec.expiresAtMs <= t) {
        this.approvals.delete(id);
      }
    }
  }

  registerProposal(input: RunInput, plan: ResearchPlan): PlanExecutionBinding {
    this.pruneExpired();
    const expectedDigest = computeWorkflowDigest(plan as DigestiblePlanContent);
    if (plan.workflowDigest !== expectedDigest) {
      throw new PlanApprovalError(
        "PLAN_DIGEST_MISMATCH",
        "Cannot register proposal with mismatched workflowDigest.",
      );
    }
    const binding = extractPlanExecutionBinding(plan);
    const normalizedInput = validateAndNormalizeRunInput(input);
    assertBoundInputsMatch(binding.input, normalizedInput, "Proposal input");

    if (this.proposals.size >= this.maxEntries && !this.proposals.has(plan.id)) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Server proposal store is at capacity. Wait for pending proposals to expire.",
      );
    }
    const t = this.now();
    this.proposals.set(plan.id, {
      plan: structuredClone(plan),
      binding: structuredClone(binding),
      createdAtMs: t,
      expiresAtMs: t + this.ttlMs,
    });
    return structuredClone(binding);
  }

  getProposal(planId: string): { plan: ResearchPlan; binding: PlanExecutionBinding } | null {
    this.pruneExpired();
    const proposal = this.proposals.get(planId);
    return proposal
      ? { plan: structuredClone(proposal.plan), binding: structuredClone(proposal.binding) }
      : null;
  }

  reviseProposal(params: {
    planId: string;
    planRevision: number;
    workflowDigest: string;
    plan: ResearchPlan;
    binding: PlanExecutionBinding;
  }): { plan: ResearchPlan; binding: PlanExecutionBinding; invalidatedApprovals: number } {
    this.pruneExpired();
    const current = this.proposals.get(params.planId);
    if (
      !current || current.plan.revision !== params.planRevision ||
      current.plan.workflowDigest !== params.workflowDigest
    ) {
      throw new PlanApprovalError("APPROVAL_STALE", "Plan revision is stale; reload it before editing.");
    }
    if (
      params.plan.id !== params.planId || params.plan.revision !== params.planRevision + 1 ||
      params.plan.workflowDigest !== computeWorkflowDigest(params.plan as DigestiblePlanContent)
    ) {
      throw new PlanApprovalError("PLAN_DIGEST_MISMATCH", "Revised plan identity, revision, or digest is invalid.");
    }
    const verifiedBinding = extractPlanExecutionBinding(params.plan);
    assertBoundInputsMatch(current.binding.input, verifiedBinding.input, "Revised plan input");
    if (JSON.stringify(verifiedBinding.maxLimits) !== JSON.stringify(params.binding.maxLimits)) {
      throw new PlanApprovalError("LIMIT_INVALID", "Revised plan limits do not match its workflow input.");
    }
    const matchingApprovals = [...this.approvals.values()].filter((rec) => rec.planId === params.planId);
    if (matchingApprovals.some((rec) => rec.inFlight)) {
      throw new PlanApprovalError("APPROVAL_IN_FLIGHT", "Cannot revise a plan while an approved run is executing.");
    }
    this.proposals.set(params.planId, {
      plan: structuredClone(params.plan),
      binding: structuredClone(verifiedBinding),
      createdAtMs: current.createdAtMs,
      expiresAtMs: current.expiresAtMs,
    });
    for (const rec of matchingApprovals) this.approvals.delete(rec.approval.id);
    return {
      plan: structuredClone(params.plan),
      binding: structuredClone(verifiedBinding),
      invalidatedApprovals: matchingApprovals.length,
    };
  }

  approveProposal(params: {
    planId: string;
    planRevision: number;
    workflowDigest: string;
    decidedBy?: string;
    note?: string;
  }): PlanApproval {
    this.pruneExpired();
    const proposal = this.proposals.get(params.planId);
    if (!proposal) {
      throw new PlanApprovalError(
        "APPROVAL_UNKNOWN",
        "No active server proposal found for the supplied planId.",
      );
    }
    const expectedDigest = computeWorkflowDigest(proposal.plan as DigestiblePlanContent);
    if (proposal.plan.workflowDigest !== expectedDigest) {
      throw new PlanApprovalError(
        "PLAN_DIGEST_MISMATCH",
        "Stored server proposal digest verification failed.",
      );
    }
    if (
      params.planRevision !== proposal.plan.revision ||
      params.workflowDigest !== expectedDigest
    ) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Approval request revision or workflowDigest does not match the server proposal.",
      );
    }
    if (this.approvals.size >= this.maxEntries) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Server approval store is at capacity. Wait for pending approvals to expire.",
      );
    }

    const approval = approveResearchPlan(proposal.plan, {
      decidedBy: params.decidedBy ?? "http-local-user",
      note: params.note ?? "Approved via server-owned POST /runs/approve.",
      ledger: this.ledger,
    });
    const t = this.now();
    this.approvals.set(approval.id, {
      approval: structuredClone(approval),
      planId: proposal.plan.id,
      planRevision: proposal.plan.revision,
      workflowDigest: expectedDigest,
      binding: structuredClone(proposal.binding),
      createdAtMs: t,
      expiresAtMs: t + this.ttlMs,
      inFlight: false,
      consumed: false,
    });
    return structuredClone(approval);
  }

  verifyAndClaimExecution(params: {
    input: RunInput;
    plan: ResearchPlan;
    approval: PlanApproval | null | undefined;
    limits?: Partial<RunLimits>;
  }): ExecutionApprovalClaim {
    this.pruneExpired();
    const { binding, resolvedLimits } = verifyPlanApproval(
      params.plan,
      params.approval,
      params.input,
      params.limits,
    );
    const clientApproval = params.approval!;
    const rec = this.approvals.get(clientApproval.id);
    if (!rec) {
      throw new PlanApprovalError(
        "APPROVAL_UNKNOWN",
        "Execution blocked: HTTP approval was not minted by POST /runs/approve on this server (or has expired).",
      );
    }
    const proposal = this.proposals.get(rec.planId);
    if (!proposal) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Execution blocked: the server proposal backing this approval has expired.",
      );
    }
    if (
      rec.planId !== params.plan.id ||
      rec.planRevision !== params.plan.revision ||
      rec.workflowDigest !== params.plan.workflowDigest ||
      rec.approval.workflowDigest !== clientApproval.workflowDigest ||
      rec.approval.planId !== clientApproval.planId ||
      rec.approval.planRevision !== clientApproval.planRevision
    ) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        "Execution blocked: approval does not match the server-stored plan revision or digest.",
      );
    }
    assertBoundInputsMatch(rec.binding.input, binding.input, "Execution input");
    const serverLimits = resolveExecutionLimits(rec.binding.maxLimits, params.limits);
    if (rec.consumed) {
      throw new PlanApprovalError(
        "APPROVAL_ALREADY_USED",
        "Execution blocked: this approval has already been used. Call POST /runs/approve for explicit new consent.",
      );
    }
    if (rec.inFlight) {
      throw new PlanApprovalError(
        "APPROVAL_IN_FLIGHT",
        "Execution blocked: this approval is already running.",
      );
    }

    // Atomic synchronous claim before any await.
    rec.inFlight = true;
    let released = false;
    return {
      input: toRunInput(rec.binding.input),
      plan: structuredClone(proposal.plan),
      approval: structuredClone(rec.approval),
      limits: { ...serverLimits, ...resolvedLimits },
      release: () => {
        if (released) return;
        released = true;
        rec.inFlight = false;
        rec.consumed = true;
      },
    };
  }
}

export const defaultHttpApprovalRegistry = new HttpApprovalRegistry();
