import assert from "node:assert/strict";
import test from "node:test";
import { FetchSourceError, type FetchSourceResult } from "../src/fetchSource.ts";
import { parseCrossrefWorks, searchAcademicSources, type ApiFetcher } from "../src/search.ts";

const enc = new TextEncoder();
const result = (url: string, mime: string, body: string): FetchSourceResult => ({
  url,
  mime,
  bytes: enc.encode(body),
});

test("academic providers run concurrently while preserving provider order and partial failures", async () => {
  const completed: string[] = [];
  const fetcher: ApiFetcher = async (url) => {
    const provider = url.includes("openalex") ? "openalex" : url.includes("arxiv") ? "arxiv" : "crossref";
    if (provider === "openalex") await new Promise((resolve) => setTimeout(resolve, 30));
    completed.push(provider);
    if (provider === "arxiv") throw new FetchSourceError("TIMEOUT", "provider timeout");
    return provider === "openalex"
      ? result(url, "application/json", '{"results":[]}')
      : result(url, "application/json", '{"message":{"items":[]}}');
  };

  const res = await searchAcademicSources("general research question", { fetcher });
  assert.deepEqual(completed, ["arxiv", "crossref", "openalex"]);
  assert.deepEqual(res.providers.map((p) => p.provider), ["openalex", "arxiv", "crossref"]);
  assert.equal(res.providers[1]?.errorCode, "TIMEOUT");
  assert.equal(res.partial, true);
});

test("parallel provider completion order does not change duplicate candidate metadata", async () => {
  const fetcher: ApiFetcher = async (url) => {
    if (url.includes("openalex")) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return result(url, "application/json", JSON.stringify({ results: [{
        title: "A stable exact title for duplicate provider results",
        doi: "https://doi.org/10.5555/stable.2026",
        publication_year: 2026,
        primary_location: { landing_page_url: "https://publisher.example/stable" },
      }] }));
    }
    return result(url, "application/json", JSON.stringify({ message: { items: [{
      title: ["A stable exact title for duplicate provider results"],
      DOI: "10.5555/stable.2026",
      URL: "https://crossref.example/stable",
    }] } }));
  };

  const res = await searchAcademicSources("stable exact title", {
    providers: ["openalex", "crossref"],
    fetcher,
  });
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0]?.provider, "openalex");
  assert.equal(res.candidates[0]?.htmlUrl, "https://publisher.example/stable");
});

test("arXiv falls back to its text search after an explicit ID endpoint fails and reports the failure", async () => {
  const calls: string[] = [];
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2401.99999v1</id><title>Lattice Thermal Drift in Cryogenic Mirrors</title><author><name>R. Example</name></author><summary>We measure thermal drift in cryogenic mirrors.</summary></entry></feed>`;
  const fetcher: ApiFetcher = async (url) => {
    calls.push(url);
    if (url.includes("id_list")) throw new FetchSourceError("TIMEOUT", "id lookup timed out");
    return result(url, "application/atom+xml", atom);
  };

  const res = await searchAcademicSources("Lattice Thermal Drift arXiv 2401.99999", {
    providers: ["arxiv"],
    fetcher,
  });
  assert.equal(calls.length, 2);
  assert.equal(res.candidates[0]?.arxivId, "2401.99999v1");
  assert.equal(res.providers[0]?.status, "ok");
  assert.equal(res.providers[0]?.errorCode, "TIMEOUT");
  assert.equal(res.partial, true);
});

test("Crossref parser retains multiple distinct PDF locations for later protected fetch attempts", () => {
  const candidate = parseCrossrefWorks(JSON.stringify({ message: { items: [{
    title: ["A paper with multiple open copies"],
    DOI: "10.5555/mirrors.2026",
    URL: "https://publisher.example/article/1",
    link: [
      { "content-type": "application/pdf", URL: "https://publisher.example/files/paper.pdf" },
      { "content-type": "application/pdf", URL: "https://repository.example/paper.pdf" },
    ],
  }] } }), "multiple open copies", "followup")[0];

  assert.ok(candidate);
  assert.equal(candidate.pdfUrl, "https://publisher.example/files/paper.pdf");
  assert.deepEqual(candidate.alternativeUrls, ["https://repository.example/paper.pdf"]);
});
