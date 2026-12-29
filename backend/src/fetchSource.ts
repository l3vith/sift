import http, { type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import https from "node:https";
import dns from "node:dns";
import net, { type LookupFunction } from "node:net";
import zlib from "node:zlib";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MIMEType } from "node:util";

/**
 * T03 fetch policy: SSRF-resistant public HTTP(S) fetcher for source ingestion.
 *
 * Contract:
 *   fetchSource(url: string): Promise<{ url: string; mime: string; bytes: Uint8Array }>
 * - `url` is the final validated URL after redirects. URL fragments are preserved
 *   per RFC 9110 (inherited unless Location supplies its own) and never sent on the wire.
 * - `mime` is the bare lowercase MIME essence (e.g. "application/pdf", "text/html").
 * - `bytes` is the complete decoded body (Content-Encoding removed), bounded by maxBytes.
 *
 * Policy highlights (PLAN.md §7 Security and T03):
 * - http: and https: only, standard scheme ports (http:80, https:443), no credentials,
 *   no localhost/single-label/.local/.internal hosts, bounded URL length.
 * - Literal IPs and EVERY DNS answer must be public (IPv4 and IPv6 special/private/
 *   loopback/link-local/metadata/CGNAT/documentation/multicast/reserved ranges rejected).
 * - Connection pinning via a custom `lookup` that only returns pre-validated addresses
 *   (no second DNS resolution at connect time), fresh sockets (`agent: false`), plus a
 *   defense-in-depth `socket.remoteAddress` check. TLS SNI and certificate verification
 *   stay bound to the original hostname.
 * - Redirects (301, 302, 303, 307, 308) are capped and every target is fully re-validated
 *   (including fresh DNS checks) before connecting. Redirect and error bodies are not buffered.
 * - Wall-clock timeout across the whole call, external cancellation, global and per-origin
 *   concurrency limits with a bounded FIFO queue.
 * - Wire and decoded byte limits (including decompression bombs), Content-Length precheck,
 *   MIME allowlist and content/magic matching, safe typed errors with no secret/body echo.
 */

export const FETCH_LIMITS = Object.freeze({
  maxBytes: 32 * 1024 * 1024, // 32 MiB decoded (fits 15.41 MB arXiv PDF with >2x headroom)
  maxBytesCeiling: 256 * 1024 * 1024, // 256 MiB hard cap for explicit option overrides
  timeoutMs: 45_000, // 45 s total wall-clock deadline across all redirects
  timeoutMsCeiling: 300_000,
  maxRedirects: 5,
  maxRedirectsCeiling: 10,
  maxConcurrent: 4, // process-wide concurrent in-flight HTTP hops
  maxPerOrigin: 2, // concurrent in-flight hops per origin
  maxQueued: 64, // bounded waiter queue before rejecting with CONCURRENCY_LIMIT
  maxUrlLength: 8192,
  maxLocationLength: 4096,
});

export type FetchSourceErrorCode =
  | "INVALID_URL"
  | "INVALID_OPTIONS"
  | "UNSUPPORTED_SCHEME"
  | "CREDENTIALS_FORBIDDEN"
  | "PORT_FORBIDDEN"
  | "HOST_FORBIDDEN"
  | "ADDRESS_FORBIDDEN"
  | "DNS_FAILED"
  | "REDIRECT_LIMIT"
  | "REDIRECT_INVALID"
  | "HTTP_STATUS"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "ABORTED"
  | "BODY_TOO_LARGE"
  | "INVALID_MIME"
  | "UNSUPPORTED_MIME"
  | "MIME_MISMATCH"
  | "UNSUPPORTED_ENCODING"
  | "DECOMPRESSION_FAILED"
  | "INVALID_RESPONSE"
  | "NETWORK_ERROR"
  | "CONCURRENCY_LIMIT";

export interface FetchSourceResult {
  url: string;
  mime: string;
  bytes: Uint8Array;
}

export interface FetchSourceOptions {
  /** Max decoded (and on-the-wire) body bytes. Default 32 MiB, ceiling 256 MiB. */
  maxBytes?: number;
  /** Total wall-clock timeout in ms across all redirects. Default 45,000, ceiling 300,000. */
  timeoutMs?: number;
  /** Max redirect hops to follow. Default 5, ceiling 10. */
  maxRedirects?: number;
  /** Optional external cancellation signal (e.g. run cancellation). */
  signal?: AbortSignal;
  /**
   * Optional explicit MIME allowlist override for metadata/API fetches.
   * Each entry must belong to `API_ALLOWED_MIMES` (a strict subset of safe text/API/document types).
   * When omitted, the default document/media allowlist applies unchanged.
   */
  allowedMimes?: readonly string[];
}

export interface FetchSourceErrorDetails {
  status?: number;
  mime?: string;
}

export class FetchSourceError extends Error {
  readonly code: FetchSourceErrorCode;
  readonly status?: number;
  readonly mime?: string;

  constructor(
    code: FetchSourceErrorCode,
    message: string,
    details: FetchSourceErrorDetails = {},
  ) {
    super(message);
    this.name = "FetchSourceError";
    this.code = code;
    if (details.status !== undefined) this.status = details.status;
    if (details.mime !== undefined) this.mime = details.mime;
  }
}

// ---------------------------------------------------------------------------
// Address parsing and classification (pure, deterministic)
// ---------------------------------------------------------------------------

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");

interface Ipv4Cidr {
  network: number;
  bits: number;
}

const IPV4_BLOCKED_RANGES: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "this" network / 0.0.0.0 unspecified
  ["10.0.0.0", 8], // RFC 1918 private
  ["100.64.0.0", 10], // RFC 6598 CGNAT shared space
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, includes 169.254.169.254 cloud metadata
  ["172.16.0.0", 12], // RFC 1918 private
  ["192.0.0.0", 24], // IETF protocol assignments (NAT64/DS-Lite etc.)
  ["192.0.2.0", 24], // TEST-NET-1 documentation
  ["192.88.99.0", 24], // 6to4 relay anycast (deprecated/special)
  ["192.168.0.0", 16], // RFC 1918 private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2 documentation
  ["203.0.113.0", 24], // TEST-NET-3 documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved for future use + 255.255.255.255 broadcast
];

function parseIpv4(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null; // reject octal-like forms
    const n = Number(part);
    if (n > 255) return null;
    result = result * 256 + n;
  }
  return result >>> 0;
}

const IPV4_BLOCKED: Ipv4Cidr[] = IPV4_BLOCKED_RANGES.map(([ip, bits]) => {
  const network = parseIpv4(ip);
  if (network === null) throw new Error(`Invalid built-in IPv4 CIDR: ${ip}`);
  return { network, bits };
});

function parseIpv6(value: string): Uint8Array | null {
  let ip = value;
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  if (ip.length === 0 || ip.includes("%")) return null;

  const dcIndex = ip.indexOf("::");
  if (dcIndex !== -1 && ip.indexOf("::", dcIndex + 2) !== -1) return null;

  const headStr = dcIndex === -1 ? ip : ip.slice(0, dcIndex);
  const tailStr = dcIndex === -1 ? null : ip.slice(dcIndex + 2);

  if (headStr.startsWith(":") || headStr.endsWith(":")) return null;
  if (tailStr !== null && (tailStr.startsWith(":") || tailStr.endsWith(":"))) {
    return null;
  }

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const head = parseSide(headStr, tailStr === null || tailStr === "");
  const tail = tailStr === null ? [] : parseSide(tailStr, true);
  if (head === null || tail === null) return null;

  let groups: number[];
  if (tailStr === null) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const zeros = 8 - head.length - tail.length;
    if (zeros < 1) return null;
    groups = [...head, ...new Array<number>(zeros).fill(0), ...tail];
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (groups[i] >>> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i] & 0xff;
  }
  return bytes;
}

interface Ipv6Cidr {
  network: Uint8Array;
  bits: number;
}

function makeIpv6Cidr(cidrAddress: string, bits: number): Ipv6Cidr {
  const network = parseIpv6(cidrAddress);
  if (network === null) throw new Error(`Invalid built-in IPv6 CIDR: ${cidrAddress}`);
  return { network, bits };
}

function matchesIpv6Cidr(bytes: Uint8Array, cidr: Ipv6Cidr): boolean {
  const fullBytes = cidr.bits >>> 3;
  const remBits = cidr.bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (bytes[i] !== cidr.network[i]) return false;
  }
  if (remBits === 0) return true;
  const mask = (0xff << (8 - remBits)) & 0xff;
  return (bytes[fullBytes] & mask) === (cidr.network[fullBytes] & mask);
}

const IPV6_GLOBAL_UNICAST = makeIpv6Cidr("2000::", 3); // 2000::/3 global unicast scope
const IPV6_MAPPED_CIDR = makeIpv6Cidr("::ffff:0:0", 96);
const IPV6_NAT64_CIDR = makeIpv6Cidr("64:ff9b::", 96);

// Special-purpose prefixes inside 2000::/3 that are not ordinary public destinations.
const IPV6_SPECIAL_INSIDE_GLOBAL: readonly Ipv6Cidr[] = [
  makeIpv6Cidr("2001::", 32), // Teredo tunneling (embeds obfuscated IPv4)
  makeIpv6Cidr("2001:2::", 48), // benchmarking
  makeIpv6Cidr("2001:10::", 28), // ORCHID (deprecated, non-routable)
  makeIpv6Cidr("2001:20::", 28), // ORCHIDv2 (non-routable identifiers)
  makeIpv6Cidr("2001:db8::", 32), // documentation
  makeIpv6Cidr("2002::", 16), // 6to4 tunneling (embeds IPv4, deprecated)
  makeIpv6Cidr("3fff::", 20), // documentation (RFC 9637)
];

function isPublicIpv4Numeric(value: number): boolean {
  for (const cidr of IPV4_BLOCKED) {
    if ((value >>> (32 - cidr.bits)) === (cidr.network >>> (32 - cidr.bits))) {
      return false;
    }
  }
  return true;
}

function isPublicIpv6Bytes(bytes: Uint8Array): boolean {
  // IPv4-mapped IPv6 (::ffff:a.b.c.d): judge the embedded IPv4 address.
  if (matchesIpv6Cidr(bytes, IPV6_MAPPED_CIDR)) {
    const v4 = bytesToIpv4Numeric(bytes, 12);
    return isPublicIpv4Numeric(v4);
  }
  // Well-known NAT64 prefix (64:ff9b::/96): judge the embedded IPv4 address.
  if (matchesIpv6Cidr(bytes, IPV6_NAT64_CIDR)) {
    const v4 = bytesToIpv4Numeric(bytes, 12);
    return isPublicIpv4Numeric(v4);
  }
  // Everything else must be in global unicast scope 2000::/3. This excludes ::,
  // ::1, IPv4-compatible ::/96, ULA fc00::/7, link-local fe80::/10, site-local
  // fec0::/10, multicast ff00::/8, discard 100::/64, NAT64 local-use 64:ff9b:1::/48,
  // and all reserved/unallocated non-global ranges.
  if (!matchesIpv6Cidr(bytes, IPV6_GLOBAL_UNICAST)) return false;
  for (const special of IPV6_SPECIAL_INSIDE_GLOBAL) {
    if (matchesIpv6Cidr(bytes, special)) return false;
  }
  return true;
}

function bytesToIpv4Numeric(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] << 24) >>> 0) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

/**
 * Returns true only for public, globally routable IPv4 or IPv6 literal strings.
 * Non-IP strings (hostnames, empty strings, garbage) and IPv6 zone IDs return false.
 */
export function isPublicAddress(address: string): boolean {
  if (typeof address !== "string" || address.length === 0) return false;
  let candidate = address;
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
  }
  const family = net.isIP(candidate);
  if (family === 4) {
    const v4 = parseIpv4(candidate);
    return v4 !== null && isPublicIpv4Numeric(v4);
  }
  if (family === 6) {
    const v6 = parseIpv6(candidate);
    return v6 !== null && isPublicIpv6Bytes(v6);
  }
  return false;
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

interface ValidatedTarget {
  url: URL;
  hostname: string; // unbracketed lowercase hostname (may keep trailing dot for DNS)
  hostKey: string; // normalized hostname without trailing dot
  isIpLiteral: boolean;
  port: number;
  originKey: string;
  requestPath: string; // pathname + search only (never includes fragment)
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function normalizeHostKey(hostname: string): string {
  const bare = stripBrackets(hostname).toLowerCase();
  return bare.endsWith(".") ? bare.slice(0, -1) : bare;
}

function rawAuthorityHostname(authority: string): string {
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    return end === -1 ? authority : authority.slice(1, end);
  }
  const colon = authority.indexOf(":");
  const host = colon === -1 ? authority : authority.slice(0, colon);
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

function validateTargetUrl(rawUrl: string): ValidatedTarget {
  if (typeof rawUrl !== "string") {
    throw new FetchSourceError("INVALID_URL", "Invalid URL: expected a string URL.");
  }
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > FETCH_LIMITS.maxUrlLength ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    throw new FetchSourceError(
      "INVALID_URL",
      `Invalid URL: must be a well-formed absolute HTTP(S) URL of at most ${FETCH_LIMITS.maxUrlLength} characters.`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FetchSourceError(
      "INVALID_URL",
      "Invalid URL: could not be parsed as an absolute URL.",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new FetchSourceError(
      "UNSUPPORTED_SCHEME",
      "Unsupported URL scheme: only http: and https: are allowed.",
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new FetchSourceError(
      "CREDENTIALS_FORBIDDEN",
      "Embedded credentials in URLs are not allowed.",
    );
  }

  const schemeSep = trimmed.indexOf("://");
  const afterScheme = schemeSep !== -1 ? trimmed.slice(schemeSep + 3) : trimmed;
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? "";
  if (authority.includes("@")) {
    throw new FetchSourceError(
      "CREDENTIALS_FORBIDDEN",
      "Embedded credentials in URLs are not allowed.",
    );
  }

  const expectedPort = parsed.protocol === "https:" ? "443" : "80";
  if (parsed.port !== "" && parsed.port !== expectedPort) {
    throw new FetchSourceError(
      "PORT_FORBIDDEN",
      `Port is not allowed: only standard HTTP (80 for http:) and HTTPS (443 for https:) ports are permitted.`,
    );
  }
  const port = Number(expectedPort);

  const hostname = stripBrackets(parsed.hostname).toLowerCase();
  const hostKey = normalizeHostKey(parsed.hostname);
  if (!hostname || hostname.length > 253 || hostname.includes("%")) {
    throw new FetchSourceError(
      "HOST_FORBIDDEN",
      "Hostname is invalid or disallowed.",
    );
  }

  const ipFamily = net.isIP(hostname);
  let isIpLiteral = false;
  if (ipFamily !== 0) {
    isIpLiteral = true;
    if (!isPublicAddress(hostname)) {
      throw new FetchSourceError(
        "ADDRESS_FORBIDDEN",
        "Destination IP is a private, loopback, link-local, metadata, or otherwise non-public address.",
      );
    }
    // WHATWG URL silently canonicalizes hex/octal/short IPv4 literals (e.g. 0x10.0.0.1 -> 16.0.0.1).
    // Reject non-canonical spellings so obfuscated numeric hosts never bypass host policy review.
    const rawHost = rawAuthorityHostname(authority).toLowerCase();
    if (ipFamily === 4 && rawHost !== hostname) {
      throw new FetchSourceError(
        "ADDRESS_FORBIDDEN",
        "Non-canonical IPv4 literal spellings (hex, octal, or abbreviated) are not allowed.",
      );
    }
  } else {
    if (
      hostKey === "localhost" ||
      hostKey.endsWith(".localhost") ||
      hostKey.endsWith(".local") ||
      hostKey.endsWith(".internal") ||
      !hostKey.includes(".") ||
      hostKey.includes("..") ||
      hostKey.startsWith(".") ||
      !/^[a-z0-9._-]+$/.test(hostKey)
    ) {
      throw new FetchSourceError(
        "HOST_FORBIDDEN",
        "Hostname is not an allowed public fully qualified domain name.",
      );
    }
  }

  return {
    url: parsed,
    hostname,
    hostKey,
    isIpLiteral,
    port,
    originKey: `${parsed.protocol}//${hostKey}:${port}`,
    requestPath: `${parsed.pathname}${parsed.search}` || "/",
  };
}

// ---------------------------------------------------------------------------
// Concurrency limiter (global + per-origin, bounded FIFO queue)
// ---------------------------------------------------------------------------

interface QueueEntry {
  originKey: string;
  start: () => void;
  onAbort: () => void;
  signal: AbortSignal;
}

const limiter = {
  activeTotal: 0,
  activeByOrigin: new Map<string, number>(),
  queue: [] as QueueEntry[],
};

function canStartOrigin(originKey: string): boolean {
  return (
    limiter.activeTotal < FETCH_LIMITS.maxConcurrent &&
    (limiter.activeByOrigin.get(originKey) ?? 0) < FETCH_LIMITS.maxPerOrigin
  );
}

function drainLimiterQueue(): void {
  let i = 0;
  while (i < limiter.queue.length) {
    const entry = limiter.queue[i];
    if (entry.signal.aborted) {
      limiter.queue.splice(i, 1);
      continue;
    }
    if (canStartOrigin(entry.originKey)) {
      limiter.queue.splice(i, 1);
      limiter.activeTotal += 1;
      limiter.activeByOrigin.set(
        entry.originKey,
        (limiter.activeByOrigin.get(entry.originKey) ?? 0) + 1,
      );
      entry.start();
    } else {
      i += 1;
    }
  }
}

function releaseOriginSlot(originKey: string): void {
  limiter.activeTotal = Math.max(0, limiter.activeTotal - 1);
  const next = (limiter.activeByOrigin.get(originKey) ?? 1) - 1;
  if (next <= 0) limiter.activeByOrigin.delete(originKey);
  else limiter.activeByOrigin.set(originKey, next);
  drainLimiterQueue();
}

function acquireOriginSlot(
  originKey: string,
  signal: AbortSignal,
): Promise<() => void> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<() => void>((resolve, reject) => {
    let entry: QueueEntry;
    const onAbort = () => {
      const idx = limiter.queue.indexOf(entry);
      if (idx !== -1) limiter.queue.splice(idx, 1);
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason);
      drainLimiterQueue();
    };

    entry = {
      originKey,
      signal,
      onAbort,
      start: () => {
        signal.removeEventListener("abort", onAbort);
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          releaseOriginSlot(originKey);
        });
      },
    };

    if (limiter.queue.length >= FETCH_LIMITS.maxQueued) {
      reject(
        new FetchSourceError(
          "CONCURRENCY_LIMIT",
          "Too many queued requests: fetch concurrency queue limit reached.",
        ),
      );
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });
    limiter.queue.push(entry);
    drainLimiterQueue();
  });
}

// ---------------------------------------------------------------------------
// DNS resolution and connection pinning
// ---------------------------------------------------------------------------

interface ResolvedAddress {
  address: string;
  family: number;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function resolveAndValidateAddresses(
  target: ValidatedTarget,
  signal: AbortSignal,
): Promise<ResolvedAddress[]> {
  if (target.isIpLiteral) {
    const family = net.isIP(target.hostname);
    if (!isPublicAddress(target.hostname)) {
      throw new FetchSourceError(
        "ADDRESS_FORBIDDEN",
        "Destination IP is a non-public address.",
      );
    }
    return [{ address: target.hostname, family }];
  }

  let answers: dns.LookupAddress[];
  try {
    answers = await raceWithSignal(
      dns.promises.lookup(target.hostname, { all: true, verbatim: true }),
      signal,
    );
  } catch {
    if (signal.aborted) throw signal.reason;
    throw new FetchSourceError(
      "DNS_FAILED",
      "DNS lookup failed for hostname.",
    );
  }

  if (!Array.isArray(answers) || answers.length === 0) {
    throw new FetchSourceError(
      "DNS_FAILED",
      "DNS lookup returned no addresses for hostname.",
    );
  }

  // Validate EVERY answer before connecting to any of them.
  const validated: ResolvedAddress[] = [];
  const seen = new Set<string>();
  for (const answer of answers) {
    if (!answer || typeof answer.address !== "string") {
      throw new FetchSourceError("DNS_FAILED", "DNS lookup returned a malformed answer.");
    }
    const family = net.isIP(answer.address);
    if (family !== 4 && family !== 6) {
      throw new FetchSourceError("DNS_FAILED", "DNS lookup returned a non-IP address.");
    }
    if (!isPublicAddress(answer.address)) {
      throw new FetchSourceError(
        "ADDRESS_FORBIDDEN",
        "Hostname resolves to a private, loopback, link-local, metadata, or otherwise non-public address (all DNS answers must be public).",
      );
    }
    const key = `${family}:${answer.address}`;
    if (!seen.has(key)) {
      seen.add(key);
      validated.push({ address: answer.address, family });
    }
  }
  return validated;
}

function makePinnedLookup(
  target: ValidatedTarget,
  addresses: readonly ResolvedAddress[],
): LookupFunction {
  return (hostname, options, callback) => {
    if (normalizeHostKey(hostname) !== target.hostKey) {
      const err = new Error("Lookup hostname mismatch.") as NodeJS.ErrnoException;
      err.code = "ENOTFOUND";
      callback(err, "", 0);
      return;
    }
    if (options && options.all) {
      callback(
        null,
        addresses.map((a) => ({ address: a.address, family: a.family })),
      );
      return;
    }
    const family =
      options && typeof options.family === "number" ? options.family : 0;
    const chosen =
      (family === 4 || family === 6
        ? addresses.find((a) => a.family === family)
        : undefined) ?? addresses[0];
    callback(null, chosen.address, chosen.family);
  };
}

// ---------------------------------------------------------------------------
// MIME and body content validation
// ---------------------------------------------------------------------------

const SUPPORTED_MIMES = new Set([
  "application/pdf",
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/vtt",
  "video/webm",
  "video/mp4",
]);

export const API_ALLOWED_MIMES: ReadonlySet<string> = new Set([
  ...SUPPORTED_MIMES,
  "application/json",
  "application/atom+xml",
  "application/xml",
  "text/xml",
]);

function parseContentType(headers: IncomingMessage["headers"]): string {
  const raw = headers["content-type"];
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
    throw new FetchSourceError(
      "INVALID_MIME",
      "Missing or malformed Content-Type header (MIME required).",
    );
  }
  // Reject control characters other than horizontal tab so malformed headers never pass.
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(raw)) {
    throw new FetchSourceError(
      "INVALID_MIME",
      "Malformed Content-Type header (control characters present).",
    );
  }
  let mime: string;
  try {
    mime = new MIMEType(raw).essence.toLowerCase();
  } catch {
    throw new FetchSourceError(
      "INVALID_MIME",
      "Malformed Content-Type header (invalid MIME syntax).",
    );
  }
  return mime;
}

type ContentDecoderKind = "identity" | "gzip" | "deflate" | "br";

function parseContentEncoding(headers: IncomingMessage["headers"]): ContentDecoderKind {
  const raw = headers["content-encoding"];
  if (raw === undefined) return "identity";
  if (Array.isArray(raw)) {
    throw new FetchSourceError(
      "UNSUPPORTED_ENCODING",
      "Unsupported Content-Encoding header.",
    );
  }
  const value = raw.trim().toLowerCase();
  if (value === "" || value === "identity") return "identity";
  if (value === "gzip" || value === "x-gzip") return "gzip";
  if (value === "deflate") return "deflate";
  if (value === "br") return "br";
  throw new FetchSourceError(
    "UNSUPPORTED_ENCODING",
    "Unsupported Content-Encoding: only identity, gzip, deflate, and br are supported.",
  );
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function hasBinaryMagic(bytes: Uint8Array): boolean {
  const startsWith = (prefix: readonly number[]) =>
    bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return true; // %PDF-
  return (
    startsWith([0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWith([0xff, 0xd8, 0xff]) || // JPEG
    startsWith([0x50, 0x4b, 0x03, 0x04]) || // ZIP
    startsWith([0x50, 0x4b, 0x05, 0x06]) || // empty ZIP
    startsWith([0x1f, 0x8b]) || // gzip
    startsWith([0x1a, 0x45, 0xdf, 0xa3]) || // EBML (WebM/Matroska)
    startsWith([0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWith([0x4d, 0x5a]) // PE/MZ executable
  );
}

function looksLikeSafeText(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.includes(0)) return false;
  if (hasBinaryMagic(bytes)) return false;
  let disallowedControls = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b < 0x20 && b !== 9 && b !== 10 && b !== 12 && b !== 13) || b === 0x7f) {
      disallowedControls += 1;
    }
  }
  // Allow isolated stray control bytes in large documents, reject binary-like ratios.
  return disallowedControls === 0 || disallowedControls / bytes.length <= 0.005;
}

function validateBodyContent(mime: string, bytes: Uint8Array): void {
  if (bytes.length === 0) {
    throw new FetchSourceError(
      "MIME_MISMATCH",
      `Response body is empty; does not match expected MIME content for ${mime}.`,
      { mime },
    );
  }

  if (mime === "application/pdf") {
    // PDF spec 7.5.2 permits the %PDF- header within the first 1024 bytes.
    const searchEnd = Math.min(bytes.length, 1024 + PDF_MAGIC.length);
    const idx = toBuffer(bytes).subarray(0, searchEnd).indexOf(PDF_MAGIC);
    if (idx === -1 || idx > 1024) {
      throw new FetchSourceError(
        "MIME_MISMATCH",
        "Response content does not match MIME application/pdf (missing %PDF- header; possible HTML challenge page).",
        { mime },
      );
    }
    return;
  }

  if (mime === "video/webm") {
    if (
      bytes.length < 4 ||
      bytes[0] !== 0x1a ||
      bytes[1] !== 0x45 ||
      bytes[2] !== 0xdf ||
      bytes[3] !== 0xa3
    ) {
      throw new FetchSourceError(
        "MIME_MISMATCH",
        "Response content does not match MIME video/webm (missing EBML header).",
        { mime },
      );
    }
    return;
  }

  if (mime === "video/mp4") {
    const brand = bytes.length >= 8 ? toBuffer(bytes).toString("latin1", 4, 8) : "";
    if (bytes.length < 12 || brand !== "ftyp") {
      throw new FetchSourceError(
        "MIME_MISMATCH",
        "Response content does not match MIME video/mp4 (missing ftyp box).",
        { mime },
      );
    }
    return;
  }

  // Text formats: reject NULs, binary magic, and binary control-char ratios.
  if (!looksLikeSafeText(bytes)) {
    throw new FetchSourceError(
      "MIME_MISMATCH",
      `Response content does not match declared text MIME ${mime}.`,
      { mime },
    );
  }
}

// ---------------------------------------------------------------------------
// Error mapping (never leak raw URLs, credentials, headers, or body text)
// ---------------------------------------------------------------------------

function mapTransportError(err: unknown, signal: AbortSignal): FetchSourceError {
  // Prefer the signal's abort reason so timeout/cancellation always wins over
  // racing socket-close errors triggered by tearing down the request.
  if (signal.aborted) {
    return signal.reason instanceof FetchSourceError
      ? signal.reason
      : new FetchSourceError("ABORTED", "Request was canceled.");
  }
  if (err instanceof FetchSourceError) return err;

  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as NodeJS.ErrnoException).code)
      : "";

  if (
    code.startsWith("HPE_") ||
    code.startsWith("ERR_HTTP") ||
    code === "ERR_STREAM_PREMATURE_CLOSE" ||
    code === "ABORT_ERR" ||
    code === "ERR_ABORTED"
  ) {
    return new FetchSourceError(
      "INVALID_RESPONSE",
      "Malformed, aborted, or incomplete HTTP response.",
    );
  }

  if (code.startsWith("Z_") || code.startsWith("ERR_BROTLI")) {
    return new FetchSourceError(
      "DECOMPRESSION_FAILED",
      "Response body failed Content-Encoding decompression validation.",
    );
  }

  if (
    code.includes("CERT") ||
    code.startsWith("ERR_TLS") ||
    code.startsWith("SSL") ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "SELF_SIGNED_CERT_IN_CHAIN" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    return new FetchSourceError(
      "NETWORK_ERROR",
      "Secure connection failed TLS certificate verification.",
    );
  }

  return new FetchSourceError(
    "NETWORK_ERROR",
    "Network connection to source failed or was reset.",
  );
}

// ---------------------------------------------------------------------------
// Single HTTP hop
// ---------------------------------------------------------------------------

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

interface HopOutcome {
  status: number;
  location?: string;
  mime: string;
  bytes: Uint8Array;
}

const USER_AGENT = "Mozilla/5.0 (compatible; SiftResearchBot/0.1; +https://github.com/l3vith/sift)";
const ACCEPT_HEADER =
  "text/html,application/xhtml+xml,application/pdf,text/plain,text/vtt,*/*;q=0.8";

function performHop(
  target: ValidatedTarget,
  maxBytes: number,
  allowedMimes: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<HopOutcome> {
  return (async () => {
    const addresses = await resolveAndValidateAddresses(target, signal);
    if (signal.aborted) throw signal.reason;
    const pinnedLookup = makePinnedLookup(target, addresses);

    return new Promise<HopOutcome>((resolve, reject) => {
      let settled = false;
      let req: ClientRequest | undefined;
      let res: IncomingMessage | undefined;
      let decoder: Transform | undefined;
      let wireCounter: Transform | undefined;
      let sink: Writable | undefined;

      const destroyStreams = () => {
        const items: Array<{ destroy: () => unknown } | undefined> = [
          decoder,
          wireCounter,
          sink,
          res,
          req,
        ];
        for (const stream of items) {
          if (stream && typeof stream.destroy === "function") {
            try {
              stream.destroy();
            } catch {
              // best-effort teardown
            }
          }
        }
      };

      const cleanupSignal = () => {
        signal.removeEventListener("abort", onAbort);
      };

      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanupSignal();
        reject(mapTransportError(err, signal));
        destroyStreams();
      };

      const succeed = (outcome: HopOutcome) => {
        if (settled) return;
        settled = true;
        cleanupSignal();
        resolve(outcome);
      };

      const onAbort = () => {
        fail(signal.reason ?? new FetchSourceError("ABORTED", "Request was canceled."));
      };

      const onResponse = (incoming: IncomingMessage) => {
        if (settled) {
          incoming.destroy();
          return;
        }
        res = incoming;

        // Defense in depth: verify actual connected socket peer is public.
        const remoteAddress = incoming.socket?.remoteAddress;
        if (
          typeof remoteAddress === "string" &&
          remoteAddress.length > 0 &&
          !isPublicAddress(remoteAddress)
        ) {
          fail(
            new FetchSourceError(
              "ADDRESS_FORBIDDEN",
              "Connected socket peer address is not a public address.",
            ),
          );
          return;
        }

        const status = incoming.statusCode;
        if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) {
          fail(
            new FetchSourceError(
              "INVALID_RESPONSE",
              "Response has a missing or invalid HTTP status code.",
            ),
          );
          return;
        }

        if (REDIRECT_STATUSES.has(status)) {
          const rawLocation = incoming.headers.location;
          const location = typeof rawLocation === "string" ? rawLocation : undefined;
          // Do not buffer redirect bodies; close the hop immediately.
          succeed({ status, location, mime: "", bytes: new Uint8Array(0) });
          try {
            incoming.destroy();
          } catch {
            // ignore
          }
          try {
            req?.destroy();
          } catch {
            // ignore
          }
          return;
        }

        if (status !== 200) {
          if (status === 429) {
            fail(
              new FetchSourceError(
                "RATE_LIMITED",
                "Source rate-limited the request (HTTP 429).",
                { status },
              ),
            );
          } else {
            fail(
              new FetchSourceError(
                "HTTP_STATUS",
                `Source responded with an unsuccessful HTTP status (${status}).`,
                { status },
              ),
            );
          }
          return;
        }

        let mime: string;
        let encoding: ContentDecoderKind;
        try {
          mime = parseContentType(incoming.headers);
          if (!allowedMimes.has(mime)) {
            throw new FetchSourceError(
              "UNSUPPORTED_MIME",
              `Unsupported MIME type: ${mime}.`,
              { mime },
            );
          }
          encoding = parseContentEncoding(incoming.headers);
        } catch (err) {
          fail(err);
          return;
        }

        const contentLengthRaw = incoming.headers["content-length"];
        if (contentLengthRaw !== undefined) {
          if (Array.isArray(contentLengthRaw) || !/^\d+$/.test(contentLengthRaw.trim())) {
            fail(
              new FetchSourceError(
                "INVALID_RESPONSE",
                "Malformed Content-Length header in response.",
              ),
            );
            return;
          }
          const declared = Number(contentLengthRaw.trim());
          if (!Number.isSafeInteger(declared)) {
            fail(
              new FetchSourceError(
                "INVALID_RESPONSE",
                "Invalid Content-Length value in response.",
              ),
            );
            return;
          }
          if (declared > maxBytes) {
            fail(
              new FetchSourceError(
                "BODY_TOO_LARGE",
                `Response body is too large: declared size exceeds maximum size limit of ${maxBytes} bytes.`,
              ),
            );
            return;
          }
        }

        const chunks: Buffer[] = [];
        let decodedTotal = 0;
        let wireTotal = 0;

        wireCounter = new Transform({
          transform(chunk: Buffer | string, _enc, cb) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            wireTotal += buf.length;
            if (wireTotal > maxBytes) {
              cb(
                new FetchSourceError(
                  "BODY_TOO_LARGE",
                  `Response body is too large: wire transfer exceeds maximum size limit of ${maxBytes} bytes.`,
                ),
              );
              return;
            }
            cb(null, buf);
          },
        });

        sink = new Writable({
          write(chunk: Buffer | string, _enc, cb) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            decodedTotal += buf.length;
            if (decodedTotal > maxBytes) {
              cb(
                new FetchSourceError(
                  "BODY_TOO_LARGE",
                  `Response body is too large: decoded size exceeds maximum size limit of ${maxBytes} bytes.`,
                ),
              );
              return;
            }
            chunks.push(buf);
            cb();
          },
        });

        if (encoding === "gzip") decoder = zlib.createGunzip();
        else if (encoding === "deflate") decoder = zlib.createInflate();
        else if (encoding === "br") decoder = zlib.createBrotliDecompress();

        incoming.on("aborted", () => {
          fail(
            new FetchSourceError(
              "INVALID_RESPONSE",
              "Response body was aborted before completion (incomplete content).",
            ),
          );
        });

        const pipePromise = decoder
          ? pipeline(incoming, wireCounter, decoder, sink, { signal })
          : pipeline(incoming, wireCounter, sink, { signal });

        void pipePromise.then(
          () => {
            if (settled) return;
            try {
              const bytes: Uint8Array = Buffer.concat(chunks, decodedTotal);
              validateBodyContent(mime, bytes);
              succeed({ status, mime, bytes });
            } catch (err) {
              fail(err);
            }
          },
          (err: unknown) => {
            fail(err);
          },
        );
      };

      const requestOptions: RequestOptions = {
        protocol: target.url.protocol,
        hostname: target.hostname,
        port: target.port,
        method: "GET",
        path: target.requestPath,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: ACCEPT_HEADER,
          "Accept-Encoding": "gzip, deflate",
          Connection: "close",
        },
        agent: false,
        ...(target.isIpLiteral ? {} : { servername: target.hostname }),
        lookup: pinnedLookup,
        signal,
      };

      signal.addEventListener("abort", onAbort, { once: true });

      try {
        req =
          target.url.protocol === "https:"
            ? https.request(requestOptions, onResponse)
            : http.request(requestOptions, onResponse);
      } catch (err) {
        fail(err);
        return;
      }

      // Keep an error listener attached permanently on req so late socket errors after
      // settlement never become uncaught 'error' events.
      req.on("error", (err: Error) => {
        if (!settled) fail(err);
      });
      req.on("aborted", () => {
        if (!settled) {
          fail(
            new FetchSourceError(
              "INVALID_RESPONSE",
              "Request was aborted before a complete response arrived.",
            ),
          );
        }
      });

      if (signal.aborted) {
        onAbort();
        return;
      }

      try {
        req.end();
      } catch (err) {
        fail(err);
      }
    });
  })();
}

// ---------------------------------------------------------------------------
// Options normalization and public entry point
// ---------------------------------------------------------------------------

interface NormalizedLimits {
  maxBytes: number;
  timeoutMs: number;
  maxRedirects: number;
  allowedMimes: ReadonlySet<string>;
}

function normalizeOptions(options?: FetchSourceOptions): NormalizedLimits {
  if (options !== undefined && (typeof options !== "object" || options === null)) {
    throw new FetchSourceError("INVALID_OPTIONS", "Fetch options must be an object.");
  }
  const maxBytes = options?.maxBytes ?? FETCH_LIMITS.maxBytes;
  const timeoutMs = options?.timeoutMs ?? FETCH_LIMITS.timeoutMs;
  const maxRedirects = options?.maxRedirects ?? FETCH_LIMITS.maxRedirects;

  if (
    !Number.isInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > FETCH_LIMITS.maxBytesCeiling
  ) {
    throw new FetchSourceError(
      "INVALID_OPTIONS",
      `maxBytes must be an integer between 1 and ${FETCH_LIMITS.maxBytesCeiling}.`,
    );
  }
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > FETCH_LIMITS.timeoutMsCeiling
  ) {
    throw new FetchSourceError(
      "INVALID_OPTIONS",
      `timeoutMs must be an integer between 1 and ${FETCH_LIMITS.timeoutMsCeiling}.`,
    );
  }
  if (
    !Number.isInteger(maxRedirects) ||
    maxRedirects < 0 ||
    maxRedirects > FETCH_LIMITS.maxRedirectsCeiling
  ) {
    throw new FetchSourceError(
      "INVALID_OPTIONS",
      `maxRedirects must be an integer between 0 and ${FETCH_LIMITS.maxRedirectsCeiling}.`,
    );
  }

  let allowedMimes: ReadonlySet<string> = SUPPORTED_MIMES;
  if (options?.allowedMimes !== undefined) {
    if (!Array.isArray(options.allowedMimes) || options.allowedMimes.length === 0) {
      throw new FetchSourceError(
        "INVALID_OPTIONS",
        "allowedMimes must be a non-empty array of permitted MIME essences.",
      );
    }
    const custom = new Set<string>();
    for (const entry of options.allowedMimes) {
      if (typeof entry !== "string") {
        throw new FetchSourceError(
          "INVALID_OPTIONS",
          "allowedMimes entries must be strings.",
        );
      }
      const normalized = entry.trim().toLowerCase();
      if (!API_ALLOWED_MIMES.has(normalized)) {
        throw new FetchSourceError(
          "INVALID_OPTIONS",
          `MIME type is not permitted in allowedMimes: ${normalized}.`,
        );
      }
      custom.add(normalized);
    }
    allowedMimes = custom;
  }

  return { maxBytes, timeoutMs, maxRedirects, allowedMimes };
}

/**
 * Fetches a public source under the T03 fetch policy.
 *
 * Rejects with `FetchSourceError` (carrying a safe `code` and, for HTTP failures,
 * `status`) on any policy violation, redirect exhaustion, timeout, size overflow,
 * unsupported/malformed MIME, content mismatch, or transport failure.
 */
export async function fetchSource(
  url: string,
  options?: FetchSourceOptions,
): Promise<FetchSourceResult> {
  const limits = normalizeOptions(options);

  const controller = new AbortController();
  const signal = controller.signal;
  const externalSignal = options?.signal;
  let timedOut = false;

  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    controller.abort(
      new FetchSourceError("TIMEOUT", "Request timed out (timeout limit exceeded)."),
    );
  }, limits.timeoutMs);

  const onExternalAbort = () => {
    controller.abort(
      new FetchSourceError("ABORTED", "Request was canceled by caller."),
    );
  };

  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    let target = validateTargetUrl(url);
    let redirectsFollowed = 0;

    for (;;) {
      if (signal.aborted) throw signal.reason;

      const release = await acquireOriginSlot(target.originKey, signal);
      let outcome: HopOutcome;
      try {
        outcome = await performHop(target, limits.maxBytes, limits.allowedMimes, signal);
      } finally {
        release();
      }

      if (REDIRECT_STATUSES.has(outcome.status)) {
        if (redirectsFollowed >= limits.maxRedirects) {
          throw new FetchSourceError(
            "REDIRECT_LIMIT",
            `Too many redirects: redirect limit of ${limits.maxRedirects} exceeded.`,
          );
        }
        redirectsFollowed += 1;

        const location = outcome.location;
        if (
          location === undefined ||
          location.trim() === "" ||
          location.length > FETCH_LIMITS.maxLocationLength ||
          /[\x00-\x1f\x7f]/.test(location)
        ) {
          throw new FetchSourceError(
            "REDIRECT_INVALID",
            `Redirect (HTTP ${outcome.status}) has a missing or invalid Location header.`,
          );
        }

        let nextHref: string;
        try {
          const nextUrl = new URL(location.trim(), target.url);
          // RFC 9110 §10.2.2: inherit original fragment when Location has none.
          if (!location.includes("#") && target.url.hash) {
            nextUrl.hash = target.url.hash;
          }
          nextHref = nextUrl.href;
        } catch {
          throw new FetchSourceError(
            "REDIRECT_INVALID",
            "Redirect Location could not be parsed as a valid URL.",
          );
        }

        // Full policy re-check (scheme, credentials, host, port, DNS all-answers, IP) on redirect.
        target = validateTargetUrl(nextHref);
        continue;
      }

      return {
        url: target.url.href,
        mime: outcome.mime,
        bytes: outcome.bytes,
      };
    }
  } catch (err) {
    if (err instanceof FetchSourceError) throw err;
    if (timedOut) {
      throw new FetchSourceError("TIMEOUT", "Request timed out (timeout limit exceeded).");
    }
    if (signal.aborted && signal.reason instanceof FetchSourceError) {
      throw signal.reason;
    }
    throw mapTransportError(err, signal);
  } finally {
    clearTimeout(timeoutTimer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

