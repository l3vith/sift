import assert from "node:assert/strict";
import test from "node:test";
import type { Anchor, Claim, EvidenceLink, EvidenceRoute } from "../../shared/types.ts";
import { validateAndBuildLinkedAnswer, validateClauseScope } from "../src/t05Verification.ts";

function makeAnchor(rawExcerpt: string): Anchor {
  return {
    id: "anc:scope-audit",
    sourceRevisionId: "src:scope-audit",
    rawExcerpt,
    normalizedMatch: rawExcerpt.toLowerCase(),
    locator: { kind: "html", heading: "Results", startOffset: 0, endOffset: rawExcerpt.length },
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
    anchor: makeAnchor(excerpt),
    role: "support",
  });
}

function makeLinkedFixture(excerpt: string, proposition: string) {
  const anchor = makeAnchor(excerpt);
  const claim: Claim = {
    id: "claim:scope-audit",
    inputSpan: { text: "scope audit claim", startOffset: 0, endOffset: 17 },
    normalizedProposition: proposition,
    scope: "Experiment A",
    time: null,
    metric: null,
    modality: "asserted",
    kind: "empirical",
  };
  const link: EvidenceLink = {
    id: "lnk:scope-audit",
    from: { kind: "source", id: anchor.sourceRevisionId },
    to: { kind: "claim", id: claim.id },
    relation: "supports",
    anchorIds: [anchor.id],
    rationale: "Exact supported clause.",
    validationState: "accepted",
  };
  const route: EvidenceRoute = {
    id: "rte:scope-audit",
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
}

test("scope audit control: same-scope polarity reversal, dropped negation contrast, and dropped negated condition reject", () => {
  const rejectedCases: Array<{ label: string; excerpt: string; proposition: string }> = [
    {
      label: "negative excerpt with positive claim",
      excerpt: "Experiment B did not detect a signal.",
      proposition: "Experiment B detected a signal.",
    },
    {
      label: "positive excerpt with negated claim",
      excerpt: "Experiment A detected a signal.",
      proposition: "Experiment A did not detect a signal.",
    },
    {
      label: "null-result excerpt with positive claim",
      excerpt: "Experiment B found no signal above the threshold.",
      proposition: "Experiment B found a signal above the threshold.",
    },
    {
      label: "leading negation word order",
      excerpt: "No signal was found in Experiment B.",
      proposition: "A signal was found in Experiment B.",
    },
    {
      label: "dropped same-clause negation contrast",
      excerpt: "Experiment A detected a signal, not noise.",
      proposition: "Experiment A detected a signal.",
    },
    {
      label: "reversed same-clause negation contrast",
      excerpt: "Experiment A detected a signal, not noise.",
      proposition: "Experiment A detected noise.",
    },
    {
      label: "dropped negated condition",
      excerpt: "Experiment A detected a signal only without shielding.",
      proposition: "Experiment A detected a signal.",
    },
  ];

  for (const tc of rejectedCases) {
    const res = checkSupport(tc.excerpt, tc.proposition);
    assert.equal(res.accepted, false, `Expected rejection (${tc.label})`);
    assert.equal(res.validationState, "rejected", `Expected rejected state (${tc.label})`);
    assert.ok(res.issues.includes("NEGATION_CONFLICT"), `Expected NEGATION_CONFLICT (${tc.label})`);
  }

  const droppedCondition = checkSupport(
    "Experiment A detected a signal only without shielding.",
    "Experiment A detected a signal.",
  );
  assert.ok(droppedCondition.issues.includes("QUALIFIER_DROPPED"));
});

test("scope audit control: exact negated and affirmative clauses remain accepted", () => {
  const acceptedCases: Array<{ label: string; excerpt: string; proposition: string }> = [
    {
      label: "exact negated clause",
      excerpt: "Experiment B did not detect a signal.",
      proposition: "Experiment B did not detect a signal.",
    },
    {
      label: "exact negated clause among negated clauses",
      excerpt: "Experiment A found no signal. Experiment B found no signal.",
      proposition: "Experiment A found no signal.",
    },
    {
      label: "exact negated clause after affirmative clause",
      excerpt: "Experiment A detected a signal. Experiment B found no signal.",
      proposition: "Experiment B found no signal.",
    },
    {
      label: "exact negated clause before affirmative clause",
      excerpt: "Experiment A did not detect a signal; Experiment B detected a signal.",
      proposition: "Experiment A did not detect a signal.",
    },
  ];

  for (const tc of acceptedCases) {
    const res = checkSupport(tc.excerpt, tc.proposition);
    assert.equal(
      res.accepted,
      true,
      `Expected acceptance (${tc.label}): ${res.issues.join(", ")}`,
    );
    assert.deepEqual(res.issues, []);
  }
});

test(
  "scope audit probe: negation in a separate sentence does not reject an exact supported affirmative clause",
  () => {
    const cases: Array<{ label: string; excerpt: string; proposition: string }> = [
      {
        label: "semicolon-separated negated experiment after clause",
        excerpt: "Experiment A recorded a positive drift; Experiment B did not record any drift.",
        proposition: "Experiment A recorded a positive drift.",
      },
      {
        label: "semicolon-separated negated experiment before clause",
        excerpt: "Experiment B did not record any drift; Experiment A recorded a positive drift.",
        proposition: "Experiment A recorded a positive drift.",
      },
      {
        label: "period-separated null result after clause",
        excerpt: "Experiment A detected a signal. Experiment B found no signal.",
        proposition: "Experiment A detected a signal.",
      },
      {
        label: "semicolon-separated insufficient-evidence experiment",
        excerpt: "Experiment A detected a signal; Experiment B showed insufficient evidence for a detection.",
        proposition: "Experiment A detected a signal.",
      },
    ];

    for (const tc of cases) {
      const res = checkSupport(tc.excerpt, tc.proposition);
      assert.equal(res.accepted, true, `${tc.label}: rejected with ${res.issues.join(", ")}`);
      assert.equal(res.issues.includes("NEGATION_CONFLICT"), false, `${tc.label}: NEGATION_CONFLICT`);
      assert.deepEqual(res.issues, []);
    }
  },
);

test(
  "scope audit probe: negation in a contrastive subordinate clause does not reject the affirmative main clause",
  () => {
    const res = checkSupport(
      "Unlike Experiment B, which found no signal, Experiment A detected a signal.",
      "Experiment A detected a signal.",
    );
    assert.equal(res.accepted, true, `rejected with ${res.issues.join(", ")}`);
    assert.equal(res.issues.includes("NEGATION_CONFLICT"), false);
    assert.deepEqual(res.issues, []);
  },
);

test(
  "scope audit probe: negation in a separate configuration list item does not reject a supported item",
  () => {
    const cases: Array<{ label: string; excerpt: string; proposition: string }> = [
      {
        label: "separate item with did not include",
        excerpt:
          "We compared two configurations: one with both tracers but excluding the backup channel, one that did not include either tracer.",
        proposition: "One configuration with both tracers but excluding the backup channel.",
      },
      {
        label: "separate item with neither",
        excerpt:
          "We compared two configurations: one with both tracers but excluding the backup channel, the other using neither tracer.",
        proposition: "One configuration with both tracers but excluding the backup channel.",
      },
    ];

    for (const tc of cases) {
      const res = checkSupport(tc.excerpt, tc.proposition);
      assert.equal(res.accepted, true, `${tc.label}: rejected with ${res.issues.join(", ")}`);
      assert.equal(res.issues.includes("NEGATION_CONFLICT"), false, `${tc.label}: NEGATION_CONFLICT`);
      assert.deepEqual(res.issues, []);
    }
  },
);

test(
  "scope audit probe: configuration list with excluding MIRI and without DMS/DMDS accepts the supported item",
  () => {
    const res = checkSupport(
      "We considered two configurations: one with both molecules but excluding MIRI, one without DMS or DMDS.",
      "One configuration with both molecules but excluding MIRI.",
    );
    assert.equal(res.accepted, true, `rejected with ${res.issues.join(", ")}`);
    assert.equal(res.issues.includes("NEGATION_CONFLICT"), false);
    assert.equal(res.issues.includes("QUALIFIER_DROPPED"), false);
    assert.deepEqual(res.issues, []);
  },
);

test(
  "scope audit probe: negated token from a separate experiment cannot invert polarity of the first experiment",
  () => {
    const cases: Array<{ label: string; excerpt: string; proposition: string }> = [
      {
        label: "negation in second experiment",
        excerpt: "Experiment A detected a signal; Experiment B did not detect a signal.",
        proposition: "Experiment A did not detect a signal.",
      },
      {
        label: "negation in first experiment",
        excerpt: "Experiment B did not detect a signal; Experiment A detected a signal.",
        proposition: "Experiment A did not detect a signal.",
      },
    ];

    for (const tc of cases) {
      const res = checkSupport(tc.excerpt, tc.proposition);
      assert.equal(res.accepted, false, `${tc.label}: polarity reversal was accepted`);
      assert.ok(res.issues.includes("NEGATION_CONFLICT"), `${tc.label}: missing NEGATION_CONFLICT`);
    }
  },
);

test(
  "scope audit probe: linked answer keeps an exact supported clause beside an unrelated negated experiment",
  () => {
    const excerpt =
      "Experiment A recorded a positive drift; Experiment B did not record any drift.";
    const proposition = "Experiment A recorded a positive drift.";
    const fx = makeLinkedFixture(excerpt, proposition);
    const res = validateAndBuildLinkedAnswer({
      proposedClauses: [
        {
          text: proposition,
          claimId: fx.claim.id,
          kind: "empirical",
          role: "support",
          anchorIds: [fx.anchor.id],
          modality: "asserted",
        },
      ],
      anchorsById: new Map([[fx.anchor.id, fx.anchor]]),
      claimsById: new Map([[fx.claim.id, fx.claim]]),
      routes: [fx.route],
      linksById: new Map([[fx.link.id, fx.link]]),
      unknowns: [],
    });
    assert.equal(res.usedLiteralFallback, false);
    assert.equal(res.rejectedClauses.length, 0);
    assert.equal(res.validatedClauses.length, 1);
    assert.equal(res.validatedClauses[0].literalFallback, false);
    assert.equal(res.answer.includes("unverified literal fallback"), false);
  },
);
