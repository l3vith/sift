# T03 media integrity fixes

29 December 2026 · T03 media correctness slice · Media cue duration and channel verification tightened for both anchor creation and independent replay; new offline regression suite added.

## Owned and changed paths

- `backend/src/sources/anchors.ts` — media cue creation now enforces strict known-duration bounds, validates cue record metadata and actual cue channel, rejects malformed requests/channels, and validates visual-frame record metadata, intervals, exact boundaries, and clip-relative source time.
- `backend/src/sources/replay.ts` — matching strict independent replay checks for cue durations, actual channel equality, malformed cue/media records, visual-frame bounds/clip-relative metadata, raw-excerpt consistency, and malformed locators.
- `backend/src/sources/cues.ts` — removed the +1000 ms tolerance from WebVTT/SRT/JSON duration warnings; rejects malformed channel, clip offset, and known-duration extraction metadata instead of emitting unverifiable records.
- `backend/src/sources/media.ts` — sidecar cue channel default no longer coerces explicit `null` to caption; invalid sidecar metadata is rejected by cue parsing and never becomes verified cues.
- `backend/tests/mediaIntegrity.test.ts` — new deterministic offline regression tests (4 tests) covering both manager reproductions, creation and independent replay rejection, altered channels, visual frames, exact boundaries with true positives, clip-relative source time, and malformed inputs/records.
- `docs/handoffs/T03-media-integrity.md` — this report.

No manifest, lockfile, contract, network, secret, commit, push, or delegation changes.

## Behavior fixed

1. **Known-duration verification (repro 1)** — WebVTT `5100–5800 ms` with `meta.mediaDurationMs=5000` can still be extracted with `CUE_EXCEEDS_DURATION` warning, but `createSourceAnchor` now rejects `endMs > durationMs` with `INVALID_LOCATOR`, and independent `replaySourceAnchor` rejects an out-of-duration locator even if an anchor was created when duration was unknown. Exact boundary `endMs === durationMs` remains verified. Clip-relative semantics are preserved: comparison uses file/clip-relative `endMs`, while `sourceTimeMs` may exceed duration when `clipStartSourceMs > 0`.
2. **Cue channel identity (repro 2)** — Caption-only cues verify only as `channel: "caption"` (or omitted request, which derives the actual channel). Requesting `"transcript"`, `"audio"`, `"visual_frame"`, bogus/null values, or a mixed-channel span fails creation. Replay rejects missing, `"audio"`, bogus, `"visual_frame"`, or altered channels with recomputed anchor IDs; replay also rejects cross-channel cue relabeling and cue locators carrying `frameTimeMs`.
3. **Visual frames and malformed inputs** — Creation and replay validate media record content kind, positive probe duration, non-negative clip offset, frame timestamp/dimensions/digest/source-time consistency, interval containing the frame, interval within duration, exact boundary handling, and frame raw-excerpt match. Malformed frames, malformed tolerance/timestamp requests, malformed cue/media records with recomputed digests, and malformed locator shapes never verify.
4. **No cross-subsystem breakage** — Non-cue records keep the existing `MISSING_CAPTIONS` code for interval actions; valid media-cue and frame indicators remain unaffected.

## Checks actually run and results

Environment: Node `v26.8.2`, `ffmpeg 9.0.1`, macOS.

| Check | Exact command | Exit | Result |
|---|---|---|---|
| Focused new suite | `cd backend && node --experimental-strip-types --test tests/mediaIntegrity.test.ts` | 0 | **4/4 passed** |
| Targeted regression | `cd backend && node --experimental-strip-types --test tests/research.test.ts tests/mediaIntegrity.test.ts tests/sources.test.ts` | 0 | **22/22 passed** |
| Typecheck | `cd backend && npm run typecheck` | 0 | Zero errors |
| Build | `cd backend && npm run build` | 0 | Clean build |
| Full offline suite | `cd backend && npm test` | 0 | **200/200 passed** |

All checks are offline deterministic tests; no live network or provider calls were made for this slice. The visual-frame test generates a tiny local MP4 with `ffmpeg` and cleans its temp directory.

## Unresolved risks and next step

- Existing caveats remain: live T05 gates are still blocked pending live credentials/evidence noted in `docs/HANDOFF.md`; this slice did not run live verification.
- Narrative handoff table in `docs/HANDOFF.md` is owned by the integration owner and was not edited.
- Next ready task: integration owner can review this slice alongside concurrent work and rerun full backend checks after merging.
