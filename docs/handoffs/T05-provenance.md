# T05 primary provenance false-positive fix

29 December 2026 · Implementation sub-agent · **Corrected `evaluatePrimaryPassageProposal` false positive; backend typecheck, build, and full regression suite pass (157/157).**

## Owned and changed files

- [`backend/src/t05Verification.ts`](../../backend/src/t05Verification.ts) — added deterministic sentence/clause-level `assessAffirmativeStudyEmpiricalWork` (plus `stripSubstantiveQuotes`, `splitExcerptIntoSentences`, `splitSentenceIntoClauses`, `hasThirdPartyByPhrase`, `hasActiveOwnStudyVerb`) and wired it into `evaluatePrimaryPassageProposal` in place of the flat `EMPIRICAL_ACTION_RE.test(excerpt)` / `QUANT_OR_METHOD_SPEC_RE.test(excerpt)` pair. Left `EMPIRICAL_ACTION_RE` unchanged for `validateClauseScope`, and left all other provenance guardrails (`verifierConfirmedOriginal`, `SECONDARY_TYPE_METADATA`, `MEDIA_WITHOUT_STUDY_PROVENANCE`, `MISSING_DISCOVERY_PROVENANCE`, `INVALID_OR_UNVERIFIED_ANCHOR`, `PROVENANCE_ANCHOR_NOT_CITED`, `REPORTED_SECONDARY_ROLE`, `ROLE_NOT_AFFIRMATIVE_PRIMARY`, `SELF_SECONDARY_RE`, minimum length, methods/data grounding) intact.
- [`backend/tests/t05Provenance.test.ts`](../../backend/tests/t05Provenance.test.ts) — added 8 regression tests covering the manager repro, manager true positive, denial/negation variants (including denied reanalysis), third-party attribution (active, passive, relative-clause, trailing-citation, borrowed-specificity), prospective/planned/hypothetical/counterfactual/interrogative passages, quoted/reported speech (double, curly, single, truncated attribution quotes, `according to`, `as reported in`), substantive true positives (active first-person, tool-use infinitives, passive methods, null results, inline term quotes, apostrophes/contractions, genuine reanalysis of previous data), and non-regression of existing strict provenance checks.
- [`docs/handoffs/T05-provenance.md`](T05-provenance.md) — this note.

No other source, test, web, or handoff files were modified.

## Root cause

`evaluatePrimaryPassageProposal` previously checked flat excerpt-wide regexes (`EMPIRICAL_ACTION_RE.test(excerpt)` and `QUANT_OR_METHOD_SPEC_RE.test(excerpt)`). As a result, `"We did not collect data or conduct experiments. Other authors measured the temperature of 120 samples in 2021."` matched `collect`/`measured`, `samples`/`2021`, and heading `Methods`, wrongly certifying `primary_original`.

## Fix summary

1. **Quote stripping (`stripSubstantiveQuotes`)**: strips straight/curly double-quoted spans, boundary-delimited single-quoted spans (preserving contractions/possessives and short 1–2 word non-verbal inline terms like `'control'`), and unclosed truncated attribution quotes (`wrote: "...`) before empirical evaluation.
2. **Sentence & clause segmentation (`splitExcerptIntoSentences`, `splitSentenceIntoClauses`)**: splits on sentence punctuation (respecting abbreviations like `et al.`, `Fig.`, decimals) and contrastive/subject boundaries (keeping `nor` attached, keeping `According to ...` / `If ...` framing intact across non-contrastive commas, and separating sentence-initial concessive/subordinate clauses like `Although no new data were collected, ...` so denial inside the subordinate clause does not mask genuine reanalysis in the main clause).
3. **Disqualifiers & own-study attribution**: rejects interrogative (`?`), quoted/reported-speech, denied/negated (while preserving genuine null findings like `observed no significant difference`), prospective/hypothetical/counterfactual (including `will/would/should/could/might/may + have been + participle`), non-empirical `by reviewing/citing/...`, relative passive clauses (including embedded `that/which/where/in which ... was/were`), and third-party attributed clauses (including `Name et al. (YYYY)` and passive `by`-phrases/trailing citations).
4. **Affirmative own-study requirement**: requires at least one non-disqualified clause with an active own-study empirical verb (`we`/`I`/`our team`/`this study`, coordinated non-third-party actions, or completed tool-use infinitives like `used a calibrated sensor to measure`), or a matrix-clause passive empirical verb free of third-party, denial, quote, prospective, and relative-clause framing. Genuine active reanalysis may legitimately cite a third-party data origin inside a participial `by`-phrase (e.g., `We reanalyzed the data published by Smith et al. (2021) ...`).
5. **Grounded specificity**: checks `QUANT_OR_METHOD_SPEC_RE` only within affirmative clauses plus non-disqualified, non-third-party modifier clauses in the same sentence, preventing borrowed specificity from a rejected third-party sentence (e.g., `"Other authors measured 120 samples in 2021. We evaluated it."`).
6. **Diagnostic reason codes**: preserves `MISSING_EMPIRICAL_ACTION` on failure and appends applicable codes (`DENIED_EMPIRICAL_WORK`, `THIRD_PARTY_ATTRIBUTION_ONLY`, `PROSPECTIVE_OR_HYPOTHETICAL_WORK`, `QUOTED_OR_REPORTED_WORK`); accepted assessments still return exactly `["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"]`.

## Verification

| Command | Exit | Result |
|---|---|---|
| `cd backend && npm run typecheck` | 0 | 0 errors |
| `cd backend && npm run build` | 0 | 0 errors |
| `cd backend && npm test` | 0 | **157/157 passed**, 0 failed (includes 8/8 `tests/t05Provenance.test.ts` and 15/15 `tests/t05.test.ts`, offline; no live calls run) |
| `git diff --check backend/src/t05Verification.ts backend/tests/t05Provenance.test.ts` | 0 | Clean |

## Remaining risks / limits

- Heuristic clause analysis can still be conservative on unusual multi-sentence passive prose (e.g. a genuine Methods sentence with no explicit own-study subject whose quantitative spec lives only in a separate sentence, or an active clause whose parenthetical mentions a prior-study negation). Conservative failure fails closed (`unknown`), never falsely certifying `primary_original`.
- No live provider calls were executed (per task instructions); manager can re-run a live T05 investigation if ready.
- Integration owner owns updating `docs/HANDOFF.md` / `docs/handoffs/T05.md` if consolidating this note.
