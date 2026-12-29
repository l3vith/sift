import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Anchor } from "../../../shared/types.ts";
import { getCuesWithContext } from "./cues.ts";
import {
  computeRecordDigest,
  normalizeMatchText,
  sha256Bytes,
} from "./normalize.ts";
import {
  computeStableAnchorId,
  validateAnchorLocatorShape,
} from "./provenance.ts";
import {
  EXTRACTED_RECORD_VERSION,
  type ExtractedSourceRecord,
  type MediaCueRecord,
  type ReplayResult,
  type SourceIngestErrorCode,
  type SourceWarning,
} from "./types.ts";

function fail(code: SourceIngestErrorCode, reason: string): ReplayResult {
  return { ok: false, verification: "failed", code, reason };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCueChannel(value: unknown): value is "caption" | "transcript" {
  return value === "caption" || value === "transcript";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Verifies the structural integrity and canonical SHA-256 digest of a stored
 * ExtractedSourceRecord. Rejects any tampered, malformed, or version-mismatched record.
 */
export function verifyRecordIntegrity(
  raw: unknown,
): { ok: true; record: ExtractedSourceRecord } | { ok: false; code: SourceIngestErrorCode; reason: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "MALFORMED_FILE", reason: "Stored record must be an object." };
  }
  if (raw.version !== EXTRACTED_RECORD_VERSION) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      reason: `Unsupported extracted record version: ${String(raw.version)}.`,
    };
  }
  if (raw.untrustedContent !== true) {
    return {
      ok: false,
      code: "TAMPERED_RECORD",
      reason: "Stored record must retain untrustedContent=true flag.",
    };
  }
  if (typeof raw.recordDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(raw.recordDigest)) {
    return {
      ok: false,
      code: "TAMPERED_RECORD",
      reason: "Stored record is missing a valid SHA-256 recordDigest.",
    };
  }
  if (!isPlainObject(raw.source) || typeof raw.source.id !== "string" || !raw.source.id.trim()) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      reason: "Stored record is missing a valid source revision.",
    };
  }
  if (
    typeof raw.source.contentDigest !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(raw.source.contentDigest)
  ) {
    return {
      ok: false,
      code: "TAMPERED_RECORD",
      reason: "Stored source revision has invalid contentDigest format.",
    };
  }
  if (
    raw.contentKind !== "pdf" &&
    raw.contentKind !== "html" &&
    raw.contentKind !== "cues" &&
    raw.contentKind !== "media"
  ) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      reason: `Invalid contentKind: ${String(raw.contentKind)}.`,
    };
  }

  const { recordDigest, ...rest } = raw;
  const expectedDigest = computeRecordDigest(
    rest as unknown as Omit<ExtractedSourceRecord, "recordDigest">,
  );
  if (recordDigest !== expectedDigest) {
    return {
      ok: false,
      code: "TAMPERED_RECORD",
      reason: `Record digest mismatch (expected ${expectedDigest}, got ${recordDigest}).`,
    };
  }

  return { ok: true, record: raw as unknown as ExtractedSourceRecord };
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  tol = 0.015,
): boolean {
  return (
    a.x <= b.x + b.width + tol &&
    a.x + a.width + tol >= b.x &&
    a.y <= b.y + b.height + tol &&
    a.y + a.height + tol >= b.y
  );
}

/**
 * Re-opens and validates an Anchor against a reloaded ExtractedSourceRecord.
 * Never returns verification="verified" for a malformed, out-of-bounds, stale,
 * or tampered record/anchor.
 */
export function replaySourceAnchor(
  rawRecord: unknown,
  rawAnchor: unknown,
  options: {
    frameBlobs?: ReadonlyMap<string, Uint8Array>;
    rawSourceBytes?: Uint8Array;
  } = {},
): ReplayResult {
  const recCheck = verifyRecordIntegrity(rawRecord);
  if (!recCheck.ok) {
    return fail(recCheck.code, recCheck.reason);
  }
  const record = recCheck.record;

  // Optional raw source bytes digest verification
  if (options.rawSourceBytes) {
    const actualHex = `sha256:${sha256Bytes(options.rawSourceBytes)}`;
    if (actualHex !== record.source.contentDigest) {
      return fail(
        "INTEGRITY_MISMATCH",
        `Raw source bytes digest mismatch (expected ${record.source.contentDigest}, got ${actualHex}).`,
      );
    }
  }

  if (!isPlainObject(rawAnchor)) {
    return fail("INVALID_LOCATOR", "Anchor must be a non-null plain object.");
  }
  const anchor = rawAnchor as unknown as Anchor;
  if (typeof anchor.id !== "string" || !anchor.id.trim()) {
    return fail("INVALID_LOCATOR", "Anchor id must be a non-empty string.");
  }
  if (anchor.sourceRevisionId !== record.source.id) {
    return fail(
      "INTEGRITY_MISMATCH",
      `Anchor sourceRevisionId "${anchor.sourceRevisionId}" does not match record "${record.source.id}".`,
    );
  }
  if (anchor.verification === "failed") {
    return fail("INVALID_LOCATOR", "Anchor is already marked failed and cannot replay as verified.");
  }
  if (typeof anchor.rawExcerpt !== "string" || typeof anchor.normalizedMatch !== "string") {
    return fail("INVALID_LOCATOR", "Anchor rawExcerpt and normalizedMatch must be strings.");
  }

  const locCheck = validateAnchorLocatorShape(anchor.locator);
  if (!locCheck.ok) {
    return fail("INVALID_LOCATOR", locCheck.reason);
  }
  const locator = locCheck.locator;

  // Ensure anchor ID is untampered and still matches (sourceRevisionId, locator, normalizedMatch)
  const expectedAnchorId = computeStableAnchorId(
    anchor.sourceRevisionId,
    locator,
    anchor.normalizedMatch,
  );
  if (anchor.id !== expectedAnchorId) {
    return fail(
      "TAMPERED_RECORD",
      `Anchor ID mismatch: expected "${expectedAnchorId}" for locator/excerpt, got "${anchor.id}".`,
    );
  }

  const warnings: SourceWarning[] = [];

  switch (locator.kind) {
    case "pdf": {
      if (record.contentKind !== "pdf" || !record.pdf) {
        return fail("INVALID_LOCATOR", "PDF locator cannot replay against non-PDF record.");
      }
      if (locator.page < 1 || locator.page > record.pdf.pageCount) {
        return fail(
          "INVALID_LOCATOR",
          `PDF page ${locator.page} out of bounds [1, ${record.pdf.pageCount}].`,
        );
      }
      const page = record.pdf.pages[locator.page - 1];
      if (!page || page.unsupportedLayout) {
        return fail("UNSUPPORTED_LAYOUT", `PDF page ${locator.page} has no extractable text.`);
      }
      if (
        locator.printedFolio !== undefined &&
        locator.printedFolio !== page.printedFolio
      ) {
        return fail(
          "INTEGRITY_MISMATCH",
          `PDF page ${locator.page} printed folio mismatch (expected "${page.printedFolio ?? "null"}", anchor has "${locator.printedFolio ?? "null"}").`,
        );
      }

      const normMatch = normalizeMatchText(anchor.normalizedMatch);
      if (!normMatch || !page.normalizedText.includes(normMatch)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `PDF anchor normalizedMatch not found on page ${locator.page}.`,
        );
      }
      if (normalizeMatchText(anchor.rawExcerpt) !== normMatch) {
        return fail(
          "TAMPERED_RECORD",
          "PDF anchor rawExcerpt does not normalize to normalizedMatch.",
        );
      }

      if (locator.box) {
        const overlappingWords = page.words.filter((w) => boxesOverlap(w.box, locator.box!));
        const boxText = normalizeMatchText(overlappingWords.map((w) => w.text).join(" "));
        if (!boxText.includes(normMatch)) {
          return fail(
            "INTEGRITY_MISMATCH",
            `PDF anchor box on page ${locator.page} does not contain the anchored quote.`,
          );
        }
      }

      if (page.rotationDeg !== 0) {
        warnings.push({
          code: "ROTATED_PAGE",
          message: `Replayed anchor on rotated PDF page ${page.page} (${page.rotationDeg}°).`,
          severity: "info",
          location: `page:${page.page}`,
        });
      }

      return {
        ok: true,
        verification: "verified",
        anchor,
        matchedText: anchor.rawExcerpt,
        locator,
        sourceRevisionId: record.source.id,
        warnings,
      };
    }

    case "html": {
      if (record.contentKind !== "html" || !record.html) {
        return fail("INVALID_LOCATOR", "HTML locator cannot replay against non-HTML record.");
      }
      const targetHeading = normalizeMatchText(locator.heading);
      const section = record.html.sections.find(
        (s) => normalizeMatchText(s.heading) === targetHeading,
      );
      if (!section) {
        return fail("INVALID_LOCATOR", `HTML heading "${locator.heading}" not found in record.`);
      }
      if (locator.endOffset > section.normalizedText.length) {
        return fail(
          "INVALID_LOCATOR",
          `HTML offset [${locator.startOffset}, ${locator.endOffset}) exceeds section length ${section.normalizedText.length}.`,
        );
      }
      const slice = section.normalizedText.slice(locator.startOffset, locator.endOffset);
      if (slice !== anchor.normalizedMatch) {
        return fail(
          "INTEGRITY_MISMATCH",
          `HTML slice at [${locator.startOffset}, ${locator.endOffset}) does not match anchor text.`,
        );
      }
      if (normalizeMatchText(anchor.rawExcerpt) !== slice) {
        return fail(
          "TAMPERED_RECORD",
          "HTML anchor rawExcerpt does not normalize to the located slice.",
        );
      }
      return {
        ok: true,
        verification: "verified",
        anchor,
        matchedText: slice,
        locator,
        sourceRevisionId: record.source.id,
        warnings,
      };
    }

    case "table": {
      if (record.contentKind !== "html" || !record.html) {
        return fail("INVALID_LOCATOR", "Table locator cannot replay against non-HTML record.");
      }
      const table = record.html.tables.find((t) => t.tableId === locator.tableId);
      if (!table) {
        return fail("INVALID_LOCATOR", `Table "${locator.tableId ?? "null"}" not found.`);
      }
      const cell = table.cells.find(
        (c) => c.row === locator.row && c.column === locator.column,
      );
      if (!cell) {
        return fail(
          "INVALID_LOCATOR",
          `Table "${table.tableId}" cell (${locator.row}, ${locator.column}) out of bounds.`,
        );
      }
      if (normalizeMatchText(locator.columnHeader) !== normalizeMatchText(cell.columnHeader)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table columnHeader mismatch (expected "${cell.columnHeader}", got "${locator.columnHeader}").`,
        );
      }
      if ((locator.rowHeader ?? null) !== (cell.rowHeader ?? null)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table rowHeader mismatch (expected "${cell.rowHeader ?? "null"}", got "${locator.rowHeader ?? "null"}").`,
        );
      }
      if ((locator.units ?? null) !== (cell.units ?? null)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table units mismatch (expected "${cell.units ?? "null"}", got "${locator.units ?? "null"}").`,
        );
      }
      if ((locator.heading ?? null) !== (table.heading ?? null)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table heading mismatch (expected "${table.heading ?? "null"}", got "${locator.heading ?? "null"}").`,
        );
      }
      if ((locator.denominator ?? null) !== (cell.denominator ?? null)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table denominator mismatch (expected "${cell.denominator ?? "null"}", got "${locator.denominator ?? "null"}").`,
        );
      }
      const anchorFootnotes = locator.footnotes ?? [];
      if (
        anchorFootnotes.length !== cell.footnotes.length ||
        anchorFootnotes.some((f, idx) => f !== cell.footnotes[idx])
      ) {
        return fail(
          "INTEGRITY_MISMATCH",
          "Table footnotes mismatch against extracted table metadata.",
        );
      }
      if (cell.normalizedValue !== anchor.normalizedMatch) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Table cell value mismatch (expected "${cell.normalizedValue}", got "${anchor.normalizedMatch}").`,
        );
      }
      if (table.extractionUncertain) {
        warnings.push({
          code: "TABLE_EXTRACTION_UNCERTAIN",
          message: `Table "${table.tableId}" layout is uncertain.`,
          severity: "warning",
          location: `table:${table.tableId}`,
        });
      }
      return {
        ok: true,
        verification: "verified",
        anchor,
        matchedText: cell.rawValue,
        locator,
        sourceRevisionId: record.source.id,
        warnings,
      };
    }

    case "media": {
      if (locator.channel === "visual_frame") {
        if (record.contentKind !== "media" || !record.media) {
          return fail("INVALID_LOCATOR", "Visual frame locator cannot replay against non-media record.");
        }
        if (locator.frameTimeMs === undefined || locator.frameTimeMs === null) {
          return fail("INVALID_LOCATOR", "Visual frame locator requires frameTimeMs.");
        }
        const durationMs = record.media.probe.durationMs;
        if (!Number.isInteger(durationMs) || durationMs <= 0) {
          return fail("INTEGRITY_MISMATCH", "Media record has an invalid probe duration.");
        }
        const clipStartSourceMs = record.media.probe.clipStartSourceMs;
        if (!isNonNegativeInt(clipStartSourceMs)) {
          return fail("INTEGRITY_MISMATCH", "Media record has a malformed clip start.");
        }
        if (locator.endMs > durationMs) {
          return fail(
            "INVALID_LOCATOR",
            `Media locator endMs (${locator.endMs}) exceeds media duration (${durationMs}ms).`,
          );
        }
        if (locator.startMs > locator.frameTimeMs || locator.endMs <= locator.frameTimeMs) {
          return fail(
            "INVALID_LOCATOR",
            `Frame anchor interval [${locator.startMs}, ${locator.endMs}] must contain frame time ${locator.frameTimeMs}ms.`,
          );
        }
        const frame = record.media.frames.find(
          (f) => f.frameTimeMs === locator.frameTimeMs,
        );
        if (!frame) {
          return fail(
            "INTEGRITY_MISMATCH",
            `No extracted frame recorded at ${locator.frameTimeMs}ms.`,
          );
        }
        if (
          !Number.isInteger(frame.frameTimeMs) ||
          frame.frameTimeMs < 0 ||
          frame.frameTimeMs >= durationMs
        ) {
          return fail("INTEGRITY_MISMATCH", "Recorded frame has an invalid timestamp.");
        }
        if (
          !Number.isInteger(frame.width) ||
          frame.width <= 0 ||
          !Number.isInteger(frame.height) ||
          frame.height <= 0
        ) {
          return fail("INTEGRITY_MISMATCH", "Recorded frame has invalid dimensions.");
        }
        if (
          typeof frame.sha256 !== "string" ||
          !/^sha256:[0-9a-f]{64}$/.test(frame.sha256)
        ) {
          return fail("INTEGRITY_MISMATCH", "Recorded frame has an invalid SHA-256 digest.");
        }
        const expectedFrameSourceTime =
          clipStartSourceMs > 0 ? clipStartSourceMs + frame.frameTimeMs : null;
        if (frame.sourceTimeMs !== expectedFrameSourceTime) {
          return fail("INTEGRITY_MISMATCH", "Recorded frame sourceTimeMs does not match the clip offset.");
        }
        if (locator.sourceTimeMs !== frame.sourceTimeMs) {
          return fail(
            "INTEGRITY_MISMATCH",
            `Frame sourceTimeMs mismatch (expected ${String(frame.sourceTimeMs)}, got ${String(locator.sourceTimeMs)}).`,
          );
        }
        if (options.frameBlobs) {
          const blob = options.frameBlobs.get(frame.frameId);
          if (!blob) {
            return fail(
              "INTEGRITY_MISMATCH",
              `Missing frame image blob for "${frame.frameId}".`,
            );
          }
          const actualSha = `sha256:${sha256Bytes(blob)}`;
          if (actualSha !== frame.sha256) {
            return fail(
              "TAMPERED_RECORD",
              `Frame blob digest mismatch for "${frame.frameId}".`,
            );
          }
        }
        const expectedDesc = normalizeMatchText(
          `Extracted video frame at ${frame.frameTimeMs}ms (${frame.width}x${frame.height}, ${frame.sha256})`,
        );
        if (anchor.normalizedMatch !== expectedDesc) {
          return fail(
            "TAMPERED_RECORD",
            "Visual frame anchor description does not match recorded frame metadata.",
          );
        }
        if (normalizeMatchText(anchor.rawExcerpt) !== expectedDesc) {
          return fail(
            "TAMPERED_RECORD",
            "Visual frame anchor rawExcerpt does not match recorded frame metadata.",
          );
        }
        return {
          ok: true,
          verification: "verified",
          anchor,
          matchedText: anchor.rawExcerpt,
          locator,
          sourceRevisionId: record.source.id,
          frame,
          warnings,
        };
      }

      // Caption / transcript cue replay
      if (locator.channel !== "caption" && locator.channel !== "transcript") {
        return fail(
          "INVALID_LOCATOR",
          `Media cue anchor requires "caption" or "transcript" channel (got ${String(locator.channel)}).`,
        );
      }
      if (locator.frameTimeMs !== undefined && locator.frameTimeMs !== null) {
        return fail(
          "INVALID_LOCATOR",
          "Caption or transcript cue locator must not carry frameTimeMs.",
        );
      }
      if (record.contentKind !== "cues" && record.contentKind !== "media") {
        return fail("MISSING_CAPTIONS", "Source record has no cues to replay.");
      }
      const cuesRecord =
        record.contentKind === "cues"
          ? record.cues ?? null
          : record.media?.cues ?? null;
      if (!cuesRecord || !Array.isArray(cuesRecord.cues) || cuesRecord.cues.length === 0) {
        return fail("MISSING_CAPTIONS", "Source record has no cues to replay.");
      }
      if (!isNonNegativeInt(cuesRecord.clipStartSourceMs)) {
        return fail("INTEGRITY_MISMATCH", "Cue record has a malformed clipStartSourceMs.");
      }
      if (
        record.contentKind === "media" &&
        record.media &&
        !isNonNegativeInt(record.media.probe.durationMs)
      ) {
        return fail("INTEGRITY_MISMATCH", "Media record has a malformed probe duration.");
      }
      if (
        record.contentKind === "media" &&
        record.media &&
        record.media.probe.clipStartSourceMs !== cuesRecord.clipStartSourceMs
      ) {
        return fail("INTEGRITY_MISMATCH", "Media clip start does not match sidecar cue clip start.");
      }
      const rawDurationMs =
        record.contentKind === "media"
          ? record.media?.probe.durationMs ?? cuesRecord.durationMs
          : cuesRecord.durationMs;
      if (rawDurationMs === undefined) {
        return fail("INTEGRITY_MISMATCH", "Cue record is missing media duration metadata.");
      }
      if (rawDurationMs !== null && !isNonNegativeInt(rawDurationMs)) {
        return fail("INTEGRITY_MISMATCH", "Cue record has a malformed media duration.");
      }
      if (rawDurationMs !== null && locator.endMs > rawDurationMs) {
        return fail(
          "INVALID_LOCATOR",
          `Media locator endMs (${locator.endMs}) exceeds media duration (${rawDurationMs}ms).`,
        );
      }

      const ctx = getCuesWithContext(cuesRecord.cues, locator.startMs, locator.endMs);
      if (ctx.matched.length === 0) {
        return fail(
          "INTEGRITY_MISMATCH",
          `No cues overlap interval [${locator.startMs}, ${locator.endMs}]ms.`,
        );
      }
      for (const cue of ctx.matched as MediaCueRecord[]) {
        if (
          !Number.isInteger(cue.startMs) ||
          !Number.isInteger(cue.endMs) ||
          cue.startMs < 0 ||
          cue.endMs <= cue.startMs
        ) {
          return fail(
            "INTEGRITY_MISMATCH",
            `Recorded cue ${String(cue.cueId)} has malformed timestamps.`,
          );
        }
        if (!isCueChannel(cue.channel)) {
          return fail(
            "INTEGRITY_MISMATCH",
            `Recorded cue ${String(cue.cueId)} has an unsupported channel.`,
          );
        }
        if (rawDurationMs !== null && cue.endMs > rawDurationMs) {
          return fail(
            "INTEGRITY_MISMATCH",
            `Recorded cue ${String(cue.cueId)} ends at ${cue.endMs}ms beyond media duration ${rawDurationMs}ms.`,
          );
        }
        if (cue.channel !== locator.channel) {
          return fail(
            "INTEGRITY_MISMATCH",
            `Recorded cue channel "${cue.channel}" does not match locator channel "${locator.channel}".`,
          );
        }
      }
      const combinedNorm = normalizeMatchText(
        ctx.matched.map((c) => c.normalizedText).join(" "),
      );
      if (!anchor.normalizedMatch || !combinedNorm.includes(anchor.normalizedMatch)) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Anchored cue text not found in [${locator.startMs}, ${locator.endMs}]ms.`,
        );
      }
      const expectedSourceTime =
        cuesRecord.clipStartSourceMs > 0
          ? cuesRecord.clipStartSourceMs + locator.startMs
          : ctx.matched[0].sourceTimeMs;
      if (expectedSourceTime !== null && !isNonNegativeInt(expectedSourceTime)) {
        return fail("INTEGRITY_MISMATCH", "Recorded cue sourceTimeMs metadata is malformed.");
      }
      if (locator.sourceTimeMs !== expectedSourceTime) {
        return fail(
          "INTEGRITY_MISMATCH",
          `Cue sourceTimeMs mismatch (expected ${String(expectedSourceTime)}, got ${String(locator.sourceTimeMs)}).`,
        );
      }

      return {
        ok: true,
        verification: "verified",
        anchor,
        matchedText: ctx.matched.map((c) => c.rawText).join("\n"),
        locator,
        sourceRevisionId: record.source.id,
        contextCues: ctx,
        warnings,
      };
    }
  }
}

const SAFE_ID_RE = /^[a-zA-Z0-9._:-]+$/;

function safeFileStem(sourceId: string): string | null {
  if (!SAFE_ID_RE.test(sourceId) || sourceId.includes("..")) {
    return null;
  }
  return sourceId.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function assertContainedPath(baseDir: string, targetPath: string): string | null {
  const baseResolved = resolve(baseDir);
  const targetResolved = resolve(baseResolved, targetPath);
  if (
    targetResolved !== baseResolved &&
    !targetResolved.startsWith(baseResolved + sep)
  ) {
    return null;
  }
  return targetResolved;
}

/**
 * Safely persists an ExtractedSourceRecord (and optional extracted PNG frames)
 * inside an authorized investigation directory.
 */
export async function saveExtractedSource(
  baseDir: string,
  record: ExtractedSourceRecord,
  frameBlobs?: ReadonlyMap<string, Uint8Array>,
): Promise<
  | { ok: true; recordPath: string; framesDir: string | null }
  | { ok: false; code: SourceIngestErrorCode; reason: string }
> {
  const integrity = verifyRecordIntegrity(record);
  if (!integrity.ok) return integrity;

  const stem = safeFileStem(record.source.id);
  if (!stem) {
    return {
      ok: false,
      code: "PATH_TRAVERSAL",
      reason: `Unsafe source ID for storage: "${record.source.id}".`,
    };
  }

  const recordPath = assertContainedPath(baseDir, `${stem}.json`);
  if (!recordPath) {
    return {
      ok: false,
      code: "PATH_TRAVERSAL",
      reason: "Resolved record path escapes investigation directory.",
    };
  }

  await mkdir(resolve(baseDir), { recursive: true });
  await writeFile(recordPath, JSON.stringify(record, null, 2), "utf8");

  let framesDir: string | null = null;
  if (frameBlobs && frameBlobs.size > 0 && record.media) {
    framesDir = assertContainedPath(baseDir, `${stem}.frames`);
    if (!framesDir) {
      return {
        ok: false,
        code: "PATH_TRAVERSAL",
        reason: "Resolved frames directory escapes investigation directory.",
      };
    }
    await mkdir(framesDir, { recursive: true });
    for (const frame of record.media.frames) {
      const blob = frameBlobs.get(frame.frameId);
      if (!blob || !frame.artifactFileName) continue;
      const framePath = assertContainedPath(framesDir, frame.artifactFileName);
      if (!framePath) {
        return {
          ok: false,
          code: "PATH_TRAVERSAL",
          reason: `Unsafe frame artifact filename: "${frame.artifactFileName}".`,
        };
      }
      await writeFile(framePath, blob);
    }
  }

  return { ok: true, recordPath, framesDir };
}

/**
 * Reloads an ExtractedSourceRecord (and optional frame blobs) from disk and
 * validates its canonical digest and optional frame SHA-256 digests.
 */
export async function loadExtractedSource(
  baseDir: string,
  sourceId: string,
  options: { loadFrames?: boolean } = {},
): Promise<
  | { ok: true; record: ExtractedSourceRecord; frameBlobs: Map<string, Uint8Array> }
  | { ok: false; code: SourceIngestErrorCode; reason: string }
> {
  const stem = safeFileStem(sourceId);
  if (!stem) {
    return {
      ok: false,
      code: "PATH_TRAVERSAL",
      reason: `Unsafe source ID: "${sourceId}".`,
    };
  }
  const recordPath = assertContainedPath(baseDir, `${stem}.json`);
  if (!recordPath) {
    return {
      ok: false,
      code: "PATH_TRAVERSAL",
      reason: "Resolved record path escapes investigation directory.",
    };
  }

  let rawText: string;
  try {
    rawText = await readFile(recordPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      reason: `Failed to read stored record: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      reason: `Invalid JSON in stored record: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const check = verifyRecordIntegrity(parsed);
  if (!check.ok) return check;
  const record = check.record;

  if (record.source.id !== sourceId) {
    return {
      ok: false,
      code: "INTEGRITY_MISMATCH",
      reason: `Loaded record source ID "${record.source.id}" does not match requested "${sourceId}".`,
    };
  }

  const frameBlobs = new Map<string, Uint8Array>();
  if (options.loadFrames && record.media) {
    const framesDir = assertContainedPath(baseDir, `${stem}.frames`);
    if (!framesDir) {
      return {
        ok: false,
        code: "PATH_TRAVERSAL",
        reason: "Resolved frames directory escapes investigation directory.",
      };
    }
    for (const frame of record.media.frames) {
      if (!frame.artifactFileName) continue;
      const framePath = assertContainedPath(framesDir, frame.artifactFileName);
      if (!framePath) {
        return {
          ok: false,
          code: "PATH_TRAVERSAL",
          reason: `Unsafe frame artifact filename: "${frame.artifactFileName}".`,
        };
      }
      try {
        const bytes = await readFile(framePath);
        const actualSha = `sha256:${sha256Bytes(bytes)}`;
        if (actualSha !== frame.sha256) {
          return {
            ok: false,
            code: "TAMPERED_RECORD",
            reason: `Stored frame "${frame.frameId}" digest mismatch (expected ${frame.sha256}, got ${actualSha}).`,
          };
        }
        frameBlobs.set(frame.frameId, new Uint8Array(bytes));
      } catch (err) {
        return {
          ok: false,
          code: "INTEGRITY_MISMATCH",
          reason: `Failed to load stored frame "${frame.frameId}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  return { ok: true, record, frameBlobs };
}
