import { randomBytes } from "node:crypto";

const FUTURE_AGI_TRACES_ENDPOINT = "https://api.futureagi.com/tracer/v1/traces";
const EXPORT_TIMEOUT_MS = 5_000;
const MAX_SPANS = 256;
const MAX_PAYLOAD_BYTES = 1_048_576; // Well under Future AGI's 16 MiB OTLP/HTTP cap
const MAX_RESPONSE_BYTES = 65_536; // Bounded read for OTLP ExportTraceServiceResponse
const MAX_PROJECT_NAME_LENGTH = 128;
const MAX_UNIX_MS = 4_102_444_800_000; // 2100-01-01T00:00:00Z

const SAFE_RUN_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const SECRET_LIKE_RE =
  /(?:^|[_:-])(?:sk|pk|fi|ghp|gho|xox[abps]|aiza|bearer)[_-]?[A-Za-z0-9]{8,}/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

const ALLOWED_ACTIONS = new Set<string>([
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
]);

const ALLOWED_STATUSES = new Set<string>([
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
]);

const OK_STATUSES = new Set<string>(["ok", "success", "complete", "completed"]);
const ERROR_STATUSES = new Set<string>([
  "error",
  "failed",
  "timeout",
  "blocked",
  "rate_limited",
  "invalid",
]);

const OTLP_STATUS_UNSET = 0;
const OTLP_STATUS_OK = 1;
const OTLP_STATUS_ERROR = 2;
const OTLP_SPAN_KIND_INTERNAL = 1;

export interface TelemetrySpanInput {
  action: string;
  startMs: number;
  endMs: number;
  status: string;
  count?: number;
}

export type TelemetryStatus = "sent" | "missing_credentials" | "failed";

export interface TelemetryFinishResult {
  status: TelemetryStatus;
  traceId: string;
  events: unknown[];
}

export interface TelemetryClient {
  span(event: TelemetrySpanInput): void;
  finish(): Promise<TelemetryFinishResult>;
  traceId: string;
}

interface RedactedSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  action: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  status: string;
  count?: number;
}

interface OtlpAttribute {
  key: string;
  value:
    | { stringValue: string }
    | { intValue: string }
    | { boolValue: boolean };
}

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpAttribute[];
  status: { code: number };
}

function generateNonZeroHexId(byteLength: number): string {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const buf = randomBytes(byteLength);
    if (buf.some((byte) => byte !== 0)) {
      return buf.toString("hex");
    }
  }
  const fallback = randomBytes(byteLength);
  fallback[byteLength - 1] = 1;
  return fallback.toString("hex");
}

function sanitizeToken(
  raw: unknown,
  allowlist: Set<string>,
  normalizeSeparators: boolean,
): string {
  if (typeof raw !== "string") return "unknown";
  let normalized = raw.trim().toLowerCase();
  if (normalizeSeparators) {
    normalized = normalized.replace(/[\s-]+/g, "_");
  }
  if (!allowlist.has(normalized)) return "unknown";
  if (normalized === "cancelled") return "canceled";
  return normalized;
}

function sanitizeRunId(raw: unknown): string {
  if (typeof raw !== "string") return "redacted";
  if (!SAFE_RUN_ID_RE.test(raw)) return "redacted";
  if (SECRET_LIKE_RE.test(raw)) return "redacted";
  return raw;
}

function redactRunIdForCredentials(
  runId: string,
  apiKey: string,
  secretKey: string,
): string {
  if (runId === "redacted") return runId;
  if (
    (apiKey.length > 0 && runId.includes(apiKey)) ||
    (secretKey.length > 0 && runId.includes(secretKey))
  ) {
    return "redacted";
  }
  return runId;
}

function sanitizeUnixMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallbackMs;
  if (raw < 0) return 0;
  if (raw > MAX_UNIX_MS) return MAX_UNIX_MS;
  return Math.trunc(raw);
}

function sanitizeCount(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    return undefined;
  }
  return Math.min(Math.trunc(raw), Number.MAX_SAFE_INTEGER);
}

function msToUnixNanoString(ms: number): string {
  return (BigInt(ms) * 1_000_000n).toString();
}

function mapFiSpanKind(action: string): string {
  if (action === "model_call" || action === "synthesize") return "LLM";
  if (
    action === "search" ||
    action === "follow_reference" ||
    action === "seek_challenge"
  ) {
    return "RETRIEVER";
  }
  if (
    action === "verify" ||
    action === "verify_anchor" ||
    action === "evaluate"
  ) {
    return "EVALUATOR";
  }
  if (action === "plan") return "AGENT";
  return "TOOL";
}

function mapOtlpStatusCode(status: string): number {
  if (OK_STATUSES.has(status)) return OTLP_STATUS_OK;
  if (ERROR_STATUSES.has(status)) return OTLP_STATUS_ERROR;
  return OTLP_STATUS_UNSET;
}

function parseMediaType(raw: string | null): string {
  if (raw === null) return "";
  const semicolonIdx = raw.indexOf(";");
  const mediaType = semicolonIdx === -1 ? raw : raw.slice(0, semicolonIdx);
  return mediaType.trim().toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isZeroRejectedSpans(value: unknown): boolean {
  if (typeof value === "number") {
    return Object.is(value, 0);
  }
  if (typeof value === "string") {
    return value === "0";
  }
  return false;
}

function isValidOtlpSuccessBody(rawText: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return false;
  }

  if (!isPlainObject(parsed)) {
    return false;
  }

  const topKeys = Object.keys(parsed);
  if (topKeys.length === 0) {
    return true;
  }

  let partialSuccessKey: string | undefined;
  for (const key of topKeys) {
    if (key === "partialSuccess" || key === "partial_success") {
      if (partialSuccessKey !== undefined) {
        return false;
      }
      partialSuccessKey = key;
    } else {
      return false;
    }
  }

  if (partialSuccessKey === undefined) {
    return false;
  }

  const partialSuccess = parsed[partialSuccessKey];
  if (!isPlainObject(partialSuccess)) {
    return false;
  }

  let rejectedKey: string | undefined;
  let errorMessageKey: string | undefined;
  for (const key of Object.keys(partialSuccess)) {
    if (key === "rejectedSpans" || key === "rejected_spans") {
      if (rejectedKey !== undefined) {
        return false;
      }
      rejectedKey = key;
    } else if (key === "errorMessage" || key === "error_message") {
      if (errorMessageKey !== undefined) {
        return false;
      }
      errorMessageKey = key;
    } else {
      return false;
    }
  }

  if (
    rejectedKey !== undefined &&
    !isZeroRejectedSpans(partialSuccess[rejectedKey])
  ) {
    return false;
  }

  if (
    errorMessageKey !== undefined &&
    typeof partialSuccess[errorMessageKey] !== "string"
  ) {
    return false;
  }

  return true;
}

function cancelBodySafely(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
): Promise<void> {
  if (!body || typeof body.cancel !== "function" || body.locked) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      body.cancel().catch(() => {});
      resolve();
      return;
    }
    const onAbort = () => {
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    body
      .cancel()
      .catch(() => {})
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      });
  });
}

async function readBoundedResponseBody(
  response: Response,
  signal: AbortSignal,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const rawContentLength = response.headers.get("content-length");
  if (rawContentLength !== null) {
    const trimmed = rawContentLength.trim();
    if (!/^[0-9]+$/.test(trimmed)) {
      await cancelBodySafely(response.body, signal);
      return { ok: false };
    }
    const contentLength = Number(trimmed);
    if (!Number.isSafeInteger(contentLength) || contentLength > MAX_RESPONSE_BYTES) {
      await cancelBodySafely(response.body, signal);
      return { ok: false };
    }
  }

  if (!response.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = response.body.getReader();
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  abortPromise.catch(() => {});

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const result = await Promise.race([reader.read(), abortPromise]);
      if (result.done) break;
      const value = result.value;
      if (!(value instanceof Uint8Array)) {
        reader.cancel().catch(() => {});
        return { ok: false };
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } catch {
    reader.cancel().catch(() => {});
    return { ok: false };
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors when the stream is errored or has a pending read.
    }
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

async function isAcceptedOtlpResponse(
  response: Response,
  signal: AbortSignal,
): Promise<boolean> {
  if (!response.ok) {
    await cancelBodySafely(response.body, signal);
    return false;
  }

  const mediaType = parseMediaType(response.headers.get("content-type"));
  const isJsonContentType = mediaType === "application/json";
  const isAllowedMediaType =
    mediaType === "" || isJsonContentType || mediaType === "text/plain";
  if (!isAllowedMediaType) {
    await cancelBodySafely(response.body, signal);
    return false;
  }

  const bodyResult = await readBoundedResponseBody(response, signal);
  if (!bodyResult.ok) {
    return false;
  }

  if (bodyResult.bytes.byteLength === 0) {
    return !isJsonContentType;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bodyResult.bytes);
  } catch {
    return false;
  }

  return isValidOtlpSuccessBody(text);
}

function readServerConfig():
  | { kind: "ok"; apiKey: string; secretKey: string; projectName: string }
  | { kind: "missing" }
  | { kind: "invalid" } {
  const apiKey = (process.env.FI_API_KEY ?? "").trim();
  const secretKey = (process.env.FI_SECRET_KEY ?? "").trim();
  const projectName = (process.env.FI_PROJECT_NAME ?? "").trim();

  if (!apiKey || !secretKey || !projectName) {
    return { kind: "missing" };
  }
  if (
    projectName.length > MAX_PROJECT_NAME_LENGTH ||
    CONTROL_CHAR_RE.test(projectName)
  ) {
    return { kind: "invalid" };
  }
  return { kind: "ok", apiKey, secretKey, projectName };
}

function cloneEvents(records: RedactedSpanRecord[]): RedactedSpanRecord[] {
  return records.map((record) => ({ ...record }));
}

function buildOtlpPayload(params: {
  traceId: string;
  rootSpanId: string;
  runId: string;
  projectName: string;
  rootStartMs: number;
  rootEndMs: number;
  records: RedactedSpanRecord[];
  droppedSpanCount: number;
}): string {
  const {
    traceId,
    rootSpanId,
    runId,
    projectName,
    rootStartMs,
    rootEndMs,
    records,
    droppedSpanCount,
  } = params;

  const hasError = records.some((r) => ERROR_STATUSES.has(r.status));
  const hasOk = records.some((r) => OK_STATUSES.has(r.status));
  const rootStatusCode = hasError
    ? OTLP_STATUS_ERROR
    : hasOk
      ? OTLP_STATUS_OK
      : OTLP_STATUS_UNSET;

  const rootAttributes: OtlpAttribute[] = [
    { key: "fi.span.kind", value: { stringValue: "AGENT" } },
    { key: "sift.run_id", value: { stringValue: runId } },
    { key: "sift.span_count", value: { intValue: String(records.length) } },
    { key: "sift.duration_ms", value: { intValue: String(rootEndMs - rootStartMs) } },
    { key: "sift.redacted", value: { boolValue: true } },
  ];
  if (droppedSpanCount > 0) {
    rootAttributes.push({
      key: "sift.dropped_spans",
      value: { intValue: String(droppedSpanCount) },
    });
  }

  const rootSpan: OtlpSpan = {
    traceId,
    spanId: rootSpanId,
    name: "sift.run",
    kind: OTLP_SPAN_KIND_INTERNAL,
    startTimeUnixNano: msToUnixNanoString(rootStartMs),
    endTimeUnixNano: msToUnixNanoString(rootEndMs),
    attributes: rootAttributes,
    status: { code: rootStatusCode },
  };

  const childSpans: OtlpSpan[] = records.map((record) => {
    const attributes: OtlpAttribute[] = [
      { key: "fi.span.kind", value: { stringValue: mapFiSpanKind(record.action) } },
      { key: "sift.run_id", value: { stringValue: runId } },
      { key: "sift.action", value: { stringValue: record.action } },
      { key: "sift.status", value: { stringValue: record.status } },
      { key: "sift.duration_ms", value: { intValue: String(record.durationMs) } },
    ];
    if (record.count !== undefined) {
      attributes.push({
        key: "sift.count",
        value: { intValue: String(record.count) },
      });
    }
    return {
      traceId: record.traceId,
      spanId: record.spanId,
      parentSpanId: record.parentSpanId,
      name: `sift.${record.action}`,
      kind: OTLP_SPAN_KIND_INTERNAL,
      startTimeUnixNano: msToUnixNanoString(record.startMs),
      endTimeUnixNano: msToUnixNanoString(record.endMs),
      attributes,
      status: { code: mapOtlpStatusCode(record.status) },
    };
  });

  // Future AGI requires project_name and project_type on the OTLP resource.
  return JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "sift-backend" } },
            { key: "project_name", value: { stringValue: projectName } },
            { key: "project_type", value: { stringValue: "observe" } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "sift.telemetry" },
            spans: [rootSpan, ...childSpans],
          },
        ],
      },
    ],
  });
}

/**
 * Creates a single-run, redacted telemetry collector backed by Future AGI's
 * documented OTLP/HTTP endpoint (`https://api.futureagi.com/tracer/v1/traces`).
 *
 * Initialize before the first model call. Only allowlisted span metadata and
 * timings are recorded; raw prompts, excerpts, URLs, and credentials are never
 * stored or exported. Calling `finish()` never throws and is idempotent.
 */
export function createTelemetry(runId: string): TelemetryClient {
  const traceId = generateNonZeroHexId(16);
  const rootSpanId = generateNonZeroHexId(8);
  const safeRunId = sanitizeRunId(runId);
  const createdAtMs = sanitizeUnixMs(Date.now(), 0);
  const records: RedactedSpanRecord[] = [];
  let droppedSpanCount = 0;
  let finishedPromise: Promise<TelemetryFinishResult> | undefined;

  function span(event: TelemetrySpanInput): void {
    if (finishedPromise !== undefined) return;
    if (typeof event !== "object" || event === null) return;
    if (records.length >= MAX_SPANS) {
      droppedSpanCount += 1;
      return;
    }

    const nowMs = sanitizeUnixMs(Date.now(), createdAtMs);
    const startMs = sanitizeUnixMs(event.startMs, nowMs);
    const rawEndMs = sanitizeUnixMs(event.endMs, startMs);
    const endMs = rawEndMs < startMs ? startMs : rawEndMs;
    const action = sanitizeToken(event.action, ALLOWED_ACTIONS, true);
    const status = sanitizeToken(event.status, ALLOWED_STATUSES, false);
    const count = sanitizeCount(event.count);

    const record: RedactedSpanRecord = {
      traceId,
      spanId: generateNonZeroHexId(8),
      parentSpanId: rootSpanId,
      action,
      startMs,
      endMs,
      durationMs: endMs - startMs,
      status,
    };
    if (count !== undefined) {
      record.count = count;
    }
    records.push(record);
  }

  async function runFinish(): Promise<TelemetryFinishResult> {
    const events = cloneEvents(records);
    const config = readServerConfig();

    if (config.kind === "missing") {
      return { status: "missing_credentials", traceId, events };
    }
    if (config.kind === "invalid") {
      return { status: "failed", traceId, events };
    }

    let rootStartMs = createdAtMs;
    let rootEndMs = Math.max(createdAtMs, sanitizeUnixMs(Date.now(), createdAtMs));
    for (const record of records) {
      if (record.startMs < rootStartMs) rootStartMs = record.startMs;
      if (record.endMs > rootEndMs) rootEndMs = record.endMs;
    }

    const exportRunId = redactRunIdForCredentials(
      safeRunId,
      config.apiKey,
      config.secretKey,
    );
    const payload = buildOtlpPayload({
      traceId,
      rootSpanId,
      runId: exportRunId,
      projectName: config.projectName,
      rootStartMs,
      rootEndMs,
      records,
      droppedSpanCount,
    });

    if (Buffer.byteLength(payload, "utf8") > MAX_PAYLOAD_BYTES) {
      return { status: "failed", traceId, events };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, EXPORT_TIMEOUT_MS);

    try {
      const response = await fetch(FUTURE_AGI_TRACES_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": config.apiKey,
          "X-Secret-Key": config.secretKey,
        },
        body: payload,
        redirect: "error",
        signal: controller.signal,
      });

      const accepted = await isAcceptedOtlpResponse(response, controller.signal);

      return {
        status: accepted ? "sent" : "failed",
        traceId,
        events,
      };
    } catch {
      return { status: "failed", traceId, events };
    } finally {
      clearTimeout(timer);
    }
  }

  function finish(): Promise<TelemetryFinishResult> {
    if (finishedPromise === undefined) {
      finishedPromise = runFinish();
    }
    return finishedPromise.then((res) => ({
      ...res,
      events: cloneEvents(res.events as RedactedSpanRecord[]),
    }));
  }

  return { span, finish, traceId };
}
