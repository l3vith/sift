import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { NormalizedBox } from "../../../shared/types.ts";
import {
  computeRecordDigest,
  detectUntrustedInstructions,
  extractLeadsFromText,
  normalizeMatchText,
  sniffMimeFromBytes,
} from "./normalize.ts";
import { buildSourceRevision } from "./provenance.ts";
import {
  DEFAULT_INGEST_LIMITS,
  EXTRACTED_RECORD_VERSION,
  EXTRACTOR_VERSION,
  type ExtractedSourceRecord,
  type IngestLimits,
  type IngestMetadataInput,
  type PdfPageRecord,
  type PdfWord,
  type SourceIngestResult,
  type SourceWarning,
} from "./types.ts";

const require = createRequire(import.meta.url);
let cachedStandardFontDataUrl: string | undefined;

function getStandardFontDataUrl(): string | undefined {
  if (cachedStandardFontDataUrl !== undefined) return cachedStandardFontDataUrl;
  try {
    const pkgPath = require.resolve("pdfjs-dist/package.json");
    cachedStandardFontDataUrl = join(dirname(pkgPath), "standard_fonts") + "/";
    return cachedStandardFontDataUrl;
  } catch {
    return undefined;
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function normalizeBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  vpWidth: number,
  vpHeight: number,
): { box: NormalizedBox; clipped: boolean } {
  const safeW = vpWidth > 0 ? vpWidth : 1;
  const safeH = vpHeight > 0 ? vpHeight : 1;

  const rawMinX = Math.min(x0, x1) / safeW;
  const rawMaxX = Math.max(x0, x1) / safeW;
  const rawMinY = Math.min(y0, y1) / safeH;
  const rawMaxY = Math.max(y0, y1) / safeH;

  const clipped =
    rawMinX < -0.001 ||
    rawMinY < -0.001 ||
    rawMaxX > 1.001 ||
    rawMaxY > 1.001;

  let x = clamp01(rawMinX);
  let y = clamp01(rawMinY);
  let maxX = clamp01(rawMaxX);
  let maxY = clamp01(rawMaxY);

  // Guarantee strictly positive box dimensions inside [0, 1]
  const minDim = 0.0005;
  if (maxX - x < minDim) {
    if (x + minDim <= 1) {
      maxX = x + minDim;
    } else {
      x = Math.max(0, 1 - minDim);
      maxX = 1;
    }
  }
  if (maxY - y < minDim) {
    if (y + minDim <= 1) {
      maxY = y + minDim;
    } else {
      y = Math.max(0, 1 - minDim);
      maxY = 1;
    }
  }

  const rx = round4(x);
  const ry = round4(y);
  const rw = round4(Math.min(1 - rx, Math.max(minDim, maxX - rx)));
  const rh = round4(Math.min(1 - ry, Math.max(minDim, maxY - ry)));

  return {
    box: { x: rx, y: ry, width: rw, height: rh },
    clipped,
  };
}

interface RawWordItem {
  text: string;
  box: NormalizedBox;
  baselineY: number;
  startX: number;
  hasEOL: boolean;
}

const FOLIO_TOKEN_RE = /^(?:[ivxlcdm]+|\d+)$/i;
const PAGE_LABEL_RE = /^(?:page|p\.?)\s*(\d+|[ivxlcdm]+)$/i;
const PAGE_LABEL_SUFFIX_RE = /(?:^|[\s,;:|])(?:page|p\.?)\s*(\d+|[ivxlcdm]+)\s*$/i;

/**
 * Heuristically extracts a printed folio (running header/footer page label)
 * kept strictly separate from the 1-based PDF page index.
 */
function detectPrintedFolio(
  words: PdfWord[],
): string | null {
  if (words.length === 0) return null;

  // Group candidate lines near top (<12%) or bottom (>88%)
  const lines = new Map<number, PdfWord[]>();
  for (const w of words) {
    const arr = lines.get(w.lineIndex);
    if (arr) arr.push(w);
    else lines.set(w.lineIndex, [w]);
  }

  const headerCandidates: Array<{ score: number; folio: string }> = [];
  const footerCandidates: Array<{ score: number; folio: string }> = [];

  for (const lineWords of lines.values()) {
    const sorted = [...lineWords].sort((a, b) => a.box.x - b.box.x);
    const avgY =
      sorted.reduce((sum, w) => sum + w.box.y + w.box.height / 2, 0) /
      sorted.length;
    const isHeader = avgY <= 0.12;
    const isFooter = avgY >= 0.88;
    if (!isHeader && !isFooter) continue;

    const lineText = sorted.map((w) => w.text).join(" ").trim();
    const bucket = isHeader ? headerCandidates : footerCandidates;

    const explicitMatch =
      PAGE_LABEL_RE.exec(lineText) ?? PAGE_LABEL_SUFFIX_RE.exec(lineText);
    if (explicitMatch) {
      bucket.push({ score: 100, folio: explicitMatch[1] });
      continue;
    }

    // Standalone number / roman numeral line (e.g. centered folio "3" or "iv")
    // Require outer page margin (<=8% or >=92%) to avoid plot y-axis tick numbers
    if (sorted.length === 1 && FOLIO_TOKEN_RE.test(lineText)) {
      if (avgY > 0.08 && avgY < 0.92) continue;
      if (/^0\d+$/.test(lineText)) continue;
      const n = Number(lineText);
      // Avoid mistaking 4+ digit years or plot tick values for a folio unless labeled
      if (!Number.isNaN(n) && n >= 1000) continue;
      bucket.push({ score: 90, folio: lineText });
      continue;
    }

    // Running header/footer ending or starting with a bare page number
    const first = sorted[0].text.replace(/[|,.;:[\]()]+$/g, "");
    const last = sorted[sorted.length - 1].text.replace(/^[|,.;:[\]()]+/g, "");
    const firstNum = /^\d+$/.test(first) ? Number(first) : NaN;
    const lastNum = /^\d+$/.test(last) ? Number(last) : NaN;
    if (
      sorted.length >= 2 &&
      !Number.isNaN(lastNum) &&
      lastNum >= 1 &&
      lastNum < 1000
    ) {
      // Avoid matching dates or paper identifiers on the right like "May 2025"
      const prev = sorted[sorted.length - 2].text.toLowerCase();
      if (!/^(?:vol|no|fig|table|eq|section|sec|pp|arxiv)$/.test(prev)) {
        bucket.push({ score: 70, folio: last });
        continue;
      }
    }
    if (
      sorted.length >= 2 &&
      !Number.isNaN(firstNum) &&
      firstNum >= 1 &&
      firstNum < 1000 &&
      sorted[1].box.x - (sorted[0].box.x + sorted[0].box.width) > 0.04
    ) {
      bucket.push({ score: 65, folio: first });
    }
  }

  const all = [...footerCandidates, ...headerCandidates].sort(
    (a, b) => b.score - a.score,
  );
  return all.length > 0 ? all[0].folio : null;
}

function detectMultiColumnLayout(words: PdfWord[]): boolean {
  if (words.length < 24) return false;
  // Ignore header/footer bands when checking column gutter
  const body = words.filter((w) => w.box.y > 0.14 && w.box.y < 0.86);
  if (body.length < 20) return false;

  const leftCount = body.filter((w) => w.box.x + w.box.width < 0.48).length;
  const rightCount = body.filter((w) => w.box.x > 0.52).length;
  const middleSpan = body.filter(
    (w) => w.box.x < 0.48 && w.box.x + w.box.width > 0.52,
  ).length;

  return leftCount >= 8 && rightCount >= 8 && middleSpan <= 1;
}

interface RawLine {
  items: RawWordItem[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  anchorMinY: number;
  anchorMaxY: number;
  anchorHeight: number;
  anchorCenterY: number;
}

interface HorizontalSegment {
  startX: number;
  endX: number;
  items: RawWordItem[];
}

interface GutterInfo {
  splitX: number;
  gutterLeft: number;
  gutterRight: number;
  gutterWidth: number;
}

interface OrderedPageWords {
  words: PdfWord[];
  reorderedMultiColumn: boolean;
  ambiguousMultiColumn: boolean;
}

const LETTER_RE = /\p{L}/u;

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function alphaWordFraction(items: RawWordItem[]): number {
  if (items.length === 0) return 0;
  let count = 0;
  for (const item of items) {
    if (LETTER_RE.test(item.text)) count += 1;
  }
  return count / items.length;
}

function makeRawLine(item: RawWordItem): RawLine {
  const minY = item.box.y;
  const maxY = item.box.y + item.box.height;
  return {
    items: [item],
    minX: item.box.x,
    maxX: item.box.x + item.box.width,
    minY,
    maxY,
    anchorMinY: minY,
    anchorMaxY: maxY,
    anchorHeight: item.box.height,
    anchorCenterY: (minY + maxY) / 2,
  };
}

function addItemToLine(line: RawLine, item: RawWordItem, refHeight: number): void {
  const minY = item.box.y;
  const maxY = item.box.y + item.box.height;
  const maxX = item.box.x + item.box.width;
  line.items.push(item);
  if (item.box.x < line.minX) line.minX = item.box.x;
  if (maxX > line.maxX) line.maxX = maxX;
  if (minY < line.minY) line.minY = minY;
  if (maxY > line.maxY) line.maxY = maxY;

  // Promote anchor if line started with a short superscript/subscript and we now see normal-height text
  const normalThresh = refHeight * 0.78;
  if (line.anchorHeight < normalThresh && item.box.height >= normalThresh) {
    line.anchorMinY = minY;
    line.anchorMaxY = maxY;
    line.anchorHeight = item.box.height;
    line.anchorCenterY = (minY + maxY) / 2;
  }
}

function horizontalGapBetweenLineAndItem(line: RawLine, item: RawWordItem): number {
  const itemEnd = item.box.x + item.box.width;
  if (item.box.x > line.maxX) return item.box.x - line.maxX;
  if (line.minX > itemEnd) return line.minX - itemEnd;
  return 0;
}

/**
 * Groups normalized-box words into visual horizontal lines using vertical
 * overlap and a scale-adaptive baseline tolerance so tight caption lines
 * never merge while superscripts/subscripts stay on their host line.
 * When `maxHorizontalGap` is provided, words separated horizontally by more
 * than that gap are kept in separate local runs so staggered left/right
 * columns never fuse into a single line.
 */
function groupIntoRawLines(
  rawItems: RawWordItem[],
  options: { maxHorizontalGap?: number } = {},
): RawLine[] {
  const validItems = rawItems.filter((item) => normalizeMatchText(item.text).length > 0);
  if (validItems.length === 0) return [];

  const refHeight = median(
    validItems.map((i) => i.box.height),
    0.011,
  );
  const maxGap = options.maxHorizontalGap ?? Infinity;

  // Sort left-to-right within close vertical buckets when run-linking, or strictly top-to-bottom otherwise
  const sorted = [...validItems].sort((a, b) => {
    const dy = a.baselineY - b.baselineY;
    if (Math.abs(dy) > 0.0005) return dy;
    return a.startX - b.startX;
  });

  const lines: RawLine[] = [];
  for (const item of sorted) {
    const itemMinY = item.box.y;
    const itemMaxY = item.box.y + item.box.height;

    let bestLine: RawLine | null = null;
    let bestScore = Infinity;

    const startIdx = Math.max(0, lines.length - 16);
    for (let i = lines.length - 1; i >= startIdx; i--) {
      const candidate = lines[i];
      const hGap = horizontalGapBetweenLineAndItem(candidate, item);
      if (hGap > maxGap) continue;

      const overlap =
        Math.min(candidate.anchorMaxY, itemMaxY) - Math.max(candidate.anchorMinY, itemMinY);
      const minH = Math.min(candidate.anchorHeight, item.box.height);
      const maxH = Math.max(candidate.anchorHeight, item.box.height);
      const tol = Math.min(0.0085, Math.max(0.003, 0.35 * maxH));
      const dist = Math.abs(item.baselineY - candidate.anchorCenterY);
      const sameLine = (minH > 0 && overlap / minH >= 0.45) || dist <= tol;
      if (!sameLine) continue;

      // Strongly prefer horizontally adjacent lines so subscripts never jump across columns
      const score = dist + hGap * 0.25;
      if (score < bestScore) {
        bestScore = score;
        bestLine = candidate;
      }
    }

    if (bestLine) {
      addItemToLine(bestLine, item, refHeight);
    } else {
      lines.push(makeRawLine(item));
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => {
      const dx = a.startX - b.startX;
      if (Math.abs(dx) > 0.0005) return dx;
      return a.baselineY - b.baselineY;
    });
  }

  lines.sort((a, b) => {
    const dy = a.anchorCenterY - b.anchorCenterY;
    if (Math.abs(dy) > 0.0005) return dy;
    return a.minX - b.minX;
  });

  return lines;
}

/**
 * Merges local runs that share a tight baseline and are connected within
 * `maxLinkGap` horizontally, so a full-width caption/title line becomes one
 * continuous run while staggered two-column prose lines remain separate.
 */
function mergeConnectedRuns(runs: RawLine[], maxLinkGap: number): RawLine[] {
  if (runs.length <= 1) return runs;
  const merged = runs.map((r) => makeSubLine(r.items));
  let changed = true;

  while (changed) {
    changed = false;
    for (let i = 0; i < merged.length; i++) {
      const a = merged[i];
      if (!a) continue;
      for (let j = i + 1; j < merged.length; j++) {
        const b = merged[j];
        if (!b) continue;
        const yOverlap =
          Math.min(a.anchorMaxY, b.anchorMaxY) - Math.max(a.anchorMinY, b.anchorMinY);
        const minH = Math.min(a.anchorHeight, b.anchorHeight);
        const dist = Math.abs(a.anchorCenterY - b.anchorCenterY);
        const aligned =
          (minH > 0 && yOverlap / minH >= 0.55) || dist <= Math.min(0.005, minH * 0.4);
        if (!aligned) continue;

        const hGap =
          a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0;
        if (hGap <= maxLinkGap) {
          const combined = makeSubLine([...a.items, ...b.items]);
          merged[i] = combined;
          merged.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }

  merged.sort((a, b) => {
    const dy = a.anchorCenterY - b.anchorCenterY;
    if (Math.abs(dy) > 0.0005) return dy;
    return a.minX - b.minX;
  });
  return merged;
}

function makeSubLine(items: RawWordItem[]): RawLine {
  const sorted = [...items].sort((a, b) => {
    const dx = a.startX - b.startX;
    if (Math.abs(dx) > 0.0005) return dx;
    return a.baselineY - b.baselineY;
  });
  const refHeight = median(
    sorted.map((i) => i.box.height),
    0.011,
  );
  const line = makeRawLine(sorted[0]);
  for (let i = 1; i < sorted.length; i++) {
    addItemToLine(line, sorted[i], refHeight);
  }
  return line;
}

function computeTypicalIntraLineGap(lines: RawLine[]): number {
  const gaps: number[] = [];
  for (const line of lines) {
    for (let i = 1; i < line.items.length; i++) {
      const prev = line.items[i - 1];
      const cur = line.items[i];
      const gap = cur.box.x - (prev.box.x + prev.box.width);
      if (gap > 0 && gap < 0.04) {
        gaps.push(gap);
      }
    }
  }
  return median(gaps, 0.005);
}

function buildHorizontalSegments(
  items: RawWordItem[],
  minGutterWidth: number,
): HorizontalSegment[] {
  if (items.length === 0) return [];
  const segs: HorizontalSegment[] = [
    {
      startX: items[0].box.x,
      endX: items[0].box.x + items[0].box.width,
      items: [items[0]],
    },
  ];
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    const itemEnd = item.box.x + item.box.width;
    const cur = segs[segs.length - 1];
    if (item.box.x - cur.endX < minGutterWidth) {
      if (itemEnd > cur.endX) cur.endX = itemEnd;
      cur.items.push(item);
    } else {
      segs.push({ startX: item.box.x, endX: itemEnd, items: [item] });
    }
  }
  return segs;
}

function findDominantGutterFromRuns(
  runs: RawLine[],
  minGutterWidth: number,
): GutterInfo | null {
  const xBins = 200;
  const yBins = 100;
  const startBin = Math.floor(0.34 * xBins);
  const endBin = Math.ceil(0.66 * xBins);
  const votes = new Int32Array(xBins);

  // For each vertical slice, record which x-bins have no crossing run and have text on both sides
  for (let yb = 0; yb < yBins; yb++) {
    const y0 = yb / yBins;
    const y1 = (yb + 1) / yBins;
    const overlapping = runs.filter((r) => r.maxY > y0 && r.minY < y1);
    if (overlapping.length < 2) continue;

    let minLeftWords = 0;
    let maxRightWords = 0;
    for (const r of overlapping) {
      if (r.maxX < 0.5) minLeftWords += r.items.length;
      if (r.minX > 0.5) maxRightWords += r.items.length;
    }
    if (minLeftWords < 2 || maxRightWords < 2) continue;

    for (let xb = startBin; xb < endBin; xb++) {
      const cx = (xb + 0.5) / xBins;
      const half = minGutterWidth / 2;
      const crossed = overlapping.some(
        (r) => r.minX < cx + half && r.maxX > cx - half,
      );
      if (crossed) continue;

      let leftW = 0;
      let rightW = 0;
      for (const r of overlapping) {
        if (r.maxX <= cx - half) leftW += r.items.length;
        else if (r.minX >= cx + half) rightW += r.items.length;
      }
      if (leftW >= 2 && rightW >= 2) {
        votes[xb] += 1;
      }
    }
  }

  let peakVotes = 0;
  let peakBin = -1;
  for (let b = startBin; b < endBin; b++) {
    if (votes[b] > peakVotes) {
      peakVotes = votes[b];
      peakBin = b;
    }
  }
  if (peakVotes < 5 || peakBin === -1) return null;

  let runStart = peakBin;
  let runEnd = peakBin;
  while (runStart > startBin && votes[runStart - 1] === peakVotes) runStart -= 1;
  while (runEnd + 1 < endBin && votes[runEnd + 1] === peakVotes) runEnd += 1;
  const candidateX = (runStart + runEnd + 1) / (2 * xBins);

  // Compute tight empirical gutter boundaries from non-crossing runs in coexisting vertical bands
  const crossingRuns = runs.filter(
    (r) => r.minX < candidateX - 0.002 && r.maxX > candidateX + 0.002,
  );
  let gutterLeft = -Infinity;
  let gutterRight = Infinity;

  for (const r of runs) {
    if (crossingRuns.includes(r)) continue;
    // Skip runs whose vertical center is covered by a full-width crossing barrier
    const cy = r.anchorCenterY;
    const inSpanning = crossingRuns.some((c) => cy >= c.minY && cy <= c.maxY);
    if (inSpanning) continue;

    if (r.maxX <= candidateX) {
      if (r.maxX > gutterLeft) gutterLeft = r.maxX;
    } else if (r.minX >= candidateX) {
      if (r.minX < gutterRight) gutterRight = r.minX;
    }
  }

  if (!Number.isFinite(gutterLeft) || !Number.isFinite(gutterRight)) {
    return null;
  }
  const gutterWidth = gutterRight - gutterLeft;
  if (gutterWidth < minGutterWidth) {
    // Fallback: relax outlier edges caused by figure/plot ticks outside prose bands
    const leftEdges = runs
      .filter((r) => !crossingRuns.includes(r) && r.maxX <= candidateX)
      .map((r) => r.maxX)
      .sort((a, b) => a - b);
    const rightEdges = runs
      .filter((r) => !crossingRuns.includes(r) && r.minX >= candidateX)
      .map((r) => r.minX)
      .sort((a, b) => a - b);
    if (leftEdges.length < 4 || rightEdges.length < 4) return null;
    const p95Left = leftEdges[Math.min(leftEdges.length - 1, Math.floor(leftEdges.length * 0.95))];
    const p05Right = rightEdges[Math.max(0, Math.floor(rightEdges.length * 0.05))];
    if (p05Right - p95Left < minGutterWidth) return null;
    return {
      splitX: (p95Left + p05Right) / 2,
      gutterLeft: p95Left,
      gutterRight: p05Right,
      gutterWidth: p05Right - p95Left,
    };
  }

  return {
    splitX: (gutterLeft + gutterRight) / 2,
    gutterLeft,
    gutterRight,
    gutterWidth,
  };
}

type LineClass = "spanning" | "split" | "left" | "right";

function classifyLine(
  line: RawLine,
  gutter: GutterInfo,
  minGutterWidth: number,
): { kind: LineClass; leftItems: RawWordItem[]; rightItems: RawWordItem[] } {
  const segs = buildHorizontalSegments(line.items, minGutterWidth);
  const edgeEps = 0.003;

  const crossesGutter = segs.some(
    (s) =>
      (s.startX < gutter.splitX - 0.002 && s.endX > gutter.splitX + 0.002) ||
      (s.startX < gutter.gutterLeft - edgeEps && s.endX > gutter.gutterRight + edgeEps),
  );
  if (crossesGutter) {
    return { kind: "spanning", leftItems: [], rightItems: [] };
  }

  const leftItems: RawWordItem[] = [];
  const rightItems: RawWordItem[] = [];
  for (const item of line.items) {
    const itemEnd = item.box.x + item.box.width;
    if (itemEnd <= gutter.gutterLeft + 0.006 && itemEnd <= gutter.splitX + 0.002) {
      leftItems.push(item);
    } else if (
      item.box.x >= gutter.gutterRight - 0.006 &&
      item.box.x >= gutter.splitX - 0.002
    ) {
      rightItems.push(item);
    } else {
      // Ambiguous item sitting inside the gutter margin
      return { kind: "spanning", leftItems: [], rightItems: [] };
    }
  }

  if (leftItems.length > 0 && rightItems.length > 0) {
    return { kind: "split", leftItems, rightItems };
  }
  if (leftItems.length > 0) {
    return { kind: "left", leftItems, rightItems: [] };
  }
  if (rightItems.length > 0) {
    return { kind: "right", leftItems: [], rightItems };
  }
  return { kind: "spanning", leftItems: [], rightItems: [] };
}

/**
 * Checks whether a single column side itself contains a persistent vertical
 * gap splitting >= 60% of its lines (indicating a 3+ column page or table).
 */
function hasInternalColumnSplit(
  sideLines: RawLine[],
  minGutterWidth: number,
): boolean {
  if (sideLines.length < 4) return false;
  const minX = Math.min(...sideLines.map((l) => l.minX));
  const maxX = Math.max(...sideLines.map((l) => l.maxX));
  const span = maxX - minX;
  if (span < 0.16) return false;

  const absGapMin = Math.max(0.02, minGutterWidth * 1.4);
  const bins = 60;
  const votes = new Int32Array(bins);
  const startBin = Math.floor(0.2 * bins);
  const endBin = Math.ceil(0.8 * bins);

  const lineSegs = sideLines.map((l) => buildHorizontalSegments(l.items, absGapMin));
  for (const segs of lineSegs) {
    if (segs.length < 2) continue;
    for (let i = 0; i < segs.length - 1; i++) {
      const gapStart = segs[i].endX;
      const gapEnd = segs[i + 1].startX;
      if (gapEnd - gapStart < absGapMin) continue;
      const rel0 = (gapStart - minX) / span;
      const rel1 = (gapEnd - minX) / span;
      const b0 = Math.max(startBin, Math.ceil(rel0 * bins));
      const b1 = Math.min(endBin - 1, Math.floor(rel1 * bins));
      for (let b = b0; b <= b1; b++) votes[b] += 1;
    }
  }

  let peakVotes = 0;
  let peakBin = -1;
  for (let b = startBin; b < endBin; b++) {
    if (votes[b] > peakVotes) {
      peakVotes = votes[b];
      peakBin = b;
    }
  }
  if (peakVotes < Math.max(4, Math.ceil(sideLines.length * 0.6))) return false;

  const splitX = minX + ((peakBin + 0.5) / bins) * span;
  const crosses = lineSegs.some((segs) =>
    segs.some((s) => s.startX < splitX - 0.002 && s.endX > splitX + 0.002),
  );
  if (crosses) return false;

  let leftLineCount = 0;
  let rightLineCount = 0;
  let leftWordCount = 0;
  let rightWordCount = 0;
  for (const l of sideLines) {
    const lItems = l.items.filter((i) => i.box.x + i.box.width <= splitX);
    const rItems = l.items.filter((i) => i.box.x >= splitX);
    if (lItems.length > 0) {
      leftLineCount += 1;
      leftWordCount += lItems.length;
    }
    if (rItems.length > 0) {
      rightLineCount += 1;
      rightWordCount += rItems.length;
    }
  }
  return (
    leftLineCount >= 3 &&
    rightLineCount >= 3 &&
    leftWordCount >= 8 &&
    rightWordCount >= 8
  );
}

interface ClassifiedLine {
  line: RawLine;
  kind: LineClass;
  leftItems: RawWordItem[];
  rightItems: RawWordItem[];
}

function countVerticalSplitRows(leftLines: RawLine[], rightLines: RawLine[]): number {
  let count = 0;
  for (const l of leftLines) {
    const overlapsRight = rightLines.some(
      (r) =>
        Math.min(l.maxY, r.maxY) - Math.max(l.minY, r.minY) > 0 ||
        Math.abs(l.anchorCenterY - r.anchorCenterY) <= Math.max(l.anchorHeight, r.anchorHeight) * 0.6,
    );
    if (overlapsRight) count += 1;
  }
  return count;
}

function tryOrderTwoColumnBand(
  band: ClassifiedLine[],
  minGutterWidth: number,
  typicalGap: number,
): RawLine[] | null {
  if (band.length < 4) return null;

  // Separate left and right items independently so staggered column baselines never fuse
  const leftPool: RawWordItem[] = [];
  const rightPool: RawWordItem[] = [];
  const allRuns: Array<{ kind: LineClass; line: RawLine }> = [];

  for (const entry of band) {
    if (entry.leftItems.length > 0) {
      allRuns.push({ kind: "left", line: makeSubLine(entry.leftItems) });
      leftPool.push(...entry.leftItems);
    }
    if (entry.rightItems.length > 0) {
      allRuns.push({ kind: "right", line: makeSubLine(entry.rightItems) });
      rightPool.push(...entry.rightItems);
    }
  }

  if (leftPool.length < 16 || rightPool.length < 16) return null;

  // Re-group each column into visual lines independently (prevents cross-column subscript jumps)
  let leftLines = groupIntoRawLines(leftPool);
  let rightLines = groupIntoRawLines(rightPool);

  const lineSteps: number[] = [];
  for (const sideLines of [leftLines, rightLines]) {
    for (let i = 1; i < sideLines.length; i++) {
      const dy = sideLines[i].anchorCenterY - sideLines[i - 1].anchorCenterY;
      if (dy > 0.004 && dy < 0.04) lineSteps.push(dy);
    }
  }
  const medianStep = median(lineSteps, 0.013);
  const peelGap = Math.max(0.016, 1.5 * medianStep);

  // Peel leading/trailing single-sided header/footer lines separated by a clear vertical gap
  const leading: RawLine[] = [];
  const trailing: RawLine[] = [];

  const peelTop = (
    self: RawLine[],
    other: RawLine[],
  ): RawLine | null => {
    if (self.length <= 1 || other.length === 0) return null;
    const cur = self[0];
    const next = self[1];
    const otherTop = other[0].minY;
    if (cur.maxY >= otherTop - 0.004) return null;
    const centerGap = Math.min(next.anchorCenterY, other[0].anchorCenterY) - cur.anchorCenterY;
    const hasHeaderMargin = cur.anchorCenterY <= 0.1 && centerGap >= Math.max(0.012, medianStep * 1.1);
    const hasClearGap = otherTop - cur.maxY >= medianStep * 0.6 && centerGap >= peelGap;
    if (hasClearGap || hasHeaderMargin) {
      return self.shift()!;
    }
    return null;
  };

  const peelBottom = (
    self: RawLine[],
    other: RawLine[],
  ): RawLine | null => {
    if (self.length <= 1 || other.length === 0) return null;
    const cur = self[self.length - 1];
    const prev = self[self.length - 2];
    const otherBottom = other[other.length - 1].maxY;
    if (cur.minY <= otherBottom + 0.004) return null;
    const centerGap = cur.anchorCenterY - Math.max(prev.anchorCenterY, other[other.length - 1].anchorCenterY);
    const hasFooterMargin = cur.anchorCenterY >= 0.9 && centerGap >= Math.max(0.012, medianStep * 1.1);
    const hasClearGap = cur.minY - otherBottom >= medianStep * 0.6 && centerGap >= peelGap;
    if (hasClearGap || hasFooterMargin) {
      return self.pop()!;
    }
    return null;
  };

  while (true) {
    const pL = peelTop(leftLines, rightLines);
    if (pL) { leading.push(pL); continue; }
    const pR = peelTop(rightLines, leftLines);
    if (pR) { leading.push(pR); continue; }
    break;
  }

  const trailingRev: RawLine[] = [];
  while (true) {
    const pL = peelBottom(leftLines, rightLines);
    if (pL) { trailingRev.push(pL); continue; }
    const pR = peelBottom(rightLines, leftLines);
    if (pR) { trailingRev.push(pR); continue; }
    break;
  }
  trailing.push(...trailingRev.reverse());

  const leftWords = leftLines.flatMap((l) => l.items);
  const rightWords = rightLines.flatMap((l) => l.items);

  // Conservative prose-column criteria
  if (leftLines.length < 4 || rightLines.length < 4) return null;
  if (leftWords.length < 16 || rightWords.length < 16) return null;
  if (countVerticalSplitRows(leftLines, rightLines) < 2) return null;

  const leftMinX = Math.min(...leftWords.map((w) => w.box.x));
  const leftMaxX = Math.max(...leftWords.map((w) => w.box.x + w.box.width));
  const rightMinX = Math.min(...rightWords.map((w) => w.box.x));
  const rightMaxX = Math.max(...rightWords.map((w) => w.box.x + w.box.width));

  if (leftMaxX - leftMinX < 0.18 || rightMaxX - rightMinX < 0.18) return null;
  if (rightMinX - leftMaxX < Math.max(minGutterWidth, 1.8 * typicalGap)) return null;

  const leftMinY = Math.min(...leftLines.map((l) => l.minY));
  const leftMaxY = Math.max(...leftLines.map((l) => l.maxY));
  const rightMinY = Math.min(...rightLines.map((l) => l.minY));
  const rightMaxY = Math.max(...rightLines.map((l) => l.maxY));
  if (Math.min(leftMaxY, rightMaxY) - Math.max(leftMinY, rightMinY) < 0.05) {
    return null;
  }

  const avgLeft = leftWords.length / leftLines.length;
  const avgRight = rightWords.length / rightLines.length;
  const medLeft = median(leftLines.map((l) => l.items.length), 0);
  const medRight = median(rightLines.map((l) => l.items.length), 0);
  if (avgLeft < 2.8 || avgRight < 2.8 || medLeft < 3 || medRight < 3) {
    return null;
  }

  if (alphaWordFraction(leftWords) < 0.55 || alphaWordFraction(rightWords) < 0.55) {
    return null;
  }

  // Guard against 3+ column layouts or multi-column tables
  if (
    hasInternalColumnSplit(leftLines, minGutterWidth) ||
    hasInternalColumnSplit(rightLines, minGutterWidth)
  ) {
    return null;
  }

  return [...leading, ...leftLines, ...rightLines, ...trailing];
}

function linesToPdfWords(orderedLines: RawLine[]): PdfWord[] {
  const result: PdfWord[] = [];
  let lineIndex = 0;

  for (const line of orderedLines) {
    let wordIndex = 0;
    for (const item of line.items) {
      const normalized = normalizeMatchText(item.text);
      if (normalized.length === 0) continue;
      result.push({
        text: item.text,
        normalized,
        box: item.box,
        lineIndex,
        wordIndex,
      });
      wordIndex += 1;
    }
    if (wordIndex > 0) lineIndex += 1;
  }

  return result;
}

/**
 * Orders extracted PDF words into conservative reading order.
 * Full-width lines (titles, abstracts, figures, captions, headings, footers)
 * remain full-width horizontal bands while validated two-column prose bands
 * are emitted left-column-first, then right-column.
 */
function sortAndGroupWords(rawItems: RawWordItem[]): OrderedPageWords {
  const initialLines = groupIntoRawLines(rawItems);
  if (initialLines.length === 0) {
    return { words: [], reorderedMultiColumn: false, ambiguousMultiColumn: false };
  }

  const typicalGap = computeTypicalIntraLineGap(initialLines);
  const minGutterWidth = Math.max(0.012, typicalGap * 1.8);

  // Build local horizontal runs so staggered left/right column baselines never merge,
  // while tightly spaced full-width lines (captions, titles, abstracts) stay continuous.
  const seedRuns = groupIntoRawLines(rawItems, { maxHorizontalGap: minGutterWidth });
  const runs = mergeConnectedRuns(seedRuns, minGutterWidth);
  const gutter = findDominantGutterFromRuns(runs, minGutterWidth);

  if (!gutter) {
    const words = linesToPdfWords(initialLines);
    return {
      words,
      reorderedMultiColumn: false,
      ambiguousMultiColumn: detectMultiColumnLayout(words),
    };
  }

  const classified: ClassifiedLine[] = runs.map((line) => ({
    line,
    ...classifyLine(line, gutter, minGutterWidth),
  }));

  const orderedLines: RawLine[] = [];
  let reorderedMultiColumn = false;
  let i = 0;

  while (i < classified.length) {
    if (classified[i].kind === "spanning") {
      // Group consecutive spanning runs into clean full-width lines
      const spanStart = i;
      while (i < classified.length && classified[i].kind === "spanning") i += 1;
      const spanItems = classified.slice(spanStart, i).flatMap((e) => e.line.items);
      orderedLines.push(...groupIntoRawLines(spanItems));
      continue;
    }

    // Collect candidate 2-column band up to the next spanning barrier
    const bandStart = i;
    while (i < classified.length && classified[i].kind !== "spanning") {
      i += 1;
    }
    const band = classified.slice(bandStart, i);
    const orderedBand = tryOrderTwoColumnBand(band, minGutterWidth, typicalGap);
    if (orderedBand) {
      orderedLines.push(...orderedBand);
      reorderedMultiColumn = true;
    } else {
      const bandItems = band.flatMap((e) => e.line.items);
      orderedLines.push(...groupIntoRawLines(bandItems));
    }
  }

  const words = linesToPdfWords(orderedLines);
  const ambiguousMultiColumn =
    !reorderedMultiColumn && detectMultiColumnLayout(words);

  return { words, reorderedMultiColumn, ambiguousMultiColumn };
}

function buildPageTextFromWords(words: PdfWord[]): string {
  if (words.length === 0) return "";
  const lines: string[] = [];
  let currentLine = words[0].lineIndex;
  let parts: string[] = [];

  for (const w of words) {
    if (w.lineIndex !== currentLine) {
      lines.push(parts.join(" "));
      parts = [];
      currentLine = w.lineIndex;
    }
    parts.push(w.text);
  }
  if (parts.length > 0) lines.push(parts.join(" "));
  return lines.join("\n");
}

function isPdfTextItem(
  item: unknown,
): item is {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
} {
  return (
    typeof item === "object" &&
    item !== null &&
    "str" in item &&
    typeof (item as { str: unknown }).str === "string" &&
    "transform" in item &&
    Array.isArray((item as { transform: unknown }).transform)
  );
}

export async function extractPdfSource(
  bytes: Uint8Array,
  meta: IngestMetadataInput = {},
  overrides: Partial<IngestLimits> = {},
): Promise<SourceIngestResult> {
  const limits: IngestLimits = { ...DEFAULT_INGEST_LIMITS, ...overrides };
  const warnings: SourceWarning[] = [];

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "PDF payload is empty.",
      warnings,
    };
  }
  if (bytes.byteLength > limits.maxBytes) {
    return {
      ok: false,
      code: "OVERSIZED_RESPONSE",
      message: `PDF payload (${bytes.byteLength} bytes) exceeds limit (${limits.maxBytes} bytes).`,
      warnings,
    };
  }

  const sniffed = sniffMimeFromBytes(bytes);
  if (sniffed !== "application/pdf") {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: `Bytes do not begin with a valid %PDF- signature (detected: ${sniffed ?? "unknown"}).`,
      warnings,
    };
  }

  // Copy bytes because pdf.js may detach/transfer the underlying ArrayBuffer
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    disableFontFace: true,
    useSystemFonts: true,
    enableXfa: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    disableWorkerRendering: true,
    verbosity: 0,
    standardFontDataUrl: getStandardFontDataUrl(),
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    const errName =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    if (/password/i.test(errName)) {
      return {
        ok: false,
        code: "PASSWORD_PROTECTED_PDF",
        message: "PDF is password-protected or encrypted.",
        warnings,
      };
    }
    return {
      ok: false,
      code: "INACCESSIBLE_PDF",
      message: `Failed to parse PDF document: ${errName}`,
      warnings,
    };
  }

  try {
    const pageCount = pdfDoc.numPages;
    if (pageCount < 1) {
      return {
        ok: false,
        code: "MALFORMED_FILE",
        message: "PDF contains zero pages.",
        warnings,
      };
    }
    if (pageCount > limits.maxPages) {
      return {
        ok: false,
        code: "MEDIA_LIMIT_EXCEEDED",
        message: `PDF page count (${pageCount}) exceeds limit (${limits.maxPages}).`,
        warnings,
      };
    }

    const pages: PdfPageRecord[] = [];
    const untrustedFlags = [];
    const leads = [];
    let hasRotatedPages = false;
    let hasFolioMismatch = false;
    let hasUnsupportedLayout = false;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const rotationDeg = ((page.rotate % 360) + 360) % 360;
      const pageWarnings: string[] = [];

      if (rotationDeg !== 0) {
        hasRotatedPages = true;
        const msg = `Page ${pageNum} is rotated ${rotationDeg}°. Coordinates are projected into display viewport space.`;
        pageWarnings.push(msg);
        warnings.push({
          code: "ROTATED_PAGE",
          message: msg,
          severity: "warning",
          location: `page:${pageNum}`,
        });
      }

      const textContent = await page.getTextContent({
        includeMarkedContent: false,
      });

      const rawWordItems: RawWordItem[] = [];
      let anyBoxClipped = false;

      for (const rawItem of textContent.items) {
        if (!isPdfTextItem(rawItem)) continue;
        const str = rawItem.str;
        if (!str || str.trim().length === 0) continue;

        const tr = rawItem.transform;
        const tx = tr[4];
        const ty = tr[5];
        const horizScale = Math.hypot(tr[0], tr[1]);
        const vertScale = Math.hypot(tr[2], tr[3]);
        const fontSize = Math.max(vertScale, horizScale, 1);

        // Unit vector along baseline (x-axis of text run)
        const ux = horizScale > 0 ? tr[0] / horizScale : 1;
        const uy = horizScale > 0 ? tr[1] / horizScale : 0;
        // Unit vector perpendicular to baseline (ascender direction)
        const vx = vertScale > 0 ? tr[2] / vertScale : -uy;
        const vy = vertScale > 0 ? tr[3] / vertScale : ux;

        const runWidth =
          typeof rawItem.width === "number" && rawItem.width > 0
            ? rawItem.width
            : fontSize * str.length * 0.5;
        const runHeight =
          typeof rawItem.height === "number" && rawItem.height > 0
            ? rawItem.height
            : fontSize;

        // Split the run into non-whitespace words with proportional boxes
        const totalChars = Math.max(str.length, 1);
        for (const match of str.matchAll(/\S+/g)) {
          const wordText = match[0];
          const charStart = match.index ?? 0;
          const charEnd = charStart + wordText.length;
          const f0 = charStart / totalChars;
          const f1 = charEnd / totalChars;

          const startOffset = runWidth * f0;
          const endOffset = runWidth * f1;

          // Compute 4 corners in PDF user space (slight descender allowance)
          const desc = -0.2 * runHeight;
          const asc = 0.85 * runHeight;

          const cornersUser: Array<[number, number]> = [
            [tx + ux * startOffset + vx * desc, ty + uy * startOffset + vy * desc],
            [tx + ux * endOffset + vx * desc, ty + uy * endOffset + vy * desc],
            [tx + ux * endOffset + vx * asc, ty + uy * endOffset + vy * asc],
            [tx + ux * startOffset + vx * asc, ty + uy * startOffset + vy * asc],
          ];

          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const [cx, cy] of cornersUser) {
            const [vxPt, vyPt] = viewport.convertToViewportPoint(cx, cy);
            if (vxPt < minX) minX = vxPt;
            if (vxPt > maxX) maxX = vxPt;
            if (vyPt < minY) minY = vyPt;
            if (vyPt > maxY) maxY = vyPt;
          }

          const { box, clipped } = normalizeBox(
            minX,
            minY,
            maxX,
            maxY,
            viewport.width,
            viewport.height,
          );
          if (clipped) anyBoxClipped = true;

          rawWordItems.push({
            text: wordText,
            box,
            baselineY: box.y + box.height / 2,
            startX: box.x,
            hasEOL: Boolean(rawItem.hasEOL),
          });
        }
      }

      if (anyBoxClipped) {
        const msg = `Page ${pageNum} had text coordinates clipped to page bounds [0, 1].`;
        pageWarnings.push(msg);
        warnings.push({
          code: "COORDINATES_CLIPPED",
          message: msg,
          severity: "info",
          location: `page:${pageNum}`,
        });
      }

      const { words, reorderedMultiColumn, ambiguousMultiColumn } =
        sortAndGroupWords(rawWordItems);
      const rawText = buildPageTextFromWords(words);
      const normalizedText = normalizeMatchText(rawText);
      const wordCount = words.length;
      const textDensityLow = wordCount < 5;
      const unsupportedLayout = wordCount === 0;

      if (unsupportedLayout) {
        hasUnsupportedLayout = true;
        const msg = `Page ${pageNum} has no extractable text (possibly image-only or unsupported layout).`;
        pageWarnings.push(msg);
        warnings.push({
          code: "UNSUPPORTED_LAYOUT",
          message: msg,
          severity: "warning",
          location: `page:${pageNum}`,
        });
      }

      if (reorderedMultiColumn) {
        const msg = `Page ${pageNum} appears multi-column; words were ordered column-by-column using conservative horizontal gutter detection.`;
        pageWarnings.push(msg);
        warnings.push({
          code: "MULTI_COLUMN_LAYOUT",
          message: msg,
          severity: "info",
          location: `page:${pageNum}`,
        });
      } else if (ambiguousMultiColumn) {
        const msg = `Page ${pageNum} appears multi-column; line-sorted word order may interleave columns.`;
        pageWarnings.push(msg);
        warnings.push({
          code: "MULTI_COLUMN_LAYOUT",
          message: msg,
          severity: "info",
          location: `page:${pageNum}`,
        });
      }

      const printedFolio = detectPrintedFolio(words);
      const folioMatchesPage =
        printedFolio === null ? null : printedFolio.toLowerCase() === String(pageNum);

      if (folioMatchesPage === false) {
        hasFolioMismatch = true;
        const msg = `Page ${pageNum} has printed folio "${printedFolio}", which differs from 1-based PDF position ${pageNum}.`;
        pageWarnings.push(msg);
        warnings.push({
          code: "PAGE_FOLIO_MISMATCH",
          message: msg,
          severity: "info",
          location: `page:${pageNum}`,
        });
      }

      const pageFlags = detectUntrustedInstructions(rawText, `page:${pageNum}`);
      if (pageFlags.length > 0) {
        untrustedFlags.push(...pageFlags);
        warnings.push({
          code: "UNTRUSTED_INSTRUCTIONS_DETECTED",
          message: `Detected ${pageFlags.length} instruction-like pattern(s) on page ${pageNum}; treated as untrusted text.`,
          severity: "warning",
          location: `page:${pageNum}`,
        });
      }

      leads.push(...extractLeadsFromText(rawText, `page:${pageNum}`));

      pages.push({
        page: pageNum,
        widthPt: Math.round(viewport.width * 100) / 100,
        heightPt: Math.round(viewport.height * 100) / 100,
        rotationDeg,
        printedFolio,
        folioMatchesPage,
        rawText,
        normalizedText,
        words,
        wordCount,
        textDensityLow,
        unsupportedLayout,
        layoutWarnings: pageWarnings,
      });

      page.cleanup();
    }

    // Attempt to read PDF document info title/author if caller didn't supply them
    let pdfTitle: string | null = null;
    try {
      const info = (await pdfDoc.getMetadata()).info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === "string" && info.Title.trim().length > 0) {
        pdfTitle = info.Title.trim();
      }
    } catch {
      // Metadata lookup is best-effort only
    }

    const source = buildSourceRevision(bytes, "application/pdf", {
      ...meta,
      title: meta.title?.trim() || pdfTitle,
    });

    const baseRecord: Omit<ExtractedSourceRecord, "recordDigest"> = {
      version: EXTRACTED_RECORD_VERSION,
      extractorVersion: EXTRACTOR_VERSION,
      extractionSettings: {
        maxPages: limits.maxPages,
        maxFrames: limits.maxFrames,
        maxFrameDimension: limits.maxFrameDimension,
        clipStartSourceMs: meta.clipStartSourceMs ?? 0,
      },
      source,
      contentKind: "pdf",
      untrustedContent: true,
      warnings,
      untrustedFlags,
      leads,
      pdf: {
        pageCount,
        pages,
        hasRotatedPages,
        hasFolioMismatch,
        hasUnsupportedLayout,
      },
    };

    return {
      ok: true,
      record: {
        ...baseRecord,
        recordDigest: computeRecordDigest(baseRecord),
      },
    };
  } catch (err) {
    return {
      ok: false,
      code: "EXTRACTION_FAILED",
      message: `PDF extraction failed: ${err instanceof Error ? err.message : String(err)}`,
      warnings,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
