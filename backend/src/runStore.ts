import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

const SAFE_RUN_ID_RE = /^[a-zA-Z0-9._:-]+$/;
const SAFE_IDENT_RE = /^[a-zA-Z0-9._:/-]+$/;
const SAFE_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const DEFAULT_RUNS_DIR = resolve(process.cwd(), "..", ".local", "runs");

export function resolveSafeRunDir(dataDir: string, runId: string): string {
  if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
    throw new Error(`Unsafe run ID: "${runId}".`);
  }
  const stem = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const base = resolve(dataDir);
  const target = resolve(base, stem);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error("Run directory escapes configured data directory.");
  }
  return target;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|fi|pk|ak)-[a-zA-Z0-9_-]{12,}\b/g,
  /\bBearer\s+[a-zA-Z0-9._\-+/=]{8,}\b/gi,
  /([?&](?:api_?key|access_?token|token|secret|key|auth|password|signature)=)[^&\s"']+/gi,
];

/**
 * Redacts potential secrets, bearer tokens, URL auth query params, and any
 * active sensitive environment variable values from private trace/run strings.
 */
export function redactText(input: string): string {
  let out = input;
  for (const envName of [
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "SEARCH_API_KEY",
    "FI_API_KEY",
    "FI_SECRET_KEY",
  ]) {
    const val = process.env[envName];
    if (val && val.length >= 6) {
      out = out.split(val).join(`[REDACTED:${envName}]`);
    }
  }
  out = out.replace(SECRET_PATTERNS[0], "[REDACTED:KEY]");
  out = out.replace(SECRET_PATTERNS[1], "Bearer [REDACTED]");
  out = out.replace(SECRET_PATTERNS[2], "$1[REDACTED]");
  return out;
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        lower.includes("apikey") ||
        lower.includes("api_key") ||
        lower.includes("secret") ||
        lower.includes("authorization") ||
        lower.includes("password") ||
        lower === "rawprompt" ||
        lower === "prompt"
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v);
      }
    }
    return out;
  }
  return value;
}

export const TRACE_ALLOWED_ACTIONS = new Set<string>([
  "plan",
  "approve",
  "search",
  "open",
  "open_source",
  "fetch",
  "fetch_source",
  "ingest",
  "follow_reference",
  "inspect_passage",
  "inspect_interval",
  "seek_challenge",
  "challenge",
  "compare",
  "compare_methods",
  "check_overlap",
  "verify",
  "verify_anchor",
  "evaluate",
  "find_cut",
  "model_call",
  "synthesize",
  "report",
  "finish",
  "cancel",
  "retry",
  "baseline",
  "local",
  "telemetry_status",
  "telemetry_finish_error",
  "unknown",
]);

export const TRACE_ALLOWED_STATUSES = new Set<string>([
  "ok",
  "success",
  "complete",
  "completed",
  "partial",
  "skipped",
  "canceled",
  "cancelled",
  "error",
  "failed",
  "timeout",
  "blocked",
  "rate_limited",
  "invalid",
  "missing_credentials",
  "sent",
  "unknown",
]);

export type TraceReasonCode =
  | "APPROVAL_VERIFIED"
  | "SEARCH_COMPLETED"
  | "SEARCH_PARTIAL"
  | "SEARCH_FAILED"
  | "SEARCH_CANCELED"
  | "CHALLENGE_COMPLETED"
  | "CHALLENGE_PARTIAL"
  | "CHALLENGE_FAILED"
  | "CHALLENGE_CANCELED"
  | "SOURCE_INGESTED"
  | "SOURCE_INGEST_FAILED"
  | "SOURCE_INGEST_CANCELED"
  | "REFERENCE_RESOLVED"
  | "REFERENCE_RESOLUTION_FAILED"
  | "MODEL_STEP_COMPLETED"
  | "MODEL_STEP_FAILED"
  | "MODEL_STEP_CANCELED"
  | "PASSAGE_VERIFIED"
  | "PASSAGE_VERIFICATION_FAILED"
  | "INTERVAL_VERIFIED"
  | "INTERVAL_VERIFICATION_FAILED"
  | "CITATIONS_VERIFIED"
  | "CITATIONS_PARTIAL"
  | "ORIGIN_MATCH_COMPLETED"
  | "ORIGIN_MATCH_UNAVAILABLE"
  | "SCOPE_CHECK_COMPLETED"
  | "GRAPH_COMPILED"
  | "GRAPH_VALIDATION_FAILED"
  | "CUTS_COMPUTED"
  | "ANSWER_VALIDATED"
  | "ANSWER_LITERAL_FALLBACK"
  | "RUN_FINISHED";

export const TRACE_ALLOWED_REASON_CODES = new Set<string>([
  "APPROVAL_VERIFIED",
  "SEARCH_COMPLETED",
  "SEARCH_PARTIAL",
  "SEARCH_FAILED",
  "SEARCH_CANCELED",
  "CHALLENGE_COMPLETED",
  "CHALLENGE_PARTIAL",
  "CHALLENGE_FAILED",
  "CHALLENGE_CANCELED",
  "SOURCE_INGESTED",
  "SOURCE_INGEST_FAILED",
  "SOURCE_INGEST_CANCELED",
  "REFERENCE_RESOLVED",
  "REFERENCE_RESOLUTION_FAILED",
  "MODEL_STEP_COMPLETED",
  "MODEL_STEP_FAILED",
  "MODEL_STEP_CANCELED",
  "PASSAGE_VERIFIED",
  "PASSAGE_VERIFICATION_FAILED",
  "INTERVAL_VERIFIED",
  "INTERVAL_VERIFICATION_FAILED",
  "CITATIONS_VERIFIED",
  "CITATIONS_PARTIAL",
  "ORIGIN_MATCH_COMPLETED",
  "ORIGIN_MATCH_UNAVAILABLE",
  "SCOPE_CHECK_COMPLETED",
  "GRAPH_COMPILED",
  "GRAPH_VALIDATION_FAILED",
  "CUTS_COMPUTED",
  "ANSWER_VALIDATED",
  "ANSWER_LITERAL_FALLBACK",
  "RUN_FINISHED",
]);

export type TraceErrorCode =
  | "UNSUPPORTED_MIME"
  | "MALFORMED_FILE"
  | "OVERSIZED_RESPONSE"
  | "FETCH_FAILED"
  | "ACCESS_CHALLENGE_HTML"
  | "INACCESSIBLE_PDF"
  | "PASSWORD_PROTECTED_PDF"
  | "MISSING_CAPTIONS"
  | "MEDIA_LIMIT_EXCEEDED"
  | "INVALID_LOCATOR"
  | "AMBIGUOUS_LOCATOR"
  | "EXTRACTION_FAILED"
  | "TAMPERED_RECORD"
  | "INTEGRITY_MISMATCH"
  | "PATH_TRAVERSAL"
  | "UNSUPPORTED_LAYOUT"
  | "INVALID_URL"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "ABORTED"
  | "HTTP_STATUS"
  | "NETWORK_ERROR"
  | "PARSE_ERROR"
  | "BODY_TOO_LARGE"
  | "POLICY_BLOCKED"
  | "NOT_FOUND"
  | "NO_OPEN_ACCESS_URL"
  | "CODEX_EXEC_FAILED"
  | "CODEX_TIMEOUT"
  | "CODEX_ABORTED"
  | "CODEX_AUTH_MISSING"
  | "CODEX_MALFORMED_OUTPUT"
  | "CODEX_UNAVAILABLE"
  | "SEARCH_PARTIAL_OR_FAILED"
  | "UNKNOWN_ERROR";

export const TRACE_ALLOWED_ERROR_CODES = new Set<string>([
  "UNSUPPORTED_MIME",
  "MALFORMED_FILE",
  "OVERSIZED_RESPONSE",
  "FETCH_FAILED",
  "ACCESS_CHALLENGE_HTML",
  "INACCESSIBLE_PDF",
  "PASSWORD_PROTECTED_PDF",
  "MISSING_CAPTIONS",
  "MEDIA_LIMIT_EXCEEDED",
  "INVALID_LOCATOR",
  "AMBIGUOUS_LOCATOR",
  "EXTRACTION_FAILED",
  "TAMPERED_RECORD",
  "INTEGRITY_MISMATCH",
  "PATH_TRAVERSAL",
  "UNSUPPORTED_LAYOUT",
  "INVALID_URL",
  "RATE_LIMITED",
  "TIMEOUT",
  "ABORTED",
  "HTTP_STATUS",
  "NETWORK_ERROR",
  "PARSE_ERROR",
  "BODY_TOO_LARGE",
  "POLICY_BLOCKED",
  "NOT_FOUND",
  "NO_OPEN_ACCESS_URL",
  "CODEX_EXEC_FAILED",
  "CODEX_TIMEOUT",
  "CODEX_ABORTED",
  "CODEX_AUTH_MISSING",
  "CODEX_MALFORMED_OUTPUT",
  "CODEX_UNAVAILABLE",
  "SEARCH_PARTIAL_OR_FAILED",
  "UNKNOWN_ERROR",
]);

export const TRACE_ALLOWED_GATE_BLOCKERS = new Set<string>([
  "run_canceled",
  "run_failed",
  "run_incomplete",
  "no_source_ingested",
  "no_emitted_citation",
  "no_verified_citation",
  "rejected_citations_present",
  "no_verified_primary_source",
  "no_primary_source_ingested",
  "primary_source_not_cited",
  "no_verified_anchor",
  "no_challenge_query_attempted",
  "challenge_query_partial",
  "challenge_query_failed",
  "telemetry_missing_credentials",
  "telemetry_export_failed",
]);

const TRACE_NUMERIC_SCORE_KEYS = new Set<string>([
  "primarySourceCount",
  "citedPrimarySourceCount",
  "secondarySourceCount",
  "unknownSourceCount",
  "ingestedDocumentCount",
  "candidateCount",
  "verifiedAnchorCount",
  "citedCount",
  "verifiedCitationCount",
  "rejectedCitationCount",
  "challengeResultCount",
  "untrustedSourceFlags",
  "gapCount",
  "searchRequests",
  "modelCalls",
  "modelRetries",
  "elapsedMs",
]);

const TRACE_BOOLEAN_SCORE_KEYS = new Set<string>([
  "challengeAttempted",
  "partialCoverage",
]);

export interface RedactedTraceSpan {
  action: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  status: string;
  count?: number;
  reasonCode?: TraceReasonCode;
  errorCode?: TraceErrorCode;
}

export interface RedactedTraceTelemetryEvent {
  action: string;
  startMs?: number;
  endMs?: number;
  durationMs?: number;
  status: string;
  count?: number;
}

export interface RedactedTraceRecord {
  version: 1;
  runId: string;
  parentRunId: string | null;
  traceId: string;
  mode: "baseline" | "agent";
  telemetryStatus: "sent" | "missing_credentials" | "failed";
  model: string;
  promptVersion: string;
  startedAt: string;
  completedAt: string;
  status: string;
  gateStatus: "passed" | "blocked";
  gateBlockers: string[];
  spans: RedactedTraceSpan[];
  scores: Record<string, number | boolean | string | null>;
  telemetryEvents: RedactedTraceTelemetryEvent[];
}

export function normalizeTraceErrorCode(raw: string | undefined): TraceErrorCode | undefined {
  if (!raw) return undefined;
  return TRACE_ALLOWED_ERROR_CODES.has(raw) ? (raw as TraceErrorCode) : "UNKNOWN_ERROR";
}

function safeIdent(raw: unknown, fallback: string, maxLen = 80): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || !SAFE_IDENT_RE.test(trimmed)) return fallback;
  return trimmed;
}

function safeIso(raw: unknown): string {
  if (typeof raw === "string" && SAFE_ISO_RE.test(raw)) return raw;
  return "";
}

function safeFiniteInt(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.trunc(raw);
}

/**
 * Strictly rebuilds a redacted trace record using allowlisted structural fields,
 * enums, codes, booleans, timestamps, and finite numbers. Strips ALL untrusted
 * prose (`safeReason`, `detail`, `reason`, `answer`, quotes, prompts, etc.).
 */
export function sanitizeRedactedTrace(raw: unknown): RedactedTraceRecord {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const mode = obj.mode === "baseline" ? "baseline" : "agent";
  const telemetryStatus =
    obj.telemetryStatus === "sent" || obj.telemetryStatus === "missing_credentials"
      ? obj.telemetryStatus
      : "failed";
  const gateStatus = obj.gateStatus === "passed" ? "passed" : "blocked";
  const status = typeof obj.status === "string" && TRACE_ALLOWED_STATUSES.has(obj.status)
    ? obj.status
    : "unknown";

  const gateBlockers: string[] = [];
  if (Array.isArray(obj.gateBlockers)) {
    for (const b of obj.gateBlockers) {
      if (typeof b === "string" && TRACE_ALLOWED_GATE_BLOCKERS.has(b)) {
        gateBlockers.push(b);
      }
    }
  }

  const spans: RedactedTraceSpan[] = [];
  if (Array.isArray(obj.spans)) {
    for (const entry of obj.spans) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const s = entry as Record<string, unknown>;
      const action =
        typeof s.action === "string" && TRACE_ALLOWED_ACTIONS.has(s.action)
          ? s.action
          : "unknown";
      const spanStatus =
        typeof s.status === "string" && TRACE_ALLOWED_STATUSES.has(s.status)
          ? s.status
          : "unknown";
      const startMs = safeFiniteInt(s.startMs) ?? 0;
      const endMs = Math.max(startMs, safeFiniteInt(s.endMs) ?? startMs);
      const durationMs = Math.max(0, safeFiniteInt(s.durationMs) ?? endMs - startMs);
      const count = safeFiniteInt(s.count);
      const reasonCode =
        typeof s.reasonCode === "string" && TRACE_ALLOWED_REASON_CODES.has(s.reasonCode)
          ? (s.reasonCode as TraceReasonCode)
          : undefined;
      const errorCode =
        typeof s.errorCode === "string" ? normalizeTraceErrorCode(s.errorCode) : undefined;

      spans.push({
        action,
        startMs,
        endMs,
        durationMs,
        status: spanStatus,
        ...(count !== undefined && count >= 0 ? { count } : {}),
        ...(reasonCode ? { reasonCode } : {}),
        ...(errorCode ? { errorCode } : {}),
      });
    }
  }

  const scores: Record<string, number | boolean | string | null> = {};
  if (obj.scores && typeof obj.scores === "object" && !Array.isArray(obj.scores)) {
    const rawScores = obj.scores as Record<string, unknown>;
    if (rawScores.mode === "baseline" || rawScores.mode === "agent") {
      scores.mode = rawScores.mode;
    }
    for (const key of TRACE_NUMERIC_SCORE_KEYS) {
      const val = rawScores[key];
      if (typeof val === "number" && Number.isFinite(val)) {
        scores[key] = Math.trunc(val);
      }
    }
    if (rawScores.anchorValidity === null) {
      scores.anchorValidity = null;
    } else if (
      typeof rawScores.anchorValidity === "number" &&
      Number.isFinite(rawScores.anchorValidity) &&
      rawScores.anchorValidity >= 0 &&
      rawScores.anchorValidity <= 1
    ) {
      scores.anchorValidity = rawScores.anchorValidity;
    }
    for (const key of TRACE_BOOLEAN_SCORE_KEYS) {
      if (typeof rawScores[key] === "boolean") {
        scores[key] = rawScores[key];
      }
    }
  }

  const telemetryEvents: RedactedTraceTelemetryEvent[] = [];
  if (Array.isArray(obj.telemetryEvents)) {
    for (const entry of obj.telemetryEvents) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const ev = entry as Record<string, unknown>;
      const action =
        typeof ev.action === "string" && TRACE_ALLOWED_ACTIONS.has(ev.action)
          ? ev.action
          : "unknown";
      const evStatus =
        typeof ev.status === "string" && TRACE_ALLOWED_STATUSES.has(ev.status)
          ? ev.status
          : "unknown";
      const startMs = safeFiniteInt(ev.startMs);
      const endMs = safeFiniteInt(ev.endMs);
      const durationMs =
        safeFiniteInt(ev.durationMs) ??
        (startMs !== undefined && endMs !== undefined ? Math.max(0, endMs - startMs) : undefined);
      const count = safeFiniteInt(ev.count);
      telemetryEvents.push({
        action,
        ...(startMs !== undefined ? { startMs } : {}),
        ...(endMs !== undefined ? { endMs } : {}),
        ...(durationMs !== undefined && durationMs >= 0 ? { durationMs } : {}),
        status: evStatus,
        ...(count !== undefined && count >= 0 ? { count } : {}),
      });
    }
  }

  return {
    version: 1,
    runId: safeIdent(obj.runId, "run:unknown", 96),
    parentRunId: obj.parentRunId === null || obj.parentRunId === undefined
      ? null
      : safeIdent(obj.parentRunId, "run:unknown", 96),
    traceId: safeIdent(obj.traceId, "trace:unknown", 128),
    mode,
    telemetryStatus,
    model: safeIdent(obj.model, "unknown", 80),
    promptVersion: safeIdent(obj.promptVersion, "unknown", 80),
    startedAt: safeIso(obj.startedAt),
    completedAt: safeIso(obj.completedAt),
    status,
    gateStatus,
    gateBlockers,
    spans,
    scores,
    telemetryEvents,
  };
}

export interface SavedRunPaths {
  runDir: string;
  runJsonPath: string;
  traceJsonPath: string;
  snapshotJsonPath?: string;
}

export async function saveRunArtifacts(
  dataDir: string,
  runId: string,
  runRecord: unknown,
  redactedTrace: RedactedTraceRecord,
  snapshot?: unknown,
): Promise<SavedRunPaths> {
  const runDir = resolveSafeRunDir(dataDir, runId);
  await mkdir(runDir, { recursive: true, mode: 0o700 });

  const runJsonPath = resolve(runDir, "run.json");
  const traceJsonPath = resolve(runDir, "trace.redacted.json");

  const sanitizedTrace = sanitizeRedactedTrace(redactedTrace);
  await writeFile(runJsonPath, JSON.stringify(runRecord, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  await writeFile(traceJsonPath, JSON.stringify(sanitizedTrace, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });

  if (snapshot !== undefined && snapshot !== null) {
    const snapshotJsonPath = resolve(runDir, "snapshot.json");
    await writeFile(snapshotJsonPath, JSON.stringify(snapshot, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    return { runDir, runJsonPath, traceJsonPath, snapshotJsonPath };
  }

  return { runDir, runJsonPath, traceJsonPath };
}

export async function loadRunArtifact<T = Record<string, unknown>>(
  dataDir: string,
  runId: string,
): Promise<T | null> {
  try {
    const runDir = resolveSafeRunDir(dataDir, runId);
    const raw = await readFile(resolve(runDir, "run.json"), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function loadSnapshotArtifact<T = Record<string, unknown>>(
  dataDir: string,
  runId: string,
): Promise<T | null> {
  try {
    const runDir = resolveSafeRunDir(dataDir, runId);
    const raw = await readFile(resolve(runDir, "snapshot.json"), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function loadRedactedTrace(
  dataDir: string,
  runId: string,
): Promise<RedactedTraceRecord | null> {
  try {
    const runDir = resolveSafeRunDir(dataDir, runId);
    const raw = await readFile(resolve(runDir, "trace.redacted.json"), "utf8");
    return sanitizeRedactedTrace(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function listSavedRunIds(dataDir: string): Promise<string[]> {
  try {
    const entries = await readdir(resolve(dataDir), { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}
