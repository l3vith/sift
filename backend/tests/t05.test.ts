import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import { evaluateScenario } from "../../shared/engine.ts";
import { validateInvestigationSnapshot } from "../../shared/validate.ts";
import type { Anchor, Claim, EvidenceLink, EvidenceRoute, PlanApproval, ResearchPlan, RunRecord } from "../../shared/types.ts";
import { CodexRunnerError, createCodexClient } from "../src/codex.ts";
import { ingestBytesSource, createSourceAnchor } from "../src/ingestion.ts";
import { handleRequest } from "../src/main.ts";
import { matchOrigins } from "../src/originMatch.ts";
import {
  approveResearchPlan,
  detectAccessChallengeHtml,
  evaluateSourcePrimaryVerifications,
  executeResearchRun,
  extractPassagesFromRecord,
  proposeResearchPlan,
  type CodexClient,
} from "../src/research.ts";
import {
  buildCandidateUrlList,
  candidatesMatchSameWork,
  parseOpenAlexWorks,
  resolveCandidateAlternatives,
  type SearchCandidate,
} from "../src/search.ts";
import {
  compileEvidenceGraph,
  evaluatePrimaryPassageProposal,
  groundObservationProposal,
  validateAndBuildLinkedAnswer,
  validateClauseScope,
} from "../src/t05Verification.ts";
import type { TelemetryFactory } from "../src/telemetryAdapter.ts";

const enc = new TextEncoder();

const SECONDARY_WORK_TYPES = new Set([
  "review",
  "meta-analysis",
  "editorial",
  "news",
  "proceedings",
  "book",
  "reference-entry",
]);

function makeRunRecord(question: string): RunRecord {
  return {
    id: "run:agent-t05test1",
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
      searchRequests: 2,
      modelCalls: 4,
      elapsedMs: 1000,
    },
    versions: {
      plannerModel: "mock-planner",
      verifierModel: "mock-verifier",
      promptVersion: "sift-t04-codex-v1",
    },
    traceId: "trace:t05test1",
    planId: "plan:t05test1",
    gaps: [],
    snapshotVersion: 1,
  };
}

function makePlanAndApproval(question: string): { plan: ResearchPlan; approval: PlanApproval } {
  const plan = proposeResearchPlan({ kind: "claim", text: question }, { planId: "plan:t05test1" });
  const approval = approveResearchPlan(plan);
  return { plan, approval };
}

function makeAnchorFromHtml(
  html: string,
  meta: { canonicalUrl: string; title: string },
  heading: string,
  quote: string,
) {
  return ingestBytesSource({
    mime: "text/html",
    bytes: enc.encode(html),
    meta,
  }).then((res) => {
    assert.ok(res.ok, `Expected HTML ingest ok: ${res.ok ? "" : res.message}`);
    const anc = createSourceAnchor(res.record, { kind: "html", heading, quote });
    assert.ok(anc.ok, `Expected anchor ok: ${anc.ok ? "" : anc.reason}`);
    return { record: res.record, anchor: anc.anchor };
  });
}

// ---------------------------------------------------------------------------
// 1. Passage-grounded primary provenance (no keyword/format/model-only)
// ---------------------------------------------------------------------------

test("primary provenance rejects keyword-only, secondary/review, uncited, missing-provenance, and verifier-rejected passages while accepting substantive grounded methods", async () => {
  const keywordOnly = await makeAnchorFromHtml(
    `<html><head><title>Promo</title></head><body><h1>Overview</h1><p>This is a primary original study. We found remarkable improvements and confirmed everything decisively.</p></body></html>`,
    { canonicalUrl: "https://example.org/promo", title: "Promo" },
    "Overview",
    "This is a primary original study. We found remarkable improvements and confirmed everything decisively.",
  );

  const kwRes = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: keywordOnly.record.source.id,
      anchorId: keywordOnly.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Overview",
      evidenceSummary: "Claims to be primary study",
    },
    anchor: keywordOnly.anchor,
    sourceRevisionId: keywordOnly.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: null,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [keywordOnly.anchor.id],
  });
  assert.equal(kwRes.accepted, false);
  assert.equal(kwRes.classification, "unknown");

  const reviewDoc = await makeAnchorFromHtml(
    `<html><head><title>Review</title></head><body><h1>Methods</h1><p>This systematic review synthesizes 42 studies published in 2022 reporting an average 14% change across cohorts.</p></body></html>`,
    { canonicalUrl: "https://example.org/review", title: "Review" },
    "Methods",
    "This systematic review synthesizes 42 studies published in 2022 reporting an average 14% change across cohorts.",
  );
  const revRes = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: reviewDoc.record.source.id,
      anchorId: reviewDoc.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Mentions 42 studies",
    },
    anchor: reviewDoc.anchor,
    sourceRevisionId: reviewDoc.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: null,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [reviewDoc.anchor.id],
  });
  assert.equal(revRes.accepted, false);
  assert.equal(revRes.classification, "secondary");
  assert.ok(revRes.reasonCodes.includes("EXCERPT_SELF_IDENTIFIES_SECONDARY"));

  // Real substantive methods/results passage (domain-agnostic materials/battery example)
  const genuine = await makeAnchorFromHtml(
    `<html><head><title>Electrolyte Study</title></head><body><h1>Methods</h1><p>We measured cycling stability across n = 24 pouch cells using EIS-400 potentiostat between January 2024 and March 2024 and recorded 88.4 ± 1.2% capacity retention after 500 cycles.</p></body></html>`,
    { canonicalUrl: "https://example.org/battery", title: "Electrolyte Study" },
    "Methods",
    "We measured cycling stability across n = 24 pouch cells using EIS-400 potentiostat between January 2024 and March 2024 and recorded 88.4 ± 1.2% capacity retention after 500 cycles.",
  );

  // Verifier explicitly rejects -> fail closed
  const rejVerifier = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: genuine.record.source.id,
      anchorId: genuine.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Measured pouch cells",
      verifierConfirmedOriginal: false,
      groundedFieldCount: 2,
    },
    anchor: genuine.anchor,
    sourceRevisionId: genuine.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: null,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [genuine.anchor.id],
  });
  assert.equal(rejVerifier.accepted, false);
  assert.ok(rejVerifier.reasonCodes.includes("VERIFIER_REJECTED_PRIMARY"));

  // Uncited -> fail closed
  const uncited = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: genuine.record.source.id,
      anchorId: genuine.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Measured pouch cells",
      groundedFieldCount: 2,
    },
    anchor: genuine.anchor,
    sourceRevisionId: genuine.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: null,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [],
  });
  assert.equal(uncited.accepted, false);
  assert.ok(uncited.reasonCodes.includes("PROVENANCE_ANCHOR_NOT_CITED"));

  // Missing discovery provenance -> fail closed
  const noProv = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: genuine.record.source.id,
      anchorId: genuine.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Measured pouch cells",
      groundedFieldCount: 2,
    },
    anchor: genuine.anchor,
    sourceRevisionId: genuine.record.source.id,
    contentKind: "html",
    discoveryOrigin: "unknown",
    workType: null,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [genuine.anchor.id],
  });
  assert.equal(noProv.accepted, false);
  assert.ok(noProv.reasonCodes.includes("MISSING_DISCOVERY_PROVENANCE"));

  // Valid passage + discovery provenance + replayed cited anchor + verifier confirmation -> PASS
  const validRes = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: genuine.record.source.id,
      anchorId: genuine.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Measured pouch cells with EIS-400",
      verifierConfirmedOriginal: true,
      groundedFieldCount: 2,
    },
    anchor: genuine.anchor,
    sourceRevisionId: genuine.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: "journal-article",
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [genuine.anchor.id],
  });
  assert.equal(validRes.accepted, true);
  assert.equal(validRes.classification, "primary_original");
  assert.deepEqual(validRes.reasonCodes, ["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"]);
});

// ---------------------------------------------------------------------------
// 2. Clause & scope validator (modality, attribution, negation, year, units)
// ---------------------------------------------------------------------------

test("validateClauseScope catches modality overreach, attribution-only empirical support, negation conflict, year/unit mismatch, and irrelevant citations", async () => {
  const hedged = await makeAnchorFromHtml(
    `<html><body><h1>Results</h1><p>These preliminary measurements from 2024 are consistent with a possible thermal drift of 2.1 °C, but cannot rule out sensor bias.</p></body></html>`,
    { canonicalUrl: "https://example.org/hedged", title: "Hedged Paper" },
    "Results",
    "These preliminary measurements from 2024 are consistent with a possible thermal drift of 2.1 °C, but cannot rule out sensor bias.",
  );

  // Overclaiming certainty on hedged excerpt -> provisional
  const overreach = validateClauseScope({
    claim: {
      normalizedProposition: "The measurements conclusively prove thermal drift of 2.1 °C in 2024.",
      modality: "asserted",
      kind: "empirical",
      time: "2024",
      metric: "°C",
    },
    anchor: hedged.anchor,
    role: "support",
  });
  assert.equal(overreach.accepted, false);
  assert.equal(overreach.validationState, "provisional");
  assert.ok(overreach.issues.includes("MODALITY_OVERREACH"));

  // Properly hedged claim -> accepted
  const aligned = validateClauseScope({
    claim: {
      normalizedProposition: "Preliminary 2024 measurements are consistent with a possible thermal drift of 2.1 °C.",
      modality: "possible",
      kind: "empirical",
      time: "2024",
      metric: "°C",
    },
    anchor: hedged.anchor,
    role: "support",
  });
  assert.equal(aligned.accepted, true);
  assert.equal(aligned.validationState, "accepted");

  // Year mismatch -> rejected
  const wrongYear = validateClauseScope({
    claim: {
      normalizedProposition: "Measurements from 2019 show thermal drift.",
      modality: "possible",
      kind: "empirical",
      time: "2019",
      metric: null,
    },
    anchor: hedged.anchor,
    role: "support",
  });
  assert.equal(wrongYear.accepted, false);
  assert.equal(wrongYear.validationState, "rejected");
  assert.ok(wrongYear.issues.includes("YEAR_MISMATCH"));

  // Unit mismatch -> rejected
  const wrongUnit = validateClauseScope({
    claim: {
      normalizedProposition: "Preliminary drift reached 2.1 dollars in 2024.",
      modality: "possible",
      kind: "empirical",
      time: "2024",
      metric: "dollars",
    },
    anchor: hedged.anchor,
    role: "support",
  });
  assert.equal(wrongUnit.accepted, false);
  assert.equal(wrongUnit.validationState, "rejected");
  assert.ok(wrongUnit.issues.includes("UNIT_MISMATCH"));

  // Negation conflict -> rejected
  const negAnchor = await makeAnchorFromHtml(
    `<html><body><h1>Results</h1><p>We found no significant improvement in sleep latency after supplementation in healthy adults.</p></body></html>`,
    { canonicalUrl: "https://example.org/null", title: "Null Trial" },
    "Results",
    "We found no significant improvement in sleep latency after supplementation in healthy adults.",
  );
  const negConflict = validateClauseScope({
    claim: {
      normalizedProposition: "Supplementation produces significant improvement in sleep latency in healthy adults.",
      modality: "asserted",
      kind: "empirical",
      time: null,
      metric: null,
    },
    anchor: negAnchor.anchor,
    role: "support",
  });
  assert.equal(negConflict.accepted, false);
  assert.equal(negConflict.validationState, "rejected");
  assert.ok(negConflict.issues.includes("NEGATION_CONFLICT"));

  // Attribution-only excerpt cannot support empirical claim
  const attrAnchor = await makeAnchorFromHtml(
    `<html><body><h1>Press</h1><p>The lead author said in an interview that the thermal drift signal looked promising.</p></body></html>`,
    { canonicalUrl: "https://example.org/press", title: "Press Release" },
    "Press",
    "The lead author said in an interview that the thermal drift signal looked promising.",
  );
  const attrCheck = validateClauseScope({
    claim: {
      normalizedProposition: "The thermal drift signal is present.",
      modality: "possible",
      kind: "empirical",
      time: null,
      metric: null,
    },
    anchor: attrAnchor.anchor,
    role: "support",
  });
  assert.equal(attrCheck.accepted, false);
  assert.ok(attrCheck.issues.includes("ATTRIBUTION_NOT_EMPIRICAL"));

  // Irrelevant citation -> rejected
  const irrel = validateClauseScope({
    claim: {
      normalizedProposition: "Quantum error correction lowers logical qubit infidelity.",
      modality: "possible",
      kind: "empirical",
      time: null,
      metric: null,
    },
    anchor: hedged.anchor,
    role: "support",
  });
  assert.equal(irrel.accepted, false);
  assert.ok(irrel.issues.includes("IRRELEVANT_CITATION"));
});

// ---------------------------------------------------------------------------
// 3. Real originMatch.ts integration + shared engine + cuts + unknown safety
// ---------------------------------------------------------------------------

test("compileEvidenceGraph integrates real matchOrigins for shared reuse, distinct events, and shared-program-only unknown", async () => {
  const question = "Do two analyses provide two independent confirmations of alloy fatigue resistance?";
  const { plan, approval } = makePlanAndApproval(question);
  const run = makeRunRecord(question);

  // Source A (original study)
  const docA = await makeAnchorFromHtml(
    `<html><head><title>Alloy Fatigue A</title></head><body><h1>Methods</h1><p>Study 10.5555/alloy-a tested alloy sample BATCH-A1 using Instron-5969 on 2025-02-14 under program NSF-9910 and measured tentative fatigue improvement.</p></body></html>`,
    { canonicalUrl: "https://example.org/alloy-a", title: "Alloy Fatigue A" },
    "Methods",
    "Study 10.5555/alloy-a tested alloy sample BATCH-A1 using Instron-5969 on 2025-02-14 under program NSF-9910 and measured tentative fatigue improvement.",
  );
  // Source B (reanalysis explicitly reusing Source A's dataset!)
  const docB = await makeAnchorFromHtml(
    `<html><head><title>Alloy Reanalysis B</title></head><body><h1>Methods</h1><p>We reanalyzed the data from 10.5555/alloy-a for alloy sample BATCH-A1 using Instron-5969 on 2025-02-14 under program NSF-9910 and found alternative stress models weaken the tentative fatigue improvement.</p></body></html>`,
    { canonicalUrl: "https://example.org/alloy-b", title: "Alloy Reanalysis B" },
    "Methods",
    "We reanalyzed the data from 10.5555/alloy-a for alloy sample BATCH-A1 using Instron-5969 on 2025-02-14 under program NSF-9910 and found alternative stress models weaken the tentative fatigue improvement.",
  );
  // Source C (same instrument & program, DIFFERENT grounded event/sample -> distinct!)
  const docC = await makeAnchorFromHtml(
    `<html><head><title>Alloy Independent C</title></head><body><h1>Methods</h1><p>We tested alloy sample BATCH-C9 using Instron-5969 on 2025-06-21 under program NSF-9910 and observed tentative fatigue improvement.</p></body></html>`,
    { canonicalUrl: "https://example.org/alloy-c", title: "Alloy Independent C" },
    "Methods",
    "We tested alloy sample BATCH-C9 using Instron-5969 on 2025-06-21 under program NSF-9910 and observed tentative fatigue improvement.",
  );

  // Also test grounding strips fabricated observation fields verbatim (and accepts grounded sourceLabel in anchor!)
  const stripped = groundObservationProposal({
    raw: {
      proposalId: "obs:strip",
      sourceRevisionId: docA.record.source.id,
      anchorIds: [docA.anchor.id],
      instrument: "Instron-5969",
      eventDate: "2099-12-31", // FABRICATED — not in anchor!
      sample: "GHOST-SAMPLE", // FABRICATED — not in anchor!
      sourceLabel: "10.5555/alloy-a",
    },
    anchorsById: new Map([[docA.anchor.id, docA.anchor]]),
    sourcesById: new Map([[docA.record.source.id, docA.record.source]]),
    doiBySourceId: new Map([[docA.record.source.id, "10.5555/alloy-a"]]),
  });
  assert.ok(stripped);
  assert.equal(stripped.proposal.instrument, "Instron-5969");
  assert.equal(stripped.proposal.eventDate, undefined);
  assert.equal(stripped.proposal.sample, undefined);
  assert.ok(stripped.strippedFields.includes("eventDate"));
  assert.ok(stripped.strippedFields.includes("sample"));
  assert.equal(stripped.proposal.sourceLabel, undefined);

  // Compile A + B (shared) + C (distinct) using the REAL OpenCode matchOrigins function!
  const compiled = await compileEvidenceGraph({
    run,
    plan,
    approval,
    sources: [docA.record.source, docB.record.source, docC.record.source],
    anchors: [docA.anchor, docB.anchor, docC.anchor],
    claims: [
      {
        claimId: "claim:fatigue",
        inputSpanText: question,
        proposition: "Alloy sample testing suggests tentative fatigue improvement.",
        scope: "Within tested alloy batches",
        time: "2025",
        metric: null,
        modality: "possible",
        kind: "empirical",
      },
    ],
    rawObservations: [
      {
        proposalId: "prop:a",
        sourceRevisionId: docA.record.source.id,
        anchorIds: [docA.anchor.id],
        instrument: "Instron-5969",
        eventDate: "2025-02-14",
        sample: "BATCH-A1",
        programId: "NSF-9910",
      },
      {
        proposalId: "prop:b",
        sourceRevisionId: docB.record.source.id,
        anchorIds: [docB.anchor.id],
        instrument: "Instron-5969",
        eventDate: "2025-02-14",
        sample: "BATCH-A1",
        programId: "NSF-9910",
        reuseOfSourceRevisionId: docA.record.source.id,
        reuseQuote: "reanalyzed the data from 10.5555/alloy-a",
        sourceLabel: "10.5555/alloy-a",
      },
      {
        proposalId: "prop:c",
        sourceRevisionId: docC.record.source.id,
        anchorIds: [docC.anchor.id],
        instrument: "Instron-5969",
        eventDate: "2025-06-21",
        sample: "BATCH-C9",
        programId: "NSF-9910",
      },
    ],
    linkProposals: [
      {
        claimId: "claim:fatigue",
        sourceId: docA.record.source.id,
        anchorId: docA.anchor.id,
        role: "support",
        rationale: "Initial study reports tentative fatigue improvement.",
        proposalId: "prop:a",
      },
      {
        claimId: "claim:fatigue",
        sourceId: docB.record.source.id,
        anchorId: docB.anchor.id,
        role: "challenge",
        rationale: "Reanalysis weakens the tentative improvement using the same dataset.",
        proposalId: "prop:b",
      },
      {
        claimId: "claim:fatigue",
        sourceId: docC.record.source.id,
        anchorId: docC.anchor.id,
        role: "support",
        rationale: "Separate batch C9 also observes tentative fatigue improvement.",
        proposalId: "prop:c",
      },
    ],
    factTraces: [],
    events: [],
    doiBySourceId: new Map([
      [docA.record.source.id, "10.5555/alloy-a"],
      [docB.record.source.id, "10.5555/alloy-b"],
      [docC.record.source.id, "10.5555/alloy-c"],
    ]),
    originMatcher: matchOrigins,
  });

  assert.equal(compiled.validation.ok, true, compiled.validation.ok ? "" : JSON.stringify(compiled.validation.errors));
  assert.ok(compiled.snapshot);
  assert.equal(compiled.originMatcherAvailable, true);

  // Pair (A, B) MUST be shared; (A, C) and (B, C) MUST be distinct!
  const pairAB = compiled.originMatches.find(
    (m) => m.leftProposalId === "prop:a" && m.rightProposalId === "prop:b",
  );
  const pairAC = compiled.originMatches.find(
    (m) => m.leftProposalId === "prop:a" && m.rightProposalId === "prop:c",
  );
  assert.equal(pairAB?.result.status, "shared");
  assert.equal(pairAC?.result.status, "distinct");

  // 3 analyses, but ONLY 2 independent provenance groups (A+B share root, C is distinct)
  assert.equal(compiled.independentOrigins?.independentObservationCount, 2);

  // Side-by-side comparison keeps support AND challenge separate!
  assert.equal(compiled.comparison.length, 3);
  assert.ok(compiled.comparison.some((r) => r.role === "challenge" && r.originStatus === "shared"));
  assert.ok(compiled.comparison.some((r) => r.role === "support" && r.originStatus === "confirmed_independent"));

  // Baseline verdict is disputed (has both support and challenge routes)
  const baseline = compiled.snapshot.scenarios[0];
  assert.equal(baseline.clauseChanges[0].status, "disputed");

  // Excluding the shared observation breaks B (challenge) and A (support), while C survives!
  const sharedObs = compiled.snapshot.observations.find((o) => o.independenceStatus === "shared" && !o.reusedFromObservationId)!;
  const afterExcludeShared = evaluateScenario(compiled.snapshot, {
    mode: "simulation",
    excludedObservationIds: [sharedObs.id],
  });
  assert.equal(afterExcludeShared.clauseChanges[0].status, "supported");
  assert.equal(afterExcludeShared.clauseChanges[0].survivingSupportRouteIds.length, 1);
  assert.equal(afterExcludeShared.clauseChanges[0].survivingChallengeRouteIds.length, 0);
  assert.equal(afterExcludeShared.clauseChanges[0].requiresReanalysis, true);

  // Shared programId alone without event/sample -> real matchOrigins returns `unknown` (fails closed!)
  const progOnly = await compileEvidenceGraph({
    run,
    plan,
    approval,
    sources: [docA.record.source, docC.record.source],
    anchors: [docA.anchor, docC.anchor],
    claims: [
      {
        claimId: "claim:prog",
        inputSpanText: question,
        proposition: "Alloy sample testing suggests tentative fatigue improvement.",
        scope: "Within tested alloy batches",
        time: "2025",
        metric: null,
        modality: "possible",
        kind: "empirical",
      },
    ],
    rawObservations: [
      { proposalId: "p1", sourceRevisionId: docA.record.source.id, anchorIds: [docA.anchor.id], programId: "NSF-9910" },
      { proposalId: "p2", sourceRevisionId: docC.record.source.id, anchorIds: [docC.anchor.id], programId: "NSF-9910" },
    ],
    linkProposals: [],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });
  assert.equal(progOnly.originMatches[0].result.status, "unknown");
  assert.equal(progOnly.independentOrigins?.independentObservationCount, 0);
  assert.ok(progOnly.unknowns.some((u) => u.kind === "unresolved_origin"));
  // Provisional overlap link MUST never appear in route.requiredLinkIds
  const provisionalLinks = progOnly.snapshot!.links.filter((l) => l.validationState === "provisional");
  assert.equal(provisionalLinks.length, 1);
});

// ---------------------------------------------------------------------------
// 4. Linked-prose answer guard (no unlinked empirical prose allowed)
// ---------------------------------------------------------------------------

test("validateAndBuildLinkedAnswer drops unlinked, missing-claim, and overclaiming empirical clauses and falls back to literal excerpts", async () => {
  const doc = await makeAnchorFromHtml(
    `<html><body><h1>Results</h1><p>Initial trials suggest a possible 12% drop in latency across n = 30 sessions in 2025.</p></body></html>`,
    { canonicalUrl: "https://example.org/latency", title: "Latency Trial" },
    "Results",
    "Initial trials suggest a possible 12% drop in latency across n = 30 sessions in 2025.",
  );
  const anchorsById = new Map<string, Anchor>([[doc.anchor.id, doc.anchor]]);
  const claim: Claim = {
    id: "claim:latency",
    inputSpan: { text: "latency drop", startOffset: 0, endOffset: 12 },
    normalizedProposition: "Initial trials suggest a possible 12% drop in latency in 2025.",
    scope: "n = 30 sessions",
    time: "2025",
    metric: "%",
    modality: "possible",
    kind: "empirical",
  };
  const link: EvidenceLink = {
    id: "lnk:lat-1",
    from: { kind: "source", id: doc.record.source.id },
    to: { kind: "claim", id: claim.id },
    relation: "supports",
    anchorIds: [doc.anchor.id],
    rationale: "Grounded trial excerpt.",
    validationState: "accepted",
  };
  const route: EvidenceRoute = {
    id: "rte:lat-1",
    claimId: claim.id,
    side: "support",
    routeKind: "empirical",
    requiredAnchorIds: [doc.anchor.id],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [link.id],
    scopeConditions: [claim.scope],
    assumptions: [],
    grounding: {
      status: "grounded",
      leafAnchorIds: [doc.anchor.id],
      visitedPathIds: [],
      cycleDetected: false,
      externalGroundedRouteId: null,
    },
  };

  const mixed = validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text: "Unlinked fabricated claim that latency dropped to zero.",
        claimId: claim.id,
        kind: "empirical",
        role: "support",
        anchorIds: [],
        modality: "possible",
      },
      {
        text: "This conclusively proves a 12% drop in latency in 2025.",
        claimId: claim.id,
        kind: "empirical",
        role: "support",
        anchorIds: [doc.anchor.id],
        modality: "asserted",
      },
      {
        text: "Initial trials suggest a possible 12% drop in latency across n = 30 sessions in 2025.",
        claimId: claim.id,
        kind: "empirical",
        role: "support",
        anchorIds: [doc.anchor.id],
        modality: "possible",
      },
    ],
    anchorsById,
    claimsById: new Map([[claim.id, claim]]),
    routes: [route],
    linksById: new Map([[link.id, link]]),
    unknowns: [{ id: "unk:1", kind: "missing_challenge", description: "No competing trial inspected.", relatedIds: [] }],
  });
  assert.equal(mixed.usedLiteralFallback, false);
  assert.equal(mixed.validatedClauses.length, 1);
  assert.deepEqual(mixed.validatedClauses[0].routeIds, [route.id]);
  assert.equal(mixed.validatedClauses[0].literalFallback, false);
  assert.equal(mixed.rejectedClauses.length, 2);
  assert.ok(mixed.answer.includes(`[${doc.anchor.id}]`));
  assert.equal(mixed.answer.includes("fabricated"), false);
  assert.equal(mixed.answer.includes("conclusively proves"), false);

  // When ALL clauses are unlinked / missing claims -> clearly distinguished literal excerpt fallback!
  const fallback = validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text: "Pure unlinked synthesis without citations.",
        claimId: null,
        kind: "empirical",
        role: "support",
        anchorIds: ["anc:does-not-exist"],
        modality: "asserted",
      },
    ],
    anchorsById,
    claimsById: new Map(),
    routes: [],
    unknowns: [],
  });
  assert.equal(fallback.usedLiteralFallback, true);
  assert.equal(fallback.validatedClauses.length, 1);
  assert.equal(fallback.validatedClauses[0].literalFallback, true);
  assert.equal(fallback.validatedClauses[0].claimId, null);
  assert.deepEqual(fallback.validatedClauses[0].routeIds, []);
  assert.ok(fallback.answer.includes("Source excerpt"));
  assert.ok(fallback.answer.includes("unverified literal fallback"));
  assert.ok(fallback.answer.includes(`[${doc.anchor.id}]`));
});

// ---------------------------------------------------------------------------
// 5. End-to-end URL/video-link start -> primary + reanalysis -> T05 snapshot
// ---------------------------------------------------------------------------

test("end-to-end T05 agent run from video/URL link follows DOI lead, compares competing interpretations with real matchOrigins, validates snapshot, and keeps trace prose-free", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sift-t05-e2e-"));
  try {
    const startPageHtml = `
      <html>
        <head><title>Conference Talk Recap</title></head>
        <body>
          <h1>Description</h1>
          <p>Speaker described a possible acoustic damping effect in 2025. Paper DOI: 10.7777/acoustics-a</p>
        </body>
      </html>
    `;
    const primaryHtml = `
      <html>
        <head><title>Acoustic Damping Primary Study</title></head>
        <body>
          <h1>Methods</h1>
          <p>In study 10.7777/acoustics-a we measured acoustic damping across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42 and recorded a tentative 4.2 ± 0.8 dB reduction.</p>
          <h1>References</h1>
          <p>Competing reanalysis: doi:10.7777/acoustics-b</p>
        </body>
      </html>
    `;
    const challengeHtml = `
      <html>
        <head><title>Acoustic Damping Reanalysis</title></head>
        <body>
          <h1>Methods</h1>
          <p>We reanalyzed the data from 10.7777/acoustics-a across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42.</p>
          <h1>Results</h1>
          <p>Background vibration may explain the tentative 4.2 dB reduction reported for acoustic damping in 2025.</p>
        </body>
      </html>
    `;

    const input = {
      kind: "url" as const,
      text: "Check whether the talk's acoustic damping claim is independently confirmed.",
      sourceUrl: "https://example.org/talk/acoustic-damping",
    };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);

    let callNum = 0;
    const codex: CodexClient = {
      model: "mock-t05-codex",
      async callStructured(req) {
        callNum += 1;
        const blank = {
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
          answer: "",
          citations: [],
          gaps: [],
        };

        let value: unknown;
        if (callNum === 1) {
          // Follow DOI lead from starting talk page
          const srcMatch = /"sourceId":"(src:[^"]+)"/.exec(req.prompt);
          assert.ok(srcMatch, "Starting URL should already be ingested in SOURCES");
          value = {
            ...blank,
            action: "follow_reference",
            sourceId: srcMatch[1],
            leadKind: "doi",
            leadValue: "10.7777/acoustics-a",
            reason: "Follow DOI lead from talk description",
          };
        } else if (callNum === 2) {
          // Follow competing reanalysis DOI from primary paper
          const srcIds = Array.from(req.prompt.matchAll(/"sourceId":"(src:[^"]+)"/g)).map((m) => m[1]);
          assert.ok(srcIds.length >= 2);
          value = {
            ...blank,
            action: "follow_reference",
            sourceId: srcIds[1],
            leadKind: "doi",
            leadValue: "10.7777/acoustics-b",
            reason: "Follow cited competing reanalysis DOI",
          };
        } else if (callNum === 3) {
          value = {
            ...blank,
            action: "seek_challenge",
            query: "acoustic damping reanalysis LaserVib-9",
            targetClaim: "tentative 4.2 dB reduction",
            reason: "Check for additional competing studies",
          };
        } else if (callNum === 4) {
          const psgMatches = Array.from(req.prompt.matchAll(/"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"[^}]*"excerpt":"([^"]+)"/g));
          const primaryPsg = psgMatches.find((m) => m[3].includes("LaserVib-9") && m[3].includes("measured acoustic damping"));
          assert.ok(primaryPsg);
          value = {
            ...blank,
            action: "finish",
            answer: "Draft answer will be replaced by validated T05 linked prose.",
            citations: [
              {
                passageId: primaryPsg[1],
                quote: "In study 10.7777/acoustics-a we measured acoustic damping across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42 and recorded a tentative 4.2 ± 0.8 dB reduction.",
                role: "support",
              },
            ],
            gaps: [],
            reason: "Primary and reanalysis ingested, challenge search executed.",
          };
        } else if (callNum === 5) {
          // T05 structured extraction pass
          const psgs = Array.from(
            req.prompt.matchAll(/"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"[^}]*"excerpt":"([^"]+)"/g),
          );
          const pA = psgs.find((m) => m[3].includes("measured acoustic damping"));
          const pB = psgs.find((m) => m[3].includes("We reanalyzed the data"));
          const pBRes = psgs.find((m) => m[3].includes("Background vibration may explain"));
          assert.ok(pA && pB && pBRes, "Primary methods, reanalysis methods, and reanalysis results passages must be available");
          value = {
            claims: [
              {
                claimId: "claim:damping",
                inputSpanText: "acoustic damping claim",
                proposition: "In study 10.7777/acoustics-a we measured acoustic damping across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42 and recorded a tentative 4.2 ± 0.8 dB reduction.",
                scope: "Across tested acoustic panels",
                time: "2025",
                metric: "dB",
                modality: "possible",
                kind: "empirical",
                attributedSpeaker: "",
              },
            ],
            primaryProvenance: [
              {
                sourceId: pA[2],
                passageId: pA[1],
                quote: pA[3],
                reportedRole: "original_research",
                sectionHint: "Methods",
                evidenceSummary: "Measured 16 panels with LaserVib-9",
              },
            ],
            observations: [
              {
                proposalId: "obs-a",
                sourceId: pA[2],
                passageId: pA[1],
                quote: pA[3],
                instrument: "LaserVib-9",
                eventId: "",
                eventDate: "2025-03-10",
                sample: "n = 16 panels",
                programId: "ACO-42",
                analysisOf: "",
                reuseOfSourceId: "",
                reuseQuote: "",
                sourceLabel: "",
                label: "LaserVib-9 panel test",
                target: "acoustic panels",
              },
              {
                proposalId: "obs-b",
                sourceId: pB[2],
                passageId: pB[1],
                quote: pB[3],
                instrument: "LaserVib-9",
                eventId: "",
                eventDate: "2025-03-10",
                sample: "n = 16 panels",
                programId: "ACO-42",
                analysisOf: "",
                reuseOfSourceId: pA[2],
                reuseQuote: "reanalyzed the data from 10.7777/acoustics-a",
                sourceLabel: "10.7777/acoustics-a",
                label: "Reanalysis of LaserVib-9 panel test",
                target: "acoustic panels",
              },
            ],
            claimLinks: [
              {
                claimId: "claim:damping",
                sourceId: pA[2],
                passageId: pA[1],
                quote: pA[3],
                role: "support",
                rationale: "Primary study reports tentative 4.2 dB reduction.",
                caveats: ["Tentative measurement"],
                analysisLabel: "Primary measurement",
                methodSummary: "LaserVib-9 damping measurement",
                proposalId: "obs-a",
              },
              {
                claimId: "claim:damping",
                sourceId: pBRes[2],
                passageId: pBRes[1],
                quote: pBRes[3],
                role: "challenge",
                rationale: "Reanalysis flags background vibration as an alternative explanation.",
                caveats: ["Reuses the same 16-panel dataset"],
                analysisLabel: "Competing reanalysis",
                methodSummary: "Vibration-adjusted reanalysis",
                proposalId: "obs-b",
              },
            ],
            answerClauses: [
              {
                text: "Unlinked hype sentence claiming acoustic damping is proven forever.",
                claimId: "claim:damping",
                kind: "empirical",
                role: "support",
                passageIds: [],
                modality: "asserted",
              },
              {
                text: "In study 10.7777/acoustics-a we measured acoustic damping across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42 and recorded a tentative 4.2 ± 0.8 dB reduction.",
                claimId: "claim:damping",
                kind: "empirical",
                role: "support",
                passageIds: [pA[1]],
                modality: "possible",
              },
              {
                text: "Background vibration may explain the tentative 4.2 dB reduction reported for acoustic damping in 2025.",
                claimId: "claim:damping",
                kind: "empirical",
                role: "challenge",
                passageIds: [pBRes[1]],
                modality: "possible",
              },
            ],
            unknowns: ["No independent third-party dataset beyond ACO-42 was inspected."],
          };
        } else {
          // Independent primary-source verifier pass
          const srcMatch = /"sourceId":"(src:[^"]+)","anchorId":"(anc:[^"]+)"/.exec(req.prompt);
          assert.ok(srcMatch);
          value = {
            primaryChecks: [
              {
                sourceId: srcMatch[1],
                anchorId: srcMatch[2],
                isOriginalStudy: true,
                reason: "Direct empirical measurement passage with instrument, date, and sample count.",
              },
            ],
          };
        }
        return {
          value: value as never,
          meta: {
            model: "mock-t05-codex",
            promptVersion: "sift-t04-codex-v1",
            promptSha256: `sha256:0${callNum}`,
            promptChars: req.prompt.length,
            outputChars: 200,
            elapsedMs: 5,
            attempts: 1,
            retries: 0,
          },
        };
      },
    };

    const telemetryFactory: TelemetryFactory = (runId) => {
      const evs: unknown[] = [];
      return {
        traceId: `fi:${runId}`,
        span(ev) {
          evs.push(ev);
        },
        async finish() {
          return { status: "sent", traceId: `fi:${runId}`, events: evs };
        },
      };
    };

    const result = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      dataDir: dir,
      providers: ["openalex"],
      enableT05Analysis: true,
      // Omit originMatcher to verify REAL dynamic loading of OpenCode's ./originMatch.ts!
      apiFetcher: async (url) => {
        if (url.includes("acoustics-a")) {
          return {
            url,
            mime: "application/json",
            bytes: enc.encode(
              JSON.stringify({
                message: {
                  title: ["Acoustic Damping Primary Study"],
                  DOI: "10.7777/acoustics-a",
                  URL: "https://example.org/acoustics-a",
                  type: "journal-article",
                },
              }),
            ),
          };
        }
        if (url.includes("acoustics-b")) {
          return {
            url,
            mime: "application/json",
            bytes: enc.encode(
              JSON.stringify({
                message: {
                  title: ["Acoustic Damping Reanalysis"],
                  DOI: "10.7777/acoustics-b",
                  URL: "https://example.org/acoustics-b",
                  type: "journal-article",
                },
              }),
            ),
          };
        }
        return {
          url,
          mime: "application/json",
          bytes: enc.encode(JSON.stringify({ results: [] })),
        };
      },
      sourceFetcher: async (url) => {
        if (url.includes("talk/acoustic-damping")) {
          return { url, mime: "text/html", bytes: enc.encode(startPageHtml) };
        }
        if (url.includes("acoustics-a")) {
          return { url, mime: "text/html", bytes: enc.encode(primaryHtml) };
        }
        return { url, mime: "text/html", bytes: enc.encode(challengeHtml) };
      },
      codexClient: codex,
      telemetryFactory,
    });

    // T04 strict gate passes AND T05 gate passes!
    assert.equal(result.gate.status, "passed", `T04 blockers: ${result.gate.blockers.join(",")}`);
    assert.equal(result.t05Gate?.status, "passed", `T05 blockers: ${result.t05Gate?.blockers.join(",")}`);
    assert.equal(result.t05Gate?.primaryGrounded, true);
    assert.equal(result.t05Gate?.competingInterpretationFound, true);
    assert.equal(result.t05Gate?.originMatcherAvailable, true);
    assert.equal(result.scores.primarySourceCount, 1);
    assert.equal(result.sourceVerifications.some((v) => v.method === "t05_passage_verified"), true);

    // Real snapshot validates cleanly against shared contract!
    assert.ok(result.snapshot);
    const revalidated = validateInvestigationSnapshot(result.snapshot);
    assert.equal(revalidated.ok, true);

    // Real OpenCode matchOrigins detected shared dataset reuse -> 1 independent origin!
    assert.equal(result.originMatches?.length, 1);
    assert.equal(result.originMatches?.[0].result.status, "shared");
    assert.equal(result.independentOrigins?.independentObservationCount, 1);

    // Unlinked hype clause was DROPPED; only anchored clauses appear in answer!
    assert.equal(result.rejectedAnswerClauses?.length, 1);
    assert.equal(result.answerClauses?.length, 2);
    assert.equal(result.answer?.includes("proven forever"), false);
    assert.ok(result.answer?.includes("[anc:"));

    // Saved snapshot.json and prose-free trace.redacted.json!
    assert.ok(result.savedPaths?.snapshotJsonPath);
    const traceRaw = await readFile(result.savedPaths.traceJsonPath, "utf8");
    assert.equal(traceRaw.includes("LaserVib-9"), false, "Redacted trace must contain zero excerpts/labels");
    assert.equal(traceRaw.includes("proven forever"), false, "Redacted trace must contain zero prose");
    assert.equal(traceRaw.includes("acoustic damping"), false, "Redacted trace must contain zero topic prose");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. HTTP /runs/propose accepts url input and rejects unsafe schemes
// ---------------------------------------------------------------------------

test("HTTP /runs/propose supports url input and rejects non-http(s) schemes", async () => {
  const call = (body: unknown) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      const payload = JSON.stringify(body);
      const req = Readable.from([Buffer.from(payload)]) as IncomingMessage;
      req.method = "POST";
      req.url = "/runs/propose";
      req.headers = { "content-type": "application/json" };
      Object.defineProperty(req, "socket", { value: { remoteAddress: "127.0.0.1" } });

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
          resolve({
            status,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          });
        },
      } as unknown as ServerResponse;

      void handleRequest(req, res);
    });

  const okUrl = await call({ url: "https://example.org/watch?v=abc123" });
  assert.equal(okUrl.status, 201);
  assert.equal((okUrl.body.input as Record<string, unknown>).kind, "url");

  const badUrl = await call({ url: "file:///etc/passwd" });
  assert.equal(badUrl.status, 400);
});

// ---------------------------------------------------------------------------
// 7. Regression: failed/timed-out T05 extraction still forbids unlinked prose
// ---------------------------------------------------------------------------

test("T05 extraction failure falls back to literal verified excerpts instead of keeping unlinked finish prose", async () => {
  const input = { kind: "claim" as const, text: "Does ceramic coating improve blade wear resistance?" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  const paperHtml = `<html><head><title>Blade Study</title></head><body><h1>Methods</h1><p>We measured blade wear across n = 12 coated blades using Tribometer-X on 2025-04-01 and observed 18 ± 2% lower mass loss.</p></body></html>`;

  let step = 0;
  const codex: CodexClient = {
    model: "mock-timeout",
    async callStructured(req) {
      step += 1;
      const blank = {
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
        answer: "",
        citations: [],
        gaps: [],
      };
      if (step === 1) {
        return {
          value: { ...blank, action: "search", query: "ceramic coating blade wear", purpose: "primary", reason: "Search" } as never,
          meta: { model: "mock", promptVersion: "v1", promptSha256: "s1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (step === 2) {
        const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt);
        assert.ok(cm);
        return {
          value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never,
          meta: { model: "mock", promptVersion: "v1", promptSha256: "s2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (step === 3) {
        const pm = /"passageId":"(psg:[^"]+)"/.exec(req.prompt);
        assert.ok(pm);
        return {
          value: {
            ...blank,
            action: "finish",
            answer: "UNLINKED DRAFT PROSE THAT MUST NOT SURVIVE.",
            citations: [
              {
                passageId: pm[1],
                quote: "We measured blade wear across n = 12 coated blades using Tribometer-X on 2025-04-01 and observed 18 ± 2% lower mass loss.",
                role: "support",
              },
            ],
            gaps: [],
            reason: "Finish with draft",
          } as never,
          meta: { model: "mock", promptVersion: "v1", promptSha256: "s3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      throw new Error("SIMULATED_EXTRACTION_TIMEOUT");
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W999",
              title: "Blade Study",
              publication_date: "2025-04-01",
              doi: "https://doi.org/10.9999/blade",
              primary_location: { landing_page_url: "https://example.org/blade", pdf_url: null },
            },
          ],
        }),
      ),
    }),
    sourceFetcher: async (url) => ({ url, mime: "text/html", bytes: enc.encode(paperHtml) }),
    codexClient: codex,
    telemetryFactory: (runId) => ({
      traceId: `t:${runId}`,
      span() {},
      async finish() {
        return { status: "sent", traceId: `t:${runId}`, events: [] };
      },
    }),
  });

  assert.equal(res.answer?.includes("UNLINKED DRAFT PROSE"), false);
  assert.ok(res.answer?.includes("Source excerpt"));
  assert.ok(res.answer?.includes("unverified literal fallback"));
  assert.ok(res.answer?.includes("[anc:"));
  assert.equal(res.t05Gate?.usedLiteralFallback, true);
  assert.equal(res.t05Gate?.noUnlinkedEmpiricalProse, true);
  assert.equal(res.t05Gate?.status, "blocked");
  assert.ok(res.t05Gate?.blockers.includes("t05_extraction_failed"));
  assert.ok(res.t05Gate?.blockers.includes("literal_fallback_used"));
});

// ---------------------------------------------------------------------------
// 8. Supervisor repro & adversarial mixed-clause grounding checks
// ---------------------------------------------------------------------------

test("supervisor repro and adversarial mixed clauses reject unsupported additions even with real claim and complete route", async () => {
  const rainfallAnchor: Anchor = {
    id: "a",
    sourceRevisionId: "src:rain-1",
    rawExcerpt: "We measured rainfall at the station in July.",
    normalizedMatch: "we measured rainfall at the station in july.",
    locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: 43 },
    verification: "verified",
    access: "direct",
  };

  // Exact supervisor repro: empty claimsById and routes, missing claimId, mixed unsupported clause.
  const repro = validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text: "We measured rainfall at the station in July and confirmed life on Mars.",
        kind: "empirical",
        modality: "asserted",
        role: "support",
        anchorIds: ["a"],
        claimId: "missing",
      },
    ],
    anchorsById: new Map([["a", rainfallAnchor]]),
    claimsById: new Map(),
    routes: [],
    unknowns: [],
  });
  assert.equal(repro.usedLiteralFallback, true);
  assert.equal(repro.rejectedClauses.length, 1);
  assert.ok(repro.rejectedClauses[0].reasonCodes.includes("MISSING_CLAIM"));
  assert.equal(repro.validatedClauses.length, 1);
  assert.equal(repro.validatedClauses[0].literalFallback, true);
  assert.equal(repro.validatedClauses[0].claimId, null);
  assert.deepEqual(repro.validatedClauses[0].routeIds, []);
  assert.equal(repro.answer.includes("Mars"), false);
  assert.ok(repro.answer.includes("unverified literal fallback"));

  // Now test WITH a real valid claim, accepted link, and complete grounded support route!
  const claim: Claim = {
    id: "claim:rain",
    inputSpan: { text: "rainfall at the station in July", startOffset: 0, endOffset: 31 },
    normalizedProposition: "We measured rainfall at the station in July.",
    scope: "station July measurement",
    time: "July",
    metric: null,
    modality: "asserted",
    kind: "empirical",
  };
  const link: EvidenceLink = {
    id: "lnk:rain-1",
    from: { kind: "source", id: "src:rain-1" },
    to: { kind: "claim", id: claim.id },
    relation: "supports",
    anchorIds: ["a"],
    rationale: "Direct measurement statement.",
    validationState: "accepted",
  };
  const supportRoute: EvidenceRoute = {
    id: "rte:rain-sup",
    claimId: claim.id,
    side: "support",
    routeKind: "empirical",
    requiredAnchorIds: ["a"],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [link.id],
    scopeConditions: [claim.scope],
    assumptions: [],
    grounding: {
      status: "grounded",
      leafAnchorIds: ["a"],
      visitedPathIds: [],
      cycleDetected: false,
      externalGroundedRouteId: null,
    },
  };

  // Valid grounded clause passes with non-empty claim & routeIds
  const valid = validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text: "We measured rainfall at the station in July.",
        claimId: claim.id,
        kind: "empirical",
        role: "support",
        anchorIds: ["a"],
        modality: "asserted",
      },
    ],
    anchorsById: new Map([["a", rainfallAnchor]]),
    claimsById: new Map([[claim.id, claim]]),
    routes: [supportRoute],
    linksById: new Map([[link.id, link]]),
    unknowns: [],
  });
  assert.equal(valid.usedLiteralFallback, false);
  assert.equal(valid.rejectedClauses.length, 0);
  assert.equal(valid.validatedClauses.length, 1);
  assert.equal(valid.validatedClauses[0].literalFallback, false);
  assert.equal(valid.validatedClauses[0].claimId, claim.id);
  assert.deepEqual(valid.validatedClauses[0].routeIds, [supportRoute.id]);

  // Every adversarial variant MUST be rejected even with the real claim + route!
  const adversarialTexts = [
    "We measured rainfall at the station in July and confirmed life on Mars.",
    "We measured rainfall at the station in July and saw life on Mars.",
    "We measured rainfall at the station in July, proving drought ended.",
    "Rainfall at the station in July eradicated malaria.",
    "We measured heavy rainfall at the station in July.",
    "We measured 12 mm of rainfall at the station in July.",
    "We measured rainfall at the station in July and August.",
    "We measured rainfall at the UN station in July.",
    "We did not measure rainfall at the station in July.",
    "We measured no rainfall at the station in July.",
    "Rainfall at the station in July caused flooding.",
    "Rainfall always occurs at the station in July.",
    "We measured rainfall at the station in July if clouds appeared.",
    "We confirmed rainfall at the station in July.",
    "We measured rainfall at the stationary station in July.",
  ];
  const adv = validateAndBuildLinkedAnswer({
    proposedClauses: adversarialTexts.map((text) => ({
      text,
      claimId: claim.id,
      kind: "empirical" as const,
      role: "support" as const,
      anchorIds: ["a"],
      modality: "asserted" as const,
    })),
    anchorsById: new Map([["a", rainfallAnchor]]),
    claimsById: new Map([[claim.id, claim]]),
    routes: [supportRoute],
    linksById: new Map([[link.id, link]]),
    unknowns: [],
  });
  assert.equal(adv.usedLiteralFallback, true, "All adversarial clauses must fail and trigger literal fallback");
  assert.equal(adv.rejectedClauses.length, adversarialTexts.length);
  assert.ok(adv.validatedClauses.every((c) => c.literalFallback));
  assert.equal(adv.answer.includes("Mars"), false);
  assert.equal(adv.answer.includes("malaria"), false);
  assert.equal(adv.answer.includes("flooding"), false);
  assert.equal(adv.answer.includes("August"), false);
  assert.equal(adv.answer.includes("12 mm"), false);
});

// ---------------------------------------------------------------------------
// 9. Mismatched roles, invalid/indirect/mismatched anchors, incomplete routes
// ---------------------------------------------------------------------------

test("validateAndBuildLinkedAnswer rejects mismatched roles, invalid/indirect/mismatched anchors, cyclic/provisional/copied routes, and kind/modality upgrades", () => {
  const directA: Anchor = {
    id: "anc:a",
    sourceRevisionId: "src:1",
    rawExcerpt: "Observations suggest a possible 10% drift in 2025.",
    normalizedMatch: "observations suggest a possible 10% drift in 2025.",
    locator: { kind: "html", heading: "Results", startOffset: 0, endOffset: 50 },
    verification: "verified",
    access: "direct",
  };
  const indirectB: Anchor = {
    ...directA,
    id: "anc:b",
    access: "indirect",
  };
  const otherC: Anchor = {
    ...directA,
    id: "anc:c",
    sourceRevisionId: "src:2",
  };
  const claim: Claim = {
    id: "claim:drift",
    inputSpan: { text: "possible 10% drift in 2025", startOffset: 0, endOffset: 26 },
    normalizedProposition: "Observations suggest a possible 10% drift in 2025.",
    scope: "2025 run",
    time: "2025",
    metric: "%",
    modality: "possible",
    kind: "empirical",
  };
  const acceptedLink: EvidenceLink = {
    id: "lnk:ok",
    from: { kind: "source", id: "src:1" },
    to: { kind: "claim", id: claim.id },
    relation: "supports",
    anchorIds: [directA.id],
    rationale: "Accepted.",
    validationState: "accepted",
  };
  const provisionalLink: EvidenceLink = {
    ...acceptedLink,
    id: "lnk:prov",
    validationState: "provisional",
  };
  const supportRoute: EvidenceRoute = {
    id: "rte:sup",
    claimId: claim.id,
    side: "support",
    routeKind: "empirical",
    requiredAnchorIds: [directA.id],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [acceptedLink.id],
    scopeConditions: [claim.scope],
    assumptions: [],
    grounding: {
      status: "grounded",
      leafAnchorIds: [directA.id],
      visitedPathIds: [],
      cycleDetected: false,
      externalGroundedRouteId: null,
    },
  };
  const baseText = "Observations suggest a possible 10% drift in 2025.";
  const anchorsById = new Map<string, Anchor>([
    [directA.id, directA],
    [indirectB.id, indirectB],
    [otherC.id, otherC],
  ]);
  const claimsById = new Map<string, Claim>([[claim.id, claim]]);

  const runCase = (
    clause: Partial<Parameters<typeof validateAndBuildLinkedAnswer>[0]["proposedClauses"][number]>,
    routes: EvidenceRoute[],
    links?: EvidenceLink[],
  ) =>
    validateAndBuildLinkedAnswer({
      proposedClauses: [
        {
          text: baseText,
          claimId: claim.id,
          kind: "empirical",
          role: "support",
          anchorIds: [directA.id],
          modality: "possible",
          ...clause,
        },
      ],
      anchorsById,
      claimsById,
      routes,
      ...(links ? { linksById: new Map(links.map((l) => [l.id, l])) } : {}),
      unknowns: [],
    });

  // Role/side mismatch (challenge clause on support route)
  const wrongSide = runCase({ role: "challenge" }, [supportRoute], [acceptedLink]);
  assert.equal(wrongSide.usedLiteralFallback, true);
  assert.ok(wrongSide.rejectedClauses[0].reasonCodes.includes("NO_MATCHING_ROUTE"));

  // Attribution role for empirical kind
  const attrEmp = runCase({ role: "attribution" }, [supportRoute], [acceptedLink]);
  assert.ok(attrEmp.rejectedClauses[0].reasonCodes.includes("ATTRIBUTION_NOT_EMPIRICAL"));

  // Context role for empirical kind
  const ctxEmp = runCase({ role: "context" }, [supportRoute], [acceptedLink]);
  assert.ok(ctxEmp.rejectedClauses[0].reasonCodes.includes("INCOMPATIBLE_ROLE_KIND"));

  // Kind mismatch
  const kindMis = runCase({ kind: "attribution" }, [supportRoute], [acceptedLink]);
  assert.ok(kindMis.rejectedClauses[0].reasonCodes.includes("KIND_MISMATCH"));

  // Modality upgrade over hedged claim
  const modUp = runCase({ modality: "asserted" }, [supportRoute], [acceptedLink]);
  assert.ok(modUp.rejectedClauses[0].reasonCodes.includes("MODALITY_OVERREACH"));

  // Mixed valid + bogus anchor
  const bogusAnc = runCase({ anchorIds: [directA.id, "anc:missing"] }, [supportRoute], [acceptedLink]);
  assert.ok(bogusAnc.rejectedClauses[0].reasonCodes.includes("INVALID_OR_UNVERIFIED_ANCHOR"));

  // Indirect anchor rejected
  const indAnc = runCase({ anchorIds: [indirectB.id] }, [supportRoute], [acceptedLink]);
  assert.ok(indAnc.rejectedClauses[0].reasonCodes.includes("ANCHOR_ACCESS_NOT_DIRECT"));

  // Valid anchor paired with anchor not on any compatible route
  const mismatchAnc = runCase({ anchorIds: [directA.id, otherC.id] }, [supportRoute], [acceptedLink]);
  assert.ok(mismatchAnc.rejectedClauses[0].reasonCodes.includes("ANCHOR_ROUTE_MISMATCH"));

  // Cyclic route rejected
  const cyclic = runCase({}, [{ ...supportRoute, grounding: { ...supportRoute.grounding, cycleDetected: true } }], [acceptedLink]);
  assert.ok(cyclic.rejectedClauses[0].reasonCodes.includes("NO_MATCHING_ROUTE"));

  // Provisional link rejected
  const prov = runCase({}, [{ ...supportRoute, requiredLinkIds: [provisionalLink.id] }], [provisionalLink]);
  assert.ok(prov.rejectedClauses[0].reasonCodes.includes("NO_MATCHING_ROUTE"));

  // Copied report route cannot back empirical clause
  const copied = runCase({}, [{ ...supportRoute, routeKind: "copied_report" }], [acceptedLink]);
  assert.ok(copied.rejectedClauses[0].reasonCodes.includes("NO_MATCHING_ROUTE"));

  // Attribution route cannot back empirical clause
  const attrRoute = runCase({}, [{ ...supportRoute, routeKind: "attribution" }], [acceptedLink]);
  assert.ok(attrRoute.rejectedClauses[0].reasonCodes.includes("NO_MATCHING_ROUTE"));

  // Omitted hedge ("Observations show a 10% drift in 2025.") rejected even on valid route
  const droppedHedge = runCase({ text: "Observations show a 10% drift in 2025." }, [supportRoute], [acceptedLink]);
  assert.ok(droppedHedge.rejectedClauses[0].reasonCodes.includes("MODALITY_OVERREACH"));
});

// ---------------------------------------------------------------------------
// 10. Runtime guard under budget exhaustion & T05 gate failure blockers
// ---------------------------------------------------------------------------

test("runtime guard runs when T05 enabled without extraction, and t05Gate blocks partial/failed/canceled/challenge-failed/empty/verifier-failed runs", async () => {
  const paperHtml = `<html><head><title>Valve Study</title></head><body><h1>Methods</h1><p>We measured valve leakage across n = 10 units using FlowRig-2 on 2025-05-01 and observed a tentative 5% decrease.</p></body></html>`;
  const blank = {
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
    answer: "",
    citations: [],
    gaps: [],
  };
  const okTelemetry: TelemetryFactory = (runId) => ({
    traceId: `t:${runId}`,
    span() {},
    async finish() {
      return { status: "sent", traceId: `t:${runId}`, events: [] };
    },
  });
  const okApi = async (url: string) => ({
    url,
    mime: "application/json",
    bytes: enc.encode(
      JSON.stringify({
        results: [
          {
            id: "https://openalex.org/W1001",
            title: "Valve Study",
            publication_date: "2025-05-01",
            doi: "https://doi.org/10.9999/valve",
            primary_location: { landing_page_url: "https://example.org/valve", pdf_url: null },
          },
        ],
      }),
    ),
  });
  const okSource = async (url: string) => ({ url, mime: "text/html", bytes: enc.encode(paperHtml) });

  // A. Model-call budget exhausted before T05 extraction -> guard STILL runs and blocks gate!
  {
    const input = { kind: "claim" as const, text: "Does Valve Study report lower leakage?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);
    let step = 0;
    const codex: CodexClient = {
      model: "mock-budget",
      async callStructured(req) {
        step += 1;
        if (step === 1) return { value: { ...blank, action: "search", query: "valve leakage", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        if (step === 2) {
          const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt)!;
          return { value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        }
        const pm = /"passageId":"(psg:[^"]+)"/.exec(req.prompt)!;
        return {
          value: {
            ...blank,
            action: "finish",
            answer: "UNLINKED BUDGET DRAFT MUST NOT LEAK.",
            citations: [{ passageId: pm[1], quote: "We measured valve leakage across n = 10 units using FlowRig-2 on 2025-05-01 and observed a tentative 5% decrease.", role: "support" }],
            gaps: [],
            reason: "Done",
          } as never,
          meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      },
    };
    const res = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      persist: false,
      enableT05Analysis: true,
      limits: { maxModelCalls: 3 },
      providers: ["openalex"],
      apiFetcher: okApi,
      sourceFetcher: okSource,
      codexClient: codex,
      telemetryFactory: okTelemetry,
    });
    assert.equal(res.answer?.includes("UNLINKED BUDGET DRAFT"), false);
    assert.ok(res.answer?.includes("unverified literal fallback"));
    assert.equal(res.t05Gate?.status, "blocked");
    assert.equal(res.t05Gate?.noUnlinkedEmpiricalProse, true);
    assert.ok(res.t05Gate?.blockers.includes("t05_extraction_skipped"));
    assert.ok(res.t05Gate?.blockers.includes("literal_fallback_used"));
  }

  // B. Failed independent verifier blocks t05Gate even when extraction succeeded!
  {
    const input = { kind: "claim" as const, text: "Does Valve Study report lower leakage?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);
    let step = 0;
    const codex: CodexClient = {
      model: "mock-verfail",
      async callStructured(req) {
        step += 1;
        if (step === 1) return { value: { ...blank, action: "search", query: "valve leakage", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        if (step === 2) {
          const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt)!;
          return { value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        }
        if (step === 3) return { value: { ...blank, action: "seek_challenge", query: "valve leakage null", targetClaim: "5% decrease", reason: "Challenge" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        if (step === 4) {
          const pm = /"passageId":"(psg:[^"]+)"/.exec(req.prompt)!;
          return {
            value: {
              ...blank,
              action: "finish",
              answer: "draft",
              citations: [{ passageId: pm[1], quote: "We measured valve leakage across n = 10 units using FlowRig-2 on 2025-05-01 and observed a tentative 5% decrease.", role: "support" }],
              gaps: [],
              reason: "Done",
            } as never,
            meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
          };
        }
        if (step === 5) {
          const pm = /"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"/.exec(req.prompt)!;
          const q = "We measured valve leakage across n = 10 units using FlowRig-2 on 2025-05-01 and observed a tentative 5% decrease.";
          return {
            value: {
              claims: [{ claimId: "claim:v", inputSpanText: "lower leakage", proposition: q, scope: "10 units", time: "2025", metric: "%", modality: "possible", kind: "empirical", attributedSpeaker: "" }],
              primaryProvenance: [{ sourceId: pm[2], passageId: pm[1], quote: q, reportedRole: "original_research", sectionHint: "Methods", evidenceSummary: "Measured 10 units" }],
              observations: [],
              claimLinks: [{ claimId: "claim:v", sourceId: pm[2], passageId: pm[1], quote: q, role: "support", rationale: "Grounded", caveats: [], analysisLabel: "Valve", methodSummary: "FlowRig-2", proposalId: "" }],
              answerClauses: [{ text: q, claimId: "claim:v", kind: "empirical", role: "support", passageIds: [pm[1]], modality: "possible" }],
              unknowns: [],
            } as never,
            meta: { model: "m", promptVersion: "v", promptSha256: "5", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
          };
        }
        throw new Error("SIMULATED_VERIFIER_FAILURE");
      },
    };
    const res = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      persist: false,
      enableT05Analysis: true,
      providers: ["openalex"],
      apiFetcher: okApi,
      sourceFetcher: okSource,
      codexClient: codex,
      telemetryFactory: okTelemetry,
    });
    assert.equal(res.t05Gate?.status, "blocked");
    assert.ok(res.t05Gate?.blockers.includes("t05_verification_failed"));
    assert.ok(res.t05Gate?.blockers.includes("primary_not_grounded"));
  }

  // C. Challenge search failure blocks t05Gate
  {
    const input = { kind: "claim" as const, text: "Does Valve Study report lower leakage?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);
    let step = 0;
    const codex: CodexClient = {
      model: "mock-chalfail",
      async callStructured(req) {
        step += 1;
        if (step === 1) return { value: { ...blank, action: "search", query: "valve leakage", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        if (step === 2) {
          const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt)!;
          return { value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        }
        if (step === 3) return { value: { ...blank, action: "seek_challenge", query: "valve leakage fail", targetClaim: "5% decrease", reason: "Challenge" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
        const pm = /"passageId":"(psg:[^"]+)"/.exec(req.prompt)!;
        if (step === 4) {
          return {
            value: {
              ...blank,
              action: "finish",
              answer: "draft",
              citations: [{ passageId: pm[1], quote: "We measured valve leakage across n = 10 units using FlowRig-2 on 2025-05-01 and observed a tentative 5% decrease.", role: "support" }],
              gaps: [],
              reason: "Done",
            } as never,
            meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
          };
        }
        throw new Error("SKIP_EXT");
      },
    };
    const res = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      persist: false,
      enableT05Analysis: true,
      providers: ["openalex"],
      apiFetcher: async (url) => {
        if (url.includes("fail")) throw new Error("CHALLENGE_HTTP_500");
        return okApi(url);
      },
      sourceFetcher: okSource,
      codexClient: codex,
      telemetryFactory: okTelemetry,
    });
    assert.equal(res.t05Gate?.status, "blocked");
    assert.ok(res.t05Gate?.blockers.includes("challenge_query_failed"));
  }

  // D. Failed run (no sources) blocks t05Gate with no_grounded_empirical_route & no_linked_answer_clauses
  {
    const input = { kind: "claim" as const, text: "Unfindable claim about X?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);
    const codex: CodexClient = {
      model: "mock-empty",
      async callStructured() {
        return {
          value: { ...blank, action: "finish", answer: "Should not survive.", citations: [], gaps: [], reason: "Nothing found" } as never,
          meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      },
    };
    const res = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      persist: false,
      enableT05Analysis: true,
      providers: ["openalex"],
      apiFetcher: async (url) => ({ url, mime: "application/json", bytes: enc.encode(JSON.stringify({ results: [] })) }),
      sourceFetcher: okSource,
      codexClient: codex,
      telemetryFactory: okTelemetry,
    });
    assert.equal(res.answer?.includes("Should not survive"), false);
    assert.equal(res.t05Gate?.status, "blocked");
    assert.ok(res.t05Gate?.blockers.includes("run_failed"));
    assert.ok(res.t05Gate?.blockers.includes("no_grounded_empirical_route"));
    assert.ok(res.t05Gate?.blockers.includes("no_linked_answer_clauses"));
  }

  // E. Canceled run via AbortSignal blocks t05Gate with run_canceled
  {
    const input = { kind: "claim" as const, text: "Canceled investigation?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);
    const ac = new AbortController();
    ac.abort(new Error("USER_ABORT"));
    const codex: CodexClient = {
      model: "mock-cancel",
      async callStructured() {
        throw new Error("Should not be called when aborted");
      },
    };
    const res = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      persist: false,
      enableT05Analysis: true,
      signal: ac.signal,
      providers: ["openalex"],
      apiFetcher: okApi,
      sourceFetcher: okSource,
      codexClient: codex,
      telemetryFactory: okTelemetry,
    });
    assert.equal(res.t05Gate?.status, "blocked");
    assert.ok(res.t05Gate?.blockers.includes("run_canceled"));
    assert.ok(res.t05Gate?.blockers.includes("t05_extraction_canceled"));
  }
});

// ---------------------------------------------------------------------------
// 11. Argument order, number/subject bindings, comparison direction & scope
// ---------------------------------------------------------------------------

test("validateClauseScope and validateAndBuildLinkedAnswer reject reordered subjects, swapped numbers, reversed directions, and dropped qualifiers while accepting exact ordered spans", () => {
  const makeGraphFixture = (id: string, excerpt: string, modality: Claim["modality"] = "asserted", time: string | null = null, metric: string | null = null) => {
    const anchor: Anchor = {
      id: `anc:${id}`,
      sourceRevisionId: `src:${id}`,
      rawExcerpt: excerpt,
      normalizedMatch: excerpt.toLowerCase(),
      locator: { kind: "html", heading: "Results", startOffset: 0, endOffset: excerpt.length },
      verification: "verified",
      access: "direct",
    };
    const claim: Claim = {
      id: `claim:${id}`,
      inputSpan: { text: excerpt.slice(0, Math.min(30, excerpt.length)), startOffset: 0, endOffset: Math.min(30, excerpt.length) },
      normalizedProposition: excerpt,
      scope: "test scope",
      time,
      metric,
      modality,
      kind: "empirical",
    };
    const link: EvidenceLink = {
      id: `lnk:${id}`,
      from: { kind: "source", id: `src:${id}` },
      to: { kind: "claim", id: claim.id },
      relation: "supports",
      anchorIds: [anchor.id],
      rationale: "Grounded.",
      validationState: "accepted",
    };
    const route: EvidenceRoute = {
      id: `rte:${id}`,
      claimId: claim.id,
      side: "support",
      routeKind: "empirical",
      requiredAnchorIds: [anchor.id],
      requiredObservationIds: [],
      requiredAnalysisIds: [],
      requiredLinkIds: [link.id],
      scopeConditions: [claim.scope],
      assumptions: [],
      grounding: {
        status: "grounded",
        leafAnchorIds: [anchor.id],
        visitedPathIds: [],
        cycleDetected: false,
        externalGroundedRouteId: null,
      },
    };
    return { anchor, claim, link, route };
  };

  const runAnswer = (fx: ReturnType<typeof makeGraphFixture>, text: string, modality?: Claim["modality"]) =>
    validateAndBuildLinkedAnswer({
      proposedClauses: [
        {
          text,
          claimId: fx.claim.id,
          kind: "empirical",
          role: "support",
          anchorIds: [fx.anchor.id],
          modality: modality ?? fx.claim.modality,
        },
      ],
      anchorsById: new Map([[fx.anchor.id, fx.anchor]]),
      claimsById: new Map([[fx.claim.id, fx.claim]]),
      routes: [fx.route],
      linksById: new Map([[fx.link.id, fx.link]]),
      unknowns: [],
    });

  const runScope = (fx: ReturnType<typeof makeGraphFixture>, prop: string, modality?: Claim["modality"]) =>
    validateClauseScope({
      claim: {
        normalizedProposition: prop,
        modality: modality ?? fx.claim.modality,
        kind: "empirical",
        time: fx.claim.time,
        metric: fx.claim.metric,
      },
      anchor: fx.anchor,
      role: "support",
    });

  // --- Exact prompt repro 1: reordered subjects/objects ---
  const teams = makeGraphFixture("teams", "The red team defeated the blue team.");
  const teamsOk = runAnswer(teams, "The red team defeated the blue team.");
  assert.equal(teamsOk.usedLiteralFallback, false);
  assert.equal(teamsOk.validatedClauses.length, 1);
  assert.equal(teamsOk.rejectedClauses.length, 0);

  const teamsCaseNorm = runAnswer(teams, "the red team defeated the blue team");
  assert.equal(teamsCaseNorm.usedLiteralFallback, false);
  assert.equal(teamsCaseNorm.validatedClauses.length, 1);

  const teamsSwap = runAnswer(teams, "The blue team defeated the red team.");
  assert.equal(teamsSwap.usedLiteralFallback, true);
  assert.equal(teamsSwap.rejectedClauses.length, 1);
  assert.ok(teamsSwap.rejectedClauses[0].reasonCodes.includes("ARGUMENT_ORDER_MISMATCH"));
  assert.ok(teamsSwap.answer.includes("unverified literal fallback"));
  assert.equal(teamsSwap.validatedClauses[0].literalFallback, true);

  const teamsScopeSwap = runScope(teams, "The blue team defeated the red team.");
  assert.equal(teamsScopeSwap.accepted, false);
  assert.ok(teamsScopeSwap.issues.includes("ARGUMENT_ORDER_MISMATCH"));

  // Paraphrase with unclear semantic equivalence falls back cleanly
  const teamsPara = runAnswer(teams, "The red team beat the blue team.");
  assert.equal(teamsPara.usedLiteralFallback, true);
  assert.equal(teamsPara.rejectedClauses.length, 1);

  // --- Exact prompt repro 2: swapped numbers/subject bindings ---
  const scores = makeGraphFixture("scores", "The first group scored 12 and the second group scored 25.");
  const scoresOk = runAnswer(scores, "The first group scored 12 and the second group scored 25.");
  assert.equal(scoresOk.usedLiteralFallback, false);
  assert.equal(scoresOk.validatedClauses.length, 1);

  const scoresSwap = runAnswer(scores, "The first group scored 25 and the second group scored 12.");
  assert.equal(scoresSwap.usedLiteralFallback, true);
  assert.ok(scoresSwap.rejectedClauses[0].reasonCodes.includes("NUMBER_BINDING_MISMATCH"));
  assert.equal(scoresSwap.validatedClauses[0].literalFallback, true);

  const scoresScopeSwap = runScope(scores, "The first group scored 25 and the second group scored 12.");
  assert.equal(scoresScopeSwap.accepted, false);
  assert.ok(scoresScopeSwap.issues.includes("NUMBER_BINDING_MISMATCH"));

  // Partial clause that jumps from subject 1 to number 2 MUST be rejected!
  const scoresPartialSwap = runAnswer(scores, "The first group scored 25.");
  assert.equal(scoresPartialSwap.usedLiteralFallback, true);
  assert.ok(scoresPartialSwap.rejectedClauses[0].reasonCodes.includes("NUMBER_BINDING_MISMATCH"));

  const scoresPartialScope = runScope(scores, "The first group scored 25.");
  assert.equal(scoresPartialScope.accepted, false);
  assert.ok(scoresPartialScope.issues.includes("NUMBER_BINDING_MISMATCH"));

  // --- Passive reversal, unit/number binding swap, comparison direction reversal ---
  const passive = makeGraphFixture("passive", "Group B was beaten by Group A.");
  assert.equal(runAnswer(passive, "Group B was beaten by Group A.").usedLiteralFallback, false);
  assert.equal(runAnswer(passive, "Group A was beaten by Group B.").usedLiteralFallback, true);
  assert.equal(runScope(passive, "Group A was beaten by Group B.").accepted, false);

  const dims = makeGraphFixture("dims", "Width was 10 mm and length was 25 cm.");
  assert.equal(runAnswer(dims, "Width was 10 mm and length was 25 cm.").usedLiteralFallback, false);
  const dimsSwap = runAnswer(dims, "Width was 25 mm and length was 10 cm.");
  assert.equal(dimsSwap.usedLiteralFallback, true);
  assert.ok(dimsSwap.rejectedClauses[0].reasonCodes.includes("NUMBER_BINDING_MISMATCH"));
  assert.equal(runScope(dims, "Width was 25 mm and length was 10 cm.").accepted, false);

  // Same unit family mismatch (mm vs km, °C vs °F) and partial year mismatch
  const len = makeGraphFixture("len", "Displacement changed by 10 mm in 2024 and 2025.", "asserted", "2024", "mm");
  assert.equal(runScope(len, "Displacement changed by 10 km in 2024 and 2025.").accepted, false);
  assert.ok(runScope(len, "Displacement changed by 10 km in 2024 and 2025.").issues.includes("UNIT_MISMATCH"));
  assert.equal(runScope(len, "Displacement changed by 10 mm in 2024 and 2019.").accepted, false);
  assert.ok(runScope(len, "Displacement changed by 10 mm in 2024 and 2019.").issues.includes("YEAR_MISMATCH"));

  const range = makeGraphFixture("range", "Temperature rose from 10 °C to 20 °C.");
  assert.equal(runAnswer(range, "Temperature rose from 10 °C to 20 °C.").usedLiteralFallback, false);
  const rangeRev = runAnswer(range, "Temperature rose from 20 °C to 10 °C.");
  assert.equal(rangeRev.usedLiteralFallback, true);
  assert.ok(rangeRev.rejectedClauses[0].reasonCodes.includes("DIRECTION_MISMATCH"));
  assert.equal(runScope(range, "Temperature rose from 20 °C to 10 °C.").accepted, false);
  assert.equal(runScope(range, "Temperature rose from 10 °F to 20 °F.").accepted, false);

  const cmp = makeGraphFixture("cmp", "Model X had lower error than Model Y.");
  assert.equal(runAnswer(cmp, "Model X had lower error than Model Y.").usedLiteralFallback, false);
  const cmpFlip = runAnswer(cmp, "Model X had higher error than Model Y.");
  assert.equal(cmpFlip.usedLiteralFallback, true);
  assert.ok(cmpFlip.rejectedClauses[0].reasonCodes.includes("DIRECTION_MISMATCH"));
  const cmpSwap = runAnswer(cmp, "Model Y had lower error than Model X.");
  assert.equal(cmpSwap.usedLiteralFallback, true);
  assert.equal(runScope(cmp, "Model X had higher error than Model Y.").accepted, false);
  assert.equal(runScope(cmp, "Model Y had lower error than Model X.").accepted, false);

  const sym = makeGraphFixture("sym", "A > B in all tests.");
  assert.equal(runAnswer(sym, "A > B in all tests.").usedLiteralFallback, false);
  assert.equal(runAnswer(sym, "B > A in all tests.").usedLiteralFallback, true);
  assert.equal(runAnswer(sym, "A < B in all tests.").usedLiteralFallback, true);
  assert.equal(runScope(sym, "B > A in all tests.").accepted, false);
  assert.equal(runScope(sym, "A < B in all tests.").accepted, false);

  // Unary sign preservation (-5 °C vs 5 °C)
  const negTemp = makeGraphFixture("negtemp", "Measured minimum was -5 °C.");
  assert.equal(runAnswer(negTemp, "Measured minimum was -5 °C.").usedLiteralFallback, false);
  assert.equal(runAnswer(negTemp, "Measured minimum was 5 °C.").usedLiteralFallback, true);
  assert.equal(runScope(negTemp, "Measured minimum was 5 °C.").accepted, false);

  // Negation-scope swap
  const negScope = makeGraphFixture("negscope", "The filter blocked dust, not smoke.");
  assert.equal(runAnswer(negScope, "The filter blocked dust, not smoke.").usedLiteralFallback, false);
  assert.equal(runAnswer(negScope, "The filter blocked smoke, not dust.").usedLiteralFallback, true);
  assert.equal(runScope(negScope, "The filter blocked smoke, not dust.").accepted, false);

  // --- Dropped qualifiers (restrictors, conditions, exceptions, uncertainty, scope, caveats) ---
  const restrict = makeGraphFixture("restrict", "Only adults showed a 12% benefit.");
  assert.equal(runAnswer(restrict, "Only adults showed a 12% benefit.").usedLiteralFallback, false);
  const restrictDrop = runAnswer(restrict, "Adults showed a 12% benefit.");
  assert.equal(restrictDrop.usedLiteralFallback, true);
  assert.ok(restrictDrop.rejectedClauses[0].reasonCodes.includes("QUALIFIER_DROPPED"));
  assert.equal(runScope(restrict, "Adults showed a 12% benefit.").accepted, false);

  const cond = makeGraphFixture("cond", "If patients fasted, glucose dropped by 15%.");
  assert.equal(runAnswer(cond, "If patients fasted, glucose dropped by 15%.").usedLiteralFallback, false);
  assert.equal(runAnswer(cond, "Glucose dropped by 15%.").usedLiteralFallback, true);
  assert.equal(runScope(cond, "Glucose dropped by 15%.").accepted, false);

  const exc = makeGraphFixture("exc", "Scores rose by 8%, except in cohort B.");
  assert.equal(runAnswer(exc, "Scores rose by 8%, except in cohort B.").usedLiteralFallback, false);
  assert.equal(runAnswer(exc, "Scores rose by 8%.").usedLiteralFallback, true);
  assert.equal(runScope(exc, "Scores rose by 8%.").accepted, false);

  const uncert = makeGraphFixture("uncert", "Measurements recorded a 4.2 ± 0.8 dB reduction.");
  assert.equal(runAnswer(uncert, "Measurements recorded a 4.2 ± 0.8 dB reduction.").usedLiteralFallback, false);
  const uncertDrop = runAnswer(uncert, "Measurements recorded a 4.2 dB reduction.");
  assert.equal(uncertDrop.usedLiteralFallback, true);
  assert.ok(uncertDrop.rejectedClauses[0].reasonCodes.includes("QUALIFIER_DROPPED"));
  assert.equal(runScope(uncert, "Measurements recorded a 4.2 dB reduction.").accepted, false);

  const sampleDrop = makeGraphFixture("sample", "Initial trials suggest a possible 12% drop in latency across n = 30 sessions in 2025.", "possible", "2025", "%");
  assert.equal(runAnswer(sampleDrop, "Initial trials suggest a possible 12% drop in latency across n = 30 sessions in 2025.", "possible").usedLiteralFallback, false);
  assert.equal(runAnswer(sampleDrop, "Initial trials suggest a possible 12% drop in latency in 2025.", "possible").usedLiteralFallback, true);

  const popScope = makeGraphFixture("pop", "The assay showed a 10% gain in mice.");
  assert.equal(runAnswer(popScope, "The assay showed a 10% gain in mice.").usedLiteralFallback, false);
  assert.equal(runAnswer(popScope, "The assay showed a 10% gain.").usedLiteralFallback, true);

  const caveat = makeGraphFixture("caveat", "Measurements suggest a possible drift of 2.1 °C, but cannot rule out sensor bias.", "possible");
  assert.equal(runAnswer(caveat, "Measurements suggest a possible drift of 2.1 °C, but cannot rule out sensor bias.", "possible").usedLiteralFallback, false);
  assert.equal(runAnswer(caveat, "Measurements suggest a possible drift of 2.1 °C.", "possible").usedLiteralFallback, true);

  // Multi-sentence anchors: self-contained sentence passes, omitted follow-up qualifier fails
  const multiOk = makeGraphFixture("multiok", "Background note was logged. The red team defeated the blue team. Venue notes were filed.");
  assert.equal(runAnswer(multiOk, "The red team defeated the blue team.").usedLiteralFallback, false);

  const multiQual = makeGraphFixture("multiqual", "The intervention reduced symptoms by 12%. However, the effect vanished after adjusting for age.");
  assert.equal(runAnswer(multiQual, "The intervention reduced symptoms by 12%.").usedLiteralFallback, true);
  assert.ok(runAnswer(multiQual, "The intervention reduced symptoms by 12%.").rejectedClauses[0].reasonCodes.includes("QUALIFIER_DROPPED"));

  const colonIntro = makeGraphFixture("colon", "In simulated runs only: The device achieved 95% accuracy.");
  assert.equal(runAnswer(colonIntro, "The device achieved 95% accuracy.").usedLiteralFallback, true);

  const questionAnchor = makeGraphFixture("question", "Did the red team defeat the blue team?");
  assert.equal(runAnswer(questionAnchor, "Did the red team defeat the blue team.").usedLiteralFallback, true);

  // Cross-anchor splicing attack ("red team scored 12" + "blue team scored 25" -> "red team scored 25")
  const ancA: Anchor = {
    id: "anc:spA",
    sourceRevisionId: "src:sp",
    rawExcerpt: "The red team scored 12.",
    normalizedMatch: "the red team scored 12.",
    locator: { kind: "html", heading: "Table", startOffset: 0, endOffset: 23 },
    verification: "verified",
    access: "direct",
  };
  const ancB: Anchor = {
    id: "anc:spB",
    sourceRevisionId: "src:sp",
    rawExcerpt: "The blue team scored 25.",
    normalizedMatch: "the blue team scored 25.",
    locator: { kind: "html", heading: "Table", startOffset: 24, endOffset: 48 },
    verification: "verified",
    access: "direct",
  };
  const spClaim: Claim = {
    id: "claim:sp",
    inputSpan: { text: "team scores", startOffset: 0, endOffset: 11 },
    normalizedProposition: "The red team scored 12.",
    scope: "scores",
    time: null,
    metric: null,
    modality: "asserted",
    kind: "empirical",
  };
  const spLink: EvidenceLink = {
    id: "lnk:sp",
    from: { kind: "source", id: "src:sp" },
    to: { kind: "claim", id: spClaim.id },
    relation: "supports",
    anchorIds: [ancA.id, ancB.id],
    rationale: "Scores.",
    validationState: "accepted",
  };
  const spRoute: EvidenceRoute = {
    id: "rte:sp",
    claimId: spClaim.id,
    side: "support",
    routeKind: "empirical",
    requiredAnchorIds: [ancA.id, ancB.id],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [spLink.id],
    scopeConditions: [spClaim.scope],
    assumptions: [],
    grounding: {
      status: "grounded",
      leafAnchorIds: [ancA.id, ancB.id],
      visitedPathIds: [],
      cycleDetected: false,
      externalGroundedRouteId: null,
    },
  };
  const splice = validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text: "The red team scored 25.",
        claimId: spClaim.id,
        kind: "empirical",
        role: "support",
        anchorIds: [ancA.id, ancB.id],
        modality: "asserted",
      },
    ],
    anchorsById: new Map([
      [ancA.id, ancA],
      [ancB.id, ancB],
    ]),
    claimsById: new Map([[spClaim.id, spClaim]]),
    routes: [spRoute],
    linksById: new Map([[spLink.id, spLink]]),
    unknowns: [],
  });
  assert.equal(splice.usedLiteralFallback, true);
  assert.equal(splice.rejectedClauses.length, 1);
  assert.equal(splice.answer.includes("The red team scored 25."), false);
});

// ---------------------------------------------------------------------------
// 12. Deadline/retry bounds & T05 model-call budget reservation
// ---------------------------------------------------------------------------

test("codex client does not retry CODEX_TIMEOUT by default and enforces totalBudgetMs; planner reserves T05 extraction and verifier calls", async () => {
  // A. CODEX_TIMEOUT fails on attempt 1 without doubling latency.
  let timeoutCalls = 0;
  const timeoutClient = createCodexClient({
    defaultMaxRetries: 2,
    execFn: async () => {
      timeoutCalls += 1;
      throw new CodexRunnerError("CODEX_TIMEOUT", "Simulated timeout");
    },
  });
  await assert.rejects(
    () =>
      timeoutClient.callStructured({
        prompt: "p",
        schema: { type: "object" },
        validate: (v) => ({ ok: true, value: v }),
        timeoutMs: 1000,
        totalBudgetMs: 1500,
      }),
    (err: unknown) => err instanceof CodexRunnerError && err.code === "CODEX_TIMEOUT" && err.attempts === 1,
  );
  assert.equal(timeoutCalls, 1);

  // B. Planner with maxModelCalls: 6 reserves 2 calls so extraction + verifier both execute.
  const methodsHtml = `
    <html><head><title>Sensor Drift Study</title></head><body>
      <h1>Methods</h1>
      <p>We measured sensor drift across n = 20 units using Gauge-7 on 2025-04-12 under run DRF-10 and observed a tentative 2.5 ± 0.4 mV offset.</p>
    </body></html>
  `;
  const input = { kind: "claim" as const, text: "Does Gauge-7 exhibit sensor drift?" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  const blank = {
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
    answer: "",
    citations: [],
    gaps: [],
  };

  let callNum = 0;
  let sawExtraction = false;
  let sawVerifier = false;
  const codex: CodexClient = {
    model: "mock-reserve",
    async callStructured(req) {
      callNum += 1;
      if (req.prompt.includes("Extract compact T05 structured evidence JSON")) {
        sawExtraction = true;
        const pm = /"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"/.exec(req.prompt);
        assert.ok(pm);
        const q = "We measured sensor drift across n = 20 units using Gauge-7 on 2025-04-12 under run DRF-10 and observed a tentative 2.5 ± 0.4 mV offset.";
        return {
          value: {
            claims: [{ claimId: "claim:d1", inputSpanText: "sensor drift", proposition: q, scope: "20 units", time: "2025", metric: "mV", modality: "possible", kind: "empirical", attributedSpeaker: "" }],
            primaryProvenance: [{ sourceId: pm[2], passageId: pm[1], quote: q, reportedRole: "original_research", sectionHint: "Methods", evidenceSummary: "Measured 20 units" }],
            observations: [],
            claimLinks: [{ claimId: "claim:d1", sourceId: pm[2], passageId: pm[1], quote: q, role: "support", rationale: "Direct measurement", caveats: [], analysisLabel: "Gauge-7", methodSummary: "Drift test", proposalId: "" }],
            answerClauses: [{ text: q, claimId: "claim:d1", kind: "empirical", role: "support", passageIds: [pm[1]], modality: "possible" }],
            unknowns: [],
          } as never,
          meta: { model: "mock-reserve", promptVersion: "v", promptSha256: "e", promptChars: req.prompt.length, outputChars: 100, elapsedMs: 5, attempts: 1, retries: 0 },
        };
      }
      if (req.prompt.includes("independent primary-source verifier")) {
        sawVerifier = true;
        const sm = /"sourceId":"(src:[^"]+)","anchorId":"(anc:[^"]+)"/.exec(req.prompt);
        assert.ok(sm);
        return {
          value: {
            primaryChecks: [{ sourceId: sm[1], anchorId: sm[2], isOriginalStudy: true, reason: "Original methods passage" }],
          } as never,
          meta: { model: "mock-ver", promptVersion: "v", promptSha256: "v", promptChars: req.prompt.length, outputChars: 50, elapsedMs: 5, attempts: 1, retries: 0 },
        };
      }
      if (callNum === 1) {
        return { value: { ...blank, action: "search", query: "sensor drift gauge", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (callNum === 2) {
        const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt)!;
        return { value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      // Keep trying to search instead of finishing; reservation must stop planner at call 4.
      return { value: { ...blank, action: "search", query: `extra query ${callNum}`, purpose: "followup", reason: "Loop" } as never, meta: { model: "m", promptVersion: "v", promptSha256: String(callNum), promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
    },
  };

  const telemetryFactory: TelemetryFactory = async (_runId) => ({
    traceId: "11111111111111111111111111111111",
    span() {},
    async finish() {
      return { status: "sent", traceId: "11111111111111111111111111111111", events: [] };
    },
  });

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    limits: { maxModelCalls: 6, maxSearchRequests: 6, deadlineSeconds: 60 },
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(JSON.stringify({
        results: [{
          id: "https://openalex.org/W2001",
          title: "Sensor Drift Study",
          publication_date: "2025-04-12",
          primary_location: { landing_page_url: "https://example.org/drift", pdf_url: null },
        }],
      })),
    }),
    sourceFetcher: async (url) => ({ url, mime: "text/html", bytes: enc.encode(methodsHtml) }),
    codexClient: codex,
    telemetryFactory,
  });

  assert.equal(sawExtraction, true, "Reserved budget must allow T05 extraction to run");
  assert.equal(sawVerifier, true, "Reserved budget must allow independent verifier to run");
  assert.equal(res.scores.modelCalls, 6);
  assert.equal(res.t05Gate?.primaryGrounded, true);
  assert.equal(res.t05Gate?.usedLiteralFallback, false);
});

// ---------------------------------------------------------------------------
// 13. Access-challenge HTML detection & open-alternative recovery
// ---------------------------------------------------------------------------

test("detectAccessChallengeHtml skips anti-bot walls without consuming maxDocuments slot and preserves real articles", async () => {
  const challengeHtml = `
    <html><head><title>Just a moment...</title></head><body>
      <p>Checking your browser before accessing the site. Please wait while we verify you are human. Enable JavaScript and cookies to continue.</p>
    </body></html>
  `;
  const pdfInterstitial = `
    <html><head><title>Download</title></head><body>
      <p>Please complete the security check before downloading this file.</p>
    </body></html>
  `;
  const realArticle = `
    <html><head><title>Usability of Human Challenges</title></head><body>
      <h1>Abstract</h1>
      <p>We evaluate captcha usability across n = 40 participants in a controlled laboratory experiment during 2025 and report response times.</p>
      <h1>Methods</h1>
      <p>${"Participants completed visual and audio verification tasks across randomized trials with balanced ordering and recorded accuracy metrics. ".repeat(30)}</p>
    </body></html>
  `;

  const chRec = await ingestBytesSource({ mime: "text/html", bytes: enc.encode(challengeHtml), meta: { canonicalUrl: "https://blocked.example/paper" } });
  const piRec = await ingestBytesSource({ mime: "text/html", bytes: enc.encode(pdfInterstitial), meta: { canonicalUrl: "https://blocked.example/article/download/12/34" } });
  const okRec = await ingestBytesSource({ mime: "text/html", bytes: enc.encode(realArticle), meta: { canonicalUrl: "https://open.example/paper" } });
  assert.ok(chRec.ok && piRec.ok && okRec.ok);
  assert.equal(detectAccessChallengeHtml(chRec.record, "https://blocked.example/paper").isChallenge, true);
  assert.equal(detectAccessChallengeHtml(piRec.record, "https://blocked.example/article/download/12/34").isChallenge, true);
  assert.equal(detectAccessChallengeHtml(okRec.record, "https://open.example/paper").isChallenge, false);

  // Runtime test: maxDocuments: 1 still opens the eligible open alternative after skipping challenge HTML.
  const openPaper = `
    <html><head><title>Open Paper</title></head><body>
      <h1>Methods</h1>
      <p>We measured thermal drift across n = 12 modules using ThermoCam-4 on 2025-02-01 and observed a tentative 1.2 °C rise.</p>
    </body></html>
  `;
  const input = { kind: "claim" as const, text: "Does ThermoCam-4 detect thermal drift?" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  const blank = {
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
    answer: "",
    citations: [],
    gaps: [],
  };

  let step = 0;
  const codex: CodexClient = {
    model: "mock-challenge",
    async callStructured(req) {
      step += 1;
      if (step === 1) return { value: { ...blank, action: "search", query: "thermal drift", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      if (step === 2) {
        assert.ok(req.prompt.includes("Open Alternative Study"));
        const cids = Array.from(req.prompt.matchAll(/"id":"(cand:[^"]+)"[^}]*"title":"([^"]+)"/g));
        const blocked = cids.find((m) => m[2].includes("Blocked"))!;
        return { value: { ...blank, action: "open", candidateId: blocked[1], reason: "Try first candidate" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 3) {
        const cids = Array.from(req.prompt.matchAll(/"id":"(cand:[^"]+)"[^}]*"title":"([^"]+)"/g));
        const open = cids.find((m) => m[2].includes("Open"))!;
        assert.ok(req.prompt.includes("failed_do_not_retry"));
        return { value: { ...blank, action: "open", candidateId: open[1], reason: "Try open alternative" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      const pm = /"passageId":"(psg:[^"]+)"/.exec(req.prompt)!;
      return {
        value: {
          ...blank,
          action: "finish",
          answer: "draft",
          citations: [{ passageId: pm[1], quote: "We measured thermal drift across n = 12 modules using ThermoCam-4 on 2025-02-01 and observed a tentative 1.2 °C rise.", role: "support" }],
          gaps: [],
          reason: "Done",
        } as never,
        meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
      };
    },
  };

  const telemetryFactory: TelemetryFactory = async () => ({
    traceId: "22222222222222222222222222222222",
    span() {},
    async finish() {
      return { status: "sent", traceId: "22222222222222222222222222222222", events: [] };
    },
  });

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: false,
    limits: { maxDocuments: 1, maxModelCalls: 5 },
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(JSON.stringify({
        results: [
          {
            id: "https://openalex.org/W3001",
            title: "Blocked Publisher Study",
            primary_location: { landing_page_url: "https://ojs.example/article/download/1/2", pdf_url: null },
          },
          {
            id: "https://openalex.org/W3002",
            title: "Open Alternative Study",
            primary_location: { landing_page_url: "https://arxiv.org/abs/2501.00001", pdf_url: "https://arxiv.org/pdf/2501.00001" },
          },
        ],
      })),
    }),
    sourceFetcher: async (url) =>
      url.includes("ojs.example")
        ? { url, mime: "text/html", bytes: enc.encode(challengeHtml) }
        : { url, mime: "text/html", bytes: enc.encode(openPaper) },
    codexClient: codex,
    telemetryFactory,
  });

  assert.equal(res.actions.some((a) => a.errorCode === "ACCESS_CHALLENGE_HTML"), true);
  assert.equal(res.sources.length, 1);
  assert.equal(res.sources[0].title, "Open Alternative Study");
  assert.equal(res.verifiedCitations.length, 1);
});

// ---------------------------------------------------------------------------
// 14. Passage prioritization & positive grounded T05 run (strict gate pass)
// ---------------------------------------------------------------------------

test("extractPassagesFromRecord ranks methods/results and stable IDs ahead of bibliography", async () => {
  const html = `
    <html><head><title>Catalog Paper</title></head><body>
      <h1>References</h1>
      <p>[1] Smith et al. 2021, Proceedings of the Symposium, pp. 12-20. [2] Jones et al. 2022, vol. 4, pp. 30-41. [3] Lee et al. 2023, ISBN 978-1234567890.</p>
      <h1>Methods</h1>
      <p>We observed target NGC 4567 on 2025-01-19 using SpecCam-2 under program GO 9912 and measured a flux of 14.2 ± 0.3 mJy across n = 8 frames.</p>
      <h1>Results</h1>
      <p>However, background noise remains a limitation and we cannot rule out instrumental drift in the 2025 dataset.</p>
    </body></html>
  `;
  const rec = await ingestBytesSource({ mime: "text/html", bytes: enc.encode(html), meta: { canonicalUrl: "https://example.org/cat" } });
  assert.ok(rec.ok);
  const passages = extractPassagesFromRecord(rec.record, { maxPassages: 2, queryTerms: ["flux", "drift"] });
  assert.equal(passages.length, 2);
  assert.ok(passages.some((p) => p.sectionHint === "Methods" && p.excerpt.includes("GO 9912")));
  assert.ok(passages.some((p) => p.sectionHint === "Results" && p.excerpt.includes("cannot rule out")));
  assert.equal(passages.some((p) => p.sectionHint === "References"), false);
});

test("positive grounded T05 run passes both strict gates while untrusted proposal without verifier confirmation fails closed", async () => {
  const studyA = `
    <html><head><title>Study A Original</title></head><body>
      <h1>Methods</h1>
      <p>In study 10.8888/beam-a we measured beam deflection across n = 24 trials using OptTrack-3 on 2025-06-05 under project OPT-9 and observed a tentative 3.1 ± 0.4 mm shift.</p>
    </body></html>
  `;
  const studyB = `
    <html><head><title>Study B Reanalysis</title></head><body>
      <h1>Methods</h1>
      <p>We reanalyzed the data from 10.8888/beam-a across n = 24 trials using OptTrack-3 on 2025-06-05 under project OPT-9.</p>
      <h1>Results</h1>
      <p>Thermal expansion may explain the tentative 3.1 mm shift observed across n = 24 trials in 2025.</p>
    </body></html>
  `;

  // Negative check: untrusted extraction proposal alone (verifierConfirmedOriginal undefined) fails closed.
  const recA = await ingestBytesSource({ mime: "text/html", bytes: enc.encode(studyA), meta: { canonicalUrl: "https://example.org/beam-a" } });
  assert.ok(recA.ok);
  const ancA = createSourceAnchor(recA.record, {
    kind: "html",
    heading: "Methods",
    quote: "In study 10.8888/beam-a we measured beam deflection across n = 24 trials using OptTrack-3 on 2025-06-05 under project OPT-9 and observed a tentative 3.1 ± 0.4 mm shift.",
  });
  assert.ok(ancA.ok);
  const unconfirmed = evaluateSourcePrimaryVerifications({
    ingestedRecords: new Map([[recA.record.source.id, recA.record]]),
    sourceProvenanceById: new Map([[recA.record.source.id, { origin: "search_candidate", fromId: "cand:a", workType: null }]]),
    verifiedAnchorsById: new Map([[ancA.anchor.id, ancA.anchor]]),
    verifiedCitations: [{ passageId: "psg:a", sourceId: recA.record.source.id, role: "support", anchor: ancA.anchor, replayVerified: true }],
    primaryProvenanceProposals: [{
      sourceId: recA.record.source.id,
      anchorId: ancA.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Methods",
      evidenceSummary: "Measured 24 trials",
    }],
    requireVerifierConfirmation: true,
  });
  assert.equal(unconfirmed[0].affirmativePrimary, false);
  assert.equal(unconfirmed[0].classification, "unknown");

  // Positive end-to-end run: both strict gate and t05Gate pass.
  const input = { kind: "claim" as const, text: "Does OptTrack-3 show beam deflection?" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  const blank = {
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
    answer: "",
    citations: [],
    gaps: [],
  };

  let step = 0;
  const codex: CodexClient = {
    model: "mock-positive-t05",
    async callStructured(req) {
      step += 1;
      if (req.prompt.includes("Extract compact T05 structured evidence JSON")) {
        const psgs = Array.from(
          req.prompt.matchAll(/"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"[^}]*"excerpt":"([^"]+)"/g),
        );
        const pA = psgs.find((m) => m[3].includes("In study 10.8888/beam-a"))!;
        const pB = psgs.find((m) => m[3].includes("We reanalyzed the data"))!;
        const pBRes = psgs.find((m) => m[3].includes("Thermal expansion may explain"))!;
        return {
          value: {
            claims: [{
              claimId: "claim:beam",
              inputSpanText: "beam deflection",
              proposition: pA[3],
              scope: "24 trials",
              time: "2025",
              metric: "mm",
              modality: "possible",
              kind: "empirical",
              attributedSpeaker: "",
            }],
            primaryProvenance: [{
              sourceId: pA[2],
              passageId: pA[1],
              quote: pA[3],
              reportedRole: "original_research",
              sectionHint: "Methods",
              evidenceSummary: "Original 24-trial measurement",
            }],
            observations: [
              {
                proposalId: "obs-beam-a",
                sourceId: pA[2],
                passageId: pA[1],
                quote: pA[3],
                instrument: "OptTrack-3",
                eventId: "",
                eventDate: "2025-06-05",
                sample: "n = 24 trials",
                programId: "OPT-9",
                analysisOf: "",
                reuseOfSourceId: "",
                reuseQuote: "",
                sourceLabel: "",
                label: "OptTrack-3 trials",
                target: "beam deflection",
              },
              {
                proposalId: "obs-beam-b",
                sourceId: pB[2],
                passageId: pB[1],
                quote: pB[3],
                instrument: "OptTrack-3",
                eventId: "",
                eventDate: "2025-06-05",
                sample: "n = 24 trials",
                programId: "OPT-9",
                analysisOf: "",
                reuseOfSourceId: pA[2],
                reuseQuote: "reanalyzed the data from 10.8888/beam-a",
                sourceLabel: "10.8888/beam-a",
                label: "Reanalysis of OptTrack-3",
                target: "beam deflection",
              },
            ],
            claimLinks: [
              { claimId: "claim:beam", sourceId: pA[2], passageId: pA[1], quote: pA[3], role: "support", rationale: "Original measurement", caveats: [], analysisLabel: "Study A", methodSummary: "OptTrack-3", proposalId: "obs-beam-a" },
              { claimId: "claim:beam", sourceId: pBRes[2], passageId: pBRes[1], quote: pBRes[3], role: "challenge", rationale: "Alternative explanation", caveats: ["Reused data"], analysisLabel: "Study B", methodSummary: "Thermal reanalysis", proposalId: "obs-beam-b" },
            ],
            answerClauses: [
              { text: pA[3], claimId: "claim:beam", kind: "empirical", role: "support", passageIds: [pA[1]], modality: "possible" },
              { text: pBRes[3], claimId: "claim:beam", kind: "empirical", role: "challenge", passageIds: [pBRes[1]], modality: "possible" },
            ],
            unknowns: [],
          } as never,
          meta: { model: "mock-positive-t05", promptVersion: "v", promptSha256: "e", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (req.prompt.includes("independent primary-source verifier")) {
        const sm = /"sourceId":"(src:[^"]+)","anchorId":"(anc:[^"]+)"/.exec(req.prompt)!;
        return {
          value: {
            primaryChecks: [{ sourceId: sm[1], anchorId: sm[2], isOriginalStudy: true, reason: "Substantive original methods passage" }],
          } as never,
          meta: { model: "mock-ver", promptVersion: "v", promptSha256: "v", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (step === 1) return { value: { ...blank, action: "search", query: "beam deflection OptTrack", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      if (step === 2) {
        const cids = Array.from(req.prompt.matchAll(/"id":"(cand:[^"]+)"[^}]*"title":"([^"]+)"/g));
        const a = cids.find((m) => m[2].includes("Study A"))!;
        return { value: { ...blank, action: "open", candidateId: a[1], reason: "Open A" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 3) return { value: { ...blank, action: "seek_challenge", query: "beam deflection reanalysis", targetClaim: "3.1 mm shift", reason: "Challenge" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      if (step === 4) {
        const cids = Array.from(req.prompt.matchAll(/"id":"(cand:[^"]+)"[^}]*"title":"([^"]+)"/g));
        const b = cids.find((m) => m[2].includes("Study B"))!;
        return { value: { ...blank, action: "open", candidateId: b[1], reason: "Open B" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      const pA = Array.from(req.prompt.matchAll(/"passageId":"(psg:[^"]+)"[^}]*"excerpt":"([^"]+)"/g)).find((m) => m[2].includes("In study 10.8888/beam-a"))!;
      return {
        value: {
          ...blank,
          action: "finish",
          answer: "Draft replaced by validated clauses",
          citations: [{ passageId: pA[1], quote: pA[2], role: "support" }],
          gaps: [],
          reason: "Both studies inspected and challenge complete.",
        } as never,
        meta: { model: "m", promptVersion: "v", promptSha256: "5", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
      };
    },
  };

  const telemetryFactory: TelemetryFactory = async () => ({
    traceId: "33333333333333333333333333333333",
    span() {},
    async finish() {
      return { status: "sent", traceId: "33333333333333333333333333333333", events: [] };
    },
  });

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    originMatcher: matchOrigins,
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(JSON.stringify({
        results: url.includes("reanalysis")
          ? [{ id: "https://openalex.org/W4002", title: "Study B Reanalysis", doi: "https://doi.org/10.8888/beam-b", primary_location: { landing_page_url: "https://example.org/beam-b", pdf_url: null } }]
          : [{ id: "https://openalex.org/W4001", title: "Study A Original", doi: "https://doi.org/10.8888/beam-a", primary_location: { landing_page_url: "https://example.org/beam-a", pdf_url: null } }],
      })),
    }),
    sourceFetcher: async (url) => ({
      url,
      mime: "text/html",
      bytes: enc.encode(url.includes("beam-a") ? studyA : studyB),
    }),
    codexClient: codex,
    telemetryFactory,
  });

  assert.equal(res.gate.status, "passed", `T04 gate blockers: ${res.gate.blockers.join(",")}`);
  assert.equal(res.t05Gate?.status, "passed", `T05 gate blockers: ${res.t05Gate?.blockers.join(",")}`);
  assert.equal(res.t05Gate?.primaryGrounded, true);
  assert.equal(res.t05Gate?.competingInterpretationFound, true);
  assert.equal(res.t05Gate?.usedLiteralFallback, false);
  assert.equal(res.originMatches?.[0]?.result.status, "shared");
  assert.equal(res.snapshotValidation?.ok, true);
});

test("evaluatePrimaryPassageProposal recognizes plural Experiments/Evaluations/Datasets headings", async () => {
  const quote =
    "We evaluated latency across n = 32 runs using BenchRig-5 on 2025-07-01 and measured a 12% reduction in memory usage.";
  const doc = await makeAnchorFromHtml(
    `<html><head><title>Eval Paper</title></head><body><h1>Experiments</h1><p>${quote}</p></body></html>`,
    { canonicalUrl: "https://example.org/eval", title: "Eval Paper" },
    "Experiments",
    quote,
  );
  const res = evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: doc.record.source.id,
      anchorId: doc.anchor.id,
      reportedRole: "original_research",
      sectionHint: "Experiments",
      evidenceSummary: "Evaluated 32 runs",
      verifierConfirmedOriginal: true,
    },
    anchor: doc.anchor,
    sourceRevisionId: doc.record.source.id,
    contentKind: "html",
    discoveryOrigin: "search_candidate",
    workType: "proceedings-article",
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: [doc.anchor.id],
  });
  assert.equal(res.accepted, true);
  assert.equal(res.classification, "primary_original");
});

// ---------------------------------------------------------------------------
// 16. Accessible repository alternative discovery & exact DOI/title matching
// ---------------------------------------------------------------------------

test("resolveCandidateAlternatives extracts OpenAlex locations OA PDFs, falls back to arXiv exact title match, and rejects conflicting DOIs", async () => {
  const oaJson = JSON.stringify({
    id: "https://openalex.org/W9001",
    doi: "https://doi.org/10.5555/example.reanalysis",
    title: "Reanalysis of Acoustic Signal Attenuation: Full Joint Model",
    publication_date: "2025-08-20",
    best_oa_location: {
      pdf_url: null,
      landing_page_url: "https://doi.org/10.5555/example.reanalysis",
    },
    locations: [
      { pdf_url: null, landing_page_url: "https://doi.org/10.5555/example.reanalysis" },
      { pdf_url: "https://arxiv.org/pdf/2505.54321", landing_page_url: "http://arxiv.org/abs/2505.54321" },
    ],
    authorships: [{ author: { display_name: "J. Doe" } }],
  });
  const parsed = parseOpenAlexWorks(oaJson, "doi:10.5555/example.reanalysis", "reference");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].pdfUrl, "https://arxiv.org/pdf/2505.54321");
  assert.equal(parsed[0].arxivId, "2505.54321");
  assert.ok(
    parsed[0].htmlUrl === "https://arxiv.org/html/2505.54321" ||
      (parsed[0].alternativeUrls ?? []).includes("https://doi.org/10.5555/example.reanalysis"),
  );

  // Conflicting DOIs must NEVER merge even with identical titles.
  assert.equal(
    candidatesMatchSameWork(
      { doi: "10.1000/paper.a", arxivId: null, title: "Identical Title With Enough Characters", authors: ["A. Smith"], publishedAt: "2025" },
      { doi: "10.1000/paper.b", arxivId: null, title: "Identical Title With Enough Characters", authors: ["A. Smith"], publishedAt: "2025" },
    ),
    false,
  );
  // Fuzzy partial title mismatch must NEVER merge.
  assert.equal(
    candidatesMatchSameWork(
      { doi: "10.1000/paper.a", arxivId: null, title: "Acoustic attenuation in shallow coastal water", authors: ["A. Smith"], publishedAt: "2025" },
      { doi: null, arxivId: "2501.00001", title: "Acoustic attenuation in deep ocean trenches", authors: ["A. Smith"], publishedAt: "2025" },
    ),
    false,
  );

  // OpenAlex 429 -> arXiv exact title lookup resolves legitimate OA PDF without hitting publisher paywall.
  const crossrefCand: SearchCandidate = {
    id: "cand:cr-only",
    provider: "crossref",
    isLeadOnly: true,
    title: "Reanalysis of Acoustic Signal Attenuation",
    authors: ["J. Doe"],
    publishedAt: "2025-08",
    venueOrPublisher: "Journal of Acoustics",
    doi: "10.5555/example.reanalysis",
    arxivId: null,
    url: "https://doi.org/10.5555/example.reanalysis",
    pdfUrl: null,
    htmlUrl: "https://doi.org/10.5555/example.reanalysis",
    abstractSnippet: null,
    citedByCount: 10,
    referencedWorksCount: 20,
    workType: "journal-article",
    discoveryQuery: "acoustic attenuation",
    discoveryPurpose: "challenge",
    dedupeKey: "doi:10.5555/example.reanalysis",
  };
  const arxivXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2505.54321v2</id>
      <title>Reanalysis of Acoustic Signal Attenuation. Full Joint Model</title>
      <summary>Full joint model test.</summary>
      <published>2025-05-19T00:00:00Z</published>
      <author><name>J. Doe</name></author>
      <arxiv:doi>10.5555/example.reanalysis</arxiv:doi>
    </entry>
  </feed>`;
  const alt = await resolveCandidateAlternatives(crossrefCand, {
    fetcher: async (url) => {
      if (url.includes("api.openalex.org")) {
        throw new Error("RATE_LIMITED");
      }
      if (url.includes("export.arxiv.org")) {
        return { url, mime: "application/atom+xml", bytes: enc.encode(arxivXml) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(alt.candidate.arxivId, "2505.54321v2");
  assert.equal(alt.urlsToTry[0], "https://arxiv.org/pdf/2505.54321v2");
  assert.ok(buildCandidateUrlList(alt.candidate).includes("https://doi.org/10.5555/example.reanalysis"));
  assert.equal(alt.lookups.find((l) => l.provider === "openalex")?.status, "failed");
  assert.equal(alt.lookups.find((l) => l.provider === "arxiv")?.status, "ok");
});

// ---------------------------------------------------------------------------
// 17. Runtime open prefers resolved OA PDF, avoids shared-passageId pollution,
//     uses dynamic extraction timeout, and accounts actual model attempts
// ---------------------------------------------------------------------------

test("agent run prefers resolved OA PDF, prevents shared-passageId context pollution, uses dynamic extraction budget with verifier reserve, and counts actual model attempts", async () => {
  const input = { kind: "claim" as const, text: "Did the chamber trial measure a 3.2 dB shift?" };
  const plan = proposeResearchPlan(input, { limits: { deadlineSeconds: 180 } });
  const approval = approveResearchPlan(plan);
  const paperHtml = `<!doctype html>
  <html><head><title>Chamber Acoustic Trial</title></head><body>
    <main>
      <h2>Methods</h2>
      <p>We measured acoustic attenuation across n = 24 chambers on 2025-03-11 using sensor Meter-4 and observed a tentative 3.2 ± 0.3 dB shift. Additional calibration notes mention humidity stability during storage.</p>
    </main>
  </body></html>`;
  const arxivXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2503.11111v1</id>
      <title>Chamber Acoustic Trial Measurement Study</title>
      <summary>Acoustic trial.</summary>
      <published>2025-03-11T00:00:00Z</published>
      <author><name>K. Rao</name></author>
      <arxiv:doi>10.5555/chamber.trial</arxiv:doi>
    </entry>
  </feed>`;
  const fetchedSourceUrls: string[] = [];
  let extTimeoutSeen = 0;
  let extMaxRetriesSeen = -1;
  let step = 0;
  const blank = {
    action: "search", reason: "", query: "", purpose: "", candidateId: "", sourceId: "",
    leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "", quote: "",
    startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
  };

  const codex: CodexClient = {
    model: "mock-dyn",
    async callStructured(req) {
      if (req.prompt.includes("Extract compact T05 structured evidence JSON")) {
        extTimeoutSeen = req.timeoutMs ?? 0;
        extMaxRetriesSeen = req.maxRetries ?? -1;
        const pm = /"passageId":"(psg:[^"]+)","sourceId":"(src:[^"]+)"/.exec(req.prompt);
        assert.ok(pm);
        const supQ = "We measured acoustic attenuation across n = 24 chambers on 2025-03-11 using sensor Meter-4 and observed a tentative 3.2 ± 0.3 dB shift.";
        const ctxQ = "Additional calibration notes mention humidity stability during storage.";
        return {
          value: {
            claims: [{
              claimId: "c1",
              inputSpanText: "measure a 3.2 dB shift",
              proposition: supQ,
              scope: "24 chambers",
              time: "2025",
              metric: "dB",
              modality: "possible",
              kind: "empirical",
              attributedSpeaker: "",
            }],
            primaryProvenance: [{
              sourceId: pm[2],
              passageId: pm[1],
              quote: supQ,
              reportedRole: "original_research",
              sectionHint: "Methods",
              evidenceSummary: "Measured 24 chambers",
            }],
            observations: [],
            // Both support and context share the exact SAME passageId (repro of run_agent-0f7dcc90).
            claimLinks: [
              { claimId: "c1", sourceId: pm[2], passageId: pm[1], quote: supQ, role: "support", rationale: "Direct", caveats: [], analysisLabel: "Meter-4", methodSummary: "Trial", proposalId: "" },
              { claimId: "c1", sourceId: pm[2], passageId: pm[1], quote: ctxQ, role: "context", rationale: "Context note", caveats: [], analysisLabel: "", methodSummary: "", proposalId: "" },
            ],
            answerClauses: [{
              text: supQ,
              claimId: "c1",
              kind: "empirical",
              role: "support",
              passageIds: [pm[1]],
              modality: "possible",
            }],
            unknowns: [],
          } as never,
          // Simulate 2 actual attempts (1 retry) on extraction so modelCalls accounts for attempts.
          meta: { model: "mock-dyn", promptVersion: "v", promptSha256: "e", promptChars: req.prompt.length, outputChars: 100, elapsedMs: 5, attempts: 2, retries: 1 },
        };
      }
      if (req.prompt.includes("independent primary-source verifier")) {
        const sm = /"sourceId":"(src:[^"]+)","anchorId":"(anc:[^"]+)"/.exec(req.prompt);
        assert.ok(sm);
        return {
          value: { primaryChecks: [{ sourceId: sm[1], anchorId: sm[2], isOriginalStudy: true, reason: "Original methods" }] } as never,
          meta: { model: "mock-ver", promptVersion: "v", promptSha256: "v", promptChars: req.prompt.length, outputChars: 50, elapsedMs: 5, attempts: 1, retries: 0 },
        };
      }
      step += 1;
      if (step === 1) {
        return { value: { ...blank, action: "search", query: "chamber acoustic trial", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 2) {
        const cm = /"id":"(cand:[^"]+)"/.exec(req.prompt)!;
        return { value: { ...blank, action: "open", candidateId: cm[1], reason: "Open" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 3) {
        return { value: { ...blank, action: "seek_challenge", query: "chamber acoustic critique", purpose: "challenge", reason: "Challenge" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      return { value: { ...blank, action: "finish", reason: "Finish", answer: "Done", citations: [], gaps: [] } as never, meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    limits: { maxModelCalls: 8, maxDocuments: 2, maxSearchRequests: 3, deadlineSeconds: 180 },
    providers: ["crossref", "arxiv"],
    apiFetcher: async (url) => {
      if (url.includes("api.crossref.org/works?")) {
        return {
          url,
          mime: "application/json",
          bytes: enc.encode(JSON.stringify({
            message: {
              items: [{
                DOI: "10.5555/chamber.trial",
                title: ["Chamber Acoustic Trial Measurement Study"],
                URL: "https://doi.org/10.5555/chamber.trial",
                author: [{ given: "K.", family: "Rao" }],
                "published-online": { "date-parts": [[2025, 3, 11]] },
              }],
            },
          })),
        };
      }
      if (url.includes("export.arxiv.org")) {
        return { url, mime: "application/atom+xml", bytes: enc.encode(arxivXml) };
      }
      throw new Error(`Unexpected API URL: ${url}`);
    },
    sourceFetcher: async (url) => {
      fetchedSourceUrls.push(url);
      if (url.includes("doi.org")) {
        throw new Error("publisher blocked");
      }
      return { url, mime: "text/html", bytes: enc.encode(paperHtml) };
    },
    codexClient: codex,
    telemetryFactory: async () => ({
      traceId: "22222222222222222222222222222222",
      span() {},
      async finish() {
        return { status: "sent", traceId: "22222222222222222222222222222222", events: [] };
      },
    }),
  });

  // 1) Accessible arXiv PDF alternative fetched FIRST (did not hit failing DOI route).
  assert.equal(fetchedSourceUrls[0], "https://arxiv.org/pdf/2503.11111v1");
  // 2) Shared passageId did NOT pollute the support clause with the context anchor.
  assert.equal(res.rejectedAnswerClauses?.length, 0);
  assert.equal(res.answerClauses?.length, 1);
  assert.equal(res.answerClauses?.[0].literalFallback, false);
  // 3) Dynamic extraction timeout > 40s (bounded <= 75s) with verifier reserve intact.
  assert.ok(extTimeoutSeen > 40_000 && extTimeoutSeen <= 75_000, `Expected dynamic timeout in (40000,75000], got ${extTimeoutSeen}`);
  assert.equal(extMaxRetriesSeen, 1);
  // 4) Actual model attempts accounted: 4 planner + 2 extraction + 1 verifier = 7 (not 6!).
  assert.equal(res.scores.modelCalls, 7);
  assert.equal(res.scores.modelRetries, 1);
  assert.equal(res.t05Gate?.primaryGrounded, true);
  assert.equal(res.t05Gate?.usedLiteralFallback, false);
});
