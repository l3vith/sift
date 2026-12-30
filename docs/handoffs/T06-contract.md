# T06 live frontend contract

30 December 2026 · frontend contract owner · browser and packaged live path checked; T06 partial

## Scope

`shared/live.ts` supplies the wire types consumed by `web/src/liveProtocol.ts`, `web/src/useLiveInvestigation.ts`, `web/src/liveGraph.ts`, and `web/src/liveReplay.ts`. It keeps the existing evidence records in `shared/types.ts` and deterministic cut/origin summaries in `shared/engine.ts`; it does not redefine the evidence model.

The API surface covers proposal, plan revision, approval, asynchronous start, cancellation, event replay, run listing, run detail, and anchor inspection. `/runs/execute` starts with `{stream:true}` and returns a queued run ID. Event frames carry ordered research records and a terminal done payload. Detail responses carry the versioned snapshot and the answer, citations, gates, comparisons, unknowns, and cuts tied to that snapshot. Anchor inspection uses stored records and may report unavailable context.

The browser bundle keeps saved and active runs distinguishable with `live`, and summaries expose title, status, question, start time, and verified citation count. Event records allow the live progress fields (`action` and metrics) while retaining the shared `RunEvent` base contract.

Live export receipts use the stable identifier `sift.investigation.v1`. Replay validates the snapshot and deterministically recomputes bounded cuts offline.

## Verification

- Browser checks at 1400px and 390px opened a saved citation at its recorded page 12 URL. Keyboard selection moved focus to the evidence canvas; Back to chat restored focus to the selected cited sentence.
- Browser receipt download for `run:agent-b24ce41c` replayed through the web CLI with 2 clauses and 4 cuts.
- A fresh ResNet investigation (`run:agent-876127ba`) was proposed and approved at plan revision 2 in the browser. Real SSE reconnect resumed at event ID 2 and streamed the remaining events. The run produced 6 cited clauses, reported telemetry `sent` and remained partial.
- The packaged debug Sift.app loaded 29 persisted runs. Its citation link opened `https://arxiv.org/abs/2505.13407#page=2`. A new packaged run (`run:agent-1d6875df`) completed proposal, plan PATCH, approval and execute; the client received streamed event 1. See [packaged bridge](T06-packaged-bridge.md).
- Web build and tests and backend build and tests passed after the locator, focus, historical-plan and stale-response fixes. Existing web build chunk-size and module-directive warnings remain.
- Earlier loopback route/wire checks covered proposal, revision, stale approval rejection, approval, queued start, reconnect, cancellation, unknown IDs, canonical saved history IDs and detail loading. The executor resume test delivered exactly event 2 after sequence 1. Manager API replay matched 15 stored anchors to their source records; both stored receipts replayed.
- Search reliability now fans out the same selected providers concurrently and orders results by configured provider before deduplication. An arXiv ID timeout can fall through to the text query while retaining the failure and partial status. Crossref parsing preserves multiple PDF URLs as alternatives; each remains subject to the existing protected fetch path. Provider failures are not suppressed.

## Open integration checks

Fresh live CLI evidence on 30 December: K2-18 b `run:agent-b24ce41c` was partial with 5 citations, 2 routes, a grounded primary source and competitor, 2 completed `inspect_passage` calls, a partial challenge search and planner timeout. Transformer `run:agent-045959e4` was partial with 7 citations and 0 routes after an inaccessible DOI and literal fallback. Both reported telemetry `sent`.

Later fresh runs: K2-18 b `run:agent-f4b89664` had 12 verified citations, 2 routes, a completed challenge search and unresolved overlap. Transformer `run:agent-6f6c073d` had 3 verified citations and 1 route; its first pass timed out before challenge search. Both reported telemetry `sent` and remained partial. T04 and T05 remain blocked pending clean runs that satisfy their gates; partial citations and routes do not pass those gates.

T06 remains partial. Browser and packaged-app `/runs` behavior are checked, but full rendering of an external PDF and actual media interval seeking remain unverified. The frontend now derives the locator URL from the stored source and anchor so a stale backend URL fragment cannot override the recorded PDF page or media interval. Historical saved plans are read-only: editing, approval and retry are unavailable until the user proposes and approves a fresh plan. Run-scoped request guards prevent late detail, stream, anchor and history responses from changing a newer selection.
