import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import {
  canonicalizeHttpUrl,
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
  type DetectedLead,
  type ExtractedSourceRecord,
  type HtmlSectionRecord,
  type HtmlTableCellRecord,
  type HtmlTableRecord,
  type IngestLimits,
  type IngestMetadataInput,
  type SourceIngestResult,
  type SourceWarning,
  type UntrustedInstructionFlag,
} from "./types.ts";

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const STRIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
]);
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "blockquote",
  "pre",
  "figcaption",
  "dt",
  "dd",
  "tr",
  "section",
  "article",
  "header",
  "footer",
  "aside",
  "main",
]);

function isElement(node: AnyNode): node is Element {
  return node.type === "tag";
}

function isHiddenStyle(style: string): boolean {
  const s = style.toLowerCase().replace(/\s+/g, "");
  return (
    s.includes("display:none") ||
    s.includes("visibility:hidden") ||
    s.includes("opacity:0;") ||
    s.endsWith("opacity:0") ||
    s.includes("font-size:0")
  );
}

function isHiddenElement($el: cheerio.Cheerio<Element>): boolean {
  if ($el.attr("hidden") !== undefined) return true;
  if ($el.attr("aria-hidden")?.toLowerCase() === "true") return true;
  const style = $el.attr("style");
  if (style && isHiddenStyle(style)) return true;
  return false;
}

function extractUnitsFromHeader(header: string): string | null {
  const paren = /\(([^()]{1,24})\)\s*$/.exec(header.trim());
  if (paren) {
    const u = paren[1].trim();
    if (
      /^(?:°C|°F|K|%|ppm|ppb|ppt|σ|sigma|km|m|cm|mm|g|kg|s|ms|min|hr|h|yr|years?|days?|USD|\$|€|£|mol|Hz|kHz|MHz|GHz|W|kW|MW|m\/s|km\/s|m\^?2|km\^?2|bp|Mt|Gt)$/i.test(
        u,
      )
    ) {
      return u;
    }
  }
  const bracket = /\[([^\[\]]{1,24})\]\s*$/.exec(header.trim());
  if (bracket) {
    const u = bracket[1].trim();
    if (u.length > 0 && !/^\d+$/.test(u)) return u;
  }
  if (/rate\s*\(%\)|percentage|percent|%/i.test(header)) return "%";
  if (/°C|degrees?\s*c(?:elsius)?/i.test(header)) return "°C";
  if (/°F|degrees?\s*f(?:ahrenheit)?/i.test(header)) return "°F";
  return null;
}

function extractDenominator(
  header: string,
  caption: string | null,
  footnotes: string[],
): string | null {
  const combined = [header, caption ?? "", ...footnotes].join(" ");
  const patterns = [
    /\b(?:per\s+(?:\d[\d,]*|capita|year|month|day|person|student|100k))\b/i,
    /\b(?:of\s+(?:registered|participants?|respondents?|total|cohort|sample|population|graduates?))\b/i,
    /\b(?:vs\.?|relative to|compared to|against)\s+([0-9]{4}[–—-][0-9]{4}|pre-?industrial[^.,;]*|late\s+19th[- ]century[^.,;]*)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(combined);
    if (m) return normalizeMatchText(m[0]);
  }
  return null;
}

function parseJsonLdMetadata($: cheerio.CheerioAPI): {
  publishedAt: string | null;
  publisher: string | null;
  author: string | null;
} {
  let publishedAt: string | null = null;
  let publisher: string | null = null;
  let author: string | null = null;

  $('script[type="application/ld+json"]').each((_i, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const data = JSON.parse(raw) as unknown;
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        if (!publishedAt && typeof obj.datePublished === "string") {
          publishedAt = obj.datePublished.trim();
        }
        if (!publisher && obj.publisher) {
          if (typeof obj.publisher === "string") {
            publisher = obj.publisher.trim();
          } else if (
            typeof obj.publisher === "object" &&
            typeof (obj.publisher as Record<string, unknown>).name === "string"
          ) {
            publisher = ((obj.publisher as Record<string, unknown>).name as string).trim();
          }
        }
        if (!author && obj.author) {
          if (typeof obj.author === "string") {
            author = obj.author.trim();
          } else if (
            typeof obj.author === "object" &&
            !Array.isArray(obj.author) &&
            typeof (obj.author as Record<string, unknown>).name === "string"
          ) {
            author = ((obj.author as Record<string, unknown>).name as string).trim();
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD silently
    }
  });

  return { publishedAt, publisher, author };
}

function extractTable(
  $: cheerio.CheerioAPI,
  tableEl: Element,
  tableIndex: number,
  nearestHeading: string | null,
  maxCells: number,
): HtmlTableRecord {
  const $table = $(tableEl);
  const warnings: string[] = [];
  let extractionUncertain = false;

  const rawId = $table.attr("id")?.trim();
  const tableId = rawId && rawId.length > 0 ? rawId : `table-${tableIndex + 1}`;

  const captionRaw = $table.find("> caption").first().text();
  const caption = captionRaw ? normalizeMatchText(captionRaw) : null;

  if ($table.find("table").length > 0) {
    extractionUncertain = true;
    warnings.push("Nested table detected; cell attribution may be incomplete.");
  }

  // Gather footnotes from tfoot and adjacent footnote elements
  const footnotes: string[] = [];
  $table.find("> tfoot td, > tfoot th").each((_i, el) => {
    const txt = normalizeMatchText($(el).text());
    if (txt) footnotes.push(txt);
  });
  let sib = $table.next();
  for (let steps = 0; steps < 2 && sib.length > 0; steps++) {
    const tag = sib.get(0)?.tagName?.toLowerCase();
    const cls = (sib.attr("class") ?? "").toLowerCase();
    const text = normalizeMatchText(sib.text());
    if (
      (tag === "p" || tag === "small" || tag === "figcaption" || tag === "div") &&
      (cls.includes("footnote") ||
        cls.includes("table-note") ||
        /^(?:\*|†|‡|note:|source:|footnote:|\d+[.)]\s)/i.test(text))
    ) {
      if (text && !footnotes.includes(text)) footnotes.push(text);
    } else {
      break;
    }
    sib = sib.next();
  }

  // Collect direct row elements (skip rows belonging to nested tables)
  const trElements: Element[] = [];
  $table.find("> thead > tr, > tbody > tr, > tfoot > tr, > tr").each((_i, el) => {
    const parentTag = el.parent && isElement(el.parent) ? el.parent.tagName.toLowerCase() : "";
    if (parentTag === "tfoot") return;
    trElements.push(el);
  });

  // Expand into a 2D grid handling colspan and rowspan safely
  interface GridSlot {
    text: string;
    normalized: string;
    isHeader: boolean;
    isSpanExpanded: boolean;
    inThead: boolean;
  }
  const grid: Array<Array<GridSlot | undefined>> = [];
  let maxCols = 0;
  let totalSpanCells = 0;
  const maxSpanCap = 50;

  for (let r = 0; r < trElements.length; r++) {
    const tr = trElements[r];
    if (!grid[r]) grid[r] = [];
    const parentTag = tr.parent && isElement(tr.parent) ? tr.parent.tagName.toLowerCase() : "";
    const inThead = parentTag === "thead";
    let col = 0;

    $(tr)
      .children("th, td")
      .each((_ci, cellEl) => {
        while (grid[r][col] !== undefined) col++;
        const $cell = $(cellEl);
        const rawText = $cell.text();
        const normalized = normalizeMatchText(rawText);
        const isHeader = cellEl.tagName.toLowerCase() === "th" || inThead;

        const colspanRaw = parseInt($cell.attr("colspan") ?? "1", 10);
        const rowspanRaw = parseInt($cell.attr("rowspan") ?? "1", 10);
        const colspan = Number.isFinite(colspanRaw) && colspanRaw >= 1
          ? Math.min(colspanRaw, maxSpanCap)
          : 1;
        const rowspan = Number.isFinite(rowspanRaw) && rowspanRaw >= 1
          ? Math.min(rowspanRaw, maxSpanCap)
          : 1;

        if (colspan > 1 || rowspan > 1) {
          totalSpanCells++;
          extractionUncertain = true;
          warnings.push(
            `Merged cell (rowspan=${rowspan}, colspan=${colspan}) at grid (${r},${col}) expanded.`,
          );
        }

        for (let dr = 0; dr < rowspan; dr++) {
          const rr = r + dr;
          if (!grid[rr]) grid[rr] = [];
          for (let dc = 0; dc < colspan; dc++) {
            const cc = col + dc;
            grid[rr][cc] = {
              text: rawText.trim(),
              normalized,
              isHeader,
              isSpanExpanded: dr > 0 || dc > 0,
              inThead,
            };
          }
        }
        col += colspan;
        if (col > maxCols) maxCols = col;
      });
  }

  // Detect irregular column counts
  const rowLengths = grid.map((row) => row.filter((c) => c !== undefined).length);
  if (new Set(rowLengths).size > 1) {
    extractionUncertain = true;
    warnings.push(
      `Irregular row widths detected (${Array.from(new Set(rowLengths)).join(", ")}).`,
    );
  }

  // Identify header rows (all rows in thead, or leading row(s) whose non-empty cells are all <th>)
  let headerRowCount = 0;
  while (headerRowCount < grid.length) {
    const row = grid[headerRowCount] ?? [];
    const filled = row.filter((c): c is GridSlot => c !== undefined);
    if (filled.length === 0) break;
    if (filled.every((c) => c.inThead)) {
      headerRowCount++;
    } else if (headerRowCount === 0 && filled.every((c) => c.isHeader)) {
      headerRowCount++;
    } else {
      break;
    }
  }

  const headers: string[] = [];
  for (let c = 0; c < maxCols; c++) {
    if (headerRowCount > 0) {
      const parts: string[] = [];
      for (let r = 0; r < headerRowCount; r++) {
        const val = grid[r]?.[c]?.normalized ?? "";
        if (val && parts[parts.length - 1] !== val) parts.push(val);
      }
      headers.push(parts.join(" / ") || `Column ${c + 1}`);
    } else {
      headers.push(`Column ${c + 1}`);
    }
  }

  const cells: HtmlTableCellRecord[] = [];
  let dataRowIndex = 0;

  for (let r = headerRowCount; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const firstSlot = row[0];
    const rowHeader =
      firstSlot && firstSlot.normalized.length > 0 ? firstSlot.normalized : null;

    for (let c = 0; c < maxCols; c++) {
      if (cells.length >= maxCells) {
        extractionUncertain = true;
        warnings.push(`Table cell extraction capped at ${maxCells} cells.`);
        break;
      }
      const slot = row[c];
      const columnHeader = headers[c] ?? `Column ${c + 1}`;
      const rawValue = slot?.text ?? "";
      const normalizedValue = slot?.normalized ?? "";
      const units = extractUnitsFromHeader(columnHeader);
      const denominator = extractDenominator(columnHeader, caption, footnotes);

      cells.push({
        row: dataRowIndex,
        column: c,
        rowHeader,
        columnHeader,
        rawValue,
        normalizedValue,
        units,
        denominator,
        footnotes,
        isSpanExpanded: slot?.isSpanExpanded ?? false,
      });
    }
    dataRowIndex++;
  }

  void totalSpanCells;

  return {
    tableId,
    heading: nearestHeading,
    caption,
    headers,
    rowCount: dataRowIndex,
    colCount: maxCols,
    cells,
    footnotes,
    extractionUncertain,
    warnings,
  };
}

export function extractHtmlSource(
  bytes: Uint8Array,
  meta: IngestMetadataInput = {},
  overrides: Partial<IngestLimits> = {},
): SourceIngestResult {
  const limits: IngestLimits = { ...DEFAULT_INGEST_LIMITS, ...overrides };
  const warnings: SourceWarning[] = [];

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "HTML payload is empty.",
      warnings,
    };
  }
  if (bytes.byteLength > limits.maxHtmlBytes) {
    return {
      ok: false,
      code: "OVERSIZED_RESPONSE",
      message: `HTML payload (${bytes.byteLength} bytes) exceeds limit (${limits.maxHtmlBytes} bytes).`,
      warnings,
    };
  }

  // Reject binary payloads masquerading as HTML
  const nullSample = bytes.subarray(0, Math.min(bytes.byteLength, 1024));
  if (nullSample.includes(0)) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "HTML payload contains binary null bytes.",
      warnings,
    };
  }

  const rawHtml = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const $ = cheerio.load(rawHtml);

  const untrustedFlags: UntrustedInstructionFlag[] = [];
  const leads: DetectedLead[] = [];

  // Extract metadata before stripping scripts (for JSON-LD datePublished)
  const jsonLd = parseJsonLdMetadata($);
  const pageTitle = normalizeMatchText($("title").first().text()) || null;
  const canonicalAttr = $('link[rel="canonical"]').first().attr("href");
  const canonicalFromMeta = canonicalAttr
    ? canonicalizeHttpUrl(canonicalAttr)
    : null;
  const publishedAt =
    $('meta[property="article:published_time"]').attr("content")?.trim() ||
    $('meta[name="citation_publication_date"]').attr("content")?.trim() ||
    $('meta[name="dc.date"]').attr("content")?.trim() ||
    jsonLd.publishedAt ||
    null;
  const publisher =
    $('meta[property="og:site_name"]').attr("content")?.trim() ||
    $('meta[name="citation_journal_title"]').attr("content")?.trim() ||
    jsonLd.publisher ||
    null;
  const author =
    $('meta[name="author"]').attr("content")?.trim() ||
    $('meta[name="citation_author"]').attr("content")?.trim() ||
    jsonLd.author ||
    null;

  // Check citation DOI/arXiv meta tags as leads only
  const metaDoi = $('meta[name="citation_doi"], meta[name="dc.identifier"]').attr("content");
  if (metaDoi) {
    leads.push(...extractLeadsFromText(metaDoi, "html:meta"));
  }

  // 1. Scan & remove HTML comments (prompt injection vector)
  let removedCommentCount = 0;
  $("*")
    .contents()
    .each((_i, node) => {
      if (node.type === "comment") {
        removedCommentCount++;
        const commentText = node.data ?? "";
        const flags = detectUntrustedInstructions(commentText, "html:comment");
        for (const f of flags) untrustedFlags.push(f);
        $(node).remove();
      }
    });

  // 2. Remove executable/non-content elements
  $(Array.from(STRIP_TAGS).join(",")).remove();

  // 3. Scan & remove hidden elements (display:none, hidden, aria-hidden="true")
  let removedHiddenElementCount = 0;
  $("*").each((_i, el) => {
    if (!isElement(el)) return;
    const $el = $(el);
    if (el.tagName === "html" || el.tagName === "head" || el.tagName === "body") {
      return;
    }
    if (isHiddenElement($el)) {
      removedHiddenElementCount++;
      const hiddenText = normalizeMatchText($el.text());
      if (hiddenText.length > 0) {
        untrustedFlags.push({
          kind: "hidden_text",
          snippet: hiddenText.slice(0, 100),
          location: `html:hidden:${el.tagName}`,
        });
        const innerFlags = detectUntrustedInstructions(
          hiddenText,
          `html:hidden:${el.tagName}`,
        );
        untrustedFlags.push(...innerFlags);
      }
      $el.remove();
    }
  });

  if (removedHiddenElementCount > 0) {
    warnings.push({
      code: "HIDDEN_CONTENT_STRIPPED",
      message: `Removed ${removedHiddenElementCount} hidden element(s) so invisible text cannot enter evidence.`,
      severity: "warning",
      location: "html",
    });
  }

  // Collect outbound links as leads only
  $("a[href]").each((_i, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const canon = canonicalizeHttpUrl(href);
    if (canon) {
      leads.push({
        kind: "url",
        value: canon,
        rawText: href,
        location: "html:link",
      });
    }
  });

  // Walk body (or root if HTML fragment) in document order to build sections & tables
  const sections: HtmlSectionRecord[] = [];
  const tables: HtmlTableRecord[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];

  let currentHeading = "Document";
  let currentLevel = 0;
  let currentPath: string[] = ["Document"];
  let currentRawParts: string[] = [];
  let sawExplicitHeading = false;
  let sectionDocCursor = 0;

  const flushSection = () => {
    const rawText = currentRawParts.join("\n").trim();
    const normalizedText = normalizeMatchText(rawText);
    if (normalizedText.length === 0 && currentHeading === "Document") {
      currentRawParts = [];
      return;
    }
    const id = `sec-${sections.length + 1}`;
    const startOffsetInDoc = sectionDocCursor;
    const endOffsetInDoc = startOffsetInDoc + normalizedText.length;
    sectionDocCursor = endOffsetInDoc + (normalizedText.length > 0 ? 1 : 0);

    sections.push({
      id,
      heading: currentHeading,
      headingPath: [...currentPath],
      level: currentLevel,
      rawText,
      normalizedText,
      startOffsetInDoc,
      endOffsetInDoc,
    });

    const secFlags = detectUntrustedInstructions(rawText, `section:${currentHeading}`);
    if (secFlags.length > 0) {
      untrustedFlags.push(...secFlags);
      warnings.push({
        code: "UNTRUSTED_INSTRUCTIONS_DETECTED",
        message: `Detected ${secFlags.length} instruction-like pattern(s) in section "${currentHeading}".`,
        severity: "warning",
        location: `section:${currentHeading}`,
      });
    }

    leads.push(...extractLeadsFromText(rawText, `section:${currentHeading}`));
    currentRawParts = [];
  };

  let remainingTableCells = limits.maxTableCells;

  const walk = (node: AnyNode) => {
    if (!isElement(node)) {
      if (node.type === "text") {
        const text = node.data.replace(/\s+/g, " ").trim();
        if (text.length > 0) currentRawParts.push(text);
      }
      return;
    }

    const tag = node.tagName.toLowerCase();
    if (STRIP_TAGS.has(tag)) return;

    if (HEADING_TAGS.has(tag)) {
      sawExplicitHeading = true;
      flushSection();
      const level = Number(tag.slice(1));
      const headingText = normalizeMatchText($(node).text()) || `Heading ${level}`;
      while (
        headingStack.length > 0 &&
        headingStack[headingStack.length - 1].level >= level
      ) {
        headingStack.pop();
      }
      headingStack.push({ level, text: headingText });
      currentHeading = headingText;
      currentLevel = level;
      currentPath = headingStack.map((h) => h.text);
      return;
    }

    if (tag === "table") {
      const tbl = extractTable(
        $,
        node,
        tables.length,
        sawExplicitHeading ? currentHeading : null,
        Math.max(0, remainingTableCells),
      );
      remainingTableCells -= tbl.cells.length;
      tables.push(tbl);
      if (tbl.extractionUncertain) {
        warnings.push({
          code: "TABLE_EXTRACTION_UNCERTAIN",
          message: `Table "${tbl.tableId}" has uncertain layout: ${tbl.warnings.join(" ")}`,
          severity: "warning",
          location: `table:${tbl.tableId}`,
        });
      }
      // Also retain table summary text in the enclosing section
      const tableText = normalizeMatchText($(node).text());
      if (tableText) currentRawParts.push(tableText);
      return;
    }

    if (BLOCK_TAGS.has(tag)) {
      const hasBlockChildren = $(node)
        .children()
        .toArray()
        .some(
          (child) =>
            isElement(child) &&
            (HEADING_TAGS.has(child.tagName.toLowerCase()) ||
              child.tagName.toLowerCase() === "table" ||
              BLOCK_TAGS.has(child.tagName.toLowerCase())),
        );
      if (hasBlockChildren) {
        for (const child of node.children ?? []) {
          walk(child);
        }
      } else {
        const text = $(node).text().replace(/\s+/g, " ").trim();
        if (text.length > 0) currentRawParts.push(text);
      }
      return;
    }

    for (const child of node.children ?? []) {
      walk(child);
    }
  };

  const rootNodes =
    $("body").length > 0
      ? $("body").first().contents().toArray()
      : $.root().contents().toArray();
  for (const child of rootNodes) {
    walk(child);
  }
  flushSection();

  if (!sawExplicitHeading) {
    warnings.push({
      code: "NO_HEADINGS_FOUND",
      message: "HTML document contained no h1-h6 headings; grouped under \"Document\".",
      severity: "info",
      location: "html",
    });
  }

  const fullNormalizedText = sections
    .map((s) => s.normalizedText)
    .filter((t) => t.length > 0)
    .join(" ");

  if (fullNormalizedText.length === 0 && tables.length === 0) {
    return {
      ok: false,
      code: "MALFORMED_FILE",
      message: "HTML document yielded no readable text or tables.",
      warnings,
    };
  }

  // Deduplicate leads
  const seenLeads = new Set<string>();
  const uniqueLeads = leads.filter((l) => {
    const key = `${l.kind}:${l.value.toLowerCase()}`;
    if (seenLeads.has(key)) return false;
    seenLeads.add(key);
    return true;
  });

  const source = buildSourceRevision(bytes, "text/html", {
    ...meta,
    canonicalUrl: meta.canonicalUrl ?? canonicalFromMeta,
    title: meta.title?.trim() || pageTitle,
    publisher: meta.publisher?.trim() || publisher,
    publishedAt: meta.publishedAt?.trim() || publishedAt,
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
    contentKind: "html",
    untrustedContent: true,
    warnings,
    untrustedFlags,
    leads: uniqueLeads,
    html: {
      title: pageTitle,
      sections,
      tables,
      fullNormalizedText,
      removedHiddenElementCount,
      removedCommentCount,
      metadata: {
        canonicalUrl: canonicalFromMeta,
        publisher,
        publishedAt,
        author,
      },
    },
  };

  return {
    ok: true,
    record: {
      ...baseRecord,
      recordDigest: computeRecordDigest(baseRecord),
    },
  };
}
