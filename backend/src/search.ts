import * as cheerio from "cheerio";
import {
  fetchSource,
  FetchSourceError,
  type FetchSourceOptions,
  type FetchSourceResult,
} from "./fetchSource.ts";
import { canonicalizeHttpUrl, normalizeMatchText, sha256String } from "./sources/normalize.ts";

export type AcademicProvider = "openalex" | "arxiv" | "crossref";

export type SearchProviderStatus = "ok" | "empty" | "failed" | "skipped";

export type SearchFailureCode =
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "ABORTED"
  | "HTTP_STATUS"
  | "NETWORK_ERROR"
  | "PARSE_ERROR"
  | "INVALID_URL"
  | "BODY_TOO_LARGE"
  | "POLICY_BLOCKED";

export interface SearchCandidate {
  id: string;
  provider: AcademicProvider;
  isLeadOnly: true;
  title: string;
  authors: string[];
  publishedAt: string | null;
  venueOrPublisher: string | null;
  doi: string | null;
  arxivId: string | null;
  url: string;
  pdfUrl: string | null;
  htmlUrl: string | null;
  /** Additional canonical publisher/repository alternatives discovered via approved APIs. */
  alternativeUrls?: string[];
  abstractSnippet: string | null;
  citedByCount: number | null;
  referencedWorksCount: number | null;
  /** Optional structured work type directly from provider metadata (e.g. OpenAlex `type`, Crossref `type`). Never used alone to certify primary original-study status. */
  workType?: string | null;
  discoveryQuery: string;
  discoveryPurpose: "primary" | "challenge" | "followup" | "reference";
  dedupeKey: string;
}

export interface SearchProviderOutcome {
  provider: AcademicProvider;
  status: SearchProviderStatus;
  query: string;
  resultCount: number;
  elapsedMs: number;
  errorCode?: SearchFailureCode;
  errorMessage?: string;
}

export interface AcademicSearchResult {
  query: string;
  normalizedQuery: string;
  purpose: "primary" | "challenge" | "followup";
  candidates: SearchCandidate[];
  providers: SearchProviderOutcome[];
  elapsedMs: number;
  partial: boolean;
}

export type ApiFetcher = (
  url: string,
  options?: FetchSourceOptions,
) => Promise<FetchSourceResult>;

export interface AcademicSearchOptions {
  maxResultsPerProvider?: number;
  maxTotalResults?: number;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  providers?: readonly AcademicProvider[];
  fetcher?: ApiFetcher;
  purpose?: "primary" | "challenge" | "followup";
}

const JSON_MIMES = ["application/json", "text/plain"] as const;
const XML_MIMES = ["application/atom+xml", "application/xml", "text/xml", "text/plain"] as const;

const DEFAULT_API_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB metadata limit
const DEFAULT_API_TIMEOUT_MS = 15_000;

export function normalizeQueryText(query: string): string {
  return normalizeMatchText(query)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDoi(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;:!?]+$/, "")
    .toLowerCase();
  if (!/^10\.\d{4,9}\/\S+$/.test(cleaned)) return null;
  return cleaned;
}

export function normalizeArxivId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf|html)\//i, "")
    .replace(/\.pdf$/i, "")
    .replace(/^arxiv:\s*/i, "")
    .trim();
  const match = /^(\d{4}\.\d{4,5})(v\d+)?$/i.exec(cleaned);
  if (!match) return null;
  return match[1] + (match[2] ? match[2].toLowerCase() : "");
}

function baseArxivId(arxivId: string | null): string | null {
  if (!arxivId) return null;
  return arxivId.replace(/v\d+$/i, "").toLowerCase();
}

function candidateId(dedupeKey: string): string {
  return `cand:${sha256String(dedupeKey).slice(0, 12)}`;
}

function makeDedupeKey(
  doi: string | null,
  arxivId: string | null,
  url: string,
): string {
  if (doi) return `doi:${doi}`;
  const base = baseArxivId(arxivId);
  if (base) return `arxiv:${base}`;
  return `url:${url}`;
}

function extractArxivIdFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!/(^|\.)arxiv\.org$/i.test(parsed.hostname)) return null;
    const path = parsed.pathname.replace(/^\/(?:abs|pdf|html)\//i, "").replace(/\.pdf$/i, "");
    return normalizeArxivId(path);
  } catch {
    return null;
  }
}

function mapFetchFailure(err: unknown): { code: SearchFailureCode; message: string } {
  if (err instanceof FetchSourceError) {
    switch (err.code) {
      case "RATE_LIMITED":
        return { code: "RATE_LIMITED", message: err.message };
      case "TIMEOUT":
        return { code: "TIMEOUT", message: err.message };
      case "ABORTED":
        return { code: "ABORTED", message: err.message };
      case "HTTP_STATUS":
        return { code: "HTTP_STATUS", message: err.message };
      case "BODY_TOO_LARGE":
        return { code: "BODY_TOO_LARGE", message: err.message };
      case "INVALID_URL":
      case "UNSUPPORTED_SCHEME":
      case "CREDENTIALS_FORBIDDEN":
      case "PORT_FORBIDDEN":
      case "HOST_FORBIDDEN":
      case "ADDRESS_FORBIDDEN":
        return { code: "POLICY_BLOCKED", message: err.message };
      default:
        return { code: "NETWORK_ERROR", message: err.message };
    }
  }
  return {
    code: "NETWORK_ERROR",
    message: err instanceof Error ? err.message.slice(0, 200) : "Unknown fetch failure",
  };
}

function reconstructAbstract(inverted: unknown): string | null {
  if (!inverted || typeof inverted !== "object" || Array.isArray(inverted)) return null;
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && Number.isInteger(pos) && pos >= 0 && pos < 5000) {
        pairs.push([pos, word]);
      }
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  const text = normalizeMatchText(pairs.map((p) => p[1]).join(" "));
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

function safeUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return canonicalizeHttpUrl(raw.trim());
}

function safeString(raw: unknown, maxLen = 400): string | null {
  if (typeof raw !== "string") return null;
  const norm = normalizeMatchText(raw);
  if (!norm) return null;
  return norm.length > maxLen ? `${norm.slice(0, maxLen - 3)}...` : norm;
}

export function normalizeTitleKey(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  return normalizeMatchText(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function firstAuthorSurname(authors: readonly string[]): string | null {
  for (const raw of authors) {
    const parts = normalizeTitleKey(raw).split(" ").filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return null;
}

function extractYearFromDate(publishedAt: string | null | undefined): number | null {
  if (!publishedAt) return null;
  const m = /\b((?:18|19|20)\d{2})\b/.exec(publishedAt);
  return m ? Number(m[1]) : null;
}

/**
 * Checks whether two candidate metadata records clearly identify the same work:
 * - Exact DOI match, OR
 * - Exact base arXiv ID match, OR
 * - Exact normalized title equality (length >= 20, non-conflicting DOIs, year delta <= 1), OR
 * - Exact subtitle-prefix match (shorter len >= 35, followed by ":" or "." in longer title)
 *   WITH shared author surname and non-conflicting DOIs.
 */
export function candidatesMatchSameWork(
  a: Pick<SearchCandidate, "doi" | "arxivId" | "title" | "authors" | "publishedAt">,
  b: Pick<SearchCandidate, "doi" | "arxivId" | "title" | "authors" | "publishedAt">,
): boolean {
  const doiA = normalizeDoi(a.doi);
  const doiB = normalizeDoi(b.doi);
  if (doiA && doiB) return doiA === doiB;

  const axA = baseArxivId(a.arxivId);
  const axB = baseArxivId(b.arxivId);
  if (axA && axB) return axA === axB;

  const titleA = normalizeTitleKey(a.title);
  const titleB = normalizeTitleKey(b.title);
  if (!titleA || !titleB) return false;

  const yA = extractYearFromDate(a.publishedAt);
  const yB = extractYearFromDate(b.publishedAt);
  if (yA !== null && yB !== null && Math.abs(yA - yB) > 1) return false;

  if (titleA.length >= 20 && titleA === titleB) return true;

  // Subtitle-prefix exact match (e.g. Crossref omits subtitle after ":" / "." while arXiv/OpenAlex includes it).
  const [shorter, longer] =
    titleA.length <= titleB.length
      ? [a.title, b.title]
      : [b.title, a.title];
  const shortNorm = normalizeTitleKey(shorter);
  const longNorm = normalizeTitleKey(longer);
  if (shortNorm.length >= 35 && longNorm.startsWith(`${shortNorm} `)) {
    const rawLongNorm = normalizeMatchText(longer).toLowerCase();
    const rawShortNorm = normalizeMatchText(shorter).toLowerCase().replace(/[.:\s]+$/, "");
    const idx = rawLongNorm.indexOf(rawShortNorm);
    const sepChar = idx >= 0 ? rawLongNorm[idx + rawShortNorm.length] : "";
    const hasSubtitleSep = sepChar === ":" || sepChar === "." || sepChar === "-" || sepChar === "–" || sepChar === "—";
    if (hasSubtitleSep) {
      const aSurnames = new Set(a.authors.map((x) => firstAuthorSurname([x])).filter(Boolean));
      const bSurnames = new Set(b.authors.map((x) => firstAuthorSurname([x])).filter(Boolean));
      for (const s of aSurnames) {
        if (bSurnames.has(s)) return true;
      }
    }
  }
  return false;
}

const OPEN_REPOSITORY_HOSTS = new Set<string>([
  "arxiv.org",
  "export.arxiv.org",
  "aclanthology.org",
  "openreview.net",
  "pmc.ncbi.nlm.nih.gov",
  "europepmc.org",
  "biorxiv.org",
  "medrxiv.org",
  "proceedings.mlr.press",
  "zenodo.org",
  "osf.io",
  "hal.science",
  "hal.archives-ouvertes.fr",
  "proceedings.neurips.cc",
]);

export function isOpenRepositoryUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (OPEN_REPOSITORY_HOSTS.has(host)) return true;
    for (const allowed of OPEN_REPOSITORY_HOSTS) {
      if (host.endsWith(`.${allowed}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isDirectPdfUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const path = u.pathname.toLowerCase();
    return (
      path.endsWith(".pdf") ||
      path.includes("/pdf/") ||
      /\/article\/[^/]+\/pdf\/?$/.test(path) ||
      /\/content\/[^/]+\.full\.pdf$/.test(path)
    );
  } catch {
    return false;
  }
}

function isDoiResolverUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "doi.org" || host === "dx.doi.org";
  } catch {
    return false;
  }
}

function urlPreferenceScore(url: string): number {
  const openRepo = isOpenRepositoryUrl(url);
  const pdf = isDirectPdfUrl(url);
  const doiResolver = isDoiResolverUrl(url);
  if (openRepo && pdf) return 100;
  if (pdf && !doiResolver) return 75;
  if (openRepo) return 60;
  if (!doiResolver) return 30;
  return 10;
}

/**
 * Deduplicates canonical HTTP(S) URLs and ranks accessible primary PDF
 * alternatives ahead of publisher/DOI landing routes.
 */
export function rankFetchableUrls(urls: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const c = safeUrl(raw);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  out.sort((a, b) => urlPreferenceScore(b) - urlPreferenceScore(a));
  return out;
}

export function buildCandidateUrlList(cand: SearchCandidate): string[] {
  return rankFetchableUrls([
    cand.pdfUrl,
    cand.htmlUrl,
    cand.url,
    ...(cand.alternativeUrls ?? []),
    cand.arxivId ? `https://arxiv.org/pdf/${cand.arxivId}` : null,
    cand.arxivId ? `https://arxiv.org/html/${cand.arxivId}` : null,
    cand.doi ? `https://doi.org/${cand.doi}` : null,
  ]);
}

function pickPreferredUrls(rawUrls: readonly (string | null | undefined)[]): {
  url: string | null;
  pdfUrl: string | null;
  htmlUrl: string | null;
  alternativeUrls: string[];
} {
  const ranked = rankFetchableUrls(rawUrls);
  if (ranked.length === 0) {
    return { url: null, pdfUrl: null, htmlUrl: null, alternativeUrls: [] };
  }
  const pdfUrl = ranked.find((u) => isDirectPdfUrl(u)) ?? null;
  const htmlUrl = ranked.find((u) => u !== pdfUrl && !isDirectPdfUrl(u)) ?? null;
  const url = pdfUrl ?? ranked[0] ?? htmlUrl;
  const alternativeUrls = ranked.filter((u) => u !== pdfUrl && u !== htmlUrl && u !== url);
  return { url, pdfUrl, htmlUrl, alternativeUrls };
}

function normalizeArxivHttps(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (/(^|\.)arxiv\.org$/i.test(parsed.hostname) && parsed.protocol === "http:") {
      parsed.protocol = "https:";
      return canonicalizeHttpUrl(parsed.toString());
    }
    return canonicalizeHttpUrl(url);
  } catch {
    return null;
  }
}

export function parseOpenAlexWorks(
  jsonText: string,
  query: string,
  purpose: SearchCandidate["discoveryPurpose"],
): SearchCandidate[] {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const results = Array.isArray(parsed.results)
    ? parsed.results
    : typeof parsed.title === "string"
      ? [parsed]
      : [];

  const out: SearchCandidate[] = [];
  for (const rawWork of results) {
    if (!rawWork || typeof rawWork !== "object") continue;
    const work = rawWork as Record<string, unknown>;
    const title = safeString(work.title, 320);
    if (!title) continue;

    const doi = normalizeDoi(typeof work.doi === "string" ? work.doi : null);
    const bestOa =
      work.best_oa_location && typeof work.best_oa_location === "object"
        ? (work.best_oa_location as Record<string, unknown>)
        : null;
    const primaryLoc =
      work.primary_location && typeof work.primary_location === "object"
        ? (work.primary_location as Record<string, unknown>)
        : null;
    const sourceObj =
      primaryLoc?.source && typeof primaryLoc.source === "object"
        ? (primaryLoc.source as Record<string, unknown>)
        : null;

    const collectedPdfUrls: Array<string | null> = [];
    const collectedLandingUrls: Array<string | null> = [];
    const pushLoc = (loc: Record<string, unknown> | null) => {
      if (!loc) return;
      const p = normalizeArxivHttps(safeUrl(loc.pdf_url));
      const l = normalizeArxivHttps(safeUrl(loc.landing_page_url));
      if (p) collectedPdfUrls.push(p);
      if (l) collectedLandingUrls.push(l);
    };

    pushLoc(bestOa);
    pushLoc(primaryLoc);
    if (Array.isArray(work.locations)) {
      for (const loc of work.locations) {
        if (!loc || typeof loc !== "object") continue;
        pushLoc(loc as Record<string, unknown>);
      }
    }
    if (doi) collectedLandingUrls.push(canonicalizeHttpUrl(`https://doi.org/${doi}`));

    let arxivId: string | null = null;
    for (const candidateUrl of [...collectedPdfUrls, ...collectedLandingUrls]) {
      arxivId = extractArxivIdFromUrl(candidateUrl);
      if (arxivId) break;
    }
    if (arxivId) {
      collectedPdfUrls.unshift(`https://arxiv.org/pdf/${arxivId}`);
      collectedLandingUrls.push(`https://arxiv.org/html/${arxivId}`);
    }

    const picked = pickPreferredUrls([...collectedPdfUrls, ...collectedLandingUrls]);
    if (!picked.url) continue;
    const { url, pdfUrl: canonicalPdfUrl, htmlUrl: canonicalHtmlUrl, alternativeUrls } = picked;

    const authors: string[] = [];
    if (Array.isArray(work.authorships)) {
      for (const auth of work.authorships.slice(0, 8)) {
        if (!auth || typeof auth !== "object") continue;
        const authorObj = (auth as Record<string, unknown>).author;
        if (authorObj && typeof authorObj === "object") {
          const name = safeString((authorObj as Record<string, unknown>).display_name, 100);
          if (name) authors.push(name);
        }
      }
    }

    const publishedAt =
      safeString(work.publication_date, 32) ??
      (typeof work.publication_year === "number" ? String(work.publication_year) : null);
    const venueOrPublisher = safeString(sourceObj?.display_name, 160);
    const abstractSnippet = reconstructAbstract(work.abstract_inverted_index);
    const citedByCount =
      typeof work.cited_by_count === "number" && Number.isFinite(work.cited_by_count)
        ? work.cited_by_count
        : null;
    const referencedWorksCount = Array.isArray(work.referenced_works)
      ? work.referenced_works.length
      : null;

    const workType = safeString(work.type, 64)?.toLowerCase() ?? null;
    const dedupeKey = makeDedupeKey(doi, arxivId, url);
    out.push({
      id: candidateId(dedupeKey),
      provider: "openalex",
      isLeadOnly: true,
      title,
      authors,
      publishedAt,
      venueOrPublisher,
      doi,
      arxivId,
      url,
      pdfUrl: canonicalPdfUrl,
      htmlUrl: canonicalHtmlUrl,
      ...(alternativeUrls.length > 0 ? { alternativeUrls } : {}),
      abstractSnippet,
      citedByCount,
      referencedWorksCount,
      workType,
      discoveryQuery: query,
      discoveryPurpose: purpose,
      dedupeKey,
    });
  }
  return out;
}

export function parseArxivAtom(
  xmlText: string,
  query: string,
  purpose: SearchCandidate["discoveryPurpose"],
): SearchCandidate[] {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const out: SearchCandidate[] = [];

  $("entry").each((_i, el) => {
    const $entry = $(el);
    const rawId = $entry.find("id").first().text().trim();
    const arxivId = extractArxivIdFromUrl(rawId) ?? normalizeArxivId(rawId);
    const title = safeString($entry.find("title").first().text(), 320);
    if (!title || !arxivId) return;

    const authors: string[] = [];
    $entry.find("author > name").each((_j, a) => {
      if (authors.length >= 8) return;
      const name = safeString($(a).text(), 100);
      if (name) authors.push(name);
    });

    const summary = safeString($entry.find("summary").first().text(), 600);
    const publishedAt = safeString($entry.find("published").first().text().slice(0, 10), 32);
    let rawDoi =
      $entry.find("arxiv\\:doi").first().text().trim() ||
      $entry.find("doi").first().text().trim() ||
      null;
    if (!rawDoi) {
      $entry.children().each((_k, child) => {
        const name = (child as { name?: string }).name?.toLowerCase() ?? "";
        if (name === "doi" || name.endsWith(":doi")) {
          const txt = $(child).text().trim();
          if (txt) rawDoi = txt;
        }
      });
    }
    const doi = normalizeDoi(rawDoi);

    let linkedPdf: string | null = null;
    $entry.find("link").each((_k, linkEl) => {
      const titleAttr = ($(linkEl).attr("title") ?? "").toLowerCase();
      const typeAttr = ($(linkEl).attr("type") ?? "").toLowerCase();
      if (titleAttr === "pdf" || typeAttr === "application/pdf") {
        linkedPdf = normalizeArxivHttps(safeUrl($(linkEl).attr("href")));
      }
    });

    const picked = pickPreferredUrls([
      linkedPdf,
      canonicalizeHttpUrl(`https://arxiv.org/pdf/${arxivId}`),
      canonicalizeHttpUrl(`https://arxiv.org/html/${arxivId}`),
      doi ? canonicalizeHttpUrl(`https://doi.org/${doi}`) : null,
    ]);
    if (!picked.url) return;
    const { url, pdfUrl, htmlUrl, alternativeUrls } = picked;

    const dedupeKey = makeDedupeKey(doi, arxivId, url);
    out.push({
      id: candidateId(dedupeKey),
      provider: "arxiv",
      isLeadOnly: true,
      title,
      authors,
      publishedAt,
      venueOrPublisher: "arXiv",
      doi,
      arxivId,
      url,
      pdfUrl,
      htmlUrl,
      ...(alternativeUrls.length > 0 ? { alternativeUrls } : {}),
      abstractSnippet: summary,
      citedByCount: null,
      referencedWorksCount: null,
      workType: null,
      discoveryQuery: query,
      discoveryPurpose: purpose,
      dedupeKey,
    });
  });

  return out;
}

function parseCrossrefDate(obj: Record<string, unknown>): string | null {
  for (const field of ["published-print", "published-online", "issued", "created"]) {
    const val = obj[field];
    if (!val || typeof val !== "object") continue;
    const parts = (val as Record<string, unknown>)["date-parts"];
    if (!Array.isArray(parts) || !Array.isArray(parts[0]) || parts[0].length === 0) continue;
    const [year, month, day] = parts[0] as unknown[];
    if (typeof year !== "number") continue;
    const mm = typeof month === "number" ? `-${String(month).padStart(2, "0")}` : "";
    const dd = mm && typeof day === "number" ? `-${String(day).padStart(2, "0")}` : "";
    return `${year}${mm}${dd}`;
  }
  return null;
}

export function parseCrossrefWorks(
  jsonText: string,
  query: string,
  purpose: SearchCandidate["discoveryPurpose"],
): SearchCandidate[] {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const message =
    parsed.message && typeof parsed.message === "object"
      ? (parsed.message as Record<string, unknown>)
      : parsed;
  const items = Array.isArray(message.items)
    ? message.items
    : typeof message.DOI === "string"
      ? [message]
      : [];

  const out: SearchCandidate[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as Record<string, unknown>;
    const rawTitle = Array.isArray(item.title) ? item.title[0] : item.title;
    const title = safeString(rawTitle, 320);
    if (!title) continue;

    const doi = normalizeDoi(typeof item.DOI === "string" ? item.DOI : null);
    const pdfUrls: string[] = [];
    if (Array.isArray(item.link)) {
      for (const l of item.link) {
        if (!l || typeof l !== "object") continue;
        const linkObj = l as Record<string, unknown>;
        if (
          typeof linkObj["content-type"] === "string" &&
          linkObj["content-type"].toLowerCase().includes("pdf")
        ) {
          const pdfUrl = safeUrl(linkObj.URL);
          if (pdfUrl) pdfUrls.push(pdfUrl);
        }
      }
    }
    const htmlUrl =
      safeUrl(item.URL) ?? (doi ? canonicalizeHttpUrl(`https://doi.org/${doi}`) : null);
    const picked = pickPreferredUrls([...pdfUrls, htmlUrl]);
    const url = picked.url;
    if (!url) continue;

    const arxivId =
      extractArxivIdFromUrl(picked.pdfUrl) ?? extractArxivIdFromUrl(htmlUrl);
    const authors: string[] = [];
    if (Array.isArray(item.author)) {
      for (const auth of item.author.slice(0, 8)) {
        if (!auth || typeof auth !== "object") continue;
        const a = auth as Record<string, unknown>;
        const name = safeString(
          [a.given, a.family].filter((p) => typeof p === "string").join(" "),
          100,
        );
        if (name) authors.push(name);
      }
    }

    const venueRaw = Array.isArray(item["container-title"])
      ? item["container-title"][0]
      : item.publisher;
    const abstractRaw =
      typeof item.abstract === "string"
        ? item.abstract.replace(/<[^>]+>/g, " ")
        : null;
    const workType = safeString(item.type, 64)?.toLowerCase() ?? null;
    const dedupeKey = makeDedupeKey(doi, arxivId, url);

    out.push({
      id: candidateId(dedupeKey),
      provider: "crossref",
      isLeadOnly: true,
      title,
      authors,
      publishedAt: parseCrossrefDate(item),
      venueOrPublisher: safeString(venueRaw, 160),
      doi,
      arxivId,
      url,
      pdfUrl: picked.pdfUrl,
      htmlUrl: picked.htmlUrl,
      ...(picked.alternativeUrls.length > 0 ? { alternativeUrls: picked.alternativeUrls } : {}),
      abstractSnippet: safeString(abstractRaw, 600),
      citedByCount:
        typeof item["is-referenced-by-count"] === "number"
          ? item["is-referenced-by-count"]
          : null,
      referencedWorksCount:
        typeof item["references-count"] === "number"
          ? item["references-count"]
          : null,
      workType,
      discoveryQuery: query,
      discoveryPurpose: purpose,
      dedupeKey,
    });
  }
  return out;
}

function mergeTwoCandidates(
  existing: SearchCandidate,
  cand: SearchCandidate,
): SearchCandidate {
  const picked = pickPreferredUrls([
    existing.pdfUrl,
    cand.pdfUrl,
    existing.htmlUrl,
    cand.htmlUrl,
    existing.url,
    cand.url,
    ...(existing.alternativeUrls ?? []),
    ...(cand.alternativeUrls ?? []),
    existing.arxivId ? `https://arxiv.org/pdf/${existing.arxivId}` : null,
    cand.arxivId ? `https://arxiv.org/pdf/${cand.arxivId}` : null,
  ]);
  const doi = existing.doi ?? cand.doi;
  const arxivId = existing.arxivId ?? cand.arxivId;
  const url = picked.url ?? existing.url;
  const dedupeKey = makeDedupeKey(doi, arxivId, url);
  return {
    ...existing,
    id: existing.id,
    dedupeKey,
    doi,
    arxivId,
    url,
    pdfUrl: picked.pdfUrl,
    htmlUrl: picked.htmlUrl,
    ...(picked.alternativeUrls.length > 0 ? { alternativeUrls: picked.alternativeUrls } : {}),
    abstractSnippet:
      (existing.abstractSnippet?.length ?? 0) >= (cand.abstractSnippet?.length ?? 0)
        ? existing.abstractSnippet
        : cand.abstractSnippet,
    publishedAt: existing.publishedAt ?? cand.publishedAt,
    venueOrPublisher: existing.venueOrPublisher ?? cand.venueOrPublisher,
    citedByCount: existing.citedByCount ?? cand.citedByCount,
    referencedWorksCount: existing.referencedWorksCount ?? cand.referencedWorksCount,
    workType: existing.workType ?? cand.workType ?? null,
    authors: existing.authors.length >= cand.authors.length ? existing.authors : cand.authors,
  };
}

/**
 * Deduplicates candidates by DOI -> base arXiv ID -> canonical URL -> exact work
 * match (non-conflicting DOIs + exact/subtitle-prefix normalized title),
 * preserving all repository/publisher alternatives and preferring open-repo PDFs.
 */
export function deduplicateCandidates(
  candidates: readonly SearchCandidate[],
): SearchCandidate[] {
  const mergedList: SearchCandidate[] = [];
  for (const cand of candidates) {
    const matchIdx = mergedList.findIndex(
      (existing) =>
        existing.dedupeKey === cand.dedupeKey ||
        candidatesMatchSameWork(existing, cand),
    );
    if (matchIdx === -1) {
      mergedList.push(cand);
      continue;
    }
    mergedList[matchIdx] = mergeTwoCandidates(mergedList[matchIdx], cand);
  }
  return mergedList;
}

const ARXIV_QUERY_STOPWORDS = new Set<string>([
  "the", "and", "for", "with", "from", "that", "this", "what", "when", "where",
  "which", "who", "how", "why", "did", "does", "are", "was", "were", "have",
  "has", "had", "been", "being", "will", "would", "could", "should", "can",
  "may", "might", "not", "but", "into", "onto", "over", "under", "about",
  "between", "after", "before", "their", "they", "them", "its", "our", "your",
  "whether", "compare", "same", "also", "more", "most", "some", "such", "only",
  "both", "each", "other", "these", "those", "pdf", "arxiv", "paper", "papers",
  "study", "studies", "preprint", "download", "full", "text", "link", "url",
  "article", "journal", "find", "using", "used", "based",
]);

/**
 * Builds an unseeded arXiv API search query from free-form text without any topic rules.
 * Filters stopwords and search-meta noise (e.g. "PDF", "arXiv") so strict AND queries
 * do not collapse to zero results.
 */
export function extractArxivIdFromQuery(query: string): string | null {
  const m = /(?:arxiv\s*:\s*|\b)(\d{4}\.\d{4,5}(?:v\d+)?)\b/i.exec(query);
  return m ? normalizeArxivId(m[1]) : null;
}

export function extractDoiFromQuery(query: string): string | null {
  const m = /\b(10\.\d{4,9}\/[^\s,;)\]"'”]+)/i.exec(query);
  return m ? normalizeDoi(m[1]) : null;
}

const RELEVANCE_STOPWORDS = new Set<string>([
  "the", "and", "for", "with", "from", "that", "this", "what", "when", "where",
  "which", "who", "how", "why", "did", "does", "are", "was", "were", "have",
  "has", "had", "been", "being", "will", "would", "could", "should", "can",
  "may", "might", "not", "but", "into", "onto", "over", "under", "about",
  "between", "after", "before", "their", "they", "them", "its", "our", "your",
  "whether", "compare", "same", "also", "more", "most", "some", "such", "only",
  "both", "each", "other", "these", "those", "pdf", "arxiv", "paper", "papers",
  "study", "studies", "preprint", "download", "full", "text", "link", "url",
  "article", "journal", "find", "using", "used", "based", "check", "against",
  "original", "later", "results", "score", "scores", "show", "report", "method",
  "methods", "evidence", "establish", "evaluations", "evaluation",
]);

/**
 * Computes a domain-agnostic relevance score for a search candidate against a
 * free-form query. Prioritizes explicit identifier (arXiv ID / DOI) matches,
 * quoted-title matches, and content-term overlap ahead of URL format alone.
 */
export function scoreCandidateRelevance(
  cand: Pick<SearchCandidate, "title" | "abstractSnippet" | "doi" | "arxivId" | "pdfUrl" | "htmlUrl" | "url" | "citedByCount">,
  query: string,
): { score: number; exactIdMatch: boolean; exactTitleMatch: boolean; termOverlap: number } {
  let score = 0;
  let exactIdMatch = false;
  let exactTitleMatch = false;

  const qArxiv = baseArxivId(extractArxivIdFromQuery(query));
  const cArxiv = baseArxivId(cand.arxivId);
  if (qArxiv && cArxiv && qArxiv === cArxiv) {
    score += 100;
    exactIdMatch = true;
  }
  const qDoi = extractDoiFromQuery(query);
  const cDoi = normalizeDoi(cand.doi);
  if (qDoi && cDoi && qDoi === cDoi) {
    score += 100;
    exactIdMatch = true;
  }

  const candTitleNorm = normalizeTitleKey(cand.title);
  const quotedPhrases = Array.from(query.matchAll(/["“]([^"”]{8,160})["”]/g)).map((m) =>
    normalizeTitleKey(m[1]),
  );
  for (const phrase of quotedPhrases) {
    if (!phrase || !candTitleNorm) continue;
    if (candTitleNorm === phrase) {
      score += 80;
      exactTitleMatch = true;
      break;
    }
    if (phrase.length >= 12 && candTitleNorm.startsWith(`${phrase} `)) {
      score += 50;
      exactTitleMatch = true;
      break;
    }
    if (phrase.length >= 12 && candTitleNorm.includes(phrase)) {
      score += 25;
      break;
    }
  }

  // Also detect exact unquoted candidate titles embedded inside a longer question
  // (e.g. "in Attention Is All You Need?"). Require >= 4 tokens and >= 18 chars to avoid noise.
  if (!exactTitleMatch && candTitleNorm.length >= 18) {
    const queryNorm = normalizeTitleKey(query);
    const titleTokens = candTitleNorm.split(" ").filter(Boolean);
    if (
      titleTokens.length >= 4 &&
      queryNorm &&
      ` ${queryNorm} `.includes(` ${candTitleNorm} `)
    ) {
      score += 75;
      exactTitleMatch = true;
    }
  }

  const queryTerms = Array.from(
    new Set(
      normalizeTitleKey(query)
        .split(" ")
        .filter((t) => t.length >= 3 && !RELEVANCE_STOPWORDS.has(t) && !/^(?:19|20)\d{2}$/.test(t)),
    ),
  );
  let termOverlap = 0;
  if (queryTerms.length > 0 && candTitleNorm) {
    const titleWords = new Set(candTitleNorm.split(" ").filter(Boolean));
    const abstractNorm = cand.abstractSnippet ? normalizeTitleKey(cand.abstractSnippet) : "";
    const abstractWords = new Set(abstractNorm ? abstractNorm.split(" ").filter(Boolean) : []);
    let titleHits = 0;
    let abstractHits = 0;
    for (const term of queryTerms) {
      if (titleWords.has(term) || candTitleNorm.includes(term)) {
        titleHits += 1;
      } else if (abstractWords.has(term) || (abstractNorm && abstractNorm.includes(term))) {
        abstractHits += 1;
      }
    }
    termOverlap = titleHits / queryTerms.length;
    score += Math.round(termOverlap * 40);
    score += Math.round((abstractHits / queryTerms.length) * 10);
  }

  return { score, exactIdMatch, exactTitleMatch, termOverlap };
}

function buildArxivSearchQuery(query: string): string {
  const quotedMatch = /["“]([^"”]{10,160})["”]/.exec(query);
  const sourceText = quotedMatch ? quotedMatch[1] : query;
  const rawTokens = normalizeQueryText(sourceText)
    .split(" ")
    .filter((t) => t.length >= 2 && !ARXIV_QUERY_STOPWORDS.has(t));

  // If query is inside quotes, keep up to 7 meaningful words from the title phrase;
  // for broad natural-language questions, cap at 5 highest-signal tokens (skipping bare years).
  const filtered = quotedMatch
    ? rawTokens.slice(0, 7)
    : rawTokens.filter((t) => !/^(?:19|20)\d{2}$/.test(t));

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of filtered) {
    if (seen.has(t)) continue;
    seen.add(t);
    deduped.push(t);
  }
  const chosen = (deduped.length > 0 ? deduped : rawTokens).slice(0, quotedMatch ? 7 : 5);
  if (chosen.length === 0) return "all:research";
  if (quotedMatch && chosen.length >= 4) {
    return chosen.map((t) => `ti:${encodeURIComponent(t)}`).join("+AND+");
  }
  return chosen.map((t) => `all:${encodeURIComponent(t)}`).join("+AND+");
}

export async function searchAcademicSources(
  query: string,
  options: AcademicSearchOptions = {},
): Promise<AcademicSearchResult> {
  const startedAt = Date.now();
  const normalizedQuery = normalizeQueryText(query);
  const purpose = options.purpose ?? "primary";
  const maxPerProvider = Math.max(1, Math.min(options.maxResultsPerProvider ?? 5, 10));
  const maxTotal = Math.max(1, Math.min(options.maxTotalResults ?? 12, 30));
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_API_MAX_BYTES;
  const providers = options.providers ?? (["openalex", "arxiv", "crossref"] as const);
  const runFetch = options.fetcher ?? fetchSource;

  if (!normalizedQuery) {
    return {
      query,
      normalizedQuery: "",
      purpose,
      candidates: [],
      providers: [],
      elapsedMs: Date.now() - startedAt,
      partial: true,
    };
  }

  const allCandidates: SearchCandidate[] = [];
  const outcomes: SearchProviderOutcome[] = [];

  await Promise.all(providers.map(async (provider) => {
    if (options.signal?.aborted) {
      outcomes.push({
        provider,
        status: "failed",
        query,
        resultCount: 0,
        elapsedMs: 0,
        errorCode: "ABORTED",
        errorMessage: "Search canceled before querying provider.",
      });
      return;
    }

    const pStart = Date.now();
    try {
      if (provider === "openalex") {
        const apiUrl = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${maxPerProvider}&select=id,doi,title,publication_year,publication_date,primary_location,best_oa_location,locations,authorships,abstract_inverted_index,cited_by_count,referenced_works`;
        const res = await runFetch(apiUrl, {
          maxBytes,
          timeoutMs,
          signal: options.signal,
          allowedMimes: JSON_MIMES,
        });
        const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
        const found = parseOpenAlexWorks(text, query, purpose);
        allCandidates.push(...found);
        outcomes.push({
          provider,
          status: found.length > 0 ? "ok" : "empty",
          query,
          resultCount: found.length,
          elapsedMs: Date.now() - pStart,
        });
      } else if (provider === "arxiv") {
        const explicitArxivId = extractArxivIdFromQuery(query);
        const strippedQuery = normalizeQueryText(query)
          .replace(/\barxiv\b/gi, "")
          .replace(/\b\d{4}\s+\d{4,5}(?:v\d+)?\b/gi, "")
          .replace(/\b\d{4}\.\d{4,5}(?:v\d+)?\b/gi, "")
          .trim();
        const isPureArxivQuery = Boolean(explicitArxivId && strippedQuery.length < 6);
        const found: SearchCandidate[] = [];
        let providerFailure: { code: SearchFailureCode; message: string } | undefined;

        if (explicitArxivId) {
          const idUrl = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(explicitArxivId)}`;
          try {
            const idRes = await runFetch(idUrl, {
              maxBytes,
              timeoutMs,
              signal: options.signal,
              allowedMimes: XML_MIMES,
            });
            const idText = new TextDecoder("utf-8", { fatal: false }).decode(idRes.bytes);
            found.push(...parseArxivAtom(idText, query, purpose));
          } catch (err) {
            providerFailure = err instanceof SyntaxError
              ? { code: "PARSE_ERROR", message: "Provider returned malformed JSON/XML." }
              : mapFetchFailure(err);
            if (isPureArxivQuery) throw err;
          }
        }

        if (!isPureArxivQuery && found.length < maxPerProvider) {
          const q = buildArxivSearchQuery(query);
          const apiUrl = `https://export.arxiv.org/api/query?search_query=${q}&start=0&max_results=${maxPerProvider}&sortBy=relevance&sortOrder=descending`;
          try {
            const res = await runFetch(apiUrl, {
              maxBytes,
              timeoutMs,
              signal: options.signal,
              allowedMimes: XML_MIMES,
            });
            const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
            found.push(...parseArxivAtom(text, query, purpose));
          } catch (secondaryErr) {
            if (found.length === 0) throw secondaryErr;
          }
        }

        allCandidates.push(...found);
        outcomes.push({
          provider,
          status: found.length > 0 ? "ok" : "empty",
          query,
          resultCount: found.length,
          elapsedMs: Date.now() - pStart,
          ...(providerFailure ? { errorCode: providerFailure.code, errorMessage: providerFailure.message } : {}),
        });
      } else {
        const apiUrl = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${maxPerProvider}`;
        const res = await runFetch(apiUrl, {
          maxBytes,
          timeoutMs,
          signal: options.signal,
          allowedMimes: JSON_MIMES,
        });
        const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
        const found = parseCrossrefWorks(text, query, purpose);
        allCandidates.push(...found);
        outcomes.push({
          provider,
          status: found.length > 0 ? "ok" : "empty",
          query,
          resultCount: found.length,
          elapsedMs: Date.now() - pStart,
        });
      }
    } catch (err) {
      if (err instanceof SyntaxError) {
        outcomes.push({
          provider,
          status: "failed",
          query,
          resultCount: 0,
          elapsedMs: Date.now() - pStart,
          errorCode: "PARSE_ERROR",
          errorMessage: "Provider returned malformed JSON/XML.",
        });
      } else {
        const mapped = mapFetchFailure(err);
        outcomes.push({
          provider,
          status: "failed",
          query,
          resultCount: 0,
          elapsedMs: Date.now() - pStart,
          errorCode: mapped.code,
          errorMessage: mapped.message,
        });
      }
    }
  }));

  outcomes.sort((a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider));
  allCandidates.sort((a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider));

  const deduped = deduplicateCandidates(allCandidates);
  // Rank by query relevance (explicit ID, exact/quoted title, term overlap) first,
  // using accessible PDF URL preference and citation count as secondary tie-breakers.
  deduped.sort((a, b) => {
    const aRel = scoreCandidateRelevance(a, query);
    const bRel = scoreCandidateRelevance(b, query);
    const aPdfBonus = Math.round(urlPreferenceScore(a.pdfUrl ?? a.url) * 0.12);
    const bPdfBonus = Math.round(urlPreferenceScore(b.pdfUrl ?? b.url) * 0.12);
    const aTotal = aRel.score + aPdfBonus;
    const bTotal = bRel.score + bPdfBonus;
    if (aTotal !== bTotal) return bTotal - aTotal;
    const aScore = urlPreferenceScore(a.pdfUrl ?? a.url);
    const bScore = urlPreferenceScore(b.pdfUrl ?? b.url);
    if (aScore !== bScore) return bScore - aScore;
    const aCite = a.citedByCount ?? -1;
    const bCite = b.citedByCount ?? -1;
    return bCite - aCite;
  });

  const anyFailed = outcomes.some((o) => o.status === "failed" || o.errorCode !== undefined);
  return {
    query,
    normalizedQuery,
    purpose,
    candidates: deduped.slice(0, maxTotal),
    providers: outcomes,
    elapsedMs: Date.now() - startedAt,
    partial: anyFailed,
  };
}

/**
 * Resolves accessible publisher and open-repository PDF alternatives for a
 * candidate via approved public academic APIs (OpenAlex, arXiv, Crossref).
 * Strictly requires exact DOI match or exact normalized title/subtitle-prefix
 * match; never bypasses access restrictions or fuzzy-merges unrelated papers.
 */
export async function resolveCandidateAlternatives(
  candidate: SearchCandidate,
  options: {
    fetcher?: ApiFetcher;
    signal?: AbortSignal;
    timeoutMs?: number;
    providers?: readonly AcademicProvider[];
  } = {},
): Promise<{
  candidate: SearchCandidate;
  urlsToTry: string[];
  lookups: SearchProviderOutcome[];
}> {
  const runFetch = options.fetcher ?? fetchSource;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const allowedProviders = new Set<AcademicProvider>(
    options.providers ?? ["openalex", "arxiv", "crossref"],
  );
  const lookups: SearchProviderOutcome[] = [];
  let merged = candidate;
  const doi = normalizeDoi(candidate.doi);

  const hasOpenRepoPdf = (c: SearchCandidate): boolean =>
    buildCandidateUrlList(c).some((u) => isOpenRepositoryUrl(u) && isDirectPdfUrl(u));

  // 1. OpenAlex exact DOI lookup (exposes work.locations OA/arXiv PDFs even when best_oa_location.pdf_url is null).
  if (doi && allowedProviders.has("openalex") && !hasOpenRepoPdf(merged) && !options.signal?.aborted) {
    const t0 = Date.now();
    const q = `doi:${doi}`;
    try {
      const openAlexUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
      const res = await runFetch(openAlexUrl, {
        maxBytes: DEFAULT_API_MAX_BYTES,
        timeoutMs,
        signal: options.signal,
        allowedMimes: JSON_MIMES,
      });
      const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
      const parsed = parseOpenAlexWorks(text, q, candidate.discoveryPurpose);
      const exact = parsed.find((p) => candidatesMatchSameWork(merged, p));
      if (exact) {
        merged = mergeTwoCandidates(merged, exact);
      }
      lookups.push({
        provider: "openalex",
        status: exact ? "ok" : "empty",
        query: q,
        resultCount: exact ? 1 : 0,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      const mapped = err instanceof SyntaxError
        ? { code: "PARSE_ERROR" as const, message: "Malformed OpenAlex JSON." }
        : mapFetchFailure(err);
      lookups.push({
        provider: "openalex",
        status: "failed",
        query: q,
        resultCount: 0,
        elapsedMs: Date.now() - t0,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      });
    }
  }

  // 2. arXiv exact title lookup (finds legitimate preprint PDFs even when OpenAlex is rate-limited or misses a link).
  if (
    allowedProviders.has("arxiv") &&
    !hasOpenRepoPdf(merged) &&
    normalizeTitleKey(merged.title).length >= 16 &&
    !options.signal?.aborted
  ) {
    const cleanTitle = merged.title.replace(/["<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    const t0 = Date.now();
    try {
      const apiUrl = `https://export.arxiv.org/api/query?search_query=ti:%22${encodeURIComponent(cleanTitle)}%22&start=0&max_results=5`;
      const res = await runFetch(apiUrl, {
        maxBytes: DEFAULT_API_MAX_BYTES,
        timeoutMs,
        signal: options.signal,
        allowedMimes: XML_MIMES,
      });
      const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
      const parsed = parseArxivAtom(text, `ti:"${cleanTitle}"`, candidate.discoveryPurpose);
      const exact = parsed.find((p) => candidatesMatchSameWork(merged, p));
      if (exact) {
        merged = mergeTwoCandidates(merged, exact);
      }
      lookups.push({
        provider: "arxiv",
        status: exact ? "ok" : "empty",
        query: `ti:"${cleanTitle.slice(0, 80)}"`,
        resultCount: exact ? 1 : 0,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      const mapped = err instanceof SyntaxError
        ? { code: "PARSE_ERROR" as const, message: "Malformed arXiv XML." }
        : mapFetchFailure(err);
      lookups.push({
        provider: "arxiv",
        status: "failed",
        query: `ti:"${cleanTitle.slice(0, 80)}"`,
        resultCount: 0,
        elapsedMs: Date.now() - t0,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      });
    }
  }

  // 3. Crossref exact DOI lookup fallback if no direct PDF found yet.
  if (doi && allowedProviders.has("crossref") && !merged.pdfUrl && !options.signal?.aborted) {
    const t0 = Date.now();
    const q = `doi:${doi}`;
    try {
      const crossrefUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
      const res = await runFetch(crossrefUrl, {
        maxBytes: DEFAULT_API_MAX_BYTES,
        timeoutMs,
        signal: options.signal,
        allowedMimes: JSON_MIMES,
      });
      const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
      const parsed = parseCrossrefWorks(text, q, candidate.discoveryPurpose);
      const exact = parsed.find((p) => candidatesMatchSameWork(merged, p));
      if (exact) {
        merged = mergeTwoCandidates(merged, exact);
      }
      lookups.push({
        provider: "crossref",
        status: exact ? "ok" : "empty",
        query: q,
        resultCount: exact ? 1 : 0,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      const mapped = err instanceof SyntaxError
        ? { code: "PARSE_ERROR" as const, message: "Malformed Crossref JSON." }
        : mapFetchFailure(err);
      lookups.push({
        provider: "crossref",
        status: "failed",
        query: q,
        resultCount: 0,
        elapsedMs: Date.now() - t0,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      });
    }
  }

  return {
    candidate: merged,
    urlsToTry: buildCandidateUrlList(merged),
    lookups,
  };
}

/**
 * Resolves a lead (DOI, arXiv ID, or URL) extracted from an ingested source into
 * a fetchable candidate without hardcoding any domain or topic.
 */
export async function resolveReferenceLead(
  lead: { kind: "doi" | "arxiv" | "url"; value: string },
  options: {
    fetcher?: ApiFetcher;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<
  | { ok: true; candidate: SearchCandidate; urlToFetch: string }
  | { ok: false; code: SearchFailureCode; message: string }
> {
  const runFetch = options.fetcher ?? fetchSource;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;

  if (lead.kind === "arxiv") {
    const arxivId = normalizeArxivId(lead.value);
    if (!arxivId) {
      return { ok: false, code: "INVALID_URL", message: `Invalid arXiv ID: ${lead.value}` };
    }
    const pdfUrl = `https://arxiv.org/pdf/${arxivId}`;
    const htmlUrl = `https://arxiv.org/html/${arxivId}`;
    const dedupeKey = makeDedupeKey(null, arxivId, pdfUrl);
    return {
      ok: true,
      urlToFetch: pdfUrl,
      candidate: {
        id: candidateId(dedupeKey),
        provider: "arxiv",
        isLeadOnly: true,
        title: `arXiv:${arxivId}`,
        authors: [],
        publishedAt: null,
        venueOrPublisher: "arXiv",
        doi: null,
        arxivId,
        url: pdfUrl,
        pdfUrl,
        htmlUrl,
        abstractSnippet: null,
        citedByCount: null,
        referencedWorksCount: null,
        discoveryQuery: `arxiv:${arxivId}`,
        discoveryPurpose: "reference",
        dedupeKey,
      },
    };
  }

  if (lead.kind === "url") {
    const canonical = canonicalizeHttpUrl(lead.value);
    if (!canonical) {
      return { ok: false, code: "INVALID_URL", message: "Disallowed or malformed reference URL." };
    }
    const arxivId = extractArxivIdFromUrl(canonical);
    const dedupeKey = makeDedupeKey(null, arxivId, canonical);
    return {
      ok: true,
      urlToFetch: arxivId ? `https://arxiv.org/pdf/${arxivId}` : canonical,
      candidate: {
        id: candidateId(dedupeKey),
        provider: arxivId ? "arxiv" : "openalex",
        isLeadOnly: true,
        title: canonical,
        authors: [],
        publishedAt: null,
        venueOrPublisher: null,
        doi: null,
        arxivId,
        url: canonical,
        pdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}` : canonical.endsWith(".pdf") ? canonical : null,
        htmlUrl: arxivId ? `https://arxiv.org/html/${arxivId}` : canonical,
        abstractSnippet: null,
        citedByCount: null,
        referencedWorksCount: null,
        discoveryQuery: `url:${canonical}`,
        discoveryPurpose: "reference",
        dedupeKey,
      },
    };
  }

  // DOI resolution via OpenAlex (exposes OA/arXiv PDFs in locations), Crossref fallback,
  // then arXiv exact-title resolution if an open-repository PDF has not been found yet.
  const doi = normalizeDoi(lead.value);
  if (!doi) {
    return { ok: false, code: "INVALID_URL", message: `Invalid DOI: ${lead.value}` };
  }
  let baseCand: SearchCandidate | null = null;
  let lastFailure: { code: SearchFailureCode; message: string } | null = null;
  try {
    const openAlexUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
    const res = await runFetch(openAlexUrl, {
      maxBytes: DEFAULT_API_MAX_BYTES,
      timeoutMs,
      signal: options.signal,
      allowedMimes: JSON_MIMES,
    });
    const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
    const parsed = parseOpenAlexWorks(text, `doi:${doi}`, "reference");
    if (parsed.length > 0) {
      baseCand = parsed[0];
    }
  } catch (err) {
    if (err instanceof FetchSourceError && err.code === "ABORTED") {
      return { ok: false, code: "ABORTED", message: err.message };
    }
    lastFailure = mapFetchFailure(err);
  }

  if (!baseCand) {
    try {
      const crossrefUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
      const res = await runFetch(crossrefUrl, {
        maxBytes: DEFAULT_API_MAX_BYTES,
        timeoutMs,
        signal: options.signal,
        allowedMimes: JSON_MIMES,
      });
      const text = new TextDecoder("utf-8", { fatal: false }).decode(res.bytes);
      const parsed = parseCrossrefWorks(text, `doi:${doi}`, "reference");
      if (parsed.length > 0) {
        baseCand = parsed[0];
      } else {
        return { ok: false, code: "PARSE_ERROR", message: `No metadata record found for DOI ${doi}.` };
      }
    } catch (err) {
      return { ok: false, ...mapFetchFailure(err) };
    }
  }

  const urls = buildCandidateUrlList(baseCand);
  const hasOpenPdf = urls.some((u) => isOpenRepositoryUrl(u) && isDirectPdfUrl(u));
  if (!hasOpenPdf && normalizeTitleKey(baseCand.title).length >= 16 && !options.signal?.aborted) {
    const resolvedAlt = await resolveCandidateAlternatives(baseCand, {
      fetcher: runFetch,
      signal: options.signal,
      timeoutMs,
      providers: ["arxiv"],
    });
    baseCand = resolvedAlt.candidate;
    const altUrl = resolvedAlt.urlsToTry[0] ?? baseCand.pdfUrl ?? baseCand.htmlUrl ?? baseCand.url;
    return { ok: true, candidate: baseCand, urlToFetch: altUrl };
  }

  if (!baseCand) {
    return { ok: false, ...(lastFailure ?? { code: "PARSE_ERROR", message: `No metadata record found for DOI ${doi}.` }) };
  }
  return { ok: true, candidate: baseCand, urlToFetch: urls[0] ?? baseCand.pdfUrl ?? baseCand.htmlUrl ?? baseCand.url };
}
