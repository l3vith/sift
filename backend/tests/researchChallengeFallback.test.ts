import assert from "node:assert/strict";
import test from "node:test";
import { approveResearchPlan, executeResearchRun, proposeResearchPlan } from "../src/research.ts";
import { CodexRunnerError, type CodexClient } from "../src/codex.ts";

const enc = new TextEncoder();
const paperHtml = `<!doctype html><html><head><title>Primary Study</title></head><body><h2>Results</h2><p>We measured a quantitative signal in the original observations.</p></body></html>`;

function openAlexResult(id: string, title: string) {
  return {
    id: `https://openalex.org/${id}`,
    doi: `https://doi.org/10.1000/${id.toLowerCase()}`,
    title,
    publication_date: "2025-04-17",
    cited_by_count: 2,
    referenced_works: [],
    best_oa_location: {
      pdf_url: `https://arxiv.org/pdf/${id}`,
      landing_page_url: `https://arxiv.org/abs/${id}`,
    },
    primary_location: { source: { display_name: "Example Journal" } },
    authorships: [{ author: { display_name: "A. Researcher" } }],
    abstract_inverted_index: { Results: [0], show: [1], a: [2], measured: [3], signal: [4] },
  };
}

async function runCase(mode: "timeout" | "early_finish") {
  const input = { kind: "claim" as const, text: "Did the study report a signal? Check later reanalyses." };
  const plan = proposeResearchPlan(input);
  const approval = approveResearchPlan(plan);
  let modelCalls = 0;
  let apiCalls = 0;
  const codex: CodexClient = {
    model: "mock-codex",
    async callStructured(req) {
      modelCalls += 1;
      const blank = {
        query: "",
        purpose: "",
        candidateId: "",
        sourceId: "",
        leadKind: "",
        leadValue: "",
        locatorKind: "",
        pageOrHeading: "",
        quote: "",
        startMs: 0,
        endMs: 0,
        targetClaim: "",
        answer: "",
        citations: [],
        gaps: [],
      };
      if (modelCalls === 1) {
        return {
          value: { ...blank, action: "search", query: "primary study signal", purpose: "primary", reason: "Find source" } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "sha256:1", promptChars: req.prompt.length, outputChars: 20, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (modelCalls === 2) {
        const id = /"id":"(cand:[^\"]+)"/.exec(req.prompt)?.[1];
        assert.ok(id, "open candidate is supplied from actual search output");
        return {
          value: { ...blank, action: "open", candidateId: id, reason: "Open primary source" } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "sha256:2", promptChars: req.prompt.length, outputChars: 20, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      if (modelCalls === 3 && mode === "timeout") {
        throw new CodexRunnerError("CODEX_TIMEOUT", "mock planner timeout");
      }
      if (modelCalls === 3) {
        return {
          value: { ...blank, action: "finish", answer: "No reviewed challenge result.", reason: "Finish early" } as never,
          meta: { model: "mock", promptVersion: "test", promptSha256: "sha256:3", promptChars: req.prompt.length, outputChars: 20, elapsedMs: 1, attempts: 1, retries: 0 },
        };
      }
      throw new CodexRunnerError("CODEX_TIMEOUT", "mock T05 provider unavailable");
    },
  };

  const result = await executeResearchRun({
    plan,
    approval,
    input,
    mode: "agent",
    persist: false,
    enableT05Analysis: mode === "timeout",
    limits: { maxModelCalls: 5, maxSearchRequests: 2, deadlineSeconds: 75 },
    providers: ["openalex"],
    codexClient: codex,
    apiFetcher: async (url) => {
      apiCalls += 1;
      const result = apiCalls === 1
        ? openAlexResult("WPRIMARY", "Primary Study")
        : openAlexResult("WCHALLENGE", "Independent Reanalysis");
      return { url, mime: "application/json", bytes: enc.encode(JSON.stringify({ results: [result] })) };
    },
    sourceFetcher: async (url) => ({ url, mime: "text/html", bytes: enc.encode(paperHtml) }),
  });

  assert.equal(apiCalls, 2, "primary and counterevidence providers both received a request");
  assert.equal(result.scores.searchRequests, 2);
  assert.equal(result.scores.challengeAttempted, true);
  assert.ok(result.actions.some((a) => a.action === "seek_challenge" && a.status === "completed" && a.resultCount === 1));
  assert.equal(result.gate.status, "blocked");
  assert.ok(result.gate.blockers.includes("run_incomplete") || result.gate.blockers.includes("no_emitted_citation"));
  assert.ok(result.gaps.some((g) => /uninspected lead/.test(g.description)));
  assert.equal(result.sources.length, 1, "challenge lead is not ingested as reviewed evidence");
  assert.equal(result.actions.filter((a) => a.action === "open").length, 1);
  assert.ok(modelCalls <= 5, "fallback search does not consume planner/T05 model-call budget");
  if (mode === "timeout") {
    assert.ok(result.actions.some((a) => a.action === "model_call" && a.errorCode === "CODEX_TIMEOUT"));
    assert.ok(result.gaps.some((g) => /Planner model call failed \(CODEX_TIMEOUT\)/.test(g.description)));
  }
  return result;
}

test("planner timeout triggers a bounded counterevidence search while preserving T05 reserve and timeout evidence", async () => {
  await runCase("timeout");
});

test("early finish triggers a counterevidence search and leaves returned leads unreviewed", async () => {
  const result = await runCase("early_finish");
  assert.equal(result.run.status, "partial");
});
