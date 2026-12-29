import { canonicalJson } from "../../../shared/digest.ts";
import type {
  AnchorLocator,
  SourceRevision,
} from "../../../shared/types.ts";
import {
  canonicalizeHttpUrl,
  sha256Bytes,
  sha256String,
} from "./normalize.ts";
import type { IngestMetadataInput } from "./types.ts";

const MEDIA_CHANNELS = new Set([
  "transcript",
  "audio",
  "visual_frame",
  "caption",
]);

function isFiniteAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min;
}

function isIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min;
}

export function buildSourceRevision(
  bytes: Uint8Array,
  mediaType: string,
  meta: IngestMetadataInput = {},
): SourceRevision {
  const hex = sha256Bytes(bytes);
  const contentDigest = `sha256:${hex}`;
  const canonicalUrl =
    meta.canonicalUrl && typeof meta.canonicalUrl === "string"
      ? canonicalizeHttpUrl(meta.canonicalUrl)
      : null;

  return {
    id: `src:sha256:${hex.slice(0, 16)}`,
    canonicalUrl,
    uploadId: meta.uploadId ?? null,
    title: meta.title?.trim() || canonicalUrl || meta.uploadId || `Source ${hex.slice(0, 8)}`,
    publisher: meta.publisher?.trim() || null,
    publishedAt: meta.publishedAt?.trim() || null,
    accessedAt: meta.accessedAt ?? new Date().toISOString(),
    contentDigest,
    mediaType,
    accessStatus: meta.accessStatus ?? "accessible",
    rightsNote:
      meta.rightsNote?.trim() ||
      "Untrusted retrieved or supplied source; retain original attribution and verify redistribution rights.",
  };
}

/**
 * Generates a deterministic, stable anchor ID bound to the source revision,
 * typed locator, and normalized excerpt.
 */
export function computeStableAnchorId(
  sourceRevisionId: string,
  locator: AnchorLocator,
  normalizedMatch: string,
): string {
  const payload = canonicalJson({
    sourceRevisionId,
    locator,
    normalizedMatch,
  });
  return `anc:${sha256String(payload).slice(0, 16)}`;
}

/**
 * Strictly validates an AnchorLocator shape and numeric bounds with zero coercion.
 */
export function validateAnchorLocatorShape(
  locator: unknown,
): { ok: true; locator: AnchorLocator } | { ok: false; reason: string } {
  if (typeof locator !== "object" || locator === null || Array.isArray(locator)) {
    return { ok: false, reason: "Locator must be a non-null plain object." };
  }
  const raw = locator as Record<string, unknown>;

  switch (raw.kind) {
    case "pdf": {
      if (!isIntAtLeast(raw.page, 1)) {
        return { ok: false, reason: "PDF page must be a 1-based integer." };
      }
      if (
        raw.printedFolio !== undefined &&
        raw.printedFolio !== null &&
        typeof raw.printedFolio !== "string"
      ) {
        return {
          ok: false,
          reason: "PDF printedFolio must be a string, null, or undefined.",
        };
      }
      if (raw.box !== undefined && raw.box !== null) {
        if (
          typeof raw.box !== "object" ||
          raw.box === null ||
          Array.isArray(raw.box)
        ) {
          return { ok: false, reason: "PDF box must be an object or null." };
        }
        const { x, y, width, height } = raw.box as Record<string, unknown>;
        if (
          !isFiniteAtLeast(x, 0) ||
          !isFiniteAtLeast(y, 0) ||
          !isFiniteAtLeast(width, Number.EPSILON) ||
          !isFiniteAtLeast(height, Number.EPSILON) ||
          x + width > 1.0001 ||
          y + height > 1.0001
        ) {
          return {
            ok: false,
            reason:
              "PDF box must use normalized finite coordinates in [0, 1] with positive width and height.",
          };
        }
      }
      return { ok: true, locator: raw as unknown as AnchorLocator };
    }

    case "html": {
      if (typeof raw.heading !== "string" || raw.heading.trim().length === 0) {
        return { ok: false, reason: "HTML locator requires a non-empty heading." };
      }
      if (!isIntAtLeast(raw.startOffset, 0)) {
        return {
          ok: false,
          reason: "HTML startOffset must be a non-negative integer.",
        };
      }
      if (!isIntAtLeast(raw.endOffset, 1) || raw.endOffset <= raw.startOffset) {
        return {
          ok: false,
          reason: "HTML endOffset must be an integer strictly greater than startOffset.",
        };
      }
      return { ok: true, locator: raw as unknown as AnchorLocator };
    }

    case "media": {
      if (!isIntAtLeast(raw.startMs, 0)) {
        return {
          ok: false,
          reason: "Media startMs must be a non-negative integer.",
        };
      }
      if (!isIntAtLeast(raw.endMs, 1) || raw.endMs <= raw.startMs) {
        return {
          ok: false,
          reason: "Media endMs must be an integer strictly greater than startMs.",
        };
      }
      if (
        raw.frameTimeMs !== undefined &&
        raw.frameTimeMs !== null &&
        !isIntAtLeast(raw.frameTimeMs, 0)
      ) {
        return {
          ok: false,
          reason: "Media frameTimeMs must be a non-negative integer or null.",
        };
      }
      if (
        raw.sourceTimeMs !== undefined &&
        raw.sourceTimeMs !== null &&
        !isIntAtLeast(raw.sourceTimeMs, 0)
      ) {
        return {
          ok: false,
          reason: "Media sourceTimeMs must be a non-negative integer or null.",
        };
      }
      if (
        raw.channel !== undefined &&
        (typeof raw.channel !== "string" || !MEDIA_CHANNELS.has(raw.channel))
      ) {
        return {
          ok: false,
          reason: `Media channel must be one of ${Array.from(MEDIA_CHANNELS).join(", ")}.`,
        };
      }
      return { ok: true, locator: raw as unknown as AnchorLocator };
    }

    case "table": {
      if (
        raw.page !== undefined &&
        raw.page !== null &&
        !isIntAtLeast(raw.page, 1)
      ) {
        return {
          ok: false,
          reason: "Table page must be a 1-based integer or null.",
        };
      }
      if (!isIntAtLeast(raw.row, 0) || !isIntAtLeast(raw.column, 0)) {
        return {
          ok: false,
          reason: "Table row and column must be non-negative integers.",
        };
      }
      if (
        typeof raw.columnHeader !== "string" ||
        raw.columnHeader.trim().length === 0
      ) {
        return {
          ok: false,
          reason: "Table columnHeader must be a non-empty string.",
        };
      }
      if (raw.units !== null && typeof raw.units !== "string") {
        return { ok: false, reason: "Table units must be a string or null." };
      }
      if (
        raw.rowHeader !== undefined &&
        raw.rowHeader !== null &&
        typeof raw.rowHeader !== "string"
      ) {
        return { ok: false, reason: "Table rowHeader must be a string or null." };
      }
      if (
        raw.tableId !== undefined &&
        raw.tableId !== null &&
        typeof raw.tableId !== "string"
      ) {
        return { ok: false, reason: "Table tableId must be a string or null." };
      }
      if (
        raw.footnotes !== undefined &&
        (!Array.isArray(raw.footnotes) ||
          !raw.footnotes.every((f) => typeof f === "string"))
      ) {
        return {
          ok: false,
          reason: "Table footnotes must be an array of strings.",
        };
      }
      return { ok: true, locator: raw as unknown as AnchorLocator };
    }

    default:
      return {
        ok: false,
        reason: "Locator kind must be pdf, html, media, or table.",
      };
  }
}
