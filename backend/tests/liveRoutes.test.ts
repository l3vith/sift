import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createBackendServer } from "../src/main.ts";
import { saveRunArtifacts } from "../src/runStore.ts";
import { buildApprovedPlanContext, proposeResearchPlan } from "../src/research.ts";
import { DEFAULT_RUN_LIMITS } from "../src/approvalGuard.ts";
import { LiveRunStore } from "../src/liveStore.ts";
import { HttpApprovalRegistry, PlanApprovalError } from "../src/approvalGuard.ts";
import { computeWorkflowDigest } from "../../shared/digest.ts";
import type { RunEvent } from "../../shared/types.ts";

test("approved edits are passed as plan context and repeated progress sequences are emitted once", () => {
  const input = { kind: "claim" as const, text: "Check the approved scope." };
  const plan = proposeResearchPlan(input);
  plan.scope = "Focus on independent measurements.";
  plan.clauses = ["Independent measurements are reported."];
  plan.unresolvedTerms = ["independent measurement" ];
  const context = buildApprovedPlanContext(plan);
  assert.match(context, /Focus on independent measurements/);
  assert.match(context, /Independent measurements are reported/);
  assert.match(context, /independent measurement/);

  const store = new LiveRunStore();
  const approval = {
    id: "approval:test", planId: plan.id, planRevision: plan.revision,
    workflowDigest: plan.workflowDigest, status: "approved" as const,
    decidedAt: null, decidedBy: "test", note: null,
  };
  const state = store.create("run:progress-test", input, plan, approval, { ...DEFAULT_RUN_LIMITS });
  const received: number[] = [];
  state.emitter.on("event", (event: RunEvent) => received.push(event.sequence));
  const event: RunEvent = {
    id: "evt:1", runId: state.id, sequence: 1, stage: "plan", status: "completed",
    elapsedMs: 1, safeSummary: "Plan approved.", referencedRecords: [],
  };
  store.emit(state, event);
  store.emit(state, event);
  assert.deepEqual(received, [1]);
});

test("plan revision rejects in-flight approval, then invalidates prior approval atomically", () => {
  const input = { kind: "claim" as const, text: "Revision approval check." };
  const registry = new HttpApprovalRegistry();
  const plan = proposeResearchPlan(input);
  const binding = registry.registerProposal(input, plan);
  const approval = registry.approveProposal({
    planId: plan.id, planRevision: plan.revision, workflowDigest: plan.workflowDigest,
  });
  const claimed = registry.verifyAndClaimExecution({ input, plan, approval });
  const revised = structuredClone(plan);
  revised.revision += 1;
  revised.scope = "Use a narrower approved scope.";
  revised.workflowDigest = computeWorkflowDigest(revised);
  const params = {
    planId: plan.id, planRevision: plan.revision, workflowDigest: plan.workflowDigest,
    plan: revised, binding,
  };
  assert.throws(() => registry.reviseProposal(params), (error: unknown) =>
    error instanceof PlanApprovalError && error.code === "APPROVAL_IN_FLIGHT");
  claimed.release();
  assert.equal(registry.reviseProposal(params).invalidatedApprovals, 1);
  assert.throws(
    () => registry.verifyAndClaimExecution({ input, plan, approval }),
    (error: unknown) => error instanceof PlanApprovalError && error.code === "APPROVAL_UNKNOWN",
  );
});

test("saved live history exposes canonical run IDs instead of sanitized directory names", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "sift-live-history-"));
  const runId = "run:agent-history01";
  await saveRunArtifacts(dataDir, runId, {
    run: {
      id: runId, parentRunId: null, input: { kind: "claim", text: "History identifier check." },
      mode: "live", startedAt: "2026-12-30T00:00:00.000Z", completedAt: "2026-12-30T00:00:01.000Z",
      status: "complete", limits: {}, usage: {}, versions: {}, traceId: "trace:test", planId: "plan:test",
      gaps: [], snapshotVersion: 1,
    },
    sources: [], events: [], verifiedCitations: [],
  }, {} as never);
  const server = createBackendServer({ dataDir });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(dataDir, { recursive: true, force: true });
  });
  const address = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${address.port}/runs`);
  const body = await response.json() as { runs: Array<{ runId: string }> };
  assert.equal(response.status, 200);
  assert.equal(body.runs[0]?.runId, runId);
});
