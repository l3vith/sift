# T03 fetch policy (`fetchSource.ts`)

29 December 2026 · OpenCode sub-agent · T03 fetch-policy slice complete (offline unit tests, strict typecheck, build, and live T02 URL checks all pass).

Implements `fetchSource` in `backend/src/fetchSource.ts` and its offline test suite in `backend/tests/fetchSource.test.ts`. It supplies the missing import in `backend/src/ingestion.ts` (`ingestRemoteSource`), clearing the `TS2307` expected-error noted in [T03.md](T03.md). Readers, anchors, replay, and `ingestion.ts` are owned by Antigravity and were not modified by this slice. `docs/HANDOFF.md` was intentionally left for the integration owner.

## Owned and changed paths (only these)

- `backend/src/fetchSource.ts` — SSRF-resistant public HTTP(S) fetcher, address classifiers, MIME/magic validators, bounded concurrency limiter, typed safe errors.
- `backend/tests/fetchSource.test.ts` — 28 deterministic offline tests (mocks `dns.promises.lookup` and `http.request`/`https.request`; zero real DNS queries or sockets).
- `docs/handoffs/T03-fetch.md` — this report.

No manifest, lockfile, or config edits; no new dependencies (Node built-ins only: `node:http`, `node:https`, `node:dns`, `node:net`, `node:zlib`, `node:stream`, `node:util`). No commit or push.

## Contract and options

```ts
fetchSource(
  url: string,
  options?: {
    maxBytes?: number;      // default 32 MiB; integer 1..256 MiB ceiling
    timeoutMs?: number;     // default 45_000; integer 1..300_000 ceiling (total wall clock across redirects)
    maxRedirects?: number;  // default 5; integer 0..10 ceiling
    signal?: AbortSignal;   // optional external cancellation (maps to ABORTED)
  },
): Promise<{ url: string; mime: string; bytes: Uint8Array }>
```

- `fetchSource(url)` is fully compatible with the 1-argument contract `ingestRemoteSource` calls.
- `result.url`: final validated URL after redirects. Fragments (`#page=3`) are preserved on the returned URL per RFC 9110 (inherited across redirects unless `Location` supplies `#...`) and never sent on the wire. Query strings are preserved (`?v=...&t=922s`).
- `result.mime`: bare lowercase MIME essence via `node:util` `MIMEType` (e.g. `Application/PDF; Charset=UTF-8` → `application/pdf`; `application/pdf;charset=UTF-8` → `application/pdf`).
- `result.bytes`: complete Content-Encoding-decoded `Uint8Array` (`identity`, `gzip`/`x-gzip`, `deflate`, `br` supported; wire bytes and decoded bytes are each capped at `maxBytes`).

Additional exports for tests/integrators: `FetchSourceError` (`name === "FetchSourceError"`, `.code: FetchSourceErrorCode`, optional `.status`, optional `.mime`), `FETCH_LIMITS`, `isPublicAddress(address: string): boolean`, and related TypeScript types.

### Error codes (`FetchSourceError.code`)

| Code | Meaning |
|---|---|
| `INVALID_URL`, `INVALID_OPTIONS` | Malformed/non-string/oversized (>8192 chars) URL, control chars in URL, or out-of-range/non-integer options |
| `UNSUPPORTED_SCHEME` | Scheme other than `http:`/`https:` (e.g. `ftp:`, `file:`, `data:`, `javascript:`, `gopher:`, `ws:`) |
| `CREDENTIALS_FORBIDDEN` | `user:pass@` or any `@` in authority |
| `PORT_FORBIDDEN` | Non-default port (only `80` for `http:` and `443` for `https:` accepted; explicit mismatched or alternate ports rejected) |
| `HOST_FORBIDDEN` | `localhost`, `*.localhost`, `*.local`, `*.internal`, single-label hostnames, `..`, leading `.`, invalid hostname characters, over-length host, IPv6 zone IDs (`%`) |
| `ADDRESS_FORBIDDEN` | Non-public IP literal, non-canonical hex/octal/short IPv4 spelling (e.g. `0x10.0.0.1`), any non-public DNS answer, or non-public connected socket `remoteAddress` |
| `DNS_FAILED` | DNS lookup error, empty answer set, or malformed/non-IP answer (never includes raw resolver error text) |
| `REDIRECT_LIMIT`, `REDIRECT_INVALID` | Redirect cap exceeded, or missing/empty/over-length (>4096)/control-character/unparseable `Location` on 301/302/303/307/308 |
| `HTTP_STATUS` (`status` set), `RATE_LIMITED` (`status: 429`) | Non-200 final status (statuses outside 200 and 301/302/303/307/308 are not followed) |
| `TIMEOUT` | Total wall-clock deadline exceeded (covers DNS stall, header stall, and mid-body stall) |
| `ABORTED` | Caller `signal` aborted |
| `BODY_TOO_LARGE` | `Content-Length` exceeds `maxBytes`, wire bytes exceed `maxBytes`, or decoded bytes exceed `maxBytes` (streaming aborts early) |
| `INVALID_MIME` | Missing `Content-Type`, >1024 chars, control chars, or invalid MIME syntax |
| `UNSUPPORTED_MIME` (`mime` set) | Parsed essence not in allowlist (`application/pdf`, `text/html`, `application/xhtml+xml`, `text/plain`, `text/vtt`, `video/webm`, `video/mp4`) |
| `MIME_MISMATCH` (`mime` set) | Empty body or body content/magic does not match declared MIME |
| `UNSUPPORTED_ENCODING`, `DECOMPRESSION_FAILED` | Unsupported/multi-value `Content-Encoding`, or gzip/deflate/brotli decode failure |
| `INVALID_RESPONSE` | Missing/invalid HTTP status, malformed `Content-Length` (non-digits, array, unsafe integer), aborted/premature stream (`aborted`, `ERR_STREAM_PREMATURE_CLOSE`, `HPE_*`, `ERR_HTTP*`) |
| `NETWORK_ERROR` | Socket/TLS failure (`ECONNREFUSED`, reset, self-signed/unverifiable TLS cert) |
| `CONCURRENCY_LIMIT` | Bounded waiter queue (`maxQueued: 64`) full |

Safe-error guarantee: no `FetchSourceError.message` contains raw URLs, query strings/tokens, credentials, request/response header values (other than the validated bare MIME essence in `UNSUPPORTED_MIME`), upstream error body text, raw `Location` values, or underlying socket/DNS error strings. `ingestRemoteSource` interpolates `err.message` into its `FETCH_FAILED` result, so this guarantee also keeps `ingestRemoteSource` failure records free of credential/query leaks.

## Policy details

- **IPv4 blocking** (literal and every DNS answer): `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (CGNAT), `127.0.0.0/8`, `169.254.0.0/16` (link-local + `169.254.169.254` metadata), `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24` (TEST-NET-1), `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15` (benchmarking), `198.51.100.0/24`, `203.0.113.0/24` (TEST-NET-2/3), `224.0.0.0/4` (multicast), `240.0.0.0/4` (reserved + broadcast). Octal-like leading-zero octets are rejected in `parseIpv4`.
- **IPv6 blocking**: requires `2000::/3` global unicast minus `2001::/32` (Teredo), `2001:2::/48` (benchmarking), `2001:10::/28` and `2001:20::/28` (ORCHID/ORCHIDv2), `2001:db8::/32` (doc), `2002::/16` (6to4), `3fff::/20` (doc). IPv4-mapped (`::ffff:0:0/96`) and well-known NAT64 (`64:ff9b::/96`) are judged by their embedded IPv4 address, so `::ffff:127.0.0.1` and NAT64-mapped loopback/metadata addresses are rejected. `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, zone IDs (`%eth0`) rejected. Bracketed and unbracketed IPv6 strings accepted by `isPublicAddress`.
- **DNS & connection pinning**: `dns.promises.lookup(hostname, { all: true, verbatim: true })`; **every** answer must be public (mixed public+private answers rejected before any socket opens). `http(s).request` receives a custom `lookup` that only returns those pre-validated addresses for the exact requested hostname (`ENOTFOUND` on mismatch; supports both `all: true` and single-address callbacks, so Node `autoSelectFamily` works), `agent: false`, `Connection: close`, and `servername` = original hostname (TLS SNI and certificate verification stay bound to the original hostname; `rejectUnauthorized` is never disabled). `incoming.socket.remoteAddress` is checked again when headers arrive (defense in depth).
- **Redirects**: only `301`, `302`, `303`, `307`, `308` are followed (cap 5 by default). Redirect bodies are destroyed immediately without buffering or size/MIME checks. Each target is resolved with `new URL(location, currentUrl)` and passes full `validateTargetUrl` (scheme, credentials, port, host, IP literal rules) plus fresh DNS all-answers validation and fresh concurrency-slot acquisition.
- **Concurrency & isolation**: module-level limiter enforces `maxConcurrent: 4` global and `maxPerOrigin: 2` concurrent hops with a bounded FIFO queue (`maxQueued: 64`; non-blocked origins can still start when another origin is at its per-origin cap). Slots are released in `finally` on success and every failure/timeout/abort path, and queued waiters can be canceled via `signal` without leaking slots. No cookies, `Authorization`, or caller headers are stored or forwarded across hops.
- **Content/magic matching** (rejects empty bodies for all supported types):
  - `application/pdf`: `%PDF-` within first 1024 bytes (PDF 7.5.2).
  - `video/webm`: 4-byte EBML magic `1A 45 DF A3`.
  - `video/mp4`: bytes 4..7 equal `ftyp` (≥12 bytes).
  - `text/html`, `application/xhtml+xml`, `text/plain`, `text/vtt`: non-empty, no NUL bytes, not binary magic (PDF/PNG/JPEG/ZIP/gzip/EBML/ELF/PE), and disallowed control-byte ratio ≤0.5% (tabs, LF, FF, CR allowed).

## Exact checks run and results

All commands run in `/Users/smit/Desktop/Projects/hackathon/backend` on Node `v26.8.2` (macOS):

| Check | Exact command | Exit status | Result |
|---|---|---|---|
| Strict typecheck (`noUnusedLocals` on; includes `src/ingestion.ts` importing `fetchSource.ts`) | `npm run typecheck` (`tsc -p tsconfig.json --noEmit`) | 0 | Zero errors across all `src/` files, including Antigravity's `src/ingestion.ts` (`TS2307` resolved) |
| Build | `npm run build` (`tsc -p tsconfig.json`) | 0 | Emits cleanly |
| Target offline fetch tests | `node --experimental-strip-types --test tests/fetchSource.test.ts` | 0 | **28/28 passed**, 0 failed, 0 cancelled, ~1.59 s total |
| Full backend offline tests | `npm test` (`node --experimental-strip-types --test tests/*.test.ts`) | 0 | **62/62 passed**, 0 failed, ~1.60 s (28 fetch tests + 34 pre-existing/T03 reader tests from teammates; all passed) |

Coverage inside the 28 offline fetch tests: broken URLs/schemes/credentials/ports/local hosts; private/loopback/metadata/CGNAT/hex/octal/short IPv4 and IPv6 forms (with zero DNS calls and zero sockets opened); `isPublicAddress` boundary values; mixed DNS answers, DNS failure/empty/hanging DNS; pinned `lookup` behavior and SNI/no-auth header assertions; non-public `remoteAddress` rejection; relative/absolute cross-scheme redirects, all five redirect statuses, non-standard redirect statuses; fragment preservation and RFC 9110 inheritance; redirect re-checks of scheme/credentials/port/private IP/DNS; redirect cap and unbuffered redirect bodies; `Content-Length` precheck, streaming wire overflow, lying small `Content-Length`, decompression bombs, 32 MiB default fit for the 15.41 MB arXiv PDF; pre-header and mid-body timeout cleanup; external `AbortSignal` cancellation of active and queued requests and slot release; global/per-origin concurrency caps under load; MIME normalization, missing/malformed/unsupported MIME; MIME/content mismatch (HTML-as-PDF, PDF-as-HTML, binary-as-text, empty body); 429 vs 403/404/5xx; aborted responses, socket errors, TLS verification errors, error-body non-leakage; malformed `Content-Length` and multi-value `Content-Encoding`; T02 public URL shapes (offline); credential/query/secret non-leakage.

## Real (live public network) verification — outside the offline suite

Executed ad hoc via `node --experimental-strip-types --input-type=module -e ...` (no scripts or downloads persisted to the repo):

1. **All 11 `evidence/manifest.json` source `url` values** fetched through `fetchSource` directly — **11/11 succeeded**:

| Manifest ID | Result | Bytes | `result.mime` | Final `result.url` |
|---|---|---|---|---|
| `madhusudhan-html` | OK | 387,014 | `text/html` | `https://arxiv.org/html/2504.12267v1` |
| `madhusudhan-pdf` (`#page=3`) | OK, **SHA-256 exact match to manifest** (`6cb260eb55ed71cd87502ae3c58f9e09000f56c67c77fe7af6b45089fe00abf2`) | 15,410,284 | `application/pdf` | `https://arxiv.org/pdf/2504.12267v1#page=3` (fragment preserved, not sent on wire) |
| `madhusudhan-journal-pdf` (Cambridge repository) | OK | 2,478,928 | `application/pdf` | `https://api.repository.cam.ac.uk/server/api/core/bitstreams/f6b71a55-6a8e-4f2b-b69e-79371b3ba5e0/content#page=3` (server sent `application/pdf;charset=UTF-8`) |
| `luque-pdf` | OK | 739,213 | `application/pdf` | `https://arxiv.org/pdf/2505.13407v1` |
| `cambridge-release` | OK | 534,270 (matches Antigravity's T03 count) | `text/html` | `https://www.cam.ac.uk/stories/strongest-hints-of-biological-activity` |
| `k2-interview` | OK (watch-page HTML only — see gaps) | 1,742,712 | `text/html` | `https://www.youtube.com/watch?v=RhHd_TGIdkE&t=922s` |
| `nasa-video` | OK after redirects | 293,823 | `text/html` | `https://science.nasa.gov/svs/2023-was-the-hottest-year-on-record-101/` |
| `nasa-goddard-player` | OK (watch-page HTML only) | 1,418,166 | `text/html` | `https://www.youtube.com/watch?v=1bv6zIpmWpY&t=3s` |
| `nasa-transcript` (legacy URL) | OK after redirect — **redirects to generic SVS index** | 379,194 | `text/html` | `https://science.nasa.gov/svs/` |
| `nasa-release` | OK | 308,284 | `text/html` | unchanged |
| `copernicus-release` | OK | 215,167 | `text/html` | unchanged |

2. **End-to-end `ingestRemoteSource` (Antigravity's `src/ingestion.ts`, unmodified)** with default `fetcher` (no stub):
   - `https://arxiv.org/pdf/2504.12267v1#page=3` → `ok: true` (PDF reader produced `record`).
   - `https://arxiv.org/pdf/2505.13407v1` → `ok: true` (PDF reader produced `record`).
   - `https://www.cam.ac.uk/stories/strongest-hints-of-biological-activity` → `ok: true` (HTML reader produced `record` with `contentKind`, `html`, `recordDigest`).
   - SSRF probes through `ingestRemoteSource` rejected cleanly with `ok: false`: `http://169.254.169.254/latest/meta-data/` (`FETCH_FAILED` with `ADDRESS_FORBIDDEN` message, no IP/path echoed), `http://127.0.0.1/` (`FETCH_FAILED`), `http://localhost/` (`FETCH_FAILED`), `file:///etc/passwd` (`INVALID_URL` in `ingestRemoteSource`).

## Remaining gaps, integration notes and risks for the supervisor / Antigravity

1. **`ingestRemoteSource` pre-canonicalizes URLs before calling `fetchSource`** (`backend/src/ingestion.ts` lines 178–191 uses `canonicalizeHttpUrl` from `src/sources/normalize.ts`). Observed behavior: `canonicalizeHttpUrl` **strips `#page=3` fragments** and canonicalizes hex IPv4 (`http://0x10.0.0.1/` → `http://16.0.0.1/`) *before* `fetchSource` runs. Consequences for T04:
   - Direct `fetchSource` callers get fragments preserved on `result.url` and non-canonical hex/octal IPv4 rejected. `ingestRemoteSource` callers lose the fragment on the URL passed to `fetchSource` (locator page numbers must still be supplied via anchor locators / `options.meta`, not the URL hash) and pass the WHATWG-canonicalized public IP to `fetchSource` (still SSRF-safe because `16.0.0.1` is public and `fetchSource` validates/pins it, but host-policy logging differs).
   - `ingestRemoteSource` collapses all `fetchSource` failures into `code: "FETCH_FAILED"` and does not pass `maxBytes`/`timeoutMs`/`signal` options through (it calls `runFetch(canonicalInput)` with one argument). If T04 needs partial size overrides or cancellation via `ingestRemoteSource`, Antigravity/supervisor must extend `ingestion.ts` — not changed here per ownership boundary.
2. **NASA WebM (`73,534,014` bytes ≈ 70.14 MiB) exceeds default `maxBytes` (32 MiB)**:
   - Asset URL (`locators[nasa-svs-webm-opening].url` without `#t=5`): `https://assets.science.nasa.gov/content/dam/science/cds/svs/a010000/a014500/a014502/2023_Temp_Update_Sidebar_FINAL_LOCKED.webm`.
   - Verified live via `curl -r 0-1023` (HTTP `206`, `content-type: video/webm`, `content-range: bytes 0-1023/73534014`): the asset supports HTTP `Range` requests.
   - `fetchSource` issues plain full `GET` requests only (no `Range` header option; final non-redirect statuses other than `200` → `HTTP_STATUS`, so `206` from a range request would be rejected). Default 32 MiB rejects the 73.5 MB WebM with `BODY_TOO_LARGE`. Passing `{ maxBytes: 80 * 1024 * 1024 }` permits up to 80 MiB (hard ceiling is `FETCH_LIMITS.maxBytesCeiling` = 256 MiB), but a full non-range download previously returned HTTP `504` once upstream and transfers 73.5 MB for a 2-second clip. Alternate MP4 (~1.35 GB) exceeds even the 256 MiB ceiling.
   - Note the T02 rights field on `nasa-video`: soundtrack includes Universal Music Production tracks ("Link only"); do not commit downloaded NASA video/audio bytes to the repository.
   - Recommendation: use `ingestBytesSource` on a bounded, rights-cleared supplied segment (or caller-fetched bounded slice) for frame checks, or explicitly pass an enlarged `maxBytes` to `fetchSource` when full WebM download succeeds. `fetchSource` intentionally does not expose arbitrary caller headers such as `Range` (prevents policy bypass via custom header abuse).
3. **YouTube and legacy transcript URLs are not transcript/cue sources**:
   - `fetchSource` returns YouTube watch-page HTML (`text/html`) for `k2-interview` and `nasa-goddard-player` — `ingestRemoteSource` will parse them as HTML, not WebVTT cues. T02's checked caption/frame locators came from browser playback; exact cue text remains an explicit coverage gap unless a public transcript/track endpoint or supplied caption file is ingested.
   - `nasa-transcript` (`https://svs.gsfc.nasa.gov/vis/a010000/a014500/a014502/script_35596_00.html`) 301-redirects to generic `https://science.nasa.gov/svs/` HTML — `fetchSource` follows it and returns that HTML (200, `text/html`); downstream anchor lookup for the transcript passage will not find transcript text on that page and must record an explicit gap (consistent with T02 marking that locator unchecked).
4. **Next ready task**: supervisor/T04 can now import `ingestRemoteSource` and `ingestBytesSource` from `backend/src/ingestion.ts` and `fetchSource` from `backend/src/fetchSource.ts` with zero `TS2307` errors; run one fresh T04 question end to end with trace IDs, record safe `FetchSourceError.code` values in run traces (currently `ingestRemoteSource` only surfaces `err.message`), and close T03 in `docs/HANDOFF.md` (owned by integration owner).
