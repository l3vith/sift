# T05 scope audit: negation scope in `validateClauseScope`

29 December 2026 · Test sub-agent · **Independent offline audit complete. Confirmed bug: whole-excerpt negation polarity rejects exact supported clauses when a separate experiment, contrastive clause, or configuration list item contains negation. Inverse false acceptance also confirmed for polarity reversal across experiments. Controls for real same-scope negation qualifiers pass. Six failing probes are marked `todo` pending fix.**

## Owned paths

- `backend/tests/t05ScopeAudit.test.ts` — new offline, deterministic audit suite (2 passing control tests with 11 cases; 6 `todo` probe tests covering 10 failing cases).
- `docs/handoffs/T05-scope-audit.md` — this report.

No edits were made to `backend/src/t05Verification.ts`, existing tests, fixtures, config, or any other file.

## Confirmed root cause

`validateClauseScope` computes polarity globally over the entire normalized proposition and entire excerpt (`backend/src/t05Verification.ts:2235-2247`):

```ts
const propNeg = NEGATION_RE.test(propNegBase) || CLAUSE_NEGATION_RE.test(propNegBase);
const excNeg = NEGATION_RE.test(excNegBase) || CLAUSE_NEGATION_RE.test(excNegBase);
if (propNeg !== excNeg && overlapRatio >= 0.25) {
  issues.push("NEGATION_CONFLICT");
}
```

Any negation word anywhere in the excerpt flips `excNeg` to true for every `support` link, even when the negation belongs to a different experiment, a different configuration list item, or a contrastive subordinate clause. An exact, literal, affirmative clause from the same excerpt is then rejected with `NEGATION_CONFLICT`.

A second global check amplifies the problem: `checkStructuralAlignment` step 9 scans `RESTRICTIVE_QUALIFIER_PATTERNS` over the whole excerpt and whole proposition (`backend/src/t05Verification.ts:1073-1079`), so a separate list item's `without` also triggers `QUALIFIER_DROPPED` for a supported item that kept its own restrictive qualifier.

A third check produces the inverse error: step 11 (`backend/src/t05Verification.ts:1091-1101`) tests whether the claim's distinctive tokens (including its negation) are a monotonic subsequence of all excerpt distinctive tokens. Repeated clause vocabulary lets a negated clause from Experiment B supply `not`/`did not` while Experiment A supplies the subject and verb, so a polarity-reversed claim about Experiment A is accepted.

## Exact failures observed

All probes call `validateClauseScope` with `role: "support"`, `kind: "empirical"`, `modality: "asserted"`, `time: null`, `metric: null` against a verified direct HTML anchor.

### 1. Separate sentence/clause negation rejects exact supported affirmative clause

| Excerpt | Proposition (exact supported clause) | Actual | Expected |
|---|---|---|---|
| `Experiment A recorded a positive drift; Experiment B did not record any drift.` | `Experiment A recorded a positive drift.` | rejected: `NEGATION_CONFLICT` | accepted |
| `Experiment B did not record any drift; Experiment A recorded a positive drift.` | `Experiment A recorded a positive drift.` | rejected: `NEGATION_CONFLICT` | accepted |
| `Experiment A detected a signal. Experiment B found no signal.` | `Experiment A detected a signal.` | rejected: `NEGATION_CONFLICT` | accepted |
| `Experiment A detected a signal; Experiment B showed insufficient evidence for a detection.` | `Experiment A detected a signal.` | rejected: `NEGATION_CONFLICT` | accepted |

### 2. Contrastive subordinate-clause negation rejects affirmative main clause

- Excerpt: `Unlike Experiment B, which found no signal, Experiment A detected a signal.`
- Proposition: `Experiment A detected a signal.`
- Actual: rejected, `NEGATION_CONFLICT`.
- Expected: accepted with no issues.

### 3. Separate configuration list item rejects supported item

- Excerpt: `We compared two configurations: one with both tracers but excluding the backup channel, one that did not include either tracer.`
- Proposition: `One configuration with both tracers but excluding the backup channel.`
- Actual: rejected, `NEGATION_CONFLICT`.
- Same result when the second item says `the other using neither tracer`.

### 4. Luque-shaped configuration list rejects supported item

- Excerpt: `We considered two configurations: one with both molecules but excluding MIRI, one without DMS or DMDS.`
- Proposition: `One configuration with both molecules but excluding MIRI.`
- Actual: rejected with `NEGATION_CONFLICT` and `QUALIFIER_DROPPED` (`QUALIFIER_DROPPED` cites `without` from the other list item).
- Expected: accepted with no issues.
- The full-sentence proposition (`We considered two configurations: one with both molecules but excluding MIRI, one without DMS or DMDS.`) is accepted today, which confirms the rejection is driven by dropping the unrelated list item rather than by the supported item's own content.

### 5. Inverse failure: negated token from separate experiment accepted as polarity reversal

| Excerpt | Proposition (reversed polarity) | Actual | Expected |
|---|---|---|---|
| `Experiment A detected a signal; Experiment B did not detect a signal.` | `Experiment A did not detect a signal.` | **accepted** (no issues) | rejected, `NEGATION_CONFLICT` |
| `Experiment B did not detect a signal; Experiment A detected a signal.` | `Experiment A did not detect a signal.` | **accepted** (no issues) | rejected, `NEGATION_CONFLICT` |

### 6. Linked-answer propagation

With a valid claim, accepted link, and complete grounded support route over `Experiment A recorded a positive drift; Experiment B did not record any drift.`, the exact supported clause `Experiment A recorded a positive drift.` is rejected by `validateClauseScope`, causing `validateAndBuildLinkedAnswer` to set `usedLiteralFallback: true`, `validatedClauses[0].literalFallback: true`, and `rejectedClauses[0].reasonCodes: ["NEGATION_CONFLICT"]`.

## Real qualifiers distinguished from unrelated negation (controls pass)

These same-scope cases must keep rejecting and do reject today:

- Negative excerpt with positive claim (`Experiment B did not detect a signal.` vs `Experiment B detected a signal.`) → `NEGATION_CONFLICT`.
- Positive excerpt with negated claim (`Experiment A detected a signal.` vs `Experiment A did not detect a signal.`) → `NEGATION_CONFLICT`.
- Null-result excerpt with positive claim (`Experiment B found no signal above the threshold.` vs `Experiment B found a signal above the threshold.`) → `NEGATION_CONFLICT`.
- Leading negation (`No signal was found in Experiment B.` vs `A signal was found in Experiment B.`) → `NEGATION_CONFLICT`.
- Dropped same-clause negation contrast (`Experiment A detected a signal, not noise.` vs `Experiment A detected a signal.`) → `NEGATION_CONFLICT`.
- Reversed same-clause contrast (`Experiment A detected a signal, not noise.` vs `Experiment A detected noise.`) → `NEGATION_CONFLICT`.
- Dropped negated condition (`Experiment A detected a signal only without shielding.` vs `Experiment A detected a signal.`) → `NEGATION_CONFLICT` and `QUALIFIER_DROPPED`.

Exact negated or affirmative clauses are accepted when their polarity is preserved:

- `Experiment B did not detect a signal.` vs itself.
- `Experiment A found no signal. Experiment B found no signal.` vs `Experiment A found no signal.`
- `Experiment A detected a signal. Experiment B found no signal.` vs `Experiment B found no signal.`
- `Experiment A did not detect a signal; Experiment B detected a signal.` vs `Experiment A did not detect a signal.`

## Pending fix direction (not implemented)

- Scope polarity to the clause/segment that contains or governs the proposition's material tokens, not the whole excerpt. Preserve conservative rejection when negation is attached to the same clause, contrast, condition, or conclusion as the claim (including trailing same-sentence `not ...`/`without ...` qualifiers).
- Scope restrictive/qualifier retention to the same clause/list item so a separate item's `without` does not trigger `QUALIFIER_DROPPED` for a supported item; keep rejecting when the claim actually drops a qualifier attached to its own clause.
- Bind negation to its subject/segment before order checking so a negated clause cannot donate `not`/`did not` tokens to invert another subject's polarity in the inverse probe.
- Keep the existing conservative fallback for genuinely ambiguous cross-clause scope; do not relax same-scope polarity or dropped-qualifier controls.

## Checks actually run

| Check | Exact command | Exit | Result |
|---|---|---|---|
| Audit test file (offline) | `cd backend && node --experimental-strip-types --test tests/t05ScopeAudit.test.ts` | 0 | 8 tests: **2 pass** (11 control cases), **0 fail**, **6 todo** (10 failing probe cases pending fix) |
| Full backend test suite | `cd backend && npm test` | 1 | 186 tests: **173 pass**, **4 fail**, **9 todo**. 4 failures are in unrelated/concurrently edited code (`tests/research.test.ts:456`, `tests/research.test.ts:991`, `tests/sources.test.ts:98`, `tests/sources.test.ts:530`). 3 other todo defects are in teammate `tests/t05Independent.test.ts`; the 6 scope-audit todos are this report's pending probes. |
| Backend typecheck | `cd backend && npm run typecheck` | 2 | 3 errors in untouched concurrently edited `src/sources/pdf.ts` (`mergeConnectedRuns` unused, `findDominantGutterFromRuns` unused, `findDominantGutter` undefined). No errors in owned files (`tsconfig.json` excludes `tests/`). |

Diagnostic probes were also run from `$COMMANDCODE_SCRATCHPAD/probe*.mjs` (offline `node --experimental-strip-types`, import of local `backend/src/t05Verification.ts` only) to confirm each expected/actual outcome before marking probes `todo`.

## Boundaries and unresolved risks

- No model, network, credential, private run log, git commit, push, or delegation was used.
- The fix should be validated against both this audit file and existing `tests/t05.test.ts` scope/negation/qualifier tests; the same whole-excerpt qualifier scan that leaks `without` across list items may justify a separate scoped qualifier probe after the negation fix.
- Related live blocker noted in `docs/handoffs/T05.md`: two-column PDF interleaving can splice list items together at ingestion; this audit shows the scope validator also fails on clean single-column wording, so the validator fix is independent of the PDF reader work.
- Next step: `t05Verification.ts` owner implements clause-scoped polarity/negation binding and flips the six `todo` probes to normal passing tests.
