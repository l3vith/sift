# T05 live follow-up: retrieval relevance, passage completeness, and premature-finish fixes

29 December 2026 · **Diagnosed both live runs (`.local/recheck-scope-k2.json.out` / `run:agent-4e3334f5` and `.local/recheck-scope-other.json.out` / `run:agent-4fb17a5b`), implemented strictly generic fixes in `backend/src/search.ts` and `backend/src/research.ts` without relaxing any gate or forcing overlap, and added offline regression coverage in `backend/tests/t05LiveFollowup.test.ts`. `205/205` backend tests, `typecheck`, `build`, and `git diff --check` pass.**

## Owned paths

- [`backend/src/search.ts`](../../backend/src/search.ts) — added `extractArxivIdFromQuery`, `extractDoiFromQuery`, `scoreCandidateRelevance`, explicit arXiv `id_list=` lookup (preserving `id_list` hits if secondary text search fails), and relevance-first sorting in `searchAcademicSources`.
- [`backend/src/research.ts`](../../backend/src/research.ts) — added `splitSentencesPreservingAbbreviations`, `splitLongSentenceSafely`, `EVENT_DATE_SIGNAL_RE`, `hasQuantitativeSignal`, `hasCrossSourceReference`, `classifyPassageHints`, category-reserved passage extraction and balanced T05 pools, retroactive cross-source reference recovery, relevance-first `candidateSummary`, `COVERAGE_HINTS`, updated evidence-driven planner prompt (removing the premature 2-paper stop directive), doomed-timeout buffer (`< 15s` planner time left when `deadlineSeconds >= 60`), `inspect_passage` excerpt cap `360 -> 560`, and tighter `t05Prompt` guidance.
- [`backend/tests/t05LiveFollowup.test.ts`](../../backend/tests/t05LiveFollowup.test.ts) — 5 offline regression tests covering all failure modes using synthetic generic fixtures.
- [`docs/handoffs/T05-live-followup.md`](T05-live-followup.md) — this handoff note.

No edits were made to `originMatch.ts`, `t05Verification.ts`, `sources/`, `web/`, `docs/HANDOFF.md`, existing tests, fixtures, or config. No live calls, secrets, commits, or pushes were used.

## Root causes diagnosed from live artifacts

### Run 1: `.local/recheck-scope-k2.json.out` (`run:agent-4e3334f5`)
- Stopped `partial` at `2/4` docs, `2/4` searches, `7/10` model calls (`130.8s`/`180s`). Only `run_incomplete` blocked both `gate` and `t05Gate`.
- **Premature finish**: the planner prompt explicitly instructed stopping after opening 2 distinct papers + `seek_challenge` despite remaining budget and unresolved gaps (missing quantitative significance/Bayes factor, missing MIRI event/date, unresolved overlap).
- **Mid-citation truncation**: `chunkText` split on naive `/(?<=[.?!])\s+/`, breaking inside `(Domagal-Goldman et al.` (`anc:7f1e91878d0a543a`), and capped at `460` chars with hard slicing.
- **Passage starvation**: `extractPassagesFromRecord` capped each source at `12` passages, and `selectBalancedT05Passages` capped **all sources combined** at `12` (6 per doc for 2 docs) with no reserved slots for quantitative results, event/date/ID methods, reuse/challenge passages, or cross-source bibliographic mappings. `QUANT_SIGNAL_RE` also missed terms like `Bayes factor`, `ln B`, `upper limit`, `posterior`, `sigma` with spaces, and `10 − 5`.
- **Unresolved overlap**: `originMatch.ts` rightly rejected unexpanded shorthand `sourceLabel` (`right sourceLabel is not independently validated against the cited source anchor.`) because no verified bibliographic mapping anchor bridged the shorthand alias to the cited source's DOI/arXiv/author+year.

### Run 2: `.local/recheck-scope-other.json.out` (`run:agent-4fb17a5b`)
- Stopped `partial` at `2/4` docs, `4/4` searches, `9/10` model calls (`154.3s`/`180s`) after planner step 7 timed out (`CODEX_TIMEOUT: 14340ms`). Only `run_incomplete` blocked both gates; `competingInterpretationFound: false`.
- **Broken arXiv ID lookup**: searching `"1706.03762"` went through `buildArxivSearchQuery` text search instead of `id_list=1706.03762` and returned `0` results from arXiv.
- **Relevance-blind candidate ranking**: both `searchAcademicSources` and `candidateSummary` sorted solely by OA/PDF URL preference (and citation count), burying exact-title Crossref-only matches beneath unrelated arXiv PDFs (`Universal Transformers`, `Weighted Transformer`, `Human Evaluation of English-Irish...`, `CNN Is All You Need`). As a result the answer led with unrelated `Universal Transformers` delta results while the target paper was never opened.
- **Quantitative metric coverage**: `QUANT_SIGNAL_RE` missed benchmark scores like `BLEU ... 28.4` and spaced PDF decimals like `0 . 5 points`.
- **Tight planner turn timeout**: step 7 launched with `14340ms` left before `t05ReserveMs` and timed out.

## Changes implemented (strictly generic, zero gate relaxation)

1. **`backend/src/search.ts`**
   - `extractArxivIdFromQuery` / `extractDoiFromQuery` detect explicit identifiers inside queries; `searchAcademicSources` uses arXiv `id_list=` for explicit arXiv IDs (pure ID queries return the `id_list` lookup directly; mixed queries merge `search_query` results and retain `id_list` hits if the secondary query fails).
   - `scoreCandidateRelevance` scores explicit ID matches (`+100`), quoted or embedded exact-title matches (`+50..+80`), and non-stopword term overlap in title (`0..40`) and abstract (`0..10`). `searchAcademicSources` sorts by relevance first with URL accessibility and citation count as tie-breakers.

2. **`backend/src/research.ts`**
   - `splitSentencesPreservingAbbreviations` avoids splitting inside parentheses/brackets or after scholarly abbreviations (`et al.`, `Fig.`, `Eq.`, `Sec.`, `e.g.`, `i.e.`, single-letter initials). `chunkText` raises default `maxLen` to `560` (keeping single sentences intact up to `700`) and uses `splitLongSentenceSafely` to split oversized sentences at clause/whitespace boundaries outside parentheses. `inspect_passage` excerpt cap raised `360 -> 560`.
   - Expanded `QUANT_SIGNAL_RE` + `hasQuantitativeSignal` (statistical/evidence terms, spaced PDF decimals, benchmark scores paired with numeric values) and added `EVENT_DATE_SIGNAL_RE` / `hasEventOrMethodIdSignal`.
   - Added `hasCrossSourceReference` (matches DOI, base arXiv ID, normalized title >= 24 chars, or first-author surname + year allowing `et al.`) and `classifyPassageHints` (`quantitative`, `event`, `reuse`, `reference`). Bibliography chunks remain strictly excluded from `isPrimaryCandidatePassage`, from `quantitative`/`event`/`reuse` hints, and from the primary diversity passes unless matched as an explicit cross-source reference mapping.
   - `extractPassagesFromRecord` (agent default `20`, baseline/default `8`) and `selectBalancedT05Passages` (planner `16`, T05 `20`) reserve distinct slots per source for primary-eligible, already-cited, quantitative, event/date/ID, reuse/challenge, and cross-source reference passages; `openUrl` retroactively surfaces cross-source reference passages across already-opened sources when a new source is ingested.
   - Planner `candidateSummary` ranks by `scoreCandidateRelevance` first (top `12`, exposing `relevance`, `exactIdMatch`, `exactTitleMatch`), computes `COVERAGE_HINTS`, replaces the premature 2-paper stop directive with evidence-driven exploration while budget remains, and yields cleanly to T05 extraction when `limits.deadlineSeconds >= 60 && remainingMs() - t05ReserveMs < 15_000`.
   - `t05Prompt` directs the model to use `passageHints`, prefer complete clean sentences with concrete methods/quantitative results, ground `sourceLabel` verbatim in both claimer and cited source excerpts (via `reference` passages rather than unexpanded shorthand aliases), and report missing studies/metrics/overlap honestly in `unknowns`.

## Checks actually run

| Command | Exit | Result |
|---|---|---|
| `node --experimental-strip-types --test tests/t05LiveFollowup.test.ts` (in `backend/`) | 0 | **5/5 pass** (`360.3 ms`) |
| `npm run typecheck` (in `backend/`) | 0 | **0 TypeScript errors** |
| `npm run build` (in `backend/`) | 0 | **Clean build** |
| `npm test` (in `backend/`, with `set -o pipefail`) | 0 | **205 tests: 205 pass, 0 fail, 0 skipped, 0 todo** (`3143.8 ms`) |
| `git diff --check` (repo root) | 0 | **No whitespace/conflict issues** |

## Bugs caught and fixed during verification

1. In `extractPassagesFromRecord`, the diversity pass could pick a `References` chunk on a short fixture when other sections hit the per-group cap; updated to skip bibliography chunks during both main passes (only allowing them via the explicit `otherSourceRefs` slot or last-resort fallback).
2. In `hasCrossSourceReference`, `[^.;]{0,60}` stopped at the period in `et al.`; updated to `(?:\bet\s+al\.|[^.;]){0,60}`.

## Remaining risks and next step

- No live run was executed in this task (per instructions). Next step: manager runs fresh live checks on both K2-18 b and the targeted numerical question (e.g. Transformer BLEU) to confirm whether: (a) the exact original study is now found and opened first via `id_list=` + relevance ranking, (b) missing quantitative/event/reference passages are recovered cleanly without mid-citation truncation, (c) the planner explores remaining budget when gaps persist, and (d) `answer` improves without relaxing any scope/overlap/gate checks.
- Two-column PDF reading order / extraction quality in `backend/src/sources/pdf.ts` remains outside this task's scope and may still affect messy multi-column excerpts (e.g. margin stamps like `arXiv:1807.03819v3` or PDF ligature spacing like `insu ffi cient` / `0 . 5`).
- `originMatch.ts` and `t05Verification.ts` remain intentionally strict and unchanged: unresolved overlaps remain `unknown`, and incomplete/partial runs remain `blocked`.
