# T05 independent test audit

29 December 2026 · T05 independent test sub-agent · **Added `backend/tests/t05Independent.test.ts` with 11 offline tests (8 pass, 3 clearly labeled TODO defect regressions; suite exit 0). Found two reproducible verification defects and observed 5 concurrent failures in untouched suites at final rerun.**

## Owned paths

- [`backend/tests/t05Independent.test.ts`](../../backend/tests/t05Independent.test.ts) — original synthetic research fixtures (coral reefs, salinity, glacial ice cores, fertilizer plots, canopy/soil) covering public T05 verification and origin matching APIs plus end-to-end graph compilation and linked-answer route binding.
- [`docs/handoffs/T05-independent.md`](T05-independent.md) — this report.

No implementation, other tests, web files, or handoff files were edited. No live calls, network access, secrets, `.env` reads, or private run accesses. No subdelegation, commit, or push.

## Test inventory and results

| # | Test | Outcome | Coverage |
|---|---|---|---|
| 1 | `primary provenance rejects third-party attribution and accepts own-study measurements` | pass | active and passive third-party attribution rejected with `THIRD_PARTY_ATTRIBUTION_ONLY` + `MISSING_EMPIRICAL_ACTION`; own-study CTD and sediment-core methods accepted (`PASSAGE_GROUNDED_ORIGINAL_RESEARCH`) |
| 2 | `primary provenance rejects wrong-source anchors, uncited anchors, secondary metadata, secondary roles, and verifier rejection` | pass | wrong-source anchor → `INVALID_OR_UNVERIFIED_ANCHOR`; uncited → `PROVENANCE_ANCHOR_NOT_CITED`; secondary metadata/role → `secondary`; explicit verifier false → `VERIFIER_REJECTED_PRIMARY` |
| 3 | `validateClauseScope rejects swapped numerical bindings, wrong years, and wrong units while accepting exact scope` | pass | swapped station/sensor counts and swapped kg/cm bindings → `NUMBER_BINDING_MISMATCH`; wrong year → `YEAR_MISMATCH`; °F vs °C → `UNIT_MISMATCH`; exact scope accepted |
| 4 | `validateAndBuildLinkedAnswer rejects swapped bindings and unsupported causal upgrades while accepting exact spans` | pass | exact span accepted with route ID; swapped kg/plots → `NUMBER_BINDING_MISMATCH`; causal upgrade rejected with `UNSUPPORTED_QUALIFIER`; provisional link and `missing_leaf` route rejected; literal fallback clearly labeled |
| 5 | `groundObservationProposal rejects wrong-source anchors and strips ungrounded observation fields` | pass | anchor from another source revision returns `null`; fabricated event ID/sample/self-reuse stripped; grounded instrument/date/program retained; grounded reuse proposal round-trips with `sourceLabel` |
| 6 | `matchOrigins rejects wrong event IDs, wrong source IDs, and conservative partial phrasings while accepting full reuse and distinct events` | pass | both argument orders: full reuse → `shared`; distinct events → `distinct`; wrong event GL-208 vs GL-207 → `unknown` conflict; wrong DOI → `unknown`; wrong `reuseOfSourceRevisionId` → `unknown`; partial phrases (`only the control samples`, `only part of the data`, `control arm measurements`) → `unknown`; missing `reuseQuote` → `unknown` |
| 7 | `TODO defect: matchOrigins treats partial-dataset reuse as full shared` (`line 793`) | todo | fails as expected; see Defect 2 |
| 8 | `TODO defect: validateClauseScope accepts an order-aligned causal upgrade` (`line 804`) | todo | fails as expected; see Defect 1 |
| 9 | `TODO defect: compileEvidenceGraph compiles an accepted support route for a causal upgrade claim` (`line 818`) | todo | fails as expected; see Defect 1 |
| 10 | `compileEvidenceGraph binds shared reuse, a distinct challenge route, and linked answer clauses end to end` | pass | snapshot validation passes; A/B shared reuse, A/C and B/C distinct; baseline `disputed` with support + challenge routes; `independentObservationCount === 2`; shared copy points to shared root; copies link accepted; comparison rows side by side; valid support/challenge linked clauses accepted with respective route IDs; wrong anchor, wrong role, swapped numbers, missing claim rejected with literal fallback |
| 11 | `compileEvidenceGraph keeps wrong-event and wrong-source reuse observations unknown with explicit gaps and rejects wrong-source links` | pass | wrong-event and wrong-source pairs `unknown`, all observations `unknown`, no `copies` link, explicit `unresolved_origin` gaps, wrong-source link proposal skipped (1 analysis, 1 route, 1 scope check) |

Exact checks run:

| Command | Exit | Result |
|---|---|---|
| `cd backend && node --experimental-strip-types --test tests/t05Independent.test.ts` | 0 | **11 tests: 8 pass, 0 fail, 3 todo** (todo regressions fail with assertions as intended; exit stays 0) |
| `cd backend && npm run typecheck` | 0 | 0 TypeScript errors |
| `cd backend && npm test` (final rerun) | 1 | **178 tests: 170 pass, 5 fail, 3 todo**; all 3 todo are the intentional defects above; the 5 failures are in untouched suites and reproduce without `t05Independent.test.ts` (see Concurrent failures) |
| `cd backend && node --experimental-strip-types --test tests/codexExecution.test.ts tests/research.test.ts tests/t05.test.ts` (earlier isolation run) | 1 | **32 tests: 28 pass, 4 fail** — 4 failures reproduced in isolation |
| `cd backend && node --experimental-strip-types --test tests/research.test.ts` (final isolation check) | 1 | **11 tests: 8 pass, 3 fail** — included a newly failing `MISSING_CAPTIONS` action assertion while concurrent edits continued |

## Defect 1 — causal upgrades accepted in clause scope and compiled graph

Status: reproducible; regression assertions added as TODO tests at `tests/t05Independent.test.ts:804` and `:818`.

`validateClauseScope` has structural checks for order, number bindings, direction, units, years, negation scope, and dropped qualifiers, but no causal-upgrade check. When the causal phrasing preserves the excerpt's ordered distinctive tokens, `validateClauseScope` returns `accepted: true` and `compileEvidenceGraph` builds an accepted support link and grounded support route (observed baseline status `supported`), even though only an associative/increase statement is anchored. The linked-answer guard later rejects the clause with `UNSUPPORTED_QUALIFIER` (`caused` absent from anchor), so rendered prose falls back safely; the snapshot/route/comparison layer still records an accepted causal support link.

Exact repro:

```ts
const result = validateClauseScope({
  claim: {
    normalizedProposition:
      "The fertilizer caused crop yields to rise by 14% in the 2023 plots.",
    modality: "asserted",
    kind: "empirical",
    time: null,
    metric: null,
  },
  anchor: {
    id: "anc:fixture",
    sourceRevisionId: "src:fixture",
    rawExcerpt:
      "The fertilizer increased crop yields by 14% in the 2023 plots.",
    normalizedMatch:
      "the fertilizer increased crop yields by 14% in the 2023 plots.",
    locator: { kind: "html", heading: "Results", startOffset: 0, endOffset: 62 },
    verification: "verified",
    access: "direct",
  },
  role: "support",
});
```

Observed:

```json
{
  "ok": true,
  "accepted": true,
  "validationState": "accepted",
  "issues": [],
  "reasons": ["Scope, modality, and polarity align with the verified excerpt."]
}
```

Also observed accepted for correlation-to-causation (`Higher canopy cover caused lower soil temperature across 40 plots.` against `Higher canopy cover correlated with lower soil temperature across 40 plots.`).

End-to-end compile with a claim whose proposition is the causal upgrade and one support link to that anchor produced:

```json
{
  "scopeCheckAccepted": true,
  "routeCount": 1,
  "linkValidationState": "accepted",
  "baselineClauseStatus": "supported"
}
```

Expected fail-closed: `validateClauseScope` rejects unsupported causal qualifiers for support links (`accepted: false`, `rejected`), and `compileEvidenceGraph` accepts no support route for a claim that adds causation absent from the anchor. Suggested fix owner: add `CAUSAL_RE`/absolutist/conditional checks to `validateClauseScope` (or structural alignment) and expose a dedicated `ScopeIssueCode`; keep `validateAnswerClauseGrounding` unchanged.

## Defect 2 — partial-dataset reuse merged as full `shared`

Status: reproducible; regression assertions added as TODO test at `tests/t05Independent.test.ts:793`. The task prompt explicitly calls out reuse of only part of a dataset.

`matchOrigins` accepts a reuse sentence as full `shared` whenever its structured parser reaches an explicit reuse verb + observation noun targeting the cited label; it does not treat partial-dataset markers as conflict or ambiguity. Outcome is inconsistent by wording:
 
| Claimer reuse wording (same original anchor `Dataset GL-207 from 10.8800/glacier.2020 records …`) | Observed | Expected |
|---|---|---|
| `Dataset GL-207 from 10.8800/glacier.2020 was reused with a CryoProbe-3 for the control samples only.` | `shared` | `unknown` (partial reuse) |
| `We reuse the measurements from 10.8800/glacier.2020 and collect 60 new samples using a CryoProbe-3.` | `shared` | `unknown` / not full shared |
| `We reuse the data from 10.8800/glacier.2020 for one of the two arms using a CryoProbe-3.` | `shared` | `unknown` (partial reuse) |
| `We reuse only the control samples from 10.8800/glacier.2020 using a CryoProbe-3.` | `unknown` | `unknown` (currently safe by parse order) |
| `We reuse only part of the data from 10.8800/glacier.2020 using a CryoProbe-3.` | `unknown` | `unknown` (currently safe by parse order) |
| `We use the control arm measurements from 10.8800/glacier.2020 with a CryoProbe-3.` | `unknown` | `unknown` (currently safe by parse order) |

Exact repro:

```ts
const anchors = [
  {
    id: "anc:glacier-a",
    sourceRevisionId: "src:glacier-a",
    rawExcerpt:
      "Dataset GL-207 from 10.8800/glacier.2020 contains 180 treatment samples and 180 control samples collected on 2020-05-18 using a CryoProbe-3.",
    normalizedMatch: "…",
    locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: 150 },
    verification: "verified",
    access: "direct",
  },
  {
    id: "anc:glacier-p5",
    sourceRevisionId: "src:glacier-p5",
    rawExcerpt:
      "Dataset GL-207 from 10.8800/glacier.2020 was reused with a CryoProbe-3 for the control samples only.",
    normalizedMatch: "…",
    locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: 110 },
    verification: "verified",
    access: "direct",
  },
];

const original = {
  sourceRevisionId: "src:glacier-a",
  anchorIds: ["anc:glacier-a"],
  instrument: "CryoProbe-3",
  eventId: "GL-207",
  eventDate: "2020-05-18",
};
const partial = {
  sourceRevisionId: "src:glacier-p5",
  anchorIds: ["anc:glacier-p5"],
  instrument: "CryoProbe-3",
  reuseOfSourceRevisionId: "src:glacier-a",
  sourceLabel: "10.8800/glacier.2020",
  reuseQuote: "Dataset GL-207 from 10.8800/glacier.2020 was reused",
};

matchOrigins(original, partial, anchors);
// => { status: "shared", reason: "right explicitly reuses src:glacier-a via grounded citation 10.8800/glacier.2020." }
// reverse order => same shared result
```

The same occurs for `"We reuse the measurements from 10.8800/glacier.2020 and collect 60 new samples using a CryoProbe-3."` (quote `"reuse the measurements from 10.8800/glacier.2020"`) and `"We reuse the data from 10.8800/glacier.2020 for one of the two arms using a CryoProbe-3."` (quote `"reuse the data from 10.8800/glacier.2020"`). Marking full `shared` collapses provenance groups (`reusedFromObservationId` points the whole reuser paragraph at the original root), so excluding the original observation would remove results that also draw on the reuser's new samples/other arm, and partial overlap is recorded as complete reuse. Expected fail-closed: return `unknown` (or a provisional/unresolved-origin gap) when partial markers such as `only`, `part of`, `subset`, `one of … arms`, `exclude`, or added `new samples`/`new data` accompany the reuse claim; add those phrases to `REUSE_CONFLICT_PHRASES`/structural checks or treat partial reuse as ambiguous.

## Concurrent failures observed (not in owned files)

`cd backend && npm test` exited 1 with 5 failures in untouched suites at the final rerun; earlier isolation runs reproduced the approval/limit failures without `t05Independent.test.ts` (28/32 pass), so they are not caused by `t05Independent.test.ts`. A `research.test.ts` run also showed 3 failures including a new `MISSING_CAPTIONS` assertion mismatch. Modification times show `backend/src/approvalGuard.ts` (new, 17:19:07) and `backend/src/research.ts` (17:19:42) changing concurrently during this audit, and the failure set changed between reruns:

| Test | Error |
|---|---|
| `tests/codexExecution.test.ts:533` (`executeResearchRun preserves retry budgets on T05 extraction, counts failed retries, and keeps traces sanitized`) | `PlanApprovalError APPROVAL_ALREADY_USED` at `approvalGuard.ts:404` via `verifyAndClaimExecutionApproval` (`research.ts:2006`) |
| `tests/research.test.ts:621` (`agent loop executes search -> open -> follow_reference -> inspect_passage -> inspect_interval -> seek_challenge -> finish`) | `AssertionError`: no `inspect_interval` action with `errorCode === "MISSING_CAPTIONS"` |
| `tests/research.test.ts:701` (`budget, duplicate query skipping, cancellation, telemetry error resilience, and redaction work`) | `APPROVAL_ALREADY_USED` same path |
| `tests/research.test.ts:1144/1278` (`gate fails closed on missing citation, unrelated anchor, conflicting/stale human verification, and passes only when fully verified`) | `APPROVAL_ALREADY_USED` same path |
| `tests/t05.test.ts:2971` (`agent run prefers resolved OA PDF, prevents shared-passageId context pollution, uses dynamic extraction budget with verifier reserve, and counts actual model attempts`) | `LIMIT_EXCEEDED`: `limits.deadlineSeconds (180) exceeds approved plan limit (75)` |

Integration owner should rerun the full suite after the concurrent approval-guard/research work settles and reconcile those tests with the new single-use approval ledger / plan-limit enforcement. No gate weakening or edits were applied here.

## Remaining risks and next steps

- Fix or explicitly accept Defect 1 by adding causal-upgrade rejection to `validateClauseScope`/structural alignment; then remove `{ todo: true }` from tests at `t05Independent.test.ts:804` and `:818`.
- Fix or explicitly decide policy for partial-dataset reuse (fail-closed `unknown` recommended) in `originMatch.ts`; then update `t05Independent.test.ts:793` and the regular conservative cases in the origin test.
- Keep the specific partial phrasings as regression guards once fixed.
- Re-run `cd backend && npm test` and `npm run typecheck` after concurrent implementation edits; confirm the 5 non-owned failures clear.
- Next ready task remains T06 (live canvas/source viewer wiring) after T05’s live gate and origin/provenance follow-ups are settled.
