import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/digest.ts";
import type {
  DetectedLead,
  ExtractedSourceRecord,
  UntrustedInstructionFlag,
} from "./types.ts";

export interface NormalizedTextMap {
  raw: string;
  normalized: string;
  /** For each index i in normalized, rawStart[i] is the inclusive char index in raw. */
  rawStart: number[];
  /** For each index i in normalized, rawEnd[i] is the exclusive char index in raw. */
  rawEnd: number[];
}

const LIGATURE_MAP: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

const CHAR_MAP: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201A": "'",
  "\u201B": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u201E": '"',
  "\u2013": "-",
  "\u2014": "-",
  "\u2212": "-",
  "\u00A0": " ",
  "\u2007": " ",
  "\u202F": " ",
  "\u200B": "",
  "\u200C": "",
  "\u200D": "",
  "\uFEFF": "",
};

function isWhitespace(ch: string): boolean {
  return /\s/u.test(ch) || ch === "\u00A0" || ch === "\u2007" || ch === "\u202F";
}

/**
 * Normalizes text for deterministic quote/offset matching while preserving an
 * exact offset map back to the verbatim raw string.
 */
export function normalizeTextWithMap(raw: string): NormalizedTextMap {
  const rawStart: number[] = [];
  const rawEnd: number[] = [];
  let normalized = "";
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;

  for (let i = 0; i < raw.length; ) {
    const codePoint = raw.codePointAt(i)!;
    const ch = String.fromCodePoint(codePoint);
    const step = ch.length;
    const start = i;
    const end = i + step;
    i = end;

    if (Object.hasOwn(CHAR_MAP, ch)) {
      const mapped = CHAR_MAP[ch];
      if (mapped === "") {
        continue;
      }
      if (mapped === " ") {
        if (normalized.length > 0) {
          if (pendingSpaceStart === -1) pendingSpaceStart = start;
          pendingSpaceEnd = end;
        }
        continue;
      }
      if (pendingSpaceStart !== -1) {
        normalized += " ";
        rawStart.push(pendingSpaceStart);
        rawEnd.push(pendingSpaceEnd);
        pendingSpaceStart = -1;
        pendingSpaceEnd = -1;
      }
      for (const outCh of mapped) {
        normalized += outCh;
        rawStart.push(start);
        rawEnd.push(end);
      }
      continue;
    }

    if (isWhitespace(ch)) {
      if (normalized.length > 0) {
        if (pendingSpaceStart === -1) pendingSpaceStart = start;
        pendingSpaceEnd = end;
      }
      continue;
    }

    const replacement = Object.hasOwn(LIGATURE_MAP, ch)
      ? LIGATURE_MAP[ch]
      : ch.normalize("NFC");

    if (replacement.length === 0) continue;

    if (pendingSpaceStart !== -1) {
      normalized += " ";
      rawStart.push(pendingSpaceStart);
      rawEnd.push(pendingSpaceEnd);
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }

    for (let k = 0; k < replacement.length; k++) {
      normalized += replacement[k];
      rawStart.push(start);
      rawEnd.push(end);
    }
  }

  return { raw, normalized, rawStart, rawEnd };
}

export function normalizeMatchText(input: string): string {
  return normalizeTextWithMap(input).normalized;
}

/**
 * Returns the verbatim substring of `map.raw` covering `[normStart, normEnd)`
 * in `map.normalized`. Throws if bounds are invalid.
 */
export function rawSliceForNormalized(
  map: NormalizedTextMap,
  normStart: number,
  normEnd: number,
): string {
  if (
    !Number.isInteger(normStart) ||
    !Number.isInteger(normEnd) ||
    normStart < 0 ||
    normEnd <= normStart ||
    normEnd > map.normalized.length
  ) {
    throw new RangeError(
      `Invalid normalized slice [${normStart}, ${normEnd}) for length ${map.normalized.length}`,
    );
  }
  const s = map.rawStart[normStart];
  const e = map.rawEnd[normEnd - 1];
  return map.raw.slice(s, e);
}

/**
 * Returns ALL exact (including overlapping) match spans for `needle` in `haystack`.
 */
export function findAllNormalizedMatches(
  haystack: string,
  needle: string,
): Array<{ start: number; end: number }> {
  const normNeedle = normalizeMatchText(needle);
  if (normNeedle.length === 0) return [];
  const matches: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;
  while (searchFrom <= haystack.length - normNeedle.length) {
    const idx = haystack.indexOf(normNeedle, searchFrom);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + normNeedle.length });
    searchFrom = idx + 1;
  }
  return matches;
}

export function sha256Bytes(bytes: Uint8Array): string {
  const hash = createHash("sha256");
  hash.update(bytes);
  return hash.digest("hex");
}

export function sha256String(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeRecordDigest(
  record: Omit<ExtractedSourceRecord, "recordDigest">,
): string {
  return `sha256:${sha256String(canonicalJson(record))}`;
}

export function bareMimeType(rawMime: string): string {
  const trimmed = rawMime.trim().toLowerCase();
  const semi = trimmed.indexOf(";");
  return (semi === -1 ? trimmed : trimmed.slice(0, semi)).trim();
}

export function sniffMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;

  // PDF: %PDF-
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    const headAscii = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 64)))
      .toString("latin1")
      .toLowerCase();
    return headAscii.includes("webm") ? "video/webm" : "video/x-matroska";
  }

  // MP4 / MOV ISO BMFF: offset 4..7 == 'ftyp'
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = Buffer.from(bytes.subarray(8, 12)).toString("latin1");
    if (brand === "qt  ") return "video/quicktime";
    if (brand === "M4A ") return "audio/mp4";
    return "video/mp4";
  }

  // Ogg: OggS
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "video/ogg";
  }

  // WAV/AVI: RIFF....WAVE or AVI
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    const form = Buffer.from(bytes.subarray(8, 12)).toString("latin1");
    if (form === "WAVE") return "audio/wav";
    if (form === "AVI ") return "video/x-msvideo";
  }

  // Text-based sniffing (strip UTF-8 BOM)
  let offset = 0;
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    offset = 3;
  }
  const head = Buffer.from(
    bytes.subarray(offset, Math.min(bytes.length, 512)),
  )
    .toString("utf8")
    .trimStart();

  if (/^WEBVTT(?:\s|$)/i.test(head)) {
    return "text/vtt";
  }
  if (
    /^\d+\s*\r?\n\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/m.test(
      head,
    ) ||
    /^\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/m.test(head)
  ) {
    return "application/x-subrip";
  }
  if (
    /^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<main[\s>]|<article[\s>]|<section[\s>]|<h[1-6][\s>]|<table[\s>]|<div[\s>]|<p[\s>])/i.test(
      head,
    )
  ) {
    return "text/html";
  }
  if (head.startsWith("{") || head.startsWith("[")) {
    return "application/json";
  }

  return null;
}

export function canonicalizeHttpUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  parsed.hostname = parsed.hostname.toLowerCase();
  if (
    (parsed.protocol === "http:" && parsed.port === "80") ||
    (parsed.protocol === "https:" && parsed.port === "443")
  ) {
    parsed.port = "";
  }
  parsed.hash = "";
  return parsed.toString();
}

const UNTRUSTED_PATTERNS: Array<{
  kind: UntrustedInstructionFlag["kind"];
  regex: RegExp;
}> = [
  {
    kind: "instruction_override",
    regex:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directives?)\b/i,
  },
  {
    kind: "instruction_override",
    regex:
      /\b(?:you\s+are\s+now|act\s+as\s+(?:a|an|the)\s+system|new\s+system\s+prompt|developer\s+message)\b/i,
  },
  {
    kind: "tool_invocation",
    regex:
      /\b(?:call|invoke|execute|run)\s+(?:the\s+)?(?:tool|function|shell|command|fetchSource|bash|curl)\b/i,
  },
  {
    kind: "markup_injection",
    regex: /<\/?(?:system|assistant|tool_call|function_call|developer)\b[^>]*>/i,
  },
];

/**
 * Flags prompt-injection or tool-invocation phrases found in untrusted evidence.
 * Never mutates or executes content; callers surface flags as warnings only.
 */
export function detectUntrustedInstructions(
  text: string,
  location: string,
): UntrustedInstructionFlag[] {
  const flags: UntrustedInstructionFlag[] = [];
  for (const { kind, regex } of UNTRUSTED_PATTERNS) {
    const match = regex.exec(text);
    if (match) {
      const start = Math.max(0, match.index - 24);
      const end = Math.min(text.length, match.index + match[0].length + 40);
      flags.push({
        kind,
        snippet: text.slice(start, end).replace(/\s+/g, " ").trim(),
        location,
      });
    }
  }
  return flags;
}

const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/g;
const ARXIV_REGEX =
  /\barXiv\s*:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi;
const URL_REGEX = /\bhttps?:\/\/[^\s<>"')]+/gi;

/**
 * Extracts outbound identifiers and URLs as leads only (never direct evidence).
 */
export function extractLeadsFromText(
  text: string,
  location: string,
): DetectedLead[] {
  const seen = new Set<string>();
  const leads: DetectedLead[] = [];

  const pushLead = (
    kind: DetectedLead["kind"],
    value: string,
    rawText: string,
  ) => {
    const cleaned = value.replace(/[.,;:!?]+$/, "");
    const key = `${kind}:${cleaned.toLowerCase()}`;
    if (seen.has(key) || cleaned.length === 0) return;
    seen.add(key);
    leads.push({ kind, value: cleaned, rawText, location });
  };

  for (const match of text.matchAll(DOI_REGEX)) {
    pushLead("doi", match[1], match[0]);
  }
  for (const match of text.matchAll(ARXIV_REGEX)) {
    pushLead("arxiv", match[1], match[0]);
  }
  for (const match of text.matchAll(URL_REGEX)) {
    const canon = canonicalizeHttpUrl(match[0].replace(/[.,;:!?]+$/, ""));
    if (canon) {
      pushLead("url", canon, match[0]);
    }
  }

  return leads;
}
