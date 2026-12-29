import type { Anchor } from "../../shared/types.ts";
import { normalizeMatchText, normalizeTextWithMap, rawSliceForNormalized } from "./sources/normalize.ts";

export interface ObservationProposal {
  sourceRevisionId: string;
  anchorIds: string[];
  instrument?: string;
  eventId?: string;
  eventDate?: string;
  sample?: string;
  programId?: string;
  analysisOf?: string;
  reuseOfSourceRevisionId?: string;
  reuseQuote?: string;
  sourceLabel?: string;
}

export type OriginMatchStatus = "shared" | "distinct" | "unknown";

export interface OriginMatchResult {
  status: OriginMatchStatus;
  anchorIds: string[];
  reason: string;
}

type ProposalSide = "left" | "right";

interface Span {
  start: number;
  end: number;
}

interface TextEntry {
  anchorId: string;
  rawText: string;
  casedText: string;
  text: string;
}

interface PreparedProposal {
  side: ProposalSide;
  proposal: ObservationProposal;
  anchors: Anchor[];
  entries: TextEntry[];
}

interface Token {
  text: string;
  start: number;
  end: number;
}

const NEGATION_PHRASES = [
  "not",
  "no",
  "never",
  "without",
  "neither",
  "nor",
  "none",
  "lack",
  "lacks",
  "lacked",
  "excluding",
  "excluded",
  "except",
  "omit",
  "omitted",
  "avoid",
  "avoided",
  "deny",
  "denied",
  "refuse",
  "refused",
  "decline",
  "declined",
  "failed to",
  "rather than",
  "instead of",
  "in contrast to",
  "as opposed to",
  "different from",
  "distinct from",
  "separate from",
  "independent of",
  "unrelated to",
  "unlike",
  "cannot",
  "can't",
  "do not",
  "don't",
  "does not",
  "doesn't",
  "did not",
  "didn't",
  "is not",
  "isn't",
  "was not",
  "wasn't",
  "are not",
  "aren't",
  "were not",
  "weren't",
  "will not",
  "won't",
  "not reused",
  "no reuse",
  "no longer",
  "not from",
  "background only",
  "for context only",
  "for reference only",
  "for comparison only",
  "for background",
  "background citation",
  "context only",
  "reference only",
  "only cited",
  "merely cited",
  "merely mentioned",
  "merely mentions",
];

const STRICT_AMBIGUITY_PHRASES = [
  "?",
  "ambiguous",
  "unclear",
  "unknown",
  "uncertain",
  "unconfirmed",
  "alleged",
  "reportedly",
  "maybe",
  "if",
  "whether",
];

const LOCAL_AMBIGUITY_PHRASES = [
  "possibly",
  "possible",
  "might",
  "may",
  "could",
  "suggests",
  "suggested",
  "potential",
  "potentially",
  "appears",
  "appeared",
  "seems",
  "seemed",
  "approximately",
  "approximate",
  "around",
  "about",
  "estimated",
  "likely",
  "unlikely",
];

const REUSE_CONFLICT_PHRASES = [
  "background only",
  "for context only",
  "for reference only",
  "for comparison only",
  "not reused",
  "no reuse",
  "rather than",
  "instead of",
  "in contrast",
  "as opposed to",
  "different observation",
  "different observations",
  "different dataset",
  "different datasets",
  "different data",
  "different sample",
  "different samples",
  "different event",
  "different transit",
  "different spectrum",
  "different measurement",
  "different measurements",
  "separate observation",
  "separate observations",
  "separate dataset",
  "separate data",
  "independent observation",
  "independent observations",
  "independent dataset",
  "independent data",
  "distinct observation",
  "distinct dataset",
  "new observation",
  "new observations",
  "new dataset",
  "new data",
  "only the method",
  "only the methods",
  "only the code",
  "only the pipeline",
  "only the model",
  "only the protocol",
];

const AUGMENT_DATA_NOUNS =
  "(?:data|datasets?|samples?|specimens?|observations?|measurements?|recordings?|readings?|records?|spectra|transits?|exposures?|runs?|epochs?|visits?|scans?|sessions?|subjects?|participants?|patients?|cohorts?|cores?|sites?|plots?|points?|events?)";

const PARTIAL_REUSE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  {
    label: "partial or subset qualifier",
    re: /\b(?:partial(?:ly)?|subsets?|sub-sets?|subsamples?|sub-samples?|portions?|fractions?|segments?|slices?|half|quarter|third|remainder|remaining\s+(?:part|portion|subset|samples?|data|observations?|measurements?)|part\s+of|some\s+of|few\s+of|most\s+of|select(?:ed)?\s+(?:subset|portion|part|samples?|observations?|measurements?|records?|arms?|cohorts?|groups?|sites?|epochs?|runs?|exposures?|transits?|spectra|data))\b/i,
  },
  {
    label: "fractional percentage qualifier",
    re: /(?<!\d)(?:[1-9]?\d(?:\.\d+)?)\s*%\s+of\b/i,
  },
  {
    label: "exclusive or restricted qualifier",
    re: /\b(?:only|solely|exclusively|limited\s+to|restricted\s+to|restricting\s+to|confined\s+to|narrowed\s+to|narrowing\s+to)\b/i,
  },
  {
    label: "single-arm or subgroup qualifier",
    re: /\b(?:one\s+of\s+(?:the\s+)?(?:\w+\s+)?(?:arms?|groups?|cohorts?|sets?|subsets?|sites?|batches?|blocks?|strata|channels?|bands?|waves?|phases?|epochs?|transits?|spectra|runs?|exposures?|datasets?|samples?|visits?|scans?|sessions?)|(?:control|treatment|intervention|placebo|baseline|comparison|reference|pilot|subgroup|sub-group|subcohort|sub-cohort)\s+(?:arms?|groups?|cohorts?|samples?|data|dataset|subset|observations?|measurements?)|(?:one|single|first|second|third|last|final|early|late)\s+(?:arm|cohort|half|batch|stratum|split|fold|sub-?sample|sub-?set))\b/i,
  },
  {
    label: "bounded slice qualifier",
    re: /\b(?:first|last|initial|final|top|bottom|earliest|latest)\s+\d+(?:\.\d+)?\s+(?:samples?|specimens?|rows?|records?|readings?|observations?|measurements?|days?|months?|years?|weeks?|sites?|plots?|cores?|arms?|cohorts?|groups?|batches?|epochs?|runs?|exposures?|transits?|spectra|datasets?|subjects?|participants?|patients?)\b/i,
  },
  {
    label: "augmented with new or additional data",
    re: new RegExp(
      `\\b(?:collect(?:ed|s|ing)?|gather(?:ed|s|ing)?|recruit(?:ed|s|ing)?|acquir(?:e|es|ed|ing)|add(?:ed|s|ing)?|append(?:ed|s|ing)?|incorporat(?:e|es|ed|ing)|combin(?:e|es|ed|ing)|merg(?:e|es|ed|ing)|pool(?:ed|s|ing)?|supplement(?:ed|s|ing)?|augment(?:ed|s|ing)?|pair(?:ed|s|ing)?)\\b[^.;]{0,60}\\b(?:new|additional|fresh|extra|further|more|separate|independent|other|own)\\s+${AUGMENT_DATA_NOUNS}\\b`,
      "i",
    ),
  },
  {
    label: "combined with new or additional data",
    re: new RegExp(
      `\\b(?:plus|along\\s+with|alongside|together\\s+with|combined\\s+with|merged\\s+with|pooled\\s+with|supplemented\\s+with|augmented\\s+with|in\\s+addition\\s+to|as\\s+well\\s+as)\\s+(?:\\d+\\s+|our\\s+|the\\s+|some\\s+|several\\s+|many\\s+|an?\\s+)?(?:new|additional|fresh|extra|further|more|separate|independent|other|own)\\s+${AUGMENT_DATA_NOUNS}\\b`,
      "i",
    ),
  },
];

function findPartialReuseReason(sentenceText: string): string | null {
  for (const pattern of PARTIAL_REUSE_PATTERNS) {
    const match = pattern.re.exec(sentenceText);
    if (match) {
      return `${pattern.label} "${match[0]}"`;
    }
  }
  return null;
}

// Explicit single-word active reuse verbs (objects must still be observation/data nouns).
const ACTIVE_REUSE_VERBS = new Set([
  "reuse",
  "reused",
  "reuses",
  "reusing",
  "re-use",
  "re-used",
  "re-uses",
  "re-using",
  "reanalyze",
  "reanalyzed",
  "reanalyzes",
  "reanalyzing",
  "reanalyse",
  "reanalysed",
  "reanalyses",
  "reanalysing",
  "re-analyze",
  "re-analyzed",
  "re-analyse",
  "re-analysed",
  "reprocess",
  "reprocessed",
  "reprocesses",
  "reprocessing",
  "re-process",
  "re-processed",
  "reexamine",
  "reexamined",
  "reexamines",
  "reexamining",
  "re-examine",
  "re-examined",
  "use",
  "used",
  "uses",
  "using",
  "analyze",
  "analyzed",
  "analyzes",
  "analyzing",
  "analyse",
  "analysed",
  "analyses",
  "analysing",
  "take",
  "taken",
  "takes",
  "taking",
  "obtain",
  "obtained",
  "obtains",
  "obtaining",
  "draw",
  "drawn",
  "draws",
  "drawing",
  "extract",
  "extracted",
  "extracts",
  "extracting",
  "derive",
  "derived",
  "derives",
  "deriving",
  "retrieve",
  "retrieved",
  "retrieves",
  "retrieving",
  "download",
  "downloaded",
  "downloads",
  "downloading",
  "adopt",
  "adopted",
  "adopts",
  "adopting",
  "utilize",
  "utilized",
  "utilizes",
  "utilizing",
  "utilise",
  "utilised",
  "utilises",
  "utilising",
]);

// Two-word active reuse verb/nominal phrases.
const ACTIVE_REUSE_VERB_BIGRAMS = new Set([
  "based on",
  "base on",
  "bases on",
  "basing on",
  "draws on",
  "draw on",
  "drew on",
  "drawing on",
  "relies on",
  "rely on",
  "relied on",
  "relying on",
  "reanalysis of",
  "re-analysis of",
  "reprocessing of",
  "re-processing of",
  "reuse of",
  "re-use of",
]);

// Passive reuse participles allowed directly after auxiliary be-verbs (is/are/was/were/been).
const PASSIVE_REUSE_PARTICIPLES = new Set([
  "reused",
  "re-used",
  "reanalyzed",
  "reanalysed",
  "re-analyzed",
  "re-analysed",
  "reprocessed",
  "re-processed",
  "reexamined",
  "re-examined",
  "used",
  "analyzed",
  "analysed",
  "adopted",
  "utilized",
  "utilised",
]);

const PASSIVE_AUXILIARIES = new Set(["is", "are", "was", "were", "been"]);

// Explicit observation/data nouns required in the object slot of a reuse statement.
// Methods-only nouns (method, pipeline, code, model, protocol, algorithm, etc.) are intentionally absent.
const OBSERVATION_NOUNS = new Set([
  "observation",
  "observations",
  "data",
  "dataset",
  "datasets",
  "measurement",
  "measurements",
  "transit",
  "transits",
  "spectrum",
  "spectra",
  "lightcurve",
  "lightcurves",
  "recording",
  "recordings",
  "sample",
  "samples",
  "reading",
  "readings",
  "timeseries",
  "record",
  "records",
  "exposure",
  "exposures",
  "run",
  "runs",
  "epoch",
  "epochs",
]);

const OBSERVATION_NOUN_BIGRAMS = new Set([
  "data set",
  "data sets",
  "light curve",
  "light curves",
  "time series",
  "raw data",
  "survey data",
  "catalog data",
  "archive data",
  "archival data",
]);

const METHOD_ONLY_NOUNS = new Set([
  "method",
  "methods",
  "methodology",
  "model",
  "models",
  "pipeline",
  "pipelines",
  "code",
  "script",
  "scripts",
  "software",
  "algorithm",
  "algorithms",
  "protocol",
  "protocols",
  "procedure",
  "procedures",
  "technique",
  "techniques",
  "approach",
  "approaches",
  "framework",
  "frameworks",
  "workflow",
  "workflows",
  "calibration",
  "equation",
  "equations",
  "formula",
  "formulas",
  "architecture",
  "parameter",
  "parameters",
  "hyperparameter",
  "hyperparameters",
  "setting",
  "settings",
  "assumption",
  "assumptions",
  "criteria",
  "criterion",
  "definition",
  "definitions",
  "metric",
  "metrics",
  "notation",
  "template",
  "templates",
  "experiment",
  "experiments",
  "figure",
  "figures",
  "table",
  "tables",
]);

const DISTINCT_DATA_MODIFIERS = new Set([
  "new",
  "fresh",
  "independent",
  "independently",
  "different",
  "separate",
  "distinct",
  "another",
  "other",
  "own",
  "simulated",
  "synthetic",
  "mock",
  "hypothetical",
  "additional",
  "alternative",
  "comparable",
  "control",
  "baseline",
]);

const SOURCE_PREPOSITIONS = new Set(["from", "of", "in", "by"]);

const SOURCE_PARTICIPLES = new Set([
  "reported",
  "published",
  "collected",
  "captured",
  "recorded",
  "released",
  "archived",
  "presented",
  "obtained",
  "taken",
  "described",
  "available",
  "provided",
  "shared",
  "compiled",
  "gathered",
  "measured",
  "observed",
  "acquired",
]);

const SOURCE_LEAD_ADVERBS = new Set(["originally", "first", "previously", "initially"]);

const SOURCE_BRIDGE_WORDS = new Set([
  "the",
  "this",
  "that",
  "original",
  "prior",
  "previous",
  "earlier",
  "cited",
  "paper",
  "study",
  "article",
  "report",
  "work",
  "publication",
  "preprint",
  "ref",
  "reference",
  "source",
  "analysis",
]);

const SAFE_OBJECT_DETERMINERS = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "same",
  "original",
  "existing",
  "underlying",
  "primary",
  "raw",
  "archival",
  "published",
  "public",
  "exact",
  "corresponding",
  "prior",
  "previous",
  "earlier",
  "identical",
  "reported",
  "shared",
  "recorded",
  "captured",
  "observed",
  "collected",
  "acquired",
  "measured",
  "single",
  "specific",
  "event",
  "obs",
  "id",
]);

const SAFE_POST_NOUN_FILLERS = new Set(["and", "also", "reported", "published", "described", "collected", "captured", "recorded", "originally", "first", "as", "in", "event", "obs", "id"]);

const GENERIC_SOURCE_LABELS = new Set([
  "paper",
  "the paper",
  "this paper",
  "that paper",
  "previous paper",
  "prior paper",
  "original paper",
  "study",
  "the study",
  "this study",
  "that study",
  "previous study",
  "prior study",
  "original study",
  "article",
  "the article",
  "report",
  "the report",
  "work",
  "previous work",
  "prior work",
  "analysis",
  "previous analysis",
  "dataset",
  "observation",
  "source",
  "it",
  "them",
  "there",
]);

const SENTENCE_ABBREVIATIONS = new Set([
  "al",
  "fig",
  "figs",
  "eq",
  "eqs",
  "p",
  "pp",
  "ref",
  "refs",
  "vs",
  "no",
  "dr",
  "prof",
  "mr",
  "mrs",
  "ms",
  "st",
  "sec",
  "tab",
  "vol",
  "ed",
  "approx",
  "e.g",
  "i.e",
]);

const TARGET_SENTINEL = "__sift_target_label__";

const DOI_EXTRACT_RE = /\b(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)\b/gi;
const ARXIV_EXTRACT_RE = /\barxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+\/\d{7}(?:v\d+)?)\b/gi;
const URL_EXTRACT_RE = /\bhttps?:\/\/[^\s"'<>()\[\]{}]+/gi;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidSourceRevisionId(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  if (value !== value.trim()) return false;
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return false;
  return true;
}

function normalizeValue(value: string): string {
  return normalizeMatchText(value).toLowerCase();
}

function uniqueSorted(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9]/i.test(ch);
}

function hasIdentifierShape(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return true;
  if (/^doi:\s*10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(trimmed)) return true;
  if (/\b10\.\d{4,9}\/[-._;()/:a-z0-9]+\b/i.test(trimmed)) return true;
  if (/\barxiv:\s*(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+\/\d{7}(?:v\d+)?)\b/i.test(trimmed)) return true;
  if (/\b[0-9]{4}\.[0-9]{4,5}(?:v\d+)?\b/i.test(trimmed)) return true;
  if (/\b(?:isbn|issn|pmid|pmcid):?\s*[a-z0-9\-]+\b/i.test(trimmed)) return true;
  if (/[0-9]/.test(trimmed) && /[a-z]/i.test(trimmed)) return true;
  if (/[A-Z]{2,}[-_][A-Z0-9]+/.test(trimmed)) return true;
  return false;
}

function isStrictSourceIdLike(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    /^https?:\/\/\S+$/i.test(trimmed) ||
    /^(?:doi:\s*)?10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(trimmed) ||
    /^arxiv:\s*(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+\/\d{7}(?:v\d+)?)$/i.test(trimmed)
  );
}

function isGenericSourceLabel(value: string): boolean {
  const normalized = normalizeValue(value);
  if (!normalized) return true;
  if (GENERIC_SOURCE_LABELS.has(normalized)) return true;
  if (!hasIdentifierShape(value)) {
    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length <= 4) return true;
  }
  return false;
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.,;:!?)\]]+$/g, "").trim();
}

function normalizeIdentifierForCompare(value: string): string {
  const cleaned = stripTrailingPunctuation(normalizeValue(value));
  if (!cleaned) return "";

  // DOI URL or doi: prefix -> canonical lowercase DOI.
  const doiMatch = cleaned.match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)(10\.\d{4,9}\/[-._;()/:a-z0-9]+)$/i);
  if (doiMatch) return doiMatch[1].toLowerCase();

  // arXiv prefix -> preserve version suffix so v1 != v2.
  const arxivMatch = cleaned.match(/^arxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+\/\d{7}(?:v\d+)?)$/i);
  if (arxivMatch) return `arxiv:${arxivMatch[1].toLowerCase()}`;

  // Ordinary HTTP(S) URL: drop fragment and trailing slash for exact comparison.
  if (/^https?:\/\//i.test(cleaned)) {
    const noFrag = cleaned.split("#")[0] ?? cleaned;
    return noFrag.endsWith("/") ? noFrag.slice(0, -1) : noFrag;
  }

  return cleaned;
}

function extractSourceIdentifiers(text: string): string[] {
  const found = new Set<string>();
  const normalized = normalizeValue(text);

  // DOIs (including doi: and doi.org URL forms).
  for (const m of normalized.matchAll(DOI_EXTRACT_RE)) {
    const core = stripTrailingPunctuation(m[1] ?? "");
    if (core) found.add(core.toLowerCase());
  }

  // arXiv IDs (preserving version suffix).
  for (const m of normalized.matchAll(ARXIV_EXTRACT_RE)) {
    const core = stripTrailingPunctuation(m[1] ?? "");
    if (core) found.add(`arxiv:${core.toLowerCase()}`);
  }

  // Non-DOI HTTP(S) URLs.
  for (const m of normalized.matchAll(URL_EXTRACT_RE)) {
    const raw = stripTrailingPunctuation(m[0] ?? "");
    if (!raw) continue;
    const norm = normalizeIdentifierForCompare(raw);
    if (norm) found.add(norm);
  }

  return [...found];
}

function findValueMatches(text: string, value: string): Span[] {
  const needle = normalizeValue(value);
  if (!needle) return [];

  const startsWithWord = isWordChar(needle[0]);
  const endsWithWord = isWordChar(needle[needle.length - 1]);
  const idLike = !/\s/.test(needle) && (hasIdentifierShape(value) || /[-_/]/.test(needle));

  const out: Span[] = [];
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx === -1) break;
    const end = idx + needle.length;
    const prev = idx > 0 ? text[idx - 1] : undefined;
    const next = end < text.length ? text[end] : undefined;
    const next2 = end + 1 < text.length ? text[end + 1] : undefined;

    let ok = true;
    if (startsWithWord && isWordChar(prev)) ok = false;
    if (endsWithWord && isWordChar(next)) ok = false;

    if (ok && idLike) {
      // Prevent prefix/suffix collisions like T-1 vs T-10 or 10.1234/a.2024 vs 10.1234/a.2024/v2.
      if (prev === "/" || prev === "-" || prev === "_") ok = false;
      if (next === "/" || next === "-" || next === "_") {
        if (isWordChar(next2)) ok = false;
      }
      if (next === "." && isWordChar(next2)) ok = false;
    }

    if (ok) {
      out.push({ start: idx, end });
      from = end;
    } else {
      from = idx + 1;
    }
  }
  return out;
}

function splitSentences(text: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;

    if (ch === ";" || ch === "\n") {
      if (i > start && text.slice(start, i).trim().length > 0) {
        spans.push({ start, end: i });
      }
      start = i + 1;
      continue;
    }

    if (ch === "." || ch === "!" || ch === "?") {
      const next = text[i + 1];
      const nextIsBoundary = next === undefined || /\s/.test(next);
      if (!nextIsBoundary) continue;

      if (ch === ".") {
        const before = text.slice(start, i);
        const tokenMatch = before.match(/([a-z0-9.]+)$/i);
        const prevToken = (tokenMatch?.[1] ?? "").toLowerCase();
        if (SENTENCE_ABBREVIATIONS.has(prevToken)) continue;
        // Single uppercase/lowercase initial like "J. Smith".
        if (prevToken.length === 1 && /[a-z]/.test(prevToken)) continue;
      }

      const end = i + 1;
      if (text.slice(start, end).trim().length > 0) {
        spans.push({ start, end });
      }
      start = end;
    }
  }

  if (start < text.length && text.slice(start).trim().length > 0) {
    spans.push({ start, end: text.length });
  }
  return spans.length > 0 ? spans : [{ start: 0, end: text.length }];
}

function containingSentence(text: string, span: Span): Span {
  const sentences = splitSentences(text);
  for (const s of sentences) {
    if (span.start >= s.start && span.end <= s.end) return s;
  }
  return { start: 0, end: text.length };
}

function textContainsCue(text: string, cues: readonly string[]): boolean {
  return cues.some((cue) => {
    const normalizedCue = normalizeValue(cue);
    if (!normalizedCue) return false;
    if (normalizedCue === "?") return text.includes("?");
    const matches = findValueMatches(text, normalizedCue);
    if (normalizedCue === "no") {
      // Do not treat the abbreviation "no. <number>" (e.g. "observation no. 2") as negation.
      return matches.some((m) => !/^\.\s*\d/.test(text.slice(m.end)));
    }
    return matches.length > 0;
  });
}

function hasDisqualifyingContext(text: string, match: Span): boolean {
  const sentence = containingSentence(text, match);
  const sentenceText = text.slice(sentence.start, sentence.end);
  if (textContainsCue(sentenceText, NEGATION_PHRASES)) return true;
  if (textContainsCue(sentenceText, STRICT_AMBIGUITY_PHRASES)) return true;

  // Keep modal/hedge cues scoped to the local clause around the match inside the same sentence
  // so a hedge about a downstream result in a separate clause does not void a grounded field.
  const relStart = match.start - sentence.start;
  const relEnd = match.end - sentence.start;
  let clauseStart = 0;
  let clauseEnd = sentenceText.length;
  for (const delim of [",", " and found ", " but ", " however ", " although ", " though ", " whereas ", " while "]) {
    const before = sentenceText.lastIndexOf(delim, Math.max(0, relStart - 1));
    if (before !== -1 && before + delim.length > clauseStart) {
      clauseStart = before + delim.length;
    }
    const after = sentenceText.indexOf(delim, relEnd);
    if (after !== -1 && after < clauseEnd) {
      clauseEnd = after;
    }
  }
  const clauseText = sentenceText.slice(clauseStart, clauseEnd);
  return textContainsCue(clauseText, LOCAL_AMBIGUITY_PHRASES);
}

function findGroundedMatches(
  proposal: PreparedProposal,
  value: string,
): Array<{ entryIndex: number; match: Span; text: string }> {
  const normalized = normalizeValue(value);
  if (!normalized) return [];
  const out: Array<{ entryIndex: number; match: Span; text: string }> = [];
  for (let entryIndex = 0; entryIndex < proposal.entries.length; entryIndex++) {
    const text = proposal.entries[entryIndex].text;
    const matches = findValueMatches(text, normalized);
    for (const match of matches) {
      if (hasDisqualifyingContext(text, match)) continue;
      out.push({ entryIndex, match, text });
    }
  }
  return out;
}

function groundedInAnchors(
  proposal: PreparedProposal,
  field: keyof ObservationProposal,
  value: string | undefined,
  options?: { requireIdentifier?: boolean; rejectGenericSourceLabel?: boolean },
): { ok: true } | { ok: false; reason: string } {
  if (!isNonEmptyString(value)) return { ok: true };
  const normalized = normalizeValue(value);
  if (!normalized) {
    return { ok: false, reason: `${proposal.side} ${String(field)} is empty after normalization.` };
  }
  if (options?.rejectGenericSourceLabel && isGenericSourceLabel(value)) {
    return {
      ok: false,
      reason: `${proposal.side} ${String(field)} is generic and not a grounded citation identifier.`,
    };
  }
  if (options?.requireIdentifier && !hasIdentifierShape(value)) {
    return {
      ok: false,
      reason: `${proposal.side} ${String(field)} is not a grounded citation identifier.`,
    };
  }

  for (const entry of proposal.entries) {
    const matches = findValueMatches(entry.text, normalized);
    for (const match of matches) {
      if (hasDisqualifyingContext(entry.text, match)) continue;
      return { ok: true };
    }
  }

  const anyMatch = proposal.entries.some((entry) => findValueMatches(entry.text, normalized).length > 0);
  if (anyMatch) {
    return {
      ok: false,
      reason: `${proposal.side} ${String(field)} appears only in an ambiguous or negated anchor context.`,
    };
  }
  return {
    ok: false,
    reason: `${proposal.side} ${String(field)} is not grounded in verified direct anchors.`,
  };
}

function collectAnchors(
  proposal: ObservationProposal,
  side: ProposalSide,
  anchorsById: ReadonlyMap<string, Anchor>,
): { ok: true; prepared: PreparedProposal } | { ok: false; reason: string } {
  if (!isValidSourceRevisionId(proposal.sourceRevisionId)) {
    return { ok: false, reason: `${side} sourceRevisionId is missing or invalid.` };
  }
  if (!Array.isArray(proposal.anchorIds) || proposal.anchorIds.length === 0) {
    return { ok: false, reason: `${side} anchorIds must contain at least one anchor.` };
  }
  if (proposal.anchorIds.some((id) => !isNonEmptyString(id))) {
    return { ok: false, reason: `${side} anchorIds contains an empty anchor id.` };
  }

  const seen = new Set<string>();
  const anchors: Anchor[] = [];
  const entries: TextEntry[] = [];
  for (const id of proposal.anchorIds) {
    if (seen.has(id)) {
      return { ok: false, reason: `${side} anchorIds contains duplicate anchor ${id}.` };
    }
    seen.add(id);
    const anchor = anchorsById.get(id);
    if (!anchor) {
      return { ok: false, reason: `${side} anchor ${id} was not found.` };
    }
    if (anchor.sourceRevisionId !== proposal.sourceRevisionId) {
      return {
        ok: false,
        reason: `${side} anchor ${id} belongs to ${anchor.sourceRevisionId}, not ${proposal.sourceRevisionId}.`,
      };
    }
    if (anchor.verification !== "verified") {
      return { ok: false, reason: `${side} anchor ${id} is not verified.` };
    }
    if (anchor.access !== "direct") {
      return { ok: false, reason: `${side} anchor ${id} is not direct evidence.` };
    }
    if (!anchor.locator || typeof anchor.locator !== "object") {
      return { ok: false, reason: `${side} anchor ${id} is missing a valid locator.` };
    }
    const rawText = anchor.rawExcerpt || anchor.normalizedMatch || "";
    const rawCased = normalizeMatchText(anchor.rawExcerpt || "");
    const matchCased = normalizeMatchText(anchor.normalizedMatch || "");
    const casedText = rawCased || matchCased;
    const text = casedText.toLowerCase();
    if (!text) {
      return { ok: false, reason: `${side} anchor ${id} has empty excerpt text.` };
    }
    anchors.push(anchor);
    entries.push({ anchorId: anchor.id, rawText, casedText, text });
  }

  return { ok: true, prepared: { side, proposal, anchors, entries } };
}

function groundedFieldValuesMatch(left?: string, right?: string): boolean {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  return normalizeValue(left) === normalizeValue(right);
}

function groundedFieldValuesConflict(left?: string, right?: string): boolean {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  return normalizeValue(left) !== normalizeValue(right);
}

function citedSourceIdentityMatches(label: string, cited: PreparedProposal): boolean {
  const labelId = normalizeIdentifierForCompare(label);
  if (!labelId) return false;

  const labelIsStrictId = isStrictSourceIdLike(label);
  for (const entry of cited.entries) {
    // Prefer exact normalized identifier matching against identifiers extracted from
    // the cited source's own verified direct anchor text (independent evidence).
    const citedIds = extractSourceIdentifiers(entry.text);
    if (citedIds.includes(labelId)) return true;

    // For non-DOI/non-arXiv/non-URL identifier-shaped labels (e.g. a report code),
    // require a strict boundary-checked match in an unnegated/unambiguous context.
    if (!labelIsStrictId) {
      const matches = findValueMatches(entry.text, label);
      for (const match of matches) {
        if (!hasDisqualifyingContext(entry.text, match)) return true;
      }
    }
  }
  return false;
}

function findConflictingIdentifiersInSentence(
  sentenceText: string,
  label: string,
  claimerSourceRevisionId: string,
): string | null {
  const labelId = normalizeIdentifierForCompare(label);
  const claimerId = normalizeIdentifierForCompare(claimerSourceRevisionId);
  const ids = extractSourceIdentifiers(sentenceText);
  const conflicting = ids.filter((id) => id !== labelId && id !== claimerId);
  if (conflicting.length > 0) {
    return conflicting[0];
  }
  return null;
}

function tokenizeSentenceWithTarget(
  sentenceText: string,
  targetRelSpan: Span,
): { tokens: Token[]; targetIndex: number } {
  const tokens: Token[] = [];
  const pushTextTokens = (segment: string, offset: number) => {
    const re = /#?[a-z0-9]+(?:[-_./:][a-z0-9]+)*/gi;
    for (const m of segment.matchAll(re)) {
      const raw = m[0] ?? "";
      const start = offset + (m.index ?? 0);
      tokens.push({ text: raw.toLowerCase(), start, end: start + raw.length });
    }
  };

  pushTextTokens(sentenceText.slice(0, targetRelSpan.start), 0);
  const targetIndex = tokens.length;
  tokens.push({
    text: TARGET_SENTINEL,
    start: targetRelSpan.start,
    end: targetRelSpan.end,
  });
  pushTextTokens(sentenceText.slice(targetRelSpan.end), targetRelSpan.end);
  return { tokens, targetIndex };
}

function isIdLikePostNounToken(lowerToken: string, rawToken: string): boolean {
  if (SAFE_POST_NOUN_FILLERS.has(lowerToken)) return true;
  if (POST_NOUN_ID_INTRODUCERS.has(lowerToken)) return true;
  if (lowerToken.startsWith("#") && /\d/.test(lowerToken)) return true;
  if (/[0-9]/.test(lowerToken) && /[a-z]/i.test(lowerToken)) return true;
  if (/^\d+(?:[-_./:]\d+)*$/.test(lowerToken)) return true;
  if (/^[A-HJ-Z]$/.test(rawToken)) return true;
  if (/^(?:II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/.test(rawToken)) return true;
  return false;
}

const POST_NOUN_ID_INTRODUCERS = new Set(["no", "num", "number", "code", "label", "ref", "index", "idx", "tag", "or", "to", "through", "thru"]);

type IdCategory = "event" | "dataset" | "sample";

interface ScopedIdentities {
  eventIds: string[];
  datasetIds: string[];
  sampleIds: string[];
  rawByNorm: Map<string, string>;
}

const EVENT_ID_KEYWORD_RE =
  /\b(data\s+sets?|light\s+curves?|observations?|obs|events?|evt|transits?|datasets?|measurements?|recordings?|spectra|spectrum|lightcurves?|exposures?|epochs?|readings?|records?|runs?|visits?|scans?|sessions?|samples?|specimens?|batch(?:es)?)\b/gi;

const DATASET_KEYWORDS = new Set(["dataset", "datasets", "data set", "data sets"]);
const SAMPLE_KEYWORDS = new Set(["sample", "samples", "specimen", "specimens", "batch", "batches"]);

const EVENT_ID_FILLERS = new Set(["id", "ids", "no", "num", "number", "code", "label", "ref", "index", "idx", "tag"]);

const EVENT_ID_STOPWORDS = new Set([
  "a", "an", "the", "of", "on", "in", "at", "from", "for", "by", "with", "to", "as", "into", "over", "under", "about", "after", "before", "during", "between", "within", "without", "through", "thru",
  "is", "are", "was", "were", "be", "been", "being", "has", "have", "had", "do", "does", "did", "can", "could", "may", "might", "will", "would", "shall", "should", "must",
  "that", "this", "these", "those", "it", "its", "their", "our", "your", "his", "her", "we", "they", "you", "and", "or", "but", "not", "no", "nor", "neither", "both", "each", "all", "any", "some", "such", "same", "other", "another", "new", "old", "prior", "previous", "earlier", "later", "original", "existing", "own", "separate", "distinct", "independent", "different", "only", "also", "then", "here", "there", "where", "when", "while", "which", "who", "whom", "whose", "what",
  "data", "dataset", "datasets", "observation", "observations", "obs", "event", "events", "evt", "transit", "transits", "sample", "samples", "specimen", "specimens", "batch", "batches", "measurement", "measurements", "recording", "recordings", "spectrum", "spectra", "lightcurve", "lightcurves", "curve", "curves", "exposure", "exposures", "epoch", "epochs", "reading", "readings", "record", "records", "run", "runs", "visit", "visits", "scan", "scans", "session", "sessions", "series", "set", "sets", "log", "logs", "file", "files", "table", "tables", "figure", "figures", "paper", "study", "report", "analysis", "method", "methods", "model", "models", "pipeline", "code", "result", "results",
  "reported", "published", "collected", "recorded", "captured", "measured", "observed", "acquired", "obtained", "taken", "derived", "extracted", "downloaded", "retrieved", "used", "reused", "reusing", "analyzed", "analysed", "reanalyzed", "reanalysed", "reprocessed", "shown", "listed", "given", "found", "described", "presented", "released", "archived", "available", "provided", "shared", "compiled", "gathered", "performed", "conducted", "made", "done", "based", "driven", "time", "size", "keeping", "specific", "single", "multiple", "several", "many", "few", "first", "second", "third", "last", "next", "final",
]);

const EVENT_ID_UNITS = new Set([
  "s", "ms", "us", "ns", "sec", "secs", "second", "seconds", "min", "mins", "minute", "minutes",
  "hr", "hrs", "hour", "hours", "day", "days", "week", "weeks", "month", "months", "year", "years", "yr", "yrs",
  "m", "cm", "mm", "um", "nm", "pm", "km", "g", "kg", "mg", "hz", "khz", "mhz", "ghz",
  "db", "ppm", "ppb", "k", "c", "f", "ev", "kev", "mev", "gev", "j", "kj", "w", "mw", "v", "pa", "kpa", "mpa", "bar", "mbar",
  "deg", "rad", "arcsec", "arcmin", "pc", "ly", "au", "sigma", "fold", "times", "percent",
  "panel", "panels", "trial", "trials", "subject", "subjects", "patient", "patients", "participant", "participants",
  "item", "items", "row", "rows", "point", "points", "frame", "frames", "bin", "bins", "channel", "channels", "pixel", "pixels",
  "star", "stars", "planet", "planets", "galaxy", "galaxies", "utc", "gmt", "am", "pm",
]);

function classifyKeyword(keyword: string): IdCategory {
  const norm = keyword.toLowerCase().replace(/\s+/g, " ").trim();
  if (DATASET_KEYWORDS.has(norm)) return "dataset";
  if (SAMPLE_KEYWORDS.has(norm)) return "sample";
  return "event";
}

function normalizeEventId(value: string | undefined): string | null {
  if (!isNonEmptyString(value)) return null;
  let cleaned = stripTrailingPunctuation(normalizeValue(value));
  cleaned = cleaned.replace(/^#+/, "").trim();
  return cleaned || null;
}

function maskSourceIdentifiers(text: string): string {
  let chars = text.split("");
  const maskRange = (start: number, end: number) => {
    for (let i = start; i < end && i < chars.length; i++) chars[i] = " ";
  };
  for (const re of [DOI_EXTRACT_RE, ARXIV_EXTRACT_RE, URL_EXTRACT_RE]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m.index !== undefined) maskRange(m.index, m.index + m[0].length);
    }
  }
  return chars.join("");
}

function isIsoOrCompactDateToken(token: string): boolean {
  const iso = token.match(/^(\d{4})[-\/](\d{2})[-\/](\d{2})$/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
  }
  const compact = token.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    return year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
  }
  return false;
}

function isSingleValidEventId(raw: string, hadMarker: boolean, nextWord: string): boolean {
  const cleaned = stripTrailingPunctuation(raw.trim());
  if (!cleaned) return false;
  const hasHash = cleaned.startsWith("#");
  const effectiveMarker = hadMarker || hasHash;
  const body = cleaned.replace(/^#+/, "");
  if (!body) return false;
  const lower = body.toLowerCase();

  // Single uppercase letter identifier (A..Z except pronoun I unless explicitly marked)
  // must be checked before lowercase stopword filtering so "observation A" != "observation a".
  if (/^[A-HJ-Z]$/.test(body)) {
    return true;
  }
  if (body === "I" && effectiveMarker) {
    return true;
  }

  if (EVENT_ID_STOPWORDS.has(lower)) return false;
  if (isIsoOrCompactDateToken(body)) return false;
  if (/^\d+(?:st|nd|rd|th)$/i.test(body)) return false;
  if (/^[234]d$/i.test(body)) return false;

  const hasDigit = /\d/.test(body);
  const hasLetter = /[a-z]/i.test(body);
  const nextLower = nextWord.toLowerCase();

  // Pure numeric token
  if (/^\d+$/.test(body)) {
    if (nextLower && EVENT_ID_UNITS.has(nextLower)) return false;
    if (effectiveMarker) return body.length <= 12;
    if (body.length > 6) return false;
    const num = Number(body);
    if (body.length === 4 && num >= 1900 && num <= 2099) return false;
    return true;
  }

  // Decimal-only numbers like 4.2 or 0.85 are usually measurements unless explicitly marked.
  if (/^\d+\.\d+$/.test(body)) {
    return effectiveMarker;
  }

  // Time-of-day like 12:30 UTC
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(body) && (nextLower === "utc" || nextLower === "gmt" || nextLower === "am" || nextLower === "pm" || nextLower === "z")) {
    return false;
  }

  // Alphanumeric ID (T-001, T001, T.001, EVT:2024_02, DS-77, K2-OBS-1, BATCH-A1, S-100, S3, run_42, etc.)
  if (hasDigit && hasLetter) {
    return true;
  }

  // Digit-separator-digit code (2024-01, 2024-001, 2024/01, 2024_02, 12-34)
  if (/^\d+(?:[-_./:]\d+)+$/.test(body)) {
    return true;
  }

  // Uppercase Roman numeral identifier (II..XII)
  if (/^(?:II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/.test(body)) {
    return true;
  }

  // Other short uppercase code only when preceded by an explicit ID marker (id:, code:, no., #)
  if (effectiveMarker && /^[A-Z][A-Z0-9]{1,7}$/.test(body)) {
    return true;
  }

  return false;
}

function expandEventIdToken(raw: string, hadMarker: boolean, nextWord: string): string[] {
  const cleaned = stripTrailingPunctuation(raw.trim());
  if (!cleaned) return [];
  if (isIsoOrCompactDateToken(cleaned.replace(/^#+/, ""))) return [];

  // Split slash-separated multi-event references (e.g. T-001/T-002, S1/S2, OBS-10/11, 1/2)
  // while keeping single slash IDs (e.g. TR/01, 2024/01).
  if (cleaned.includes("/")) {
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /\d/.test(p))) {
      const anyHasLetter = parts.some((p) => /[a-z]/i.test(p));
      const looksLikeYearSeq =
        parts.length === 2 && /^\d{4}$/.test(parts[0]) && /^\d{1,3}$/.test(parts[1]) && !cleaned.startsWith("#");
      if (!looksLikeYearSeq && (anyHasLetter || parts.every((p) => /^\d{1,3}$/.test(p)))) {
        const out: string[] = [];
        for (const p of parts) {
          if (isSingleValidEventId(p, hadMarker || parts.length >= 2, nextWord)) {
            out.push(p);
          } else {
            return isSingleValidEventId(cleaned, hadMarker, nextWord) ? [cleaned] : [];
          }
        }
        return out;
      }
    }
  }

  return isSingleValidEventId(cleaned, hadMarker, nextWord) ? [cleaned] : [];
}

function extractScopedIdentities(rawText: string): ScopedIdentities {
  const eventSet = new Set<string>();
  const datasetSet = new Set<string>();
  const sampleSet = new Set<string>();
  const rawByNorm = new Map<string, string>();

  const recordId = (category: IdCategory, rawId: string) => {
    const display = stripTrailingPunctuation(rawId.trim()).replace(/^#+/, "");
    const norm = normalizeEventId(display);
    if (!norm) return;
    if (!rawByNorm.has(norm)) rawByNorm.set(norm, display);
    if (category === "dataset") datasetSet.add(norm);
    else if (category === "sample") sampleSet.add(norm);
    else eventSet.add(norm);
  };

  const masked = maskSourceIdentifiers(rawText);
  EVENT_ID_KEYWORD_RE.lastIndex = 0;
  let consumedUntil = 0;

  for (const m of masked.matchAll(EVENT_ID_KEYWORD_RE)) {
    const startIdx = m.index ?? -1;
    if (startIdx < 0 || startIdx < consumedUntil) continue;
    const prevCh = startIdx > 0 ? masked[startIdx - 1] : undefined;
    if (prevCh === "-" || prevCh === "_" || prevCh === "/" || prevCh === ":" || isWordChar(prevCh)) continue;

    const keyword = m[1] ?? "";
    const category = classifyKeyword(keyword);
    let pos = startIdx + keyword.length;

    // Handle standalone prefixed IDs like "OBS-7781", "EVT_01", "BATCH-A1" directly without splitting prefix.
    if (masked[pos] === "-" || masked[pos] === "_") {
      const wholeMatch = masked.slice(startIdx).match(/^([A-Za-z]+(?:[-_./:][A-Za-z0-9]+)+)/);
      if (wholeMatch) {
        const rawWhole = stripTrailingPunctuation(wholeMatch[1]);
        const nextWordMatch = masked.slice(startIdx + wholeMatch[1].length).match(/^\s+([A-Za-z]+)/);
        const expanded = expandEventIdToken(rawWhole, false, nextWordMatch?.[1] ?? "");
        if (expanded.length > 0) {
          for (const id of expanded) recordId(category, id);
          pos = startIdx + wholeMatch[1].length;
        } else {
          continue;
        }
      } else {
        continue;
      }
    } else {
      // Optional abbreviation period after "obs." or "evt."
      const kwLower = keyword.toLowerCase();
      if ((kwLower === "obs" || kwLower === "evt") && masked[pos] === ".") {
        pos += 1;
      }

      // Require separator between keyword and following token.
      const sepMatch = masked.slice(pos).match(/^(?:\s*[:=#]\s*|\s+)/);
      if (!sepMatch) continue;
      let hadMarker = /[:=#]/.test(sepMatch[0]);
      pos += sepMatch[0].length;

      // Consume up to 2 optional ID filler tokens ("ID:", "no.", "number", "code", etc.).
      for (let f = 0; f < 2; f++) {
        const fillerMatch = masked.slice(pos).match(/^([A-Za-z]+)(\.?\s*[:=#]?\s*|\s+)/);
        if (!fillerMatch) break;
        const wordLower = fillerMatch[1].toLowerCase();
        if (!EVENT_ID_FILLERS.has(wordLower)) break;
        if (!fillerMatch[2]) break;
        hadMarker = true;
        pos += fillerMatch[0].length;
      }

      // Optional opening bracket/paren directly before the first ID.
      if (masked[pos] === "(" || masked[pos] === "[") {
        pos += 1;
      }

      // Read the first ID token.
      const firstMatch = masked.slice(pos).match(/^(#?[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)*)/);
      if (!firstMatch) continue;
      const firstRaw = firstMatch[1];
      const afterFirst = pos + firstRaw.length;
      const nextWordMatch = masked.slice(afterFirst).match(/^\s+([A-Za-z]+)/);
      const expandedFirst = expandEventIdToken(firstRaw, hadMarker, nextWordMatch?.[1] ?? "");
      if (expandedFirst.length === 0) continue;
      for (const id of expandedFirst) recordId(category, id);
      pos = afterFirst;
    }

    // Consume list/range continuations: ", T-002", "and T-002", "or T-002", "–T-002", "to T-002", "/ T-002".
    for (let item = 0; item < 12; item++) {
      const connMatch = masked
        .slice(pos)
        .match(/^\s*(?:,\s*(?:and|or)\b|(?:,|&|\/|\u2013|\u2014|\band\b|\bor\b|\bto\b|\bthrough\b|\bthru\b))\s*(?:\(\s*)?/i);
      if (!connMatch) break;
      const nextPos = pos + connMatch[0].length;
      const nextMatch = masked.slice(nextPos).match(/^(#?[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)*)/);
      if (!nextMatch) break;
      const nextRaw = nextMatch[1];
      const afterNext = nextPos + nextRaw.length;
      const lookahead = masked.slice(afterNext).match(/^\s+([A-Za-z]+)/);
      const expandedNext = expandEventIdToken(nextRaw, false, lookahead?.[1] ?? "");
      if (expandedNext.length === 0) break;
      for (const id of expandedNext) recordId(category, id);
      pos = afterNext;
    }
    if (pos > consumedUntil) consumedUntil = pos;
  }

  return {
    eventIds: [...eventSet].sort(),
    datasetIds: [...datasetSet].sort(),
    sampleIds: [...sampleSet].sort(),
    rawByNorm,
  };
}

function rawSliceForLowerNormalized(entry: TextEntry, span: Span): string {
  if (entry.rawText) {
    const map = normalizeTextWithMap(entry.rawText);
    if (
      map.normalized.length === entry.text.length &&
      map.normalized.toLowerCase() === entry.text &&
      span.start >= 0 &&
      span.end > span.start &&
      span.end <= map.normalized.length
    ) {
      return rawSliceForNormalized(map, span.start, span.end);
    }
  }
  return entry.casedText.slice(span.start, span.end);
}

function mergeScopedIdentities(list: readonly ScopedIdentities[]): ScopedIdentities {
  const eventSet = new Set<string>();
  const datasetSet = new Set<string>();
  const sampleSet = new Set<string>();
  const rawByNorm = new Map<string, string>();
  for (const item of list) {
    for (const [k, v] of item.rawByNorm) {
      if (!rawByNorm.has(k)) rawByNorm.set(k, v);
    }
    for (const id of item.eventIds) eventSet.add(id);
    for (const id of item.datasetIds) datasetSet.add(id);
    for (const id of item.sampleIds) sampleSet.add(id);
  }
  return {
    eventIds: [...eventSet].sort(),
    datasetIds: [...datasetSet].sort(),
    sampleIds: [...sampleSet].sort(),
    rawByNorm,
  };
}

function displayId(norm: string, ...maps: Array<Map<string, string>>): string {
  for (const m of maps) {
    const v = m.get(norm);
    if (v) return v;
  }
  return norm;
}

function checkCategoryConsistency(params: {
  categoryLabel: string;
  claimerSide: ProposalSide;
  claimerSentenceIds: string[];
  claimerAnchorIds: string[];
  claimerProposalRaw?: string;
  citedAnchorIds: string[];
  citedProposalRaw?: string;
  fallbackCitedIds?: string[];
  fallbackCitedLabel?: string;
  rawDisplayMaps: Array<Map<string, string>>;
}): { ok: true } | { ok: false; reason: string } {
  const {
    categoryLabel,
    claimerSide,
    claimerSentenceIds,
    claimerAnchorIds,
    claimerProposalRaw,
    citedAnchorIds,
    citedProposalRaw,
    fallbackCitedIds,
    fallbackCitedLabel,
    rawDisplayMaps,
  } = params;

  const fmt = (id: string) => displayId(id, ...rawDisplayMaps);
  const claimerProposalId = normalizeEventId(claimerProposalRaw);
  const citedProposalId = normalizeEventId(citedProposalRaw);

  if (claimerSentenceIds.length > 1) {
    return {
      ok: false,
      reason: `${claimerSide} reuse passage references multiple ${categoryLabel} identities (${claimerSentenceIds.map(fmt).join(", ")}); ambiguous multi-event reference.`,
    };
  }

  let effectiveClaimer: string | null = null;
  if (claimerProposalId) {
    if (claimerSentenceIds.length === 1 && claimerSentenceIds[0] !== claimerProposalId) {
      return {
        ok: false,
        reason: `${claimerSide} reuse passage references ${categoryLabel} identity ${fmt(claimerSentenceIds[0])}, which conflicts with proposed ${categoryLabel} identity ${claimerProposalRaw?.trim()}.`,
      };
    }
    effectiveClaimer = claimerProposalId;
  } else if (claimerSentenceIds.length === 1) {
    effectiveClaimer = claimerSentenceIds[0];
  } else if (claimerAnchorIds.length > 1) {
    return {
      ok: false,
      reason: `${claimerSide} anchor references multiple ${categoryLabel} identities (${claimerAnchorIds.map(fmt).join(", ")}); ambiguous multi-event reference.`,
    };
  } else if (claimerAnchorIds.length === 1) {
    effectiveClaimer = claimerAnchorIds[0];
  }

  let effectiveCited: string | null = null;
  if (citedAnchorIds.length > 1) {
    if (!effectiveClaimer) {
      return {
        ok: false,
        reason: `cited source anchor references multiple ${categoryLabel} identities (${citedAnchorIds.map(fmt).join(", ")}) and ${claimerSide} reuse passage does not specify which one is reused.`,
      };
    }
    if (citedProposalId) {
      effectiveCited = citedProposalId;
    } else {
      return {
        ok: false,
        reason: `cited source anchor references multiple ${categoryLabel} identities (${citedAnchorIds.map(fmt).join(", ")}) and cited proposal does not specify which ${categoryLabel} it represents.`,
      };
    }
  } else if (citedProposalId) {
    effectiveCited = citedProposalId;
  } else if (citedAnchorIds.length === 1) {
    effectiveCited = citedAnchorIds[0];
  }

  if (effectiveClaimer && effectiveCited && effectiveClaimer !== effectiveCited) {
    return {
      ok: false,
      reason: `${claimerSide} reuse passage references ${categoryLabel} identity ${fmt(effectiveClaimer)}, which conflicts with cited ${categoryLabel} identity ${citedProposalRaw?.trim() || fmt(effectiveCited)}.`,
    };
  }

  // Cross-category check (e.g. claimer says "observation T-002" when cited only names "dataset DS-77").
  if (effectiveClaimer && !effectiveCited && fallbackCitedIds && fallbackCitedIds.length > 0) {
    if (fallbackCitedIds.length > 1) {
      return {
        ok: false,
        reason: `cited source anchor references multiple ${fallbackCitedLabel ?? "observation"} identities (${fallbackCitedIds.map(fmt).join(", ")}) and cannot uniquely match ${claimerSide} ${categoryLabel} identity ${fmt(effectiveClaimer)}.`,
      };
    }
    if (fallbackCitedIds[0] !== effectiveClaimer) {
      return {
        ok: false,
        reason: `${claimerSide} reuse passage references ${categoryLabel} identity ${fmt(effectiveClaimer)}, which conflicts with cited ${fallbackCitedLabel ?? "observation"} identity ${fmt(fallbackCitedIds[0])}.`,
      };
    }
  }

  return { ok: true };
}

function checkReuseEventIdentityConsistency(
  claimer: PreparedProposal,
  cited: PreparedProposal,
  sentenceEntry: TextEntry,
  sentenceSpan: Span,
): { ok: true } | { ok: false; reason: string } {
  const rawSentence = rawSliceForLowerNormalized(sentenceEntry, sentenceSpan);
  const claimerSentence = extractScopedIdentities(rawSentence);
  const claimerAnchor = mergeScopedIdentities(claimer.entries.map((e) => extractScopedIdentities(e.rawText)));
  const citedAnchor = mergeScopedIdentities(cited.entries.map((e) => extractScopedIdentities(e.rawText)));
  const rawDisplayMaps = [claimerSentence.rawByNorm, claimerAnchor.rawByNorm, citedAnchor.rawByNorm];

  const eventCheck = checkCategoryConsistency({
    categoryLabel: "event",
    claimerSide: claimer.side,
    claimerSentenceIds: claimerSentence.eventIds,
    claimerAnchorIds: claimerAnchor.eventIds,
    claimerProposalRaw: claimer.proposal.eventId,
    citedAnchorIds: citedAnchor.eventIds,
    citedProposalRaw: cited.proposal.eventId,
    fallbackCitedIds: citedAnchor.datasetIds,
    fallbackCitedLabel: "dataset",
    rawDisplayMaps,
  });
  if (!eventCheck.ok) return eventCheck;

  const datasetCheck = checkCategoryConsistency({
    categoryLabel: "dataset",
    claimerSide: claimer.side,
    claimerSentenceIds: claimerSentence.datasetIds,
    claimerAnchorIds: claimerAnchor.datasetIds,
    citedAnchorIds: citedAnchor.datasetIds,
    fallbackCitedIds: cited.proposal.eventId ? [normalizeEventId(cited.proposal.eventId)!].filter(Boolean) : citedAnchor.eventIds,
    fallbackCitedLabel: "event",
    rawDisplayMaps,
  });
  if (!datasetCheck.ok) return datasetCheck;

  const sampleCheck = checkCategoryConsistency({
    categoryLabel: "sample",
    claimerSide: claimer.side,
    claimerSentenceIds: claimerSentence.sampleIds,
    claimerAnchorIds: claimerAnchor.sampleIds,
    claimerProposalRaw: claimer.proposal.sample,
    citedAnchorIds: citedAnchor.sampleIds,
    citedProposalRaw: cited.proposal.sample,
    rawDisplayMaps,
  });
  if (!sampleCheck.ok) return sampleCheck;

  return { ok: true };
}

function isObservationNounAt(tokens: Token[], index: number): { matched: boolean; startIndex: number } {
  if (index < 0 || index >= tokens.length) return { matched: false, startIndex: index };
  if (index >= 1) {
    const bigram = `${tokens[index - 1].text} ${tokens[index].text}`;
    if (OBSERVATION_NOUN_BIGRAMS.has(bigram)) {
      return { matched: true, startIndex: index - 1 };
    }
  }
  if (OBSERVATION_NOUNS.has(tokens[index].text)) {
    return { matched: true, startIndex: index };
  }
  return { matched: false, startIndex: index };
}

function isActiveReuseVerbAt(tokens: Token[], endIndex: number): boolean {
  if (endIndex < 0 || endIndex >= tokens.length) return false;
  if (endIndex >= 1) {
    const bigram = `${tokens[endIndex - 1].text} ${tokens[endIndex].text}`;
    if (ACTIVE_REUSE_VERB_BIGRAMS.has(bigram)) return true;
  }
  return ACTIVE_REUSE_VERBS.has(tokens[endIndex].text);
}

function isModifierOrIdToken(token: string): boolean {
  if (SAFE_OBJECT_DETERMINERS.has(token)) return true;
  // Allow alphanumeric observation/instrument/sample identifiers like "t-001", "jwst/nirspec", "batch-a1".
  if (/[0-9]/.test(token) && /[a-z]/i.test(token)) return true;
  if (/^[a-z0-9]+[-_/][a-z0-9]+$/i.test(token)) return true;
  return false;
}

/**
 * Structured token-level parser verifying an explicit, affirmative observation/data reuse
 * statement targeting the grounded `sourceLabel` inside a single sentence.
 * Rejects methods-only reuse, replication/citation-only text, and generic regex-like matches.
 */
function hasExplicitObservationReuseTargetingLabel(sentenceText: string, targetRelSpan: Span): boolean {
  const { tokens, targetIndex } = tokenizeSentenceWithTarget(sentenceText, targetRelSpan);
  if (targetIndex < 0) return false;

  // Walk backward past optional bridging words immediately preceding the citation target
  // (e.g. "from the original study <DOI>").
  let idx = targetIndex - 1;
  let bridgeSteps = 0;
  while (idx >= 0 && bridgeSteps < 4 && SOURCE_BRIDGE_WORDS.has(tokens[idx].text)) {
    idx -= 1;
    bridgeSteps += 1;
  }
  if (idx < 0) return false;

  // Handle "same <obs-noun> as [in] <TARGET>" pattern.
  let isSameAsPattern = false;
  if (tokens[idx].text === "in" && idx >= 1 && tokens[idx - 1].text === "as") {
    isSameAsPattern = true;
    idx -= 2;
  } else if (tokens[idx].text === "as") {
    isSameAsPattern = true;
    idx -= 1;
  }

  // Handle standard targeting prepositions ("from", "of", "in", "by"), optionally preceded
  // by a sourcing participle ("reported in", "published by", "originally from", etc.).
  let hasPrep = isSameAsPattern;
  if (!hasPrep && SOURCE_PREPOSITIONS.has(tokens[idx].text)) {
    hasPrep = true;
    idx -= 1;
    if (idx >= 0 && SOURCE_PARTICIPLES.has(tokens[idx].text)) {
      idx -= 1;
    }
    if (idx >= 0 && SOURCE_LEAD_ADVERBS.has(tokens[idx].text)) {
      idx -= 1;
    }
  }
  if (!hasPrep || idx < 0) return false;

  // Walk backward over at most 4 optional post-noun tokens (e.g., an event ID "T-001" in
  // "observation T-001 from <DOI>" or "observation no. 2 from <DOI>" or "data reported in <DOI>").
  let obsCheck = isObservationNounAt(tokens, idx);
  let postScan = 0;
  while (!obsCheck.matched && idx >= 0 && postScan < 4) {
    const tok = tokens[idx];
    const t = tok.text;
    const rawTok = sentenceText.slice(tok.start, tok.end);
    if (METHOD_ONLY_NOUNS.has(t) || DISTINCT_DATA_MODIFIERS.has(t)) return false;
    if (isIdLikePostNounToken(t, rawTok)) {
      idx -= 1;
      postScan += 1;
      obsCheck = isObservationNounAt(tokens, idx);
      continue;
    }
    break;
  }
  if (!obsCheck.matched) return false;

  // Reject if the token immediately modifying the observation noun marks it as distinct/new.
  let modIdx = obsCheck.startIndex - 1;
  let modSteps = 0;
  let sawSame = false;
  while (modIdx >= 0 && modSteps < 5) {
    const t = tokens[modIdx].text;
    if (DISTINCT_DATA_MODIFIERS.has(t)) return false;
    if (METHOD_ONLY_NOUNS.has(t)) return false;
    if (t === "same") sawSame = true;
    if (isActiveReuseVerbAt(tokens, modIdx)) {
      if (isSameAsPattern && !sawSame) return false;
      return true;
    }
    if (isModifierOrIdToken(t) || OBSERVATION_NOUNS.has(t)) {
      modIdx -= 1;
      modSteps += 1;
      continue;
    }
    break;
  }

  // Allow active verb directly preceding the noun phrase if we stopped right at a verb boundary.
  if (isActiveReuseVerbAt(tokens, modIdx)) {
    if (isSameAsPattern && !sawSame) return false;
    return true;
  }

  // Passive voice: "<obs-noun> ... from <TARGET> (is|are|was|were|been) (reused|reanalyzed|...)"
  // Only allow for non-"as" targeting prepositions.
  if (!isSameAsPattern) {
    const after = targetIndex + 1;
    if (after + 1 < tokens.length) {
      let p = after;
      // Optional parenthetical observation/event id directly after target (e.g. "(event T-002)").
      let skipSteps = 0;
      while (p + 1 < tokens.length && skipSteps < 2) {
        const tok = tokens[p];
        const rawTok = sentenceText.slice(tok.start, tok.end);
        if (tok.text === "event" || tok.text === "obs" || tok.text === "observation" || tok.text === "transit" || tok.text === "id" || isIdLikePostNounToken(tok.text, rawTok)) {
          p += 1;
          skipSteps += 1;
          continue;
        }
        break;
      }
      if (p + 1 < tokens.length && PASSIVE_AUXILIARIES.has(tokens[p].text)) {
        if (PASSIVE_REUSE_PARTICIPLES.has(tokens[p + 1].text)) {
          return true;
        }
        // Allow one adverb between auxiliary and participle, e.g. "was directly reused".
        if (p + 2 < tokens.length && ["directly", "explicitly", "also", "then", "subsequently", "here"].includes(tokens[p + 1].text) && PASSIVE_REUSE_PARTICIPLES.has(tokens[p + 2].text)) {
          return true;
        }
      }
    }
  }

  return false;
}

function hasGroundedReuseCitation(
  claimer: PreparedProposal,
  cited: PreparedProposal,
): { ok: true; reason: string } | { ok: false; reason: string } {
  const reuseSource = claimer.proposal.reuseOfSourceRevisionId;
  const sourceLabel = claimer.proposal.sourceLabel;
  const reuseQuote = claimer.proposal.reuseQuote;

  if (!isNonEmptyString(reuseSource)) {
    return { ok: false, reason: `${claimer.side} does not declare a reuse source.` };
  }
  if (reuseSource === claimer.proposal.sourceRevisionId) {
    return { ok: false, reason: `${claimer.side} declares self-referential reuse.` };
  }
  if (reuseSource !== cited.proposal.sourceRevisionId) {
    return {
      ok: false,
      reason: `${claimer.side} reuseOfSourceRevisionId does not match the cited source revision.`,
    };
  }

  const labelCheck = groundedInAnchors(claimer, "sourceLabel", sourceLabel, {
    requireIdentifier: true,
    rejectGenericSourceLabel: true,
  });
  if (!labelCheck.ok) return labelCheck;

  const quoteCheck = groundedInAnchors(claimer, "reuseQuote", reuseQuote);
  if (!quoteCheck.ok) return quoteCheck;

  const label = sourceLabel as string;
  const quote = reuseQuote as string;
  const labelNormId = normalizeIdentifierForCompare(label);
  const claimerIdNorm = normalizeIdentifierForCompare(claimer.proposal.sourceRevisionId);

  if (labelNormId === claimerIdNorm) {
    return {
      ok: false,
      reason: `${claimer.side} sourceLabel points to the claimer source, not the cited source.`,
    };
  }

  // Require the cited source's own independent verified direct anchors to confirm the label.
  if (!citedSourceIdentityMatches(label, cited)) {
    return {
      ok: false,
      reason: `${claimer.side} sourceLabel is not independently validated against the cited source anchor.`,
    };
  }

  // Exact quote match in claimer's verified direct anchors (and reject negated/ambiguous context).
  const labelMatches = findGroundedMatches(claimer, label);
  const quoteMatches = findGroundedMatches(claimer, quote);
  if (labelMatches.length === 0) {
    return { ok: false, reason: `${claimer.side} sourceLabel is not grounded in verified direct anchors.` };
  }
  if (quoteMatches.length === 0) {
    return { ok: false, reason: `${claimer.side} reuseQuote is not grounded in verified direct anchors.` };
  }

  // Pre-check whether the quote itself contains a conflicting source identifier.
  const quoteConflict = findConflictingIdentifiersInSentence(quote, label, claimer.proposal.sourceRevisionId);
  if (quoteConflict) {
    return {
      ok: false,
      reason: `${claimer.side} reuseQuote references a conflicting source identifier (${quoteConflict}).`,
    };
  }

  // Check whether the quote matches the cited source verbatim (allowed when embedded in a reuse sentence).
  const quoteMatchesCitedAnchor = cited.entries.some(
    (entry) => findValueMatches(entry.text, quote).length > 0,
  );

  let foundSentenceConflict: string | null = null;
  let foundEventIdentityReason: string | null = null;
  let sawPartialReuseReason: string | null = null;
  let sawNegatedOrConflictingContext = false;
  let sawMissingQuoteBinding = false;
  let linked = false;

  for (const lm of labelMatches) {
    const entry = claimer.entries[lm.entryIndex];
    const labelSentence = containingSentence(lm.text, lm.match);
    const sentenceText = lm.text.slice(labelSentence.start, labelSentence.end);
    const casedSentenceText =
      entry.casedText.length === entry.text.length
        ? entry.casedText.slice(labelSentence.start, labelSentence.end)
        : sentenceText;

    for (const qm of quoteMatches) {
      if (lm.entryIndex !== qm.entryIndex) continue;
      const quoteSentence = containingSentence(qm.text, qm.match);
      if (labelSentence.start !== quoteSentence.start || labelSentence.end !== quoteSentence.end) {
        continue;
      }

      // Reject conflicting source identifiers within the same reuse sentence.
      const conflictId = findConflictingIdentifiersInSentence(
        sentenceText,
        label,
        claimer.proposal.sourceRevisionId,
      );
      if (conflictId) {
        foundSentenceConflict = conflictId;
        continue;
      }

      // Reject explicit negative/contrast/distinct/methods-only phrasing in the reuse sentence.
      if (textContainsCue(sentenceText, NEGATION_PHRASES) || textContainsCue(sentenceText, REUSE_CONFLICT_PHRASES)) {
        sawNegatedOrConflictingContext = true;
        continue;
      }

      const relLabel: Span = {
        start: lm.match.start - labelSentence.start,
        end: lm.match.end - labelSentence.start,
      };
      if (!hasExplicitObservationReuseTargetingLabel(casedSentenceText, relLabel)) {
        continue;
      }

      // Reject partial, subset, single-arm, or newly-augmented reuse statements so they
      // do not collapse provenance groups as full shared observations.
      const partialReason = findPartialReuseReason(sentenceText);
      if (partialReason) {
        sawPartialReuseReason = partialReason;
        continue;
      }

      // Preserve the grounded-proposal-conflict reason when both proposals declare
      // conflicting identity/scope fields, while still checking the reuse passage below
      // when either proposal omits eventId (or has ambiguous multi-event references).
      const proposalScopeConflict = findConflictingScopeForReuse(claimer, cited);
      if (proposalScopeConflict) {
        foundEventIdentityReason = `reuse claim conflicts with grounded observation fields: ${proposalScopeConflict}`;
        continue;
      }

      // Enforce event/dataset/sample identity consistency inside the actual reuse passage
      // (catches explicit mismatches even when proposals omit eventId, and rejects ambiguous
      // multi-event references).
      const eventConsistency = checkReuseEventIdentityConsistency(
        claimer,
        cited,
        entry,
        labelSentence,
      );
      if (!eventConsistency.ok) {
        foundEventIdentityReason = eventConsistency.reason;
        continue;
      }

      // Either the reuseQuote itself contains the explicit observation reuse claim targeting
      // the cited sourceLabel, OR the reuseQuote is an exact quote from the cited source anchor
      // embedded in that same affirmative reuse sentence.
      let quoteCoversReuseClaim = false;
      const qNorm = normalizeMatchText(quote);
      const qLower = qNorm.toLowerCase();
      const qLabelMatches = findValueMatches(qLower, label);
      for (const qlm of qLabelMatches) {
        const qForParse = qNorm.length === qLower.length ? qNorm : qLower;
        if (hasExplicitObservationReuseTargetingLabel(qForParse, qlm)) {
          quoteCoversReuseClaim = true;
          break;
        }
      }

      if (!quoteCoversReuseClaim && !quoteMatchesCitedAnchor) {
        sawMissingQuoteBinding = true;
        continue;
      }

      linked = true;
    }
  }

  if (foundEventIdentityReason) {
    return { ok: false, reason: foundEventIdentityReason };
  }

  if (!linked) {
    if (foundSentenceConflict) {
      return {
        ok: false,
        reason: `${claimer.side} sourceLabel appears alongside conflicting source identifier (${foundSentenceConflict}).`,
      };
    }
    if (sawPartialReuseReason) {
      return {
        ok: false,
        reason: `${claimer.side} reuse statement indicates partial or augmented dataset reuse (${sawPartialReuseReason}); cannot merge as full shared observation.`,
      };
    }
    if (sawNegatedOrConflictingContext) {
      return {
        ok: false,
        reason: `${claimer.side} reuse context contains conflicting or negated wording.`,
      };
    }
    if (sawMissingQuoteBinding) {
      return {
        ok: false,
        reason: `${claimer.side} reuseQuote does not state explicit reuse targeting the cited source or match the cited source anchor.`,
      };
    }
    return {
      ok: false,
      reason: `${claimer.side} does not make an affirmative grounded observation/data reuse claim tied to the cited source label.`,
    };
  }

  return {
    ok: true,
    reason: `${claimer.side} explicitly reuses ${cited.proposal.sourceRevisionId} via grounded citation ${label.trim()}.`,
  };
}

function validateProposalValues(
  prepared: PreparedProposal,
): { ok: true } | { ok: false; reason: string } {
  const fields: Array<keyof ObservationProposal> = [
    "instrument",
    "eventId",
    "eventDate",
    "sample",
    "programId",
    "analysisOf",
    "reuseOfSourceRevisionId",
    "reuseQuote",
    "sourceLabel",
  ];

  // If reuse is declared, require the full citation bundle before accepting any reuse field.
  const declaresReuse =
    isNonEmptyString(prepared.proposal.reuseOfSourceRevisionId) ||
    isNonEmptyString(prepared.proposal.sourceLabel) ||
    isNonEmptyString(prepared.proposal.reuseQuote);
  if (declaresReuse) {
    if (!isNonEmptyString(prepared.proposal.reuseOfSourceRevisionId)) {
      return { ok: false, reason: `${prepared.side} declares reuse but reuseOfSourceRevisionId is missing.` };
    }
    if (!isValidSourceRevisionId(prepared.proposal.reuseOfSourceRevisionId)) {
      return { ok: false, reason: `${prepared.side} reuseOfSourceRevisionId is not a valid source revision identifier.` };
    }
    if (prepared.proposal.reuseOfSourceRevisionId === prepared.proposal.sourceRevisionId) {
      return { ok: false, reason: `${prepared.side} declares self-referential reuse.` };
    }
    if (!isNonEmptyString(prepared.proposal.sourceLabel)) {
      return { ok: false, reason: `${prepared.side} declares reuse but sourceLabel is missing.` };
    }
    if (!isNonEmptyString(prepared.proposal.reuseQuote)) {
      return { ok: false, reason: `${prepared.side} declares reuse but reuseQuote is missing.` };
    }
    if (isGenericSourceLabel(prepared.proposal.sourceLabel)) {
      return {
        ok: false,
        reason: `${prepared.side} sourceLabel is generic and not a grounded citation identifier.`,
      };
    }
    if (!hasIdentifierShape(prepared.proposal.sourceLabel)) {
      return { ok: false, reason: `${prepared.side} sourceLabel is not a grounded citation identifier.` };
    }
  }

  for (const field of fields) {
    const value = prepared.proposal[field];
    if (!isNonEmptyString(value)) continue;

    if (field === "sourceLabel") {
      const check = groundedInAnchors(prepared, field, value, {
        requireIdentifier: declaresReuse,
        rejectGenericSourceLabel: declaresReuse,
      });
      if (!check.ok) return check;
      continue;
    }

    if (field === "reuseQuote") {
      const check = groundedInAnchors(prepared, field, value);
      if (!check.ok) return check;
      continue;
    }

    if (field === "reuseOfSourceRevisionId") {
      // Validated above (internal source revision ID may not appear verbatim in anchor prose).
      continue;
    }

    const check = groundedInAnchors(prepared, field, value);
    if (!check.ok) return check;
  }

  return { ok: true };
}

function compareObservationIds(
  left: PreparedProposal,
  right: PreparedProposal,
): "match" | "conflict" | "unknown" {
  const l = left.proposal.eventId;
  const r = right.proposal.eventId;
  if (!isNonEmptyString(l) || !isNonEmptyString(r)) return "unknown";
  return groundedFieldValuesMatch(l, r) ? "match" : "conflict";
}

function findConflictingScopeForReuse(left: PreparedProposal, right: PreparedProposal): string | null {
  if (groundedFieldValuesConflict(left.proposal.eventId, right.proposal.eventId)) {
    return `grounded event IDs conflict (${left.proposal.eventId} vs ${right.proposal.eventId}).`;
  }
  const dateCmp = compareDateValues(left.proposal.eventDate, right.proposal.eventDate);
  if (dateCmp === "different") {
    return `grounded event dates conflict (${left.proposal.eventDate} vs ${right.proposal.eventDate}).`;
  }
  if (
    isNonEmptyString(left.proposal.sample) &&
    isNonEmptyString(right.proposal.sample) &&
    groundedFieldValuesConflict(left.proposal.sample, right.proposal.sample)
  ) {
    return `grounded samples conflict (${left.proposal.sample} vs ${right.proposal.sample}).`;
  }
  if (
    isNonEmptyString(left.proposal.instrument) &&
    isNonEmptyString(right.proposal.instrument) &&
    groundedFieldValuesConflict(left.proposal.instrument, right.proposal.instrument)
  ) {
    return `grounded instruments conflict (${left.proposal.instrument} vs ${right.proposal.instrument}).`;
  }
  return null;
}

function hasDistinguishingScopeMatch(left: PreparedProposal, right: PreparedProposal): boolean {
  let matches = 0;

  const ld = left.proposal.eventDate;
  const rd = right.proposal.eventDate;
  if (isNonEmptyString(ld) && isNonEmptyString(rd)) {
    const cmp = compareDateValues(ld, rd);
    if (cmp === "same") matches += 1;
    else if (cmp === "different" || cmp === "unknown") return false;
  }

  const pairs: Array<[string | undefined, string | undefined]> = [
    [left.proposal.sample, right.proposal.sample],
    [left.proposal.instrument, right.proposal.instrument],
  ];
  for (const [l, r] of pairs) {
    if (isNonEmptyString(l) && isNonEmptyString(r)) {
      if (normalizeValue(l) === normalizeValue(r)) matches += 1;
      else return false;
    }
  }
  return matches >= 1;
}

type DateParse =
  | { kind: "exact"; key: string }
  | { kind: "ambiguous" }
  | { kind: "none" };

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseExactDate(value: string): DateParse {
  const v = value.trim();
  if (!v) return { kind: "none" };

  const iso = v.match(/^(\d{4})[-\/](\d{2})[-\/](\d{2})(?:[T\s].*)?$/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
      return { kind: "ambiguous" };
    }
    return { kind: "exact", key: `${iso[1]}-${iso[2]}-${iso[3]}` };
  }

  const compact = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
      return { kind: "ambiguous" };
    }
    return { kind: "exact", key: `${compact[1]}-${compact[2]}-${compact[3]}` };
  }

  const monthNames: Record<string, string> = {
    january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
    july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
    jan: "01", feb: "02", mar: "03", apr: "04", jun: "06", jul: "07", aug: "08", sep: "09", sept: "09", oct: "10", nov: "11", dec: "12",
  };
  const named = v.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (named) {
    const month = monthNames[named[1].toLowerCase()];
    if (!month) return { kind: "ambiguous" };
    const dayNum = Number(named[2]);
    const year = Number(named[3]);
    const mm = Number(month);
    if (dayNum < 1 || dayNum > daysInMonth(year, mm)) return { kind: "ambiguous" };
    return { kind: "exact", key: `${named[3]}-${month}-${String(dayNum).padStart(2, "0")}` };
  }

  const mdyOrDmy = v.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (mdyOrDmy) return { kind: "ambiguous" };

  if (/^\d{4}$/.test(v) || /^\d{4}[-\/]\d{2}$/.test(v) || /^[A-Za-z]+\s+\d{4}$/.test(v)) {
    return { kind: "none" };
  }

  return { kind: "none" };
}

function compareDateValues(left?: string, right?: string): "same" | "different" | "unknown" | "none" {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return "none";
  const l = parseExactDate(left);
  const r = parseExactDate(right);
  if (l.kind === "ambiguous" || r.kind === "ambiguous") return "unknown";
  if (l.kind === "exact" && r.kind === "exact") return l.key === r.key ? "same" : "different";
  const ln = normalizeValue(left);
  const rn = normalizeValue(right);
  if (!ln || !rn) return "none";
  if (ln === rn) return "same";
  return "unknown";
}

function hasPositiveDistinctEvidence(left: PreparedProposal, right: PreparedProposal): string | null {
  if (groundedFieldValuesConflict(left.proposal.eventId, right.proposal.eventId)) {
    return `grounded event IDs differ (${left.proposal.eventId} vs ${right.proposal.eventId}).`;
  }
  const ld = left.proposal.eventDate;
  const rd = right.proposal.eventDate;
  const dateCmp = compareDateValues(ld, rd);
  if (dateCmp === "different") {
    return `grounded event dates differ (${ld} vs ${rd}).`;
  }
  const ls = left.proposal.sample;
  const rs = right.proposal.sample;
  if (isNonEmptyString(ls) && isNonEmptyString(rs) && groundedFieldValuesConflict(ls, rs) && hasIdentifierShape(ls) && hasIdentifierShape(rs)) {
    return `grounded samples differ (${ls} vs ${rs}).`;
  }
  return null;
}

function hasOnlyWeakSharedSignals(left: PreparedProposal, right: PreparedProposal): string | null {
  if (groundedFieldValuesMatch(left.proposal.programId, right.proposal.programId)) {
    return "shared program alone does not confirm the same observation.";
  }
  if (groundedFieldValuesMatch(left.proposal.instrument, right.proposal.instrument)) {
    return "same instrument alone does not confirm the same observation.";
  }
  if (
    isNonEmptyString(left.proposal.analysisOf) &&
    isNonEmptyString(right.proposal.analysisOf) &&
    groundedFieldValuesMatch(left.proposal.analysisOf, right.proposal.analysisOf)
  ) {
    return "shared analysis target alone does not confirm the same observation.";
  }
  return null;
}

function result(status: OriginMatchStatus, anchorIds: string[], reason: string): OriginMatchResult {
  return { status, anchorIds: uniqueSorted(anchorIds), reason };
}

export function matchOrigins(
  left: ObservationProposal,
  right: ObservationProposal,
  anchors: readonly Anchor[],
): OriginMatchResult {
  const anchorsById = new Map<string, Anchor>();
  for (const anchor of anchors) {
    if (!anchor || !isNonEmptyString(anchor.id)) {
      return result("unknown", [], "Anchor list contains an invalid anchor record.");
    }
    if (anchorsById.has(anchor.id)) {
      return result("unknown", [], `Duplicate anchor id ${anchor.id} in anchor list.`);
    }
    anchorsById.set(anchor.id, anchor);
  }

  const leftPrepared = collectAnchors(left, "left", anchorsById);
  if (!leftPrepared.ok) return result("unknown", [], leftPrepared.reason);
  const rightPrepared = collectAnchors(right, "right", anchorsById);
  if (!rightPrepared.ok) return result("unknown", [], rightPrepared.reason);

  const allAnchorIds = [...leftPrepared.prepared.proposal.anchorIds, ...rightPrepared.prepared.proposal.anchorIds];

  if (leftPrepared.prepared.proposal.sourceRevisionId === rightPrepared.prepared.proposal.sourceRevisionId) {
    return result(
      "unknown",
      allAnchorIds,
      "Both proposals come from the same source revision; origin match requires distinct sources.",
    );
  }

  const leftValues = validateProposalValues(leftPrepared.prepared);
  if (!leftValues.ok) {
    return result("unknown", allAnchorIds, leftValues.reason);
  }
  const rightValues = validateProposalValues(rightPrepared.prepared);
  if (!rightValues.ok) {
    return result("unknown", allAnchorIds, rightValues.reason);
  }

  const leftReuseTarget = leftPrepared.prepared.proposal.reuseOfSourceRevisionId;
  const rightReuseTarget = rightPrepared.prepared.proposal.reuseOfSourceRevisionId;
  const leftTargetsRight = leftReuseTarget === rightPrepared.prepared.proposal.sourceRevisionId;
  const rightTargetsLeft = rightReuseTarget === leftPrepared.prepared.proposal.sourceRevisionId;

  // Reject circular/mutual reuse claims where both sides claim to reuse each other.
  if (leftTargetsRight && rightTargetsLeft) {
    return result(
      "unknown",
      allAnchorIds,
      "Circular reuse claim: both proposals declare reuse of each other.",
    );
  }

  const leftReuse = hasGroundedReuseCitation(leftPrepared.prepared, rightPrepared.prepared);
  const rightReuse = hasGroundedReuseCitation(rightPrepared.prepared, leftPrepared.prepared);

  if (leftReuse.ok || rightReuse.ok) {
    // Conflicting grounded identity/scope overrides a reuse claim and fails closed to unknown.
    const scopeConflict = findConflictingScopeForReuse(leftPrepared.prepared, rightPrepared.prepared);
    if (scopeConflict) {
      return result(
        "unknown",
        allAnchorIds,
        `reuse claim conflicts with grounded observation fields: ${scopeConflict}`,
      );
    }
    return result("shared", allAnchorIds, leftReuse.ok ? leftReuse.reason : rightReuse.reason);
  }

  if (leftTargetsRight && !leftReuse.ok) {
    return result("unknown", allAnchorIds, leftReuse.reason);
  }
  if (rightTargetsLeft && !rightReuse.ok) {
    return result("unknown", allAnchorIds, rightReuse.reason);
  }
  if (isNonEmptyString(leftReuseTarget) && !leftReuse.ok) {
    return result("unknown", allAnchorIds, leftReuse.reason);
  }
  if (isNonEmptyString(rightReuseTarget) && !rightReuse.ok) {
    return result("unknown", allAnchorIds, rightReuse.reason);
  }

  const observationIdComparison = compareObservationIds(leftPrepared.prepared, rightPrepared.prepared);
  if (observationIdComparison === "conflict") {
    return result(
      "distinct",
      allAnchorIds,
      `grounded event IDs differ (${leftPrepared.prepared.proposal.eventId} vs ${rightPrepared.prepared.proposal.eventId}).`,
    );
  }

  if (observationIdComparison === "match") {
    if (!hasDistinguishingScopeMatch(leftPrepared.prepared, rightPrepared.prepared)) {
      return result(
        "unknown",
        allAnchorIds,
        "event IDs match, but distinguishing scope is missing or conflicting; cannot confirm shared observation.",
      );
    }
    const eventId = String(leftPrepared.prepared.proposal.eventId).trim();
    return result(
      "shared",
      allAnchorIds,
      `grounded event ID ${eventId} (${normalizeValue(eventId)}) matches with consistent distinguishing scope.`,
    );
  }

  const distinctReason = hasPositiveDistinctEvidence(leftPrepared.prepared, rightPrepared.prepared);
  if (distinctReason) {
    return result("distinct", allAnchorIds, distinctReason);
  }

  const weakReason = hasOnlyWeakSharedSignals(leftPrepared.prepared, rightPrepared.prepared);
  if (weakReason) {
    return result("unknown", allAnchorIds, weakReason);
  }

  return result(
    "unknown",
    allAnchorIds,
    "no grounded reuse citation or distinguishing observation identity evidence; origin remains unknown.",
  );
}
