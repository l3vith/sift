# T05 origin matching handoff

## Task
- **ID:** T05 deterministic origin matching
- **Owned files only:** `backend/src/originMatch.ts`, `backend/tests/originMatch.test.ts`, `docs/handoffs/T05-origin.md`
- **No other files edited.** No dependencies, commit, push, or delegation.

## Exported contract (preserved)
```ts
export interface ObservationProposal {
  sourceRevisionId: string;
  anchorIds: string[];
  instrument?: string;
  eventId?: string;
  eventDate?: string;
  sample?: string;
  programId?: string;
  analysisOf?: string;
  reuseOfSourceRevisionId?: string;
  reuseQuote?: string;
  sourceLabel?: string;
}

export type OriginMatchStatus = "shared" | "distinct" | "unknown";

export interface OriginMatchResult {
  status: OriginMatchStatus;
  anchorIds: string[];
  reason: string;
}

export function matchOrigins(
  left: ObservationProposal,
  right: ObservationProposal,
  anchors: readonly Anchor[],
): OriginMatchResult
```

Imports only `Anchor` from `../../shared/types.ts` and `normalizeMatchText` from `./sources/normalize.ts`.

## Fixes applied
1. **Test #9 fixture bug fixed (`backend/tests/originMatch.test.ts`):** `orig-a` previously omitted `T-001`, so validation failed on `right eventId is not grounded` before exercising the DOI mismatch check. `orig-a` now grounds `T-001` and `2023-06-01`, so the test strictly verifies `not independently validated` for a mismatched `sourceLabel` DOI.
2. **Test #12 conflicting identity bug fixed (`backend/src/originMatch.ts`):** `citesDifferentSourceIdentity` previously skipped conflicting identifiers when `distinct.includes(labelNorm)` was true. Replaced with `findConflictingIdentifiersInSentence` (plus pre-check on `reuseQuote`), normalizing DOIs (`doi:` / `doi.org` URLs), arXiv IDs (preserving version suffixes), and HTTP(S) URLs, and failing closed to `unknown` whenever any non-matching source identifier appears in the reuse sentence or quote.
3. **Structured explicit observation reuse parser (replaces generic regex cue window):**
   - `hasExplicitObservationReuseTargetingLabel` splits anchor text into sentences (preserving DOIs, abbreviations, decimals, and quoted spans) and parses the token sequence targeting `sourceLabel` within a single sentence.
   - Accepts active reuse verb/nominal phrases (`reuse`, `reanalyze`, `reprocess`, `use`, `obtain`, `draw on`, `based on`, `reanalysis of`, etc.), passive voice (`dataset ... from <label> was reanalyzed`), and `same <observation-noun> as [in] <label>`, requiring an explicit observation/data noun in the object slot.
   - Rejects methods-only reuse (`method`, `pipeline`, `code`, `model`, `protocol`, `algorithm`, etc.), replication/comparison/mention-only citations, `new`/`independent`/`own`/`separate`/`distinct` data modifiers, cross-sentence bleed, and arbitrary `reuseQuote` values that neither state reuse targeting `sourceLabel` nor match the cited source's own verified direct anchor verbatim.
4. **Independent cited-anchor validation and boundary safety:**
   - Removed the fallback matching `sourceLabel` against `cited.proposal.sourceRevisionId` and removed URL substring matching (`.includes()`). Cited identity must match extracted normalized identifiers or strict boundary-checked text in the cited source's own verified direct anchor.
   - Added identifier/word boundary checks in `findValueMatches` to prevent collisions such as `T-1` vs `T-10` or `10.1234/orig.2024` vs `10.1234/orig.20240`.
   - Kept `rawExcerpt` and `normalizedMatch` separate instead of concatenating them into one string.
   - Preserved arXiv version suffixes so `v1` and `v2` do not match.
5. **Fail-closed safety checks:**
   - Rejects partial reuse bundles (missing any of `reuseOfSourceRevisionId`, `sourceLabel`, `reuseQuote`), self-referential reuse, and circular mutual reuse (A reuses B and B reuses A).
   - Rejects reuse claims that conflict with grounded `eventId`, `eventDate`, `sample`, or `instrument` fields (`unknown`, never `shared`).
   - Rejects duplicate anchor IDs (in anchor list or proposal), invalid/whitespace/control-char `sourceRevisionId`, missing locators, unverified/indirect anchors, and empty excerpts.
   - Negation/contrast/strict-ambiguity checks operate per sentence; modal hedges (`may`, `might`, `could`, etc.) operate per local clause so a downstream finding hedge in another sentence/clause does not void a grounded reuse statement.
   - Normalizes exact calendar dates (`YYYY-MM-DD`, `YYYY/MM/DD`, `YYYYMMDD`, `Month D, YYYY`) so equivalent dates are not flagged `distinct` and count as consistent scope when `eventId` matches; invalid/ambiguous/coarse dates fail closed to `unknown`.
   - Program-only matches (with or without same instrument/date) remain `unknown`.

## Event identity consistency fix (reproduced T-001 vs T-002 regression)
- **Root cause:** `hasGroundedReuseCitation` verified that `sourceLabel` matched the cited source's DOI and that `reuseQuote` contained an observation reuse statement, while `findConflictingScopeForReuse` only compared `proposal.eventId` values. When `src:copy` omitted `eventId` in its proposal, a reuse passage stating `We reuse observation T-002 from doi:10.1234/orig.2024` against `src:orig` (`measured observation T-001 with MIRI.`) returned `shared` in both argument orders.
- **Fix (`backend/src/originMatch.ts`):**
  1. Preserved cased normalized text (`casedText`) alongside `rawText` and lowercased `text` in `TextEntry`, and used `normalizeTextWithMap` / `rawSliceForNormalized` from `./sources/normalize.ts` to inspect raw reuse sentences without losing case or en-dash/em-dash delimiters.
  2. Added `extractScopedIdentities` and `checkReuseEventIdentityConsistency` to extract explicit `event`, `dataset`, and `sample` identities directly from the reuse passage and cited/claimer anchors across formats (`T-001`, `OBS_001`, `T.001`, `EVT:2024_01`, `#12`/`12`, `T001`, `2024-01`, `2024/01`, `observation no. 2`, single uppercase letters `A`–`Z`, Roman numerals `II`–`XII`, standalone prefixed IDs like `OBS-7781`, `DS-10`, `S-10`). Masks DOIs/arXiv IDs/URLs, skips ISO dates and unit-followed numbers, avoids matching inside consumed IDs (e.g. `EVT:2024_01` or `K2-OBS-1`), and checks single uppercase letter IDs before lowercase stopword filtering.
  3. Enforced consistency inside `hasGroundedReuseCitation` per matched `(labelMatch, quoteMatch, sentence)` candidate:
     - Preserves `"reuse claim conflicts with grounded observation fields: ..."` when grounded proposal fields themselves conflict.
     - Detects explicit mismatches even when one or both proposals omit `eventId`, failing closed to `unknown` in both orders.
     - Fails closed to `unknown` on ambiguous multi-event references (`and`, `,`, `/`, `or`, en-dash/em-dash range, `to` range, embedded conflicting quote, conflicting sentences with generic `reuseQuote`, or multi-event cited anchor without unique disambiguation).
     - Allows explicit single-event disambiguation when `cited.proposal.eventId` pins which event of a multi-event cited anchor is represented and the reuse passage explicitly names that same event.
     - Removes early loop `break` on `linked` so conflicting reuse sentences matching the same `reuseQuote` fail closed.
     - Fixes `textContainsCue` so `"no. <number>"` (e.g. `"observation no. 2"`) is not treated as negation `"no"`.
  4. Widened `tokenizeSentenceWithTarget`, `isIdLikePostNounToken`, and passive-voice ID skipping in `hasExplicitObservationReuseTargetingLabel` so alternative ID formats and parenthetical `(event T-002)` IDs are parsed and checked.
  5. Uses `casedSentenceText` (normalized offsets) for `hasExplicitObservationReuseTargetingLabel` and `rawSliceForLowerNormalized` for `extractScopedIdentities`.

## Verification run
- `node --experimental-strip-types --test backend/tests/originMatch.test.ts`  
  **Exit 0** — 29/29 pass (original 25 tests preserved + reproduced `T-001` vs `T-002` regression in both orders with omitted `eventId`, real HTML `Methods` anchor regression + `T-001` true positive in both orders, 28 alternative ID format positive/adversarial cases in both orders, and 12 ambiguous/disambiguated multi-event cases in both orders).
- `npm --prefix backend run typecheck`  
  **Exit 0** — 0 TypeScript errors.
- `npm --prefix backend run build`  
  **Exit 0** — compiled cleanly; smoke-tested compiled `backend/dist/backend/src/originMatch.js` on reproduced `T-001` vs `T-002` in both orders (`unknown`, `anchorIds: ['src:copy', 'src:orig']`).
- `node --experimental-strip-types --test --test-name-pattern="compileEvidenceGraph integrates real matchOrigins" backend/tests/t05.test.ts`  
  **Exit 0** — 1/1 pass.
- Unrelated failures observed in another agent's file (NOT edited): `node --experimental-strip-types --test backend/tests/t05.test.ts` reported 3 failures (`ReferenceError: claimNumSeq is not defined` at `backend/src/t05Verification.ts:1082:7` in 2 tests, and `NUMBER_BINDING_MISMATCH` assertion in `backend/tests/t05.test.ts:1991:10`).

## Risks / notes
- Strict single-sentence conflict check rejects a reuse sentence that contains a second distinct URL/DOI alongside the cited target (conservative fail-closed behavior).
- Cross-category check rejects a reuse passage naming an event ID (e.g. `observation T-002`) when the cited anchor only names a different dataset ID (e.g. `dataset DS-77`).
- No changes made outside the three owned files (`backend/src/originMatch.ts`, `backend/tests/originMatch.test.ts`, `docs/handoffs/T05-origin.md`).
