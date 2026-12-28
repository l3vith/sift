import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  validateInvestigationSnapshot,
  parseAndValidateSnapshot,
  migrateLegacySnapshot,
  evaluateScenario,
} from "../src/contracts.ts";
import { handleRequest } from "../src/main.ts";
import {
  VALID_SYNTHETIC_SNAPSHOT,
  SECOND_SYNTHETIC_SNAPSHOT,
  INVALID_SYNTHETIC_CASES,
} from "../../shared/fixtures/index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(__dirname, "../../shared/fixtures");

test("valid synthetic snapshot and JSON fixture pass contract validation", () => {
  const res = validateInvestigationSnapshot(VALID_SYNTHETIC_SNAPSHOT);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.value.contractId, CONTRACT_ID);
  assert.equal(res.value.schemaVersion, SCHEMA_VERSION);
  assert.equal(res.value.run.mode, "fixture");

  const jsonRaw = readFileSync(
    resolve(FIXTURES_DIR, "valid-k218b-synthetic.json"),
    "utf8",
  );
  const parsedRes = parseAndValidateSnapshot(jsonRaw);
  assert.equal(parsedRes.ok, true);
  if (parsedRes.ok) {
    assert.deepEqual(parsedRes.value, VALID_SYNTHETIC_SNAPSHOT);
  }
});

test("all invalid synthetic cases and JSON fixtures are rejected with expected error codes", () => {
  assert.ok(INVALID_SYNTHETIC_CASES.length >= 6);

  for (const invalidCase of INVALID_SYNTHETIC_CASES) {
    const result = validateInvestigationSnapshot(invalidCase.snapshot);
    assert.equal(
      result.ok,
      false,
      `Expected ${invalidCase.name} to fail validation`,
    );
    if (!result.ok) {
      assert.ok(
        result.errors.some((e) => e.code === invalidCase.expectedCode),
        `Expected ${invalidCase.name} to report ${invalidCase.expectedCode}, got: ${JSON.stringify(result.errors)}`,
      );
    }

    const diskJson = readFileSync(
      resolve(FIXTURES_DIR, `${invalidCase.name}.json`),
      "utf8",
    );
    const diskResult = parseAndValidateSnapshot(diskJson);
    assert.equal(
      diskResult.ok,
      false,
      `Expected disk fixture ${invalidCase.name}.json to fail validation`,
    );
  }
});

test("rejects dangling references across workflow, links, analyses, scenarios, and events", () => {
  const clone = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  clone.plan.workflow.edges[0].targetNodeId = "wf:missing";
  clone.analyses[0].methodAnchorIds.push("anc:missing");
  clone.links[0].to.id = "claim:missing";
  clone.events[0].referencedRecords.push({ kind: "route", id: "route:missing" });

  const result = validateInvestigationSnapshot(clone);
  assert.equal(result.ok, false);
  if (!result.ok) {
    const dangling = result.errors.filter(
      (e) => e.code === "DANGLING_REFERENCE",
    );
    assert.equal(dangling.length, 4);
  }
});

test("backend HTTP handler serves /health and validates /contracts/validate offline", async () => {
  function runHandler(
    method: string,
    url: string,
    body?: string,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    return new Promise((resolvePromise) => {
      const req = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage;
      req.method = method;
      req.url = url;

      let statusCode = 0;
      const chunks: Buffer[] = [];
      const res = {
        writeHead(code: number) {
          statusCode = code;
          return res;
        },
        end(chunk?: string | Buffer) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          resolvePromise({
            statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          });
        },
      } as unknown as ServerResponse;

      void handleRequest(req, res);
    });
  }

  const health = await runHandler("GET", "/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.contractId, CONTRACT_ID);

  const validPost = await runHandler(
    "POST",
    "/contracts/validate",
    JSON.stringify(VALID_SYNTHETIC_SNAPSHOT),
  );
  assert.equal(validPost.statusCode, 200);
  assert.equal(validPost.body.ok, true);
  assert.equal(validPost.body.runId, VALID_SYNTHETIC_SNAPSHOT.run.id);

  const invalidPost = await runHandler(
    "POST",
    "/contracts/validate",
    JSON.stringify(INVALID_SYNTHETIC_CASES[0].snapshot),
  );
  assert.equal(invalidPost.statusCode, 422);
  assert.equal(invalidPost.body.ok, false);

  const malformedJson = await runHandler(
    "POST",
    "/contracts/validate",
    "{not-valid-json",
  );
  assert.equal(malformedJson.statusCode, 400);
  assert.equal(malformedJson.body.ok, false);

  const coercedPayload = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  coercedPayload.anchors[3].locator.channel = ["transcript"];
  coercedPayload.routes[3].copiedFromRouteId = 123;
  const malformedRecord = await runHandler(
    "POST",
    "/contracts/validate",
    JSON.stringify(coercedPayload),
  );
  assert.equal(malformedRecord.statusCode, 422);
  assert.equal(malformedRecord.body.ok, false);

  for (const field of [
    "requiredAnchorIds", "requiredObservationIds", "requiredAnalysisIds",
    "requiredLinkIds", "upstreamRouteIds",
  ]) {
    const malformed = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
    Object.assign(malformed.routes[0], { [field]: {} });
    const response = await runHandler("POST", "/contracts/validate", JSON.stringify(malformed));
    assert.equal(response.statusCode, 400, field);
    assert.equal(response.body.ok, false);
  }
});

test("second fixture validates with independent alternative and copied report", () => {
  const res = validateInvestigationSnapshot(SECOND_SYNTHETIC_SNAPSHOT);
  assert.equal(res.ok, true);

  const jsonRaw = readFileSync(
    resolve(FIXTURES_DIR, "valid-independent-alt-synthetic.json"),
    "utf8",
  );
  const parsedRes = parseAndValidateSnapshot(jsonRaw);
  assert.equal(parsedRes.ok, true);
  if (parsedRes.ok) {
    assert.deepEqual(parsedRes.value, SECOND_SYNTHETIC_SNAPSHOT);
  }
});

test("Sol (1): rejects failed anchor, unavailable source, and empty self-dependent route with asserted leaf", () => {
  const failedAnchor = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  failedAnchor.anchors[0].verification = "failed";
  const r1 = validateInvestigationSnapshot(failedAnchor);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.ok(r1.errors.some((e) => e.code === "UNGROUNDED_CYCLE_CLAIM"));
  }

  const unavailableSource = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  unavailableSource.sources[0].accessStatus = "unavailable";
  const r2 = validateInvestigationSnapshot(unavailableSource);
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.ok(r2.errors.some((e) => e.code === "UNGROUNDED_CYCLE_CLAIM"));
  }

  const emptySelfLoop = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  emptySelfLoop.routes[7] = {
    ...emptySelfLoop.routes[7],
    requiredAnchorIds: [],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [],
    upstreamRouteIds: [emptySelfLoop.routes[7].id],
    grounding: {
      status: "grounded",
      leafAnchorIds: ["anc:s1-pdf-miri"],
      visitedPathIds: [emptySelfLoop.routes[7].id],
      cycleDetected: true,
      externalGroundedRouteId: null,
    },
  };
  const r3 = validateInvestigationSnapshot(emptySelfLoop);
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.ok(r3.errors.some((e) => e.code === "UNGROUNDED_CYCLE_CLAIM"));
  }
});

test("Sol (2): rejects bypassing joint analysis requirements and preserves separate J across M exclusion", () => {
  const bypassed = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  bypassed.routes[1].requiredObservationIds = [];
  const res = validateInvestigationSnapshot(bypassed);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.ok(res.errors.some((e) => e.code === "INVALID_INVARIANT"));
  }

  const excludeM = VALID_SYNTHETIC_SNAPSHOT.scenarios.find(
    (s) => s.id === "scen:exclude-miri",
  )!;
  const jChange = excludeM.clauseChanges.find((c) => c.claimId === "claim:J")!;
  assert.equal(jChange.status, "supported");
  assert.deepEqual(jChange.survivingSupportRouteIds, ["route:J-separate"]);
});

test("Sol (3): rejects array channel, toString:null objects, and invalid optional IDs without throwing", () => {
  const bad = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  bad.anchors[3].locator.channel = ["transcript"];
  bad.routes[3].copiedFromRouteId = 123;
  bad.observations[0].reusedFromObservationId = 456;
  bad.links[3].copiedFromLinkId = "";
  bad.routes[3].grounding.externalGroundedRouteId = 789;
  const r1 = validateInvestigationSnapshot(bad);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.ok(r1.errors.some((e) => e.path.endsWith(".channel")));
    assert.ok(r1.errors.some((e) => e.path.endsWith(".copiedFromRouteId")));
    assert.ok(r1.errors.some((e) => e.path.endsWith(".reusedFromObservationId")));
    assert.ok(r1.errors.some((e) => e.path.endsWith(".copiedFromLinkId")));
    assert.ok(r1.errors.some((e) => e.path.endsWith(".externalGroundedRouteId")));
  }

  const nullToStringObj = { toString: null };
  const badObj = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  badObj.anchors[3].locator.channel = nullToStringObj;
  badObj.approval.status = nullToStringObj;
  const r2 = validateInvestigationSnapshot(badObj);
  assert.equal(r2.ok, false);
});

test("Sol (4): rejects scenario results with wrong claim, wrong side, ungrounded survivor, or stale recomputation", () => {
  const wrongClaimSide = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  wrongClaimSide.scenarios[0].clauseChanges[0].survivingSupportRouteIds = [
    "route:E-challenge",
    "route:H-direct",
    "route:cycle-ungrounded",
  ];
  const r1 = validateInvestigationSnapshot(wrongClaimSide);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.ok(r1.errors.some((e) => e.code === "INVALID_INVARIANT"));
    assert.ok(r1.errors.some((e) => e.code === "UNGROUNDED_CYCLE_CLAIM"));
  }

  const staleScenario = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  staleScenario.scenarios[1].clauseChanges[0].status = "supported";
  const r2 = validateInvestigationSnapshot(staleScenario);
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.ok(r2.errors.some((e) => e.code === "INVALID_INVARIANT"));
  }
});

test("Sol (5): binds approval to workflow content, rejects canceled run with fetch and no approval, preserves layout moves and migration", () => {
  const changedOptions = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  changedOptions.plan.workflow.nodes[1].options.seekChallenge = false;
  const r1 = validateInvestigationSnapshot(changedOptions);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.ok(r1.errors.some((e) => e.code === "UNAPPROVED_EXECUTION"));
    assert.ok(r1.errors.some((e) => e.code === "INVALID_INVARIANT"));
  }

  // Moving a node position is layout-only and keeps approval valid
  const movedNode = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  movedNode.plan.workflow.nodes[1].position.x += 120;
  assert.equal(validateInvestigationSnapshot(movedNode).ok, true);

  // Canceled run with completed fetch and no approval must be rejected
  const canceledWithFetch = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  canceledWithFetch.run.status = "canceled";
  canceledWithFetch.approval = null;
  const r2 = validateInvestigationSnapshot(canceledWithFetch);
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.ok(r2.errors.some((e) => e.code === "UNAPPROVED_EXECUTION"));
  }

  // Pre-approval cancellation without execution activity is allowed
  const preApprovalCancel = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  preApprovalCancel.run.status = "canceled";
  preApprovalCancel.run.gaps = [];
  preApprovalCancel.run.usage = {
    citationHops: 0,
    inspectedDocuments: 0,
    searchRequests: 0,
    modelCalls: 0,
    elapsedMs: 10,
    inputTokens: null,
    outputTokens: null,
  };
  preApprovalCancel.approval = null;
  preApprovalCancel.sources = [];
  preApprovalCancel.anchors = [];
  preApprovalCancel.observations = [];
  preApprovalCancel.analyses = [];
  preApprovalCancel.links = [];
  preApprovalCancel.routes = [];
  preApprovalCancel.factTraces = [];
  preApprovalCancel.scenarios = [];
  preApprovalCancel.events = [preApprovalCancel.events[0]];
  assert.equal(validateInvestigationSnapshot(preApprovalCancel).ok, true);

  // Migration helper restores digest on legacy pre-fix snapshot
  const legacy = JSON.parse(JSON.stringify(VALID_SYNTHETIC_SNAPSHOT));
  legacy.plan.workflowDigest = "sha256:wf-k218b-rev1";
  legacy.approval.workflowDigest = "sha256:wf-k218b-rev1";
  assert.equal(validateInvestigationSnapshot(legacy).ok, false);
  const migrated = migrateLegacySnapshot(legacy);
  assert.equal(validateInvestigationSnapshot(migrated).ok, true);
});

test("legacy migration only renews the recorded fixture plan and preserves receipts", () => {
  const changedPlan = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  changedPlan.plan.workflowDigest = "sha256:wf-k218b-rev1";
  changedPlan.approval!.workflowDigest = changedPlan.plan.workflowDigest;
  changedPlan.plan.workflow.nodes[1].options.seekChallenge = false;
  assert.deepEqual(migrateLegacySnapshot(changedPlan), changedPlan);
  assert.equal(validateInvestigationSnapshot(migrateLegacySnapshot(changedPlan)).ok, false);

  const invalidReceipt = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  invalidReceipt.scenarios[0].clauseChanges.pop();
  assert.deepEqual(migrateLegacySnapshot(invalidReceipt), invalidReceipt);
  assert.equal(validateInvestigationSnapshot(invalidReceipt).ok, false);
});

test("validates every scenario clause and its complete broken route reason", () => {
  const bad = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  const broken = bad.scenarios.flatMap((s) => s.clauseChanges)
    .flatMap((change) => change.brokenRoutes)[0];
  assert.ok(broken);
  broken.reason = "Altered reason";
  const result = validateInvestigationSnapshot(bad);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((issue) => issue.code === "INVALID_INVARIANT"));
});

test("a recomputed missing-leaf route records an explicit gap", () => {
  const snapshot = structuredClone(SECOND_SYNTHETIC_SNAPSHOT);
  snapshot.routes.push({
    ...snapshot.routes[0],
    id: "route:missing-leaf",
    requiredAnchorIds: [],
    requiredAnalysisIds: [],
    requiredObservationIds: [],
    requiredLinkIds: [],
    grounding: {
      status: "missing_leaf",
      leafAnchorIds: [],
      visitedPathIds: [],
      cycleDetected: false,
    },
  });
  snapshot.scenarios = snapshot.scenarios.map((scenario) => evaluateScenario(snapshot, scenario));
  const result = validateInvestigationSnapshot(snapshot);
  assert.ok(result.ok, result.ok ? undefined : JSON.stringify(result.errors));
});

test("rejects indirect cycles in observation reuse", () => {
  const bad = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  const [first, second] = bad.observations;
  first.reusedFromObservationId = second.id;
  second.reusedFromObservationId = first.id;
  const result = validateInvestigationSnapshot(bad);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((issue) => issue.message.includes("reuse contains a cycle")));
});

test("regenerating scenarios cannot make an anchorless or misattributed copy count", () => {
  for (const defect of ["anchorless", "unavailable", "unrelated parent", "attribution parent"]) {
    const bad = structuredClone(SECOND_SYNTHETIC_SNAPSHOT);
    const copy = bad.routes.find((route) => route.id === "route:E-support-copied")!;
    if (defect === "anchorless") copy.requiredAnchorIds = [];
    if (defect === "unavailable") bad.sources.find((source) => source.id === "src:c2")!.accessStatus = "unavailable";
    if (defect === "unrelated parent") copy.copiedFromRouteId = "route:H-direct";
    if (defect === "attribution parent") {
      const parent = bad.routes.find((route) => route.id === copy.copiedFromRouteId)!;
      parent.routeKind = "attribution";
    }

    const regenerated = evaluateScenario(bad, { hiddenSourceIds: ["src:s1"] });
    const empirical = regenerated.clauseChanges.find((change) => change.claimId === "claim:E")!;
    assert.ok(!empirical.survivingSupportRouteIds.includes(copy.id), defect);
    bad.scenarios = [regenerated];
    assert.equal(validateInvestigationSnapshot(bad).ok, false, defect);
  }
});

test("same-claim challenge cannot ground a support route", () => {
  const snapshot = structuredClone(SECOND_SYNTHETIC_SNAPSHOT);
  const support = snapshot.routes.find((route) => route.id === "route:E-support-primary")!;
  const challenge = snapshot.routes.find((route) => route.id === "route:E-challenge")!;
  support.requiredAnchorIds = [];
  support.requiredObservationIds = [];
  support.requiredAnalysisIds = [];
  support.requiredLinkIds = [];
  support.upstreamRouteIds = [challenge.id];
  support.grounding.leafAnchorIds = [...challenge.grounding.leafAnchorIds];
  snapshot.routes = snapshot.routes.filter(({ id }) => id !== "route:E-support-independent" && id !== "route:E-support-copied");
  snapshot.scenarios = snapshot.scenarios.map((scenario) => evaluateScenario(snapshot, scenario));
  assert.equal(snapshot.scenarios[0].clauseChanges.find(({ claimId }) => claimId === support.claimId)?.status, "challenged");
  const result = validateInvestigationSnapshot(snapshot);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some(({ code, path }) => code === "INVALID_INVARIANT" && path.endsWith(".upstreamRouteIds")));
});

test("cross-claim grounding requires a directed, accepted inference for the target side", () => {
  for (const defect of ["missing", "citation", "reversed", "provisional", "opposite side"]) {
    const snapshot = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
    const route = snapshot.routes.find(({ id }) => id === "route:cycle-grounded-peer")!;
    const link = snapshot.links.find(({ id }) => id === route.requiredLinkIds[0])!;
    if (defect === "missing") route.requiredLinkIds = [];
    if (defect === "citation") link.relation = "cites";
    if (defect === "reversed") [link.from, link.to] = [link.to, link.from];
    if (defect === "provisional") link.validationState = "provisional";
    if (defect === "opposite side") link.relation = "challenges";
    snapshot.scenarios = snapshot.scenarios.map((scenario) => evaluateScenario(snapshot, scenario));
    assert.equal(snapshot.scenarios[0].clauseChanges.find(({ claimId }) => claimId === route.claimId)?.status, "unresolved", defect);
    const result = validateInvestigationSnapshot(snapshot);
    assert.equal(result.ok, false, defect);
    if (!result.ok) assert.ok(result.errors.some(({ code, path }) => code === "INVALID_INVARIANT" && path.endsWith(".upstreamRouteIds")), defect);
  }
});
