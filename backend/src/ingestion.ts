import { fetchSource, FetchSourceError, type FetchSourceOptions } from "./fetchSource.ts";
import {
  DEFAULT_INGEST_LIMITS,
  bareMimeType,
  canonicalizeHttpUrl,
  createSourceAnchor,
  extractCuesSource,
  extractHtmlSource,
  extractMediaSource,
  extractPdfSource,
  getCuesWithContext,
  loadExtractedSource,
  replaySourceAnchor,
  sampleWindowTimestamps,
  saveExtractedSource,
  sniffMimeFromBytes,
  verifyRecordIntegrity,
  type IngestLimits,
  type IngestMetadataInput,
  type SourceIngestResult,
} from "./sources/index.ts";

export * from "./sources/index.ts";
export {
  createSourceAnchor,
  getCuesWithContext,
  loadExtractedSource,
  replaySourceAnchor,
  sampleWindowTimestamps,
  saveExtractedSource,
  verifyRecordIntegrity,
};

export type RemoteFetcher = (
  url: string,
  options?: FetchSourceOptions,
) => Promise<{ url: string; mime: string; bytes: Uint8Array }>;

const SUPPORTED_HTML_MIMES = new Set(["text/html", "application/xhtml+xml"]);
const SUPPORTED_CUE_MIMES = new Set([
  "text/vtt",
  "application/x-subrip",
  "text/srt",
  "application/json",
]);
const SUPPORTED_MEDIA_MIMES = new Set([
  "video/webm",
  "video/mp4",
  "video/quicktime",
  "video/x-matroska",
  "video/ogg",
  "video/x-msvideo",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
]);

/**
 * Ingests raw bytes from an authorized upload, local source pack, or fetched response.
 * Validates MIME consistency against magic bytes and enforces size/format bounds.
 */
export async function ingestBytesSource(
  input: {
    mime: string;
    bytes: Uint8Array;
    meta?: IngestMetadataInput;
  },
  overrides: Partial<IngestLimits> = {},
): Promise<SourceIngestResult> {
  const limits: IngestLimits = { ...DEFAULT_INGEST_LIMITS, ...overrides };
  const declaredMime = bareMimeType(input.mime);
  const bytes = input.bytes;
  const meta = input.meta ?? {};

  if (!(bytes instanceof Uint8Array)) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "Source bytes must be a Uint8Array.",
      warnings: [],
    };
  }
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "Source payload is empty.",
      warnings: [],
    };
  }
  if (bytes.byteLength > limits.maxBytes) {
    return {
      ok: false,
      code: "OVERSIZED_RESPONSE",
      message: `Source payload (${bytes.byteLength} bytes) exceeds maximum (${limits.maxBytes} bytes).`,
      warnings: [],
    };
  }

  const sniffed = sniffMimeFromBytes(bytes);

  // Reject clear MIME spoofing (e.g. HTML bytes declared as PDF, or executable binary declared as HTML)
  if (declaredMime === "application/pdf") {
    if (sniffed !== "application/pdf") {
      return {
        ok: false,
        code: "MALFORMED_FILE",
        message: `Declared application/pdf but sniffed ${sniffed ?? "unknown"}.`,
        warnings: [],
      };
    }
    return extractPdfSource(bytes, meta, limits);
  }

  if (SUPPORTED_HTML_MIMES.has(declaredMime)) {
    if (sniffed === "application/pdf" || (sniffed && SUPPORTED_MEDIA_MIMES.has(sniffed))) {
      return {
        ok: false,
        code: "UNSUPPORTED_MIME",
        message: `Declared ${declaredMime} conflicts with sniffed binary type ${sniffed}.`,
        warnings: [],
      };
    }
    return extractHtmlSource(bytes, meta, limits);
  }

  if (SUPPORTED_CUE_MIMES.has(declaredMime)) {
    if (sniffed === "application/pdf" || (sniffed && SUPPORTED_MEDIA_MIMES.has(sniffed))) {
      return {
        ok: false,
        code: "UNSUPPORTED_MIME",
        message: `Declared ${declaredMime} conflicts with sniffed binary type ${sniffed}.`,
        warnings: [],
      };
    }
    return extractCuesSource(bytes, declaredMime, meta, limits);
  }

  if (SUPPORTED_MEDIA_MIMES.has(declaredMime)) {
    return extractMediaSource(bytes, declaredMime, meta, limits);
  }

  // Allow unambiguous sniffed dispatch only if declaredMime is generic octet-stream
  if (declaredMime === "application/octet-stream" && sniffed) {
    if (sniffed === "application/pdf") {
      return extractPdfSource(bytes, meta, limits);
    }
    if (SUPPORTED_HTML_MIMES.has(sniffed)) {
      return extractHtmlSource(bytes, meta, limits);
    }
    if (SUPPORTED_CUE_MIMES.has(sniffed)) {
      return extractCuesSource(bytes, sniffed, meta, limits);
    }
    if (SUPPORTED_MEDIA_MIMES.has(sniffed)) {
      return extractMediaSource(bytes, sniffed, meta, limits);
    }
  }

  return {
    ok: false,
    code: "UNSUPPORTED_MIME",
    message: `Unsupported MIME type "${declaredMime || "(empty)"}" (sniffed: ${sniffed ?? "unknown"}).`,
    warnings: [],
  };
}

/**
 * T04 integration entry point for remote source ingestion.
 * Delegates all network/redirect/SSRF policy enforcement to fetchSource.ts.
 */
export async function ingestRemoteSource(
  url: string,
  options: {
    meta?: IngestMetadataInput;
    limits?: Partial<IngestLimits>;
    fetchOptions?: FetchSourceOptions;
    fetcher?: RemoteFetcher;
  } = {},
): Promise<SourceIngestResult> {
  const canonicalInput = canonicalizeHttpUrl(url);
  if (!canonicalInput) {
    return {
      ok: false,
      code: "INVALID_URL",
      message: `Invalid or disallowed source URL: "${url}".`,
      warnings: [],
    };
  }

  const runFetch = options.fetcher ?? fetchSource;
  let fetched: { url: string; mime: string; bytes: Uint8Array };
  try {
    fetched = options.fetchOptions
      ? await runFetch(canonicalInput, options.fetchOptions)
      : await runFetch(canonicalInput);
  } catch (err) {
    const fetchCode = err instanceof FetchSourceError ? `[${err.code}] ` : "";
    return {
      ok: false,
      code: "FETCH_FAILED",
      message: `Failed to fetch "${canonicalInput}": ${fetchCode}${err instanceof Error ? err.message : String(err)}`,
      warnings: [],
    };
  }

  const finalUrl = canonicalizeHttpUrl(fetched.url);
  if (!finalUrl) {
    return {
      ok: false,
      code: "INVALID_URL",
      message: `Fetched final URL is invalid or disallowed: "${fetched.url}".`,
      warnings: [],
    };
  }

  return ingestBytesSource(
    {
      mime: fetched.mime,
      bytes: fetched.bytes,
      meta: {
        ...options.meta,
        canonicalUrl: finalUrl,
      },
    },
    options.limits,
  );
}
