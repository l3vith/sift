import assert from "node:assert/strict";
import test from "node:test";
import type { Anchor, Claim, EvidenceLink, EvidenceRoute } from "../../shared/types.ts";
import { validateAndBuildLinkedAnswer, validateClauseScope } from "../src/t05Verification.ts";

const excerpt =
  "On the WMT 2014 English-to-German translation task, the big transformer model (Transformer (big) in Table 2) outperforms the best previously reported models (including ensembles) by more than 2 . 0 BLEU, establishing a new state-of-the-art BLEU score of 28 . 4 .";

function check(proposition: string, evidence = excerpt) {
  const anchor: Anchor = {
    id: "anc:verification-quality",
    sourceRevisionId: "src:verification-quality",
    rawExcerpt: evidence,
    normalizedMatch: evidence.toLowerCase(),
    locator: { kind: "pdf", page: 8 },
    verification: "verified",
    access: "direct",
  };
  return validateClauseScope({
    claim: {
      normalizedProposition: proposition,
      modality: "asserted",
      kind: "empirical",
      time: "2014",
      metric: "28.4 BLEU",
    },
    anchor,
    role: "support",
  });
}

test("scope verification accepts a reported result with a clear empirical action and PDF-spaced decimals", () => {
  const result = check("The big transformer model establishes a new state-of-the-art BLEU score of 28.4.");
  assert.equal(result.validationState, "accepted", JSON.stringify(result.issues));
});

test("decimal normalization preserves exact numeric binding and attribution-only rejection", () => {
  const wrongValue = check(
    "On the WMT 2014 English-to-German translation task, the big transformer model (Transformer (big) in Table 2) outperforms the best previously reported models (including ensembles) by more than 2.0 BLEU, establishing a new state-of-the-art BLEU score of 28.5.",
  );
  assert.notEqual(wrongValue.validationState, "accepted");
  assert.ok(wrongValue.issues.includes("NUMBER_BINDING_MISMATCH"));

  const droppedSameValueBound = check(
    "The model achieved a score of 28.4 BLEU.",
    "The model achieved more than 28 . 4 BLEU.",
  );
  assert.ok(droppedSameValueBound.issues.includes("QUALIFIER_DROPPED"));

  const attributionOnly = check(
    "On the WMT 2014 English-to-German translation task, Vaswani reported a score of 28.4 BLEU.",
    "On the WMT 2014 English-to-German translation task, Vaswani reported a score of 28 . 4 BLEU.",
  );
  assert.notEqual(attributionOnly.validationState, "accepted");
  assert.ok(attributionOnly.issues.includes("ATTRIBUTION_NOT_EMPIRICAL"));

  const crossSentence = check(
    "The transformer model scored 28.4.",
    "The transformer model was evaluated. The score was 28 . 4.",
  );
  assert.notEqual(crossSentence.validationState, "accepted");
});

test("scope verification rejects year-shaped cohort counts and neighboring subjects", () => {
  const cohortSwap = check(
    "The first cohort included 2010 participants.",
    "The first cohort included 1980 participants, the second cohort included 2010 participants.",
  );
  assert.notEqual(cohortSwap.validationState, "accepted");
  assert.ok(cohortSwap.issues.includes("NUMBER_BINDING_MISMATCH"));

  const modelSwap = check(
    "Model Alpha achieved 22 points.",
    "Model Alpha achieved 14 points, Model Beta achieved 22 points.",
  );
  assert.notEqual(modelSwap.validationState, "accepted");
  assert.ok(modelSwap.issues.includes("NUMBER_BINDING_MISMATCH"));

  const ambiguousDecimal = check(
    "The model recorded 28.4 observations.",
    "The model recorded 28 . 4 observations were excluded.",
  );
  assert.notEqual(ambiguousDecimal.validationState, "accepted");
  assert.ok(ambiguousDecimal.issues.includes("NUMBER_BINDING_MISMATCH"));
});

test("scope verification binds a top-5 metric to its introductory ensemble and keeps adjacent-sentence subject unknown", () => {
  const resnet =
    "With an ensemble of three residual and one Inception-v4, we achieve 3.08% top-5 error on the test set of the ImageNet classification (CLS) challenge.";
  const supported = check(
    "An ensemble of three residual and one Inception-v4 achieved 3.08% top-5 error on the test set.",
    resnet,
  );
  assert.equal(supported.validationState, "accepted", JSON.stringify(supported.issues));

  const swapped = check(
    "An ensemble of three residual and one Inception-v4 achieved 3.57% top-5 error on the test set.",
    resnet,
  );
  assert.notEqual(swapped.validationState, "accepted");
  assert.ok(swapped.issues.includes("NUMBER_BINDING_MISMATCH"));

  const adjacent = check(
    "The six-model ResNet ensemble achieved 3.57% top-5 error on the test set.",
    "We combine six models of different depth to form an ensemble. This leads to 3.57% top-5 error on the test set.",
  );
  assert.notEqual(adjacent.validationState, "accepted");
});

test("an exact first-person benchmark result passes linked-answer grounding", () => {
  const rawExcerpt = "Our ensemble has 3.57% top-5 error on the ImageNet test set, and won the 1st place in the ILSVRC 2015 classification competition.";
  const anchor: Anchor = {
    id: "anc:resnet-direct",
    sourceRevisionId: "src:resnet-direct",
    rawExcerpt,
    normalizedMatch: rawExcerpt.toLowerCase(),
    locator: { kind: "pdf", page: 2 },
    verification: "verified",
    access: "direct",
  };
  const claim: Claim = {
    id: "claim:resnet-direct",
    inputSpan: { text: "What top-5 error did the ensemble report?", startOffset: 0, endOffset: 40 },
    normalizedProposition: "Our ensemble has 3.57% top-5 error on the ImageNet test set.",
    scope: "ILSVRC 2015 classification competition",
    time: "2015",
    metric: "3.57% top-5 error",
    modality: "asserted",
    kind: "empirical",
  };
  const link: EvidenceLink = {
    id: "lnk:resnet-direct",
    from: { kind: "source", id: anchor.sourceRevisionId },
    to: { kind: "claim", id: claim.id },
    relation: "supports",
    anchorIds: [anchor.id],
    rationale: "Direct author result with an exact metric and test set.",
    validationState: "accepted",
  };
  const route: EvidenceRoute = {
    id: "rte:resnet-direct",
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
  const result = validateAndBuildLinkedAnswer({
    proposedClauses: [{
      text: rawExcerpt,
      claimId: claim.id,
      kind: "empirical",
      role: "support",
      anchorIds: [anchor.id],
      modality: "asserted",
    }],
    anchorsById: new Map([[anchor.id, anchor]]),
    claimsById: new Map([[claim.id, claim]]),
    routes: [route],
    linksById: new Map([[link.id, link]]),
    unknowns: [],
  });
  assert.equal(result.usedLiteralFallback, false);
  assert.equal(result.rejectedClauses.length, 0);
  assert.equal(result.validatedClauses[0]?.text, rawExcerpt);
});
