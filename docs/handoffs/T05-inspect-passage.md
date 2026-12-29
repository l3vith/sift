# T05 planner inspection & challenge blocker attribution repair

29 December 2026 · **Repaired the quote-less `inspect_passage` mismatch reproduced in `.local/runs/run_agent-0d04c8e6/run.json` (K2-18 b pages 1 & 15) and `.local/runs/run_agent-82dcb025/run.json` (Evolved Transformer page 8), added duplicate-retry suppression, and corrected `challenge_query_failed` misattribution for `"partial"` challenge searches without masking true failures or relaxing gates. Verified offline: `211/211` backend tests, `typecheck`, `build`, and `git diff --check` exit 0.**

## Owned paths

- [`backend/src/research.ts`](../../backend/src/research.ts) — added `inspectRecordSection` (bounded unanchored page/section extraction from existing PDF/HTML records, prioritizing unextracted chunks and labeled numerical table context), duplicate-retry guards (`failedInspectPassageKeys`, `inspectedSectionKeys`), prompt surfacing of `lastInspectedPassageIds`, updated planner prompt policy, and `"challenge_query_partial"` blocker attribution for `challengeSearchStatus === "partial"` in both `gate` and `t05Gate`.
- [`backend/tests/t05InspectPassage.test.ts`](../../backend/tests/t05InspectPassage.test.ts) — 6 focused offline regression tests using `pdf-lib`, synthetic HTML, and mocked fetchers/Codex client.
- [`docs/handoffs/T05-inspect-passage.md`](T05-inspect-passage.md) — this handoff note.

No edits were made to `runStore.ts`, `search.ts`, `sources/`, `t05Verification.ts`, `originMatch.ts`, `web/`, `docs/HANDOFF.md`, existing tests, or config. No live calls, secrets, commits, or pushes were used.

## Root causes diagnosed

1. **Quote-less `inspect_passage` mismatch (`run_agent-0d04c8e6` steps 5–6; `run_agent-82dcb025` step 5)**
   - The planner prompt instructed the agent to use `inspect_passage` to inspect unextracted pages/sections, where the model cannot yet know a verbatim quote.
   - The handler blindly passed `next.quote` (`""`) into `createSourceAnchor`, which failed with `INVALID_LOCATOR: PDF anchor quote must be non-empty.` twice in `run_agent-0d04c8e6` (pages 1 and 15 of `2504.12267v1`, before step 7 timed out at `24999ms`) and once in `run_agent-82dcb025` (page 8 of `1901.11117v4`, which holds Table 4 results context).
2. **`challenge_query_failed` misattribution (`run_agent-0d04c8e6` step 4)**
   - **Not caused by the subsequent step 7 planner timeout.**
   - Step 4 `seek_challenge` had `status: "partial"` with `2` new leads (`4` total from Crossref; arXiv returned `empty`; OpenAlex returned HTTP 429 `RATE_LIMITED`). `gate.challengeQueryStatus` was `"partial"` and `trace.redacted.json` recorded `CHALLENGE_PARTIAL`.
   - Both `t05Gate` and `gate` mapped every `challengeSearchStatus !== "completed"` directly to `"challenge_query_failed"`, mislabeling a partial search with usable leads as a failed query.

## Changes implemented

1. **Bounded real page/section inspection (`inspectRecordSection` in `backend/src/research.ts`)**
   - For quote-less (`!next.quote.trim()`) `inspect_passage` calls on already-ingested PDF or HTML records, extracts up to `6` bounded (`>= 20` and `<= 560` chars) real candidate passages directly from the existing record (`record.pdf.pages` or `record.html.sections`).
   - Reuses existing `passageId`s when a chunk already exists in `passageById`, prioritizes previously unextracted chunks and labeled numerical table context (`Table N` / `Tab. N` with numbers), preserves reading order among selected chunks, and uses the record's exact `section.heading` for HTML.
   - **No fabricated anchor or evidence**: never calls `createSourceAnchor`/`replaySourceAnchor`, never adds to `verifiedAnchorsById` or `verifiedCitations`, logs `stage: "extract"` (unanchored), and omits `PASSAGE_VERIFIED` from the trace span.
   - Invalid locators (bad/out-of-range PDF page, unsupported layout, empty page, missing/ambiguous HTML heading, non-PDF/HTML source) still fail cleanly with explicit `unverified_anchor` gaps and no fabricated output.
   - Pins `lastInspectedPassageIds` (max 6) at the front of the next planner turn's `PASSAGES` block (capped at 18 total so prompt size stays bounded and multi-source balance is preserved).
2. **Strict quote verification retained & identical failed retries skipped**
   - Non-empty `quote` in `inspect_passage` and all `finish` citations continue to require strict `createSourceAnchor` + `replaySourceAnchor` verification.
   - Tracks `failedInspectPassageKeys` (`sourceId::locatorKind::normalizedTarget::normalizedQuote`) so repeating an identical failed `inspect_passage` call is `skipped` with no duplicate `unverified_anchor` gap.
   - Tracks `inspectedSectionKeys` so repeating an identical quote-less inspection of an already-inspected page/section with no unseen chunks is `skipped` (keeping existing passage IDs surfaced in `PASSAGES`) without adding a failure or gap.
   - Updated the planner prompt line for `inspect_passage` to match the real contract.
3. **Challenge blocker attribution**
   - Both `gate` and `t05Gate` now emit `"challenge_query_partial"` when `challengeSearchStatus === "partial"` (keeping both gates strictly `"blocked"` and `runStatus` `"partial"`, never masking partial coverage as passed).
   - True failures (`"failed"` / `"canceled"`) continue to emit `"challenge_query_failed"`.
   - Unchanged: inaccessible DOI opens continue to emit `FETCH_FAILED` actions and explicit `unavailable_source` gaps (`run_agent-82dcb025` step 6).

## Checks actually run

| Command | Exit | Result |
|---|---|---|
| `cd backend && npm run typecheck` | 0 | 0 TypeScript errors |
| `cd backend && npm run build` | 0 | Clean build |
| `cd backend && node --experimental-strip-types --test tests/t05InspectPassage.test.ts` | 0 | **6/6 pass** (`484.5 ms`) |
| `cd backend && npm test` | 0 | **211/211 pass, 0 fail, 0 skipped, 0 todo** (`3018.7 ms`) |
| `git diff --check` | 0 | Clean |

### Test coverage in `backend/tests/t05InspectPassage.test.ts`
1. Quote-less PDF page 3 inspection returns real unanchored labeled numerical table context (`Table 4`, `28.4`, `29.8`), surfaces it in the next planner prompt, skips duplicate quote-less inspection, fails once and skips retry on out-of-range page `99` and bogus non-empty quote (`2` `unverified_anchor` gaps total), fabricates `0` anchors during inspection, and strictly replay-verifies a verbatim citation from page 3 on `finish`.
2. Quote-less HTML section inspection (case-insensitive heading lookup) returns real unanchored section passages with exact record heading, fails cleanly listing available headings on nonexistent section, and skips identical failed retry.
3. Inaccessible DOI candidate (`10.65215/r5bs2d54`) preserves `FETCH_FAILED` action and explicit `unavailable_source` gap with `gate.status === "blocked"`.
4. Partial challenge search (`OpenAlex` HTTP 429 + `Crossref` 2 new leads) emits `"challenge_query_partial"` (not `"challenge_query_failed"`) while keeping both `gate` and `t05Gate` blocked.
5. Failed challenge search (HTTP 500, 0 leads) continues to emit `"challenge_query_failed"` on both gates.
6. Planner timeout (`CODEX_TIMEOUT`) after a completed challenge search does not emit any challenge blocker.

## Integration follow-up / remaining notes

- **`backend/src/runStore.ts` (outside owned files)**: add `"challenge_query_partial"` to `TRACE_ALLOWED_GATE_BLOCKERS` so `trace.redacted.json` retains that blocker alongside `"run_incomplete"` (currently `sanitizeRedactedTrace` strips unknown blocker strings while retaining `gateStatus: "blocked"` and the `seek_challenge` span `status: "partial"`, `count: 2`, `reasonCode: "CHALLENGE_PARTIAL"`).
- No live rerun was executed in this task; manager should verify both K2-18 b and the Transformer BLEU prompt live when ready.
