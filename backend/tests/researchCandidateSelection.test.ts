import assert from "node:assert/strict";
import test from "node:test";
import {
  approveResearchPlan,
  executeResearchRun,
  proposeResearchPlan,
} from "../src/research.ts";
import type { CodexClient } from "../src/codex.ts";
import { FetchSourceError } from "../src/fetchSource.ts";

const enc = new TextEncoder();
const originalTitle = "Modular Language Systems Benchmark";
const diverseTitle = "A Related Modular Language Systems Benchmark Evaluation";

function candidatesFromPrompt(prompt: string): Array<{ id: string; title: string; openState: string; hasPdf: boolean }> {
  const block = /<<<UNTRUSTED_CANDIDATES_START>>>\n(.*?)\n<<<UNTRUSTED_CANDIDATES_END>>>/s.exec(prompt)?.[1];
  assert.ok(block, "candidate block is present");
  return JSON.parse(block) as Array<{ id: string; title: string; openState: string; hasPdf: boolean }>;
}

test("after one failed same-title DOI-only lead, planner sees a relevant distinct paper before remaining DOI leads", async () => {
  const input = { kind: "claim" as const, text: `${originalTitle} results` };
  const plan = proposeResearchPlan(input, {
    limits: { maxDocuments: 4, maxSearchRequests: 3, maxModelCalls: 8, deadlineSeconds: 90 },
  });
  const approval = approveResearchPlan(plan);
  const plannerPrompts: string[] = [];
  let extractionPrompt = "";
  const blank = {
    action: "search", reason: "", query: "", purpose: "", candidateId: "", sourceId: "",
    leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "", quote: "",
    startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
  };
  let plannerStep = 0;
  let openedDoiId = "";
  const codex: CodexClient = {
    model: "candidate-selection-test",
    async callStructured(req) {
      if (req.prompt.includes("Extract compact T05 structured evidence JSON")) {
        extractionPrompt = req.prompt;
        return {
          value: { claims: [], primaryProvenance: [], observations: [], claimLinks: [], answerClauses: [], unknowns: ["No contiguous passage supports a normalized proposition."] } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "extract", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      plannerPrompts.push(req.prompt);
      plannerStep += 1;
      const entries = plannerStep > 1 ? candidatesFromPrompt(req.prompt) : [];
      if (plannerStep === 1) {
        return {
          value: { ...blank, action: "search", query: input.text, purpose: "primary", reason: "Find primary and related papers." } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "1", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (plannerStep === 2) {
        const original = entries.find((c) => c.title === originalTitle && c.hasPdf);
        assert.ok(original, "full-text exact-title candidate is available");
        return {
          value: { ...blank, action: "open", candidateId: original.id, reason: "Open the accessible full-text candidate." } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "2", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (plannerStep === 3) {
        const doiLead = entries.find((c) => c.title === originalTitle && !c.hasPdf && c.openState === "unopened");
        assert.ok(doiLead, "one same-title DOI-only lead remains eligible");
        openedDoiId = doiLead.id;
        return {
          value: { ...blank, action: "open", candidateId: doiLead.id, reason: "Try one distinct DOI-only lead." } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "3", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (plannerStep === 4) {
        const diverse = entries.find((c) => c.title === diverseTitle);
        const remainingDoi = entries.filter((c) => c.title === originalTitle && !c.hasPdf && c.id !== openedDoiId);
        assert.ok(diverse, "a distinct relevant candidate remains visible");
        assert.equal(diverse.openState, "unopened");
        assert.ok(remainingDoi.length > 0);
        assert.ok(entries.indexOf(diverse) < entries.indexOf(remainingDoi[0]), "distinct candidate sorts before same-title DOI-only leads");
        assert.ok(remainingDoi.every((c) => c.openState === "unopened_lower_priority_same_title_doi_only"));
        return {
          value: { ...blank, action: "open", candidateId: diverse.id, reason: "Check the distinct relevant paper before another same-title DOI-only record." } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "4", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (plannerStep === 5) {
        return {
          value: { ...blank, action: "seek_challenge", query: "related benchmark correction or reanalysis", purpose: "challenge", reason: "Look for corrections and competing interpretations." } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "5", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      return {
        value: { ...blank, action: "finish", reason: "Report the remaining evidence and gaps." } as never,
        meta: { model: "mock", promptVersion: "test", promptSha256: "6", promptChars: 1, outputChars: 1, elapsedMs: 1, attempts: 1, retries: 0 },
      };
    },
  };

  const doiWork = (doi: string) => ({
    DOI: doi,
    title: [originalTitle],
    URL: `https://doi.org/${doi}`,
    type: "journal-article",
  });

  const result = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: true,
    limits: { maxDocuments: 4, maxSearchRequests: 3, maxModelCalls: 8, deadlineSeconds: 90 },
    providers: ["openalex", "crossref"],
    apiFetcher: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.openalex.org" && parsed.pathname === "/works") {
        return { url, mime: "application/json", bytes: enc.encode(JSON.stringify({ results: [{
          title: originalTitle,
          doi: "https://doi.org/10.5555/original.2025",
          publication_date: "2025-01-01",
          best_oa_location: { pdf_url: "https://arxiv.org/pdf/2501.12345" },
          authorships: [],
        }] })) };
      }
      if (parsed.hostname === "api.crossref.org" && parsed.pathname === "/works") {
        return { url, mime: "application/json", bytes: enc.encode(JSON.stringify({ message: { items: [
          doiWork("10.65215/a1111111"),
          doiWork("10.65215/b2222222"),
          doiWork("10.65215/c3333333"),
          {
            DOI: "10.5555/diverse.2025",
            title: [diverseTitle],
            URL: "https://papers.example/diverse.pdf",
            link: [{ "content-type": "application/pdf", URL: "https://papers.example/diverse.pdf" }],
            type: "journal-article",
          },
        ] } })) };
      }
      if (parsed.hostname === "export.arxiv.org") {
        return { url, mime: "application/atom+xml", bytes: enc.encode("<feed xmlns=\"http://www.w3.org/2005/Atom\"></feed>") };
      }
      return { url, mime: "application/json", bytes: enc.encode(JSON.stringify({ results: [] })) };
    },
    sourceFetcher: async (url) => {
      if (url.includes("10.65215/")) throw new FetchSourceError("HTTP_STATUS", "DOI-only landing is unavailable.");
      return { url, mime: "text/html", bytes: enc.encode(`<html><head><title>${url.includes("diverse") ? diverseTitle : originalTitle}</title></head><body><h1>Results</h1><p>We report a benchmark result of 28.4 points for the modular language system.</p></body></html>`) };
    },
    codexClient: codex,
    telemetryFactory: async () => ({
      traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      span() {},
      async finish() { return { status: "sent", traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", events: [] }; },
    }),
  });

  assert.ok(plannerPrompts[3]?.includes("prefer an unopened relevant accessible candidate with a different title"));
  assert.ok(plannerPrompts[3]?.includes("never infer same-work identity or merge sources from title equality"));
  assert.ok(extractionPrompt.includes("copy a contiguous verbatim span"));
  assert.ok(extractionPrompt.includes("Do NOT move a leading scope/date/population phrase"));
  assert.ok(extractionPrompt.includes("keep the claim unresolved instead of rewriting the passage order"));
  assert.equal(result.actions.filter((a) => a.action === "open" && a.status === "failed").length, 1);
  assert.equal(result.gaps.filter((g) => g.kind === "unavailable_source").length, 1);
  assert.ok(result.candidates.some((c) => c.doi === "10.65215/b2222222"));
  assert.ok(result.candidates.some((c) => c.doi === "10.65215/c3333333"));
  assert.equal(result.run.status, "partial");
});
