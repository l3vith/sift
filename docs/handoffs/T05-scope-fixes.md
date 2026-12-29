# T05 scope, causal-upgrade, partial-reuse, and clause-negation fixes

29 December 2026 · **Fixed all 3 T05 independent-audit defects and all 6 scope-audit negation-leakage probes; promoted all 9 passing TODO tests to normal tests without changing assertions. `79/79` verifier/origin/audit tests pass and backend typecheck exits 0.**

## Owned paths

- [`backend/src/originMatch.ts`](../../backend/src/originMatch.ts) — added `PARTIAL_REUSE_PATTERNS` and `findPartialReuseReason` inside `hasGroundedReuseCitation` (after `hasExplicitObservationReuseTargetingLabel`, preserving existing conservative rejection reasons).
- [`backend/src/t05Verification.ts`](../../backend/src/t05Verification.ts) — added `UNSUPPORTED_QUALIFIER` to `ScopeIssueCode` and `hardRejectIssues`; added causal-family, absolutist, conditional, and non-hedged certainty-upgrade checks to `checkStructuralAlignment`/`validateClauseScope`; added clause/list-item scope selection (`splitExcerptIntoScopeClauses`, `extractScopeSubjectPairs`, `extractScopeMatchStems`, `selectMatchingScopeUnit`) and wired it into `validateClauseScope`, `checkStructuralAlignment` (steps 9–11), and `validateAnswerClauseGrounding` (step 2).
- [`backend/tests/t05ScopeFixes.test.ts`](../../backend/tests/t05ScopeFixes.test.ts) — 5 new targeted regression tests (partial/subset/single-arm/augmented reuse in both orders + `compileEvidenceGraph` partial-reuse gap, dropped condition + causal/proof/absolutist upgrades + non-causal `"result"` vs `"resulted in"` + positive causal tense shift, `compileEvidenceGraph` rejecting dropped-condition proof upgrade, and clause-scoped lead-in negation / item qualifier / contrastive follow-up protections).
- [`backend/tests/t05Independent.test.ts`](../../backend/tests/t05Independent.test.ts) — promoted the 3 passing TODO defect tests to normal tests (removed `{ todo: true }` and `TODO defect: ` prefix; zero assertion changes).
- [`backend/tests/t05ScopeAudit.test.ts`](../../backend/tests/t05ScopeAudit.test.ts) — promoted the 6 passing TODO probe tests to normal tests (removed `{ todo: "..." }`; zero assertion changes).
- [`docs/handoffs/T05-scope-fixes.md`](T05-scope-fixes.md) — this handoff note.

No other source, test, web, config, or handoff files were modified. No commits, pushes, network calls, or secrets were used.

## Summary of fixes

1. **Partial-dataset reuse fail-closed (`originMatch.ts`)**
   - Rejects reuse sentences containing partial/subset markers (`subset`, `portion`, `fraction`, `part of`, `partial`), fractional percentages (`40% of`), exclusive/restrictive markers (`only`, `solely`, `exclusively`, `limited/restricted/confined/narrowed to`), single-arm/subgroup markers (`one of the two arms`, `control samples`, `treatment arm`, etc.), bounded slices (`first 50 samples`), or augmentation with new/additional/own data (`collect 60 new samples`, `combined with 30 additional samples`, `pooled with our own records`).
   - Checked against the full containing sentence (not just the cherry-picked `reuseQuote`), symmetrically for both argument orders. Returns `status: "unknown"` with reason `... reuse statement indicates partial or augmented dataset reuse (...); cannot merge as full shared observation.`
   - Preserves existing rejection messages for sentences that fail `hasExplicitObservationReuseTargetingLabel` and preserves full-reuse positives (e.g., `"reanalyze dataset ... with a new model and our own pipeline"`).

2. **Causal, absolutist, conditional, and proof upgrades rejected (`t05Verification.ts`)**
   - Added `UNSUPPORTED_QUALIFIER` to `ScopeIssueCode` and `hardRejectIssues`.
   - Added `CAUSAL_FAMILIES` / `findUnsupportedScopeQualifiers` in `checkStructuralAlignment` so order-aligned causal upgrades (`increased` / `correlated with` → `caused`, `result of` → `resulted in`), unsupported absolutist qualifiers (`always`, `never`, `all`, `only`), and unsupported conditional qualifiers reject with `UNSUPPORTED_QUALIFIER` (`accepted: false`, `validationState: "rejected"`).
   - Added non-hedged `STRONG_CERTAINTY_RE` check in `validateClauseScope` so upgrading a plain observation to `proved`/`proof`/`conclusively` returns `MODALITY_OVERREACH` (`accepted: false`, `validationState: "provisional"`).
   - Because `compileEvidenceGraph` only compiles routes when `check.accepted === true`, rejected causal/proof/dropped-condition claims compile `0` accepted support routes.
   - Exact causal claims and same-family tense variants (`causes` → `caused`) remain accepted in `validateClauseScope`.

3. **Clause-scoped polarity, negation binding, and qualifier retention (`t05Verification.ts`)**
   - `splitExcerptIntoScopeClauses` separates independent sentences (`;`, `.`, `?`, `!`, `\n`), colon-introduced enumerated list items (`...: one ..., one ...` / `the other ...`), and contrastive subordinate openers (`Unlike ..., which ..., <main clause>`), while keeping conditional openers (`if`, `unless`, etc.) and same-clause trailing qualifiers (`, not ...`, `, without ...`, `, except ...`) attached.
   - For colon-introduced list items, a neutral lead-in supplies noun-coverage tokens only; a negated or qualified lead-in applies to every item.
   - `selectMatchingScopeUnit` binds propositions to the matching unit using case-aware entity/label pairs (so `"Experiment A"` does not collide with `"a signal"` or `"Experiment B"`) and non-negation content stems. Multi-clause, split-token, or contrastive-follow-up matches without a competing subject fall back conservatively to combined text.
   - Wired into `validateClauseScope` polarity check, `checkStructuralAlignment` restrictive/numeric qualifier checks (steps 9–10) and negation-order check (step 11), and `validateAnswerClauseGrounding` negation polarity check (step 2), eliminating cross-experiment leakage and inverse polarity-borrowing while keeping all same-scope controls strict.

## Checks actually run

| Command | Exit | Result |
|---|---|---|
| `cd backend && node --experimental-strip-types --test tests/t05Independent.test.ts tests/t05ScopeAudit.test.ts tests/t05ScopeFixes.test.ts tests/originMatch.test.ts tests/t05Provenance.test.ts tests/t05.test.ts` | 0 | **79 tests: 79 pass, 0 fail, 0 skipped, 0 todo** (`512.7 ms`) |
| `cd backend && npm run typecheck` | 0 | **0 TypeScript errors** |

Breakdown:
- `originMatch.test.ts`: 29/29 pass
- `t05.test.ts`: 18/18 pass
- `t05Independent.test.ts`: 11/11 pass (3 former TODOs promoted)
- `t05Provenance.test.ts`: 8/8 pass
- `t05ScopeAudit.test.ts`: 8/8 pass (6 former TODOs promoted)
- `t05ScopeFixes.test.ts`: 5/5 pass (new targeted regressions)

## Remaining risks and notes

- Did not run `cd backend && npm test` across unrelated suites (previous audit noted concurrent edits in non-owned files `approvalGuard.ts`, `research.ts`, `sources/pdf.ts`); `typecheck` currently passes cleanly.
- `validateAndBuildLinkedAnswer` still enforces conservative exact ordered spans for rendered synthesis clauses, falling back to literal verified excerpts when a synthesized clause paraphrases wording.
- For `originMatch.ts`, partial reuse is currently sentence-scoped; if a follow-up sentence in the same paragraph restricts an earlier full-reuse sentence without repeating a reuse verb, it would need paragraph-level scope analysis.
- No topic-specific branches were added; all rules are domain-agnostic.
