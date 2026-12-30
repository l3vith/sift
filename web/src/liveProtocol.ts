import type {
  PlanApproval,
  ResearchPlan,
  RunInput,
  RunLimits,
} from "../../shared/types.ts";
import type {
  AnchorInspection,
  ApproveResearchResponse,
  CancelResearchResponse,
  GetAnchorInspectionResponse,
  GetInvestigationResponse,
  ListRunsResponse,
  LiveInvestigationBundle,
  ProposeResearchResponse,
  RevisePlanResponse,
  RunStreamDonePayload,
  StartResearchResponse,
  LiveRunEvent as RunEvent,
  RunEventMetrics,
} from "../../shared/live.ts";

export const LIVE_MODE_LABEL = "Live research" as const;
export const SAMPLE_MODE_LABEL = "Sample" as const;

export class LiveApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.name = "LiveApiError";
    this.status = status;
    this.code = code;
  }
}

export async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(path, {
      ...init,
      headers: {
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new LiveApiError(
      0,
      "NETWORK_ERROR",
      "Could not reach the local Sift backend. Start it from backend/ with: npm start",
    );
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const obj =
      data !== null && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const message =
      typeof obj.error === "string" && obj.error.trim()
        ? obj.error
        : `Request failed (HTTP ${res.status}).`;
    throw new LiveApiError(
      res.status,
      typeof obj.code === "string" ? obj.code : undefined,
      message,
    );
  }
  if (data === null || typeof data !== "object") {
    throw new LiveApiError(
      res.status,
      "INVALID_RESPONSE",
      "The local backend returned an invalid response.",
    );
  }
  return data as T;
}

export function proposeResearch(
  body: { question?: string; url?: string; limits?: Partial<RunLimits> },
  fetchImpl: typeof fetch = fetch,
): Promise<ProposeResearchResponse> {
  return requestJson<ProposeResearchResponse>(
    "/runs/propose",
    { method: "POST", body: JSON.stringify(body) },
    fetchImpl,
  );
}

export function reviseResearchPlan(
  planId: string,
  body: {
    planRevision: number;
    workflowDigest: string;
    scope?: string;
    clauses?: string[];
    unresolvedTerms?: string[];
    settings?: Partial<ResearchPlan["settings"]>;
    limits?: Partial<RunLimits>;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RevisePlanResponse> {
  return requestJson<RevisePlanResponse>(
    `/runs/${encodeURIComponent(planId)}/plan`,
    { method: "PATCH", body: JSON.stringify(body) },
    fetchImpl,
  );
}

export function approveResearchPlan(
  body: { planId: string; planRevision: number; workflowDigest: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ApproveResearchResponse> {
  return requestJson<ApproveResearchResponse>(
    "/runs/approve",
    { method: "POST", body: JSON.stringify(body) },
    fetchImpl,
  );
}

export function startStreamingResearch(
  body: {
    input: RunInput;
    plan: ResearchPlan;
    approval: PlanApproval;
    mode?: "agent" | "baseline";
    limits?: Partial<RunLimits>;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<StartResearchResponse> {
  return requestJson<StartResearchResponse>(
    "/runs/execute",
    {
      method: "POST",
      body: JSON.stringify({ ...body, stream: true }),
    },
    fetchImpl,
  );
}

export function cancelResearchRun(
  runId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CancelResearchResponse> {
  return requestJson<CancelResearchResponse>(
    `/runs/${encodeURIComponent(runId)}/cancel`,
    { method: "POST", body: JSON.stringify({}) },
    fetchImpl,
  );
}

export function listResearchRuns(
  fetchImpl: typeof fetch = fetch,
): Promise<ListRunsResponse> {
  return requestJson<ListRunsResponse>("/runs", { method: "GET" }, fetchImpl);
}

export function getResearchInvestigation(
  runId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GetInvestigationResponse> {
  return requestJson<GetInvestigationResponse>(
    `/runs/${encodeURIComponent(runId)}`,
    { method: "GET" },
    fetchImpl,
  );
}

export function getAnchorInspection(
  runId: string,
  anchorId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GetAnchorInspectionResponse> {
  return requestJson<GetAnchorInspectionResponse>(
    `/runs/${encodeURIComponent(runId)}/anchors/${encodeURIComponent(anchorId)}`,
    { method: "GET" },
    fetchImpl,
  );
}

export function approvalMatchesPlan(
  approval: PlanApproval | null | undefined,
  plan: ResearchPlan | null | undefined,
): boolean {
  if (!approval || !plan) return false;
  return (
    approval.status === "approved" &&
    approval.planId === plan.id &&
    approval.planRevision === plan.revision &&
    approval.workflowDigest === plan.workflowDigest
  );
}

export interface SseMessage {
  id?: string;
  event: string;
  data: string;
}

export function createSseParser(
  onMessage: (message: SseMessage) => void,
): { push: (chunk: string) => void; flush: () => void } {
  let buffer = "";
  const parseFrame = (frame: string) => {
    let eventName = "message";
    let id: string | undefined;
    let data = "";
    let hasData = false;
    for (const rawLine of frame.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(":")) continue;
      const colon = rawLine.indexOf(":");
      const field = colon >= 0 ? rawLine.slice(0, colon) : rawLine;
      const value =
        colon >= 0 ? rawLine.slice(colon + 1).replace(/^ /, "") : "";
      if (field === "event") eventName = value;
      else if (field === "id") id = value;
      else if (field === "data") {
        data += hasData ? `\n${value}` : value;
        hasData = true;
      }
    }
    if (hasData || eventName !== "message") {
      onMessage({ ...(id !== undefined ? { id } : {}), event: eventName, data });
    }
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      let match = /\r?\n\r?\n/.exec(buffer);
      while (match) {
        const index = match.index;
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + match[0].length);
        parseFrame(frame);
        match = /\r?\n\r?\n/.exec(buffer);
      }
    },
    flush() {
      if (buffer.trim().length > 0) {
        const frame = buffer;
        buffer = "";
        parseFrame(frame);
      }
    },
  };
}

export interface StreamRunEventsOptions {
  runId: string;
  afterSequence?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onEvent: (event: RunEvent) => void;
  onDone: (payload: RunStreamDonePayload) => void;
  onError?: (error: Error) => void;
  maxReconnects?: number;
  retryDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Streams ordered research events over SSE using fetch. Reconnects from the
 * highest seen sequence (`Last-Event-ID` + `?after=`), deduplicates by sequence,
 * and ends cleanly after the backend's terminal `done` event.
 */
export async function streamRunEvents(
  options: StreamRunEventsOptions,
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxReconnects = options.maxReconnects ?? 3;
  let lastSequence = Math.max(0, Math.trunc(options.afterSequence ?? 0));
  const seenSequences = new Set<number>();
  let reconnects = 0;

  while (!options.signal?.aborted) {
    let sawDone = false;
    let fatalError: Error | null = null;
    try {
      const res = await fetchImpl(
        `/runs/${encodeURIComponent(options.runId)}/events?after=${lastSequence}`,
        {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            ...(lastSequence > 0
              ? { "Last-Event-ID": String(lastSequence) }
              : {}),
          },
          ...(options.signal ? { signal: options.signal } : {}),
        },
      );
      if (res.status === 404) {
        options.onError?.(new Error("Investigation event stream not found."));
        return;
      }
      if (!res.ok) {
        throw new Error(`Event stream failed (HTTP ${res.status}).`);
      }
      if (!res.body) {
        throw new Error("This environment does not support streaming responses.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser((message) => {
        if (message.event === "research" && message.data) {
          let event: RunEvent;
          try {
            event = JSON.parse(message.data) as RunEvent;
          } catch {
            return;
          }
          if (!event || typeof event.sequence !== "number") return;
          if (event.sequence < 1 || seenSequences.has(event.sequence)) return;
          seenSequences.add(event.sequence);
          if (event.sequence > lastSequence) lastSequence = event.sequence;
          options.onEvent(event);
        } else if (message.event === "done" && message.data) {
          let payload: RunStreamDonePayload;
          try {
            payload = JSON.parse(message.data) as RunStreamDonePayload;
          } catch {
            return;
          }
          sawDone = true;
          options.onDone(payload);
        }
      });
      try {
        while (!options.signal?.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          parser.push(decoder.decode(chunk.value, { stream: true }));
          if (sawDone) break;
        }
        parser.flush();
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      if (sawDone) return;
      if (options.signal?.aborted) return;
      fatalError = new Error("Event stream ended before the run completed.");
    } catch (err) {
      if (
        options.signal?.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      fatalError =
        err instanceof Error ? err : new Error("Event stream connection lost.");
    }

    if (options.signal?.aborted) return;
    if (reconnects >= maxReconnects) {
      options.onError?.(
        fatalError ?? new Error("Event stream disconnected before completion."),
      );
      return;
    }
    reconnects += 1;
    if (options.retryDelayMs !== 0) {
      await sleep(options.retryDelayMs ?? 400 * reconnects);
    }
  }
}

const ACTION_LABELS: Readonly<Record<string, string>> = {
  plan: "Planning research",
  approve: "Verifying approval",
  search: "Searching for sources",
  seek_challenge: "Searching for counterevidence",
  open_source: "Reading documents",
  ingest: "Reading documents",
  follow_reference: "Following cited references",
  inspect_passage: "Extracting passages",
  inspect_interval: "Inspecting media interval",
  verify_anchor: "Checking citations",
  compare_methods: "Comparing methods",
  check_overlap: "Matching shared observations",
  evaluate: "Building the evidence graph",
  find_cut: "Evaluating evidence scenarios",
  synthesize: "Preparing the answer",
  report: "Preparing the answer",
  finish: "Finalizing research",
};

const STAGE_LABELS: Readonly<Record<string, string>> = {
  plan: "Planning research",
  approval: "Verifying approval",
  fetch: "Searching for sources",
  extract: "Reading documents",
  verify: "Checking citations",
  origin_match: "Matching shared observations",
  route_compile: "Building the evidence graph",
  scenario: "Evaluating evidence scenarios",
  report: "Preparing the answer",
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  started: "In progress",
  completed: "Done",
  partial: "Partial",
  skipped: "Skipped",
  failed: "Failed",
  canceled: "Canceled",
};

export interface DescribedResearchEvent {
  headline: string;
  detail: string;
  statusLabel: string;
  isFailure: boolean;
  isSkipped: boolean;
  isTerminal: boolean;
}

/**
 * Maps backend event fields (action/stage/status/safeSummary) to observable
 * progress labels. Never derives progress from timers or private reasoning.
 */
export function describeResearchEvent(event: RunEvent): DescribedResearchEvent {
  let headline = event.action ? ACTION_LABELS[event.action] : undefined;
  if (!headline) {
    if (event.stage === "fetch" && /challenge/i.test(event.safeSummary)) {
      headline = "Searching for counterevidence";
    } else if (
      event.stage === "extract" &&
      /Inspect(ed|ing)|passage/i.test(event.safeSummary)
    ) {
      headline = "Extracting passages";
    } else {
      headline = STAGE_LABELS[event.stage] ?? "Research update";
    }
  }
  const statusLabel = STATUS_LABELS[event.status] ?? event.status;
  const isFailure =
    event.status === "failed" ||
    event.status === "partial" ||
    Boolean(event.failureCode);
  const isSkipped = event.status === "skipped";
  const isTerminal =
    event.stage === "report" &&
    (event.status === "completed" ||
      event.status === "partial" ||
      event.status === "canceled" ||
      event.status === "failed");
  return {
    headline,
    detail: event.safeSummary,
    statusLabel,
    isFailure,
    isSkipped,
    isTerminal,
  };
}

export function mergeRunEvents(
  existing: readonly RunEvent[],
  incoming: readonly RunEvent[],
): RunEvent[] {
  const bySequence = new Map<number, RunEvent>();
  for (const event of existing) {
    if (event && typeof event.sequence === "number") {
      bySequence.set(event.sequence, event);
    }
  }
  for (const event of incoming) {
    if (event && typeof event.sequence === "number") {
      const existingEvent = bySequence.get(event.sequence);
      if (!existingEvent || (event.metrics && !existingEvent.metrics)) {
        bySequence.set(event.sequence, event);
      }
    }
  }
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
}

export function isRunningStatus(status: string | null | undefined): boolean {
  return (
    status === "running" ||
    status === "queued" ||
    status === "investigating" ||
    status === "verifying"
  );
}

export interface ProgressSummary {
  latestEvent: RunEvent | null;
  latestAction: string;
  elapsedMs: number | null;
  metrics: RunEventMetrics | null;
  counts: {
    leads: number | null;
    documentsInspected: number | null;
    verifiedCitations: number | null;
    rejectedCitations: number | null;
    searchRequests: number | null;
    modelCalls: number | null;
    gaps: number | null;
  };
  remaining: {
    documents: number | null;
    searchRequests: number | null;
    modelCalls: number | null;
    deadlineSeconds: number | null;
  } | null;
  failures: RunEvent[];
  skipped: RunEvent[];
  eventCount: number;
  lastSequence: number;
}

export function summarizeResearchProgress(
  events: readonly RunEvent[],
  limits: RunLimits | null,
): ProgressSummary {
  const bySequence = new Map<number, RunEvent>();
  for (const event of events) {
    if (!event || typeof event.sequence !== "number") continue;
    if (!bySequence.has(event.sequence)) bySequence.set(event.sequence, event);
  }
  const ordered = [...bySequence.values()].sort(
    (a, b) => a.sequence - b.sequence,
  );
  const latestEvent = ordered.length ? ordered[ordered.length - 1] : null;

  let metrics: RunEventMetrics | null = null;
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (ordered[i].metrics) {
      metrics = ordered[i].metrics!;
      break;
    }
  }

  const elapsedMs = metrics
    ? metrics.elapsedMs
    : latestEvent
      ? latestEvent.elapsedMs
      : null;

  const counts = {
    leads: metrics ? metrics.candidates : null,
    documentsInspected: metrics ? metrics.inspectedDocuments : null,
    verifiedCitations: metrics ? metrics.verifiedCitations : null,
    rejectedCitations: metrics ? metrics.rejectedCitations : null,
    searchRequests: metrics ? metrics.searchRequests : null,
    modelCalls: metrics ? metrics.modelCalls : null,
    gaps: metrics ? metrics.gaps : null,
  };

  let remaining: ProgressSummary["remaining"] = null;
  if (metrics && limits) {
    remaining = {
      documents: Math.max(0, limits.maxDocuments - metrics.inspectedDocuments),
      searchRequests: Math.max(
        0,
        limits.maxSearchRequests - metrics.searchRequests,
      ),
      modelCalls: Math.max(0, limits.maxModelCalls - metrics.modelCalls),
      deadlineSeconds: Math.max(
        0,
        Math.ceil(limits.deadlineSeconds - metrics.elapsedMs / 1000),
      ),
    };
  }

  const failures = ordered.filter(
    (event) =>
      event.status === "failed" ||
      event.status === "partial" ||
      Boolean(event.failureCode),
  );
  const skipped = ordered.filter((event) => event.status === "skipped");

  return {
    latestEvent,
    latestAction: latestEvent ? describeResearchEvent(latestEvent).headline : "",
    elapsedMs,
    metrics,
    counts,
    remaining,
    failures,
    skipped,
    eventCount: ordered.length,
    lastSequence: latestEvent?.sequence ?? 0,
  };
}

export interface AnswerSentence {
  index: number;
  text: string;
  claimId: string | null;
  anchorIds: string[];
  routeIds: string[];
  role: string;
  literalFallback: boolean;
}

export function extractAnswerSentences(
  bundle: LiveInvestigationBundle | null | undefined,
): AnswerSentence[] {
  if (!bundle) return [];
  if (bundle.answerClauses.length > 0) {
    return bundle.answerClauses.map((clause, index) => ({
      index,
      text: clause.text,
      claimId: clause.claimId,
      anchorIds: [...clause.anchorIds],
      routeIds: [...clause.routeIds],
      role: clause.role,
      literalFallback: clause.literalFallback,
    }));
  }
  const answer = bundle.answer?.trim();
  if (!answer) return [];
  const parts = answer
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.map((text, index) => ({
    index,
    text,
    claimId: null,
    anchorIds: [],
    routeIds: [],
    role: "context",
    literalFallback: false,
  }));
}

export function formatElapsedMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const totalSeconds = Math.max(0, Math.round(ms / 100) / 10);
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round((totalSeconds % 60) * 10) / 10;
  return `${minutes}m ${seconds.toFixed(1)}s`;
}

export function getAnchorInspectionForUi(
  runId: string,
  anchorId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AnchorInspection> {
  return getAnchorInspection(runId, anchorId, fetchImpl).then(
    (res) => res.inspection,
  );
}
