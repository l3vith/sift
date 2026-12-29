import {
  computeRecordDigest,
  detectUntrustedInstructions,
  extractLeadsFromText,
  normalizeMatchText,
} from "./normalize.ts";
import { buildSourceRevision } from "./provenance.ts";
import {
  DEFAULT_INGEST_LIMITS,
  EXTRACTED_RECORD_VERSION,
  EXTRACTOR_VERSION,
  type CueExtractionRecord,
  type ExtractedSourceRecord,
  type IngestLimits,
  type IngestMetadataInput,
  type MediaCueRecord,
  type SourceIngestResult,
  type SourceWarning,
  type UntrustedInstructionFlag,
} from "./types.ts";

const VTT_TIME_RE = /^(?:(\d{1,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const SRT_TIME_RE = /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/;
const VTT_VOICE_RE = /<v(?:\.[^>\s]+)*\s+([^>]+)>/i;

function parseVttTimestampMs(token: string): number | null {
  const m = VTT_TIME_RE.exec(token.trim());
  if (!m) return null;
  const hours = m[1] ? Number(m[1]) : 0;
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const ms = Number(m[4]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    !Number.isInteger(seconds) ||
    !Number.isInteger(ms)
  ) {
    return null;
  }
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + ms;
}

function parseSrtTimestampMs(token: string): number | null {
  const m = SRT_TIME_RE.exec(token.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const ms = Number(m[4]);
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + ms;
}

function stripCueMarkup(raw: string): { text: string; speaker: string | null } {
  const voiceMatch = VTT_VOICE_RE.exec(raw);
  const speaker = voiceMatch ? normalizeMatchText(voiceMatch[1]) : null;
  const stripped = raw
    .replace(/<v(?:\.[^>\s]+)*\s+[^>]+>/gi, "")
    .replace(/<\/?(?:c|i|b|u|v|ruby|rt|lang|font)(?:\.[^>\s]+)*[^>]*>/gi, "")
    .replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "");
  return { text: stripped, speaker: speaker || null };
}

function parseWebVtt(
  text: string,
  channel: "caption" | "transcript",
  clipStartSourceMs: number,
  maxCues: number,
  durationMs: number | null,
): { ok: true; cues: MediaCueRecord[]; warnings: SourceWarning[] } | { ok: false; reason: string } {
  const warnings: SourceWarning[] = [];
  const cleaned = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = cleaned.split(/\n{2,}/);

  const header = blocks[0]?.trim() ?? "";
  if (!/^WEBVTT(?:\s|$)/.test(header)) {
    return { ok: false, reason: "WebVTT file must begin with WEBVTT header." };
  }

  const cues: MediaCueRecord[] = [];
  for (let b = 1; b < blocks.length; b++) {
    const rawBlock = blocks[b].trim();
    if (!rawBlock) continue;
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(rawBlock)) continue;

    const lines = rawBlock.split("\n");
    let timingIdx = 0;
    let explicitId: string | null = null;
    if (!lines[0].includes("-->")) {
      if (lines.length >= 2 && lines[1].includes("-->")) {
        explicitId = lines[0].trim();
        timingIdx = 1;
      } else {
        return {
          ok: false,
          reason: `Malformed WebVTT cue block at index ${b}: missing timestamp arrow.`,
        };
      }
    }

    const timingLine = lines[timingIdx].trim();
    const arrowParts = timingLine.split("-->");
    if (arrowParts.length !== 2) {
      return { ok: false, reason: `Malformed WebVTT timing line: "${timingLine}".` };
    }
    const startToken = arrowParts[0].trim();
    const endToken = arrowParts[1].trim().split(/\s+/)[0] ?? "";
    const startMs = parseVttTimestampMs(startToken);
    const endMs = parseVttTimestampMs(endToken);

    if (startMs === null || endMs === null) {
      return {
        ok: false,
        reason: `Invalid WebVTT timestamp in "${timingLine}".`,
      };
    }
    if (endMs <= startMs) {
      return {
        ok: false,
        reason: `WebVTT cue endMs (${endMs}) must be strictly greater than startMs (${startMs}).`,
      };
    }
    if (durationMs !== null && endMs > durationMs) {
      warnings.push({
        code: "CUE_EXCEEDS_DURATION",
        message: `Cue ${cues.length + 1} ends at ${endMs}ms, beyond media duration ${durationMs}ms.`,
        severity: "warning",
        location: `media:${startMs}-${endMs}`,
      });
    }

    const payloadRaw = lines.slice(timingIdx + 1).join("\n").trim();
    const { text: strippedText, speaker } = stripCueMarkup(payloadRaw);
    const normalizedText = normalizeMatchText(strippedText);
    if (normalizedText.length === 0) {
      warnings.push({
        code: "EMPTY_CUE_SKIPPED",
        message: `Skipped empty WebVTT cue at ${startMs}-${endMs}ms.`,
        severity: "info",
        location: `media:${startMs}-${endMs}`,
      });
      continue;
    }

    if (cues.length >= maxCues) {
      return { ok: false, reason: `Cue count exceeds limit (${maxCues}).` };
    }

    cues.push({
      cueId: explicitId ? `cue:${explicitId}` : `cue:${cues.length + 1}`,
      index: cues.length,
      startMs,
      endMs,
      sourceTimeMs: clipStartSourceMs > 0 ? clipStartSourceMs + startMs : null,
      channel,
      speaker,
      rawText: payloadRaw,
      normalizedText,
    });
  }

  return { ok: true, cues, warnings };
}

function parseSrt(
  text: string,
  channel: "caption" | "transcript",
  clipStartSourceMs: number,
  maxCues: number,
  durationMs: number | null,
): { ok: true; cues: MediaCueRecord[]; warnings: SourceWarning[] } | { ok: false; reason: string } {
  const warnings: SourceWarning[] = [];
  const cleaned = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!cleaned) {
    return { ok: false, reason: "SRT payload is empty." };
  }
  const blocks = cleaned.split(/\n{2,}/);
  const cues: MediaCueRecord[] = [];

  for (let b = 0; b < blocks.length; b++) {
    const lines = blocks[b].trim().split("\n");
    if (lines.length === 0) continue;

    let timingIdx = 0;
    let explicitId: string | null = null;
    if (/^\d+$/.test(lines[0].trim()) && lines.length >= 2 && lines[1].includes("-->")) {
      explicitId = lines[0].trim();
      timingIdx = 1;
    } else if (!lines[0].includes("-->")) {
      return {
        ok: false,
        reason: `Malformed SRT cue block at index ${b}: missing timestamp arrow.`,
      };
    }

    const timingLine = lines[timingIdx].trim();
    const arrowParts = timingLine.split("-->");
    if (arrowParts.length !== 2) {
      return { ok: false, reason: `Malformed SRT timing line: "${timingLine}".` };
    }
    const startMs = parseSrtTimestampMs(arrowParts[0].trim());
    const endMs = parseSrtTimestampMs(arrowParts[1].trim().split(/\s+/)[0] ?? "");
    if (startMs === null || endMs === null) {
      return { ok: false, reason: `Invalid SRT timestamp in "${timingLine}".` };
    }
    if (endMs <= startMs) {
      return {
        ok: false,
        reason: `SRT cue endMs (${endMs}) must be strictly greater than startMs (${startMs}).`,
      };
    }
    if (durationMs !== null && endMs > durationMs) {
      warnings.push({
        code: "CUE_EXCEEDS_DURATION",
        message: `Cue ${cues.length + 1} ends at ${endMs}ms, beyond media duration ${durationMs}ms.`,
        severity: "warning",
        location: `media:${startMs}-${endMs}`,
      });
    }

    const payloadRaw = lines.slice(timingIdx + 1).join("\n").trim();
    const { text: strippedText, speaker } = stripCueMarkup(payloadRaw);
    const normalizedText = normalizeMatchText(strippedText);
    if (normalizedText.length === 0) continue;

    if (cues.length >= maxCues) {
      return { ok: false, reason: `Cue count exceeds limit (${maxCues}).` };
    }

    cues.push({
      cueId: explicitId ? `cue:${explicitId}` : `cue:${cues.length + 1}`,
      index: cues.length,
      startMs,
      endMs,
      sourceTimeMs: clipStartSourceMs > 0 ? clipStartSourceMs + startMs : null,
      channel,
      speaker,
      rawText: payloadRaw,
      normalizedText,
    });
  }

  return { ok: true, cues, warnings };
}

function parseJsonCues(
  text: string,
  defaultChannel: "caption" | "transcript",
  clipStartSourceMs: number,
  maxCues: number,
  durationMs: number | null,
): { ok: true; cues: MediaCueRecord[]; warnings: SourceWarning[] } | { ok: false; reason: string } {
  const warnings: SourceWarning[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "Invalid JSON cue payload." };
  }
  const items = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { cues?: unknown }).cues)
      ? (parsed as { cues: unknown[] }).cues
      : null;

  if (!items) {
    return { ok: false, reason: "JSON cues must be an array or an object with a cues array." };
  }
  if (items.length > maxCues) {
    return { ok: false, reason: `Cue count (${items.length}) exceeds limit (${maxCues}).` };
  }

  const cues: MediaCueRecord[] = [];
  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, reason: `Cue entry ${i} must be an object.` };
    }
    const obj = raw as Record<string, unknown>;
    const startMs = obj.startMs;
    const endMs = obj.endMs;
    const cueText = obj.text;
    if (typeof startMs !== "number" || !Number.isInteger(startMs) || startMs < 0) {
      return { ok: false, reason: `Cue entry ${i} startMs must be a non-negative integer.` };
    }
    if (typeof endMs !== "number" || !Number.isInteger(endMs) || endMs <= startMs) {
      return { ok: false, reason: `Cue entry ${i} endMs must be an integer > startMs.` };
    }
    if (typeof cueText !== "string" || normalizeMatchText(cueText).length === 0) {
      return { ok: false, reason: `Cue entry ${i} text must be a non-empty string.` };
    }
    const ch = obj.channel;
    if (ch !== undefined && ch !== "caption" && ch !== "transcript") {
      return { ok: false, reason: `Cue entry ${i} channel must be "caption" or "transcript".` };
    }
    const sourceTimeMs =
      typeof obj.sourceTimeMs === "number" && Number.isInteger(obj.sourceTimeMs) && obj.sourceTimeMs >= 0
        ? obj.sourceTimeMs
        : clipStartSourceMs > 0
          ? clipStartSourceMs + startMs
          : null;
    if (durationMs !== null && endMs > durationMs) {
      warnings.push({
        code: "CUE_EXCEEDS_DURATION",
        message: `Cue ${i + 1} ends at ${endMs}ms, beyond media duration ${durationMs}ms.`,
        severity: "warning",
        location: `media:${startMs}-${endMs}`,
      });
    }

    cues.push({
      cueId: typeof obj.cueId === "string" && obj.cueId.trim() ? obj.cueId.trim() : `cue:${i + 1}`,
      index: i,
      startMs,
      endMs,
      sourceTimeMs,
      channel: ch ?? defaultChannel,
      speaker: typeof obj.speaker === "string" && obj.speaker.trim() ? obj.speaker.trim() : null,
      rawText: cueText,
      normalizedText: normalizeMatchText(cueText),
    });
  }

  return { ok: true, cues, warnings };
}

/**
 * Ensures cue IDs are unique even if a subtitle file repeats numeric labels.
 */
function ensureUniqueCueIds(cues: MediaCueRecord[]): void {
  const seen = new Set<string>();
  for (const cue of cues) {
    let candidate = cue.cueId;
    if (seen.has(candidate)) {
      let suffix = 2;
      while (seen.has(`${candidate}#${suffix}`)) suffix++;
      cue.cueId = `${candidate}#${suffix}`;
    }
    seen.add(cue.cueId);
  }
}

export function parseCueBytes(
  bytes: Uint8Array,
  mimeType: string,
  options: {
    channel?: "caption" | "transcript";
    clipStartSourceMs?: number;
    maxCues?: number;
    durationMs?: number | null;
  } = {},
):
  | { ok: true; record: CueExtractionRecord; warnings: SourceWarning[]; untrustedFlags: UntrustedInstructionFlag[] }
  | { ok: false; code: "MISSING_CAPTIONS" | "MALFORMED_FILE" | "MEDIA_LIMIT_EXCEEDED"; message: string } {
  const rawChannel: unknown =
    options.channel === undefined ? "caption" : options.channel;
  if (rawChannel !== "caption" && rawChannel !== "transcript") {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: 'Cue channel must be "caption" or "transcript".',
    };
  }
  const channel = rawChannel;
  const rawClipStart: unknown =
    options.clipStartSourceMs === undefined ? 0 : options.clipStartSourceMs;
  if (
    typeof rawClipStart !== "number" ||
    !Number.isInteger(rawClipStart) ||
    rawClipStart < 0
  ) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "Cue clipStartSourceMs must be a non-negative integer.",
    };
  }
  const clipStartSourceMs = rawClipStart;
  const maxCues = options.maxCues ?? DEFAULT_INGEST_LIMITS.maxCues;
  const rawDuration: unknown =
    options.durationMs === undefined ? null : options.durationMs;
  if (
    rawDuration !== null &&
    (typeof rawDuration !== "number" ||
      !Number.isInteger(rawDuration) ||
      rawDuration < 0)
  ) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "Cue media duration must be a non-negative integer or null.",
    };
  }
  const durationMs = rawDuration as number | null;

  if (bytes.byteLength === 0) {
    return { ok: false, code: "MISSING_CAPTIONS", message: "Cue payload is empty." };
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  let format: "webvtt" | "srt" | "json";
  let parsed:
    | { ok: true; cues: MediaCueRecord[]; warnings: SourceWarning[] }
    | { ok: false; reason: string };

  if (mimeType === "text/vtt" || /^WEBVTT(?:\s|$)/i.test(text.replace(/^\uFEFF/, "").trimStart())) {
    format = "webvtt";
    parsed = parseWebVtt(text, channel, clipStartSourceMs, maxCues, durationMs);
  } else if (mimeType === "application/json" || text.trimStart().startsWith("[") || text.trimStart().startsWith("{")) {
    format = "json";
    parsed = parseJsonCues(text, channel, clipStartSourceMs, maxCues, durationMs);
  } else {
    format = "srt";
    parsed = parseSrt(text, channel, clipStartSourceMs, maxCues, durationMs);
  }

  if (!parsed.ok) {
    return {
      ok: false,
      code: /limit/i.test(parsed.reason) ? "MEDIA_LIMIT_EXCEEDED" : "MALFORMED_FILE",
      message: parsed.reason,
    };
  }

  if (parsed.cues.length === 0) {
    return {
      ok: false,
      code: "MISSING_CAPTIONS",
      message: "No valid timestamped cues found in source.",
    };
  }

  ensureUniqueCueIds(parsed.cues);

  const untrustedFlags: UntrustedInstructionFlag[] = [];
  const warnings = [...parsed.warnings];

  // Warn on out-of-order cues
  for (let i = 1; i < parsed.cues.length; i++) {
    if (parsed.cues[i].startMs < parsed.cues[i - 1].startMs) {
      warnings.push({
        code: "NON_MONOTONIC_CUES",
        message: `Cue ${parsed.cues[i].cueId} starts before previous cue (${parsed.cues[i].startMs}ms < ${parsed.cues[i - 1].startMs}ms).`,
        severity: "warning",
        location: `media:${parsed.cues[i].startMs}-${parsed.cues[i].endMs}`,
      });
    }
  }

  for (const cue of parsed.cues) {
    const flags = detectUntrustedInstructions(
      cue.rawText,
      `media:${cue.startMs}-${cue.endMs}`,
    );
    if (flags.length > 0) {
      untrustedFlags.push(...flags);
      warnings.push({
        code: "UNTRUSTED_INSTRUCTIONS_DETECTED",
        message: `Detected ${flags.length} instruction-like pattern(s) in cue ${cue.cueId}.`,
        severity: "warning",
        location: `media:${cue.startMs}-${cue.endMs}`,
      });
    }
  }

  return {
    ok: true,
    record: {
      format,
      clipStartSourceMs,
      cueCount: parsed.cues.length,
      durationMs,
      cues: parsed.cues,
    },
    warnings,
    untrustedFlags,
  };
}

/**
 * Returns cues overlapping [startMs, endMs] plus the immediately preceding and
 * following turn for surrounding context (PLAN.md section 6).
 */
export function getCuesWithContext(
  cues: readonly MediaCueRecord[],
  startMs: number,
  endMs: number,
): {
  previous: MediaCueRecord | null;
  matched: MediaCueRecord[];
  next: MediaCueRecord | null;
} {
  const ordered = [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const matchedIndices: number[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i];
    if (c.endMs > startMs && c.startMs < endMs) {
      matchedIndices.push(i);
    }
  }
  if (matchedIndices.length === 0) {
    return { previous: null, matched: [], next: null };
  }
  const firstIdx = matchedIndices[0];
  const lastIdx = matchedIndices[matchedIndices.length - 1];
  return {
    previous: firstIdx > 0 ? ordered[firstIdx - 1] : null,
    matched: matchedIndices.map((idx) => ordered[idx]),
    next: lastIdx < ordered.length - 1 ? ordered[lastIdx + 1] : null,
  };
}

export function extractCuesSource(
  bytes: Uint8Array,
  mimeType: string,
  meta: IngestMetadataInput = {},
  overrides: Partial<IngestLimits> = {},
): SourceIngestResult {
  const limits: IngestLimits = { ...DEFAULT_INGEST_LIMITS, ...overrides };

  if (bytes.byteLength > limits.maxBytes) {
    return {
      ok: false,
      code: "OVERSIZED_RESPONSE",
      message: `Cue payload (${bytes.byteLength} bytes) exceeds limit (${limits.maxBytes} bytes).`,
      warnings: [],
    };
  }

  const parsed = parseCueBytes(bytes, mimeType, {
    channel: meta.cueChannel === undefined ? "caption" : meta.cueChannel,
    clipStartSourceMs:
      meta.clipStartSourceMs === undefined ? 0 : meta.clipStartSourceMs,
    maxCues: limits.maxCues,
    durationMs: meta.mediaDurationMs === undefined ? null : meta.mediaDurationMs,
  });

  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.code,
      message: parsed.message,
      warnings: [],
    };
  }

  const leads = parsed.record.cues.flatMap((c) =>
    extractLeadsFromText(c.rawText, `media:${c.startMs}-${c.endMs}`),
  );

  const normalizedMime =
    parsed.record.format === "webvtt"
      ? "text/vtt"
      : parsed.record.format === "json"
        ? "application/json"
        : "application/x-subrip";

  const source = buildSourceRevision(bytes, normalizedMime, meta);

  const baseRecord: Omit<ExtractedSourceRecord, "recordDigest"> = {
    version: EXTRACTED_RECORD_VERSION,
    extractorVersion: EXTRACTOR_VERSION,
    extractionSettings: {
      maxPages: limits.maxPages,
      maxFrames: limits.maxFrames,
      maxFrameDimension: limits.maxFrameDimension,
      clipStartSourceMs: parsed.record.clipStartSourceMs,
      cueFormat: parsed.record.format,
      cueChannel:
        meta.cueChannel === undefined ? "caption" : meta.cueChannel,
    },
    source,
    contentKind: "cues",
    untrustedContent: true,
    warnings: parsed.warnings,
    untrustedFlags: parsed.untrustedFlags,
    leads,
    cues: parsed.record,
  };

  return {
    ok: true,
    record: {
      ...baseRecord,
      recordDigest: computeRecordDigest(baseRecord),
    },
  };
}
