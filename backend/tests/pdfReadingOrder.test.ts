import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import {
  EXTRACTED_RECORD_VERSION,
  EXTRACTOR_VERSION,
  createSourceAnchor,
  extractPdfSource,
  loadExtractedSource,
  replaySourceAnchor,
  saveExtractedSource,
  verifyRecordIntegrity,
} from "../src/sources/index.ts";

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function buildTwoColumnMixedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Synthetic Two-Column Reading Order");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([600, 800]);

  // Running header (spanning)
  page.drawText("Journal of Evidence Graph Proofs — Manuscript Draft", {
    x: 50,
    y: 760,
    size: 10,
    font,
  });

  // Full-width figure caption (spanning, tight line spacing < 0.012 normalized)
  const captionLines = [
    "Fig. 1. Transmission spectrum spanning both columns across the entire page width with clear legend.",
    "Faded markers indicate higher resolution points while solid colors represent binned values for clarity.",
    "Bottom caption line completes the full-width description before the two-column prose section begins.",
  ];
  captionLines.forEach((line, idx) => {
    page.drawText(line, { x: 45, y: 690 - idx * 9.0, size: 8.2, font });
  });

  // Full-width heading (spanning)
  page.drawText("Section 1: Overview Spanning Both Columns For Testing", {
    x: 45,
    y: 645,
    size: 13,
    font,
  });

  // Two-column Band 1 (left column x=45..275, right column x=320..555, gutter ~45pt)
  const leftBand1 = [
    "LeftAlpha one starts the upper left",
    "column with steady scientific prose",
    "about telescope calibration steps",
    "and detector stability checks here.",
    "LeftAlpha finishes band one cleanly",
    "before the midpage heading appears.",
  ];
  const rightBand1 = [
    "RightBeta one begins the upper right",
    "column describing independent priors",
    "used during Bayesian model ranking",
    "and sensitivity checks across runs.",
    "RightBeta finishes band one cleanly",
    "above the horizontal dividing header.",
  ];
  leftBand1.forEach((line, idx) => {
    page.drawText(line, { x: 45, y: 610 - idx * 14, size: 10, font });
  });
  rightBand1.forEach((line, idx) => {
    page.drawText(line, { x: 320, y: 610 - idx * 14, size: 10, font });
  });

  // Mid-page full-width heading (spanning)
  page.drawText("Section 2: Independent Comparison Across Full Page Width", {
    x: 45,
    y: 490,
    size: 12,
    font,
  });

  // Two-column Band 2 (staggered baselines + subscript in right column!)
  const leftBand2 = [
    "LeftGamma starts the lower left",
    "column with observation durations",
    "collected across multiple transits",
    "using nominal readout parameters.",
    "LeftGamma ends the lower left text",
    "right above the page footer mark.",
  ];
  const rightBand2 = [
    "RightDelta starts lower right text",
    "and reports model threshold checks",
    "comparing baseline fits with added",
    "species under matched assumptions.",
    "RightDelta closes the lower right",
    "column with archived table links.",
  ];
  leftBand2.forEach((line, idx) => {
    page.drawText(line, { x: 45, y: 455 - idx * 14, size: 10, font });
  });
  rightBand2.forEach((line, idx) => {
    // Deliberately stagger right column down by 4.5pt (~0.32 line height)
    page.drawText(line, { x: 320, y: 450.5 - idx * 14, size: 10, font });
  });
  // Add a small subscript near RightDelta line 1: "CH" + subscript "4"
  page.drawText("CH", { x: 505, y: 450.5, size: 10, font });
  page.drawText("4", { x: 520, y: 448.0, size: 6.5, font });

  // Left-aligned footer separated by clear vertical gap
  page.drawText("Article number, page 1", { x: 45, y: 40, size: 9, font });

  return doc.save();
}

async function buildSingleColumnControlsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Normal single-column prose
  const p1 = doc.addPage([600, 800]);
  const prose = [
    "Single column report summarizing experimental results across four observing windows.",
    "Every line spans naturally across the center of the page without any vertical gutter.",
    "Normal inter-word spacing occurs near the midpoint but never forms a column channel.",
    "Readers follow each sentence continuously from the left margin to the right margin.",
    "Additional observations confirm stable baseline drift throughout the entire campaign.",
    "Calibration residuals remain consistent across instruments and independent reductions.",
    "No column reordering should ever trigger on ordinary single-column academic prose.",
    "Anchors spanning multiple lines must preserve exact offsets and replay accurately.",
  ];
  prose.forEach((line, idx) => {
    p1.drawText(line, { x: 50, y: 720 - idx * 16, size: 10, font });
  });
  p1.drawText("1", { x: 298, y: 38, size: 10, font });

  // Page 2: Two-column short key-value table (false-positive trap)
  const p2 = doc.addPage([600, 800]);
  p2.drawText("Table 1. Parameter Summary", { x: 50, y: 720, size: 12, font });
  const rows: Array<[string, string]> = [
    ["Target", "K2-18 b"],
    ["Instrument", "MIRI LRS"],
    ["Filter", "F560W"],
    ["Readout", "FASTR1"],
    ["Duration", "5.85 hr"],
    ["Integrations", "5095"],
    ["Groups", "25"],
    ["Saturation", "51%"],
  ];
  rows.forEach(([k, v], idx) => {
    p2.drawText(k, { x: 60, y: 680 - idx * 18, size: 10, font });
    p2.drawText(v, { x: 360, y: 680 - idx * 18, size: 10, font });
  });
  p2.drawText("2", { x: 298, y: 38, size: 10, font });

  // Page 3: Sparse cover page
  const p3 = doc.addPage([600, 800]);
  p3.drawText("Cover Sheet", { x: 250, y: 600, size: 18, font });
  p3.drawText("Minimal text control", { x: 240, y: 560, size: 11, font });

  // Page 4: Three-column ambiguous prose layout
  const p4 = doc.addPage([600, 800]);
  const c1 = [
    "ColOne alpha word here",
    "ColOne beta text line",
    "ColOne gamma more data",
    "ColOne delta sample run",
    "ColOne epsilon note end",
    "ColOne zeta final word",
  ];
  const c2 = [
    "ColTwo alpha word here",
    "ColTwo beta text line",
    "ColTwo gamma more data",
    "ColTwo delta sample run",
    "ColTwo epsilon note end",
    "ColTwo zeta final word",
  ];
  const c3 = [
    "ColThree alpha word",
    "ColThree beta text",
    "ColThree gamma data",
    "ColThree delta run",
    "ColThree epsilon end",
    "ColThree zeta final",
  ];
  for (let idx = 0; idx < c1.length; idx++) {
    p4.drawText(c1[idx], { x: 30, y: 650 - idx * 15, size: 9, font });
    p4.drawText(c2[idx], { x: 215, y: 650 - idx * 15, size: 9, font });
    p4.drawText(c3[idx], { x: 410, y: 650 - idx * 15, size: 9, font });
  }
  p4.drawText("4", { x: 298, y: 38, size: 10, font });

  return doc.save();
}

async function buildRotatedControlsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Rotated 90° CW single-column page (display 800x600).
  // With 90° CW page rotation, user (x, y) maps to display (y, x):
  // rotate text 90° CCW so glyphs read horizontally in display space,
  // and increase user x to move top-to-bottom in display space.
  const p1 = doc.addPage([600, 800]);
  p1.setRotation(degrees(90));
  p1.drawText(
    "Rotated single column paragraph running across the display width without any split.",
    { x: 140, y: 100, size: 11, font, rotate: degrees(90) },
  );
  p1.drawText(
    "Second rotated line continues normally so layout detection preserves single-column order.",
    { x: 165, y: 100, size: 11, font, rotate: degrees(90) },
  );

  // Page 2: Rotated 90° CW two-column page (display 800x600, left column y=80..360, right y=440..720)
  const p2 = doc.addPage([600, 800]);
  p2.setRotation(degrees(90));
  const leftRot = [
    "RotLeft one starts first column",
    "RotLeft two continues left prose",
    "RotLeft three adds measurements",
    "RotLeft four checks uncertainties",
    "RotLeft five ends left column text",
  ];
  const rightRot = [
    "RotRight one starts right column",
    "RotRight two describes alternate",
    "RotRight three adds model priors",
    "RotRight four compares residuals",
    "RotRight five ends right column",
  ];
  leftRot.forEach((line, idx) => {
    p2.drawText(line, {
      x: 140 + idx * 20,
      y: 80,
      size: 11,
      font,
      rotate: degrees(90),
    });
  });
  rightRot.forEach((line, idx) => {
    p2.drawText(line, {
      x: 140 + idx * 20,
      y: 440,
      size: 11,
      font,
      rotate: degrees(90),
    });
  });

  return doc.save();
}

test("synthetic mixed 2-column PDF preserves full-width bands, staggered subscripts, footer placement, rejects cross-column phrases, and replays after reload", async () => {
  const bytes = await buildTwoColumnMixedPdf();
  const res = await extractPdfSource(bytes, {
    canonicalUrl: "https://example.org/synthetic-two-col.pdf",
  });
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;

  const { record } = res;
  assert.equal(record.version, EXTRACTED_RECORD_VERSION);
  assert.equal(record.extractorVersion, EXTRACTOR_VERSION);
  const p = record.pdf!.pages[0];
  assert.equal(p.printedFolio, "1");
  assert.equal(p.folioMatchesPage, true);
  assert.ok(
    p.layoutWarnings.some((w) => w.includes("ordered column-by-column")),
    `Expected column-ordered warning, got: ${JSON.stringify(p.layoutWarnings)}`,
  );

  // Tight caption lines must stay separate and ordered before Section 1
  const cap1 = p.rawText.indexOf("Fig. 1. Transmission spectrum spanning");
  const cap2 = p.rawText.indexOf("Faded markers indicate higher resolution");
  const cap3 = p.rawText.indexOf("Bottom caption line completes");
  const sec1 = p.rawText.indexOf("Section 1: Overview Spanning");
  const laStart = p.rawText.indexOf("LeftAlpha one starts");
  const laEnd = p.rawText.indexOf("LeftAlpha finishes band one");
  const rbStart = p.rawText.indexOf("RightBeta one begins");
  const rbEnd = p.rawText.indexOf("RightBeta finishes band one");
  const sec2 = p.rawText.indexOf("Section 2: Independent Comparison");
  const lgStart = p.rawText.indexOf("LeftGamma starts the lower left");
  const lgEnd = p.rawText.indexOf("LeftGamma ends the lower left");
  const rdStart = p.rawText.indexOf("RightDelta starts lower right");
  const rdEnd = p.rawText.indexOf("RightDelta closes the lower right");
  const footer = p.rawText.indexOf("Article number, page 1");

  assert.ok(
    cap1 >= 0 &&
      cap1 < cap2 &&
      cap2 < cap3 &&
      cap3 < sec1 &&
      sec1 < laStart &&
      laStart < laEnd &&
      laEnd < rbStart &&
      rbStart < rbEnd &&
      rbEnd < sec2 &&
      sec2 < lgStart &&
      lgStart < lgEnd &&
      lgEnd < rdStart &&
      rdStart < rdEnd &&
      rdEnd < footer,
    `Unexpected band order:\n${p.rawText}`,
  );

  // Subscript "4" next to "CH" in staggered right column stays on the RightDelta line 1
  const rdLine = p.rawText.split("\n").find((l) => l.includes("RightDelta starts lower right"));
  assert.ok(rdLine && rdLine.includes("CH") && rdLine.includes("4"), `Expected CH 4 on line: ${rdLine}`);

  // Word boxes remain normalized and lineIndex strictly non-decreasing
  let prevLine = -1;
  for (const w of p.words) {
    assert.ok(w.lineIndex >= prevLine);
    prevLine = w.lineIndex;
    assert.ok(w.box.x >= 0 && w.box.y >= 0 && w.box.width > 0 && w.box.height > 0);
    assert.ok(w.box.x + w.box.width <= 1.0001 && w.box.y + w.box.height <= 1.0001);
  }

  // Spurious cross-column phrase MUST be rejected
  const spurious = createSourceAnchor(record, {
    kind: "pdf",
    page: 1,
    quote: "LeftAlpha one starts the upper left RightBeta one begins",
  });
  assert.equal(spurious.ok, false);
  if (!spurious.ok) assert.equal(spurious.code, "INVALID_LOCATOR");

  // Save -> reload -> replay valid anchors in caption, left column, and right column
  const dir = await mkdtemp(join(tmpdir(), "sift-pdf-order-"));
  try {
    const saved = await saveExtractedSource(dir, record);
    assert.equal(saved.ok, true, saved.ok ? undefined : saved.reason);

    const loaded = await loadExtractedSource(dir, record.source.id);
    assert.equal(loaded.ok, true, loaded.ok ? undefined : loaded.reason);
    if (!loaded.ok) return;

    assert.equal(verifyRecordIntegrity(loaded.record).ok, true);

    for (const quote of [
      "Bottom caption line completes the full-width description",
      "LeftAlpha finishes band one cleanly before the midpage heading appears.",
      "RightDelta starts lower right text CH 4",
    ]) {
      const anc = createSourceAnchor(loaded.record, { kind: "pdf", page: 1, quote });
      assert.equal(anc.ok, true, anc.ok ? undefined : `${quote}: ${anc.reason}`);
      if (!anc.ok) continue;
      const replayed = replaySourceAnchor(loaded.record, anc.anchor, {
        rawSourceBytes: bytes,
      });
      assert.equal(replayed.ok, true, replayed.ok ? undefined : replayed.reason);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("single-column prose, key-value table, sparse cover, and 3-column layout avoid false column splits", async () => {
  const bytes = await buildSingleColumnControlsPdf();
  const res = await extractPdfSource(bytes);
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;

  const [p1, p2, p3, p4] = res.record.pdf!.pages;

  // Page 1: single-column prose — no MULTI_COLUMN_LAYOUT warning
  assert.ok(!p1.layoutWarnings.some((w) => w.includes("multi-column")));
  assert.equal(p1.printedFolio, "1");
  const p1Anc = createSourceAnchor(res.record, {
    kind: "pdf",
    page: 1,
    quote: "Every line spans naturally across the center of the page without any vertical gutter.",
  });
  assert.equal(p1Anc.ok, true, p1Anc.ok ? undefined : p1Anc.reason);
  if (p1Anc.ok) {
    assert.equal(replaySourceAnchor(res.record, p1Anc.anchor).ok, true);
  }

  // Page 2: short key-value table — MUST NOT split keys from values
  assert.ok(!p2.layoutWarnings.some((w) => w.includes("ordered column-by-column")));
  assert.ok(p2.rawText.includes("Target K2-18 b"), `Expected row kept intact:\n${p2.rawText}`);
  assert.ok(p2.rawText.includes("Filter F560W"), `Expected row kept intact:\n${p2.rawText}`);
  assert.equal(p2.printedFolio, "2");

  // Page 3: sparse cover — no multi-column warning
  assert.ok(!p3.layoutWarnings.some((w) => w.includes("multi-column")));

  // Page 4: 3-column ambiguous layout — declines 2-column split and warns honestly
  assert.ok(!p4.layoutWarnings.some((w) => w.includes("ordered column-by-column")));
  assert.ok(
    res.record.warnings.some(
      (w) =>
        w.location === "page:4" &&
        w.code === "MULTI_COLUMN_LAYOUT" &&
        w.message.includes("may interleave columns"),
    ),
    `Expected honest ambiguous warning on page 4, got: ${JSON.stringify(p4.layoutWarnings)}`,
  );
});

test("rotated single-column and rotated 2-column pages preserve viewport reading order and replay", async () => {
  const bytes = await buildRotatedControlsPdf();
  const res = await extractPdfSource(bytes);
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;

  assert.equal(res.record.pdf!.hasRotatedPages, true);
  const [p1, p2] = res.record.pdf!.pages;
  assert.equal(p1.rotationDeg, 90);
  assert.equal(p2.rotationDeg, 90);

  // Rotated single-column page: no false column split
  assert.ok(p1.layoutWarnings.some((w) => w.includes("rotated 90")));
  assert.ok(!p1.layoutWarnings.some((w) => w.includes("ordered column-by-column")));
  const p1Anc = createSourceAnchor(res.record, {
    kind: "pdf",
    page: 1,
    quote: "Rotated single column paragraph running across the display width",
  });
  assert.equal(p1Anc.ok, true, p1Anc.ok ? undefined : p1Anc.reason);
  if (p1Anc.ok) assert.equal(replaySourceAnchor(res.record, p1Anc.anchor).ok, true);

  // Rotated 2-column page: left column completely precedes right column
  const lStart = p2.rawText.indexOf("RotLeft one starts");
  const lEnd = p2.rawText.indexOf("RotLeft five ends");
  const rStart = p2.rawText.indexOf("RotRight one starts");
  const rEnd = p2.rawText.indexOf("RotRight five ends");
  assert.ok(
    lStart >= 0 && lStart < lEnd && lEnd < rStart && rStart < rEnd,
    `Expected rotated column order:\n${p2.rawText}`,
  );
  const cross = createSourceAnchor(res.record, {
    kind: "pdf",
    page: 2,
    quote: "RotLeft one starts first column RotRight one starts",
  });
  assert.equal(cross.ok, false);
  const rightAnc = createSourceAnchor(res.record, {
    kind: "pdf",
    page: 2,
    quote: "RotRight three adds model priors",
  });
  assert.equal(rightAnc.ok, true, rightAnc.ok ? undefined : rightAnc.reason);
  if (rightAnc.ok) assert.equal(replaySourceAnchor(res.record, rightAnc.anchor).ok, true);
});

test("real arXiv 2505.13407 p2 fixes column interleaving, keeps caption and valid same-paragraph phrase, rejects cross-column phrase, and replays", async (t) => {
  const pdfPath = "/tmp/2505.13407.pdf";
  if (!(await fileExists(pdfPath))) {
    t.skip(`${pdfPath} not available`);
    return;
  }

  const bytes = new Uint8Array(await readFile(pdfPath));
  const res = await extractPdfSource(bytes, {
    canonicalUrl: "https://arxiv.org/pdf/2505.13407",
  });
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;

  const { record } = res;
  const p2 = record.pdf!.pages[1];
  assert.equal(p2.page, 2);
  assert.equal(p2.printedFolio, "2");
  assert.equal(p2.folioMatchesPage, true);
  assert.ok(p2.layoutWarnings.some((w) => w.includes("ordered column-by-column")));

  // Independently checked order against pdftotext output
  const fig1 = p2.rawText.indexOf("Fig. 1. Transmission spectra of K2-18 b");
  const sec2 = p2.rawText.indexOf("2. Data");
  const leftFn = p2.rawText.indexOf("exoTEDRF v2.3.0 adds support for MIRI");
  const rightStart = p2.rawText.indexOf("We follow Trotta (2008)");
  const platon = p2.rawText.indexOf("PLATON.");
  const scarlet = p2.rawText.indexOf("SCARLET.");
  const footer = p2.rawText.indexOf("Article number, page 2");

  assert.ok(
    fig1 >= 0 &&
      fig1 < sec2 &&
      sec2 < leftFn &&
      leftFn < rightStart &&
      rightStart < platon &&
      platon < scarlet &&
      scarlet < footer,
    "2505.13407 p2 reading order mismatch",
  );

  // Caption line 1 must not scramble with line 2/3 words
  assert.ok(!p2.rawText.includes("Fig. Spec, 1."));

  // Exact reproduced cross-column spurious phrase MUST fail anchor creation
  const spurious = createSourceAnchor(record, {
    kind: "pdf",
    page: 2,
    quote: "Near Infrared Im- ∆ ln Z < 1, statistically",
  });
  assert.equal(spurious.ok, false);
  if (!spurious.ok) assert.equal(spurious.code, "INVALID_LOCATOR");

  // Valid same-paragraph phrase verified in pdftotext MUST still match cleanly
  const samePara = createSourceAnchor(record, {
    kind: "pdf",
    page: 2,
    quote: "one with both but excluding MIRI, one without DMS / DMDS",
  });
  assert.equal(samePara.ok, true, samePara.ok ? undefined : samePara.reason);

  // Subscript integrity in right column
  const deltaAnchor = createSourceAnchor(record, {
    kind: "pdf",
    page: 2,
    quote: "Defining ∆ ln Z ≡ ln Z M1 − ln Z M0",
  });
  assert.equal(deltaAnchor.ok, true, deltaAnchor.ok ? undefined : deltaAnchor.reason);

  // Anchored JSON reload & replay
  const dir = await mkdtemp(join(tmpdir(), "sift-pdf-real-2505-"));
  try {
    assert.equal((await saveExtractedSource(dir, record)).ok, true);
    const loaded = await loadExtractedSource(dir, record.source.id);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;

    for (const quote of [
      "Fig. 1. Transmission spectra of K2-18 b",
      "Near Infrared Im- ager and Slitless Spectrograph",
      "one with both but excluding MIRI, one without DMS / DMDS",
      "∆ ln Z < 1, statistically indistinguishable",
    ]) {
      const anc = createSourceAnchor(loaded.record, { kind: "pdf", page: 2, quote });
      assert.equal(anc.ok, true, anc.ok ? undefined : `${quote}: ${anc.reason}`);
      if (!anc.ok) continue;
      const replayed = replaySourceAnchor(loaded.record, anc.anchor, {
        rawSourceBytes: bytes,
      });
      assert.equal(replayed.ok, true, replayed.ok ? undefined : replayed.reason);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("real arXiv 2504.12267 p3 preserves column order, rejects cross-column phrases, and replays anchored quotes", async (t) => {
  const pdfPath = "/tmp/2504.12267.pdf";
  if (!(await fileExists(pdfPath))) {
    t.skip(`${pdfPath} not available`);
    return;
  }

  const bytes = new Uint8Array(await readFile(pdfPath));
  const res = await extractPdfSource(bytes, {
    canonicalUrl: "https://arxiv.org/pdf/2504.12267",
  });
  assert.equal(res.ok, true, res.ok ? undefined : res.message);
  if (!res.ok) return;

  const { record } = res;
  const p3 = record.pdf!.pages[2];
  assert.equal(p3.page, 3);
  assert.equal(p3.printedFolio, "3");
  assert.equal(p3.folioMatchesPage, true);
  assert.ok(p3.layoutWarnings.some((w) => w.includes("ordered column-by-column")));

  const leftStart = p3.rawText.indexOf("2018). However, the prospect of abiotically produced");
  const leftEnd = p3.rawText.indexOf("significance of prior findings");
  const rightStart = p3.rawText.indexOf("and to provide an independent line of evidence.");
  const sec2 = p3.rawText.indexOf("2. OBSERVATIONS AND DATA REDUCTION");
  const sec21 = p3.rawText.indexOf("2.1. JExoRES Pipeline");

  assert.ok(
    leftStart >= 0 &&
      leftStart < leftEnd &&
      leftEnd < rightStart &&
      rightStart < sec2 &&
      sec2 < sec21,
    "2504.12267 p3 reading order mismatch",
  );

  // Cross-column spurious phrase joining left line 1 and right line 1 MUST be rejected
  const cross = createSourceAnchor(record, {
    kind: "pdf",
    page: 3,
    quote: "abiotically produced and to provide an independent line of evidence.",
  });
  assert.equal(cross.ok, false);
  if (!cross.ok) assert.equal(cross.code, "INVALID_LOCATOR");

  // Reload & replay verified anchors across both columns
  const dir = await mkdtemp(join(tmpdir(), "sift-pdf-real-2504-"));
  try {
    assert.equal((await saveExtractedSource(dir, record)).ok, true);
    const loaded = await loadExtractedSource(dir, record.source.id);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;

    for (const quote of [
      "ranging from 2.4- σ with no offsets to below 1- σ",
      "JWST GO Program 2722",
      "F560W filter and the FASTR1 readout",
    ]) {
      const anc = createSourceAnchor(loaded.record, { kind: "pdf", page: 3, quote });
      assert.equal(anc.ok, true, anc.ok ? undefined : `${quote}: ${anc.reason}`);
      if (!anc.ok) continue;
      const replayed = replaySourceAnchor(loaded.record, anc.anchor, {
        rawSourceBytes: bytes,
      });
      assert.equal(replayed.ok, true, replayed.ok ? undefined : replayed.reason);
    }

    // Tampered record digest must still fail replay
    const tampered = structuredClone(loaded.record);
    tampered.pdf!.pages[2].rawText = `${tampered.pdf!.pages[2].rawText} tampered`;
    assert.equal(verifyRecordIntegrity(tampered).ok, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
