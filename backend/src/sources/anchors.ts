import type {
  Anchor,
  HtmlLocator,
  MediaLocator,
  NormalizedBox,
  PdfLocator,
  TableLocator,
} from "../../../shared/types.ts";
import { getCuesWithContext } from "./cues.ts";
import {
  findAllNormalizedMatches,
  normalizeMatchText,
  normalizeTextWithMap,
  rawSliceForNormalized,
} from "./normalize.ts";
import { computeStableAnchorId } from "./provenance.ts";
import type {
  AnchorCreationResult,
  AnchorRequest,
  ExtractedSourceRecord,
  MediaCueRecord,
  PdfPageRecord,
  SourceWarning,
} from "./types.ts";

function isCueChannel(value: unknown): value is "caption" | "transcript" {
  return value === "caption" || value === "transcript";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function unionBoxesForNormSpan(
  page: PdfPageRecord,
  normStart: number,
  normEnd: number,
): NormalizedBox | null {
  if (page.words.length === 0) return null;

  // Reconstruct normalized char spans for each word in page.normalizedText
  let cursor = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (const w of page.words) {
    const wNorm = w.normalized;
    if (!wNorm) continue;
    const idx = page.normalizedText.indexOf(wNorm, cursor);
    if (idx === -1) continue;
    const wStart = idx;
    const wEnd = idx + wNorm.length;
    cursor = wEnd;

    if (wEnd > normStart && wStart < normEnd) {
      found = true;
      if (w.box.x < minX) minX = w.box.x;
      if (w.box.y < minY) minY = w.box.y;
      if (w.box.x + w.box.width > maxX) maxX = w.box.x + w.box.width;
      if (w.box.y + w.box.height > maxY) maxY = w.box.y + w.box.height;
    }
  }

  if (!found) return null;
  const round4 = (v: number) => Math.round(v * 10000) / 10000;
  const x = round4(Math.max(0, Math.min(1, minX)));
  const y = round4(Math.max(0, Math.min(1, minY)));
  const width = round4(Math.max(0.0005, Math.min(1 - x, maxX - x)));
  const height = round4(Math.max(0.0005, Math.min(1 - y, maxY - y)));
  return { x, y, width, height };
}

/**
 * Builds a verified, deterministic, stable Anchor from an ExtractedSourceRecord.
 * Refuses to guess on repeated matches, out-of-bounds pages/rows/times, or missing text.
 */
export function createSourceAnchor(
  record: ExtractedSourceRecord,
  request: AnchorRequest,
): AnchorCreationResult {
  const warnings: SourceWarning[] = [];

  if (typeof request !== "object" || request === null) {
    return {
      ok: false,
      code: "INVALID_LOCATOR",
      reason: "Anchor request must be a non-null object.",
    };
  }
  const requestKind = (request as { kind?: unknown }).kind;
  if (
    requestKind !== "pdf" &&
    requestKind !== "html" &&
    requestKind !== "table" &&
    requestKind !== "media_cue" &&
    requestKind !== "media_frame"
  ) {
    return {
      ok: false,
      code: "INVALID_LOCATOR",
      reason: `Unsupported anchor request kind: ${String(requestKind)}.`,
    };
  }

  switch (request.kind) {
    case "pdf": {
      if (record.contentKind !== "pdf" || !record.pdf) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Source record is not a PDF document.",
        };
      }
      if (!Number.isInteger(request.page) || request.page < 1 || request.page > record.pdf.pageCount) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `PDF page ${request.page} is out of bounds [1, ${record.pdf.pageCount}].`,
        };
      }
      const page = record.pdf.pages[request.page - 1];
      if (!page || page.unsupportedLayout) {
        return {
          ok: false,
          code: "UNSUPPORTED_LAYOUT",
          reason: `PDF page ${request.page} has no extractable text.`,
        };
      }
      if (
        request.expectedPrintedFolio !== undefined &&
        request.expectedPrintedFolio !== null &&
        page.printedFolio !== request.expectedPrintedFolio
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `PDF page ${request.page} printed folio "${page.printedFolio ?? "none"}" does not match expected "${request.expectedPrintedFolio}".`,
        };
      }

      const normQuote = normalizeMatchText(request.quote);
      if (!normQuote) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "PDF anchor quote must be non-empty.",
        };
      }
      const map = normalizeTextWithMap(page.rawText);
      const matches = findAllNormalizedMatches(map.normalized, normQuote);
      if (matches.length === 0) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Quote not found on PDF page ${request.page}.`,
        };
      }
      if (matches.length > 1 && request.occurrence === undefined) {
        return {
          ok: false,
          code: "AMBIGUOUS_LOCATOR",
          reason: `Quote occurs ${matches.length} times on PDF page ${request.page}; specify an explicit occurrence index.`,
        };
      }
      const occ = request.occurrence ?? 0;
      if (!Number.isInteger(occ) || occ < 0 || occ >= matches.length) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Occurrence index ${occ} is out of range [0, ${matches.length - 1}].`,
        };
      }

      const chosen = matches[occ];
      const rawExcerpt = rawSliceForNormalized(map, chosen.start, chosen.end);
      const box = unionBoxesForNormSpan(page, chosen.start, chosen.end);

      if (page.rotationDeg !== 0) {
        warnings.push({
          code: "ROTATED_PAGE",
          message: `Anchor rests on rotated PDF page ${page.page} (${page.rotationDeg}°).`,
          severity: "info",
          location: `page:${page.page}`,
        });
      }
      if (page.folioMatchesPage === false) {
        warnings.push({
          code: "PAGE_FOLIO_MISMATCH",
          message: `PDF position ${page.page} differs from printed folio "${page.printedFolio}".`,
          severity: "info",
          location: `page:${page.page}`,
        });
      }

      const locator: PdfLocator = {
        kind: "pdf",
        page: page.page,
        printedFolio: page.printedFolio,
        box,
      };
      const id = computeStableAnchorId(record.source.id, locator, normQuote);

      const anchor: Anchor = {
        id,
        sourceRevisionId: record.source.id,
        rawExcerpt,
        normalizedMatch: normQuote,
        locator,
        verification: "verified",
        access: request.access ?? "direct",
      };
      return { ok: true, anchor, warnings };
    }

    case "html": {
      if (record.contentKind !== "html" || !record.html) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Source record is not an HTML document.",
        };
      }
      const targetHeading = normalizeMatchText(request.heading);
      const section = record.html.sections.find(
        (s) => normalizeMatchText(s.heading) === targetHeading,
      );
      if (!section) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `HTML heading "${request.heading}" not found.`,
        };
      }
      const normQuote = normalizeMatchText(request.quote);
      if (!normQuote) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "HTML anchor quote must be non-empty.",
        };
      }
      const map = normalizeTextWithMap(section.rawText);
      const matches = findAllNormalizedMatches(map.normalized, normQuote);
      if (matches.length === 0) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Quote not found under HTML heading "${section.heading}".`,
        };
      }
      if (matches.length > 1 && request.occurrence === undefined) {
        return {
          ok: false,
          code: "AMBIGUOUS_LOCATOR",
          reason: `Quote occurs ${matches.length} times under heading "${section.heading}"; specify an explicit occurrence index.`,
        };
      }
      const occ = request.occurrence ?? 0;
      if (!Number.isInteger(occ) || occ < 0 || occ >= matches.length) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Occurrence index ${occ} is out of range [0, ${matches.length - 1}].`,
        };
      }

      const chosen = matches[occ];
      const rawExcerpt = rawSliceForNormalized(map, chosen.start, chosen.end);

      const locator: HtmlLocator = {
        kind: "html",
        heading: section.heading,
        startOffset: chosen.start,
        endOffset: chosen.end,
      };
      const id = computeStableAnchorId(record.source.id, locator, normQuote);

      const anchor: Anchor = {
        id,
        sourceRevisionId: record.source.id,
        rawExcerpt,
        normalizedMatch: normQuote,
        locator,
        verification: "verified",
        access: request.access ?? "direct",
      };
      return { ok: true, anchor, warnings };
    }

    case "table": {
      if (record.contentKind !== "html" || !record.html) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Source record does not contain HTML tables.",
        };
      }
      const table = record.html.tables.find((t) => t.tableId === request.tableId);
      if (!table) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Table "${request.tableId}" not found.`,
        };
      }
      if (
        !Number.isInteger(request.row) ||
        !Number.isInteger(request.column) ||
        request.row < 0 ||
        request.column < 0
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Table row and column must be non-negative integers.",
        };
      }
      const cell = table.cells.find(
        (c) => c.row === request.row && c.column === request.column,
      );
      if (!cell) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Table "${table.tableId}" cell (${request.row}, ${request.column}) is out of bounds.`,
        };
      }
      if (table.extractionUncertain) {
        warnings.push({
          code: "TABLE_EXTRACTION_UNCERTAIN",
          message: `Table "${table.tableId}" layout is flagged uncertain; verify visually before recomputing.`,
          severity: "warning",
          location: `table:${table.tableId}`,
        });
      }

      const locator: TableLocator = {
        kind: "table",
        page: null,
        heading: table.heading,
        tableId: table.tableId,
        row: cell.row,
        column: cell.column,
        rowHeader: cell.rowHeader,
        columnHeader: cell.columnHeader,
        units: cell.units,
        denominator: cell.denominator,
        footnotes: [...cell.footnotes],
      };
      const id = computeStableAnchorId(
        record.source.id,
        locator,
        cell.normalizedValue,
      );

      const anchor: Anchor = {
        id,
        sourceRevisionId: record.source.id,
        rawExcerpt: cell.rawValue,
        normalizedMatch: cell.normalizedValue,
        locator,
        verification: "verified",
        access: request.access ?? "direct",
      };
      return { ok: true, anchor, warnings };
    }

    case "media_cue": {
      if (
        !Number.isInteger(request.startMs) ||
        !Number.isInteger(request.endMs) ||
        request.startMs < 0 ||
        request.endMs <= request.startMs
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media cue range requires integer 0 <= startMs < endMs.",
        };
      }
      if (request.channel !== undefined && !isCueChannel(request.channel)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: 'Media cue channel must be "caption" or "transcript".',
        };
      }
      if (request.quote !== undefined && typeof request.quote !== "string") {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media cue quote must be a string.",
        };
      }

      const cuesRecord =
        record.contentKind === "cues"
          ? record.cues ?? null
          : record.contentKind === "media"
            ? record.media?.cues ?? null
            : null;
      if (
        !cuesRecord ||
        !Array.isArray(cuesRecord.cues) ||
        cuesRecord.cues.length === 0
      ) {
        return {
          ok: false,
          code: "MISSING_CAPTIONS",
          reason: "Source record has no timestamped cues.",
        };
      }

      if (!isNonNegativeInt(cuesRecord.clipStartSourceMs)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Cue record has a malformed clipStartSourceMs.",
        };
      }
      if (
        record.contentKind === "media" &&
        record.media &&
        !isNonNegativeInt(record.media.probe.durationMs)
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media record has a malformed probe duration.",
        };
      }
      if (
        record.contentKind === "media" &&
        record.media &&
        record.media.probe.clipStartSourceMs !== cuesRecord.clipStartSourceMs
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media clip start does not match sidecar cue clip start.",
        };
      }
      const rawDurationMs =
        record.contentKind === "media"
          ? record.media?.probe.durationMs ?? cuesRecord.durationMs
          : cuesRecord.durationMs;
      if (rawDurationMs === undefined) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Cue record is missing media duration metadata.",
        };
      }
      if (rawDurationMs !== null && !isNonNegativeInt(rawDurationMs)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Cue record has a malformed media duration.",
        };
      }
      if (rawDurationMs !== null && request.endMs > rawDurationMs) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Requested cue interval [${request.startMs}, ${request.endMs}] exceeds media duration ${rawDurationMs}ms.`,
        };
      }

      const ctx = getCuesWithContext(cuesRecord.cues, request.startMs, request.endMs);
      if (ctx.matched.length === 0) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `No cues overlap interval [${request.startMs}, ${request.endMs}]ms.`,
        };
      }

      for (const cue of ctx.matched as MediaCueRecord[]) {
        if (
          !Number.isInteger(cue.startMs) ||
          !Number.isInteger(cue.endMs) ||
          cue.startMs < 0 ||
          cue.endMs <= cue.startMs
        ) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            reason: `Cue ${String(cue.cueId)} has malformed timestamps.`,
          };
        }
        if (!isCueChannel(cue.channel)) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            reason: `Cue ${String(cue.cueId)} has an unsupported channel.`,
          };
        }
        if (rawDurationMs !== null && cue.endMs > rawDurationMs) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            reason: `Cue ${String(cue.cueId)} ends at ${cue.endMs}ms beyond media duration ${rawDurationMs}ms.`,
          };
        }
      }
      const actualChannel = ctx.matched[0].channel;
      if (!ctx.matched.every((c) => c.channel === actualChannel)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Matched cues span multiple channels and cannot be verified as one channel.",
        };
      }
      if (request.channel !== undefined && request.channel !== actualChannel) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Requested channel "${request.channel}" does not match recorded cue channel "${actualChannel}".`,
        };
      }

      const combinedRaw = ctx.matched.map((c) => c.rawText).join("\n");
      const combinedNorm = normalizeMatchText(
        ctx.matched.map((c) => c.normalizedText).join(" "),
      );

      let rawExcerpt = combinedRaw;
      let normalizedMatch = combinedNorm;
      if (request.quote !== undefined) {
        const normQuote = normalizeMatchText(request.quote);
        if (!normQuote || !combinedNorm.includes(normQuote)) {
          return {
            ok: false,
            code: "INVALID_LOCATOR",
            reason: `Requested quote does not appear in cues for [${request.startMs}, ${request.endMs}]ms.`,
          };
        }
        normalizedMatch = normQuote;
        rawExcerpt = request.quote;
      }

      const firstCue = ctx.matched[0];
      const clipOffset = cuesRecord.clipStartSourceMs;
      const sourceTimeMs =
        clipOffset > 0 ? clipOffset + request.startMs : firstCue.sourceTimeMs;
      if (sourceTimeMs !== null && !isNonNegativeInt(sourceTimeMs)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Cue record has malformed sourceTimeMs metadata.",
        };
      }

      const locator: MediaLocator = {
        kind: "media",
        startMs: request.startMs,
        endMs: request.endMs,
        frameTimeMs: null,
        sourceTimeMs,
        channel: request.channel ?? actualChannel,
      };
      const id = computeStableAnchorId(
        record.source.id,
        locator,
        normalizedMatch,
      );

      const anchor: Anchor = {
        id,
        sourceRevisionId: record.source.id,
        rawExcerpt,
        normalizedMatch,
        locator,
        verification: "verified",
        access: request.access ?? "direct",
      };
      return { ok: true, anchor, warnings };
    }

    case "media_frame": {
      if (record.contentKind !== "media" || !record.media) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Source record is not a media source.",
        };
      }
      if (!Number.isInteger(request.frameTimeMs) || request.frameTimeMs < 0) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "frameTimeMs must be a non-negative integer.",
        };
      }
      if (
        request.toleranceMs !== undefined &&
        (typeof request.toleranceMs !== "number" ||
          !Number.isFinite(request.toleranceMs) ||
          request.toleranceMs < 0)
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "toleranceMs must be a non-negative finite number.",
        };
      }
      const durationMs = record.media.probe.durationMs;
      if (!Number.isInteger(durationMs) || durationMs <= 0) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media record has an invalid probe duration.",
        };
      }
      const clipStartSourceMs = record.media.probe.clipStartSourceMs;
      if (!isNonNegativeInt(clipStartSourceMs)) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Media record has a malformed clip start.",
        };
      }
      if (request.frameTimeMs >= durationMs) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Requested frame timestamp ${request.frameTimeMs}ms is outside media duration ${durationMs}ms.`,
        };
      }
      const tolerance = request.toleranceMs ?? 50;
      const frame = record.media.frames.find(
        (f) => Math.abs(f.frameTimeMs - request.frameTimeMs) <= tolerance,
      );
      if (!frame) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `No extracted frame found within ±${tolerance}ms of ${request.frameTimeMs}ms.`,
        };
      }
      if (
        !Number.isInteger(frame.frameTimeMs) ||
        frame.frameTimeMs < 0 ||
        frame.frameTimeMs >= durationMs
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Extracted frame has an invalid timestamp.",
        };
      }
      if (
        !Number.isInteger(frame.width) ||
        frame.width <= 0 ||
        !Number.isInteger(frame.height) ||
        frame.height <= 0
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Extracted frame has invalid dimensions.",
        };
      }
      if (
        typeof frame.sha256 !== "string" ||
        !/^sha256:[0-9a-f]{64}$/.test(frame.sha256)
      ) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Extracted frame has an invalid SHA-256 digest.",
        };
      }
      const expectedFrameSourceTime =
        clipStartSourceMs > 0 ? clipStartSourceMs + frame.frameTimeMs : null;
      if (frame.sourceTimeMs !== expectedFrameSourceTime) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Extracted frame sourceTimeMs does not match the clip offset.",
        };
      }

      const startMs = request.startMs ?? frame.frameTimeMs;
      const endMs =
        request.endMs ?? Math.min(durationMs, Math.max(frame.frameTimeMs + 1, startMs + 1));

      if (!Number.isInteger(startMs) || !Number.isInteger(endMs) || startMs < 0 || endMs <= startMs) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: "Frame anchor requires valid integer 0 <= startMs < endMs.",
        };
      }
      if (startMs > frame.frameTimeMs || endMs <= frame.frameTimeMs) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Frame anchor interval [${startMs}, ${endMs}] must contain frame time ${frame.frameTimeMs}ms.`,
        };
      }
      if (endMs > durationMs) {
        return {
          ok: false,
          code: "INVALID_LOCATOR",
          reason: `Frame anchor interval [${startMs}, ${endMs}] exceeds media duration ${durationMs}ms.`,
        };
      }

      const description = `Extracted video frame at ${frame.frameTimeMs}ms (${frame.width}x${frame.height}, ${frame.sha256})`;
      const normalizedMatch = normalizeMatchText(description);

      const locator: MediaLocator = {
        kind: "media",
        startMs,
        endMs,
        frameTimeMs: frame.frameTimeMs,
        sourceTimeMs: frame.sourceTimeMs,
        channel: "visual_frame",
      };
      const id = computeStableAnchorId(
        record.source.id,
        locator,
        normalizedMatch,
      );

      const anchor: Anchor = {
        id,
        sourceRevisionId: record.source.id,
        rawExcerpt: description,
        normalizedMatch,
        locator,
        verification: "verified",
        access: request.access ?? "direct",
      };
      return { ok: true, anchor, warnings };
    }
  }
}
