import assert from "node:assert/strict";
import test from "node:test";
import { ingestBytesSource, createSourceAnchor } from "../src/ingestion.ts";
import { matchOrigins } from "../src/originMatch.ts";
import { approveResearchPlan, proposeResearchPlan } from "../src/research.ts";
import {
  compileEvidenceGraph,
  evaluatePrimaryPassageProposal,
  groundObservationProposal,
  isCompleteGroundedRoute,
  validateAndBuildLinkedAnswer,
  validateClauseScope,
  type PrimaryPassageRole,
} from "../src/t05Verification.ts";
import type {
  Anchor,
  EvidenceLink,
  EvidenceRoute,
  RunRecord,
  SourceRevision,
} from "../../shared/types.ts";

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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function makeAnchor(options: {
  id: string;
  sourceRevisionId: string;
  rawExcerpt: string;
  heading?: string;
  verification?: Anchor["verification"];
  access?: Anchor["access"];
}): Anchor {
  return {
    id: options.id,
    sourceRevisionId: options.sourceRevisionId,
    rawExcerpt: options.rawExcerpt,
    normalizedMatch: options.rawExcerpt.toLowerCase(),
    locator: {
      kind: "html",
      heading: options.heading ?? "Methods",
      startOffset: 0,
      endOffset: options.rawExcerpt.length,
    },
    verification: options.verification ?? "verified",
    access: options.access ?? "direct",
  };
}

function makeSource(id: string, title: string, canonicalUrl: string): SourceRevision {
  return {
    id,
    canonicalUrl,
    uploadId: null,
    title,
    publisher: null,
    publishedAt: null,
    accessedAt: null,
    contentDigest: `sha256:independent-test-${id}`,
    mediaType: "text/html",
    accessStatus: "accessible",
    rightsNote: "Synthetic offline test fixture",
  };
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
      inspectedDocuments: 3,
      searchRequests: 1,
      modelCalls: 2,
      elapsedMs: 1000,
    },
    versions: {
      plannerModel: "independent-test-planner",
      verifierModel: "independent-test-verifier",
      promptVersion: "independent-t05-test",
    },
    traceId: `trace:${runId}`,
    planId,
    gaps: [],
    snapshotVersion: 1,
  };
}

function makePlanAndApproval(question: string, planId: string) {
  const plan = proposeResearchPlan({ kind: "claim", text: question }, { planId });
  return { plan, approval: approveResearchPlan(plan) };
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

function assessPrimaryPassage(
  excerpt: string,
  options: {
    heading?: string;
    reportedRole?: PrimaryPassageRole;
    discoveryOrigin?: "search_candidate" | "followed_reference" | "unknown";
    workType?: string | null;
    verifierConfirmedOriginal?: boolean;
    citedAnchorIds?: string[];
    sourceRevisionId?: string;
    anchorSourceRevisionId?: string;
  } = {},
) {
  const heading = options.heading ?? "Methods";
  const sourceRevisionId = options.sourceRevisionId ?? "src:reef";
  const anchor = makeAnchor({
    id: "anc:reef-1",
    sourceRevisionId: options.anchorSourceRevisionId ?? sourceRevisionId,
    rawExcerpt: excerpt,
    heading,
  });
  return evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: sourceRevisionId,
      anchorId: anchor.id,
      reportedRole: options.reportedRole ?? "original_research",
      sectionHint: heading,
      evidenceSummary: "Independent T05 provenance check",
      verifierConfirmedOriginal: options.verifierConfirmedOriginal ?? true,
    },
    anchor,
    sourceRevisionId,
    contentKind: "html",
    discoveryOrigin: options.discoveryOrigin ?? "search_candidate",
    workType: options.workType === undefined ? "article" : options.workType,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: options.citedAnchorIds ?? [anchor.id],
  });
}

function checkScopeSupport(claimText: string, excerpt: string) {
  return validateClauseScope({
    claim: {
      normalizedProposition: claimText,
      modality: "asserted",
      kind: "empirical",
      time: null,
      metric: null,
    },
    anchor: makeAnchor({
      id: "anc:scope",
      sourceRevisionId: "src:scope",
      rawExcerpt: excerpt,
    }),
    role: "support",
  });
}

function makeLinkedFixture(excerpt: string) {
  const anchor = makeAnchor({
    id: "anc:fixture",
    sourceRevisionId: "src:fixture",
    rawExcerpt: excerpt,
    heading: "Results",
  });
  const claim = {
    id: "claim:fixture",
    inputSpan: { text: excerpt, startOffset: 0, endOffset: excerpt.length },
    normalizedProposition: excerpt,
    scope: "2023 plots",
    time: "2023",
    metric: null,
    modality: "asserted" as const,
    kind: "empirical" as const,
    attributedSpeaker: null,
  };
  const link: EvidenceLink = {
    id: "lnk:fixture",
    from: { kind: "source", id: "src:fixture" },
    to: { kind: "claim", id: "claim:fixture" },
    relation: "supports",
    anchorIds: [anchor.id],
    rationale: "Anchored fixture support",
    validationState: "accepted",
  };
  const route: EvidenceRoute = {
    id: "rte:fixture",
    claimId: "claim:fixture",
    side: "support",
    routeKind: "empirical",
    requiredAnchorIds: [anchor.id],
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    requiredLinkIds: [link.id],
    scopeConditions: ["2023 plots"],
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
}

function validateFixtureClause(
  fixture: ReturnType<typeof makeLinkedFixture>,
  text: string,
  overrides: {
    route?: EvidenceRoute;
    link?: EvidenceLink;
  } = {},
) {
  const route = overrides.route ?? fixture.route;
  const link = overrides.link ?? fixture.link;
  return validateAndBuildLinkedAnswer({
    proposedClauses: [
      {
        text,
        claimId: "claim:fixture",
        kind: "empirical",
        role: "support",
        anchorIds: [fixture.anchor.id],
        modality: "asserted",
      },
    ],
    anchorsById: new Map([[fixture.anchor.id, fixture.anchor]]),
    claimsById: new Map([[fixture.claim.id, fixture.claim]]),
    routes: [route],
    unknowns: [],
    linksById: new Map([[link.id, link]]),
  });
}

test("primary provenance rejects third-party attribution and accepts own-study measurements", () => {
  const rejected = [
    "In their 2018 survey, Chen et al. (2018) measured 240 coral cores using a calibrated rho-meter and reported 31.5% bleaching.",
    "Salinity across 300 water samples was measured by other researchers using a CTD-9 profiler in 2022.",
    "Chen et al. (2018) measured 240 coral cores with a calibrated rho-meter in 2018. The reef survey covers a tropical shelf.",
  ];
  for (const text of rejected) {
    const result = assessPrimaryPassage(text);
    assert.equal(result.accepted, false, text);
    assert.equal(result.classification, "unknown", text);
    assert.ok(result.reasonCodes.includes("MISSING_EMPIRICAL_ACTION"), text);
    assert.ok(result.reasonCodes.includes("THIRD_PARTY_ATTRIBUTION_ONLY"), text);
  }

  const accepted = [
    "We measured 300 water samples with a CTD-9 profiler along the 2022 shelf transect and recorded 34.2 psu mean salinity.",
    "Our team collected 96 sediment cores across the 2023 fjord transect with a vibro-corer and quantified 18.4% organic carbon.",
  ];
  for (const text of accepted) {
    const result = assessPrimaryPassage(text);
    assert.equal(result.accepted, true, text);
    assert.equal(result.classification, "primary_original", text);
    assert.deepEqual(result.reasonCodes, ["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"], text);
  }
});

test("primary provenance rejects wrong-source anchors, uncited anchors, secondary metadata, secondary roles, and verifier rejection", () => {
  const excerpt =
    "We measured 300 water samples with a CTD-9 profiler along the 2022 shelf transect and recorded 34.2 psu mean salinity.";

  const wrongSource = assessPrimaryPassage(excerpt, { anchorSourceRevisionId: "src:other-paper" });
  assert.equal(wrongSource.accepted, false);
  assert.equal(wrongSource.classification, "unknown");
  assert.ok(wrongSource.reasonCodes.includes("INVALID_OR_UNVERIFIED_ANCHOR"));

  const uncited = assessPrimaryPassage(excerpt, { citedAnchorIds: [] });
  assert.equal(uncited.accepted, false);
  assert.ok(uncited.reasonCodes.includes("PROVENANCE_ANCHOR_NOT_CITED"));

  const secondaryMetadata = assessPrimaryPassage(excerpt, { workType: "review" });
  assert.equal(secondaryMetadata.accepted, false);
  assert.equal(secondaryMetadata.classification, "secondary");
  assert.ok(secondaryMetadata.reasonCodes.includes("SECONDARY_TYPE_METADATA"));

  const secondaryRole = assessPrimaryPassage(excerpt, { reportedRole: "review" });
  assert.equal(secondaryRole.accepted, false);
  assert.equal(secondaryRole.classification, "secondary");
  assert.ok(secondaryRole.reasonCodes.includes("REPORTED_SECONDARY_ROLE"));

  const verifierRejected = assessPrimaryPassage(excerpt, { verifierConfirmedOriginal: false });
  assert.equal(verifierRejected.accepted, false);
  assert.equal(verifierRejected.classification, "unknown");
  assert.ok(verifierRejected.reasonCodes.includes("VERIFIER_REJECTED_PRIMARY"));
});

test("validateClauseScope rejects swapped numerical bindings, wrong years, and wrong units while accepting exact scope", () => {
  const excerpt = "The 2021 survey recorded 25 stations with 12 sensors.";

  const swappedCounts = checkScopeSupport("The 2021 survey recorded 12 stations with 25 sensors.", excerpt);
  assert.equal(swappedCounts.accepted, false);
  assert.equal(swappedCounts.validationState, "rejected");
  assert.ok(swappedCounts.issues.includes("NUMBER_BINDING_MISMATCH"));

  const swappedUnits = checkScopeSupport(
    "The core weighed 18 kg and spanned 2.5 cm.",
    "The core weighed 2.5 kg and spanned 18 cm.",
  );
  assert.equal(swappedUnits.accepted, false);
  assert.equal(swappedUnits.validationState, "rejected");
  assert.ok(swappedUnits.issues.includes("NUMBER_BINDING_MISMATCH"));

  const wrongYear = checkScopeSupport("The 2022 survey recorded 25 stations with 12 sensors.", excerpt);
  assert.equal(wrongYear.accepted, false);
  assert.equal(wrongYear.validationState, "rejected");
  assert.ok(wrongYear.issues.includes("YEAR_MISMATCH"));

  const wrongUnit = checkScopeSupport(
    "The lake warmed by 3 °F in 2022.",
    "The lake warmed by 3 °C in 2022.",
  );
  assert.equal(wrongUnit.accepted, false);
  assert.equal(wrongUnit.validationState, "rejected");
  assert.ok(wrongUnit.issues.includes("UNIT_MISMATCH"));

  const exact = checkScopeSupport(excerpt, excerpt);
  assert.equal(exact.accepted, true);
  assert.equal(exact.validationState, "accepted");
  assert.deepEqual(exact.issues, []);

  const exactUnits = checkScopeSupport(
    "The core weighed 2.5 kg and spanned 18 cm.",
    "The core weighed 2.5 kg and spanned 18 cm.",
  );
  assert.equal(exactUnits.accepted, true);
  assert.deepEqual(exactUnits.issues, []);
});

test("validateAndBuildLinkedAnswer rejects swapped bindings and unsupported causal upgrades while accepting exact spans", () => {
  const swappedFixture = makeLinkedFixture(
    "We applied 40 kg of fertilizer to 14 plots in the 2023 trial and recorded a 12% yield increase.",
  );

  const valid = validateFixtureClause(swappedFixture, swappedFixture.anchor.rawExcerpt);
  assert.equal(valid.usedLiteralFallback, false);
  assert.equal(valid.rejectedClauses.length, 0);
  assert.equal(valid.validatedClauses.length, 1);
  assert.equal(valid.validatedClauses[0].literalFallback, false);
  assert.deepEqual(valid.validatedClauses[0].routeIds, [swappedFixture.route.id]);

  const swapped = validateFixtureClause(
    swappedFixture,
    "We applied 14 kg of fertilizer to 40 plots in the 2023 trial and recorded a 12% yield increase.",
  );
  assert.equal(swapped.usedLiteralFallback, true);
  assert.ok(swapped.rejectedClauses[0]?.reasonCodes.includes("NUMBER_BINDING_MISMATCH"));
  assert.equal(swapped.validatedClauses.every((clause) => clause.literalFallback), true);
  assert.match(swapped.validatedClauses[0].text, /unverified literal fallback/i);

  const provisional = validateFixtureClause(swappedFixture, swappedFixture.anchor.rawExcerpt, {
    link: { ...swappedFixture.link, validationState: "provisional" },
  });
  assert.equal(provisional.usedLiteralFallback, true);
  assert.ok(provisional.rejectedClauses[0]?.reasonCodes.includes("NO_MATCHING_ROUTE"));

  const ungroundedRoute = validateFixtureClause(swappedFixture, swappedFixture.anchor.rawExcerpt, {
    route: {
      ...swappedFixture.route,
      grounding: { ...swappedFixture.route.grounding, status: "missing_leaf" },
    },
  });
  assert.equal(ungroundedRoute.usedLiteralFallback, true);
  assert.ok(ungroundedRoute.rejectedClauses[0]?.reasonCodes.includes("NO_MATCHING_ROUTE"));

  const causalFixture = makeLinkedFixture(
    "The fertilizer increased crop yields by 14% in the 2023 plots.",
  );
  const causalValid = validateFixtureClause(causalFixture, causalFixture.anchor.rawExcerpt);
  assert.equal(causalValid.usedLiteralFallback, false);
  assert.equal(causalValid.validatedClauses.length, 1);

  const causal = validateFixtureClause(
    causalFixture,
    "The fertilizer caused crop yields to rise by 14% in the 2023 plots.",
  );
  assert.equal(causal.usedLiteralFallback, true);
  assert.ok(causal.rejectedClauses[0]?.reasonCodes.includes("UNSUPPORTED_QUALIFIER"));
  assert.match(causal.rejectedClauses[0].reason, /causal qualifier/i);
});

test("groundObservationProposal rejects wrong-source anchors and strips ungrounded observation fields", () => {
  const anchorA = makeAnchor({
    id: "anc:glacier-a",
    sourceRevisionId: "src:glacier-a",
    rawExcerpt:
      "Dataset GL-207 from 10.8800/glacier.2020 recorded 140 ice cores across 12 sites on 2020-05-18 using a CryoProbe-3.",
  });
  const anchorB = makeAnchor({
    id: "anc:glacier-b",
    sourceRevisionId: "src:glacier-b",
    rawExcerpt:
      "We reuse dataset GL-207 from 10.8800/glacier.2020 on 2020-05-18 for 140 ice cores across 12 sites using a CryoProbe-3.",
  });
  const anchorsById = new Map([
    [anchorA.id, anchorA],
    [anchorB.id, anchorB],
  ]);
  const sourcesById = new Map([
    ["src:glacier-a", makeSource("src:glacier-a", "Glacier Survey A", "https://example.org/glacier-a")],
    ["src:glacier-b", makeSource("src:glacier-b", "Glacier Reanalysis B", "https://example.org/glacier-b")],
  ]);

  const wrongSourceAnchor = groundObservationProposal({
    raw: {
      proposalId: "prop:wrong-source",
      sourceRevisionId: "src:glacier-a",
      anchorIds: [anchorB.id],
      instrument: "CryoProbe-3",
    },
    anchorsById,
    sourcesById,
  });
  assert.equal(wrongSourceAnchor, null);

  const stripped = groundObservationProposal({
    raw: {
      proposalId: "prop:strip",
      sourceRevisionId: "src:glacier-a",
      anchorIds: [anchorA.id],
      instrument: "CryoProbe-3",
      eventId: "GL-888",
      eventDate: "2020-05-18",
      sample: "999 ice cores",
      programId: "GL-207",
      reuseOfSourceRevisionId: "src:glacier-a",
      sourceLabel: "10.8800/glacier.2020",
    },
    anchorsById,
    sourcesById,
  });
  assert.ok(stripped);
  assert.equal(stripped.proposal.instrument, "CryoProbe-3");
  assert.equal(stripped.proposal.eventDate, "2020-05-18");
  assert.equal(stripped.proposal.programId, "GL-207");
  assert.equal(stripped.proposal.eventId, undefined);
  assert.equal(stripped.proposal.sample, undefined);
  assert.equal(stripped.proposal.reuseOfSourceRevisionId, undefined);
  assert.equal(stripped.proposal.sourceLabel, undefined);
  assert.ok(stripped.strippedFields.includes("eventId"));
  assert.ok(stripped.strippedFields.includes("sample"));
  assert.ok(stripped.strippedFields.includes("reuseOfSourceRevisionId"));

  const groundedReuse = groundObservationProposal({
    raw: {
      proposalId: "prop:reuse",
      sourceRevisionId: "src:glacier-b",
      anchorIds: [anchorB.id],
      instrument: "CryoProbe-3",
      eventId: "GL-207",
      eventDate: "2020-05-18",
      sample: "140 ice cores",
      reuseOfSourceRevisionId: "src:glacier-a",
      sourceLabel: "10.8800/glacier.2020",
      reuseQuote: "reuse dataset GL-207 from 10.8800/glacier.2020",
    },
    anchorsById,
    sourcesById,
  });
  assert.ok(groundedReuse);
  assert.deepEqual(groundedReuse.strippedFields, []);
  assert.deepEqual(groundedReuse.proposal, {
    sourceRevisionId: "src:glacier-b",
    anchorIds: [anchorB.id],
    instrument: "CryoProbe-3",
    eventId: "GL-207",
    eventDate: "2020-05-18",
    sample: "140 ice cores",
    reuseOfSourceRevisionId: "src:glacier-a",
    reuseQuote: "reuse dataset GL-207 from 10.8800/glacier.2020",
    sourceLabel: "10.8800/glacier.2020",
  });
});

function makeGlacierOriginFixture() {
  const anchors: Anchor[] = [
    makeAnchor({
      id: "anc:glacier-a",
      sourceRevisionId: "src:glacier-a",
      rawExcerpt:
        "Dataset GL-207 from 10.8800/glacier.2020 contains 180 treatment samples and 180 control samples collected on 2020-05-18 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-b",
      sourceRevisionId: "src:glacier-b",
      rawExcerpt:
        "We reuse dataset GL-207 from 10.8800/glacier.2020 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-c",
      sourceRevisionId: "src:glacier-c",
      rawExcerpt:
        "Dataset GL-909 from 10.8800/glacier-c.2022 contains 55 ice cores collected on 2022-09-03 using a CryoProbe-4.",
    }),
    makeAnchor({
      id: "anc:glacier-e",
      sourceRevisionId: "src:glacier-e",
      rawExcerpt: "We reuse dataset GL-208 from 10.8800/glacier.2020 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-f",
      sourceRevisionId: "src:glacier-f",
      rawExcerpt: "We reuse dataset GL-207 from 10.8800/other.2019 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-p1",
      sourceRevisionId: "src:glacier-p1",
      rawExcerpt:
        "We reuse only the control samples from 10.8800/glacier.2020 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-p2",
      sourceRevisionId: "src:glacier-p2",
      rawExcerpt:
        "We reuse the measurements from 10.8800/glacier.2020 and collect 60 new samples using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-p3",
      sourceRevisionId: "src:glacier-p3",
      rawExcerpt:
        "We reuse only part of the data from 10.8800/glacier.2020 using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-p4",
      sourceRevisionId: "src:glacier-p4",
      rawExcerpt:
        "We reuse the data from 10.8800/glacier.2020 for one of the two arms using a CryoProbe-3.",
    }),
    makeAnchor({
      id: "anc:glacier-p5",
      sourceRevisionId: "src:glacier-p5",
      rawExcerpt:
        "Dataset GL-207 from 10.8800/glacier.2020 was reused with a CryoProbe-3 for the control samples only.",
    }),
    makeAnchor({
      id: "anc:glacier-p6",
      sourceRevisionId: "src:glacier-p6",
      rawExcerpt:
        "We use the control arm measurements from 10.8800/glacier.2020 with a CryoProbe-3.",
    }),
  ];

  const original = {
    sourceRevisionId: "src:glacier-a",
    anchorIds: ["anc:glacier-a"],
    instrument: "CryoProbe-3",
    eventId: "GL-207",
    eventDate: "2020-05-18",
  };
  const fullReuse = {
    sourceRevisionId: "src:glacier-b",
    anchorIds: ["anc:glacier-b"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse dataset GL-207 from 10.8800/glacier.2020",
  };
  const distinctEvent = {
    sourceRevisionId: "src:glacier-c",
    anchorIds: ["anc:glacier-c"],
    instrument: "CryoProbe-4",
    eventId: "GL-909",
    eventDate: "2022-09-03",
  };
  const wrongEvent = {
    sourceRevisionId: "src:glacier-e",
    anchorIds: ["anc:glacier-e"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse dataset GL-208 from 10.8800/glacier.2020",
  };
  const wrongSource = {
    sourceRevisionId: "src:glacier-f",
    anchorIds: ["anc:glacier-f"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/other.2019",
    reuseQuote: "reuse dataset GL-207 from 10.8800/other.2019",
  };
  const wrongRevisionPointer = {
    sourceRevisionId: "src:glacier-b",
    anchorIds: ["anc:glacier-b"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-c",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse dataset GL-207 from 10.8800/glacier.2020",
  };
  const partialControlPrefix = {
    sourceRevisionId: "src:glacier-p1",
    anchorIds: ["anc:glacier-p1"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse only the control samples from 10.8800/glacier.2020",
  };
  const partialNewSamples = {
    sourceRevisionId: "src:glacier-p2",
    anchorIds: ["anc:glacier-p2"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse the measurements from 10.8800/glacier.2020",
  };
  const partialOnlyPart = {
    sourceRevisionId: "src:glacier-p3",
    anchorIds: ["anc:glacier-p3"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse only part of the data from 10.8800/glacier.2020",
  };
  const partialOneArm = {
    sourceRevisionId: "src:glacier-p4",
    anchorIds: ["anc:glacier-p4"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "reuse the data from 10.8800/glacier.2020",
  };
  const partialSuffixOnly = {
    sourceRevisionId: "src:glacier-p5",
    anchorIds: ["anc:glacier-p5"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "Dataset GL-207 from 10.8800/glacier.2020 was reused",
  };
  const partialArmMeasurements = {
    sourceRevisionId: "src:glacier-p6",
    anchorIds: ["anc:glacier-p6"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
    reuseQuote: "use the control arm measurements from 10.8800/glacier.2020",
  };
  const partialMissingQuote = {
    sourceRevisionId: "src:glacier-b",
    anchorIds: ["anc:glacier-b"],
    instrument: "CryoProbe-3",
    reuseOfSourceRevisionId: "src:glacier-a",
    sourceLabel: "10.8800/glacier.2020",
  };

  return {
    anchors,
    original,
    fullReuse,
    distinctEvent,
    wrongEvent,
    wrongSource,
    wrongRevisionPointer,
    partialControlPrefix,
    partialNewSamples,
    partialOnlyPart,
    partialOneArm,
    partialSuffixOnly,
    partialArmMeasurements,
    partialMissingQuote,
  };
}

test("matchOrigins rejects wrong event IDs, wrong source IDs, and conservative partial phrasings while accepting full reuse and distinct events", () => {
  const fixture = makeGlacierOriginFixture();
  const {
    anchors,
    original,
    fullReuse,
    distinctEvent,
    wrongEvent,
    wrongSource,
    wrongRevisionPointer,
    partialControlPrefix,
    partialOnlyPart,
    partialArmMeasurements,
    partialMissingQuote,
  } = fixture;

  for (const [left, right] of [
    [original, fullReuse],
    [fullReuse, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "shared");
    assert.deepEqual(match.anchorIds, ["anc:glacier-a", "anc:glacier-b"]);
    assert.match(match.reason, /explicitly reuses src:glacier-a/i);
  }

  for (const [left, right] of [
    [original, distinctEvent],
    [distinctEvent, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "distinct");
    assert.match(match.reason, /GL-207/);
    assert.match(match.reason, /GL-909/);
  }

  for (const [left, right] of [
    [original, wrongEvent],
    [wrongEvent, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "unknown");
    assert.match(match.reason, /GL-208/);
    assert.match(match.reason, /conflicts with cited dataset identity GL-207/i);
  }

  for (const [left, right] of [
    [original, wrongSource],
    [wrongSource, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "unknown");
    assert.match(match.reason, /sourceLabel is not independently validated/i);
  }

  for (const [left, right] of [
    [original, wrongRevisionPointer],
    [wrongRevisionPointer, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "unknown");
    assert.match(match.reason, /reuseOfSourceRevisionId does not match the cited source revision/i);
  }

  for (const proposal of [
    partialControlPrefix,
    partialOnlyPart,
    partialArmMeasurements,
  ]) {
    const forward = matchOrigins(original, proposal, anchors);
    const reverse = matchOrigins(proposal, original, anchors);
    assert.equal(forward.status, "unknown");
    assert.equal(reverse.status, "unknown");
    assert.match(forward.reason, /does not make an affirmative grounded observation\/data reuse claim/i);
  }

  for (const [left, right] of [
    [original, partialMissingQuote],
    [partialMissingQuote, original],
  ] as const) {
    const match = matchOrigins(left, right, anchors);
    assert.equal(match.status, "unknown");
    assert.match(match.reason, /reuseQuote is missing/i);
  }
});

test("matchOrigins keeps partial-dataset reuse unknown instead of full shared", () => {
  const fixture = makeGlacierOriginFixture();
  const { anchors, original, partialNewSamples, partialOneArm, partialSuffixOnly } = fixture;
  const statuses = [
    matchOrigins(original, partialSuffixOnly, anchors).status,
    matchOrigins(original, partialNewSamples, anchors).status,
    matchOrigins(original, partialOneArm, anchors).status,
  ];
  assert.deepEqual(statuses, ["unknown", "unknown", "unknown"]);
});

test("validateClauseScope rejects an order-aligned causal upgrade", () => {
  const upgraded = checkScopeSupport(
    "The fertilizer caused crop yields to rise by 14% in the 2023 plots.",
    "The fertilizer increased crop yields by 14% in the 2023 plots.",
  );
  assert.equal(upgraded.accepted, false);

  const correlationToCausation = checkScopeSupport(
    "Higher canopy cover caused lower soil temperature across 40 plots.",
    "Higher canopy cover correlated with lower soil temperature across 40 plots.",
  );
  assert.equal(correlationToCausation.accepted, false);
});

test("compileEvidenceGraph compiles no accepted support route for a causal upgrade claim", async () => {
  const excerpt = "The fertilizer increased crop yields by 14% in the 2023 plots.";
  const doc = await ingestHtmlAnchor(
    "https://example.org/fertilizer-plots",
    "Fertilizer Plots",
    "Results",
    excerpt,
  );
  const question = "Did the fertilizer increase crop yields in the 2023 plots?";
  const planId = "plan:t05-independent-causal";
  const { plan, approval } = makePlanAndApproval(question, planId);
  const compiled = await compileEvidenceGraph({
    run: makeRun(question, "run:t05-independent-causal", planId),
    plan,
    approval,
    sources: [doc.record.source],
    anchors: [doc.anchor],
    claims: [
      {
        claimId: "claim:causal",
        inputSpanText: question,
        proposition: "The fertilizer caused crop yields to rise by 14% in the 2023 plots.",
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
        claimId: "claim:causal",
        sourceId: doc.record.source.id,
        anchorId: doc.anchor.id,
        role: "support",
        rationale: "Support link for causal upgrade",
      },
    ],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });
  assert.deepEqual(
    {
      accepted: compiled.scopeChecks[0]?.check.accepted,
      supportRouteCount: compiled.snapshot?.routes.length ?? -1,
    },
    { accepted: false, supportRouteCount: 0 },
  );
});

test("compileEvidenceGraph binds shared reuse, a distinct challenge route, and linked answer clauses end to end", async () => {
  const question = "How do glacier ice-core surveys compare?";
  const excerptA =
    "Dataset GL-207 from 10.8800/glacier.2020 recorded 140 ice cores across 12 sites on 2020-05-18 using a CryoProbe-3.";
  const excerptB =
    "We reuse dataset GL-207 from 10.8800/glacier.2020 on 2020-05-18 for 140 ice cores across 12 sites using a CryoProbe-3.";
  const excerptC =
    "Dataset GL-909 from 10.8800/glacier-c.2022 recorded 55 ice cores across 8 sites on 2022-09-03 using a CryoProbe-4.";
  const docA = await ingestHtmlAnchor(
    "https://example.org/glacier-a",
    "Glacier Survey A",
    "Methods",
    excerptA,
  );
  const docB = await ingestHtmlAnchor(
    "https://example.org/glacier-b",
    "Glacier Reanalysis B",
    "Methods",
    excerptB,
  );
  const docC = await ingestHtmlAnchor(
    "https://example.org/glacier-c",
    "Glacier Survey C",
    "Methods",
    excerptC,
  );

  const planId = "plan:t05-independent-e2e";
  const { plan, approval } = makePlanAndApproval(question, planId);
  const compiled = await compileEvidenceGraph({
    run: makeRun(question, "run:t05-independent-e2e", planId),
    plan,
    approval,
    sources: [docA.record.source, docB.record.source, docC.record.source],
    anchors: [docA.anchor, docB.anchor, docC.anchor],
    claims: [
      {
        claimId: "claim:glacier",
        inputSpanText: question,
        proposition: "Dataset GL-207 recorded 140 ice cores across 12 sites using a CryoProbe-3.",
        scope: "Glacier surveys",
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
        instrument: "CryoProbe-3",
        eventId: "GL-207",
        eventDate: "2020-05-18",
        sample: "140 ice cores",
      },
      {
        proposalId: "prop:b",
        sourceRevisionId: docB.record.source.id,
        anchorIds: [docB.anchor.id],
        instrument: "CryoProbe-3",
        eventId: "GL-207",
        eventDate: "2020-05-18",
        sample: "140 ice cores",
        reuseOfSourceRevisionId: docA.record.source.id,
        sourceLabel: "10.8800/glacier.2020",
        reuseQuote: "reuse dataset GL-207 from 10.8800/glacier.2020",
      },
      {
        proposalId: "prop:c",
        sourceRevisionId: docC.record.source.id,
        anchorIds: [docC.anchor.id],
        instrument: "CryoProbe-4",
        eventId: "GL-909",
        eventDate: "2022-09-03",
        sample: "55 ice cores",
      },
    ],
    linkProposals: [
      {
        claimId: "claim:glacier",
        sourceId: docA.record.source.id,
        anchorId: docA.anchor.id,
        role: "support",
        rationale: "A reports 140 cores",
        proposalId: "prop:a",
      },
      {
        claimId: "claim:glacier",
        sourceId: docC.record.source.id,
        anchorId: docC.anchor.id,
        role: "challenge",
        rationale: "C reports 55 cores with another probe",
        proposalId: "prop:c",
      },
    ],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });

  assert.equal(
    compiled.validation.ok,
    true,
    compiled.validation.ok ? "" : JSON.stringify(compiled.validation.errors),
  );
  assert.ok(compiled.snapshot);
  const snapshot = compiled.snapshot;
  assert.equal(compiled.originMatcherAvailable, true);

  const pairAB = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:a" && match.rightProposalId === "prop:b",
  );
  const pairAC = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:a" && match.rightProposalId === "prop:c",
  );
  const pairBC = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:b" && match.rightProposalId === "prop:c",
  );
  assert.equal(pairAB?.result.status, "shared");
  assert.deepEqual(pairAB?.result.anchorIds, [docA.anchor.id, docB.anchor.id].sort());
  assert.equal(pairAC?.result.status, "distinct");
  assert.equal(pairBC?.result.status, "distinct");

  assert.equal(compiled.scopeChecks.length, 2);
  assert.equal(compiled.scopeChecks.every((check) => check.check.accepted), true);

  const supportRoute = snapshot.routes.find((route) => route.side === "support");
  const challengeRoute = snapshot.routes.find((route) => route.side === "challenge");
  assert.ok(supportRoute);
  assert.ok(challengeRoute);
  assert.equal(supportRoute.routeKind, "empirical");
  assert.equal(challengeRoute.routeKind, "empirical");
  assert.deepEqual(supportRoute.requiredAnchorIds, [docA.anchor.id]);
  assert.deepEqual(challengeRoute.requiredAnchorIds, [docC.anchor.id]);

  const anchorsById = new Map(snapshot.anchors.map((anchor) => [anchor.id, anchor]));
  const claimsById = new Map(snapshot.claims.map((claim) => [claim.id, claim]));
  const linksById = new Map(snapshot.links.map((link) => [link.id, link]));
  const observationsById = new Map(snapshot.observations.map((observation) => [observation.id, observation]));
  const analysesById = new Map(snapshot.analyses.map((analysis) => [analysis.id, analysis]));

  assert.equal(
    isCompleteGroundedRoute({
      route: supportRoute,
      anchorsById,
      linksById,
      observationsById,
      analysesById,
    }),
    true,
  );
  assert.equal(
    isCompleteGroundedRoute({
      route: challengeRoute,
      anchorsById,
      linksById,
      observationsById,
      analysesById,
    }),
    true,
  );

  const baseline = snapshot.scenarios[0];
  assert.equal(baseline.clauseChanges[0].status, "disputed");
  assert.deepEqual(baseline.clauseChanges[0].survivingSupportRouteIds, [supportRoute.id]);
  assert.deepEqual(baseline.clauseChanges[0].survivingChallengeRouteIds, [challengeRoute.id]);
  assert.equal(baseline.clauseChanges[0].requiresReanalysis, false);

  assert.equal(compiled.independentOrigins?.independentObservationCount, 2);
  const sharedObservations = snapshot.observations.filter(
    (observation) => observation.independenceStatus === "shared",
  );
  assert.equal(sharedObservations.length, 2);
  const sharedRoot = sharedObservations.find(
    (observation) => observation.reusedFromObservationId === null,
  );
  const sharedCopy = sharedObservations.find(
    (observation) => observation.reusedFromObservationId !== null,
  );
  assert.ok(sharedRoot);
  assert.ok(sharedCopy);
  assert.equal(sharedCopy.reusedFromObservationId, sharedRoot.id);
  const independentObservation = snapshot.observations.find(
    (observation) => observation.instrument === "CryoProbe-4",
  );
  assert.ok(independentObservation);
  assert.equal(independentObservation.independenceStatus, "confirmed_independent");
  assert.equal(independentObservation.reusedFromObservationId, null);

  assert.ok(
    snapshot.links.some(
      (link) => link.relation === "copies" && link.validationState === "accepted",
    ),
  );

  assert.equal(compiled.comparison.length, 2);
  const supportRow = compiled.comparison.find((row) => row.role === "support");
  const challengeRow = compiled.comparison.find((row) => row.role === "challenge");
  assert.ok(supportRow);
  assert.ok(challengeRow);
  assert.equal(supportRow.originStatus, "shared");
  assert.equal(supportRow.scopeMatch, "accepted");
  assert.equal(challengeRow.originStatus, "confirmed_independent");
  assert.equal(challengeRow.scopeMatch, "accepted");

  type ClauseInput = Parameters<typeof validateAndBuildLinkedAnswer>[0]["proposedClauses"][number];
  const evaluateClause = (clause: ClauseInput) =>
    validateAndBuildLinkedAnswer({
      proposedClauses: [clause],
      anchorsById,
      claimsById,
      routes: snapshot.routes,
      unknowns: compiled.unknowns,
      linksById,
      observationsById,
      analysesById,
    });

  const validSupport = evaluateClause({
    text: excerptA,
    claimId: "claim:glacier",
    kind: "empirical",
    role: "support",
    anchorIds: [docA.anchor.id],
    modality: "asserted",
  });
  assert.equal(validSupport.usedLiteralFallback, false);
  assert.equal(validSupport.rejectedClauses.length, 0);
  assert.equal(validSupport.validatedClauses.length, 1);
  assert.equal(validSupport.validatedClauses[0].literalFallback, false);
  assert.deepEqual(validSupport.validatedClauses[0].routeIds, [supportRoute.id]);
  assert.deepEqual(validSupport.validatedClauses[0].anchorIds, [docA.anchor.id]);

  const validChallenge = evaluateClause({
    text: excerptC,
    claimId: "claim:glacier",
    kind: "empirical",
    role: "challenge",
    anchorIds: [docC.anchor.id],
    modality: "asserted",
  });
  assert.equal(validChallenge.usedLiteralFallback, false);
  assert.equal(validChallenge.rejectedClauses.length, 0);
  assert.equal(validChallenge.validatedClauses.length, 1);
  assert.equal(validChallenge.validatedClauses[0].role, "challenge");
  assert.deepEqual(validChallenge.validatedClauses[0].routeIds, [challengeRoute.id]);

  const wrongAnchorForSupport = evaluateClause({
    text: excerptA,
    claimId: "claim:glacier",
    kind: "empirical",
    role: "support",
    anchorIds: [docC.anchor.id],
    modality: "asserted",
  });
  assert.equal(wrongAnchorForSupport.usedLiteralFallback, true);
  assert.ok(wrongAnchorForSupport.rejectedClauses[0]?.reasonCodes.includes("NO_MATCHING_ROUTE"));
  assert.equal(
    wrongAnchorForSupport.validatedClauses.every((clause) => clause.literalFallback),
    true,
  );

  const wrongRole = evaluateClause({
    text: excerptA,
    claimId: "claim:glacier",
    kind: "empirical",
    role: "challenge",
    anchorIds: [docA.anchor.id],
    modality: "asserted",
  });
  assert.equal(wrongRole.usedLiteralFallback, true);
  assert.ok(wrongRole.rejectedClauses[0]?.reasonCodes.includes("NO_MATCHING_ROUTE"));

  const swappedNumbers = evaluateClause({
    text: "Dataset GL-207 recorded 12 ice cores across 140 sites on 2020-05-18 using a CryoProbe-3.",
    claimId: "claim:glacier",
    kind: "empirical",
    role: "support",
    anchorIds: [docA.anchor.id],
    modality: "asserted",
  });
  assert.equal(swappedNumbers.usedLiteralFallback, true);
  assert.ok(swappedNumbers.rejectedClauses[0]?.reasonCodes.includes("NUMBER_BINDING_MISMATCH"));

  const missingClaim = evaluateClause({
    text: excerptA,
    claimId: "claim:absent",
    kind: "empirical",
    role: "support",
    anchorIds: [docA.anchor.id],
    modality: "asserted",
  });
  assert.ok(missingClaim.rejectedClauses[0]?.reasonCodes.includes("MISSING_CLAIM"));
});

test("compileEvidenceGraph keeps wrong-event and wrong-source reuse observations unknown with explicit gaps and rejects wrong-source links", async () => {
  const question = "Do these glacier surveys measure the same dataset?";
  const excerptA =
    "Dataset GL-207 from 10.8800/glacier.2020 recorded 140 ice cores across 12 sites on 2020-05-18 using a CryoProbe-3.";
  const docA = await ingestHtmlAnchor(
    "https://example.org/glacier-a-wrong-ids",
    "Glacier Survey A",
    "Methods",
    excerptA,
  );
  const docE = await ingestHtmlAnchor(
    "https://example.org/glacier-e",
    "Glacier Wrong Event E",
    "Methods",
    "We reuse dataset GL-208 from 10.8800/glacier.2020 using a CryoProbe-3.",
  );
  const docF = await ingestHtmlAnchor(
    "https://example.org/glacier-f",
    "Glacier Wrong Source F",
    "Methods",
    "We reuse dataset GL-207 from 10.8800/other.2019 using a CryoProbe-3.",
  );

  const planId = "plan:t05-independent-wrong-ids";
  const { plan, approval } = makePlanAndApproval(question, planId);
  const compiled = await compileEvidenceGraph({
    run: makeRun(question, "run:t05-independent-wrong-ids", planId),
    plan,
    approval,
    sources: [docA.record.source, docE.record.source, docF.record.source],
    anchors: [docA.anchor, docE.anchor, docF.anchor],
    claims: [
      {
        claimId: "claim:glacier",
        inputSpanText: question,
        proposition: "Dataset GL-207 recorded 140 ice cores using a CryoProbe-3.",
        scope: "Glacier surveys",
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
        instrument: "CryoProbe-3",
        eventId: "GL-207",
        eventDate: "2020-05-18",
      },
      {
        proposalId: "prop:e",
        sourceRevisionId: docE.record.source.id,
        anchorIds: [docE.anchor.id],
        instrument: "CryoProbe-3",
        reuseOfSourceRevisionId: docA.record.source.id,
        sourceLabel: "10.8800/glacier.2020",
        reuseQuote: "reuse dataset GL-208 from 10.8800/glacier.2020",
      },
      {
        proposalId: "prop:f",
        sourceRevisionId: docF.record.source.id,
        anchorIds: [docF.anchor.id],
        instrument: "CryoProbe-3",
        reuseOfSourceRevisionId: docA.record.source.id,
        sourceLabel: "10.8800/other.2019",
        reuseQuote: "reuse dataset GL-207 from 10.8800/other.2019",
      },
    ],
    linkProposals: [
      {
        claimId: "claim:glacier",
        sourceId: docA.record.source.id,
        anchorId: docA.anchor.id,
        role: "support",
        rationale: "Original survey reports 140 cores",
        proposalId: "prop:a",
      },
      {
        claimId: "claim:glacier",
        sourceId: docE.record.source.id,
        anchorId: docA.anchor.id,
        role: "support",
        rationale: "Wrong-source anchor binding should not compile",
        proposalId: "prop:e",
      },
    ],
    factTraces: [],
    events: [],
    originMatcher: matchOrigins,
  });

  assert.equal(
    compiled.validation.ok,
    true,
    compiled.validation.ok ? "" : JSON.stringify(compiled.validation.errors),
  );
  assert.ok(compiled.snapshot);
  const snapshot = compiled.snapshot;

  const pairAE = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:a" && match.rightProposalId === "prop:e",
  );
  const pairAF = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:a" && match.rightProposalId === "prop:f",
  );
  const pairEF = compiled.originMatches.find(
    (match) => match.leftProposalId === "prop:e" && match.rightProposalId === "prop:f",
  );
  assert.equal(pairAE?.result.status, "unknown");
  assert.match(pairAE?.result.reason ?? "", /GL-208/);
  assert.match(pairAE?.result.reason ?? "", /GL-207/);
  assert.equal(pairAF?.result.status, "unknown");
  assert.match(pairAF?.result.reason ?? "", /not independently validated/i);
  assert.equal(pairEF?.result.status, "unknown");

  assert.equal(snapshot.links.some((link) => link.relation === "copies"), false);
  assert.equal(
    snapshot.observations.every((observation) => observation.independenceStatus === "unknown"),
    true,
  );
  assert.ok(
    compiled.unknowns.some(
      (item) => item.kind === "unresolved_origin" && /GL-208/.test(item.description),
    ),
  );
  assert.ok(
    compiled.unknowns.some(
      (item) => item.kind === "unresolved_origin" && /not independently validated/i.test(item.description),
    ),
  );

  assert.equal(compiled.scopeChecks.length, 1);
  assert.equal(compiled.scopeChecks[0].check.accepted, true);
  assert.equal(snapshot.routes.length, 1);
  assert.equal(snapshot.routes[0].side, "support");
  assert.equal(snapshot.analyses.length, 1);
  assert.equal(
    snapshot.links.some(
      (link) => link.from.kind === "source" && link.from.id === docE.record.source.id,
    ),
    false,
  );
});
