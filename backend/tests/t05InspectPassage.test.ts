import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { CodexClient } from "../src/codex.ts";
import { CodexRunnerError } from "../src/codex.ts";
import { FetchSourceError } from "../src/fetchSource.ts";
import {
  approveResearchPlan,
  executeResearchRun,
  proposeResearchPlan,
} from "../src/research.ts";

const enc = new TextEncoder();

const BLANK_ACTION = {
  action: "finish" as const,
  reason: "",
  query: "",
  purpose: "" as const,
  candidateId: "",
  sourceId: "",
  leadKind: "" as const,
  leadValue: "",
  locatorKind: "" as const,
  pageOrHeading: "",
  quote: "",
  startMs: 0,
  endMs: 0,
  targetClaim: "",
  answer: "",
  citations: [] as Array<{ passageId: string; quote: string; role: "support" | "challenge" | "context" | "attribution" }>,
  gaps: [] as string[],
};

function makeMeta(seq: number) {
  return {
    model: "mock-inspect",
    promptVersion: "v1",
    promptSha256: `sha256:inspect-${seq}`,
    promptChars: 100,
    outputChars: 40,
    elapsedMs: 1,
    attempts: 1,
    retries: 0,
  };
}

function makeTelemetry(runId: string) {
  return {
    traceId: `trace:${runId}`,
    span() {},
    async finish() {
      return {
        status: "sent" as const,
        traceId: `trace:${runId}`,
        events: [],
      };
    },
  };
}

async function buildMultiPagePdfWithTable(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Synthetic Sequence Benchmark Study");
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const drawLines = (page: ReturnType<typeof doc.addPage>, lines: string[], yStart = 730) => {
    let y = yStart;
    for (const line of lines) {
      page.drawText(line, { x: 50, y, size: 11, font });
      y -= 20;
    }
  };

  // Page 1: Abstract / background (many filler sentences so later pages may be omitted from initial top-K)
  const p1 = doc.addPage([612, 792]);
  drawLines(p1, [
    "Abstract",
    "We study sequence model evaluation across standardized translation benchmarks.",
    "Careful comparison of training budgets and tokenization choices is required across runs.",
    "Background notes review historical architecture families and hardware constraints.",
    "1",
  ]);

  // Page 2: Methods
  const p2 = doc.addPage([612, 792]);
  drawLines(p2, [
    "2. Methods",
    "We trained each configuration six times on corpus BENCH-2024 using 8 accelerators.",
    "All evaluation scores use case-sensitive tokenization with identical compound splitting.",
    "We recorded checkpoint averaging settings and beam width 5 across every experimental run.",
    "2",
  ]);

  // Page 3: Unextracted results page with labeled numerical table context
  const p3 = doc.addPage([612, 792]);
  drawLines(p3, [
    "3. Results",
    "Table 4: Comparison on WMT 2014 En-De test set (case-sensitive BLEU scores).",
    "Baseline-Base 27.3 | Baseline-Big 28.4 | Evolved-Model 29.8 (mean across 6 runs, +1.4 BLEU).",
    "In our single-decoding setup, the evolved architecture achieved a BLEU score of 29.8.",
    "3",
  ]);

  return doc.save();
}

function makeOpenAlexPayload(items: Array<{
  id: string;
  title: string;
  doi?: string;
  pdfUrl?: string;
  year?: number;
}>) {
  return {
    results: items.map((item) => ({
      id: `https://openalex.org/${item.id}`,
      title: item.title,
      publication_year: item.year ?? 2024,
      publication_date: `${item.year ?? 2024}-05-01`,
      doi: item.doi ? `https://doi.org/${item.doi}` : null,
      type: "article",
      authorships: [{ author: { display_name: "A. Researcher" } }],
      primary_location: {
        landing_page_url: item.doi ? `https://doi.org/${item.doi}` : item.pdfUrl ?? null,
        pdf_url: item.pdfUrl ?? null,
        source: { display_name: "Synthetic Journal" },
      },
      locations: [],
      open_access: { oa_url: item.pdfUrl ?? null },
      abstract_inverted_index: {
        Synthetic: [0],
        benchmark: [1],
        evaluation: [2],
      },
      cited_by_count: 10,
      referenced_works_count: 5,
    })),
  };
}

function makeCrossrefPayload(items: Array<{
  title: string;
  doi: string;
  year?: number;
}>) {
  return {
    message: {
      items: items.map((item) => ({
        title: [item.title],
        DOI: item.doi,
        type: "journal-article",
        URL: `https://doi.org/${item.doi}`,
        author: [{ given: "B.", family: "Reviewer" }],
        issued: { "date-parts": [[item.year ?? 2025, 4, 1]] },
        "is-referenced-by-count": 4,
        "references-count": 12,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Quote-less PDF inspection returns bounded real page text (incl. table
//    context) with NO fabricated anchor, surfaces it on next turn, skips
//    duplicate quote-less call, and retains strict quote replay on finish.
// ---------------------------------------------------------------------------

test("quote-less PDF inspect_passage returns real unanchored table context, avoids duplicate retry, and retains strict citation replay", async () => {
  const pdfBytes = await buildMultiPagePdfWithTable();
  const input = {
    kind: "claim" as const,
    text: "What BLEU score did the baseline and evolved models report in Table 4?",
  };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);

  let step = 0;
  let capturedNextPrompt = "";
  let inspectedPassageIds: string[] = [];
  let sourceId = "";

  const codex: CodexClient = {
    model: "mock-inspect",
    async callStructured(req) {
      step += 1;
      if (step === 1) {
        return {
          value: { ...BLANK_ACTION, action: "search", query: "sequence benchmark BLEU Table 4", purpose: "primary", reason: "Search" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 2) {
        const candMatch = /"id":"(cand:[^"]+)"/.exec(req.prompt);
        assert.ok(candMatch);
        return {
          value: { ...BLANK_ACTION, action: "open", candidateId: candMatch[1], reason: "Open PDF" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 3) {
        const srcMatch = /"sourceId":"(src:[^"]+)"/.exec(req.prompt);
        assert.ok(srcMatch);
        sourceId = srcMatch[1];
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "3",
            quote: "",
            reason: "Inspect page 3 for Table 4 numerical results",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 4) {
        capturedNextPrompt = req.prompt;
        // Repeat identical quote-less inspection on page 3 — should be skipped without failure or gap.
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "3",
            quote: "",
            reason: "Accidental duplicate page 3 inspect",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 5) {
        // Out-of-range page with empty quote fails cleanly once.
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "99",
            quote: "",
            reason: "Check nonexistent page 99",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 6) {
        // Identical failed retry on page 99 must be skipped (no second gap).
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "99",
            quote: "",
            reason: "Retry nonexistent page 99",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 7) {
        // Non-empty bogus quote must still be strictly rejected.
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "3",
            quote: "Fabricated BLEU score of 99.9 that does not exist on page 3",
            reason: "Attempt strict anchor with bogus quote",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 8) {
        // Identical bogus-quote retry must be skipped (no second gap).
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "pdf",
            pageOrHeading: "3",
            quote: "Fabricated BLEU score of 99.9 that does not exist on page 3",
            reason: "Retry same bogus quote",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 9) {
        return {
          value: {
            ...BLANK_ACTION,
            action: "seek_challenge",
            query: "sequence benchmark critique tokenization",
            reason: "Seek challenge",
          } as never,
          meta: makeMeta(step),
        };
      }
      // Step 10: cite real verbatim table context discovered on page 3
      const passagesBlock = capturedNextPrompt.split("<<<UNTRUSTED_PASSAGES_START>>>")[1]?.split("<<<UNTRUSTED_PASSAGES_END>>>")[0] ?? "";
      const pidMatch = /"passageId":"(psg:[^"]+)","sourceId":"src:[^"]+","locatorKind":"pdf","page":3[^}]*Table 4/.exec(passagesBlock);
      assert.ok(pidMatch, "Expected page 3 Table 4 passage to appear in next planner prompt");
      inspectedPassageIds = [pidMatch[1]];
      return {
        value: {
          ...BLANK_ACTION,
          action: "finish",
          answer: "Table 4 reports Baseline-Big 28.4 and Evolved-Model 29.8 BLEU.",
          citations: [
            {
              passageId: inspectedPassageIds[0],
              quote: "Table 4: Comparison on WMT 2014 En-De test set (case-sensitive BLEU scores).",
              role: "support",
            },
          ],
          gaps: [],
          reason: "Finish with strict verified citation from inspected page 3",
        } as never,
        meta: makeMeta(step),
      };
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: false,
    limits: { maxModelCalls: 12, maxDocuments: 4, maxSearchRequests: 4, deadlineSeconds: 60 },
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(
        JSON.stringify(
          makeOpenAlexPayload([
            {
              id: "W1001",
              title: "Synthetic Sequence Benchmark Study",
              pdfUrl: "https://arxiv.org/pdf/2401.00001v1",
            },
          ]),
        ),
      ),
    }),
    sourceFetcher: async (url) => ({
      url,
      mime: "application/pdf",
      bytes: pdfBytes,
    }),
    codexClient: codex,
    telemetryFactory: makeTelemetry,
  });

  // Page 3 quote-less inspection succeeded with real table context and NO anchor emitted by inspect_passage
  const inspectActions = res.actions.filter((a) => a.action === "inspect_passage");
  assert.equal(inspectActions.length, 6);
  assert.equal(inspectActions[0].status, "completed");
  assert.ok(inspectActions[0].resultCount >= 1 && inspectActions[0].resultCount <= 6);
  assert.ok(inspectActions[0].reason.includes("unanchored candidate passage(s)"));
  assert.ok(inspectActions[0].referencedIds.every((id) => id.startsWith("psg:")));
  // Duplicate quote-less page 3 inspection skipped
  assert.equal(inspectActions[1].status, "skipped");
  // Out-of-range page 99 failed once, skipped on retry
  assert.equal(inspectActions[2].status, "failed");
  assert.equal(inspectActions[2].errorCode, "INVALID_LOCATOR");
  assert.equal(inspectActions[3].status, "skipped");
  // Bogus non-empty quote failed once, skipped on retry
  assert.equal(inspectActions[4].status, "failed");
  assert.equal(inspectActions[4].errorCode, "INVALID_LOCATOR");
  assert.equal(inspectActions[5].status, "skipped");

  // Exactly 2 unverified_anchor gaps (one for page 99, one for bogus quote) — no duplicate gaps!
  const anchorGaps = res.gaps.filter((g) => g.kind === "unverified_anchor");
  assert.equal(anchorGaps.length, 2);

  // Next planner prompt saw the real Table 4 numerical passage from page 3
  assert.ok(capturedNextPrompt.includes("Table 4: Comparison on WMT 2014 En-De test set"));
  assert.ok(capturedNextPrompt.includes("29.8"));

  // Quote-less inspection did NOT fabricate any Anchor or emit PASSAGE_VERIFIED
  const inspectSpans = res.redactedTrace.spans.filter((s) => s.action === "inspect_passage");
  assert.equal(inspectSpans[0].status, "ok");
  assert.equal(inspectSpans[0].reasonCode, undefined);
  assert.equal(res.verifiedAnchors.length, 1); // Only the strict finish citation anchor!
  assert.equal(res.verifiedCitations.length, 1);
  assert.equal(res.verifiedCitations[0].replayVerified, true);
  assert.equal(res.verifiedCitations[0].anchor.locator.kind, "pdf");
  if (res.verifiedCitations[0].anchor.locator.kind === "pdf") {
    assert.equal(res.verifiedCitations[0].anchor.locator.page, 3);
  }
});

// ---------------------------------------------------------------------------
// 2. Quote-less HTML section inspection uses real section heading, rejects
//    nonexistent heading cleanly, and skips identical failed retries.
// ---------------------------------------------------------------------------

test("quote-less HTML inspect_passage returns real unanchored section passages and skips repeated invalid heading", async () => {
  const html = `<!doctype html>
<html><head><title>Synthetic HTML Study</title></head><body>
  <h1>Abstract</h1>
  <p>We evaluate model accuracy across two independent datasets under controlled budgets.</p>
  <h1>Results Table</h1>
  <p>Table 2 summarizes accuracy scores across baseline and revised configurations.</p>
  <p>Revised model achieved 91.4% accuracy on dataset D1 compared to 87.2% for the baseline.</p>
</body></html>`;

  const input = { kind: "claim" as const, text: "What accuracy did the revised model report in Table 2?" };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  let step = 0;
  let nextPromptAfterInspect = "";
  let sourceId = "";

  const codex: CodexClient = {
    model: "mock-html-inspect",
    async callStructured(req) {
      step += 1;
      if (step === 1) {
        return {
          value: { ...BLANK_ACTION, action: "search", query: "synthetic html study table 2", purpose: "primary", reason: "Search" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 2) {
        const candMatch = /"id":"(cand:[^"]+)"/.exec(req.prompt);
        assert.ok(candMatch);
        return {
          value: { ...BLANK_ACTION, action: "open", candidateId: candMatch[1], reason: "Open HTML" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 3) {
        const srcMatch = /"sourceId":"(src:[^"]+)"/.exec(req.prompt);
        assert.ok(srcMatch);
        sourceId = srcMatch[1];
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "html",
            pageOrHeading: "results table",
            quote: "",
            reason: "Inspect Results Table section",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 4) {
        nextPromptAfterInspect = req.prompt;
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "html",
            pageOrHeading: "Missing Appendix",
            quote: "",
            reason: "Try nonexistent section",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 5) {
        return {
          value: {
            ...BLANK_ACTION,
            action: "inspect_passage",
            sourceId,
            locatorKind: "html",
            pageOrHeading: "Missing Appendix",
            quote: "",
            reason: "Retry nonexistent section",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 6) {
        return {
          value: { ...BLANK_ACTION, action: "seek_challenge", query: "synthetic html critique", reason: "Challenge" } as never,
          meta: makeMeta(step),
        };
      }
      return {
        value: { ...BLANK_ACTION, action: "finish", answer: "Done", citations: [], gaps: [], reason: "Finish without fabricated anchor" } as never,
        meta: makeMeta(step),
      };
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: false,
    limits: { maxModelCalls: 10, maxDocuments: 4, maxSearchRequests: 4, deadlineSeconds: 60 },
    providers: ["openalex"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(
        JSON.stringify(
          makeOpenAlexPayload([
            {
              id: "W2001",
              title: "Synthetic HTML Study",
              pdfUrl: "https://example.org/study.html",
            },
          ]),
        ),
      ),
    }),
    sourceFetcher: async (url) => ({
      url,
      mime: "text/html",
      bytes: enc.encode(html),
    }),
    codexClient: codex,
    telemetryFactory: makeTelemetry,
  });

  const inspectActions = res.actions.filter((a) => a.action === "inspect_passage");
  assert.equal(inspectActions.length, 3);
  assert.equal(inspectActions[0].status, "completed");
  assert.ok(inspectActions[0].reason.includes('HTML section "Results Table"'));
  assert.equal(inspectActions[1].status, "failed");
  assert.equal(inspectActions[1].errorCode, "INVALID_LOCATOR");
  assert.ok(inspectActions[1].reason.includes("Available headings:"));
  assert.equal(inspectActions[2].status, "skipped");
  assert.equal(res.gaps.filter((g) => g.kind === "unverified_anchor").length, 1);
  // No anchor fabricated by quote-less inspection
  assert.equal(res.verifiedAnchors.length, 0);
  // Exact real heading & numbers surfaced in next planner turn
  assert.ok(nextPromptAfterInspect.includes('"heading":"Results Table"'));
  assert.ok(nextPromptAfterInspect.includes("91.4%"));
});

// ---------------------------------------------------------------------------
// 3. Inaccessible DOI preserves explicit unavailable_source gap
// ---------------------------------------------------------------------------

test("inaccessible DOI candidate preserves explicit FETCH_FAILED action and unavailable_source gap", async () => {
  const input = { kind: "claim" as const, text: "Check DOI 10.65215/r5bs2d54 benchmark result." };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  let step = 0;

  const codex: CodexClient = {
    model: "mock-doi",
    async callStructured(req) {
      step += 1;
      if (step === 1) {
        return {
          value: { ...BLANK_ACTION, action: "search", query: "10.65215/r5bs2d54", purpose: "primary", reason: "Search DOI" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 2) {
        const candMatch = /"id":"(cand:[^"]+)"/.exec(req.prompt);
        assert.ok(candMatch);
        return {
          value: { ...BLANK_ACTION, action: "open", candidateId: candMatch[1], reason: "Attempt DOI open" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 3) {
        return {
          value: { ...BLANK_ACTION, action: "seek_challenge", query: "benchmark critique", reason: "Challenge" } as never,
          meta: makeMeta(step),
        };
      }
      return {
        value: { ...BLANK_ACTION, action: "finish", answer: "", citations: [], gaps: ["DOI inaccessible"], reason: "Finish" } as never,
        meta: makeMeta(step),
      };
    },
  };

  const res = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: false,
    providers: ["crossref"],
    apiFetcher: async (url) => ({
      url,
      mime: "application/json",
      bytes: enc.encode(
        JSON.stringify(
          makeCrossrefPayload([
            {
              title: "Inaccessible DOI Preprint",
              doi: "10.65215/r5bs2d54",
            },
          ]),
        ),
      ),
    }),
    sourceFetcher: async () => {
      throw new Error("HTTP_403_FORBIDDEN");
    },
    codexClient: codex,
    telemetryFactory: makeTelemetry,
  });

  const openAction = res.actions.find((a) => a.action === "open");
  assert.ok(openAction);
  assert.equal(openAction.status, "failed");
  assert.equal(openAction.errorCode, "FETCH_FAILED");
  assert.ok(
    res.gaps.some(
      (g) => g.kind === "unavailable_source" && g.description.includes("10.65215/r5bs2d54"),
    ),
    "Expected explicit unavailable_source gap for inaccessible DOI",
  );
  assert.equal(res.gate.status, "blocked");
});

// ---------------------------------------------------------------------------
// 4. Challenge blocker attribution: partial (with 2 leads) ->
//    challenge_query_partial (still blocked), true failure ->
//    challenge_query_failed, planner timeout after completed challenge ->
//    no challenge blocker.
// ---------------------------------------------------------------------------

async function runChallengeScenario(
  scenario: "partial_with_leads" | "all_failed" | "completed_then_timeout",
) {
  const pdfBytes = await buildMultiPagePdfWithTable();
  const input = { kind: "claim" as const, text: "Evaluate synthetic sequence benchmark claim." };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  let step = 0;

  const codex: CodexClient = {
    model: "mock-challenge",
    async callStructured(req) {
      step += 1;
      if (step === 1) {
        return {
          value: { ...BLANK_ACTION, action: "search", query: "synthetic sequence benchmark", purpose: "primary", reason: "Primary search" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 2) {
        const candMatch = /"id":"(cand:[^"]+)"/.exec(req.prompt);
        assert.ok(candMatch);
        return {
          value: { ...BLANK_ACTION, action: "open", candidateId: candMatch[1], reason: "Open PDF" } as never,
          meta: makeMeta(step),
        };
      }
      if (step === 3) {
        return {
          value: {
            ...BLANK_ACTION,
            action: "seek_challenge",
            query: "synthetic sequence challenge critique",
            reason: "Seek challenge",
          } as never,
          meta: makeMeta(step),
        };
      }
      if (scenario === "completed_then_timeout" && step === 4) {
        throw new CodexRunnerError("CODEX_TIMEOUT", "Codex call exceeded timeout of 24999ms.");
      }
      if (step === 4) {
        const psgMatch = /"passageId":"(psg:[^"]+)"/.exec(req.prompt);
        assert.ok(psgMatch);
        return {
          value: {
            ...BLANK_ACTION,
            action: "finish",
            answer: "Draft",
            citations: [
              {
                passageId: psgMatch[1],
                quote: "We trained each configuration six times on corpus BENCH-2024 using 8 accelerators.",
                role: "support",
              },
            ],
            gaps: [],
            reason: "Finish",
          } as never,
          meta: makeMeta(step),
        };
      }
      throw new CodexRunnerError("CODEX_TIMEOUT", "Skip T05 extraction");
    },
  };

  return executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    limits: { maxModelCalls: 8, maxDocuments: 4, maxSearchRequests: 4, deadlineSeconds: 60 },
    providers: ["openalex", "crossref"],
    apiFetcher: async (url) => {
      const isChallenge = url.includes("critique");
      if (isChallenge) {
        if (scenario === "partial_with_leads") {
          if (url.includes("openalex.org")) {
            throw new FetchSourceError("HTTP_STATUS", "Source rate-limited (HTTP 429).", 429);
          }
          if (url.includes("crossref.org")) {
            return {
              url,
              mime: "application/json",
              bytes: enc.encode(
                JSON.stringify(
                  makeCrossrefPayload([
                    { title: "Independent Critique One", doi: "10.1000/critique.one" },
                    { title: "Independent Critique Two", doi: "10.1000/critique.two" },
                  ]),
                ),
              ),
            };
          }
        } else if (scenario === "all_failed") {
          throw new FetchSourceError("HTTP_STATUS", "Server error (HTTP 500).", 500);
        } else {
          if (url.includes("openalex.org")) {
            return {
              url,
              mime: "application/json",
              bytes: enc.encode(JSON.stringify(makeOpenAlexPayload([]))),
            };
          }
          return {
            url,
            mime: "application/json",
            bytes: enc.encode(
              JSON.stringify(
                makeCrossrefPayload([
                  { title: "Independent Critique Ok", doi: "10.1000/critique.ok" },
                ]),
              ),
            ),
          };
        }
      }
      if (url.includes("openalex.org")) {
        return {
          url,
          mime: "application/json",
          bytes: enc.encode(
            JSON.stringify(
              makeOpenAlexPayload([
                {
                  id: "W3001",
                  title: "Synthetic Sequence Benchmark Study",
                  pdfUrl: "https://arxiv.org/pdf/2401.00002v1",
                },
              ]),
            ),
          ),
        };
      }
      return {
        url,
        mime: "application/json",
        bytes: enc.encode(JSON.stringify(makeCrossrefPayload([]))),
      };
    },
    sourceFetcher: async (url) => ({
      url,
      mime: "application/pdf",
      bytes: pdfBytes,
    }),
    codexClient: codex,
    telemetryFactory: makeTelemetry,
  });
}

test("partial challenge search with 2 leads emits challenge_query_partial (not failed) while keeping gates blocked", async () => {
  const res = await runChallengeScenario("partial_with_leads");
  assert.equal(res.scores.challengeAttempted, true);
  assert.equal(res.scores.challengeResultCount, 2);
  assert.equal(res.gate.challengeQueryStatus, "partial");
  assert.equal(res.gate.status, "blocked");
  assert.ok(res.gate.blockers.includes("challenge_query_partial"));
  assert.equal(res.gate.blockers.includes("challenge_query_failed"), false);
  assert.equal(res.t05Gate?.status, "blocked");
  assert.ok(res.t05Gate?.blockers.includes("challenge_query_partial"));
  assert.equal(res.t05Gate?.blockers.includes("challenge_query_failed"), false);
});

test("failed challenge search continues to emit challenge_query_failed on both gates", async () => {
  const res = await runChallengeScenario("all_failed");
  assert.equal(res.scores.challengeAttempted, true);
  assert.equal(res.scores.challengeResultCount, 0);
  assert.equal(res.gate.challengeQueryStatus, "failed");
  assert.equal(res.gate.status, "blocked");
  assert.ok(res.gate.blockers.includes("challenge_query_failed"));
  assert.equal(res.t05Gate?.status, "blocked");
  assert.ok(res.t05Gate?.blockers.includes("challenge_query_failed"));
});

test("planner timeout after completed challenge search does not emit challenge blocker", async () => {
  const res = await runChallengeScenario("completed_then_timeout");
  assert.equal(res.gate.challengeQueryStatus, "completed");
  assert.equal(res.gate.status, "blocked");
  assert.ok(res.gate.blockers.includes("run_incomplete"));
  assert.equal(res.gate.blockers.includes("challenge_query_failed"), false);
  assert.equal(res.gate.blockers.includes("challenge_query_partial"), false);
  assert.equal(res.t05Gate?.blockers.includes("challenge_query_failed"), false);
  assert.equal(res.t05Gate?.blockers.includes("challenge_query_partial"), false);
});
