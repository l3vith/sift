import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  LIVE_MODE_LABEL,
  SAMPLE_MODE_LABEL,
  approvalMatchesPlan,
  createSseParser,
  describeResearchEvent,
  extractAnswerSentences,
  formatElapsedMs,
  mergeRunEvents,
  streamRunEvents,
  summarizeResearchProgress,
} from "../src/liveProtocol.ts";
import { VALID_SYNTHETIC_SNAPSHOT } from "../../shared/fixtures/index.ts";

let viteServer;
let LiveResearchMod;
let LiveEvidenceMod;
let LiveCompareMod;

test.before(async () => {
  viteServer = await createServer({
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
  });
  LiveResearchMod = await viteServer.ssrLoadModule("/src/LiveResearch.tsx");
  LiveEvidenceMod = await viteServer.ssrLoadModule("/src/LiveEvidence.tsx");
  LiveCompareMod = await viteServer.ssrLoadModule("/src/LiveCompare.tsx");
});

test.after(async () => {
  await viteServer?.close();
});

const enc = new TextEncoder();

test("uncited partial answers do not offer a verified passage", () => {
  const live = makeFakeLive({
    runId: "run:partial", runStatus: "partial",
    bundle: { answer: "No verified evidence.", answerClauses: [], rejectedAnswerClauses: [], gaps: [] },
  });
  const html = renderToStaticMarkup(React.createElement(LiveResearchMod.default, { live }));
  assert.match(html, /No verified citations are available/);
  assert.match(html, /disabled="" class="liveAnswerSentence"/);
  assert.match(html, /Live backend unconfirmed/);
});

test("saved investigations keep plan controls read-only and expose a focus target for citations", () => {
  const live = makeFakeLive({
    runId: "run:saved",
    runStatus: "partial",
    input: { kind: "claim", text: "Saved question", sourceUrl: null },
    plan: {
      id: "plan:saved", revision: 1, workflowDigest: "sha256:saved", scope: "Saved scope",
      clauses: ["Saved claim"], unresolvedTerms: [], settings: { setup: true, otherInstruments: false, earlyFilter: false },
      workflow: { nodes: [] },
    },
    bundle: {
      live: false,
      answer: "A cited result.",
      answerClauses: [{
        text: "A cited result.", claimId: null, anchorIds: ["anchor:1"], routeIds: [],
        role: "finding", literalFallback: false,
      }],
      rejectedAnswerClauses: [], gaps: [],
    },
  });
  const html = renderToStaticMarkup(React.createElement(LiveResearchMod.default, { live }));
  assert.match(html, /This saved plan is read-only/);
  assert.match(html, /id="live-answer-sentence-0"/);
  assert.match(html, /disabled=""[^>]*>.*?Edit plan/s);
  assert.doesNotMatch(html, /Retry \(new approval\)/);
  assert.doesNotMatch(html, /Approve plan/);
});

test("evidence canvas root can receive focus when citation navigation opens it", () => {
  const live = makeFakeLive({
    runId: "run:focus",
    selectedSentenceIndex: 0,
    selectedClaimId: "claim:E",
    selectedAnchorId: "anc:s1-pdf-miri",
    selectedAnchorState: { status: "idle", remote: null, error: null },
    bundle: {
      live: true,
      snapshot: VALID_SYNTHETIC_SNAPSHOT,
      snapshotValid: true,
      answer: "A cited result.",
      answerClauses: [],
      rejectedAnswerClauses: [],
      gaps: [],
      independentOrigins: [],
    },
  });
  const html = renderToStaticMarkup(React.createElement(LiveEvidenceMod.default, { live }));
  assert.match(html, /class="liveEvidence"[^>]*tabindex="-1"|tabindex="-1"[^>]*class="liveEvidence"/);
});

test("startup keeps the original sample workspace and offers live research in the header", async () => {
  const { default: App } = await viteServer.ssrLoadModule("/src/App.tsx");
  const html = renderToStaticMarkup(React.createElement(App));
  assert.match(html, /data-app-mode="sample"/);
  assert.match(html, /K2-18 b biosignatures/);
  assert.match(html, /aria-label="Research mode"/);
  assert.match(html, /value="sample" selected="">Sample project/);
  assert.match(html, /value="live">Live research/);
});

function sseEvent(event, name = "research", id) {
  return `${id !== undefined ? `id: ${id}\n` : ""}event: ${name}\ndata: ${JSON.stringify(event)}\n\n`;
}

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
}

function makeEvent(sequence, overrides = {}) {
  return {
    id: `evt:${sequence}`,
    runId: "run:test",
    sequence,
    stage: "verify",
    status: "completed",
    elapsedMs: sequence * 100,
    safeSummary: `Event ${sequence}`,
    referencedRecords: [],
    failureCode: null,
    ...overrides,
  };
}

function makeMetrics(overrides = {}) {
  return {
    candidates: 0,
    inspectedDocuments: 0,
    verifiedCitations: 0,
    rejectedCitations: 0,
    searchRequests: 0,
    modelCalls: 0,
    gaps: 0,
    elapsedMs: 100,
    ...overrides,
  };
}

test("SSE parser handles chunk boundaries, comments, ids, and multi-line data", () => {
  const messages = [];
  const parser = createSseParser((m) => messages.push(m));
  parser.push(": keep-alive\n\nid: 1\nevent: rese");
  parser.push("arch\ndata: {\"a\":1}\n\nretry: 1500\n\n");
  parser.push("event: done\ndata: line1\ndata: line2\n\n");
  parser.flush();
  assert.deepEqual(messages, [
    { id: "1", event: "research", data: "{\"a\":1}" },
    { event: "done", data: "line1\nline2" },
  ]);
});

test("SSE stream reconnects from the last sequence and never duplicates events", async () => {
  const calls = [];
  const first = [
    sseEvent(makeEvent(1), "research", 1),
    sseEvent(makeEvent(2), "research", 2),
  ];
  const second = [
    sseEvent(makeEvent(2), "research", 2), // duplicate replay
    sseEvent(makeEvent(3), "research", 3),
    sseEvent({ runId: "run:test", status: "complete", lastSequence: 3 }, "done"),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) {
      return new Response(streamOf(first), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return new Response(streamOf(second), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  const received = [];
  let donePayload = null;
  await streamRunEvents({
    runId: "run:test",
    afterSequence: 0,
    fetchImpl,
    retryDelayMs: 0,
    onEvent: (event) => received.push(event.sequence),
    onDone: (payload) => {
      donePayload = payload;
    },
    onError: (err) => assert.fail(`unexpected stream error: ${err.message}`),
  });
  assert.deepEqual(received, [1, 2, 3]);
  assert.equal(donePayload?.status, "complete");
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/runs\/run%3Atest\/events\?after=2$/);
  assert.equal(calls[1].init.headers["Last-Event-ID"], "2");
});

test("SSE stream reports 404 without retry and aborted streams stop quietly", async () => {
  let calls = 0;
  const errors = [];
  await streamRunEvents({
    runId: "run:missing",
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    },
    onEvent: () => undefined,
    onDone: () => undefined,
    onError: (err) => errors.push(err.message),
    retryDelayMs: 0,
  });
  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /not found/i);

  const controller = new AbortController();
  controller.abort();
  let abortedCalls = 0;
  const abortErrors = [];
  await streamRunEvents({
    runId: "run:test",
    signal: controller.signal,
    fetchImpl: async () => {
      abortedCalls += 1;
      return new Response(streamOf([]), { status: 200 });
    },
    onEvent: () => undefined,
    onDone: () => undefined,
    onError: (err) => abortErrors.push(err.message),
  });
  assert.equal(abortedCalls, 0);
  assert.equal(abortErrors.length, 0);
});

test("progress summary derives observable counts, budget, failures and gaps only from backend events", () => {
  const limits = {
    maxCitationHops: 2,
    maxDocuments: 4,
    maxSearchRequests: 5,
    maxModelCalls: 6,
    maxConcurrentFetches: 2,
    deadlineSeconds: 60,
  };
  const events = [
    makeEvent(1, {
      stage: "plan",
      action: "plan",
      safeSummary: "Approved plan.",
      metrics: makeMetrics({ elapsedMs: 100 }),
    }),
    makeEvent(2, {
      stage: "fetch",
      action: "seek_challenge",
      safeSummary: "challenge search returned 5 lead(s) (5 new).",
      metrics: makeMetrics({
        candidates: 5,
        inspectedDocuments: 1,
        rejectedCitations: 1,
        searchRequests: 2,
        modelCalls: 1,
        gaps: 1,
        elapsedMs: 1500,
      }),
    }),
    makeEvent(2, {
      stage: "fetch",
      action: "search",
      safeSummary: "Duplicate sequence must be ignored.",
    }),
    makeEvent(3, {
      stage: "extract",
      status: "skipped",
      action: "ingest",
      safeSummary: "Skipped duplicate URL.",
      metrics: makeMetrics({
        candidates: 6,
        inspectedDocuments: 1,
        searchRequests: 2,
        modelCalls: 1,
        gaps: 1,
        elapsedMs: 2000,
      }),
    }),
    makeEvent(4, {
      stage: "verify",
      status: "failed",
      action: "verify_anchor",
      safeSummary: "Passage verification failed.",
      failureCode: "INVALID_LOCATOR",
      metrics: makeMetrics({
        candidates: 8,
        inspectedDocuments: 2,
        verifiedCitations: 2,
        rejectedCitations: 1,
        searchRequests: 3,
        modelCalls: 2,
        gaps: 2,
        elapsedMs: 5000,
      }),
    }),
  ];
  const summary = summarizeResearchProgress(events, limits);
  assert.equal(summary.eventCount, 4);
  assert.equal(summary.lastSequence, 4);
  assert.equal(summary.latestAction, "Checking citations");
  assert.equal(summary.elapsedMs, 5000);
  assert.deepEqual(summary.counts, {
    leads: 8,
    documentsInspected: 2,
    verifiedCitations: 2,
    rejectedCitations: 1,
    searchRequests: 3,
    modelCalls: 2,
    gaps: 2,
  });
  assert.deepEqual(summary.remaining, {
    documents: 2,
    searchRequests: 2,
    modelCalls: 4,
    deadlineSeconds: 55,
  });
  assert.deepEqual(summary.failures.map((e) => e.sequence), [4]);
  assert.deepEqual(summary.skipped.map((e) => e.sequence), [3]);

  const empty = summarizeResearchProgress(
    [makeEvent(1, { stage: "plan", action: "plan", elapsedMs: 42 })],
    null,
  );
  assert.equal(empty.counts.leads, null);
  assert.equal(empty.counts.verifiedCitations, null);
  assert.equal(empty.remaining, null);
  assert.equal(empty.elapsedMs, 42);
  assert.equal(empty.latestAction, "Planning research");
  assert.equal(summarizeResearchProgress([], null).latestEvent, null);
});

test("event labels map backend actions and stages to observable research steps", () => {
  assert.equal(
    describeResearchEvent(
      makeEvent(1, { stage: "fetch", action: "seek_challenge", safeSummary: "challenge search returned 2 lead(s)." }),
    ).headline,
    "Searching for counterevidence",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "extract", action: "inspect_passage" })).headline,
    "Extracting passages",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "origin_match", action: null })).headline,
    "Matching shared observations",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "route_compile", action: null })).headline,
    "Building the evidence graph",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "report", action: "synthesize" })).headline,
    "Preparing the answer",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "fetch", action: null, safeSummary: "challenge search returned 0." })).headline,
    "Searching for counterevidence",
  );
  assert.equal(
    describeResearchEvent(makeEvent(1, { stage: "extract", action: null, safeSummary: "Inspected page 2 of source." })).headline,
    "Extracting passages",
  );
  const failed = describeResearchEvent(
    makeEvent(1, { status: "failed", failureCode: "INVALID_LOCATOR", stage: "report" }),
  );
  assert.equal(failed.isFailure, true);
  assert.equal(failed.statusLabel, "Failed");
  assert.equal(failed.isTerminal, true);
  const skipped = describeResearchEvent(makeEvent(1, { status: "skipped" }));
  assert.equal(skipped.isSkipped, true);
  assert.equal(skipped.statusLabel, "Skipped");
});

test("plan approval validity tracks revision, digest, and invalidation without assuming sample data", () => {
  const plan1 = {
    id: "plan:abc-rev1",
    revision: 1,
    workflowDigest: "sha256:aaa",
    scope: "Scope A",
  };
  const approval = {
    id: "approval:1",
    planId: "plan:abc-rev1",
    planRevision: 1,
    workflowDigest: "sha256:aaa",
    status: "approved",
    decidedAt: "2026-12-29T10:00:00.000Z",
    decidedBy: "local",
    note: null,
  };
  assert.equal(approvalMatchesPlan(approval, plan1), true);
  assert.equal(approvalMatchesPlan(null, plan1), false);
  assert.equal(approvalMatchesPlan({ ...approval, status: "pending" }, plan1), false);
  assert.equal(approvalMatchesPlan({ ...approval, planRevision: 2 }, plan1), false);
  const revised = {
    ...plan1,
    id: "plan:abc-rev2",
    revision: 2,
    workflowDigest: "sha256:bbb",
    scope: "Scope B",
  };
  assert.equal(approvalMatchesPlan(approval, revised), false);
  assert.notEqual(LIVE_MODE_LABEL, SAMPLE_MODE_LABEL);
  assert.equal(formatElapsedMs(1234), "1.2s");
  assert.equal(formatElapsedMs(61_500), "1m 1.5s");
  assert.equal(formatElapsedMs(null), "—");
});

test("mergeRunEvents and answer sentence extraction preserve order and citations", () => {
  const merged = mergeRunEvents(
    [makeEvent(2, { safeSummary: "two" }), makeEvent(1, { safeSummary: "one" })],
    [makeEvent(2, { safeSummary: "duplicate" }), makeEvent(3, { safeSummary: "three" })],
  );
  assert.deepEqual(merged.map((e) => e.sequence), [1, 2, 3]);
  assert.equal(merged[1].safeSummary, "two");

  const withClauses = extractAnswerSentences({
    answerClauses: [
      {
        clauseId: "ac:1",
        text: "First cited sentence.",
        claimId: "claim:E",
        kind: "empirical",
        role: "support",
        anchorIds: ["anc:s1-pdf-miri"],
        routeIds: ["route:E-support"],
        modality: "possible",
        literalFallback: false,
      },
    ],
    answer: "Ignored when clauses exist.",
  });
  assert.equal(withClauses.length, 1);
  assert.deepEqual(withClauses[0].anchorIds, ["anc:s1-pdf-miri"]);
  const fallback = extractAnswerSentences({
    answerClauses: [],
    answer: "One sentence here. Another sentence follows?",
  });
  assert.equal(fallback.length, 2);
  assert.equal(fallback[1].text, "Another sentence follows?");
  assert.deepEqual(extractAnswerSentences(null), []);
});

function makeFakeLive(overrides = {}) {
  const limits = {
    maxCitationHops: 2,
    maxDocuments: 4,
    maxSearchRequests: 5,
    maxModelCalls: 6,
    maxConcurrentFetches: 2,
    deadlineSeconds: 60,
  };
  const events = overrides.events ?? [];
  const progress = summarizeResearchProgress(events, limits);
  const bundle = overrides.bundle ?? null;
  const plan = overrides.plan ?? null;
  const approval = overrides.approval ?? null;
  const noop = () => undefined;
  return {
    question: overrides.question ?? "",
    setQuestion: noop,
    url: "",
    setUrl: noop,
    input: overrides.input ?? null,
    plan,
    limits,
    approval,
    runId: overrides.runId ?? null,
    liveBackend: overrides.liveBackend ?? false,
    runStatus: overrides.runStatus ?? null,
    events,
    bundle,
    busy: false,
    streaming: overrides.running ?? false,
    running: overrides.running ?? false,
    error: overrides.error ?? null,
    streamError: overrides.streamError ?? null,
    notice: overrides.notice ?? null,
    history: overrides.history ?? [],
    historyLoading: false,
    historyError: null,
    progress,
    sentences: extractAnswerSentences(bundle),
    selectedClaimId: overrides.selectedClaimId ?? null,
    selectedAnchorId: overrides.selectedAnchorId ?? null,
    selectedSentenceIndex: null,
    selectedAnchorState: { status: "idle", remote: null, error: null },
    selectClaim: noop,
    selectAnchor: noop,
    selectSentence: noop,
    propose: async () => undefined,
    revisePlan: async () => true,
    approve: async () => null,
    start: async () => undefined,
    retry: async () => undefined,
    cancel: async () => undefined,
    reconnect: noop,
    loadHistory: async () => undefined,
    openInvestigation: async () => undefined,
    resetAll: noop,
    clearRunView: noop,
    ...overrides,
  };
}

test("live research view renders backend events, progress, budgets, failures and distinguishes itself from sample data", () => {
  const limits = {
    maxCitationHops: 2,
    maxDocuments: 4,
    maxSearchRequests: 5,
    maxModelCalls: 6,
    maxConcurrentFetches: 2,
    deadlineSeconds: 60,
  };
  const plan = {
    id: "plan:test-rev1",
    revision: 1,
    workflowDigest: "sha256:abcdef",
    scope: "Inspect methods and challenge the shared observation.",
    clauses: ["Clause about shared observations"],
    unresolvedTerms: ["exposure overlap"],
    settings: { setup: true, otherInstruments: true, earlyFilter: false },
    workflow: {
      nodes: [
        { id: "n:input", action: "input", label: "Question input", options: {}, position: { x: 0, y: 0 } },
        { id: "n:search", action: "search", label: "Primary and challenge search", options: {}, position: { x: 220, y: 0 } },
      ],
      edges: [],
    },
    createdAt: "2026-12-29T10:00:00.000Z",
  };
  const events = [
    makeEvent(1, {
      stage: "fetch",
      action: "seek_challenge",
      safeSummary: "challenge search returned 3 lead(s) (3 new).",
      metrics: makeMetrics({
        candidates: 3,
        inspectedDocuments: 1,
        searchRequests: 1,
        modelCalls: 1,
        elapsedMs: 1500,
      }),
    }),
    makeEvent(2, {
      stage: "verify",
      status: "failed",
      action: "verify_anchor",
      safeSummary: "Passage verification failed for anchor.",
      failureCode: "INVALID_LOCATOR",
      metrics: makeMetrics({
        candidates: 3,
        inspectedDocuments: 2,
        verifiedCitations: 0,
        searchRequests: 1,
        modelCalls: 1,
        gaps: 1,
        elapsedMs: 4200,
      }),
    }),
  ];
  const live = makeFakeLive({
    question: "Fresh question about shared observations",
    liveBackend: true,
    input: { kind: "claim", text: "Fresh question about shared observations" },
    plan,
    approval: null,
    runId: "run:agent-test",
    runStatus: "failed",
    events,
  });
  const html = renderToStaticMarkup(
    React.createElement(LiveResearchMod.default, { live, onOpenEvidence: () => undefined }),
  );
  assert.match(html, /Live research/);
  assert.match(html, /Local backend · not sample data/);
  assert.match(html, /Fresh question about shared observations/);
  assert.match(html, /Searching for counterevidence/);
  assert.match(html, /Checking citations/);
  assert.match(html, /challenge search returned 3 lead\(s\)/);
  assert.match(html, /Passage verification failed for anchor\./);
  assert.match(html, /INVALID_LOCATOR/);
  assert.match(html, /Remaining budget/);
  assert.match(html, /docs/);
  assert.match(html, /Coverage gaps/);
  assert.match(html, /Failures and partial steps/);
  assert.ok(!html.includes("K2-18 b"), "live research view must not inject sample content");
  assert.ok(!html.includes("Sample project"));

  const approvedHtml = renderToStaticMarkup(
    React.createElement(LiveResearchMod.default, {
      live: makeFakeLive({
        input: { kind: "claim", text: "Fresh question about shared observations" },
        plan,
        approval: {
          id: "approval:1",
          planId: plan.id,
          planRevision: plan.revision,
          workflowDigest: plan.workflowDigest,
          status: "approved",
          decidedAt: "2026-12-29T10:00:01.000Z",
          decidedBy: "local",
          note: null,
        },
      }),
      onOpenEvidence: () => undefined,
    }),
  );
  assert.match(approvedHtml, /Approved revision 1/);
  assert.match(approvedHtml, /Start research/);
});

test("live comparison view keeps the selected claim visible and uses plain-language statuses", () => {
  const snapshot = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  const bundle = {
    live: false,
    runId: snapshot.run.id,
    status: "complete",
    planId: snapshot.plan.id,
    plan: snapshot.plan,
    approval: snapshot.approval,
    input: snapshot.run.input,
    limits: snapshot.run.limits,
    usage: snapshot.run.usage,
    run: snapshot.run,
    snapshot,
    snapshotValid: true,
    snapshotErrors: [],
    events: [],
    progress: null,
    answer: null,
    answerClauses: [],
    rejectedAnswerClauses: [],
    comparison: [
      {
        rowId: "cmp:1",
        sourceId: "src:s1",
        sourceTitle: "Original K2-18 b MIRI study (synthetic fixture)",
        canonicalUrl: "https://arxiv.org/abs/2504.12267",
        analysisId: "ana:A1",
        claimId: "claim:E",
        proposition: "MIRI transit observations establish a biological molecular signal on K2-18 b.",
        role: "support",
        anchorId: "anc:s1-pdf-miri",
        locator: "PDF page 3",
        verbatimExcerpt: "Synthetic excerpt supporting the claim.",
        dataUsed: [
          {
            observationId: "obs:M",
            label: "JWST GO 2722 MIRI LRS transit",
            independenceStatus: "shared",
            reusedFromObservationId: null,
            instrument: "MIRI LRS",
            eventId: "JWST-GO-2722-MIRI",
            eventDate: null,
            sample: null,
            programId: "2722",
          },
        ],
        originStatus: "shared",
        interpretation: "Supports the molecular hint under a single-transit model.",
        caveats: ["Shared MIRI transit"],
        scopeMatch: "accepted",
        scopeIssues: [],
      },
      {
        rowId: "cmp:2",
        sourceId: "src:s2",
        sourceTitle: "Joint reanalysis of K2-18 b (synthetic fixture)",
        canonicalUrl: "https://arxiv.org/abs/2505.13407",
        analysisId: "ana:A2",
        claimId: "claim:E",
        proposition: "MIRI transit observations establish a biological molecular signal on K2-18 b.",
        role: "challenge",
        anchorId: "anc:s2-pdf-reuse",
        locator: "PDF page 2",
        verbatimExcerpt: "Synthetic excerpt challenging the claim.",
        dataUsed: [],
        originStatus: "shared",
        interpretation: "Finds insufficient evidence for the proposed molecules.",
        caveats: [],
        scopeMatch: "accepted",
        scopeIssues: [],
      },
    ],
    unknowns: [
      { id: "unk:1", kind: "unresolved_origin", description: "Overlap remains unknown.", relatedIds: [] },
    ],
    cuts: [],
    originMatches: [],
    independentOrigins: {
      independentObservationCount: 1,
      provenanceGroups: [
        {
          rootObservationId: "obs:M",
          memberObservationIds: ["obs:M"],
          independenceStatus: "shared",
          dependentRouteIds: ["route:E-support"],
          dependentSourceIds: ["src:s1", "src:s2"],
          copiedRouteIds: [],
          survivingInScenario: true,
        },
      ],
      duplicateReportRouteIds: [],
    },
    gaps: [],
    scores: null,
    gate: null,
    t05Gate: null,
  };
  const live = makeFakeLive({
    bundle,
    runId: snapshot.run.id,
    runStatus: "complete",
    selectedClaimId: "claim:E",
  });
  const html = renderToStaticMarkup(
    React.createElement(LiveCompareMod.default, { live }),
  );
  assert.match(html, /Selected claim/);
  assert.match(html, /MIRI transit observations establish a biological molecular signal/);
  assert.match(html, /Supporting and challenging interpretations/);
  assert.match(html, /Independent and shared observations/);
  assert.match(html, /Verified findings and unresolved gaps/);
  assert.match(html, /Shared underlying observation/);
  assert.match(html, /Withheld|Overlap remains unknown/);
  assert.match(html, /Supports the molecular hint/);
  assert.match(html, /Finds insufficient evidence/);
  assert.ok(!/\d+%/.test(html), "comparison view must not invent confidence percentages");
});
