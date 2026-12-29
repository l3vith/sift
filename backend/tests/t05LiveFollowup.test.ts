import assert from "node:assert/strict";
import test from "node:test";
import type { CodexClient } from "../src/codex.ts";
import { ingestBytesSource } from "../src/ingestion.ts";
import {
  approveResearchPlan,
  executeResearchRun,
  extractPassagesFromRecord,
  hasCrossSourceReference,
  proposeResearchPlan,
  splitSentencesPreservingAbbreviations,
} from "../src/research.ts";
import {
  extractArxivIdFromQuery,
  scoreCandidateRelevance,
  searchAcademicSources,
  type SearchCandidate,
} from "../src/search.ts";

const enc = new TextEncoder();

// ---------------------------------------------------------------------------
// 1. Abbreviation- and parenthesis-safe sentence splitting (no mid-citation cuts)
// ---------------------------------------------------------------------------

test("splitSentencesPreservingAbbreviations keeps inline citations, abbreviations, and initials intact", () => {
  const prose =
    "The spectrum shows multiple features between 6 and 11 μm explained by compounds A and B, both noted in prior studies (Alder-Moss et al. 2021; Finch et al. 2023). " +
    "The observations were conducted under Program GO 8842 (PI: N. Halstead) as shown in Fig. 2 and Sec. 3.1, e.g. using mode LRS-1. " +
    "Independent verification returned an upper limit of 10 - 5 with Bayes factor ln B = 2.4.";

  const sentences = splitSentencesPreservingAbbreviations(prose);
  assert.equal(sentences.length, 3);
  assert.ok(sentences[0].endsWith("(Alder-Moss et al. 2021; Finch et al. 2023)."));
  assert.ok(sentences[1].includes("(PI: N. Halstead)"));
  assert.ok(sentences[1].includes("Fig. 2 and Sec. 3.1, e.g. using mode LRS-1."));
  assert.ok(sentences[2].includes("ln B = 2.4."));
});

// ---------------------------------------------------------------------------
// 2. Category-reserved passage extraction (methods/event, quant, reuse, ref mapping)
// ---------------------------------------------------------------------------

test("extractPassagesFromRecord preserves methods/event, quantitative statistics, reuse, and cross-source ref mappings without truncating citations", async () => {
  const filler = Array.from(
    { length: 10 },
    (_, i) =>
      `<p>Background context paragraph ${i + 1} discusses general laboratory calibration trends, historical instrument design choices, and routine archive maintenance notes across multiple seasons without reporting specific measurements or identifiers.</p>`,
  ).join("\n");

  const html = `
    <html><head><title>Joint Acoustic Reanalysis</title></head><body>
      <h1>Introduction</h1>
      ${filler}
      <h1>Methods</h1>
      <p>The observations analyzed in this work (and in H24) are part of Campaign GO 7710. There are a total of three sessions recorded on 2025-04-14: one each with Array-A, Array-B, and Array-C.</p>
      <p>We reanalyzed the previously published dataset from H24 using independent reduction pipelines and fitted joint noise models across all channels.</p>
      <h1>Results</h1>
      <p>In the baseline fit, the posterior peak narrowed around ratio 10 − 5 with a detection significance of 3.4 sigma and Bayes factor ln B = 4.2, whereas our joint analysis shows insufficient evidence for a persistent signal (Halstead et al. 2024; Okafor et al. 2025).</p>
      <h1>References</h1>
      <p>[H24] Halstead et al. 2024, Coastal Acoustic Attenuation Under Thermal Gradients, 10.5555/coastal.2024.01, arXiv:2404.12345.</p>
      <p>${Array.from({ length: 8 }, (_, i) => `[R${i + 1}] Author${i + 1} et al. 202${i % 4}, Generic Background Survey Volume ${i + 1}, Proceedings of the Annual Conference, pp. ${10 + i * 10}-${19 + i * 10}, ISBN 978-00000000${i}0.`).join(" ")}</p>
      <p>[Z19] Zephyr et al. 2019, Unrelated Textbook Chapter, vol. 8, pp. 100-140, ISBN 978-0000000000.</p>
    </body></html>
  `;

  const rec = await ingestBytesSource({
    mime: "text/html",
    bytes: enc.encode(html),
    meta: { canonicalUrl: "https://example.org/joint-reanalysis" },
  });
  assert.ok(rec.ok);

  // Without otherSourceRefs, bibliography stays excluded.
  const withoutRefs = extractPassagesFromRecord(rec.record, {
    maxPassages: 6,
    queryTerms: ["acoustic", "attenuation", "signal"],
  });
  assert.ok(withoutRefs.some((p) => p.excerpt.includes("2025-04-14") && p.excerpt.includes("Array-C")));
  assert.ok(withoutRefs.some((p) => p.excerpt.includes("Bayes factor ln B = 4.2") && p.excerpt.includes("Okafor et al. 2025).")));
  assert.ok(withoutRefs.some((p) => p.excerpt.includes("reanalyzed the previously published dataset")));
  assert.equal(withoutRefs.some((p) => p.sectionHint === "References"), false);

  // With matching otherSourceRefs, the specific cross-source mapping entry is recovered while unrelated bibliography is skipped.
  const otherRefs = [
    {
      sourceId: "src:other",
      title: "Coastal Acoustic Attenuation Under Thermal Gradients",
      doi: "10.5555/coastal.2024.01",
      arxivId: "2404.12345",
      authors: ["N. Halstead"],
      publishedAt: "2024-04-12",
    },
  ];
  const withRefs = extractPassagesFromRecord(rec.record, {
    maxPassages: 8,
    queryTerms: ["acoustic", "attenuation", "signal"],
    otherSourceRefs: otherRefs,
  });
  assert.ok(withRefs.some((p) => p.excerpt.includes("[H24]") && p.excerpt.includes("2404.12345")));
  assert.equal(withRefs.some((p) => p.excerpt.includes("Unrelated Textbook Chapter")), false);
  assert.equal(hasCrossSourceReference("[H24] Halstead et al. 2024", otherRefs), true);
  assert.equal(hasCrossSourceReference("[Z19] Zephyr et al. 2019", otherRefs), false);
});

test("extractPassagesFromRecord recognizes benchmark scores and spaced PDF decimals as quantitative evidence", async () => {
  const html = `
    <html><head><title>Model Benchmark Comparison</title></head><body>
      <h1>Background</h1>
      <p>General survey text summarizing earlier architecture motifs, design tradeoffs, historical motivation, and community adoption trends across several benchmark suites.</p>
      <h1>Evaluation</h1>
      <p>We report numerical results on the paired translation benchmark and measure a BLEU score of 28 . 4, improving over the baseline by 0 . 5 points (p < 0.01).</p>
    </body></html>
  `;
  const rec = await ingestBytesSource({
    mime: "text/html",
    bytes: enc.encode(html),
    meta: { canonicalUrl: "https://example.org/benchmark" },
  });
  assert.ok(rec.ok);
  const passages = extractPassagesFromRecord(rec.record, { maxPassages: 1, queryTerms: ["benchmark"] });
  assert.equal(passages.length, 1);
  assert.ok(passages[0].excerpt.includes("28 . 4"));
  assert.ok(passages[0].excerpt.includes("0 . 5 points"));
});

// ---------------------------------------------------------------------------
// 3. Explicit arXiv ID lookup (id_list=) and relevance-first candidate ranking
// ---------------------------------------------------------------------------

test("searchAcademicSources uses id_list for explicit arXiv IDs and ranks exact matches ahead of unrelated OA PDFs", async () => {
  assert.equal(extractArxivIdFromQuery("1706.03762"), "1706.03762");
  assert.equal(extractArxivIdFromQuery("Check arXiv:2401.12345v2 results"), "2401.12345v2");
  assert.equal(extractArxivIdFromQuery("Study from 2024 with 1234 samples"), null);

  const requestedUrls: string[] = [];
  const exactXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2401.99999v1</id>
      <title>Lattice Thermal Drift in Cryogenic Mirrors</title>
      <summary>Reports absolute drift of 12.4 nm/K on cryogenic mirror bench B2.</summary>
      <published>2024-01-10T00:00:00Z</published>
      <author><name>M. Sato</name></author>
    </entry>
  </feed>`;

  // Pure ID query hits id_list directly.
  const pureRes = await searchAcademicSources("2401.99999", {
    providers: ["arxiv"],
    fetcher: async (url) => {
      requestedUrls.push(url);
      if (url.includes("id_list=2401.99999")) {
        return { url, mime: "application/atom+xml", bytes: enc.encode(exactXml) };
      }
      throw new Error(`Unexpected pure ID URL: ${url}`);
    },
  });
  assert.equal(pureRes.candidates.length, 1);
  assert.equal(pureRes.candidates[0].arxivId, "2401.99999v1");
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].includes("id_list=2401.99999"));

  // Mixed query preserves id_list hit even when secondary search_query fails.
  const mixedRes = await searchAcademicSources("Lattice Thermal Drift arXiv 2401.99999", {
    providers: ["arxiv"],
    fetcher: async (url) => {
      if (url.includes("id_list=2401.99999")) {
        return { url, mime: "application/atom+xml", bytes: enc.encode(exactXml) };
      }
      throw new Error("TRANSIENT_FAILURE");
    },
  });
  assert.equal(mixedRes.candidates.length, 1);
  assert.equal(mixedRes.candidates[0].arxivId, "2401.99999v1");

  // Relevance-first sorting: exact unquoted title match (Crossref DOI-only) beats unrelated arXiv PDF.
  const unrelatedOa: SearchCandidate = {
    id: "cand:unrelated",
    provider: "openalex",
    isLeadOnly: true,
    title: "Weighted Survey of Random Acoustic Pipelines",
    authors: ["J. Lee"],
    publishedAt: "2025-01-01",
    venueOrPublisher: null,
    doi: "10.48550/arxiv.2501.00001",
    arxivId: "2501.00001",
    url: "https://arxiv.org/pdf/2501.00001",
    pdfUrl: "https://arxiv.org/pdf/2501.00001",
    htmlUrl: null,
    abstractSnippet: null,
    citedByCount: 500,
    referencedWorksCount: 10,
    discoveryQuery: "q",
    discoveryPurpose: "primary",
    dedupeKey: "arxiv:2501.00001",
  };
  const exactTitleCrossref: SearchCandidate = {
    id: "cand:exact",
    provider: "crossref",
    isLeadOnly: true,
    title: "Lattice Thermal Drift in Cryogenic Mirrors",
    authors: ["M. Sato"],
    publishedAt: "2024-01-10",
    venueOrPublisher: null,
    doi: "10.5555/lattice.2024",
    arxivId: null,
    url: "https://doi.org/10.5555/lattice.2024",
    pdfUrl: null,
    htmlUrl: "https://doi.org/10.5555/lattice.2024",
    abstractSnippet: null,
    citedByCount: 12,
    referencedWorksCount: 8,
    discoveryQuery: "q",
    discoveryPurpose: "primary",
    dedupeKey: "doi:10.5555/lattice.2024",
  };
  const query = "What drift did Lattice Thermal Drift in Cryogenic Mirrors measure against later evaluations?";
  const relUnrelated = scoreCandidateRelevance(unrelatedOa, query);
  const relExact = scoreCandidateRelevance(exactTitleCrossref, query);
  assert.equal(relExact.exactTitleMatch, true);
  assert.equal(relUnrelated.exactTitleMatch, false);
  assert.ok(relExact.score > relUnrelated.score + 40);

  const rankedRes = await searchAcademicSources(query, {
    providers: ["openalex", "crossref"],
    fetcher: async (url) => {
      if (url.includes("openalex.org")) {
        return {
          url,
          mime: "application/json",
          bytes: enc.encode(JSON.stringify({
            results: [{
              id: "https://openalex.org/W1",
              title: unrelatedOa.title,
              doi: "https://doi.org/10.48550/arxiv.2501.00001",
              publication_date: "2025-01-01",
              cited_by_count: 500,
              best_oa_location: { pdf_url: "https://arxiv.org/pdf/2501.00001" },
              authorships: [{ author: { display_name: "J. Lee" } }],
            }],
          })),
        };
      }
      return {
        url,
        mime: "application/json",
        bytes: enc.encode(JSON.stringify({
          message: {
            items: [{
              DOI: "10.5555/lattice.2024",
              title: [exactTitleCrossref.title],
              URL: "https://doi.org/10.5555/lattice.2024",
              author: [{ given: "M.", family: "Sato" }],
              "published-online": { "date-parts": [[2024, 1, 10]] },
              "is-referenced-by-count": 12,
            }],
          },
        })),
      };
    },
  });
  assert.equal(rankedRes.candidates[0].title, "Lattice Thermal Drift in Cryogenic Mirrors");
});

// ---------------------------------------------------------------------------
// 4. Planner relevance ordering, COVERAGE_HINTS, retroactive ref recovery, and strict gates
// ---------------------------------------------------------------------------

test("agent planner surfaces exact-title matches, coverage hints, retroactive ref passages, and avoids premature-finish prompt rule while keeping gates strict", async () => {
  const input = {
    kind: "claim" as const,
    text: "What value did Lattice Thermal Drift in Cryogenic Mirrors report and did the reanalysis reuse the same session?",
  };
  const plan = proposeResearchPlan(input, {
    limits: { maxDocuments: 4, maxSearchRequests: 4, maxModelCalls: 10, deadlineSeconds: 180 },
  });
  const approval = approveResearchPlan(plan);

  const origHtml = `<html><head><title>Lattice Thermal Drift in Cryogenic Mirrors</title></head><body>
    <h1>Methods</h1>
    <p>We measured thermal drift on bench B2 under Campaign CRYO-44 on 2024-02-18 (Sato et al. 2024, 10.5555/lattice.2024).</p>
    <h1>Results</h1>
    <p>Our measurements yield a drift of 12.4 ± 0.3 nm/K with detection significance of 4.1 sigma.</p>
  </body></html>`;
  const reanHtml = `<html><head><title>Follow-up Analysis of Mirror Drift</title></head><body>
    <h1>Methods</h1>
    <p>We reanalyzed the data from [S24] using an alternative thermal filter and examined the same cryogenic bench.</p>
    <h1>References</h1>
    <p>[S24] Sato et al. 2024, Lattice Thermal Drift in Cryogenic Mirrors, 10.5555/lattice.2024.</p>
  </body></html>`;

  const plannerPrompts: string[] = [];
  let t05PromptSeen = "";
  let step = 0;
  const blank = {
    action: "search", reason: "", query: "", purpose: "", candidateId: "", sourceId: "",
    leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "", quote: "",
    startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
  };

  const codex: CodexClient = {
    model: "mock-followup",
    async callStructured(req) {
      if (req.prompt.includes("Extract compact T05 structured evidence JSON")) {
        t05PromptSeen = req.prompt;
        return {
          value: { claims: [], primaryProvenance: [], observations: [], claimLinks: [], answerClauses: [], unknowns: ["Unresolved overlap remains unknown."] } as never,
          meta: { model: "mock", promptVersion: "v", promptSha256: "e", promptChars: req.prompt.length, outputChars: 50, elapsedMs: 5, attempts: 1, retries: 0 },
        };
      }
      plannerPrompts.push(req.prompt);
      step += 1;
      if (step === 1) {
        return { value: { ...blank, action: "search", query: "Lattice Thermal Drift in Cryogenic Mirrors", purpose: "primary", reason: "Search" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 2) {
        // Open Follow-up first so retroactive ref recovery runs when Original is opened next.
        const m = /\{"id":"(cand:[^"]+)","title":"Follow-up Analysis/.exec(req.prompt);
        assert.ok(m, "Expected Follow-up candidate in prompt");
        return { value: { ...blank, action: "open", candidateId: m[1], reason: "Open follow-up" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 3) {
        const m = /\{"id":"(cand:[^"]+)","title":"Lattice Thermal Drift/.exec(req.prompt);
        assert.ok(m, "Expected exact-title candidate in prompt");
        return { value: { ...blank, action: "open", candidateId: m[1], reason: "Open original" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      if (step === 4) {
        return { value: { ...blank, action: "seek_challenge", query: "cryogenic mirror drift critique", purpose: "challenge", reason: "Challenge" } as never, meta: { model: "m", promptVersion: "v", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
      }
      return { value: { ...blank, action: "finish", reason: "Finish with gaps noted", answer: "Partial", citations: [], gaps: ["Overlap remains unresolved."] } as never, meta: { model: "m", promptVersion: "v", promptSha256: "5", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 } };
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    limits: { maxDocuments: 4, maxSearchRequests: 4, maxModelCalls: 10, deadlineSeconds: 180 },
    providers: ["openalex", "crossref"],
    apiFetcher: async (url) => {
      if (url.includes("openalex.org")) {
        return {
          url,
          mime: "application/json",
          bytes: enc.encode(JSON.stringify({
            results: [
              {
                id: "https://openalex.org/W-unrel",
                title: "Unrelated Optical Cavity Survey",
                doi: "https://doi.org/10.48550/arxiv.2502.00001",
                publication_date: "2025-02-01",
                best_oa_location: { pdf_url: "https://arxiv.org/pdf/2502.00001" },
                authorships: [{ author: { display_name: "A. Roy" } }],
              },
              {
                id: "https://openalex.org/W-follow",
                title: "Follow-up Analysis of Mirror Drift",
                doi: "https://doi.org/10.5555/followup.2025",
                publication_date: "2025-03-01",
                best_oa_location: { pdf_url: "https://arxiv.org/pdf/2503.00002" },
                authorships: [{ author: { display_name: "B. Park" } }],
              },
            ],
          })),
        };
      }
      return {
        url,
        mime: "application/json",
        bytes: enc.encode(JSON.stringify({
          message: {
            items: [{
              DOI: "10.5555/lattice.2024",
              title: ["Lattice Thermal Drift in Cryogenic Mirrors"],
              URL: "https://doi.org/10.5555/lattice.2024",
              author: [{ given: "M.", family: "Sato" }],
              "published-online": { "date-parts": [[2024, 2, 18]] },
            }],
          },
        })),
      };
    },
    sourceFetcher: async (url) => {
      if (url.includes("lattice.2024")) {
        return { url, mime: "text/html", bytes: enc.encode(origHtml) };
      }
      if (url.includes("2503.00002")) {
        return { url, mime: "text/html", bytes: enc.encode(reanHtml) };
      }
      throw new Error(`Unexpected source URL: ${url}`);
    },
    codexClient: codex,
    telemetryFactory: async () => ({
      traceId: "33333333333333333333333333333333",
      span() {},
      async finish() {
        return { status: "sent", traceId: "33333333333333333333333333333333", events: [] };
      },
    }),
  });

  // 1) Old premature-finish directive is gone and COVERAGE_HINTS is surfaced.
  assert.ok(plannerPrompts[1].includes("COVERAGE_HINTS:"));
  assert.equal(plannerPrompts[1].includes("Once you have opened 2 distinct papers and run seek_challenge, go straight to finish"), false);
  assert.ok(plannerPrompts[1].includes('"exactTitleMatch":true'));
  assert.ok(plannerPrompts[1].includes('"unopenedExactMatchIds":["cand:'));

  // 2) Exact-title Crossref candidate appears BEFORE unrelated OA PDF in CANDIDATES block.
  const exactIdx = plannerPrompts[1].indexOf("Lattice Thermal Drift in Cryogenic Mirrors");
  const unrelIdx = plannerPrompts[1].indexOf("Unrelated Optical Cavity Survey");
  assert.ok(exactIdx > 0 && unrelIdx > exactIdx);

  // 3) Retroactive cross-source reference mapping passage from Follow-up appears in T05 prompt with passageHints.
  assert.ok(t05PromptSeen.includes("[S24] Sato et al. 2024"));
  assert.ok(t05PromptSeen.includes('"reference"'));
  assert.ok(t05PromptSeen.includes('"quantitative"'));
  assert.ok(t05PromptSeen.includes('"event"'));

  // 4) Strict gates remain blocked when gaps/missing citations remain (never converts unresolved gaps into success).
  assert.equal(res.run.status, "partial");
  assert.equal(res.gate.status, "blocked");
  assert.equal(res.t05Gate?.status, "blocked");
  assert.ok(res.gate.blockers.includes("run_incomplete"));
});
