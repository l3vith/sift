import assert from "node:assert/strict";
import test from "node:test";
import { createSourceAnchor, ingestBytesSource } from "../src/ingestion.ts";
import { matchOrigins } from "../src/originMatch.ts";
import { approveResearchPlan, proposeResearchPlan } from "../src/research.ts";
import { compileEvidenceGraph, validateClauseScope } from "../src/t05Verification.ts";
import type { Anchor, RunRecord } from "../../shared/types.ts";

const enc = new TextEncoder();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function makeAnchor(id: string, sourceRevisionId: string, rawExcerpt: string): Anchor {
  return {
    id,
    sourceRevisionId,
    rawExcerpt,
    normalizedMatch: rawExcerpt.toLowerCase(),
    locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: rawExcerpt.length },
    verification: "verified",
    access: "direct",
  };
}

function checkSupport(excerpt: string, proposition: string) {
  return validateClauseScope({
    claim: {
      normalizedProposition: proposition,
      modality: "asserted",
      kind: "empirical",
      time: null,
      metric: null,
    },
    anchor: makeAnchor("anc:scope-fix", "src:scope-fix", excerpt),
    role: "support",
  });
}

async function ingestHtmlAnchor(
  url: string,
  title: string,
  heading: string,
  excerpt: string,
) {
  const html = `<html><head><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(excerpt)}</p></body></html>`;
  const ingested = await ingestBytesSource({
    mime: "text/html",
    bytes: enc.encode(html),
    meta: { canonicalUrl: url, title },
  });
  assert.ok(ingested.ok, ingested.ok ? "" : ingested.message);
  const created = createSourceAnchor(ingested.record, { kind: "html", heading, quote: excerpt });
  assert.ok(created.ok, created.ok ? "" : created.reason);
  return { record: ingested.record, anchor: created.anchor };
}

function makeRun(question: string, runId: string, planId: string): RunRecord {
  return {
    id: runId,
    parentRunId: null,
    input: { kind: "claim", text: question },
    mode: "live",
    startedAt: "2026-12-29T00:00:00.000Z",
    completedAt: "2026-12-29T00:00:10.000Z",
    status: "complete",
    limits: {
      maxCitationHops: 2,
      maxDocuments: 8,
      maxSearchRequests: 6,
      maxModelCalls: 12,
      maxConcurrentFetches: 2,
      deadlineSeconds: 75,
    },
    usage: {
      citationHops: 1,
      inspectedDocuments: 2,
      searchRequests: 1,
      modelCalls: 2,
      elapsedMs: 1000,
    },
    versions: {
      plannerModel: "scope-fix-test-planner",
      verifierModel: "scope-fix-test-verifier",
      promptVersion: "scope-fix-test",
    },
    traceId: `trace:${runId}`,
    planId,
    gaps: [],
    snapshotVersion: 1,
  };
}

test("matchOrigins keeps partial, subset, single-arm, and augmented dataset reuse unknown in both orders while preserving full reuse", () => {
  const originalAnchor = makeAnchor(
    "anc:orig",
    "src:orig",
    "Dataset DS-401 from 10.7777/cohort.2022 contains 200 treatment records and 200 control records collected on 2022-04-12 using Sensor-X.",
  );
  const original = {
    sourceRevisionId: "src:orig",
    anchorIds: [originalAnchor.id],
    instrument: "Sensor-X",
    eventId: "DS-401",
    eventDate: "2022-04-12",
  };

  const partialCases = [
    {
      id: "suffix-solely",
      excerpt: "Dataset DS-401 from 10.7777/cohort.2022 was reused using Sensor-X solely for the control group.",
      quote: "Dataset DS-401 from 10.7777/cohort.2022 was reused",
    },
    {
      id: "subset-of",
      excerpt: "We reuse a subset of the measurements from 10.7777/cohort.2022 using Sensor-X.",
      quote: "reuse a subset of the measurements from 10.7777/cohort.2022",
    },
    {
      id: "percent-of",
      excerpt: "We reuse 40% of the data from 10.7777/cohort.2022 using Sensor-X.",
      quote: "reuse 40% of the data from 10.7777/cohort.2022",
    },
    {
      id: "first-count",
      excerpt: "We reuse the first 50 samples from 10.7777/cohort.2022 using Sensor-X.",
      quote: "reuse the first 50 samples from 10.7777/cohort.2022",
    },
    {
      id: "combined-additional",
      excerpt: "We reuse dataset DS-401 from 10.7777/cohort.2022 combined with 30 additional samples using Sensor-X.",
      quote: "reuse dataset DS-401 from 10.7777/cohort.2022",
    },
    {
      id: "pooled-own",
      excerpt: "We reuse dataset DS-401 from 10.7777/cohort.2022 pooled with our own records using Sensor-X.",
      quote: "reuse dataset DS-401 from 10.7777/cohort.2022",
    },
    {
      id: "treatment-arm",
      excerpt: "We reuse dataset DS-401 from 10.7777/cohort.2022 for the treatment arm using Sensor-X.",
      quote: "reuse dataset DS-401 from 10.7777/cohort.2022",
    },
  ];

  for (const tc of partialCases) {
    const a = makeAnchor(`anc:${tc.id}`, `src:${tc.id}`, tc.excerpt);
    const prop = {
      sourceRevisionId: `src:${tc.id}`,
      anchorIds: [a.id],
      instrument: "Sensor-X",
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "10.7777/cohort.2022",
      reuseQuote: tc.quote,
    };
    const fwd = matchOrigins(original, prop, [originalAnchor, a]);
    const rev = matchOrigins(prop, original, [originalAnchor, a]);
    assert.equal(fwd.status, "unknown", `${tc.id} forward: ${fwd.reason}`);
    assert.equal(rev.status, "unknown", `${tc.id} reverse: ${rev.reason}`);
  }

  // Positive control: reusing the full dataset with a new model / own pipeline remains shared.
  const fullWithNewModel = makeAnchor(
    "anc:full-model",
    "src:full-model",
    "We reanalyze dataset DS-401 from 10.7777/cohort.2022 with a new model and our own pipeline using Sensor-X.",
  );
  const fullProp = {
    sourceRevisionId: "src:full-model",
    anchorIds: [fullWithNewModel.id],
    instrument: "Sensor-X",
    reuseOfSourceRevisionId: "src:orig",
    sourceLabel: "10.7777/cohort.2022",
    reuseQuote: "reanalyze dataset DS-401 from 10.7777/cohort.2022",
  };
  assert.equal(matchOrigins(original, fullProp, [originalAnchor, fullWithNewModel]).status, "shared");
  assert.equal(matchOrigins(fullProp, original, [originalAnchor, fullWithNewModel]).status, "shared");
});

test("compileEvidenceGraph keeps partial-dataset reuse unknown with no copies link and explicit gap", async () => {
  const question = "Do both analyses share the entire DS-401 dataset?";
  const docA = await ingestHtmlAnchor(
    "https://example.org/cohort-a",
    "Cohort Survey A",
    "Methods",
    "Dataset DS-401 from 10.7777/cohort.2022 contains 200 treatment records and 200 control records collected on 2022-04-12 using Sensor-X.",
  );
  const docB = await ingestHtmlAnchor(
    "https://example.org/cohort-b",
    "Cohort Partial B",
    "Methods",
    "We reuse dataset DS-401 from 10.7777/cohort.2022 and collect 45 new samples using Sensor-X.",
  );

  const planId = "plan:partial-reuse-graph";
  const plan = proposeResearchPlan({ kind: "claim", text: question }, { planId });
  const approval = approveResearchPlan(plan);
  const compiled = await compileEvidenceGraph({
    run: makeRun(question, "run:partial-reuse-graph", planId),
    plan,
    approval,
    sources: [docA.record.source, docB.record.source],
    anchors: [docA.anchor, docB.anchor],
    claims: [
      {
        claimId: "claim:ds401",
        inputSpanText: question,
        proposition: "Dataset DS-401 contains 200 treatment records using Sensor-X.",
        scope: "Cohort surveys",
        time: null,
        metric: null,
        modality: "asserted",
        kind: "empirical",
      },
    ],
    rawObservations: [
      {
        proposalId: "prop:a",
        sourceRevisionId: docA.record.source.id,
        anchorIds: [docA.anchor.id],
        instrument: "Sensor-X",
        eventId: "DS-401",
        eventDate: "2022-04-12",
      },
      {
        proposalId: "prop:b",
        sourceRevisionId: docB.record.source.id,
        anchorIds: [docB.anchor.id],
        instrument: "Sensor-X",
        reuseOfSourceRevisionId: docA.record.source.id,
        sourceLabel: "10.7777/cohort.2022",
        reuseQuote: "reuse dataset DS-401 from 10.7777/cohort.2022",
      },
    ],
    linkProposals: [],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });

  assert.equal(compiled.validation.ok, true);
  assert.ok(compiled.snapshot);
  assert.equal(compiled.originMatches[0]?.result.status, "unknown");
  assert.match(compiled.originMatches[0]?.result.reason ?? "", /partial or augmented dataset reuse/i);
  assert.equal(compiled.snapshot.links.some((l) => l.relation === "copies"), false);
  assert.equal(
    compiled.snapshot.observations.every((o) => o.independenceStatus === "unknown" && o.reusedFromObservationId === null),
    true,
  );
  assert.ok(compiled.unknowns.some((u) => u.kind === "unresolved_origin"));
});

test("validateClauseScope rejects dropped conditions plus causal/proof/absolutist upgrades while preserving supported causal statements", () => {
  // Dropping a condition and upgrading to causal proof must reject both issues.
  const dropAndCause = checkSupport(
    "If irrigated, the fertilizer was associated with a 14% yield increase in the 2023 plots.",
    "The fertilizer caused a 14% yield increase in the 2023 plots.",
  );
  assert.equal(dropAndCause.accepted, false);
  assert.equal(dropAndCause.validationState, "rejected");
  assert.ok(dropAndCause.issues.includes("QUALIFIER_DROPPED"));
  assert.ok(dropAndCause.issues.includes("UNSUPPORTED_QUALIFIER"));

  // Non-causal "result" in excerpt must not license causal "resulted in".
  const fakeResult = checkSupport(
    "The result of the 2023 trial showed a 12% yield difference.",
    "The 2023 trial resulted in a 12% yield difference.",
  );
  assert.equal(fakeResult.accepted, false);
  assert.ok(fakeResult.issues.includes("UNSUPPORTED_QUALIFIER"));

  // Upgrading plain observation to "proves" must not be accepted.
  const proofUpgrade = checkSupport(
    "The fertilizer increased crop yields by 14% in the 2023 plots.",
    "The fertilizer proved crop yields increased by 14% in the 2023 plots.",
  );
  assert.equal(proofUpgrade.accepted, false);
  assert.ok(proofUpgrade.issues.includes("MODALITY_OVERREACH"));

  // Unsupported absolutist qualifier must reject.
  const absolutist = checkSupport(
    "The sensor detected drift in the 2023 plots.",
    "The sensor always detected drift in the 2023 plots.",
  );
  assert.equal(absolutist.accepted, false);
  assert.ok(absolutist.issues.includes("UNSUPPORTED_QUALIFIER"));

  // Exact causal statement and same-family tense shift remain accepted.
  const exactCausal = checkSupport(
    "The treatment caused a 10% drop in latency.",
    "The treatment caused a 10% drop in latency.",
  );
  assert.equal(exactCausal.accepted, true);
  assert.deepEqual(exactCausal.issues, []);

  const causalTense = checkSupport(
    "The treatment causes a 10% drop in latency.",
    "The treatment caused a 10% drop in latency.",
  );
  assert.equal(causalTense.accepted, true);
  assert.deepEqual(causalTense.issues, []);
});

test("compileEvidenceGraph compiles no accepted route when dropping a condition or upgrading to proof", async () => {
  const excerpt = "If irrigated, the fertilizer increased crop yields by 14% in the 2023 plots.";
  const doc = await ingestHtmlAnchor(
    "https://example.org/irrigated-plots",
    "Irrigated Plots",
    "Results",
    excerpt,
  );
  const question = "Did the fertilizer cause crop yields to rise?";
  const planId = "plan:drop-condition-proof";
  const plan = proposeResearchPlan({ kind: "claim", text: question }, { planId });
  const approval = approveResearchPlan(plan);
  const compiled = await compileEvidenceGraph({
    run: makeRun(question, "run:drop-condition-proof", planId),
    plan,
    approval,
    sources: [doc.record.source],
    anchors: [doc.anchor],
    claims: [
      {
        claimId: "claim:drop-cond",
        inputSpanText: question,
        proposition: "The fertilizer proved crop yields increased by 14% in the 2023 plots.",
        scope: "2023 plots",
        time: "2023",
        metric: null,
        modality: "asserted",
        kind: "empirical",
      },
    ],
    rawObservations: [],
    linkProposals: [
      {
        claimId: "claim:drop-cond",
        sourceId: doc.record.source.id,
        anchorId: doc.anchor.id,
        role: "support",
        rationale: "Should not compile",
      },
    ],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });

  assert.equal(compiled.validation.ok, true);
  assert.equal(compiled.scopeChecks[0]?.check.accepted, false);
  assert.equal(compiled.snapshot?.routes.length, 0);
  assert.equal(compiled.snapshot?.links[0]?.validationState, "rejected");
});

test("clause-scoped polarity preserves lead-in negation, item qualifiers, and contrastive follow-up caveats", () => {
  // Neutral lead-in, item 1 drops its own `excluding` -> QUALIFIER_DROPPED.
  const dropItemQualifier = checkSupport(
    "We considered two configurations: one with both molecules but excluding MIRI, one without DMS or DMDS.",
    "One configuration with both molecules.",
  );
  assert.equal(dropItemQualifier.accepted, false);
  assert.ok(dropItemQualifier.issues.includes("QUALIFIER_DROPPED"));

  // Negated colon lead-in applies to every item -> NEGATION_CONFLICT.
  const negatedLeadIn = checkSupport(
    "Neither configuration succeeded: one with both tracers, one with only the backup channel.",
    "One configuration with both tracers.",
  );
  assert.equal(negatedLeadIn.accepted, false);
  assert.ok(negatedLeadIn.issues.includes("NEGATION_CONFLICT"));

  // Contrastive follow-up without a competing subject stays attached -> NEGATION_CONFLICT.
  const contrastiveFollowUp = checkSupport(
    "Experiment A detected a signal; however, a follow-up test did not detect a signal.",
    "Experiment A detected a signal.",
  );
  assert.equal(contrastiveFollowUp.accepted, false);
  assert.ok(contrastiveFollowUp.issues.includes("NEGATION_CONFLICT"));

  // Contrastive follow-up about a DIFFERENT experiment (Experiment B) does not leak into Experiment A.
  const contrastiveDifferentExp = checkSupport(
    "Experiment A detected a signal; however, Experiment B did not detect a signal.",
    "Experiment A detected a signal.",
  );
  assert.equal(contrastiveDifferentExp.accepted, true);
  assert.deepEqual(contrastiveDifferentExp.issues, []);
});
