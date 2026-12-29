import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VALID_SYNTHETIC_SNAPSHOT } from "../../shared/fixtures/index.ts";
import { findBoundedCuts } from "../../shared/engine.ts";
import {
  buildLiveInvestigationReceipt,
  verifyLiveInvestigationReceipt,
} from "../src/liveReplay.ts";
import { receipt } from "../src/replay.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const replayScript = resolve(__dirname, "..", "replay.mjs");

function makeReceipt() {
  const snapshot = structuredClone(VALID_SYNTHETIC_SNAPSHOT);
  const cut = findBoundedCuts(snapshot, {
    claimId: "claim:E",
    side: "support",
    removalKind: "source",
    maxSize: 2,
  });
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
    answer: "Synthetic excerpt [anc:s1-pdf-miri]",
    answerClauses: [
      {
        clauseId: "cl:1",
        text: "Synthetic excerpt.",
        claimId: "claim:E",
        kind: "empirical",
        role: "support",
        anchorIds: ["anc:s1-pdf-miri"],
        routeIds: ["route:E-support"],
        modality: "possible",
        literalFallback: false,
      },
    ],
    rejectedAnswerClauses: [],
    comparison: [],
    unknowns: [],
    cuts: [cut],
    originMatches: [],
    independentOrigins: null,
    gaps: [],
    scores: null,
    gate: { status: "blocked", blockers: ["run_incomplete"] },
    t05Gate: { status: "blocked", blockers: [] },
  };
  return buildLiveInvestigationReceipt(bundle);
}

test("live investigation receipt replays offline with validated snapshot and deterministic cuts", () => {
  const receiptData = makeReceipt();
  assert.equal(receiptData.receiptVersion, "sift.investigation.v1");
  const result = verifyLiveInvestigationReceipt(receiptData);
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.runId, VALID_SYNTHETIC_SNAPSHOT.run.id);
  assert.equal(result.verifiedClauses, 1);
  assert.equal(result.recomputedCuts, 1);
  assert.match(result.summary, /No model calls were made/);

  const roundTrip = JSON.parse(JSON.stringify(receiptData));
  assert.deepEqual(roundTrip, receiptData);
  assert.equal(verifyLiveInvestigationReceipt(roundTrip).ok, true);
});

test("live investigation replay fails closed on tampered references, cuts, or version", () => {
  const badAnchor = structuredClone(makeReceipt());
  badAnchor.answerClauses[0].anchorIds = ["anc:missing"];
  const badAnchorResult = verifyLiveInvestigationReceipt(badAnchor);
  assert.equal(badAnchorResult.ok, false);
  assert.ok(badAnchorResult.errors.some((e) => e.includes("unknown anchor")));

  const badClaim = structuredClone(makeReceipt());
  badClaim.answerClauses[0].claimId = "claim:missing";
  const badClaimResult = verifyLiveInvestigationReceipt(badClaim);
  assert.equal(badClaimResult.ok, false);
  assert.ok(badClaimResult.errors.some((e) => e.includes("unknown claim")));

  const badCut = structuredClone(makeReceipt());
  badCut.cuts[0].status = "none_within_bound";
  const badCutResult = verifyLiveInvestigationReceipt(badCut);
  assert.equal(badCutResult.ok, false);
  assert.ok(badCutResult.errors.some((e) => e.includes("does not match deterministic replay")));

  const badVersion = structuredClone(makeReceipt());
  badVersion.receiptVersion = "sift.investigation.v999";
  assert.equal(verifyLiveInvestigationReceipt(badVersion).ok, false);
  assert.equal(verifyLiveInvestigationReceipt({}).ok, false);
});

test("replay CLI verifies both live investigation receipts and version 1 sample receipts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sift-replay-"));
  try {
    const livePath = join(dir, "live-receipt.json");
    await writeFile(livePath, JSON.stringify(makeReceipt(), null, 2), "utf8");
    const liveRun = spawnSync(
      process.execPath,
      ["--experimental-strip-types", replayScript, livePath],
      { encoding: "utf8" },
    );
    assert.equal(liveRun.status, 0, liveRun.stderr);
    assert.match(liveRun.stdout, /Live investigation replay verified/);

    const tampered = structuredClone(makeReceipt());
    tampered.answerClauses[0].anchorIds = ["anc:missing"];
    const tamperedPath = join(dir, "tampered.json");
    await writeFile(tamperedPath, JSON.stringify(tampered, null, 2), "utf8");
    const tamperedRun = spawnSync(
      process.execPath,
      ["--experimental-strip-types", replayScript, tamperedPath],
      { encoding: "utf8" },
    );
    assert.notEqual(tamperedRun.status, 0);
    assert.match(tamperedRun.stderr, /Live investigation replay failed/);

    const samplePath = join(dir, "sample-receipt.json");
    await writeFile(
      samplePath,
      JSON.stringify(receipt({ setup: false, other: true }, ["obs:miri-2722"]), null, 2),
      "utf8",
    );
    const sampleRun = spawnSync(
      process.execPath,
      ["--experimental-strip-types", replayScript, samplePath],
      { encoding: "utf8" },
    );
    assert.equal(sampleRun.status, 0, sampleRun.stderr);
    assert.match(sampleRun.stdout, /Sample dependencies and fact decisions match/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
