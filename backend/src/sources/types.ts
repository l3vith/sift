import type {
  AccessLevel,
  Anchor,
  AnchorLocator,
  NormalizedBox,
  SourceRevision,
} from "../../../shared/types.ts";

export const EXTRACTOR_VERSION = "sift-ingest-v1" as const;
export const EXTRACTED_RECORD_VERSION = 1 as const;

export type SourceContentKind = "pdf" | "html" | "cues" | "media";

export type SourceIngestErrorCode =
  | "UNSUPPORTED_MIME"
  | "MALFORMED_FILE"
  | "OVERSIZED_RESPONSE"
  | "FETCH_FAILED"
  | "INACCESSIBLE_PDF"
  | "PASSWORD_PROTECTED_PDF"
  | "MISSING_CAPTIONS"
  | "MEDIA_LIMIT_EXCEEDED"
  | "INVALID_LOCATOR"
  | "AMBIGUOUS_LOCATOR"
  | "EXTRACTION_FAILED"
  | "TAMPERED_RECORD"
  | "INTEGRITY_MISMATCH"
  | "PATH_TRAVERSAL"
  | "UNSUPPORTED_LAYOUT"
  | "INVALID_URL";

export interface SourceWarning {
  code: string;
  message: string;
  severity: "info" | "warning" | "error";
  location?: string | null;
}

export interface UntrustedInstructionFlag {
  kind:
    | "instruction_override"
    | "tool_invocation"
    | "hidden_text"
    | "markup_injection";
  snippet: string;
  location: string;
}

export interface DetectedLead {
  kind: "doi" | "arxiv" | "url";
  value: string;
  rawText: string;
  location: string;
}

export interface PdfWord {
  text: string;
  normalized: string;
  box: NormalizedBox;
  lineIndex: number;
  wordIndex: number;
}

export interface PdfPageRecord {
  page: number; // 1-based PDF page index
  widthPt: number;
  heightPt: number;
  rotationDeg: number;
  printedFolio: string | null;
  folioMatchesPage: boolean | null;
  rawText: string;
  normalizedText: string;
  words: PdfWord[];
  wordCount: number;
  textDensityLow: boolean;
  unsupportedLayout: boolean;
  layoutWarnings: string[];
}

export interface PdfExtractionRecord {
  pageCount: number;
  pages: PdfPageRecord[];
  hasRotatedPages: boolean;
  hasFolioMismatch: boolean;
  hasUnsupportedLayout: boolean;
}

export interface HtmlSectionRecord {
  id: string;
  heading: string;
  headingPath: string[];
  level: number;
  rawText: string;
  normalizedText: string;
  startOffsetInDoc: number;
  endOffsetInDoc: number;
}

export interface HtmlTableCellRecord {
  row: number; // 0-based data row index
  column: number; // 0-based column index
  rowHeader: string | null;
  columnHeader: string;
  rawValue: string;
  normalizedValue: string;
  units: string | null;
  denominator: string | null;
  footnotes: string[];
  isSpanExpanded: boolean;
}

export interface HtmlTableRecord {
  tableId: string;
  heading: string | null;
  caption: string | null;
  headers: string[];
  rowCount: number;
  colCount: number;
  cells: HtmlTableCellRecord[];
  footnotes: string[];
  extractionUncertain: boolean;
  warnings: string[];
}

export interface HtmlExtractionRecord {
  title: string | null;
  sections: HtmlSectionRecord[];
  tables: HtmlTableRecord[];
  fullNormalizedText: string;
  removedHiddenElementCount: number;
  removedCommentCount: number;
  metadata: {
    canonicalUrl: string | null;
    publisher: string | null;
    publishedAt: string | null;
    author: string | null;
  };
}

export interface MediaCueRecord {
  cueId: string;
  index: number;
  startMs: number;
  endMs: number;
  sourceTimeMs: number | null;
  channel: "caption" | "transcript";
  speaker: string | null;
  rawText: string;
  normalizedText: string;
}

export interface CueExtractionRecord {
  format: "webvtt" | "srt" | "json";
  clipStartSourceMs: number;
  cueCount: number;
  durationMs: number | null;
  cues: MediaCueRecord[];
}

export interface FrameDiffMetrics {
  mad: number; // Mean absolute pixel difference in [0, 255]
  changedFraction: number; // Fraction of pixels with delta >= 12
  changed: boolean;
}

export interface ExtractedFrameRecord {
  frameId: string;
  frameTimeMs: number;
  sourceTimeMs: number | null;
  width: number;
  height: number;
  mimeType: string;
  sha256: string;
  byteLength: number;
  artifactFileName: string | null;
  diffFromPrev: FrameDiffMetrics | null;
}

export interface MediaProbeMetadata {
  containerFormat: string;
  durationMs: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  clipStartSourceMs: number;
}

export interface MediaExtractionRecord {
  probe: MediaProbeMetadata;
  frames: ExtractedFrameRecord[];
  cues: CueExtractionRecord | null;
}

export interface IngestLimits {
  maxBytes: number;
  maxPages: number;
  maxHtmlBytes: number;
  maxTableCells: number;
  maxCues: number;
  maxMediaDurationMs: number;
  maxFrames: number;
  maxFrameDimension: number;
  maxFrameBytes: number;
  maxTotalFrameBytes: number;
  timeoutMs: number;
  frameChangeThreshold: number;
  frameChangeFractionThreshold: number;
}

export const DEFAULT_INGEST_LIMITS: Readonly<IngestLimits> = Object.freeze({
  maxBytes: 25 * 1024 * 1024, // 25 MiB
  maxPages: 60,
  maxHtmlBytes: 8 * 1024 * 1024, // 8 MiB
  maxTableCells: 10_000,
  maxCues: 20_000,
  maxMediaDurationMs: 15 * 60 * 1000, // 15 minutes
  maxFrames: 12,
  maxFrameDimension: 640,
  maxFrameBytes: 2 * 1024 * 1024, // 2 MiB
  maxTotalFrameBytes: 12 * 1024 * 1024, // 12 MiB
  timeoutMs: 20_000,
  frameChangeThreshold: 3.0,
  frameChangeFractionThreshold: 0.02,
});

export const HARD_MAX_FRAMES = 32;

export interface ExtractionSettings {
  maxPages: number;
  maxFrames: number;
  maxFrameDimension: number;
  clipStartSourceMs: number;
  requestedFrameTimesMs?: number[];
  cueFormat?: "webvtt" | "srt" | "json";
  cueChannel?: "caption" | "transcript";
}

export interface ExtractedSourceRecord {
  version: typeof EXTRACTED_RECORD_VERSION;
  extractorVersion: typeof EXTRACTOR_VERSION;
  extractionSettings: ExtractionSettings;
  source: SourceRevision;
  contentKind: SourceContentKind;
  untrustedContent: true;
  warnings: SourceWarning[];
  untrustedFlags: UntrustedInstructionFlag[];
  leads: DetectedLead[];
  pdf?: PdfExtractionRecord;
  html?: HtmlExtractionRecord;
  cues?: CueExtractionRecord;
  media?: MediaExtractionRecord;
  recordDigest: string;
}

export interface SourceIngestSuccess {
  ok: true;
  record: ExtractedSourceRecord;
  frameBlobs?: Map<string, Uint8Array>;
}

export interface SourceIngestFailure {
  ok: false;
  code: SourceIngestErrorCode;
  message: string;
  warnings: SourceWarning[];
  source?: Partial<SourceRevision>;
}

export type SourceIngestResult = SourceIngestSuccess | SourceIngestFailure;

export interface IngestMetadataInput {
  canonicalUrl?: string | null;
  uploadId?: string | null;
  title?: string | null;
  publisher?: string | null;
  publishedAt?: string | null;
  accessedAt?: string | null;
  rightsNote?: string | null;
  accessStatus?: SourceRevision["accessStatus"];
  clipStartSourceMs?: number;
  mediaDurationMs?: number | null;
  cueChannel?: "caption" | "transcript";
  requestedFrameTimesMs?: number[];
  sampleWindow?: {
    startMs: number;
    endMs: number;
    includeAdjacent?: boolean;
    adjacentOffsetMs?: number;
  };
  embeddedCuesBytes?: Uint8Array;
  embeddedCuesMime?: string;
}

export type AnchorRequest =
  | {
      kind: "pdf";
      page: number;
      quote: string;
      occurrence?: number;
      access?: AccessLevel;
      expectedPrintedFolio?: string | null;
    }
  | {
      kind: "html";
      heading: string;
      quote: string;
      occurrence?: number;
      access?: AccessLevel;
    }
  | {
      kind: "table";
      tableId: string;
      row: number;
      column: number;
      access?: AccessLevel;
    }
  | {
      kind: "media_cue";
      startMs: number;
      endMs: number;
      quote?: string;
      channel?: "caption" | "transcript";
      access?: AccessLevel;
    }
  | {
      kind: "media_frame";
      frameTimeMs: number;
      startMs?: number;
      endMs?: number;
      toleranceMs?: number;
      access?: AccessLevel;
    };

export type AnchorCreationResult =
  | { ok: true; anchor: Anchor; warnings: SourceWarning[] }
  | { ok: false; code: SourceIngestErrorCode; reason: string };

export interface ReplaySuccess {
  ok: true;
  verification: "verified";
  anchor: Anchor;
  matchedText: string;
  locator: AnchorLocator;
  sourceRevisionId: string;
  frame?: ExtractedFrameRecord;
  contextCues?: {
    previous: MediaCueRecord | null;
    matched: MediaCueRecord[];
    next: MediaCueRecord | null;
  };
  warnings: SourceWarning[];
}

export interface ReplayFailure {
  ok: false;
  verification: "failed";
  code: SourceIngestErrorCode;
  reason: string;
}

export type ReplayResult = ReplaySuccess | ReplayFailure;
