import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { computeWorkflowDigest, type DigestiblePlanContent } from "../../shared/digest.ts";
import type { PlanApproval, ResearchPlan, RunInput, RunLimits } from "../../shared/types.ts";
import {
  ApprovalLedger,
  approveResearchPlan,
  DEFAULT_RUN_LIMITS,
  HttpApprovalRegistry,
  PlanApprovalError,
  resolveExecutionLimits,
  resolveProposalLimits,
  SERVER_MAX_LIMITS,
  verifyAndClaimExecutionApproval,
  verifyPlanApproval,
} from "../src/approvalGuard.ts";
import type { CodexClient } from "../src/codex.ts";
import { handleRequest } from "../src/main.ts";
import {
  executeResearchRun,
  proposeResearchPlan,
  type ResearchRunResult,
} from "../src/research.ts";
import type { ApiFetcher } from "../src/search.ts";
import type { TelemetryFactory } from "../src/telemetryAdapter.ts";

const enc = new TextEncoder();

function makeMockDeps(options?: { searchDelayMs?: number; failSearch?: boolean }) {
  let telemetryCalls = 0;
  let searchCalls = 0;
  let sourceFetchCalls = 0;
  let modelCalls = 0;

  const telemetryFactory: TelemetryFactory = async (runId) => {
    telemetryCalls += 1;
    return {
      status: "sent",
      traceId: `mock:${runId}`,
      span() {},
      async finish() {
        return { status: "sent", traceId: `mock:${runId}`, events: [] };
      },
    };
  };

  const apiFetcher: ApiFetcher = async (url) => {
    searchCalls += 1;
    if (options?.searchDelayMs) {
      await new Promise((r) => setTimeout(r, options.searchDelayMs));
    }
    if (options?.failSearch) {
      throw new Error("Simulated search failure");
    }
    return {
      url,
      mime: "application/json",
      bytes: enc.encode(JSON.stringify({ results: [] })),
    };
  };

  const sourceFetcher = async (url: string) => {
    sourceFetchCalls += 1;
    return {
      url,
      mime: "text/html",
      bytes: enc.encode("<html><body><p>mock</p></body></html>"),
    };
  };

  const codexClient: CodexClient = {
    model: "mock-codex",
    async callStructured(req) {
      modelCalls += 1;
      const blank = {
        action: "finish",
        reason: "done",
        query: "",
        purpose: "",
        candidateId: "",
        sourceId: "",
        leadKind: "",
        leadValue: "",
        locatorKind: "",
        pageOrHeading: "",
        quote: "",
        startMs: 0,
        endMs: 0,
        targetClaim: "",
        answer: "No evidence found.",
        citations: [],
        gaps: [],
      };
      const checked = req.validate(blank);
      if (!checked.ok) throw new Error(checked.reason);
      return {
        value: checked.value,
        meta: {
          model: "mock-codex",
          promptVersion: "mock-v1",
          promptSha256: "sha256:0000",
          promptChars: req.prompt.length,
          outputChars: 10,
          elapsedMs: 1,
          attempts: 1,
          retries: 0,
        },
      };
    },
  };

  return {
    telemetryFactory,
    apiFetcher,
    sourceFetcher,
    codexClient,
    counts: () => ({ telemetryCalls, searchCalls, sourceFetchCalls, modelCalls }),
  };
}

function invokeHttp(params: {
  method: string;
  url: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
  registry?: HttpApprovalRegistry;
  executeRun?: typeof executeResearchRun;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolvePromise) => {
    const payload =
      params.rawBody !== undefined
        ? params.rawBody
        : params.body === undefined
          ? ""
          : JSON.stringify(params.body);
    const req = Readable.from(payload ? [Buffer.from(payload)] : []) as IncomingMessage;
    req.method = params.method;
    req.url = params.url;
    req.headers = {
      ...(params.method === "POST" ? { "content-type": "application/json" } : {}),
      ...params.headers,
    };
    Object.defineProperty(req, "socket", {
      value: { remoteAddress: params.remoteAddress ?? "127.0.0.1" },
    });

    let status = 200;
    const chunks: Buffer[] = [];
    const res = {
      writableEnded: false,
      destroyed: false,
      writeHead(code: number) {
        status = code;
        return res;
      },
      end(data?: string | Buffer) {
        if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        res.writableEnded = true;
        resolvePromise({
          status,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        });
      },
    } as unknown as ServerResponse;

    void handleRequest(req, res, {
      ...(params.registry ? { approvalRegistry: params.registry } : {}),
      ...(params.executeRun ? { executeRun: params.executeRun } : {}),
    });
  });
}

function fakeRunResult(input: RunInput, plan: ResearchPlan, approval: PlanApproval, limits: RunLimits) {
  return {
    run: {
      id: `run:mock-${Math.random().toString(36).slice(2, 8)}`,
      parentRunId: null,
      input,
      mode: "live" as const,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      status: "complete" as const,
      limits,
      usage: {
        citationHops: 0,
        inspectedDocuments: 0,
        searchRequests: 0,
        modelCalls: 0,
        elapsedMs: 1,
      },
      versions: { plannerModel: "mock", verifierModel: null, promptVersion: "mock" },
      traceId: "trace:mock",
      planId: plan.id,
      gaps: [],
      snapshotVersion: 1,
    },
    mode: "agent" as const,
    plan,
    approval,
    answer: null,
    verifiedCitations: [],
    rejectedCitations: [],
    sources: [],
    sourceVerifications: [],
    verifiedAnchors: [],
    candidates: [],
    searchOutcomes: [],
    actions: [],
    events: [],
    factTraces: [],
    gaps: [],
    scores: {
      mode: "agent" as const,
      primarySourceCount: 0,
      citedPrimarySourceCount: 0,
      secondarySourceCount: 0,
      unknownSourceCount: 0,
      ingestedDocumentCount: 0,
      candidateCount: 0,
      verifiedAnchorCount: 0,
      citedCount: 0,
      verifiedCitationCount: 0,
      rejectedCitationCount: 0,
      anchorValidity: null,
      challengeAttempted: false,
      challengeResultCount: 0,
      untrustedSourceFlags: 0,
      gapCount: 0,
      searchRequests: 0,
      modelCalls: 0,
      modelRetries: 0,
      elapsedMs: 1,
      partialCoverage: false,
    },
    modelCalls: [],
    telemetry: { status: "sent" as const, traceId: "trace:mock", events: [] },
    gate: {
      status: "blocked" as const,
      unseededPrimaryFound: false,
      citedPrimarySourceCount: 0,
      verifiedCitationCount: 0,
      runStatus: "complete" as const,
      challengeQueryAttempted: false,
      challengeQueryStatus: "not_attempted" as const,
      verifiedAnchorCount: 0,
      redactedTraceAvailable: false,
      telemetryStatus: "sent" as const,
      blockers: [],
    },
    redactedTrace: {
      version: 1 as const,
      runId: "run:mock",
      parentRunId: null,
      traceId: "trace:mock",
      mode: "agent" as const,
      telemetryStatus: "sent" as const,
      model: "mock",
      promptVersion: "mock",
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      status: "complete",
      gateStatus: "blocked" as const,
      gateBlockers: [],
      spans: [],
      scores: {},
      telemetryEvents: [],
    },
    savedPaths: null,
  } satisfies ResearchRunResult;
}

test("supervisor repro: approving photosynthesis blocks executing quasars twice before any call", async () => {
  const approvedInput: RunInput = { kind: "claim", text: "How does photosynthesis split water?" };
  const swappedInput: RunInput = { kind: "claim", text: "What powers luminous quasars?" };
  const plan = proposeResearchPlan(approvedInput);
  const approval = approveResearchPlan(plan);
  const deps = makeMockDeps();

  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      executeResearchRun({
        plan,
        approval,
        input: swappedInput,
        mode: "baseline",
        providers: ["openalex"],
        persist: false,
        ...deps,
      }),
      (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
    );
  }
  assert.deepEqual(deps.counts(), {
    telemetryCalls: 0,
    searchCalls: 0,
    sourceFetchCalls: 0,
    modelCalls: 0,
  });
});

test("exact binding rejects mismatched kind, URL, scheme, query, uploadId, and long question tail", async () => {
  const longBase = `Investigate whether ${"climate baseline anomalies ".repeat(10)}differ under period A.`;
  const longTampered = `Investigate whether ${"climate baseline anomalies ".repeat(10)}differ under period B.`;
  assert.ok(longBase.length > 220);

  const longPlan = proposeResearchPlan({ kind: "claim", text: longBase });
  const longApproval = approveResearchPlan(longPlan);
  assert.throws(
    () => verifyPlanApproval(longPlan, longApproval, { kind: "claim", text: longTampered }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
  );

  // URL kind, scheme, path, query, and extra sourceUrl checks
  const urlInput: RunInput = {
    kind: "url",
    text: "Check this study",
    sourceUrl: "https://example.org/paper?v=1",
  };
  const urlPlan = proposeResearchPlan(urlInput);
  const urlApproval = approveResearchPlan(urlPlan);

  const badUrlInputs: RunInput[] = [
    { kind: "claim", text: "Check this study" },
    { kind: "upload", text: "Check this study", sourceUrl: "https://example.org/paper?v=1" },
    { kind: "url", text: "Check this study", sourceUrl: "http://example.org/paper?v=1" },
    { kind: "url", text: "Check this study", sourceUrl: "https://example.org/paper?v=2" },
    { kind: "url", text: "Check this study", sourceUrl: "https://evil.example/paper?v=1" },
    { kind: "url", text: "Check this study", sourceUrl: "file:///etc/passwd" },
    { kind: "url", text: "Check this study", sourceUrl: "https://user:pass@example.org/paper?v=1" },
  ];
  for (const bad of badUrlInputs) {
    assert.throws(
      () => verifyPlanApproval(urlPlan, urlApproval, bad),
      (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
    );
  }

  // Claim input cannot gain an unexpected sourceUrl at execution time
  const claimPlan = proposeResearchPlan({ kind: "claim", text: "Check claims" });
  const claimApproval = approveResearchPlan(claimPlan);
  assert.throws(
    () =>
      verifyPlanApproval(claimPlan, claimApproval, {
        kind: "claim",
        text: "Check claims",
        sourceUrl: "https://evil.example/inject",
      }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
  );

  // Upload ID mismatch
  const uploadPlan = proposeResearchPlan({ kind: "upload", text: "Inspect PDF", uploadId: "up:1" });
  const uploadApproval = approveResearchPlan(uploadPlan);
  assert.throws(
    () =>
      verifyPlanApproval(uploadPlan, uploadApproval, {
        kind: "upload",
        text: "Inspect PDF",
        uploadId: "up:2",
      }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
  );

  // Layout-only node position change keeps digest valid
  const movedPlan: ResearchPlan = {
    ...claimPlan,
    workflow: {
      ...claimPlan.workflow,
      nodes: claimPlan.workflow.nodes.map((n, i) => ({
        ...n,
        position: { x: i * 999, y: 42 },
      })),
    },
  };
  assert.doesNotThrow(() =>
    verifyPlanApproval(movedPlan, claimApproval, { kind: "claim", text: "Check claims" }),
  );
});

test("tampered plan bindings and missing input bindings fail closed", () => {
  const input: RunInput = { kind: "claim", text: "Photosynthesis light reaction" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);

  // Tamper bound inputText without updating digest -> PLAN_DIGEST_MISMATCH
  const tamperedNodes = plan.workflow.nodes.map((n) =>
    n.action === "input" ? { ...n, options: { ...n.options, inputText: "Quasars" } } : n,
  );
  assert.throws(
    () =>
      verifyPlanApproval(
        { ...plan, workflow: { ...plan.workflow, nodes: tamperedNodes } },
        approval,
        input,
      ),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "PLAN_DIGEST_MISMATCH",
  );

  // Recompute digest on tampered plan while reusing old approval -> APPROVAL_STALE
  const recomputedPlan: ResearchPlan = {
    ...plan,
    workflow: { ...plan.workflow, nodes: tamperedNodes },
    workflowDigest: computeWorkflowDigest({
      ...plan,
      workflow: { ...plan.workflow, nodes: tamperedNodes },
    } as DigestiblePlanContent),
  };
  assert.throws(
    () => verifyPlanApproval(recomputedPlan, approval, { kind: "claim", text: "Quasars" }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_STALE",
  );

  // Plan missing inputText/maxLimits fails closed even with freshly computed digest
  const strippedNodes = plan.workflow.nodes.map((n) =>
    n.action === "input" ? { ...n, options: { inputKind: "claim" } } : n,
  );
  const strippedPlan: ResearchPlan = {
    ...plan,
    workflow: { ...plan.workflow, nodes: strippedNodes },
    workflowDigest: computeWorkflowDigest({
      ...plan,
      workflow: { ...plan.workflow, nodes: strippedNodes },
    } as DigestiblePlanContent),
  };
  assert.throws(
    () => approveResearchPlan(strippedPlan),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "INPUT_MISMATCH",
  );
});

test("server-side finite bounded limits reject invalid, negative, non-finite, and escalated budgets", async () => {
  // Invalid values at proposal time
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "4" as unknown as number]) {
    assert.throws(
      () => resolveProposalLimits({ maxSearchRequests: bad }),
      (err: unknown) => err instanceof PlanApprovalError && err.code === "LIMIT_INVALID",
    );
  }
  assert.throws(
    () => resolveProposalLimits({ maxUnknown: 3 } as Partial<RunLimits>),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "LIMIT_INVALID",
  );

  // Exceeding server-side hard caps
  assert.throws(
    () => resolveProposalLimits({ maxSearchRequests: SERVER_MAX_LIMITS.maxSearchRequests + 1 }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "LIMIT_EXCEEDED",
  );
  assert.throws(
    () => resolveProposalLimits({ deadlineSeconds: SERVER_MAX_LIMITS.deadlineSeconds + 1 }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "LIMIT_EXCEEDED",
  );

  // Tight plan budget cannot be escalated at execution time
  const input: RunInput = { kind: "claim", text: "Check bounded budget enforcement" };
  const tightPlan = proposeResearchPlan(input, { limits: { maxSearchRequests: 2, maxDocuments: 3 } });
  const tightApproval = approveResearchPlan(tightPlan);
  const deps = makeMockDeps();

  await assert.rejects(
    executeResearchRun({
      plan: tightPlan,
      approval: tightApproval,
      input,
      mode: "baseline",
      limits: { maxSearchRequests: 3 },
      persist: false,
      ...deps,
    }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "LIMIT_EXCEEDED",
  );
  assert.deepEqual(deps.counts(), {
    telemetryCalls: 0,
    searchCalls: 0,
    sourceFetchCalls: 0,
    modelCalls: 0,
  });

  // Omitted limits stay clamped to approved plan budget (do not inflate back to DEFAULT_RUN_LIMITS)
  const resolvedDefault = resolveExecutionLimits(
    { ...DEFAULT_RUN_LIMITS, maxSearchRequests: 2 },
    undefined,
  );
  assert.equal(resolvedDefault.maxSearchRequests, 2);

  // Tightening below approved plan budget is permitted
  const tightened = resolveExecutionLimits(
    { ...DEFAULT_RUN_LIMITS, maxSearchRequests: 4 },
    { maxSearchRequests: 1 },
  );
  assert.equal(tightened.maxSearchRequests, 1);
});

test("duplicate, parallel, forged, and failed-run approvals fail closed; explicit new consent works", async () => {
  const input: RunInput = { kind: "claim", text: "Single-use approval check" };
  const plan = proposeResearchPlan(input, { limits: { maxSearchRequests: 1, maxDocuments: 1 } });

  // 1) Forged/client-invented approval ID rejected before any call
  const valid = approveResearchPlan(plan);
  const forged: PlanApproval = { ...valid, id: "approval:client-invented-999" };
  const forgedDeps = makeMockDeps();
  await assert.rejects(
    executeResearchRun({
      plan,
      approval: forged,
      input,
      mode: "baseline",
      providers: ["openalex"],
      persist: false,
      ...forgedDeps,
    }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_UNKNOWN",
  );
  assert.equal(forgedDeps.counts().telemetryCalls, 0);
  assert.equal(forgedDeps.counts().searchCalls, 0);

  // 2) Parallel concurrent execution using the SAME approval: exactly one wins
  const parallelDeps = makeMockDeps({ searchDelayMs: 40 });
  const results = await Promise.allSettled([
    executeResearchRun({
      plan,
      approval: valid,
      input,
      mode: "baseline",
      providers: ["openalex"],
      persist: false,
      ...parallelDeps,
    }),
    executeResearchRun({
      plan,
      approval: valid,
      input,
      mode: "baseline",
      providers: ["openalex"],
      persist: false,
      ...parallelDeps,
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof PlanApprovalError);
  assert.equal(rejected[0].reason.code, "APPROVAL_IN_FLIGHT");
  assert.equal(parallelDeps.counts().telemetryCalls, 1);
  assert.equal(parallelDeps.counts().searchCalls, 1);

  // 3) Sequential replay of the SAME used approval rejected before any call
  const replayDeps = makeMockDeps();
  await assert.rejects(
    executeResearchRun({
      plan,
      approval: valid,
      input,
      mode: "baseline",
      providers: ["openalex"],
      persist: false,
      ...replayDeps,
    }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_ALREADY_USED",
  );
  assert.equal(replayDeps.counts().telemetryCalls, 0);
  assert.equal(replayDeps.counts().searchCalls, 0);

  // 4) Explicit new consent mints a separate single-use approval and succeeds once
  const freshApproval = approveResearchPlan(plan, { note: "Explicit new consent" });
  assert.notEqual(freshApproval.id, valid.id);
  const freshDeps = makeMockDeps({ failSearch: true });
  const failedRun = await executeResearchRun({
    plan,
    approval: freshApproval,
    input,
    mode: "baseline",
    providers: ["openalex"],
    persist: false,
    ...freshDeps,
  });
  assert.ok(failedRun.run.id.startsWith("run:baseline-"));

  // Failed/partial run still permanently consumes its approval
  await assert.rejects(
    executeResearchRun({
      plan,
      approval: freshApproval,
      input,
      mode: "baseline",
      providers: ["openalex"],
      persist: false,
      ...replayDeps,
    }),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_ALREADY_USED",
  );
});

test("paired baseline + agent execution works via two separate single-use approvals in ledger", () => {
  const ledger = new ApprovalLedger();
  const input: RunInput = { kind: "claim", text: "Paired baseline and agent check" };
  const plan = proposeResearchPlan(input);
  const baselineApproval = approveResearchPlan(plan, { ledger, note: "baseline" });
  const agentApproval = approveResearchPlan(plan, { ledger, note: "agent" });
  assert.notEqual(baselineApproval.id, agentApproval.id);

  const claimA = verifyAndClaimExecutionApproval(
    { plan, approval: baselineApproval, input },
    ledger,
  );
  const claimB = verifyAndClaimExecutionApproval(
    { plan, approval: agentApproval, input },
    ledger,
  );
  claimA.release();
  claimB.release();

  assert.throws(
    () => verifyAndClaimExecutionApproval({ plan, approval: baselineApproval, input }, ledger),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_ALREADY_USED",
  );
  assert.throws(
    () => verifyAndClaimExecutionApproval({ plan, approval: agentApproval, input }, ledger),
    (err: unknown) => err instanceof PlanApprovalError && err.code === "APPROVAL_ALREADY_USED",
  );
});

test("HTTP server-owned approvals block forged IDs, replay, parallel race, mismatch, escalation, and bad origins", async () => {
  let nowMs = 1_700_000_000_000;
  const ledger = new ApprovalLedger();
  const registry = new HttpApprovalRegistry({
    ttlMs: 60_000,
    now: () => nowMs,
    ledger,
  });

  let runInvocations = 0;
  const mockExecuteRun = async (opts: Parameters<typeof executeResearchRun>[0]) => {
    runInvocations += 1;
    await new Promise((r) => setTimeout(r, 30));
    return fakeRunResult(
      opts.input,
      opts.plan,
      opts.approval!,
      opts.limits as RunLimits,
    );
  };

  // Disallowed origin / cross-site / content-type / non-loopback checks
  const badOrigin = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: { question: "Test origin" },
    headers: { origin: "https://evil.example" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(badOrigin.status, 403);

  const nullOrigin = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: { question: "Test null origin" },
    headers: { origin: "null" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(nullOrigin.status, 403);

  const crossSite = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: { question: "Test cross site" },
    headers: { "sec-fetch-site": "cross-site" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(crossSite.status, 403);

  const badMime = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    rawBody: JSON.stringify({ question: "Test mime" }),
    headers: { "content-type": "text/plain" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(badMime.status, 415);

  const remoteIp = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: { question: "Test remote ip" },
    remoteAddress: "203.0.113.10",
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(remoteIp.status, 403);

  const badTraceOrigin = await invokeHttp({
    method: "GET",
    url: "/runs/run:test/trace",
    headers: { origin: "https://evil.example" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(badTraceOrigin.status, 403);

  // Proposal with excessive limit rejected
  const overBudgetPropose = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: { question: "Photosynthesis", limits: { maxSearchRequests: 99 } },
    headers: { origin: "http://localhost:1420" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(overBudgetPropose.status, 400);
  assert.equal(overBudgetPropose.body.code, "LIMIT_EXCEEDED");

  // Valid proposal from allowed local origin
  const proposed = await invokeHttp({
    method: "POST",
    url: "/runs/propose",
    body: {
      question: "Photosynthesis splits water?",
      limits: { maxSearchRequests: 2, maxDocuments: 2 },
    },
    headers: { origin: "http://127.0.0.1:1420" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(proposed.status, 201);
  const input = proposed.body.input as RunInput;
  const plan = proposed.body.plan as ResearchPlan;

  // Client-forged approval (even via approveResearchPlan directly) rejected by HTTP registry
  const forgedLocal = approveResearchPlan(plan, { ledger });
  const rejectedForged = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: { input, plan, approval: forgedLocal },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(rejectedForged.status, 409);
  assert.equal(rejectedForged.body.code, "APPROVAL_UNKNOWN");

  // Stale digest rejected by /runs/approve
  const badApprove = await invokeHttp({
    method: "POST",
    url: "/runs/approve",
    body: { planId: plan.id, planRevision: plan.revision, workflowDigest: "sha256:bad" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(badApprove.status, 409);
  assert.equal(badApprove.body.code, "APPROVAL_STALE");

  // Legitimate server-minted approval
  const approvedRes = await invokeHttp({
    method: "POST",
    url: "/runs/approve",
    body: { planId: plan.id, planRevision: plan.revision, workflowDigest: plan.workflowDigest },
    headers: { origin: "http://localhost:1420" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(approvedRes.status, 201);
  const serverApproval = approvedRes.body.approval as PlanApproval;

  // Swapping question rejected with 409 INPUT_MISMATCH
  const swapped = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: {
      input: { kind: "claim", text: "What powers quasars?" },
      plan,
      approval: serverApproval,
    },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(swapped.status, 409);
  assert.equal(swapped.body.code, "INPUT_MISMATCH");

  // Escalating limits rejected with 400 LIMIT_EXCEEDED
  const escalated = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: {
      input,
      plan,
      approval: serverApproval,
      limits: { maxSearchRequests: 5 },
    },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(escalated.status, 400);
  assert.equal(escalated.body.code, "LIMIT_EXCEEDED");

  // Invalid mode rejected with 400
  const badMode = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: { input, plan, approval: serverApproval, mode: "turbo" },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(badMode.status, 400);

  // Parallel duplicate execution: exactly 1 succeeds, 1 gets 409 APPROVAL_IN_FLIGHT
  const [execA, execB] = await Promise.all([
    invokeHttp({
      method: "POST",
      url: "/runs/execute",
      body: { input, plan, approval: serverApproval },
      registry,
      executeRun: mockExecuteRun,
    }),
    invokeHttp({
      method: "POST",
      url: "/runs/execute",
      body: { input, plan, approval: serverApproval },
      registry,
      executeRun: mockExecuteRun,
    }),
  ]);
  const statuses = [execA.status, execB.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const loser = execA.status === 409 ? execA : execB;
  assert.equal(loser.body.code, "APPROVAL_IN_FLIGHT");
  assert.equal(runInvocations, 1);

  // Sequential replay rejected with 409 APPROVAL_ALREADY_USED
  const replayed = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: { input, plan, approval: serverApproval },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(replayed.status, 409);
  assert.equal(replayed.body.code, "APPROVAL_ALREADY_USED");

  // Replay with a new client-chosen ID rejected with 409 APPROVAL_UNKNOWN
  const replayedNewId = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: {
      input,
      plan,
      approval: { ...serverApproval, id: "approval:replayed-new-client-id" },
    },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(replayedNewId.status, 409);
  assert.equal(replayedNewId.body.code, "APPROVAL_UNKNOWN");

  // Explicit new consent via POST /runs/approve mints a fresh approval that runs once
  const secondApprove = await invokeHttp({
    method: "POST",
    url: "/runs/approve",
    body: { planId: plan.id, planRevision: plan.revision, workflowDigest: plan.workflowDigest },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(secondApprove.status, 201);
  const secondApproval = secondApprove.body.approval as PlanApproval;
  assert.notEqual(secondApproval.id, serverApproval.id);

  const secondExec = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: { input, plan, approval: secondApproval },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(secondExec.status, 200);
  assert.equal(runInvocations, 2);

  // Expiry invalidates pending proposal and unexecuted approval
  const thirdApprove = await invokeHttp({
    method: "POST",
    url: "/runs/approve",
    body: { planId: plan.id, planRevision: plan.revision, workflowDigest: plan.workflowDigest },
    registry,
    executeRun: mockExecuteRun,
  });
  const thirdApproval = thirdApprove.body.approval as PlanApproval;
  nowMs += 61_000;
  const expiredExec = await invokeHttp({
    method: "POST",
    url: "/runs/execute",
    body: { input, plan, approval: thirdApproval },
    registry,
    executeRun: mockExecuteRun,
  });
  assert.equal(expiredExec.status, 409);
  assert.equal(expiredExec.body.code, "APPROVAL_UNKNOWN");
});

test("CLI rejects invalid limits, overridden question/URL, tampered plan input, and stale digest offline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sift-approval-cli-"));
  const cliPath = resolve(process.cwd(), "src/cli.ts");
  const runCli = (args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", cliPath, ...args], {
      encoding: "utf8",
    });

  try {
    // Reject out-of-bounds and fractional limits on propose
    const overLimit = runCli(["propose", "--question", "Photosynthesis", "--max-searches", "999"]);
    assert.equal(overLimit.status, 1);
    assert.equal(JSON.parse(overLimit.stderr).code, "LIMIT_EXCEEDED");

    const fracLimit = runCli(["propose", "--question", "Photosynthesis", "--max-docs", "1.5"]);
    assert.equal(fracLimit.status, 1);
    assert.match(JSON.parse(fracLimit.stderr).error, /positive integer/);

    // Valid propose writing plan.json
    const planPath = join(dir, "plan.json");
    const proposed = runCli([
      "propose",
      "--url",
      "https://example.org/study?v=1",
      "--question",
      "Photosynthesis study",
      "--max-searches",
      "2",
      "--out",
      planPath,
    ]);
    assert.equal(proposed.status, 0, proposed.stderr);
    const meta = JSON.parse(proposed.stdout) as { workflowDigest: string };

    // Reject --question / --url override at run time
    const overrideQ = runCli([
      "run",
      "--plan",
      planPath,
      "--approve-digest",
      meta.workflowDigest,
      "--question",
      "Quasars",
    ]);
    assert.equal(overrideQ.status, 1);
    assert.equal(JSON.parse(overrideQ.stderr).code, "INPUT_MISMATCH");

    // Reject escalated --max-searches at run time
    const escalate = runCli([
      "run",
      "--plan",
      planPath,
      "--approve-digest",
      meta.workflowDigest,
      "--max-searches",
      "3",
    ]);
    assert.equal(escalate.status, 1);
    assert.equal(JSON.parse(escalate.stderr).code, "LIMIT_EXCEEDED");

    // Reject tampered input.sourceUrl in plan.json
    const rawPlan = JSON.parse(await readFile(planPath, "utf8")) as {
      input: RunInput;
      plan: ResearchPlan;
    };
    const badUrlPlanPath = join(dir, "bad-url-plan.json");
    await writeFile(
      badUrlPlanPath,
      JSON.stringify({
        input: { ...rawPlan.input, sourceUrl: "https://example.org/other" },
        plan: rawPlan.plan,
      }),
      "utf8",
    );
    const badUrlRun = runCli([
      "run",
      "--plan",
      badUrlPlanPath,
      "--approve-digest",
      meta.workflowDigest,
    ]);
    assert.equal(badUrlRun.status, 1);
    assert.equal(JSON.parse(badUrlRun.stderr).code, "INPUT_MISMATCH");

    // Reject tampered input.text in plan.json
    const badTextPlanPath = join(dir, "bad-text-plan.json");
    await writeFile(
      badTextPlanPath,
      JSON.stringify({
        input: { ...rawPlan.input, text: "Quasars" },
        plan: rawPlan.plan,
      }),
      "utf8",
    );
    const badTextRun = runCli([
      "run",
      "--plan",
      badTextPlanPath,
      "--approve-digest",
      meta.workflowDigest,
    ]);
    assert.equal(badTextRun.status, 1);
    assert.equal(JSON.parse(badTextRun.stderr).code, "INPUT_MISMATCH");

    // Reject stale --approve-digest
    const staleRun = runCli([
      "run",
      "--plan",
      planPath,
      "--approve-digest",
      "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    ]);
    assert.equal(staleRun.status, 1);
    assert.equal(JSON.parse(staleRun.stderr).code, "APPROVAL_STALE");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
