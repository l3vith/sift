# T04 · Future AGI Telemetry Handoff

Date: 29 December 2026
Owner: T04 telemetry implementation sub-agent
Status: Offline implementation and mock tests passed · **Live Future AGI export not verified (blocked on missing credentials)**

## Owned files

- `backend/src/telemetry.ts`
- `backend/tests/telemetry.test.ts`
- `docs/handoffs/T04-telemetry.md`

No manifest (`package.json` / lockfile), config, contract, engine, or other shared files were modified.

## Integration contract

```ts
export function createTelemetry(runId: string): {
  span(event: {
    action: string;
    startMs: number;
    endMs: number;
    status: string;
    count?: number;
  }): void;
  finish(): Promise<{
    status: "sent" | "missing_credentials" | "failed";
    traceId: string;
    events: unknown[];
  }>;
  traceId: string;
};
```

- Initialize `createTelemetry(runId)` **before** the first model call so the run gets a single 32-hex lowercase non-zero `traceId` shared across every child span and the root `sift.run` span.
- Pass Unix timestamps in milliseconds (`startMs`, `endMs`).
- `span()` ignores calls after `finish()` begins and never throws.
- `finish()` is idempotent (calling it multiple times sends at most one request and returns a cloned `events` array so caller mutations cannot corrupt stored results). It never throws; failures return `{ status: "failed", traceId, events }` so an investigation is never discarded due to telemetry failure.

## Documentation consulted (Context7 + official docs)

1. Context7 `/websites/futureagi` — `https://docs.futureagi.com/docs/cookbook/quickstart/instrument-and-verify`:
   - Endpoint: `POST https://api.futureagi.com/tracer/v1/traces` (no trailing slash).
   - Required headers: `X-Api-Key` (`FI_API_KEY`) and `X-Secret-Key` (`FI_SECRET_KEY`).
   - Required **resource** attributes (not span attributes): `project_name` and `project_type: "observe"`. Missing `project_name` on the resource returns HTTP `400`.
   - `fi.span.kind` values from `/docs/observe/features/manual-tracing/semantic-conventions`: `AGENT`, `LLM`, `RETRIEVER`, `EVALUATOR`, `TOOL`.
2. Context7 `/future-agi/future-agi` — `fi-collector/README.md`:
   - States Future AGI's collector handles OTLP HTTP protobuf, HTTP JSON (with or without gzip), and gRPC with identical usage accounting.
3. Context7 `/websites/futureagi` — `https://docs.futureagi.com/docs/observe/reference/export-formats`:
   - Notes the ingestion endpoint is an OTLP/traces write-only receiver (16 MiB cap) and recommends the traceAI SDK / OTLP protobuf or gRPC exporter.
4. OpenTelemetry OTLP/HTTP JSON specification (`opentelemetry.io`):
   - `traceId` (32 hex chars) and `spanId` / `parentSpanId` (16 hex chars) are hex strings.
   - `startTimeUnixNano` and `endTimeUnixNano` are decimal nanosecond strings (computed with `BigInt` to avoid floating-point loss).
   - `status.code`: `0` (unset), `1` (ok), `2` (error).

## Security, allowlists, and redaction

- **Server env vars only** (names only; values never logged or returned): `FI_API_KEY`, `FI_SECRET_KEY`, `FI_PROJECT_NAME`.
- If any of the three is missing or whitespace, `finish()` returns `{ status: "missing_credentials", traceId, events }` with **zero** network calls.
- If `FI_PROJECT_NAME` exceeds 128 characters or contains control characters, `finish()` returns `{ status: "failed", traceId, events }` with zero network calls.
- **No arbitrary endpoint env var**: endpoint is fixed to `https://api.futureagi.com/tracer/v1/traces` with `redirect: "error"` so credentials cannot follow redirects or hit unintended hosts.
- **Timeout**: `5_000 ms` `AbortController` timeout per export attempt; timer is cleared in `finally`.
- **Bounds**: `MAX_SPANS = 256` per trace (overflow increments `sift.dropped_spans` on the root span), `MAX_PAYLOAD_BYTES = 1_048_576` (1 MiB) outbound, and `MAX_RESPONSE_BYTES = 65_536` (64 KiB) inbound.
- **Strict field allowlisting**: `span()` reads only `action`, `startMs`, `endMs`, `status`, and optional `count`. Any extra properties (e.g., prompts, excerpts, URLs, headers, keys) are dropped.
- **Action allowlist** (lowercased, spaces/hyphens normalized to `_`; anything else becomes `"unknown"`):
  `plan`, `approve`, `search`, `open`, `open_source`, `fetch`, `fetch_source`, `ingest`, `follow_reference`, `inspect_passage`, `inspect_interval`, `seek_challenge`, `challenge`, `compare`, `compare_methods`, `check_overlap`, `verify`, `verify_anchor`, `evaluate`, `find_cut`, `model_call`, `synthesize`, `report`, `finish`, `cancel`, `retry`, `baseline`.
- **Status allowlist** (lowercased; `cancelled` normalized to `canceled`; anything else becomes `"unknown"`):
  `ok`, `success`, `complete`, `completed`, `partial`, `skipped`, `canceled`, `error`, `failed`, `timeout`, `blocked`, `rate_limited`, `invalid`.
- **`runId` sanitization**: allowed only when matching `/^[A-Za-z0-9._:-]{1,64}$/`, not matching secret-like prefixes, and not containing the configured `FI_API_KEY` or `FI_SECRET_KEY`; otherwise exported as `"redacted"`.
- **Timestamps and counts**: non-finite/negative values are clamped/sanitized; `endMs < startMs` clamps to `startMs`; `count` is truncated to a safe non-negative integer or omitted.
- **Response handling**:
  - Non-`2xx` responses cancel the body (bounded by the export `AbortSignal` so a stalled cancel cannot hang past `5_000 ms`) and return `status: "failed"`.
  - `2xx` responses check `Content-Type` (allows absent, `application/json`, or `text/plain`; rejects `text/html`, `application/x-protobuf`, etc.), enforce `Content-Length` validation/cap (`<= 65_536` bytes), and stream-read with a hard `65_536`-byte cap raced against the export `AbortSignal` (canceling oversized or stalled streams).
  - Empty `0`-byte bodies are accepted when `Content-Type` is not `application/json` (e.g., `200`/`202`/`204` with `null` body or empty `text/plain`). Empty `application/json` bodies fail closed as truncated JSON.
  - Non-empty bodies are decoded with fatal UTF-8 and strictly validated as an OTLP `ExportTraceServiceResponse` JSON object:
    - Accepts `{}` and `{ partialSuccess: {} }` (or snake_case `partial_success`).
    - Accepts zero rejections (`rejectedSpans` / `rejected_spans` equal to `0` or `"0"`, with optional string `errorMessage` / `error_message`).
    - Returns `status: "failed"` for any non-zero numeric or string `rejectedSpans` / `rejected_spans` (including int64 strings beyond `Number.MAX_SAFE_INTEGER`), malformed JSON, invalid UTF-8, duplicate camelCase/snake_case keys, unknown keys, non-object/null/array values, negative/fractional/leading-zero/non-numeric rejection counts, or non-string `errorMessage`.
  - Response body text and `errorMessage` values are never logged, stored, or returned.

## Verification actually run

Environment: Node `v26.8.2`, npm `11.19.1`. No `FI_*` environment variables were set in this shell (checked names only).

Initial T04 implementation verification (before concurrent `src/research.ts` edits):

```bash
cd backend && npm run typecheck && node --experimental-strip-types --test tests/telemetry.test.ts && npm run build && git status -s -- src/telemetry.ts tests/telemetry.test.ts
```

Initial result: Exit status `0` · `tests 10, pass 10, fail 0, skipped 0` (`89.995 ms`).

### Response-validation defect fix (29 December 2026)

Defect fixed: `Response.json({ partialSuccess: { rejectedSpans: 2 } }, { status: 200 })` previously returned `status: "sent"`.

Commands run after fix:

```bash
cd backend && node --experimental-strip-types --test tests/telemetry.test.ts
```

Result: **Exit status `0`** · `tests 16, pass 16, fail 0, skipped 0` (`94.504958 ms`).

```bash
cd backend && npm run typecheck
```

Result: **Exit status `2`** — 6 pre-existing errors in unrelated file `src/research.ts` (lines 525, 1681, 1693, 1749, 1750; untouched); **0 errors** in `src/telemetry.ts` or `tests/telemetry.test.ts`. `npm run build` was skipped due to the same unrelated `src/research.ts` errors.

Offline mock cases covered in `backend/tests/telemetry.test.ts`:

1. Unique non-zero 32-hex lowercase `traceId` per run.
2. `missing_credentials` with zero `fetch` calls when any of `FI_API_KEY`, `FI_SECRET_KEY`, `FI_PROJECT_NAME` is missing or whitespace.
3. Exact OTLP/HTTP JSON outbound payload, endpoint URL, headers (`Content-Type`, `X-Api-Key`, `X-Secret-Key`), `redirect: "error"`, `AbortSignal`, resource attributes (`service.name`, `project_name`, `project_type: "observe"`), root span + child spans, `fi.span.kind` mapping, nanosecond string timestamps, status codes, and absence of credentials in body/result.
4. Strict allowlisting and redaction of unknown `action`/`status`, reversed timestamps, negative `count`, unsafe `runId`, and extra sensitive properties (`prompt`, `excerpt`, `headers`, `apiKey`, `secretKey`).
5. Redaction of a regex-safe `runId` equal to `FI_API_KEY`.
6. Span cap at 256 with `sift.dropped_spans: "4"` on root span and integer truncation of `count`.
7. Idempotent `finish()`, ignoring spans added after `finish()`, and protecting internal state against mutation of returned `events`.
8. HTTP `400`, `401`, `413`, `500` and rejected network error map to `status: "failed"` without throwing or leaking response text/credentials.
9. Export timeout via fake timers + `AbortSignal` aborts request and returns `status: "failed"`.
10. Control characters or overlength `FI_PROJECT_NAME` fail closed with zero `fetch` calls.
11. OTLP `200` responses with numeric/string `rejectedSpans` or `rejected_spans` (including large int64 strings) return `status: "failed"` without leaking `errorMessage` or keys.
12. Valid OTLP `{}` (JSON, charset, default `text/plain`), `{ partialSuccess: {} }`, zero rejections (`0` / `"0"`, camelCase and snake_case, with optional warning `errorMessage` un-leaked), empty non-JSON `200`, `204`, and chunked valid JSON return `status: "sent"`.
13. Malformed/non-OTLP `200` responses (truncated JSON, empty `application/json`, plain text, whitespace, HTML, non-JSON media types, JSON primitives/arrays, extra/unknown/duplicate keys, non-object `partialSuccess`, negative/fractional/leading-zero/non-numeric/boolean/null `rejectedSpans`, non-string `errorMessage`, invalid UTF-8) return `status: "failed"` without leaking contents.
14. Bounded response reads cancel oversized streams (`> 64 KiB`), reject oversized `Content-Length` without pulling stream chunks, and fail closed on malformed `Content-Length`.
15. Response body read stall past `5_000 ms` cancels the stream and returns `status: "failed"`.
16. Non-OK response with stalled `body.cancel()` past `5_000 ms` returns `status: "failed"` without hanging.

## Limits and open risks

- **Not live-verified**: `FI_API_KEY`, `FI_SECRET_KEY`, and `FI_PROJECT_NAME` are not set in this environment, so no real HTTP request was sent to `https://api.futureagi.com/tracer/v1/traces`.
- **OTLP/HTTP JSON vs protobuf caveat**: Future AGI's `fi-collector` README states HTTP JSON is supported, while `export-formats` docs describe protobuf/gRPC via the traceAI SDK. Because `package.json` edits were excluded, this adapter uses zero-dependency native `fetch` with standard OTLP/HTTP JSON (`application/json`). Confirm HTTP `200` and trace visibility in the Future AGI UI once real credentials are available; if the hosted gateway rejects `application/json` (e.g., `415`), add `@traceai/fi-core` or an OTLP protobuf exporter in a manifest-authorized change.
- **No retry queue / persistence**: Single-attempt export with a 5 s timeout. Failed exports are reported via `status: "failed"` and returned redacted `events` remain available to the caller.
- **Full backend test suite not re-run**: Only `tests/telemetry.test.ts` was run here alongside `typecheck` and `build`, since no existing backend files were modified.

## Next step for integration owner (T04)

1. Import `createTelemetry` from `./telemetry.ts` in the T04 planner/runner before the first model call.
2. Emit `.span({ action, startMs, endMs, status, count })` around each action using canonical allowlisted action/status names.
3. Call `await telemetry.finish()` once at run completion (including on error/cancel) and record `traceId` plus `status` (`sent` | `missing_credentials` | `failed`) in the run record without failing the investigation on telemetry errors.
4. Once Future AGI credentials are configured in server env, run a single redacted live smoke check and confirm the trace appears under `FI_PROJECT_NAME`.
