import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createBackendServer } from "../src/main.ts";
import { LiveRunStore } from "../src/liveStore.ts";
import type { ResearchRunResult } from "../src/research.ts";
import {
  approveResearchPlan,
  cancelResearchRun,
  getResearchInvestigation,
  proposeResearch,
  reviseResearchPlan,
  startStreamingResearch,
  streamRunEvents,
} from "../../web/src/liveProtocol.ts";
import type { RunEvent } from "../../shared/types.ts";

test("live client completes the loopback proposal, approval, stream, and read protocol", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "sift-live-wire-"));
  const counts = { executions: 0, providerCalls: 0, modelCalls: 0 };
  const server = createBackendServer({
    dataDir,
    liveRuns: new LiveRunStore(),
    executeRun: async (options) => {
      counts.executions += 1;
      const runId = options.runId ?? "run:wire-fixture";
      const event: RunEvent = {
        id: `${runId}:1`,
        runId,
        sequence: 1,
        stage: "plan",
        status: "completed",
        elapsedMs: 1,
        safeSummary: "Fixture run accepted the approved plan.",
        referencedRecords: [],
      };
      options.onEvent?.(event);
      const result = {
        run: {
          id: runId,
          input: options.input,
          status: "complete",
          limits: options.limits,
        },
        mode: "agent",
        plan: options.plan,
        approval: options.approval,
        answer: "The loopback wire path completed.",
        verifiedCitations: [],
        rejectedCitations: [],
        sources: [],
        events: [event],
        gaps: [],
        scores: { mode: "agent", modelCalls: 0 },
        telemetry: { traceId: "trace:wire-fixture", status: "sent", events: [] },
        gate: { status: "blocked", blockers: ["fixture_only"] },
      } as unknown as ResearchRunResult;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return result;
    },
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    await rm(dataDir, { recursive: true, force: true });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const loopbackFetch: typeof fetch = (input, init) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return fetch(new URL(path, baseUrl), init);
  };

  const proposed = await proposeResearch(
    { question: "How does the live approval wire behave?" },
    loopbackFetch,
  );
  assert.equal(proposed.status, "awaiting_approval");
  const revised = await reviseResearchPlan(
    proposed.plan.id,
    {
      planRevision: proposed.plan.revision,
      workflowDigest: proposed.plan.workflowDigest,
      scope: "Check an explicitly revised scope.",
    },
    loopbackFetch,
  );
  assert.equal(revised.plan.revision, proposed.plan.revision + 1);

  await assert.rejects(
    approveResearchPlan(
      {
        planId: proposed.plan.id,
        planRevision: proposed.plan.revision,
        workflowDigest: proposed.plan.workflowDigest,
      },
      loopbackFetch,
    ),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 409);
      assert.equal((error as { code?: string }).code, "APPROVAL_STALE");
      return true;
    },
  );

  const approved = await approveResearchPlan(
    {
      planId: revised.plan.id,
      planRevision: revised.plan.revision,
      workflowDigest: revised.plan.workflowDigest,
    },
    loopbackFetch,
  );
  const started = await startStreamingResearch(
    {
      input: proposed.input,
      plan: revised.plan,
      approval: approved.approval,
    },
    loopbackFetch,
  );
  assert.equal(started.status, "queued");

  const received: number[] = [];
  let doneStatus: string | undefined;
  let streamError: Error | undefined;
  await streamRunEvents({
    runId: started.runId,
    fetchImpl: loopbackFetch,
    retryDelayMs: 0,
    onEvent: (event) => received.push(event.sequence),
    onDone: (payload) => {
      doneStatus = payload.status;
    },
    onError: (error) => {
      streamError = error;
    },
  });
  assert.equal(streamError, undefined);
  assert.deepEqual(received, [1]);
  assert.equal(doneStatus, "complete");

  const loaded = await getResearchInvestigation(started.runId, loopbackFetch);
  assert.equal(loaded.investigation.runId, started.runId);
  assert.equal(loaded.investigation.status, "complete");
  assert.equal(loaded.investigation.answer, "The loopback wire path completed.");
  assert.deepEqual(loaded.investigation.events.map((event) => event.sequence), [1]);
  assert.deepEqual(counts, { executions: 1, providerCalls: 0, modelCalls: 0 });
});

test("live stream cancellation reaches the executor and resumes after the last event", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "sift-live-cancel-"));
  let signalReached = false;
  const liveRuns = new LiveRunStore();
  const server = createBackendServer({
    dataDir,
    liveRuns,
    executeRun: async (options) => {
      const runId = options.runId ?? "run:cancel-fixture";
      options.onEvent?.({
        id: `${runId}:1`,
        runId,
        sequence: 1,
        stage: "plan",
        status: "started",
        elapsedMs: 1,
        safeSummary: "Cancellation fixture started.",
        referencedRecords: [],
      });
      return new Promise<ResearchRunResult>((_resolve, reject) => {
        const signal = options.signal;
        if (!signal) {
          reject(new Error("Server did not forward the run signal."));
          return;
        }
        signal.addEventListener("abort", () => {
          signalReached = true;
          reject(signal.reason ?? new Error("Canceled."));
        }, { once: true });
      });
    },
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    await rm(dataDir, { recursive: true, force: true });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const loopbackFetch: typeof fetch = (input, init) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return fetch(new URL(path, baseUrl), init);
  };
  const proposed = await proposeResearch({ question: "Can this run be canceled?" }, loopbackFetch);
  const approved = await approveResearchPlan({
    planId: proposed.plan.id,
    planRevision: proposed.plan.revision,
    workflowDigest: proposed.plan.workflowDigest,
  }, loopbackFetch);
  const started = await startStreamingResearch({
    input: proposed.input,
    plan: proposed.plan,
    approval: approved.approval,
  }, loopbackFetch);

  const firstPassEvents: number[] = [];
  let cancelRequest: ReturnType<typeof cancelResearchRun> | undefined;
  let firstDoneStatus: string | undefined;
  let streamError: Error | undefined;
  await streamRunEvents({
    runId: started.runId,
    fetchImpl: loopbackFetch,
    retryDelayMs: 0,
    onEvent: (event) => {
      firstPassEvents.push(event.sequence);
      cancelRequest = cancelResearchRun(started.runId, loopbackFetch);
    },
    onDone: (payload) => {
      firstDoneStatus = payload.status;
    },
    onError: (error) => {
      streamError = error;
    },
  });
  const canceled = await cancelRequest;
  assert.equal(streamError, undefined);
  assert.deepEqual(firstPassEvents, [1]);
  assert.equal(canceled.canceled, true);
  assert.equal(signalReached, true);
  assert.equal(firstDoneStatus, "canceled");

  const resumedEvents: number[] = [];
  let resumedDoneStatus: string | undefined;
  await streamRunEvents({
    runId: started.runId,
    afterSequence: 1,
    fetchImpl: loopbackFetch,
    retryDelayMs: 0,
    onEvent: (event) => resumedEvents.push(event.sequence),
    onDone: (payload) => {
      resumedDoneStatus = payload.status;
    },
    onError: (error) => {
      streamError = error;
    },
  });
  assert.equal(streamError, undefined);
  assert.deepEqual(resumedEvents, []);
  assert.equal(resumedDoneStatus, "canceled");
  assert.equal((await getResearchInvestigation(started.runId, loopbackFetch)).investigation.status, "canceled");
  await assert.rejects(
    getResearchInvestigation("run:unrelated", loopbackFetch),
    (error: unknown) => (error as { status?: number }).status === 404,
  );
  assert.equal(liveRuns.get(started.runId)?.status, "canceled");
});
