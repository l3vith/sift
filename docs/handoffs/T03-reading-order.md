# T03 PDF reading order fix

29 December 2026 · Conservative column-aware reading order for `backend/src/sources/pdf.ts`.

## Owned and changed paths

- `backend/src/sources/pdf.ts` — replaced global fixed-tolerance line sorting (`lineTol = 0.012`) with overlap/scale-adaptive horizontal line grouping, local horizontal run segmentation, conservative vertical gutter detection, full-width band preservation (headers, titles, abstracts, figures, captions, headings, footers), independent per-column line grouping (preventing cross-column subscript jumps on staggered baselines), 3+ column / table false-positive guards, and stricter printed-folio detection for plot axis ticks and `page N` suffixes.
- `backend/tests/pdfReadingOrder.test.ts` — deterministic offline tests for mixed 2-column pages (including tight captions, mid-page headings, staggered baselines with subscripts, footer peeling, reload/replay, and cross-column rejection), single-column/table/sparse/3-column controls, rotated single-column and 2-column pages, and real PDF checks for `/tmp/2505.13407.pdf` p2 and `/tmp/2504.12267.pdf` p3 (gracefully skipped if absent).
- `docs/handoffs/T03-reading-order.md` — this report.

No other files, dependencies, tests, shared contracts, or T05 gates were modified. `EXTRACTOR_VERSION` remains `"sift-ingest-v1"` and `EXTRACTED_RECORD_VERSION` remains `1` in `backend/src/sources/types.ts` (unowned); changed PDF text order deterministically updates `recordDigest` and anchor IDs while preserving all T03 contracts, normalized word bounding boxes `[0, 1]`, and replay integrity checks.

## Root cause

1. **Global baseline sorting interleaved columns:** Sorting all words by `baselineY` across the full page merged left- and right-column lines into shared lines (reproducing `'Near Infrared Im- ∆ ln Z < 1, statistically'` on `/tmp/2505.13407.pdf` p2).
2. **Fixed `lineTol = 0.012` merged tight caption lines:** On `/tmp/2505.13407.pdf` p2, the `Fig. 1.` caption line spacing was `0.0118` (< `0.012`), scrambling all three caption lines together (`Fig. Spec, 1. ...`).
3. **Staggered left/right baselines jumped subscripts across columns:** Left and right column lines offset by ~`0.0046` fused during whole-page line grouping, pulling right-column subscripts (`M1`, `M0`, `CH4`, `CO2`, etc.) onto wrong lines.
4. **Plot axis ticks triggered false printed folios:** Standalone 4-digit y-axis tick values inside `0.08 < avgY <= 0.12` (e.g., `3250` on `2505.13407` p2, `3300` on p3, `000080` on `2504.12267` p4) outranked trailing `Article number, page N` footers.

## Algorithm summary

1. **Scale-adaptive line grouping (`groupIntoRawLines`):** Groups words using vertical box overlap (`>= 0.45 * minH`) or bounded baseline proximity (`<= clamp(0.35 * maxH, 0.003, 0.0085)`), promoting line anchors from short leading superscripts/subscripts to normal-height host text, and weighting horizontal adjacency so subscripts stay attached to their host line.
2. **Horizontal run separation (`mergeConnectedRuns`):** Chains horizontally connected words (`gap <= max(0.012, 1.8 * typicalIntraLineGap)`) on tight baselines before searching for a gutter so full-width captions/titles remain continuous spanning barriers while staggered two-column prose lines never fuse.
3. **Dominant gutter detection (`findDominantGutterFromRuns`):** Scans `x ∈ [0.34, 0.66]` across 100 vertical slices (`y`-bins) for a vertical channel supported by `>= 5` coexisting slices with text on both sides and no crossing runs.
4. **Horizontal band segmentation & conservative validation (`tryOrderTwoColumnBand`):**
   - Spanning runs split the page into horizontal bands kept full-width in top-to-bottom order.
   - Each non-spanning band is split into left/right item pools, each line-grouped independently.
   - Leading/trailing single-sided header/footer lines separated by a clear vertical gap (e.g., `Article number, page 2`) are peeled outside the columns.
   - A band is emitted column-by-column only if both sides meet prose thresholds (`>= 4` lines, `>= 16` words, width `>= 0.18`, avg words/line `>= 2.8`, median words/line `>= 3`, alphabetic word fraction `>= 0.55`, vertical overlap `>= 0.05`, `>= 2` overlapping rows, gutter clearance `>= max(minGutterWidth, 1.8 * typicalGap)`) and neither side has a persistent internal column split (guard against 3+ column layouts and tables).
   - Emits `MULTI_COLUMN_LAYOUT` (`severity: "info"`) describing whether words were ordered column-by-column or left line-sorted (`may interleave columns`).
5. **Folio detection (`detectPrintedFolio`):** Recognizes trailing explicit `page N` / `p. N` labels (`score: 100`) and restricts unlabeled standalone numbers to outer margins (`avgY <= 0.08 || avgY >= 0.92`), rejecting leading-zero tokens and `>= 1000` bare integers.
6. **Box & offset preservation:** Word `box` coordinates from `viewport.convertToViewportPoint` are never mutated; `lineIndex`, `wordIndex`, `rawText`, and `normalizedText` are emitted strictly from the reordered lines so `createSourceAnchor` and `replaySourceAnchor` remain consistent.

## Verification

| Check | Command | Result |
|---|---|---|
| Typecheck & build | `cd backend && npm run typecheck && npm run build` | Exit 0 |
| PDF reading order & T03 source tests | `cd backend && node --experimental-strip-types --test tests/pdfReadingOrder.test.ts tests/sources.test.ts` | Exit 0 — **12/12 passed** (`1129.6 ms`, 0 skipped) |
| Diff whitespace hygiene | `git diff --check -- backend/src/sources/pdf.ts backend/tests/pdfReadingOrder.test.ts` | Exit 0 |
| Real PDF: `/tmp/2505.13407.pdf` p2 | Verified in `pdfReadingOrder.test.ts` against `pdftotext` | `printedFolio: "2"` (`folioMatchesPage: true`); `Fig. 1.` caption intact before `2. Data`; left column + footnote before right column (`We follow Trotta (2008)` → `PLATON.` → `SCARLET.`); footer `Article number, page 2` last; `Defining ∆ ln Z ≡ ln Z M1 − ln Z M0` intact; valid same-paragraph phrase `one with both but excluding MIRI, one without DMS / DMDS` matches; cross-column spurious phrase `Near Infrared Im- ∆ ln Z < 1, statistically` rejected (`INVALID_LOCATOR`); reload & replay pass. |
| Real PDF: `/tmp/2504.12267.pdf` p3 | Verified in `pdfReadingOrder.test.ts` against `pdftotext` | `printedFolio: "3"` (`folioMatchesPage: true`); left column precedes right column (`and to provide an independent line of evidence.` → `2. OBSERVATIONS AND DATA REDUCTION` → `2.1. JExoRES Pipeline`); cross-column spurious phrase `abiotically produced and to provide an independent line of evidence.` rejected (`INVALID_LOCATOR`); anchors (`2.4- σ`, `JWST GO Program 2722`, `F560W` / `FASTR1`) reload & replay pass. |
| Real table pages (non-split check) | Spot-checked via `extractPdfSource` + `pdftotext` | `2505.13407` p9 (numeric posterior table) kept line-sorted with honest `"may interleave columns"` warning; `2504.12267` p9 (`Table 2`) not falsely split into columns. |
| Full backend test suite | `cd backend && npm test` (run prior to final `pdfReadingOrder.test.ts` addition) | Exit 1 — **176 pass, 1 fail, 9 todo**: unrelated pre-existing/concurrent failures (`tests/research.test.ts:621` HTML `inspect_interval` assertion; `tests/t05ScopeAudit.test.ts` 9 `# pending fix` TODO probes). All other suites including `sources.test.ts` passed. |

## Limitations and notes

- **No vector ruling-line / visual figure segmentation:** Only text geometry from `page.getTextContent()` is inspected. Multi-column plots/axis ticks above captions stay in standard top-to-bottom order; rotated y-axis tick text inside embedded figures is not re-oriented.
- **Ambiguous 3+ column / dense prose tables:** Layouts with 3+ balanced columns (e.g., synthetic page 4 control and `2505.13407` p9) conservatively decline a 2-column split and retain the `"may interleave columns"` warning. A two-column comparison table containing long prose cells without ruling lines could still resemble two prose columns.
- **Ligature & slash spacing unchanged:** `pdf.js` emits tokens like `"di"`, `"ff"`, `"erences"` and `"DMS"`, `"/"`, `"DMDS"` as separate runs; `buildPageTextFromWords` still joins words with single spaces (`normalize.ts` untouched).
- **Extractor version string unchanged:** Because `backend/src/sources/types.ts` was outside owned scope, `EXTRACTOR_VERSION` remains `"sift-ingest-v1"`. Previously persisted `ExtractedSourceRecord` JSON files remain self-consistent for replay; newly extracted multi-column PDFs get updated `recordDigest` values reflecting the corrected reading order.
- **Unrelated repo state:** Did not modify `research.test.ts`, `t05ScopeAudit.test.ts`, `docs/HANDOFF.md`, or any T05 files. Live T05 rerun and gate decision remain with the supervisor/integration owner.
