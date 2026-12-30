import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  type Analysis,
  type Anchor,
  type Claim,
  type ClaimKind,
  type ClaimModality,
  type EvidenceLink,
  type EvidenceRoute,
  type FactTraceRecord,
  type InvestigationSnapshot,
  type Observation,
  type ObservationIndependence,
  type PlanApproval,
  type ResearchPlan,
  type RouteSide,
  type RunEvent,
  type RunRecord,
  type SourceRevision,
} from "../../shared/types.ts";
import {
  countIndependentOrigins,
  evaluateScenarioDetailed,
  findBoundedCuts,
  type BoundedCutResult,
  type IndependentOriginsSummary,
} from "../../shared/engine.ts";
import {
  validateInvestigationSnapshot,
  type ValidationResult,
} from "../../shared/validate.ts";
import { normalizeMatchText, sha256String } from "./sources/normalize.ts";
import {
  loadOriginMatcher,
  type ObservationProposal,
  type OriginMatcherFn,
  type OriginMatchResult,
} from "./originMatchAdapter.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PrimaryPassageRole =
  | "original_research"
  | "reanalysis"
  | "secondary_summary"
  | "review"
  | "catalog"
  | "unknown";

export interface PrimaryProvenanceProposal {
  sourceId: string;
  anchorId: string;
  reportedRole: PrimaryPassageRole;
  sectionHint?: string | null;
  evidenceSummary: string;
  /** Optional independent verifier judgement. Explicit false always fails closed. */
  verifierConfirmedOriginal?: boolean;
  /** Optional grounded fields verified verbatim on this anchor. */
  groundedFieldCount?: number;
}

export interface PrimaryPassageAssessment {
  sourceId: string;
  anchorId: string;
  accepted: boolean;
  classification: "primary_original" | "secondary" | "unknown";
  reasonCodes: string[];
}

export interface RawObservationProposal {
  proposalId: string;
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
  label?: string;
  target?: string;
}

export interface GroundedObservationProposal {
  proposalId: string;
  proposal: ObservationProposal;
  label: string;
  target: string | null;
  strippedFields: string[];
  warnings: string[];
}

export interface OriginPairEvaluation {
  leftProposalId: string;
  rightProposalId: string;
  leftSourceId: string;
  rightSourceId: string;
  leftObservationId: string;
  rightObservationId: string;
  result: OriginMatchResult;
}

export interface ClaimProposal {
  claimId: string;
  inputSpanText: string;
  proposition: string;
  scope: string;
  time: string | null;
  metric: string | null;
  modality: ClaimModality;
  kind: ClaimKind;
  attributedSpeaker?: string | null;
}

export interface ClaimLinkProposal {
  claimId: string;
  sourceId: string;
  anchorId: string;
  role: "support" | "challenge" | "context" | "attribution";
  rationale: string;
  caveats?: string[];
  analysisLabel?: string;
  methodSummary?: string;
  proposalId?: string | null;
  reusesSourceId?: string | null;
  reusesQuote?: string | null;
}

export type ScopeIssueCode =
  | "MODALITY_OVERREACH"
  | "ATTRIBUTION_NOT_EMPIRICAL"
  | "NEGATION_CONFLICT"
  | "YEAR_MISMATCH"
  | "UNIT_MISMATCH"
  | "IRRELEVANT_CITATION"
  | "EMPTY_EVIDENCE"
  | "ARGUMENT_ORDER_MISMATCH"
  | "NUMBER_BINDING_MISMATCH"
  | "DIRECTION_MISMATCH"
  | "QUALIFIER_DROPPED"
  | "UNSUPPORTED_QUALIFIER"
  | "EXACT_SPAN_MISMATCH";

export interface ScopeCheckResult {
  ok: boolean;
  /** True when the passage can be retained as accepted empirical/attribution evidence for this link. */
  accepted: boolean;
  validationState: "accepted" | "provisional" | "rejected";
  issues: ScopeIssueCode[];
  reasons: string[];
  hedgedEvidence: boolean;
  strongClaim: boolean;
  overlapRatio: number;
}

export interface ProposedAnswerClause {
  text: string;
  claimId: string | null;
  kind: ClaimKind;
  role: "support" | "challenge" | "context" | "attribution";
  anchorIds: string[];
  modality: ClaimModality;
}

export interface ValidatedAnswerClause {
  clauseId: string;
  text: string;
  claimId: string | null;
  kind: ClaimKind;
  role: "support" | "challenge" | "context" | "attribution";
  anchorIds: string[];
  routeIds: string[];
  modality: ClaimModality;
  literalFallback: boolean;
}

export interface RejectedAnswerClause {
  text: string;
  claimId: string | null;
  reasonCodes: string[];
  reason: string;
}

export interface ComparisonRow {
  rowId: string;
  sourceId: string;
  sourceTitle: string;
  canonicalUrl: string | null;
  analysisId: string | null;
  claimId: string;
  proposition: string;
  role: "support" | "challenge" | "context" | "attribution";
  anchorId: string;
  locator: string;
  verbatimExcerpt: string;
  dataUsed: Array<{
    observationId: string;
    label: string;
    independenceStatus: ObservationIndependence;
    reusedFromObservationId: string | null;
    instrument: string | null;
    eventId: string | null;
    eventDate: string | null;
    sample: string | null;
    programId: string | null;
  }>;
  originStatus: ObservationIndependence | "none";
  interpretation: string;
  caveats: string[];
  scopeMatch: "accepted" | "provisional" | "rejected";
  scopeIssues: ScopeIssueCode[];
}

export interface UnknownItem {
  id: string;
  kind:
    | "unresolved_origin"
    | "unverified_primary"
    | "scope_uncertainty"
    | "missing_challenge"
    | "missing_evidence"
    | "unavailable_source"
    | "origin_matcher_unavailable"
    | "unlinked_clause_dropped";
  description: string;
  relatedIds: string[];
}

export interface CompiledEvidenceResult {
  snapshot: InvestigationSnapshot | null;
  validation: ValidationResult<InvestigationSnapshot>;
  originMatcherAvailable: boolean;
  originMatches: OriginPairEvaluation[];
  independentOrigins: IndependentOriginsSummary | null;
  cuts: BoundedCutResult[];
  comparison: ComparisonRow[];
  unknowns: UnknownItem[];
  scopeChecks: Array<{
    claimId: string;
    anchorId: string;
    sourceId: string;
    role: ClaimLinkProposal["role"];
    check: ScopeCheckResult;
  }>;
}

// ---------------------------------------------------------------------------
// Text & epistemic helpers (strictly domain-agnostic)
// ---------------------------------------------------------------------------

const STOPWORDS = new Set<string>([
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
  "been", "being", "have", "has", "had", "does", "did", "not", "but", "into",
  "about", "over", "under", "between", "after", "before", "their", "they",
  "them", "which", "when", "where", "what", "who", "how", "why", "can", "could",
  "may", "might", "will", "would", "shall", "should", "than", "then", "also",
  "more", "most", "some", "such", "only", "both", "each", "other", "these",
  "those", "its", "our", "your", "his", "her", "there", "here", "one", "two",
  "very", "just", "while", "using", "used", "based", "within", "across", "among",
  "per", "via", "whether", "into", "onto", "upon",
]);

function contentTokens(text: string): Set<string> {
  const tokens = normalizeMatchText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

const STRONG_CERTAINTY_RE =
  /\b(?:prove[sd]?|proof|confirm(?:s|ed|ing)?|establish(?:es|ed|ing)?|conclusive(?:ly)?|definitive(?:ly)?|undoubtedly|certainly|beyond doubt|indisputabl[ey]|guarantee[sd]?|settled fact)\b/i;

const HEDGED_EVIDENCE_RE =
  /\b(?:possible|possibly|potential(?:ly)?|tentative(?:ly)?|suggest(?:s|ed|ing)?|consistent with|preliminary|may\b|might\b|could\b|appear(?:s|ed)? to|indicate[sd]?|unconfirmed|inconclusive|uncertain(?:ty)?|limited evidence|further (?:study|work|observations?|research)|cannot (?:rule out|confirm|establish)|alternative interpretation|marginally|weak(?:ly)?)\b/i;

const NEGATION_RE =
  /\b(?:no\s+(?:significant|clear|reliable|evidence|difference|effect|detection|statistically)|not\s+(?:found|supported|confirmed|detected|statistically|significant|consistent|observed|demonstrated)|fail(?:s|ed)?\s+to\s+(?:find|detect|confirm|reproduce|replicate|support)|insufficient\s+evidence|neither|without\s+(?:evidence|significant|statistically)|contradict(?:s|ed)?|refute[sd]?|null\s+result|absence\s+of)\b/i;

const ATTRIBUTION_VERBS_RE =
  /\b(?:said|stated|claimed|reported|argued|told|described|announced|tweeted|posted|wrote|cited|according to|attributed to|in an interview)\b/i;

const CLAUSE_NEGATION_RE =
  /\b(?:no|not|never|none|neither|nor|nobody|nothing|without|cannot|can't|won't|didn't|doesn't|don't|isn't|aren't|wasn't|weren't|fails?\s+to|failed\s+to|failing\s+to|absence\s+of|lack(?:s|ed|ing)?\s+of|insufficient\s+evidence|contradict(?:s|ed|ing)?|refute[sd]?|null\s+result|disprove[sd]?|unlikely)\b/i;

const CAUSAL_RE =
  /\b(?:cause[sd]?|causing|causal(?:ly)?|led\s+to|leads\s+to|result(?:s|ed|ing)?\s+in|drives?|driven\s+by|due\s+to|because\s+of|responsible\s+for|triggers?|triggered|produces?|produced|prevents?|prevented|eliminates?|eliminated|eradicates?|eradicated|cures?|cured)\b/i;

const ABSOLUTIST_RE =
  /\b(?:always|never|every|everyone|everything|all|none|nobody|nothing|exclusively|solely|entirely|completely|totally|permanently|forever|universally|zero|impossible|only)\b/i;

const CONDITIONAL_RE =
  /\b(?:if|unless|assuming|provided\s+that|only\s+when|only\s+if)\b/i;

const CAUSAL_FAMILIES: ReadonlyArray<{ claimRe: RegExp; excerptRe: RegExp }> = [
  {
    claimRe: /\b(?:cause[sd]?|causing|causal(?:ly)?)\b/gi,
    excerptRe: /\b(?:cause[sd]?|causing|causal(?:ly)?)\b/i,
  },
  {
    claimRe: /\b(?:lead(?:s|ing)?|led)\s+to\b/gi,
    excerptRe: /\b(?:lead(?:s|ing)?|led)\s+to\b/i,
  },
  {
    claimRe: /\bresult(?:s|ed|ing)?\s+in\b/gi,
    excerptRe: /\bresult(?:s|ed|ing)?\s+in\b/i,
  },
  {
    claimRe: /\b(?:drive[sd]?|drove|driving|driven\s+by)\b/gi,
    excerptRe: /\b(?:drive[sd]?|drove|driving|driven\s+by)\b/i,
  },
  {
    claimRe: /\bdue\s+to\b/gi,
    excerptRe: /\bdue\s+to\b/i,
  },
  {
    claimRe: /\bbecause\s+of\b/gi,
    excerptRe: /\bbecause\s+of\b/i,
  },
  {
    claimRe: /\bresponsible\s+for\b/gi,
    excerptRe: /\bresponsible\s+for\b/i,
  },
  {
    claimRe: /\btrigger(?:s|ed|ing)?\b/gi,
    excerptRe: /\btrigger(?:s|ed|ing)?\b/i,
  },
  {
    claimRe: /\bproduc(?:e[sd]?|ing)\b/gi,
    excerptRe: /\bproduc(?:e[sd]?|ing)\b/i,
  },
  {
    claimRe: /\bprevent(?:s|ed|ing)?\b/gi,
    excerptRe: /\bprevent(?:s|ed|ing)?\b/i,
  },
  {
    claimRe: /\beliminat(?:e[sd]?|ing)\b/gi,
    excerptRe: /\beliminat(?:e[sd]?|ing)\b/i,
  },
  {
    claimRe: /\beradicat(?:e[sd]?|ing)\b/gi,
    excerptRe: /\beradicat(?:e[sd]?|ing)\b/i,
  },
  {
    claimRe: /\b(?:cure[sd]?|curing)\b/gi,
    excerptRe: /\b(?:cure[sd]?|curing)\b/i,
  },
  {
    claimRe: /\binduc(?:e[sd]?|ing)\b/gi,
    excerptRe: /\binduc(?:e[sd]?|ing)\b/i,
  },
];

function findUnsupportedScopeQualifiers(
  claimText: string,
  excerptText: string,
): Array<{ code: ScopeIssueCode; reason: string }> {
  const issues: Array<{ code: ScopeIssueCode; reason: string }> = [];
  for (const family of CAUSAL_FAMILIES) {
    family.claimRe.lastIndex = 0;
    for (const m of claimText.matchAll(family.claimRe)) {
      if (!family.excerptRe.test(excerptText)) {
        issues.push({
          code: "UNSUPPORTED_QUALIFIER",
          reason: `Claim introduces causal qualifier "${m[0]}" absent from the excerpt.`,
        });
        break;
      }
    }
  }
  for (const m of claimText.matchAll(new RegExp(ABSOLUTIST_RE.source, "gi"))) {
    const word = m[0].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\b${word}\\b`, "i").test(excerptText)) {
      issues.push({
        code: "UNSUPPORTED_QUALIFIER",
        reason: `Claim introduces absolutist qualifier "${m[0]}" absent from the excerpt.`,
      });
    }
  }
  for (const m of claimText.matchAll(new RegExp(CONDITIONAL_RE.source, "gi"))) {
    const phrase = m[0].toLowerCase().replace(/\s+/g, "\\s+");
    if (!new RegExp(`\\b${phrase}\\b`, "i").test(excerptText)) {
      issues.push({
        code: "UNSUPPORTED_QUALIFIER",
        reason: `Claim introduces conditional qualifier "${m[0]}" absent from the excerpt.`,
      });
    }
  }
  return issues;
}

const MONTH_MAP = new Map<string, string>([
  ["january", "01"], ["jan", "01"],
  ["february", "02"], ["feb", "02"],
  ["march", "03"], ["mar", "03"],
  ["april", "04"], ["apr", "04"],
  ["may", "05"],
  ["june", "06"], ["jun", "06"],
  ["july", "07"], ["jul", "07"],
  ["august", "08"], ["aug", "08"],
  ["september", "09"], ["sep", "09"], ["sept", "09"],
  ["october", "10"], ["oct", "10"],
  ["november", "11"], ["nov", "11"],
  ["december", "12"], ["dec", "12"],
]);

const SHORT_UNIT_RE =
  /(?:°\s*[CFK]\b|%|\b(?:dB|Hz|kHz|MHz|GHz|mm|cm|km|nm|um|μm|mg|kg|mL|ml|ms|eV|keV|MeV|ppm|ppb)\b|σ)/g;

const ISO_DATE_RE = /\b((?:18|19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g;
const NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;
const ACRONYM_RE = /\b[A-Z]{2,}\b/g;

const SUBCLAUSE_SPLIT_RE =
  /(?<=[.?!;])\s+|\s*;\s*|\s*,\s*(?:which|who|where|while|whereas|although|though|but|yet|and|or|so|because|since|thus|hence|therefore|proving|confirming|showing|demonstrating|establishing|indicating|suggesting|causing|leading|resulting|meaning|implying)\b|\s+\b(?:and|but|however|whereas|while|although|moreover|furthermore|additionally|nevertheless|nonetheless|therefore|consequently|because|since)\b\s+/i;

function stemToken(token: string): string {
  let t = token.toLowerCase();
  if (t.length >= 7 && t.endsWith("ation")) t = t.slice(0, -5);
  else if (t.length >= 7 && t.endsWith("ition")) t = t.slice(0, -5);
  else if (t.length >= 6 && t.endsWith("ment")) t = t.slice(0, -4);
  else if (t.length >= 6 && t.endsWith("tion")) t = t.slice(0, -4);
  else if (t.length >= 6 && t.endsWith("ings")) t = t.slice(0, -4);
  else if (t.length >= 5 && t.endsWith("ing")) t = t.slice(0, -3);
  else if (t.length >= 5 && t.endsWith("ied")) t = `${t.slice(0, -3)}y`;
  else if (t.length >= 5 && t.endsWith("ies")) t = `${t.slice(0, -3)}y`;
  else if (t.length >= 5 && t.endsWith("ed")) t = t.slice(0, -2);
  else if (t.length >= 5 && t.endsWith("es") && /(?:ss|sh|ch|x|z)es$/.test(t)) t = t.slice(0, -2);
  else if (t.length >= 4 && t.endsWith("s") && !/(?:ss|us|is)$/.test(t)) t = t.slice(0, -1);
  if (t.length >= 5 && t.endsWith("e") && !/(?:ee|ie|ue)$/.test(t)) t = t.slice(0, -1);
  return t;
}

function buildEvidenceGroundingSets(rawText: string): {
  normLower: string;
  exactTokens: Set<string>;
  stemmedTokens: Set<string>;
  numbers: Set<string>;
  monthNums: Set<string>;
  shortUnits: Set<string>;
  acronyms: Set<string>;
} {
  const norm = normalizeMatchText(rawText);
  const normLower = norm.toLowerCase();
  const exactTokens = contentTokens(norm);
  const stemmedTokens = new Set<string>();
  for (const t of exactTokens) {
    stemmedTokens.add(stemToken(t));
    // Also index hyphenated segments (e.g., ISO dates or compound labels)
    if (t.includes("-")) {
      for (const part of t.split("-")) {
        if (part.length >= 3 && !STOPWORDS.has(part)) {
          exactTokens.add(part);
          stemmedTokens.add(stemToken(part));
        }
      }
    }
  }

  const numbers = new Set<string>();
  for (const m of norm.matchAll(NUMBER_RE)) {
    numbers.add(m[0]);
  }
  const monthNums = new Set<string>();
  for (const m of norm.matchAll(ISO_DATE_RE)) {
    numbers.add(m[1]);
    numbers.add(m[2]);
    numbers.add(m[3]);
    numbers.add(String(Number(m[2])));
    numbers.add(String(Number(m[3])));
    monthNums.add(m[2]);
  }
  for (const t of exactTokens) {
    const mm = MONTH_MAP.get(t);
    if (mm) monthNums.add(mm);
  }
  const shortUnits = new Set<string>();
  for (const m of norm.matchAll(SHORT_UNIT_RE)) {
    shortUnits.add(m[0].replace(/\s+/g, "").toLowerCase());
  }
  const acronyms = new Set<string>();
  for (const m of norm.matchAll(ACRONYM_RE)) {
    acronyms.add(m[0].toLowerCase());
  }
  return { normLower, exactTokens, stemmedTokens, numbers, monthNums, shortUnits, acronyms };
}

function tokenSupported(
  token: string,
  ev: ReturnType<typeof buildEvidenceGroundingSets>,
): boolean {
  const lower = token.toLowerCase();
  if (ev.exactTokens.has(lower)) return true;
  const stemmed = stemToken(lower);
  if (ev.stemmedTokens.has(stemmed)) return true;
  const monthNum = MONTH_MAP.get(lower);
  if (monthNum && ev.monthNums.has(monthNum)) return true;
  return false;
}

function splitAtomicSubclauses(text: string): string[] {
  return text
    .split(SUBCLAUSE_SPLIT_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ---------------------------------------------------------------------------
// Ordered span, argument-order, number-binding, direction & qualifier guards
// ---------------------------------------------------------------------------

interface OrderedToken {
  norm: string;
  isNumber: boolean;
  isPunct: boolean;
  isSentenceEnd: boolean;
  isClauseSep: boolean;
  isDistinctive: boolean;
}

const ORDERED_STOPWORDS = new Set<string>([
  "the", "a", "an", "of", "in", "on", "at", "by", "for", "with", "from", "to",
  "into", "onto", "upon", "as", "is", "are", "was", "were", "be", "been", "being",
  "am", "do", "does", "did", "have", "has", "had", "this", "that", "these", "those",
  "it", "its", "their", "they", "them", "we", "our", "us", "you", "your", "he",
  "him", "his", "she", "her", "which", "who", "whom", "whose", "there", "here",
]);

const EXACT_UNIT_CANON = new Map<string, string>([
  ["%", "%"],
  ["percent", "%"],
  ["°c", "°c"],
  ["celsius", "°c"],
  ["°f", "°f"],
  ["fahrenheit", "°f"],
  ["°k", "°k"],
  ["kelvin", "°k"],
  ["σ", "σ"],
  ["sigma", "σ"],
  ["db", "db"],
  ["hz", "hz"],
  ["khz", "khz"],
  ["mhz", "mhz"],
  ["ghz", "ghz"],
  ["nm", "nm"],
  ["μm", "um"],
  ["um", "um"],
  ["mm", "mm"],
  ["cm", "cm"],
  ["km", "km"],
  ["m", "m"],
  ["meter", "m"],
  ["meters", "m"],
  ["metre", "m"],
  ["metres", "m"],
  ["mg", "mg"],
  ["g", "g"],
  ["gram", "g"],
  ["grams", "g"],
  ["kg", "kg"],
  ["kilogram", "kg"],
  ["kilograms", "kg"],
  ["tonne", "tonnes"],
  ["tonnes", "tonnes"],
  ["ml", "ml"],
  ["l", "l"],
  ["ms", "ms"],
  ["millisecond", "ms"],
  ["milliseconds", "ms"],
  ["s", "s"],
  ["sec", "s"],
  ["second", "s"],
  ["seconds", "s"],
  ["min", "min"],
  ["minute", "min"],
  ["minutes", "min"],
  ["hr", "hr"],
  ["hour", "hr"],
  ["hours", "hr"],
  ["ev", "ev"],
  ["kev", "kev"],
  ["mev", "mev"],
  ["ppm", "ppm"],
  ["ppb", "ppb"],
  ["$", "usd"],
  ["usd", "usd"],
  ["dollar", "usd"],
  ["dollars", "usd"],
  ["€", "eur"],
  ["eur", "eur"],
  ["£", "gbp"],
  ["gbp", "gbp"],
  ["¥", "jpy"],
  ["jpy", "jpy"],
]);

const DIRECTION_ANTONYM_PAIRS: ReadonlyArray<[RegExp, RegExp, string, string]> = [
  [/\bhigher\b/i, /\blower\b/i, "higher", "lower"],
  [/\bgreater\b/i, /\b(?:smaller|less|fewer)\b/i, "greater", "smaller/less/fewer"],
  [/\blarger\b/i, /\bsmaller\b/i, "larger", "smaller"],
  [/\bmore\b/i, /\b(?:less|fewer)\b/i, "more", "less/fewer"],
  [/\babove\b/i, /\bbelow\b/i, "above", "below"],
  [/\bover\b/i, /\bunder\b/i, "over", "under"],
  [/\bincreas(?:e[sd]?|ing)\b/i, /\bdecreas(?:e[sd]?|ing)\b/i, "increase", "decrease"],
  [/\b(?:rise[sd]?|rising|rose)\b/i, /\b(?:fall(?:s|ing)?|fell|drop(?:s|ped|ping)?)\b/i, "rise", "fall/drop"],
  [/\bgain(?:s|ed|ing)?\b/i, /\b(?:loss(?:es)?|lose[sd]?|lost)\b/i, "gain", "loss"],
  [/\bgrow(?:s|ing|th)?|grew\b/i, /\b(?:shrink(?:s|ing)?|shrank|declin(?:e[sd]?|ing))\b/i, "grow", "shrink/decline"],
  [/\bbefore\b/i, /\bafter\b/i, "before", "after"],
  [/\bearlier\b/i, /\blater\b/i, "earlier", "later"],
  [/\bprior\b/i, /\bsubsequent\b/i, "prior", "subsequent"],
  [/\blonger\b/i, /\bshorter\b/i, "longer", "shorter"],
  [/\bfaster\b/i, /\bslower\b/i, "faster", "slower"],
  [/\bstronger\b/i, /\bweaker\b/i, "stronger", "weaker"],
  [/\bwider\b/i, /\bnarrower\b/i, "wider", "narrower"],
  [/\b(?:warmer|hotter)\b/i, /\b(?:cooler|colder)\b/i, "warmer/hotter", "cooler/colder"],
  [/\bbetter\b/i, /\bworse\b/i, "better", "worse"],
  [/\bpositive\b/i, /\bnegative\b/i, "positive", "negative"],
  [/\bat\s+least\b/i, /\bat\s+most\b/i, "at least", "at most"],
  [/\bno\s+less\s+than\b/i, /\bno\s+more\s+than\b/i, "no less than", "no more than"],
  [/\bexceed(?:s|ed|ing)?\b/i, /\bfell?\s+below\b|\bbelow\b/i, "exceed", "below"],
  [/\boutperform(?:s|ed|ing)?\b/i, /\bunderperform(?:s|ed|ing)?\b/i, "outperform", "underperform"],
];

const SYMBOL_ANTONYM_PAIRS: ReadonlyArray<[string, string]> = [
  [">", "<"],
  ["≥", "≤"],
];

const FOLLOWING_QUALIFIER_SENTENCE_RE =
  /^(?:however|nevertheless|nonetheless|but|yet|although|though|even\s+so|conversely|on\s+the\s+other\s+hand|in\s+contrast|unfortunately|importantly|notably|caveat|caution|except|unless|excluding|only\s+(?:when|if|in|for|among)|this\s+(?:only|applies\s+only|does\s+not|did\s+not|may\s+not|cannot)|these\s+(?:results?|findings?|observations?|effects?|data)\s+(?:only|do\s+not|did\s+not|may\s+not|might\s+not|cannot|were\s+not|are\s+not|remain)|we\s+(?:did\s+not|could\s+not|cannot|failed\s+to)|no\s+(?:statistically|significant|evidence|difference|effect|clear)|cannot\s+(?:rule\s+out|exclude|confirm|establish))\b/i;

const RESTRICTIVE_QUALIFIER_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "if", re: /\bif\b/i },
  { label: "unless", re: /\bunless\b/i },
  { label: "except", re: /\bexcept\b/i },
  { label: "excluding", re: /\bexcluding\b/i },
  { label: "provided that", re: /\bprovided\s+that\b/i },
  { label: "assuming", re: /\bassuming\b/i },
  { label: "subject to", re: /\bsubject\s+to\b/i },
  { label: "only", re: /\bonly\b/i },
  { label: "only if", re: /\bonly\s+if\b/i },
  { label: "only when", re: /\bonly\s+when\b/i },
  { label: "without", re: /\bwithout\b/i },
];

const NUMERIC_QUALIFIER_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "at least", re: /\bat\s+least\b/i },
  { label: "at most", re: /\bat\s+most\b/i },
  { label: "up to", re: /\bup\s+to\b/i },
  { label: "no more than", re: /\bno\s+more\s+than\b/i },
  { label: "no less than", re: /\bno\s+less\s+than\b/i },
  { label: "more than", re: /\bmore\s+than\b/i },
  { label: "less than", re: /\bless\s+than\b/i },
  { label: "fewer than", re: /\bfewer\s+than\b/i },
  { label: "approximately", re: /\b(?:approximately|approx\.?|roughly|about|around)\b/i },
  { label: "±", re: /±/ },
];

const EPISTEMIC_CAVEAT_RE = /\bcannot\s+(?:rule\s+out|exclude)\b/gi;

const CLAUSE_CONJUNCTION_SEPS = new Set<string>([
  "and", "but", "while", "whereas", "although", "though", "or", "yet", "however",
]);

function normalizeOrderedText(text: string): string {
  return normalizeMatchText(text)
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\+\s*\/\s*-/g, " ± ")
    .replace(/±/g, " ± ")
    .replace(/<=/g, " ≤ ")
    .replace(/>=/g, " ≥ ")
    .replace(/°\s*([CFK])\b/gi, (_, u: string) => ` °${u.toLowerCase()} `)
    // PDF text extraction can separate the decimal point from both digits.
    .replace(
      /(?<=\d)\s+\.\s+(?=\d+(?:\s*(?:[.,!?;:]|\b(?:bleu|%|percent|sigma|σ|nm|μm|um|mm|cm|m|km|mg|g|kg|ml|mL|L|ms|s|sec|min|hr|Hz|kHz|MHz|GHz|eV|keV|MeV|K|°C|deg|ppm|ppb|dB|CI|SD|SE|IQR|OR|RR|HR|AUC|RMSE|MAE|R2|R²)\b)))/gi,
      ".",
    )
    .replace(/(\d),(\d{3})\b/g, "$1$2");
}

/**
 * Tokenizes while preserving unary signs (`-5`, `+3.2`) directly preceding numbers
 * so `-5 °C` never matches `5 °C`.
 */
function tokenizeOrderedWithSigns(text: string): OrderedToken[] {
  const norm = normalizeOrderedText(text);
  const out: OrderedToken[] = [];
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const rest = norm.slice(i);

    // Check degree unit first (°c, °f, °k)
    const degM = /^°[cfk]/i.exec(rest);
    if (degM) {
      const tok = degM[0].toLowerCase();
      out.push({ norm: tok, isNumber: false, isPunct: false, isSentenceEnd: false, isClauseSep: false, isDistinctive: true });
      i += degM[0].length;
      continue;
    }

    // Special comparator / unit / uncertainty symbols
    const symM = /^(?:±|≤|≥|[<>=%$€£¥σ])/.exec(rest);
    if (symM) {
      const tok = symM[0];
      out.push({ norm: tok, isNumber: false, isPunct: false, isSentenceEnd: false, isClauseSep: false, isDistinctive: true });
      i += tok.length;
      continue;
    }

    // DOI token (e.g. 10.7777/acoustics-a)
    const doiM = /^10\.\d{4,9}\/[^\s,;!?()"'.]+(?:\.[^\s,;!?()"'.]+)*/i.exec(rest);
    if (doiM) {
      const tok = doiM[0].toLowerCase().replace(/\.$/, "");
      out.push({ norm: tok, isNumber: false, isPunct: false, isSentenceEnd: false, isClauseSep: false, isDistinctive: true });
      i += tok.length;
      continue;
    }

    // Unary signed number (-5, +3.2) when previous char is whitespace/start/punct (not word/digit)
    const prevNonSpace = out.length > 0 ? out[out.length - 1] : null;
    const prevChar = i > 0 ? norm[i - 1] : "";
    const canBeUnary =
      !prevChar ||
      /[\s(=<>,;:([±≤≥]/.test(prevChar) ||
      (prevNonSpace !== null && (prevNonSpace.isPunct || /^[=<>,;:±≤≥]$/.test(prevNonSpace.norm)));
    if (canBeUnary) {
      const signedM = /^([+-]\d+(?:\.\d+)?)(?![A-Za-z0-9])/.exec(rest);
      if (signedM) {
        const tok = signedM[1];
        out.push({ norm: tok, isNumber: true, isPunct: false, isSentenceEnd: false, isClauseSep: false, isDistinctive: true });
        i += tok.length;
        continue;
      }
    }

    // ISO date or hyphenated alphanumeric/numeric identifier, or plain number/word
    const wordM = /^(?:\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)?|[A-Za-z0-9]+(?:[-'/][A-Za-z0-9]+)*)/.exec(rest);
    if (wordM) {
      const tok = wordM[0].toLowerCase();
      const isNumber = /^\d+(?:\.\d+)?$/.test(tok);
      const isClauseSep = CLAUSE_CONJUNCTION_SEPS.has(tok);
      const isDistinctive = isNumber || (!ORDERED_STOPWORDS.has(tok) && tok.length >= 1);
      out.push({ norm: tok, isNumber, isPunct: false, isSentenceEnd: false, isClauseSep, isDistinctive });
      i += tok.length;
      continue;
    }

    // Punctuation boundary
    if (/^[.,;:?!()]$/.test(ch)) {
      const isSentenceEnd = /^[.?!;]$/.test(ch);
      out.push({
        norm: ch,
        isNumber: false,
        isPunct: true,
        isSentenceEnd,
        isClauseSep: /^[.,;:?!]$/.test(ch),
        isDistinctive: false,
      });
      i += 1;
      continue;
    }

    // Skip stray quotes/symbols (preserve any unhandled non-space symbol as token)
    if (!/^["'`]$/.test(ch)) {
      out.push({ norm: ch.toLowerCase(), isNumber: false, isPunct: false, isSentenceEnd: false, isClauseSep: false, isDistinctive: true });
    }
    i += 1;
  }
  return out;
}

function stripOuterQuotesAndTrailingPeriod(tokens: readonly OrderedToken[]): {
  tokens: OrderedToken[];
  hadTrailingPeriod: boolean;
} {
  const end = tokens.length;
  if (end > 0 && tokens[end - 1].norm === ".") {
    return { tokens: tokens.slice(0, end - 1), hadTrailingPeriod: true };
  }
  return { tokens: [...tokens], hadTrailingPeriod: false };
}

function splitTokensIntoSentences(tokens: readonly OrderedToken[]): OrderedToken[][] {
  const sents: OrderedToken[][] = [];
  let cur: OrderedToken[] = [];
  for (const t of tokens) {
    cur.push(t);
    if (t.isSentenceEnd) {
      if (cur.some((x) => !x.isPunct)) sents.push(cur);
      cur = [];
    }
  }
  if (cur.some((x) => !x.isPunct)) sents.push(cur);
  return sents;
}

function splitTokensIntoAtomicSegments(tokens: readonly OrderedToken[]): OrderedToken[][] {
  const segs: OrderedToken[][] = [];
  let cur: OrderedToken[] = [];
  for (const t of tokens) {
    if (t.isClauseSep) {
      if (cur.some((x) => !x.isPunct)) segs.push(cur);
      cur = [];
    } else {
      cur.push(t);
    }
  }
  if (cur.some((x) => !x.isPunct)) segs.push(cur);
  return segs;
}

function extractNormalizedExactUnits(text: string): Set<string> {
  const tokens = tokenizeOrderedWithSigns(text);
  const units = new Set<string>();
  for (const t of tokens) {
    const canon = EXACT_UNIT_CANON.get(t.norm);
    if (canon) units.add(canon);
  }
  // Also catch multi-word/attached patterns missed by single-token map
  const norm = normalizeOrderedText(text).toLowerCase();
  for (const m of norm.matchAll(/(?:°\s*[cfk]\b|%|\b(?:db|hz|khz|mhz|ghz|mm|cm|km|nm|um|μm|mg|kg|ml|ms|ev|kev|mev|ppm|ppb|celsius|fahrenheit|kelvin|percent|dollars?|usd|eur|gbp)\b|σ)/gi)) {
    const key = m[0].replace(/\s+/g, "").toLowerCase();
    const canon = EXACT_UNIT_CANON.get(key);
    if (canon) units.add(canon);
  }
  return units;
}

function extractNumberUnitPairs(tokens: readonly OrderedToken[]): Set<string> {
  const pairs = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].isNumber) {
      const next = tokens[i + 1];
      const canon = EXACT_UNIT_CANON.get(next.norm);
      if (canon) {
        pairs.add(`${tokens[i].norm}|${canon}`);
      } else if (next.norm === "±" && i + 3 < tokens.length && tokens[i + 2].isNumber) {
        const afterErr = EXACT_UNIT_CANON.get(tokens[i + 3].norm);
        if (afterErr) pairs.add(`${tokens[i].norm}|${afterErr}`);
      }
    }
  }
  return pairs;
}

function canonicalUnitOrNull(tok: string): string | null {
  return EXACT_UNIT_CANON.get(tok) ?? null;
}

function tokensMatchForScope(a: OrderedToken, b: OrderedToken): boolean {
  if (a.norm === b.norm) return true;
  const ua = canonicalUnitOrNull(a.norm);
  const ub = canonicalUnitOrNull(b.norm);
  if (ua && ub && ua === ub) return true;
  return false;
}

/**
 * Normalizes the single narrow noun-head year-premodifier pattern
 * `<noun> (from|in|of) <YYYY>` -> `<YYYY> <noun>` strictly for claim-to-excerpt
 * scope alignment (NEVER used in `validateAndBuildLinkedAnswer`, which enforces
 * exact ordered spans). Does not reorder numbers across verbs, prepositions, or entities.
 */
function normalizeYearHeadModifierForScope(tokens: readonly OrderedToken[]): OrderedToken[] {
  const out = [...tokens];
  for (let i = 0; i + 2 < out.length; i++) {
    const noun = out[i];
    const prep = out[i + 1];
    const yr = out[i + 2];
    if (
      noun.isDistinctive &&
      !noun.isNumber &&
      (prep.norm === "from" || prep.norm === "in" || prep.norm === "of") &&
      /^(?:18|19|20)\d{2}$/.test(yr.norm)
    ) {
      // Only rewrite when the next token after the year is NOT another noun directly
      // binding the year (avoid shifting `"deaths in 2024 study"`).
      const after = out[i + 3];
      if (!after || after.isPunct || ORDERED_STOPWORDS.has(after.norm) || CLAUSE_CONJUNCTION_SEPS.has(after.norm)) {
        out.splice(i, 3, yr, noun);
        i += 1;
      }
    }
  }
  return out;
}

function isMonotonicExactSubsequence(
  claimSeq: readonly OrderedToken[],
  excerptSeq: readonly OrderedToken[],
): boolean {
  if (claimSeq.length === 0) return true;
  let ci = 0;
  for (let ei = 0; ei < excerptSeq.length && ci < claimSeq.length; ei++) {
    if (tokensMatchForScope(claimSeq[ci], excerptSeq[ei])) {
      ci += 1;
    }
  }
  return ci === claimSeq.length;
}

function isMonotonicSubsequenceAllowingYearHead(
  claimSeq: readonly OrderedToken[],
  excerptSeq: readonly OrderedToken[],
): boolean {
  if (isMonotonicExactSubsequence(claimSeq, excerptSeq)) return true;
  const normExc = normalizeYearHeadModifierForScope(excerptSeq);
  const normExcDist = normExc.filter((t) => t.isDistinctive);
  const claimDist = claimSeq.filter((t) => t.isDistinctive);
  if (isMonotonicExactSubsequence(claimDist, normExcDist)) {
    return true;
  }
  return false;
}

function extractFromToPairs(tokens: readonly OrderedToken[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < tokens.length - 3; i++) {
    if (tokens[i].norm === "from") {
      const fromVal = tokens[i + 1];
      if (!fromVal.isDistinctive) continue;
      // Find `to` within next 4 tokens in the same segment
      for (let j = i + 2; j < Math.min(tokens.length - 1, i + 6); j++) {
        if (tokens[j].isClauseSep) break;
        if (tokens[j].norm === "to" && tokens[j + 1].isDistinctive) {
          pairs.push([fromVal.norm, tokens[j + 1].norm]);
          break;
        }
      }
    }
  }
  return pairs;
}

function extractComparatorPairs(tokens: readonly OrderedToken[]): Array<[string, string, string]> {
  const pairs: Array<[string, string, string]> = [];
  for (let i = 1; i < tokens.length - 1; i++) {
    const op = tokens[i].norm;
    if (op === "<" || op === ">" || op === "≤" || op === "≥") {
      const left = tokens[i - 1];
      const right = tokens[i + 1];
      if (left.isDistinctive && right.isDistinctive) {
        pairs.push([left.norm, op, right.norm]);
      }
    }
  }
  return pairs;
}

interface ScopeClauseUnit {
  /** Text used to evaluate polarity and restrictive qualifiers. */
  scopeText: string;
  /** Text including any neutral colon lead-in (used strictly for token coverage). */
  coverageText: string;
  /** Raw text of the preceding clause if any. */
  isListItem: boolean;
}

const SCOPE_SENTENCE_ABBREV_RE =
  /(?:\bet\s+al|\bfigs?|\beqs?|\brefs?|\bvs|\bcf|\bdr|\bprof|\bmr|\bms|\bmrs|\bst|\bno|\bvol|\bpp|\bp|\bapprox|\bal|\be\.g|\bi\.e|\bca|\bsec|\bch|\btab)$/i;

const SAME_CLAUSE_COMMA_FOLLOWER_RE =
  /^(?:not|no|nor|neither|never|without|except|excluding|excluded|unless|only|if|provided\s+that|assuming|subject\s+to|but|and|or|especially|particularly|including|such\s+as|specifically)\b/i;

const LIST_ITEM_START_RE =
  /^(?:one|another|the\s+other|the\s+first|the\s+second|the\s+third|a\s+second|a\s+third|first|second|third|\(\d+\)|\d+\))\b/i;

const CONTRASTIVE_OPENER_RE =
  /^(?:unlike|in\s+contrast\s+to|compared\s+(?:to|with)|as\s+opposed\s+to|whereas|while|although|though|even\s+though)\b/i;

const CONTRASTIVE_TRANSITION_RE =
  /^(?:however|but|yet|nevertheless|nonetheless|conversely|although|though|even\s+so|on\s+the\s+other\s+hand|in\s+contrast)\b/i;

const SCOPE_STOPWORDS = new Set<string>([
  ...STOPWORDS,
  "a", "an", "of", "in", "on", "at", "by", "to", "as", "is", "be", "am", "do",
  "no", "not", "nor", "never", "neither", "either", "any", "none", "without",
]);

function splitSentenceForScope(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "." && ch !== "?" && ch !== "!" && ch !== ";" && ch !== "\n") continue;
    if (ch !== "\n") {
      const next = text[i + 1];
      if (next !== undefined && !/\s/.test(next)) continue;
      if (ch === "." && SCOPE_SENTENCE_ABBREV_RE.test(text.slice(start, i).trim())) continue;
    }
    const seg = text.slice(start, i).trim();
    if (seg) out.push(seg);
    start = i + 1;
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function splitCommaSegmentsPreservingQualifiers(
  text: string,
  shouldSplitBefore: (afterComma: string) => boolean,
): string[] {
  const segments: string[] = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === ",") {
      const after = text.slice(i + 1).trimStart();
      if (
        after.length > 0 &&
        !SAME_CLAUSE_COMMA_FOLLOWER_RE.test(after) &&
        shouldSplitBefore(after)
      ) {
        const seg = text.slice(start, i).trim();
        if (seg) segments.push(seg);
        start = i + 1;
      }
    }
    i += 1;
  }
  const tail = text.slice(start).trim();
  if (tail) segments.push(tail);
  return segments;
}

function splitExcerptIntoScopeClauses(rawText: string): ScopeClauseUnit[] {
  const norm = normalizeMatchText(rawText);
  const sentences = splitSentenceForScope(norm);
  const units: ScopeClauseUnit[] = [];

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;

    // 1. Colon-introduced enumerated list items (e.g. "We compared two configurations: one ..., one ...").
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
      const leadIn = trimmed.slice(0, colonIdx).trim();
      const body = trimmed.slice(colonIdx + 1).trim();
      const leadInHasQualifier =
        CLAUSE_NEGATION_RE.test(leadIn.replace(EPISTEMIC_CAVEAT_RE, " ")) ||
        NEGATION_RE.test(leadIn.replace(EPISTEMIC_CAVEAT_RE, " ")) ||
        RESTRICTIVE_QUALIFIER_PATTERNS.some((q) => q.re.test(leadIn));
      const items = splitCommaSegmentsPreservingQualifiers(body, (after) =>
        LIST_ITEM_START_RE.test(after),
      );
      if (items.length >= 2) {
        for (const item of items) {
          units.push({
            scopeText: leadInHasQualifier ? `${leadIn}: ${item}` : item,
            coverageText: `${leadIn}: ${item}`,
            isListItem: true,
          });
        }
        continue;
      }
    }

    // 2. Contrastive subordinate openers (e.g. "Unlike Experiment B, which found no signal, Experiment A detected a signal.").
    if (CONTRASTIVE_OPENER_RE.test(trimmed)) {
      const parts = splitCommaSegmentsPreservingQualifiers(trimmed, () => true);
      if (parts.length >= 2) {
        for (const part of parts) {
          units.push({ scopeText: part, coverageText: part, isListItem: false });
        }
        continue;
      }
    }

    units.push({ scopeText: trimmed, coverageText: trimmed, isListItem: false });
  }

  return units.length > 0
    ? units
    : [{ scopeText: norm, coverageText: norm, isListItem: false }];
}

function extractScopeSubjectPairs(text: string): Set<string> {
  // Capture entity/label pairs such as "experiment a", "experiment b", "cohort b",
  // "group 1", "group 2", "model x", preserving single-letter/numeric identifiers.
  const out = new Set<string>();
  const norm = normalizeMatchText(text).toLowerCase();
  const re = /\b([a-z]{3,})\s+([a-z]|\d+[a-z]?)\b/g;
  for (const m of norm.matchAll(re)) {
    const noun = m[1];
    const label = m[2];
    if (SCOPE_STOPWORDS.has(noun)) continue;
    // Skip indefinite article "a" before a common verb/noun by only allowing single-letter
    // labels that are NOT immediately followed by another lowercase word? Wait: in
    // "Experiment A detected a signal", "detected" IS a lowercase word!
    // Use original casing when available: in "Experiment A detected a signal", "A" is uppercase!
    const origIdx = m.index ?? -1;
    if (label === "a" && origIdx >= 0) {
      const rawSlice = normalizeMatchText(text).slice(origIdx, origIdx + m[0].length);
      if (!/\sA$/.test(rawSlice)) continue;
    }
    out.add(`${noun} ${label}`);
  }
  return out;
}

function extractScopeMatchStems(text: string): Set<string> {
  const tokens = normalizeMatchText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length >= 2 && !SCOPE_STOPWORDS.has(t));
  return new Set(tokens.map((t) => stemToken(t)));
}

function selectMatchingScopeUnit(
  propText: string,
  excerptText: string,
): { matchedText: string; isExactSingleUnit: boolean; ambiguous: boolean } {
  const units = splitExcerptIntoScopeClauses(excerptText);
  if (units.length <= 1) {
    return { matchedText: excerptText, isExactSingleUnit: true, ambiguous: false };
  }

  // Multi-clause propositions must be checked against the full excerpt.
  const propUnits = splitExcerptIntoScopeClauses(propText);
  if (propUnits.length >= 2) {
    return { matchedText: excerptText, isExactSingleUnit: false, ambiguous: false };
  }

  const propStems = extractScopeMatchStems(propText);
  const propPairs = extractScopeSubjectPairs(propText);
  if (propStems.size === 0 && propPairs.size === 0) {
    return { matchedText: excerptText, isExactSingleUnit: false, ambiguous: true };
  }

  const excerptAllStems = extractScopeMatchStems(excerptText);
  const excerptAllPairs = extractScopeSubjectPairs(excerptText);
  const groundedPropStems = Array.from(propStems).filter((s) => excerptAllStems.has(s));
  const groundedPropPairs = Array.from(propPairs).filter((p) => excerptAllPairs.has(p));

  const scored = units.map((unit, idx) => {
    const unitCovStems = extractScopeMatchStems(unit.coverageText);
    const unitScopePairs = extractScopeSubjectPairs(unit.scopeText);
    const stemHits = groundedPropStems.filter((s) => unitCovStems.has(s)).length;
    const pairHits = groundedPropPairs.filter((p) => unitScopePairs.has(p)).length;
    const missingPairs = groundedPropPairs.length - pairHits;
    const missingStems = groundedPropStems.length - stemHits;
    const score = pairHits * 10 + stemHits;
    return { unit, idx, stemHits, pairHits, missingPairs, missingStems, score };
  });

  // Prefer units that match every grounded subject pair (e.g. "experiment a").
  const sorted = [...scored].sort((a, b) => {
    if (a.missingPairs !== b.missingPairs) return a.missingPairs - b.missingPairs;
    if (a.missingStems !== b.missingStems) return a.missingStems - b.missingStems;
    return b.score - a.score;
  });

  const best = sorted[0];
  if (!best || best.score === 0) {
    return { matchedText: excerptText, isExactSingleUnit: false, ambiguous: true };
  }
  // If the proposition requires tokens/pairs spread across multiple units, stay conservative.
  if (best.missingPairs > 0 || best.missingStems > 0) {
    return { matchedText: excerptText, isExactSingleUnit: false, ambiguous: true };
  }

  // If another unit also satisfies every grounded subject pair and ties on content coverage,
  // or is a contrastive follow-up about the same subject (or without a competing subject
  // of the same noun), stay conservative and inspect the combined text.
  const bestSubjectPairs = extractScopeSubjectPairs(best.unit.scopeText);
  const bestSubjectNouns = new Set(Array.from(bestSubjectPairs).map((p) => p.split(" ")[0]));
  const competing = sorted.slice(1).filter((cand) => {
    if (cand.missingPairs === 0 && cand.missingStems === 0) return true;
    if (
      cand.idx === best.idx + 1 &&
      CONTRASTIVE_TRANSITION_RE.test(cand.unit.scopeText)
    ) {
      if (cand.missingPairs === 0 && groundedPropPairs.length > 0) return true;
      const candPairs = extractScopeSubjectPairs(cand.unit.scopeText);
      const introducesCompetingSubject = Array.from(candPairs).some((p) => {
        const noun = p.split(" ")[0];
        return bestSubjectNouns.has(noun) && !bestSubjectPairs.has(p);
      });
      if (!introducesCompetingSubject) return true;
    }
    return false;
  });

  if (competing.length > 0) {
    const combined = [best, ...competing]
      .sort((a, b) => a.idx - b.idx)
      .map((c) => c.unit.scopeText)
      .join("; ");
    return { matchedText: combined, isExactSingleUnit: false, ambiguous: true };
  }

  return { matchedText: best.unit.scopeText, isExactSingleUnit: true, ambiguous: false };
}

/**
 * Checks directional consistency, exact units, exact years, number/subject & number/unit
 * bindings, negation scope, argument order, and dropped restrictive/numeric qualifiers
 * between a claim proposition and an anchored excerpt.
 */
function checkStructuralAlignment(params: {
  claimText: string;
  claimTime?: string | null;
  excerptText: string;
  role: "support" | "challenge" | "context" | "attribution";
}): { ok: boolean; issueCodes: ScopeIssueCode[]; reasons: string[] } {
  const { claimText, claimTime, excerptText, role } = params;
  if (role !== "support") {
    return { ok: true, issueCodes: [], reasons: [] };
  }

  const issueCodes: ScopeIssueCode[] = [];
  const reasons: string[] = [];

  const scopeUnit = selectMatchingScopeUnit(claimText, excerptText);
  const scopeRawNorm = normalizeOrderedText(scopeUnit.matchedText);
  const scopeTokens = tokenizeOrderedWithSigns(scopeUnit.matchedText);

  const claimRawNorm = normalizeOrderedText(claimText);
  const excRawNorm = normalizeOrderedText(excerptText);
  const claimTokens = tokenizeOrderedWithSigns(claimText);
  const excTokens = tokenizeOrderedWithSigns(excerptText);

  // 1. Directional / comparative antonym reversal
  for (const [reA, reB, labelA, labelB] of DIRECTION_ANTONYM_PAIRS) {
    const cHasA = reA.test(claimRawNorm);
    const cHasB = reB.test(claimRawNorm);
    const eHasA = reA.test(excRawNorm);
    const eHasB = reB.test(excRawNorm);
    if (cHasA && !cHasB && eHasB && !eHasA) {
      issueCodes.push("DIRECTION_MISMATCH");
      reasons.push(`Claim uses "${labelA}" while excerpt uses opposite direction "${labelB}".`);
    } else if (cHasB && !cHasA && eHasA && !eHasB) {
      issueCodes.push("DIRECTION_MISMATCH");
      reasons.push(`Claim uses "${labelB}" while excerpt uses opposite direction "${labelA}".`);
    }
  }
  for (const [symA, symB] of SYMBOL_ANTONYM_PAIRS) {
    const cA = claimTokens.some((t) => t.norm === symA);
    const cB = claimTokens.some((t) => t.norm === symB);
    const eA = excTokens.some((t) => t.norm === symA);
    const eB = excTokens.some((t) => t.norm === symB);
    if ((cA && !cB && eB && !eA) || (cB && !cA && eA && !eB)) {
      issueCodes.push("DIRECTION_MISMATCH");
      reasons.push(`Claim comparison operator conflicts with excerpt operator (${symA} vs ${symB}).`);
    }
  }

  // 2. `from X to Y` direction reversal
  const cFromTo = extractFromToPairs(claimTokens);
  const eFromTo = extractFromToPairs(excTokens);
  for (const [cFrom, cTo] of cFromTo) {
    if (eFromTo.some(([eFrom, eTo]) => eFrom === cTo && eTo === cFrom && cFrom !== cTo)) {
      issueCodes.push("DIRECTION_MISMATCH");
      reasons.push(`Claim reverses directional range "from ${cFrom} to ${cTo}".`);
    }
  }

  // 3. Symbol comparator reversal (`A > B` vs `B > A`)
  const cComp = extractComparatorPairs(claimTokens);
  const eComp = extractComparatorPairs(excTokens);
  for (const [cl, op, cr] of cComp) {
    if (eComp.some(([el, eop, er]) => eop === op && el === cr && er === cl && cl !== cr)) {
      issueCodes.push("DIRECTION_MISMATCH");
      reasons.push(`Claim reverses comparator arguments "${cl} ${op} ${cr}".`);
    }
  }

  // 4. Exact unit check (e.g., mm != km, °C != °F)
  const claimUnits = extractNormalizedExactUnits(claimText);
  const excUnits = extractNormalizedExactUnits(excerptText);
  for (const u of claimUnits) {
    if (excUnits.size > 0 && !excUnits.has(u)) {
      issueCodes.push("UNIT_MISMATCH");
      reasons.push(`Claim uses unit "${u}" absent from excerpt units (${Array.from(excUnits).join(", ")}).`);
    }
  }

  // 5. All claim years must appear when excerpt specifies explicit years
  const claimYears = extractYears(`${claimText} ${claimTime ?? ""}`);
  const excYears = extractYears(excerptText);
  if (claimYears.size > 0 && excYears.size > 0) {
    for (const y of claimYears) {
      if (!excYears.has(y)) {
        issueCodes.push("YEAR_MISMATCH");
        reasons.push(`Claim references year ${y} absent from excerpt year(s) (${Array.from(excYears).join(", ")}).`);
      }
    }
  }

  // 6. Number/unit binding check (e.g. `25 mm` vs `10 mm`)
  const excNumSet = new Set(excTokens.filter((t) => t.isNumber).map((t) => t.norm));
  for (const t of claimTokens) {
    if (t.isNumber && !excNumSet.has(t.norm)) {
      // Allow ISO date components already indexed by ISO_DATE_RE
      const isoPartMatch = Array.from(excRawNorm.matchAll(ISO_DATE_RE)).some(
        (m) => m[1] === t.norm || m[2] === t.norm || m[3] === t.norm || String(Number(m[2])) === t.norm || String(Number(m[3])) === t.norm,
      );
      if (!isoPartMatch) {
        issueCodes.push("NUMBER_BINDING_MISMATCH");
        reasons.push(`Claim states numeric value "${t.norm}" absent from the excerpt.`);
      }
    }
  }
  const claimNumUnits = extractNumberUnitPairs(claimTokens);
  const excNumUnits = extractNumberUnitPairs(excTokens);
  for (const pair of claimNumUnits) {
    if (!excNumUnits.has(pair)) {
      const [num, unit] = pair.split("|");
      issueCodes.push("NUMBER_BINDING_MISMATCH");
      reasons.push(`Claim binds number "${num}" to unit "${unit}", which does not appear together in the excerpt.`);
    }
  }

  // 7. Number sequence & atomic-segment subject/number binding check
  // Separate 4-digit year tokens from measurement numbers so moving a sole year
  // qualifier ("from 2024 ... 2.1 °C" vs "2.1 °C in 2024") does not masquerade as
  // a swapped measurement, while swapped measurements or swapped years always fail.
  const isYearTok = (tok: OrderedToken, tokens?: readonly OrderedToken[], index = -1) => {
    if (!tok.isNumber || !/^(?:18|19|20)\d{2}$/.test(tok.norm)) return false;
    const next = index >= 0 ? tokens?.[index + 1]?.norm : undefined;
    return !next || !/^(?:participants?|points?|responses?|cases?|records?|samples?|subjects?|people|patients?|items?|trials?)$/i.test(next);
  };
  const claimSegs = splitTokensIntoAtomicSegments(claimTokens);
  const excSegs = splitTokensIntoAtomicSegments(excTokens);
  const excSentenceSegs = splitTokensIntoSentences(excTokens);
  const checkForwardSubseq = (sub: string[], sup: string[]) => {
    let ni = 0;
    for (let ei = 0; ei < sup.length && ni < sub.length; ei++) {
      if (sup[ei] === sub[ni]) ni += 1;
    }
    return ni === sub.length;
  };
  const claimNumSeq = claimTokens.filter((t) => t.isNumber).map((t) => t.norm);
  const claimNonYearSeq = claimTokens.filter((t) => t.isNumber && !isYearTok(t)).map((t) => t.norm);
  const excNonYearSeq = excTokens.filter((t) => t.isNumber && !isYearTok(t)).map((t) => t.norm);
  if (claimNonYearSeq.length >= 2 && excNonYearSeq.length >= 2) {
    if (!checkForwardSubseq(claimNonYearSeq, excNonYearSeq)) {
      issueCodes.push("NUMBER_BINDING_MISMATCH");
      reasons.push("Numeric values appear in a different order than in the excerpt.");
    }
  }
  const claimYearSeq = claimTokens.filter((t, i) => isYearTok(t, claimTokens, i)).map((t) => t.norm);
  const excYearSeq = excTokens.filter((t, i) => isYearTok(t, excTokens, i)).map((t) => t.norm);
  if (claimYearSeq.length >= 2 && excYearSeq.length >= 2) {
    if (!checkForwardSubseq(claimYearSeq, excYearSeq)) {
      issueCodes.push("NUMBER_BINDING_MISMATCH");
      reasons.push("Year values appear in a different order than in the excerpt.");
    }
  }

  for (const cs of claimSegs) {
    // Years are scope metadata checked above; they should not have to share a
    // comma-delimited subject segment with a separately reported measurement.
    const csNums = cs.filter((t, i) => t.isNumber && !isYearTok(t, cs, i)).map((t) => t.norm);
    if (csNums.length === 0) continue;
    const csExactShared = cs.filter(
      (t) =>
        t.isDistinctive &&
        !isYearTok(t, cs, cs.indexOf(t)) &&
        !t.isNumber &&
        excTokens.some((et) => tokensMatchForScope(t, et)),
    );
    const sameAtomicSegment = (es: readonly OrderedToken[]) => {
      const esNums = new Set(es.filter((t) => t.isNumber).map((t) => t.norm));
      if (!csNums.every((n) => esNums.has(n))) return false;
      return csExactShared.every((ct) => es.some((et) => tokensMatchForScope(ct, et)));
    };
    const singleNumberIntroFrame = (es: readonly OrderedToken[]) => {
      if (csNums.length !== 1) return false;
      const segments = splitTokensIntoAtomicSegments(es);
      const numberSegmentIndex = segments.findIndex((segment) =>
        segment.some((t) => t.isNumber && t.norm === csNums[0]),
      );
      if (numberSegmentIndex < 1) return false;
      const prefix = segments.slice(0, numberSegmentIndex).flat();
      const resultSegment = segments[numberSegmentIndex]!;
      const prefixHead = prefix.find((t) => !t.isPunct)?.norm;
      if (!prefixHead || !/^(?:with|using|under|through|based)$/.test(prefixHead)) return false;
      if (resultSegment[0]?.norm !== "we" && resultSegment[0]?.norm !== "our") return false;
      if (!resultSegment.some((t) => /^(?:achieve[sd]?|obtain(?:ed|s)?|report(?:ed|s)?|measure[ds]?|record(?:ed|s)?|find(?:s|ing)?|estimate[ds]?)$/.test(t.norm))) return false;
      const firstNumberIndex = cs.findIndex((t) => t.isNumber && !isYearTok(t, cs, cs.indexOf(t)));
      const subjectTokens = cs.slice(0, firstNumberIndex).filter(
        (t) => t.isDistinctive && !t.isNumber && !t.isPunct && !t.isClauseSep && !/^(?:achieve[sd]?|obtain(?:ed|s)?|report(?:ed|s)?|measure[ds]?|record(?:ed|s)?|find(?:s|ing)?|estimate[ds]?)$/.test(t.norm),
      );
      const prefixTokens = prefix.filter((t) => t.isDistinctive && !t.isNumber && !t.isPunct);
      return subjectTokens.length >= 2 && checkForwardSubseq(
        subjectTokens.map((t) => t.norm),
        prefixTokens.map((t) => t.norm),
      );
    };
    const matchingExcSeg = excSegs.find(sameAtomicSegment) ??
      (csNums.length === 1
        ? excSentenceSegs.find((es) => {
            const numberSegment = splitTokensIntoAtomicSegments(es).find((segment) =>
              segment.some((t) => t.isNumber && t.norm === csNums[0]),
            );
            const startsContinuation = /ing$/.test(numberSegment?.[0]?.norm ?? "");
            const hasConjunction = es.some((t) => CLAUSE_CONJUNCTION_SEPS.has(t.norm));
            return (!hasConjunction && startsContinuation && sameAtomicSegment(es)) || singleNumberIntroFrame(es);
          })
        : undefined);
    if (!matchingExcSeg) {
      issueCodes.push("NUMBER_BINDING_MISMATCH");
      reasons.push(
        `Numeric value(s) (${csNums.join(", ")}) are not bound to the same subject/context segment as in the excerpt.`,
      );
    }
  }

  // 8. Argument order & negation-scope order check (exact-matched distinctive tokens + numbers + negation words)
  const allowSoleYearReposition =
    claimYearSeq.length === 1 &&
    excYearSeq.length === 1 &&
    claimYearSeq[0] === excYearSeq[0] &&
    !claimTokens.some(
      (t) =>
        t.norm === "from" ||
        t.norm === "than" ||
        t.norm === "<" ||
        t.norm === ">" ||
        t.norm === "≤" ||
        t.norm === "≥",
    );
  const excAllExact = new Set(excTokens.filter((t) => t.isDistinctive).map((t) => canonicalUnitOrNull(t.norm) ?? t.norm));
  const claimSharedOrdered = claimTokens.filter((t) => {
    if (!t.isDistinctive) return false;
    if (allowSoleYearReposition && isYearTok(t)) return false;
    const key = canonicalUnitOrNull(t.norm) ?? t.norm;
    return excAllExact.has(key);
  });
  if (claimSharedOrdered.length >= 2) {
    const excAllDistinctive = excTokens.filter(
      (t) => t.isDistinctive && !(allowSoleYearReposition && isYearTok(t)),
    );
    const orderOk = isMonotonicSubsequenceAllowingYearHead(claimSharedOrdered, excAllDistinctive);
    if (!orderOk) {
      // Distinguish swapped numbers vs reversed subject/argument order
      const isNumberSwap =
        claimSharedOrdered.some((t) => t.isNumber) &&
        !isMonotonicExactSubsequence(
          claimSharedOrdered.filter((t) => t.isNumber),
          excAllDistinctive.filter((t) => t.isNumber),
        );
      issueCodes.push(isNumberSwap ? "NUMBER_BINDING_MISMATCH" : "ARGUMENT_ORDER_MISMATCH");
      reasons.push(
        isNumberSwap
          ? "Numbers and their associated subjects do not preserve excerpt order."
          : "Argument or subject/object order in the claim reverses or rearranges the excerpt.",
      );
    }
  }

  // 9. Preserved restrictive / conditional / exception qualifiers (scoped to matching clause/list item)
  for (const q of RESTRICTIVE_QUALIFIER_PATTERNS) {
    if (q.re.test(scopeRawNorm) && !q.re.test(claimRawNorm)) {
      issueCodes.push("QUALIFIER_DROPPED");
      reasons.push(`Claim drops restrictive/conditional qualifier "${q.label}" present in the excerpt.`);
    }
  }

  // 10. Preserved numeric bound/uncertainty qualifiers (`at least`, `approximately`, `±`, etc.)
  for (const q of NUMERIC_QUALIFIER_PATTERNS) {
    const match = q.re.exec(scopeRawNorm);
    if (match && !q.re.test(claimRawNorm)) {
      const after = scopeRawNorm.slice(match.index + match[0].length, match.index + match[0].length + 32);
      const before = scopeRawNorm.slice(Math.max(0, match.index - 32), match.index);
      const nearbyNumber = /[-+]?\d+(?:\.\d+)?/.exec(q.label === "±" ? before : after)?.[0];
      const appliesToClaim = !nearbyNumber || claimTokens.some((t) => t.isNumber && t.norm === nearbyNumber);
      if (claimNumSeq.length > 0 && appliesToClaim) {
        issueCodes.push("QUALIFIER_DROPPED");
        reasons.push(`Claim drops numeric qualifier "${q.label}" present in the excerpt.`);
      }
    }
  }

  // 10b. Reject unsupported causal, absolutist, and conditional qualifiers absent from the excerpt
  for (const qIssue of findUnsupportedScopeQualifiers(claimRawNorm, excRawNorm)) {
    issueCodes.push(qIssue.code);
    reasons.push(qIssue.reason);
  }

  // 11. Negation-scope check scoped to the matching clause/item so a negated sibling
  // cannot donate `not`/`no`/`never` tokens to invert another subject's polarity.
  const scopeHasNeg = scopeTokens.some((t) => t.norm === "not" || t.norm === "no" || t.norm === "never");
  const claimHasNeg = claimTokens.some((t) => t.norm === "not" || t.norm === "no" || t.norm === "never");
  if (scopeHasNeg && claimHasNeg) {
    const scopeAllExact = new Set(scopeTokens.filter((t) => t.isDistinctive).map((t) => canonicalUnitOrNull(t.norm) ?? t.norm));
    const scopeNegTargets = scopeTokens.filter((t) => t.isDistinctive);
    const claimNegTargets = claimTokens.filter((t) => t.isDistinctive && scopeAllExact.has(canonicalUnitOrNull(t.norm) ?? t.norm));
    if (!isMonotonicSubsequenceAllowingYearHead(claimNegTargets, scopeNegTargets)) {
      issueCodes.push("NEGATION_CONFLICT");
      reasons.push("Negation scope/order differs from the excerpt.");
    }
  }

  return {
    ok: issueCodes.length === 0,
    issueCodes: Array.from(new Set(issueCodes)),
    reasons: Array.from(new Set(reasons)),
  };
}

/**
 * Checks that a rendered linked-answer clause is a conservative exact ordered span
 * of a single verified anchor (preserving argument order, number/subject bindings,
 * number/unit bindings, comparison direction, internal punctuation, and same-sentence
 * prefix/suffix qualifiers — plus rejecting truncated sentences whose next sentence
 * starts with a contrastive/limiting qualifier).
 */
function checkExactOrderedSpanInAnchor(
  clauseText: string,
  anchorRawExcerpt: string,
): { ok: boolean; reasonCodes: string[]; reason: string } {
  const { tokens: clauseTokens } = stripOuterQuotesAndTrailingPeriod(tokenizeOrderedWithSigns(clauseText));
  const anchorTokens = tokenizeOrderedWithSigns(anchorRawExcerpt);

  if (clauseTokens.length === 0 || !clauseTokens.some((t) => !t.isPunct)) {
    return {
      ok: false,
      reasonCodes: ["UNSUPPORTED_ADDITION"],
      reason: "Clause contains no verifiable ordered tokens.",
    };
  }

  // Locate ALL exact contiguous token matches in the anchor.
  const matchStarts: number[] = [];
  for (let start = 0; start <= anchorTokens.length - clauseTokens.length; start++) {
    let allMatch = true;
    for (let k = 0; k < clauseTokens.length; k++) {
      if (clauseTokens[k].norm !== anchorTokens[start + k].norm) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) matchStarts.push(start);
  }

  if (matchStarts.length === 0) {
    // Run structural diagnostics to report the sharpest failure reason code.
    const diag = checkStructuralAlignment({
      claimText: clauseText,
      excerptText: anchorRawExcerpt,
      role: "support",
    });
    if (!diag.ok) {
      return {
        ok: false,
        reasonCodes: diag.issueCodes,
        reason: diag.reasons[0] ?? "Clause is not an exact ordered span of the cited anchor.",
      };
    }
    return {
      ok: false,
      reasonCodes: ["EXACT_SPAN_MISMATCH"],
      reason:
        "Clause is not a conservative exact ordered span of the cited anchor excerpt; falling back rather than assuming semantic equivalence.",
    };
  }

  // Verify at least one exact match preserves complete sentence boundaries & qualifiers.
  let lastBoundaryReason = "";
  for (const start of matchStarts) {
    const end = start + clauseTokens.length; // exclusive index into anchorTokens

    // If the clause itself ends with no sentence terminator, the anchor must either end
    // at `end` or have a `.` (NOT `?` or `!`, so a question cannot become a statement).
    const clauseEndsWithTerminal =
      clauseTokens[clauseTokens.length - 1].isSentenceEnd;
    if (!clauseEndsWithTerminal && end < anchorTokens.length) {
      const nextTok = anchorTokens[end];
      if (nextTok.norm === "?" || nextTok.norm === "!") {
        lastBoundaryReason = `Clause changes sentence terminator "${nextTok.norm}" from the cited anchor excerpt.`;
        continue;
      }
    }

    // Find start of sentence containing `start`.
    let sentStart = start;
    while (sentStart > 0 && !anchorTokens[sentStart - 1].isSentenceEnd) {
      sentStart -= 1;
    }
    // Check prefix inside the same sentence (forbids dropping conditions, scope, attribution, "only", etc.).
    const prefix = anchorTokens.slice(sentStart, start).filter((t) => !t.isPunct || t.norm === ":");
    if (prefix.length > 0) {
      lastBoundaryReason =
        "Clause drops leading context or qualifier(s) from the same sentence of the cited anchor excerpt.";
      continue;
    }

    // Check whether the previous sentence ends with ":" introducing this sentence.
    if (sentStart >= 2 && anchorTokens[sentStart - 1].norm === ":") {
      lastBoundaryReason =
        "Clause drops an introductory colon-headed condition/label preceding the cited sentence.";
      continue;
    }

    // Find end of sentence containing `end - 1`.
    let sentEnd = end;
    while (sentEnd < anchorTokens.length && !anchorTokens[sentEnd].isSentenceEnd) {
      sentEnd += 1;
    }
    // Check suffix inside the same sentence (forbids dropping caveats, scope, sample size, error bars, etc.).
    const suffix = anchorTokens.slice(end, sentEnd).filter((t) => !t.isPunct);
    if (suffix.length > 0) {
      lastBoundaryReason =
        "Clause drops trailing context or qualifier(s) from the same sentence of the cited anchor excerpt.";
      continue;
    }

    // Check whether the immediately following sentence starts with a contrastive/limiting qualifier.
    const nextSentStart = sentEnd < anchorTokens.length ? sentEnd + 1 : anchorTokens.length;
    if (nextSentStart < anchorTokens.length) {
      const nextSentText = anchorTokens
        .slice(nextSentStart, Math.min(anchorTokens.length, nextSentStart + 8))
        .map((t) => t.norm)
        .join(" ");
      if (FOLLOWING_QUALIFIER_SENTENCE_RE.test(nextSentText)) {
        lastBoundaryReason =
          "Clause omits an immediately following qualifying or contrastive sentence from the cited anchor excerpt.";
        continue;
      }
    }

    return { ok: true, reasonCodes: [], reason: "Exact ordered span with preserved sentence qualifiers." };
  }

  return {
    ok: false,
    reasonCodes: ["QUALIFIER_DROPPED"],
    reason:
      lastBoundaryReason ||
      "Clause omits context or qualifiers present in the cited anchor excerpt.",
  };
}

/**
 * Checks that every material assertion, entity, number, date, unit, negation polarity,
 * argument order, number/subject binding, comparison direction, and qualifier in a
 * proposed answer clause is faithfully preserved from the cited anchor text(s).
 * Refuses to pass unsupported additions, reordered arguments, swapped numbers, or
 * dropped qualifiers; callers fall back to literal excerpts when uncertain.
 */
function validateAnswerClauseGrounding(params: {
  text: string;
  modality: ClaimModality;
  role: ProposedAnswerClause["role"];
  anchors: readonly Anchor[];
}): { ok: boolean; reasonCodes: string[]; reason: string } {
  const { text, modality, role, anchors } = params;
  const combinedRaw = anchors.map((a) => a.rawExcerpt).join(" ");
  const ev = buildEvidenceGroundingSets(combinedRaw);
  const normText = normalizeMatchText(text);
  const normLower = normText.toLowerCase();

  // 1. Certainty / hedge preservation
  const strongMatches = normText.match(new RegExp(STRONG_CERTAINTY_RE.source, "gi")) ?? [];
  for (const sm of strongMatches) {
    if (!tokenSupported(sm.toLowerCase(), ev)) {
      return {
        ok: false,
        reasonCodes: ["MODALITY_OVERREACH"],
        reason: `Clause introduces certainty term "${sm}" absent from the cited anchor excerpt(s).`,
      };
    }
  }
  const anchorHedged = HEDGED_EVIDENCE_RE.test(combinedRaw);
  const clauseHedged = HEDGED_EVIDENCE_RE.test(normText);
  if (anchorHedged && (modality === "asserted" || !clauseHedged)) {
    return {
      ok: false,
      reasonCodes: ["MODALITY_OVERREACH"],
      reason: "Cited anchor excerpt(s) use hedged/tentative language that the clause omits or upgrades.",
    };
  }

  // 2. Negation polarity preservation (scoped to matching clause/list item when a single
  // anchor contains separate sentences or items, so unrelated negation does not leak)
  const scopeUnitForNeg =
    anchors.length === 1
      ? selectMatchingScopeUnit(normText, anchors[0].rawExcerpt)
      : { matchedText: combinedRaw, isExactSingleUnit: false, ambiguous: false };
  const anchorNeg = CLAUSE_NEGATION_RE.test(scopeUnitForNeg.matchedText);
  const clauseNeg = CLAUSE_NEGATION_RE.test(normText);
  if (clauseNeg && !anchorNeg) {
    return {
      ok: false,
      reasonCodes: ["NEGATION_CONFLICT"],
      reason: "Clause introduces negation absent from the cited anchor excerpt(s).",
    };
  }
  if (!clauseNeg && anchorNeg && role === "support") {
    return {
      ok: false,
      reasonCodes: ["NEGATION_CONFLICT"],
      reason: "Support clause omits negation present in the cited anchor excerpt(s).",
    };
  }

  // 3. Causal / absolutist / conditional qualifier checks
  for (const m of normText.matchAll(new RegExp(CAUSAL_RE.source, "gi"))) {
    const phrase = m[0].toLowerCase().replace(/\s+/g, " ");
    if (!ev.normLower.includes(phrase)) {
      const phraseTokens = phrase.split(" ").filter((t) => t.length >= 3 && !STOPWORDS.has(t));
      const allSupported = phraseTokens.length > 0 && phraseTokens.every((t) => tokenSupported(t, ev));
      if (!allSupported) {
        return {
          ok: false,
          reasonCodes: ["UNSUPPORTED_QUALIFIER"],
          reason: `Clause introduces causal qualifier "${m[0]}" absent from the cited anchor excerpt(s).`,
        };
      }
    }
  }
  for (const m of normText.matchAll(new RegExp(ABSOLUTIST_RE.source, "gi"))) {
    const word = m[0].toLowerCase();
    const reWord = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (!reWord.test(ev.normLower)) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_QUALIFIER"],
        reason: `Clause introduces absolutist qualifier "${m[0]}" absent from the cited anchor excerpt(s).`,
      };
    }
  }
  for (const m of normText.matchAll(new RegExp(CONDITIONAL_RE.source, "gi"))) {
    const phrase = m[0].toLowerCase().replace(/\s+/g, " ");
    const rePhrase = new RegExp(`\\b${phrase.replace(/\s+/g, "\\s+")}\\b`, "i");
    if (!rePhrase.test(ev.normLower)) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_QUALIFIER"],
        reason: `Clause introduces conditional qualifier "${m[0]}" absent from the cited anchor excerpt(s).`,
      };
    }
  }

  // 4. Numeric literals, months, explicit units, and short acronyms must appear in cited anchor(s)
  for (const m of normText.matchAll(NUMBER_RE)) {
    const num = m[0];
    if (!ev.numbers.has(num)) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_NUMERIC_OR_DATE"],
        reason: `Clause states numeric value or date "${num}" absent from the cited anchor excerpt(s).`,
      };
    }
  }
  for (const [monthName, monthNum] of MONTH_MAP.entries()) {
    // Avoid matching the modal verb "may" as the month of May unless capitalized or preceded by a date context.
    if (monthName === "may") {
      if (/\b(?:in|of|on|by|since|from|until|during)\s+May\b/.test(normText) && !ev.monthNums.has("05")) {
        return {
          ok: false,
          reasonCodes: ["UNSUPPORTED_NUMERIC_OR_DATE"],
          reason: `Clause references month "May" absent from the cited anchor excerpt(s).`,
        };
      }
      continue;
    }
    const monthRe = new RegExp(`\\b${monthName}\\b`, "i");
    if (monthRe.test(normText) && !ev.monthNums.has(monthNum)) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_NUMERIC_OR_DATE"],
        reason: `Clause references month "${monthName}" absent from the cited anchor excerpt(s).`,
      };
    }
  }
  for (const m of normText.matchAll(SHORT_UNIT_RE)) {
    const u = m[0].replace(/\s+/g, "").toLowerCase();
    if (!ev.shortUnits.has(u)) {
      return {
        ok: false,
        reasonCodes: ["UNIT_MISMATCH"],
        reason: `Clause uses unit "${m[0]}" absent from the cited anchor excerpt(s).`,
      };
    }
  }
  for (const m of normText.matchAll(ACRONYM_RE)) {
    const acr = m[0].toLowerCase();
    if (!ev.acronyms.has(acr) && !ev.exactTokens.has(acr)) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_ADDITION"],
        reason: `Clause introduces identifier/acronym "${m[0]}" absent from the cited anchor excerpt(s).`,
      };
    }
  }

  // 5. Atomic subclause check: every material content token in every subclause must be supported!
  const subclauses = splitAtomicSubclauses(normText);
  for (const sub of subclauses) {
    const tokens = contentTokens(sub);
    const unsupported: string[] = [];
    for (const t of tokens) {
      if (/^\d+(?:\.\d+)?$/.test(t)) continue; // already checked above
      if (!tokenSupported(t, ev)) {
        unsupported.push(t);
      }
    }
    if (unsupported.length > 0) {
      return {
        ok: false,
        reasonCodes: ["UNSUPPORTED_ADDITION"],
        reason: `Subclause contains unsupported term(s) (${unsupported.slice(0, 5).join(", ")}) not grounded in the cited anchor excerpt(s).`,
      };
    }
  }

  // Guard against empty/stopword-only clauses with no grounded content
  const allTokens = contentTokens(normLower);
  if (allTokens.size === 0 && !/\d/.test(normText)) {
    return {
      ok: false,
      reasonCodes: ["UNSUPPORTED_ADDITION"],
      reason: "Clause contains no verifiable grounded content tokens.",
    };
  }

  // 6. Conservative exact ordered span + preserved sentence qualifiers check (no cross-anchor splicing).
  const wholeMatch = anchors.find((a) => checkExactOrderedSpanInAnchor(normText, a.rawExcerpt).ok);
  if (!wholeMatch) {
    const clauseSentences = splitTokensIntoSentences(tokenizeOrderedWithSigns(normText));
    if (anchors.length > 1 && clauseSentences.length > 1) {
      // Every sentence must be an exact ordered span with preserved qualifiers in a single anchor.
      for (const sentTokens of clauseSentences) {
        const sentText = sentTokens.map((t) => t.norm).join(" ");
        const sentOk = anchors.some((a) => checkExactOrderedSpanInAnchor(sentText, a.rawExcerpt).ok);
        if (!sentOk) {
          const firstFail = checkExactOrderedSpanInAnchor(sentText, anchors[0].rawExcerpt);
          return {
            ok: false,
            reasonCodes: firstFail.reasonCodes,
            reason: firstFail.reason,
          };
        }
      }
    } else {
      const checks = anchors.map((a) => checkExactOrderedSpanInAnchor(normText, a.rawExcerpt));
      const preferred =
        checks.find((c) => !c.reasonCodes.includes("EXACT_SPAN_MISMATCH")) ?? checks[0];
      return {
        ok: false,
        reasonCodes: preferred.reasonCodes,
        reason: preferred.reason,
      };
    }
  }

  return {
    ok: true,
    reasonCodes: [],
    reason: "Clause is an exact ordered span preserving argument order, bindings, direction, and qualifiers.",
  };
}

/**
 * Checks whether an EvidenceRoute is complete, grounded, cycle-free, and backed by
 * verified direct anchors (plus accepted links / existing observations & analyses when supplied).
 */
export function isCompleteGroundedRoute(params: {
  route: EvidenceRoute;
  anchorsById: ReadonlyMap<string, Anchor>;
  linksById?: ReadonlyMap<string, EvidenceLink>;
  observationsById?: ReadonlyMap<string, Observation>;
  analysesById?: ReadonlyMap<string, Analysis>;
}): boolean {
  const { route, anchorsById, linksById, observationsById, analysesById } = params;
  if (route.grounding.status !== "grounded") return false;
  if (route.grounding.cycleDetected) return false;
  if (route.grounding.leafAnchorIds.length === 0) return false;
  if (route.requiredAnchorIds.length === 0) return false;
  if (route.requiredLinkIds.length === 0) return false;

  const isDirectVerifiedAnchor = (aid: string) => {
    const a = anchorsById.get(aid);
    return Boolean(
      a &&
        a.verification === "verified" &&
        a.access === "direct" &&
        a.rawExcerpt.trim().length > 0,
    );
  };

  if (!route.grounding.leafAnchorIds.every(isDirectVerifiedAnchor)) return false;
  if (!route.requiredAnchorIds.every(isDirectVerifiedAnchor)) return false;

  if (linksById) {
    for (const lid of route.requiredLinkIds) {
      const link = linksById.get(lid);
      if (!link || link.validationState !== "accepted") return false;
    }
  }
  if (observationsById) {
    for (const oid of route.requiredObservationIds) {
      if (!observationsById.has(oid)) return false;
    }
  }
  if (analysesById) {
    for (const aid of route.requiredAnalysisIds) {
      if (!analysesById.has(aid)) return false;
    }
  }
  return true;
}

const SELF_SECONDARY_RE =
  /\b(?:isbn\s*[-:\d]{9,}|buy\s+(?:this|the)\s+(?:book|pdf)|add\s+to\s+cart|table\s+of\s+contents|proceedings\s+catalog|systematic\s+review|literature\s+review|scoping\s+review|meta-analysis|editorial\s+note|book\s+review|encyclopedia\s+entry|press\s+release|news\s+brief|digest\s+of\s+studies|summary\s+of\s+prior\s+work|in\s+this\s+review|we\s+review\s+(?:recent|existing|prior|\d+))\b/i;

const EMPIRICAL_ACTION_RE =
  /\b(?:measured?|observed?|collected?|analy[sz]ed?|acquired?|recorded?|simulated?|fitted?|computed?|evaluated?|tested?|trained?|sampled?|surveyed?|recruited?|conducted?|performed?|obtained?|retrieved?|derived?|quantified?|estimated?|calibrated?|ran|compared\s+against|outperform(?:s|ed|ing)?|extracted?|sequenced?|assayed?|modeled|modelled|reanaly[sz]ed?)\b/i;

const QUANT_OR_METHOD_SPEC_RE =
  /(?:±|\+\/-|\bp\s*[<=>]\s*0?\.\d+|\bn\s*=\s*\d+|\bSNR\b|\b\d+(?:\.\d+)?\s*(?:%|percent|sigma|σ|nm|μm|um|mm|cm|m|km|mg|g|kg|ml|mL|L|ms|s|sec|min|hr|Hz|kHz|MHz|GHz|eV|keV|MeV|K|°C|deg|ppm|ppb|dB|CI|SD|SE|IQR|OR|RR|HR|AUC|RMSE|MAE|R2|R²)\b|\b(?:19|20)\d{2}\b|\b(?:instrument|spectrograph|telescope|microscope|sensor|detector|cohort|trial|dataset|corpus|benchmark|assay|protocol|pipeline|algorithm|model|sample|specimen|transit|spectrum|spectra|table\s+\d+|figure\s+\d+|fig\.\s*\d+|equation\s+\d+)\b)/i;

const METHODS_HEADING_RE =
  /\b(?:method|methodology|methods|materials?|data|observation|observations|experiments?|experimental|evaluations?|procedures?|protocols?|setup|samples?|cohorts?|datasets?|analysis|retrievals?|results?|findings?|measurements?)\b/i;

const YEAR_RE = /\b((?:18|19|20)\d{2})\b/g;

const UNIT_GROUPS: Array<{ name: string; re: RegExp }> = [
  { name: "percent", re: /(?:\bpercent\b|%)/i },
  { name: "temperature", re: /(?:°\s*[CFK]\b|\b(?:celsius|fahrenheit|kelvin)\b)/i },
  { name: "mass", re: /\b\d+(?:\.\d+)?\s*(?:mg|kg|grams?|kilograms?|tonnes?)\b/i },
  { name: "length", re: /\b\d+(?:\.\d+)?\s*(?:nm|μm|um|mm|cm|km|meters?|metres?)\b/i },
  { name: "time_short", re: /\b\d+(?:\.\d+)?\s*(?:ms|milliseconds?|seconds?|minutes?|hours?)\b/i },
  { name: "currency", re: /(?:[$€£¥]\s*\d|\b(?:dollars?|usd|eur|gbp)\b)/i },
];

function extractYears(text: string): Set<string> {
  const years = new Set<string>();
  for (const m of text.matchAll(YEAR_RE)) {
    years.add(m[1]);
  }
  return years;
}

function extractUnits(text: string): Set<string> {
  const units = new Set<string>();
  for (const g of UNIT_GROUPS) {
    if (g.re.test(text)) units.add(g.name);
  }
  return units;
}

export function formatAnchorLocator(anchor: Anchor): string {
  const loc = anchor.locator;
  if (loc.kind === "pdf") {
    return loc.printedFolio && loc.printedFolio !== String(loc.page)
      ? `PDF p. ${loc.page} (folio ${loc.printedFolio})`
      : `PDF p. ${loc.page}`;
  }
  if (loc.kind === "html") {
    return `HTML "${loc.heading}" [${loc.startOffset}:${loc.endOffset}]`;
  }
  if (loc.kind === "table") {
    return `Table ${loc.tableId ?? ""} r${loc.row}c${loc.column} (${loc.columnHeader})`;
  }
  const s = (loc.startMs / 1000).toFixed(1);
  const e = (loc.endMs / 1000).toFixed(1);
  return loc.frameTimeMs !== null && loc.frameTimeMs !== undefined
    ? `Media frame ${(loc.frameTimeMs / 1000).toFixed(1)}s`
    : `Media ${s}s–${e}s`;
}

const QUOTED_SPAN_MARKER = "[QUOTED_SPAN]";

const QUOTED_SPAN_DOUBLE_RE = /(["“])([^"”]{1,600})(["”])/g;

const QUOTED_SPAN_SINGLE_RE =
  /(^|[\s:;,(\[—–-])(['‘])([^'’]{1,600})(['’])(?=$|[\s.,;:!?)\]—–-])/g;

const UNCLOSED_ATTRIB_QUOTE_RE =
  /(\b(?:wrote|writes|stated|states|said|says|claimed|claims|argued|argues|reported|reports|noted|notes|asserted|asserts|quoted|quotes|replied|explained|described|describes)\s*[:,]\s*)(["“])([^"”]+)$/i;

const QUOTE_VERB_HINT_RE =
  /\b(?:measured?|observed?|collected?|conducted?|performed?|analyzed?|analysed?|re-?analy[sz]ed?|re-?evaluated?|evaluated?|tested?|trained?|sampled?|recorded?|obtained?|acquired?|fitted?|simulated?|computed?|calibrated?|quantified?|estimated?|surveyed?|recruited?|extracted?|sequenced?|assayed?|benchmarked?|validated?)\b/i;

const SENTENCE_ABBREV_RE =
  /(?:\bet\s+al|\bfigs?|\beqs?|\brefs?|\bvs|\bcf|\bdr|\bprof|\bmr|\bms|\bmrs|\bst|\bno|\bvol|\bpp|\bp|\bapprox|\bal|\be\.g|\bi\.e|\bca|\bsec|\bch|\btab|\bjan|\bfeb|\bmar|\bapr|\bjun|\bjul|\baug|\bsept?|\boct|\bnov|\bdec)$/i;

// Finite verbs suitable for active own-study subjects ("we", "I", "our team", "this study").
// Excludes bare -ing gerunds and "synthesized" (often used in literature reviews).
const OWN_STUDY_VERB_PLURAL_OR_PAST =
  "(?:measured?|observed?|collected?|analy[sz]ed?|re-?analy[sz]ed?|re-?evaluated?|re-?examined?|re-?assessed?|re-?processed?|re-?fitted?|re-?modeled|re-?modelled|re-?estimated?|re-?computed?|re-?tested?|replicated?|reproduced?|acquired?|recorded?|simulated?|fitted?|computed?|evaluated?|tested?|trained?|sampled?|surveyed?|recruited?|conducted?|performed?|obtained?|retrieved?|derived?|quantified?|estimated?|calibrated?|ran|run|compared|extracted?|sequenced?|assayed?|modeled|modelled|processed?|classified?|benchmarked?|validated?|monitored?|tracked?|logged?|imaged?|inspected?|mapped?|scored?|regressed?)";

const OWN_STUDY_VERB_SINGULAR_OR_PAST =
  "(?:measured|measures|observed|observes|collected|collects|analy[sz]ed|analy[sz]es|re-?analy[sz]ed|re-?analy[sz]es|re-?evaluated|re-?evaluates|re-?examined|re-?examines|re-?assessed|re-?assesses|re-?processed|re-?processes|re-?fitted|re-?fits|re-?modeled|re-?modelled|re-?models|re-?estimated|re-?estimates|re-?computed|re-?computes|re-?tested|re-?tests|replicated|replicates|reproduced|reproduces|acquired|acquires|recorded|records|simulated|simulates|fitted|fits|computed|computes|evaluated|evaluates|tested|tests|trained|trains|sampled|samples|surveyed|surveys|recruited|recruits|conducted|conducts|performed|performs|obtained|obtains|retrieved|retrieves|derived|derives|quantified|quantifies|estimated|estimates|calibrated|calibrates|ran|runs|compared|compares|extracted|extracts|sequenced|sequences|assayed|assays|modeled|modelled|models|processed|processes|classified|classifies|benchmarked|benchmarks|validated|validates|monitored|monitors|tracked|tracks|logged|logs|imaged|images|inspected|inspects|mapped|maps|scored|scores|regressed|regresses)";

const OWN_STUDY_VERB_PARTICIPLE =
  "(?:measured|observed|collected|analy[sz]ed|re-?analy[sz]ed|re-?evaluated|re-?examined|re-?assessed|re-?processed|re-?fitted|re-?modeled|re-?modelled|re-?estimated|re-?computed|re-?tested|replicated|reproduced|acquired|recorded|simulated|fitted|computed|evaluated|tested|trained|sampled|surveyed|recruited|conducted|performed|obtained|retrieved|derived|quantified|estimated|calibrated|run|compared|extracted|sequenced|assayed|modeled|modelled|processed|classified|benchmarked|validated|monitored|tracked|logged|imaged|inspected|mapped|scored|regressed)";

const OWN_STUDY_ADV_MOD =
  "(?:(?:also|then|subsequently|first|second|next|instead|further|independently|directly|carefully|systematically|separately|jointly|additionally|furthermore|finally|specifically|explicitly|here|now|again|later)\\s+){0,3}";

const OWN_STUDY_SUBJ_PLURAL =
  "(?:we|i)";

const OWN_STUDY_SUBJ_SINGULAR =
  "(?:our\\s+(?:team|group|lab|laboratory|study|paper|work|article|analysis|investigation|experiment|experiments|research|collaboration|consortium|model|pipeline|protocol|method|procedure|approach)|(?:this|the\\s+present|the\\s+current)\\s+(?:study|paper|work|article|analysis|investigation|experiment|research|report|manuscript|note|letter))";

const OWN_STUDY_SUBJ_OUR_PLURAL =
  "(?:our\\s+(?:authors|investigators|researchers|measurements|experiments|analyses|trials|models|results))";

const ACTIVE_OWN_STUDY_PLURAL_RE = new RegExp(
  `\\b${OWN_STUDY_SUBJ_PLURAL}\\s+(?:have\\s+|had\\s+)?${OWN_STUDY_ADV_MOD}${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
  "i",
);

const ACTIVE_OWN_STUDY_OUR_PLURAL_RE = new RegExp(
  `\\b${OWN_STUDY_SUBJ_OUR_PLURAL}\\s+(?:have\\s+|had\\s+)?${OWN_STUDY_ADV_MOD}${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
  "i",
);

const ACTIVE_OWN_STUDY_SINGULAR_RE = new RegExp(
  `\\b${OWN_STUDY_SUBJ_SINGULAR}\\s+(?:has\\s+|had\\s+)?${OWN_STUDY_ADV_MOD}${OWN_STUDY_VERB_SINGULAR_OR_PAST}\\b`,
  "i",
);

// Coordinated own-study action, e.g. "We used a sensor and measured 120 samples"
// or "We asked participants ... and measured response times".
const ACTIVE_OWN_STUDY_COORD_RE = new RegExp(
  `\\b(?:${OWN_STUDY_SUBJ_PLURAL}|${OWN_STUDY_SUBJ_SINGULAR})\\b([^,.;:?!]{1,120}?)\\band\\s+(?:(?:also|then|subsequently|later|finally|further|directly|separately)\\s+)?${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
  "i",
);

const COORD_DISALLOWED_INTERVENING_RE =
  /\b(?:that|who|whom|whose|where|which|if|unless|whether|will|shall|would|should|could|might|may|can|must|not|never|neither|nor|didn't|don't|doesn't|haven't|hasn't|hadn't|won't|wouldn't|couldn't|shouldn't|can't|cannot|other|previous|prior|earlier|they|their|he|she|them|his|her|plan|planned|propose|proposed|aim|aimed|intend|intended|hope|hoped|expect|expected|seek|sought|want|wanted|need|needed|recommend|recommended|review|reviewed|summarize|summarized|cite|cited|quote|quoted)\b/i;

// Completed tool-use infinitive, e.g. "We used a calibrated sensor to measure 120 samples."
const ACTIVE_OWN_STUDY_TOOL_INF_RE = new RegExp(
  `\\b(?:${OWN_STUDY_SUBJ_PLURAL}|${OWN_STUDY_SUBJ_SINGULAR})\\s+(?:(?:have|has|had)\\s+)?${OWN_STUDY_ADV_MOD}(?:used|applied|employed|deployed|utilized|utilised|leveraged|adopted|implemented|built|constructed|configured|set\\s+up)\\b[^.;:?!]{1,90}?\\bto\\s+${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
  "i",
);

// Passive methods/results phrasing attributed implicitly to the study when free of third-party,
// denial, prospective, quoted, or relative-clause framing.
const PASSIVE_OWN_STUDY_RE = new RegExp(
  `\\b(?:was|were|has\\s+been|have\\s+been|had\\s+been)\\s+${OWN_STUDY_ADV_MOD}${OWN_STUDY_VERB_PARTICIPLE}\\b`,
  "i",
);

const REPORTED_SPEECH_LEAD_RE =
  /^(?:according\s+to\b|as\s+(?:reported|stated|described|noted|claimed|argued|shown|demonstrated|documented|recorded|measured|observed|found|discussed|summarized|reviewed|cited|presented|published|detailed|quoted)\s+(?:in|by)\b|in\s+(?:their|his|her|that|those|the\s+original|the\s+cited|the\s+referenced|the\s+previous|the\s+prior|the\s+earlier|another|a\s+previous|a\s+prior|an\s+earlier)\s+(?:study|paper|work|article|experiment|report|analysis|publication|trial|survey|literature)\b|in\s+(?:ref(?:erence)?\.?\s*\d+|\[\d+(?:\s*[-–,]\s*\d+)*\])\b|(?:citation|cited\s+from|excerpt\s+from|quote\s+from|adapted\s+from|reproduced\s+from|taken\s+from)\b)/i;

const REPORTED_SPEECH_CLAUSE_RE =
  /\b(?:wrote|writes|stated|states|claimed|claims|argued|argues|said|says|reported|reports|noted|notes|asserted|asserts|mentioned|mentions|quoted|quotes)\s+that\b/i;

const REPORTED_COLON_INTRO_RE =
  /(?:^|\b)(?:according\s+to\b|proposed\s+(?:plan|study|protocol|work|method|experiment)|future\s+work|planned\s+(?:work|study|protocol|experiment)|objective|aim|hypothesis|quote|excerpt|wrote|writes|stated|states|said|says|claimed|claims|reported|reports|notes|noted)\s*$/i;

const CONDITIONAL_LEAD_RE =
  /^(?:if|unless|assuming|suppose|supposing|provided\s+that|had\s+we|were\s+we(?:\s+to)?)\b/i;

const RELATIVE_PASSIVE_LEAD_RE =
  /^(?:who|whom|whose|which|that|where|when|in\s+which|for\s+which|during\s+which|from\s+which|by\s+which)\b/i;

const THIRD_PARTY_ACTIVE_RE =
  /\b(?:other\s+(?:authors?|researchers?|studies?|teams?|groups?|investigators?|labs?|laboratories?|scientists?|papers?|works?|articles?|reports?|observers?|analysts?)|(?:previous|prior|earlier|existing|past|original|former|independent|external|published|cited|related|several|many|some|most|numerous|various|multiple|different|subsequent|later)\s+(?:authors?|researchers?|studies?|teams?|groups?|investigators?|labs?|laboratories?|scientists?|papers?|works?|articles?|reports?|publications?|trials?|surveys?|analyses?|experiments?|reviews?)|the\s+(?:original|previous|prior|earlier|cited|referenced|other|aforementioned)\s+(?:authors?|researchers?|study|paper|team|group|investigators?|work|article|report|publication)|literature|they|their\s+(?:team|group|study|paper|work|analysis|experiments?|authors?|results?|measurements?|data)|[A-Z][a-z]+\s+et\s+al\.?(?:\s*,?\s*\(\s*(?:18|19|20)\d{2}[a-z]?\s*\)|\s*,?\s*(?:18|19|20)\d{2}[a-z]?)?|[A-Z][a-z]+\s+(?:and|&)\s+[A-Z][a-z]+\s*\(\s*(?:18|19|20)\d{2}[a-z]?\s*\)|[A-Z][a-z]+\s*\(\s*(?:18|19|20)\d{2}[a-z]?\s*\)|ref(?:erence)?s?\.?\s*\d+|\[\d+(?:\s*[-–,]\s*\d+)*\])\s+(?:have\s+|has\s+|had\s+)?(?:(?:also|then|previously|earlier|already|reportedly|recently|subsequently|first|later)\s+)*(?:measured?|observed?|collected?|analy[sz]ed?|re-?analy[sz]ed?|re-?evaluated?|evaluated?|tested?|trained?|sampled?|surveyed?|recruited?|conducted?|performed?|obtained?|retrieved?|derived?|quantified?|estimated?|calibrated?|ran|compared|extracted?|sequenced?|assayed?|modeled|modelled|reported|stated|claimed|wrote|described|found|recorded|simulated?|fitted?|computed?)\b/i;

const THIRD_PARTY_PASSIVE_BY_KW_RE =
  /\bby\s+(?:other|previous|prior|earlier|the\s+original|the\s+prior|the\s+previous|the\s+earlier|external|independent|third[- ]party|another|different|separate|several|many|those|their|them|him|her)\b|\bby\s+(?:the\s+)?authors?\s+of\b|\bby\s+(?:the\s+)?(?:cited|referenced)\b/i;

const THIRD_PARTY_PASSIVE_BY_NAME_RE =
  /\bby\s+[A-Z][a-z]+(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-Z][a-z]+|\s*\(\s*(?:18|19|20)\d{2}\s*\))/;

const PRIOR_STUDY_LOC_RE =
  /\bin\s+(?:previous|prior|earlier|other|existing|published|cited|their|another|a\s+previous|a\s+prior|an\s+earlier|the\s+original)\s+(?:work|works|study|studies|paper|papers|article|articles|report|reports|analysis|analyses|literature|publication|publications|experiment|experiments)\b/i;

const PASSIVE_TRAILING_CITATION_RE =
  /\(\s*(?:[A-Z][a-z]+(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-Z][a-z]+)?,?\s*(?:18|19|20)\d{2}[a-z]?)\s*\)\s*\.?\s*$/;

const DATA_ORIGIN_PARTICIPLE_BY_RE =
  /\b(?:published|collected|recorded|reported|described|provided|released|shared|archived|generated|produced|measured|acquired|compiled|curated)\s+by\b/i;

const OBSERVED_THAT_ONLY_RE =
  /\b(?:we|i|our\s+(?:team|group|lab|laboratory|study|paper|work|article|analysis)|(?:this|the\s+present|the\s+current)\s+(?:study|paper|work|article|analysis))\s+(?:have\s+|has\s+|had\s+)?observed?\s+that\b/i;

const NON_EMPIRICAL_BY_METHOD_RE =
  /\bby\s+(?:reviewing|summarizing|citing|discussing|listing|cataloging|cataloguing|quoting|repeating|reprinting|paraphrasing)\b/i;

const DENIED_ACTION_RE = new RegExp(
  [
    // Explicit negated auxiliary / modal
    `\\b(?:didn't|don't|doesn't|haven't|hasn't|hadn't|wasn't|weren't|isn't|aren't|cannot|can't|couldn't|wouldn't|shouldn't|won't)\\b`,
    `\\b(?:did|do|does|have|has|had|was|were|is|are|will|would|could|should|can|may|might)\\s+not\\b`,
    // Negated adverb / correlative / failure verbs
    `\\b(?:never|neither|nor|fail(?:s|ed|ing)?\\s+to|unable\\s+to|decline[sd]?\\s+to|refuse[sd]?\\s+to|omit(?:s|ted)?\\s+to|chose\\s+not\\s+to|choose[sd]?\\s+not\\s+to|decide[sd]?\\s+not\\s+to|opt(?:s|ed)?\\s+not\\s+to)\\b`,
    // Negated empirical verb directly (e.g. "not collected", "without measuring", "instead of running")
    `\\b(?:not|without|instead\\s+of|rather\\s+than)\\s+${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
    `\\b(?:without|instead\\s+of|rather\\s+than)\\s+(?:collecting|measuring|conducting|performing|running|testing|observing|obtaining|analy[sz]ing|re-?analy[sz]ing|re-?evaluating|acquiring|recording|sampling|training|evaluating|fitting|simulating|experimenting|quantifying|estimating|calibrating)\\b`,
    // Negated empirical noun objects/subjects ("no data were collected", "collected no data", "measured nothing", "zero samples")
    `\\bno\\s+(?:(?:new|original|additional|further|direct|primary|empirical|experimental|field|lab|laboratory|clinical|observational|independent|physical|actual|separate|fresh)\\s+)*(?:data|samples?|experiments?|measurements?|observations?|tests?|trials?|surveys?|analyses?|simulations?|recordings?|spectra|specimens?|datasets?|work|evaluations?|runs?|assays?|interviews?|models?|training|calibration|reanalysis)\\b`,
    `\\b(?:collected?|conducted?|performed?|ran|obtained?|acquired?|made|measured?|tested?|analy[sz]ed?|re-?analy[sz]ed?|evaluated?|sampled?|surveyed?|recruited?|recorded?|trained?|fitted?|simulated?)\\s+(?:nothing|zero\\s+(?:data|samples?|experiments?|measurements?|observations?|tests?|trials?|runs?)|none\\s+of\\s+the\\s+(?:data|samples?|experiments?|measurements?|observations?|tests?|trials?|runs?))\\b`,
  ].join("|"),
  "i",
);

const EMBEDDED_RELATIVE_PASSIVE_RE =
  /\b(?:that|which|who|whom|whose|where|in\s+which|for\s+which|during\s+which|from\s+which|by\s+which)\s+(?:[^,.;:?!]{0,80}\s+)?(?:was|were|has\s+been|have\s+been|had\s+been)\b/i;

const PROSPECTIVE_OR_HYPOTHETICAL_RE = new RegExp(
  [
    // Future / modal / normative auxiliaries before a verb or passive "be" / perfect "have (been)"
    `\\b(?:will|shall|would|should|could|might|may|can|must|ought\\s+to)\\s+(?:(?:also|then|further|first|later|subsequently|soon|likely|eventually|potentially|possibly|typically|generally|directly|independently|have|be|been)\\s+)*(?:(?:have\\s+)?been\\s+|be\\s+)?${OWN_STUDY_VERB_PLURAL_OR_PAST}\\b`,
    `\\b(?:will|shall|would|should|could|might|may|can|must|ought\\s+to)\\s+(?:(?:also|then|further|first|later|subsequently|soon|likely|eventually|potentially|possibly|have)\\s+)*(?:been|be)\\s+${OWN_STUDY_VERB_PARTICIPLE}\\b`,
    `\\b(?:am|is|are)\\s+going\\s+to\\s+(?:be\\s+)?(?:${OWN_STUDY_VERB_PLURAL_OR_PAST}|${OWN_STUDY_VERB_PARTICIPLE})\\b`,
    // Proposal / intention / plan / recommendation frames
    `\\b(?:plan(?:s|ned|ning)?|propos(?:e|es|ed|ing)|intend(?:s|ed|ing)?|aim(?:s|ed|ing)?|seek(?:s|ing)?|sought|expect(?:s|ed|ing)?|hope(?:s|d|ing)?|want(?:s|ed|ing)?|wish(?:es|ed|ing)?|anticipate(?:s|d|ing)?|schedule[sd]?|need(?:s|ed)?|recommend(?:s|ed|ing)?|suggest(?:s|ed|ing)?|encourage[sd]?|invite[sd]?|outline[sd]?|envision(?:s|ed)?)\\s+(?:to\\s+(?:be\\s+)?(?:${OWN_STUDY_VERB_PLURAL_OR_PAST}|${OWN_STUDY_VERB_PARTICIPLE})|(?:collecting|measuring|conducting|performing|running|testing|observing|obtaining|analy[sz]ing|re-?analy[sz]ing|re-?evaluating|acquiring|recording|sampling|training|evaluating|fitting|simulating|quantifying|estimating|calibrating))\\b`,
    `\\b(?:this|the|a|our)\\s+(?:proposal|proposed\\s+(?:study|experiment|protocol|plan|work|trial|analysis|research|design)|planned\\s+(?:study|experiment|protocol|plan|work|trial|collection|measurement|analysis|research))\\b`,
    `\\b(?:future|upcoming|forthcoming|planned)\\s+(?:work|studies?|research|experiments?|trials?|analyses?|measurements?|evaluations?|collections?|directions?|efforts?)\\b`,
    `\\bin\\s+(?:the\\s+)?future\\b`,
    `\\b(?:not\\s+yet|yet\\s+to\\s+be|has\\s+yet\\s+to|have\\s+yet\\s+to|remains?\\s+to\\s+be|is\\s+to\\s+be|are\\s+to\\s+be|to\\s+be\\s+${OWN_STUDY_VERB_PARTICIPLE}|pending\\s+(?:collection|measurement|analysis|testing|evaluation|review|approval|funding))\\b`,
    `\\b(?:if\\s+funded|if\\s+approved|once\\s+funded|once\\s+approved|next\\s+(?:year|month|quarter|phase|stage|step))\\b`,
  ].join("|"),
  "i",
);

const NULL_RESULT_ONLY_RE =
  /\b(?:no|not)\s+(?:statistically\s+|clinically\s+)?(?:significant|clear|reliable|observable|measurable|detectable|apparent|meaningful)\s+(?:difference|effect|change|signal|association|correlation|trend|relationship|improvement|reduction|increase|decrease|evidence|detection|bias|drift)\b/i;

function stripSubstantiveQuotes(text: string): { text: string; removedCount: number } {
  let removedCount = 0;
  let out = text.replace(QUOTED_SPAN_DOUBLE_RE, (full, _open, inner: string) => {
    const words = inner.trim().split(/\s+/).filter(Boolean).length;
    if (words >= 3 || (words >= 2 && QUOTE_VERB_HINT_RE.test(inner))) {
      removedCount += 1;
      return ` ${QUOTED_SPAN_MARKER} `;
    }
    return full;
  });
  out = out.replace(QUOTED_SPAN_SINGLE_RE, (full, lead: string, _open, inner: string) => {
    const words = inner.trim().split(/\s+/).filter(Boolean).length;
    if (words >= 3 || (words >= 2 && QUOTE_VERB_HINT_RE.test(inner))) {
      removedCount += 1;
      return `${lead}${QUOTED_SPAN_MARKER}`;
    }
    return full;
  });
  out = out.replace(UNCLOSED_ATTRIB_QUOTE_RE, (_full, lead: string) => {
    removedCount += 1;
    return `${lead}${QUOTED_SPAN_MARKER}`;
  });
  return { text: out, removedCount };
}

function splitExcerptIntoSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "." && ch !== "?" && ch !== "!" && ch !== ";") continue;
    const next = text[i + 1];
    if (next !== undefined && !/\s/.test(next)) continue;
    const before = text.slice(start, i).trim();
    if (ch === "." && SENTENCE_ABBREV_RE.test(before)) continue;
    const seg = text.slice(start, i + 1).trim();
    if (seg) sentences.push(seg);
    start = i + 1;
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function splitSentenceIntoClauses(sentence: string): string[] {
  const trimmed = sentence.trim();
  if (!trimmed) return [];

  // Keep reported-speech / conditional framing intact unless a contrastive conjunction resets it.
  const keepNonContrastiveComma =
    REPORTED_SPEECH_LEAD_RE.test(trimmed) || CONDITIONAL_LEAD_RE.test(trimmed);

  // Split on explicit contrastive transitions (preserve `nor` at start of next clause).
  const splitParts = trimmed
    .split(/,\s+(?=nor\b)|\s*,?\s+(?=(?:but|however|instead|yet|whereas|nevertheless|nonetheless|conversely)\b)\s*|\s*,\s+(?:while|although|though)\b\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  if (keepNonContrastiveComma) {
    // Only keep parts after the first contrastive reset (e.g. "; however," or ", but").
    return splitParts;
  }

  const clauses: string[] = [];
  for (const part of splitParts) {
    // Separate sentence-initial concessive / contrasting subordinate clauses
    // (e.g. "Although no new data were collected, the 2021 archive was reanalyzed...")
    // so negation inside the subordinate clause does not mask the main clause.
    const leadingSubPieces: string[] = [];
    if (/^(?:although|though|even\s+though|while|whereas|without|instead\s+of|rather\s+than|despite|because|since)\b/i.test(part)) {
      const commaIdx = part.indexOf(",");
      if (commaIdx > 0 && commaIdx < part.length - 1) {
        leadingSubPieces.push(part.slice(0, commaIdx).trim(), part.slice(commaIdx + 1).trim());
      } else {
        leadingSubPieces.push(part);
      }
    } else {
      leadingSubPieces.push(part);
    }

    const subParts: string[] = [];
    for (const piece of leadingSubPieces) {
      // Split on comma before a new finite subject/adverbial clause or ", and <subject>"
      // or ", so <subject>", keeping leading modifier clauses ("Without collecting new data, ...").
      subParts.push(
        ...piece
          .split(/,\s+(?:and\s+|so\s+)?(?=(?:we|i|our|this\s+(?:study|paper|work|article|analysis)|the\s+(?:present|current)\s+(?:study|paper|work|article|analysis)|here\s*,?\s*we|other\s+authors?|previous|prior|earlier|they|their|no\s+(?:new|data|experiments?|samples?|measurements?))\b)|,\s+(?=(?:who|whom|whose|which|where|in\s+which|for\s+which|during\s+which)\b)/i)
          .map((p) => p.trim())
          .filter(Boolean),
      );
    }
    for (const sp of subParts) {
      // Handle leading "Colon label:" — if it's a third-party/proposal label, keep it attached;
      // if it's a generic section label like "Methods:", inspect the body after the colon.
      const colonIdx = sp.indexOf(":");
      if (colonIdx > 0 && colonIdx < 48) {
        const prefix = sp.slice(0, colonIdx).trim();
        const body = sp.slice(colonIdx + 1).trim();
        if (body && !REPORTED_COLON_INTRO_RE.test(prefix) && !/\b(?:wrote|stated|said|claimed|reported|noted|quoted|proposes?)\b/i.test(prefix)) {
          clauses.push(body);
          continue;
        }
      }
      clauses.push(sp);
    }
  }
  return clauses;
}

function hasThirdPartyByPhrase(clause: string): boolean {
  return THIRD_PARTY_PASSIVE_BY_KW_RE.test(clause) || THIRD_PARTY_PASSIVE_BY_NAME_RE.test(clause);
}

function hasActiveOwnStudyVerb(clause: string): boolean {
  const withoutObservedThat = OBSERVED_THAT_ONLY_RE.test(clause)
    ? clause.replace(/\bobserved?\s+that\b/gi, "noticed that")
    : clause;
  if (ACTIVE_OWN_STUDY_PLURAL_RE.test(withoutObservedThat)) return true;
  if (ACTIVE_OWN_STUDY_OUR_PLURAL_RE.test(withoutObservedThat)) return true;
  if (ACTIVE_OWN_STUDY_SINGULAR_RE.test(withoutObservedThat)) return true;
  if (ACTIVE_OWN_STUDY_TOOL_INF_RE.test(withoutObservedThat)) return true;
  const coordMatch = ACTIVE_OWN_STUDY_COORD_RE.exec(withoutObservedThat);
  if (coordMatch && !COORD_DISALLOWED_INTERVENING_RE.test(coordMatch[1])) {
    // Reject capitalized proper-noun subject right before the coordinated verb
    // (e.g. "We summarized prior work and Smith measured 120 samples").
    const tailWords = coordMatch[1].trim().split(/\s+/);
    const lastWord = tailWords[tailWords.length - 1] ?? "";
    if (!/^[A-Z][a-z]+$/.test(lastWord)) {
      return true;
    }
  }
  return false;
}

function assessAffirmativeStudyEmpiricalWork(rawExcerpt: string): {
  hasAffirmativeWork: boolean;
  hasSpecificityInAffirmativeContext: boolean;
  reasonCodes: string[];
} {
  const { text: unquoted, removedCount } = stripSubstantiveQuotes(rawExcerpt);
  const sentences = splitExcerptIntoSentences(unquoted);
  const failureTags = new Set<string>();
  if (removedCount > 0) failureTags.add("QUOTED_OR_REPORTED_WORK");

  let hasAffirmativeWork = false;
  let hasSpecificityInAffirmativeContext = false;

  for (const sentence of sentences) {
    // Interrogative sentences cannot establish completed empirical work.
    if (sentence.trim().endsWith("?")) continue;

    const clauses = splitSentenceIntoClauses(sentence);
    const sentenceStartsConditional = CONDITIONAL_LEAD_RE.test(sentence.trim());
    const sentenceStartsReported = REPORTED_SPEECH_LEAD_RE.test(sentence.trim());
    const sentenceStartsNonEmpiricalCite =
      /\b(?:cite[sd]?|review(?:s|ed)?|summariz(?:e|es|ed)|overview|discusses|discussed|describes|described)\b/i.test(
        clauses[0] ?? "",
      );

    interface AnalyzedClause {
      text: string;
      disqualified: boolean;
      affirmative: boolean;
    }
    const analyzed: AnalyzedClause[] = [];

    for (let idx = 0; idx < clauses.length; idx++) {
      const clause = clauses[idx].replace(/^(?:but|however|instead|yet|whereas|nevertheless|nonetheless|conversely|while|although|though)\b\s*,?\s*/i, "").trim();
      if (!clause) continue;

      const isRelativeClause = RELATIVE_PASSIVE_LEAD_RE.test(clause);
      const isColonReported = (() => {
        const colonIdx = clause.indexOf(":");
        if (colonIdx > 0 && colonIdx < 80) {
          return REPORTED_COLON_INTRO_RE.test(clause.slice(0, colonIdx).trim());
        }
        return false;
      })();
      const isReported =
        (idx === 0 && sentenceStartsReported) ||
        REPORTED_SPEECH_LEAD_RE.test(clause) ||
        REPORTED_SPEECH_CLAUSE_RE.test(clause) ||
        isColonReported;
      const isConditional =
        (idx === 0 && sentenceStartsConditional) || CONDITIONAL_LEAD_RE.test(clause);

      // Avoid treating a genuine null finding ("observed no significant difference")
      // as denial of performing empirical work.
      const clauseWithoutNullFinding = clause.replace(NULL_RESULT_ONLY_RE, " ");
      const isDenied = DENIED_ACTION_RE.test(clauseWithoutNullFinding);
      const isProspective = PROSPECTIVE_OR_HYPOTHETICAL_RE.test(clause) || isConditional;
      const isNonEmpiricalBy = NON_EMPIRICAL_BY_METHOD_RE.test(clause);

      const hasThirdPartyActive = THIRD_PARTY_ACTIVE_RE.test(clause);
      const hasThirdPartyBy = hasThirdPartyByPhrase(clause);
      const hasPriorStudyLoc = PRIOR_STUDY_LOC_RE.test(clause);
      const hasTrailingCitation = PASSIVE_TRAILING_CITATION_RE.test(clause);
      const hasThirdPartyPassive = hasThirdPartyBy || hasPriorStudyLoc || hasTrailingCitation;

      if (isReported) failureTags.add("QUOTED_OR_REPORTED_WORK");
      if (isDenied) failureTags.add("DENIED_EMPIRICAL_WORK");
      if (isProspective) failureTags.add("PROSPECTIVE_OR_HYPOTHETICAL_WORK");
      if (hasThirdPartyActive || hasThirdPartyPassive) failureTags.add("THIRD_PARTY_ATTRIBUTION_ONLY");

      const disqualified = isReported || isDenied || isProspective || isNonEmpiricalBy;

      let affirmative = false;
      if (!disqualified && !isRelativeClause) {
        const activeOwn = hasActiveOwnStudyVerb(clause);
        // Active own-study clauses (e.g. "We reanalyzed data published by Smith et al. (2021)...")
        // may legitimately reference a third-party data origin inside a participial "by"-phrase.
        // Passive clauses always fail closed on any third-party agent, prior-study locator, or trailing citation.
        const activeBlockedByThirdParty =
          hasThirdPartyActive ||
          hasPriorStudyLoc ||
          (hasThirdPartyBy && !DATA_ORIGIN_PARTICIPLE_BY_RE.test(clause));
        if (activeOwn && !activeBlockedByThirdParty) {
          affirmative = true;
        } else if (
          !activeOwn &&
          !hasThirdPartyActive &&
          !hasThirdPartyPassive &&
          !(idx > 0 && sentenceStartsNonEmpiricalCite) &&
          !EMBEDDED_RELATIVE_PASSIVE_RE.test(clause) &&
          PASSIVE_OWN_STUDY_RE.test(clause)
        ) {
          affirmative = true;
        }
      }

      analyzed.push({ text: clause, disqualified, affirmative });
    }

    const affirmativeClauses = analyzed.filter((c) => c.affirmative);
    if (affirmativeClauses.length > 0) {
      hasAffirmativeWork = true;
      // Allow specificity from the affirmative clause(s) plus non-disqualified,
      // non-third-party modifier clauses in the same sentence (e.g. "Using LaserVib-9, we measured 16 panels.").
      const contextText = analyzed
        .filter(
          (c) =>
            c.affirmative ||
            (!c.disqualified &&
              !THIRD_PARTY_ACTIVE_RE.test(c.text) &&
              !hasThirdPartyByPhrase(c.text) &&
              !PRIOR_STUDY_LOC_RE.test(c.text) &&
              !PASSIVE_TRAILING_CITATION_RE.test(c.text) &&
              !RELATIVE_PASSIVE_LEAD_RE.test(c.text)),
        )
        .map((c) => c.text)
        .join(" ");
      if (QUANT_OR_METHOD_SPEC_RE.test(contextText)) {
        hasSpecificityInAffirmativeContext = true;
      }
    }
  }

  if (hasAffirmativeWork && hasSpecificityInAffirmativeContext) {
    return {
      hasAffirmativeWork: true,
      hasSpecificityInAffirmativeContext: true,
      reasonCodes: [],
    };
  }

  const reasonCodes: string[] = [];
  if (!hasAffirmativeWork) {
    reasonCodes.push("MISSING_EMPIRICAL_ACTION");
    for (const tag of failureTags) {
      reasonCodes.push(tag);
    }
  } else if (!hasSpecificityInAffirmativeContext) {
    reasonCodes.push("MISSING_QUANT_OR_METHOD_SPECIFICITY");
  }
  return {
    hasAffirmativeWork,
    hasSpecificityInAffirmativeContext,
    reasonCodes,
  };
}

// ---------------------------------------------------------------------------
// Passage-grounded primary provenance verification (no keyword/format/model-only)
// ---------------------------------------------------------------------------

/**
 * Evaluates a proposed primary-source provenance passage deterministically.
 * Refuses to certify primary original-study status from:
 * - file format alone (PDF/HTML)
 * - bare keywords ("primary study", "original research", "we found")
 * - model-only assertion without T03-replayed substantive methods/results evidence
 * - secondary/review/catalog/proceedings passages
 */
export function evaluatePrimaryPassageProposal(params: {
  proposal: PrimaryProvenanceProposal;
  anchor: Anchor | undefined;
  sourceRevisionId: string;
  contentKind: "pdf" | "html" | "cues" | "media";
  discoveryOrigin: "search_candidate" | "followed_reference" | "unknown";
  workType: string | null;
  secondaryWorkTypes: ReadonlySet<string>;
  citedAnchorIds: readonly string[];
}): PrimaryPassageAssessment {
  const { proposal, anchor, sourceRevisionId, contentKind, discoveryOrigin, workType, secondaryWorkTypes, citedAnchorIds } = params;
  const reasons: string[] = [];

  if (proposal.verifierConfirmedOriginal === false) {
    return {
      sourceId: sourceRevisionId,
      anchorId: proposal.anchorId,
      accepted: false,
      classification: "unknown",
      reasonCodes: ["VERIFIER_REJECTED_PRIMARY"],
    };
  }

  if (workType && secondaryWorkTypes.has(workType.toLowerCase())) {
    return {
      sourceId: sourceRevisionId,
      anchorId: proposal.anchorId,
      accepted: false,
      classification: "secondary",
      reasonCodes: ["SECONDARY_TYPE_METADATA"],
    };
  }

  if (contentKind === "media" || contentKind === "cues") {
    return {
      sourceId: sourceRevisionId,
      anchorId: proposal.anchorId,
      accepted: false,
      classification: "unknown",
      reasonCodes: ["MEDIA_WITHOUT_STUDY_PROVENANCE"],
    };
  }

  if (discoveryOrigin === "unknown") {
    reasons.push("MISSING_DISCOVERY_PROVENANCE");
  }

  if (
    !anchor ||
    anchor.sourceRevisionId !== sourceRevisionId ||
    anchor.verification !== "verified"
  ) {
    return {
      sourceId: sourceRevisionId,
      anchorId: proposal.anchorId,
      accepted: false,
      classification: "unknown",
      reasonCodes: [...reasons, "INVALID_OR_UNVERIFIED_ANCHOR"],
    };
  }

  if (!citedAnchorIds.includes(anchor.id)) {
    reasons.push("PROVENANCE_ANCHOR_NOT_CITED");
  }

  if (
    proposal.reportedRole === "review" ||
    proposal.reportedRole === "secondary_summary" ||
    proposal.reportedRole === "catalog"
  ) {
    return {
      sourceId: sourceRevisionId,
      anchorId: anchor.id,
      accepted: false,
      classification: "secondary",
      reasonCodes: ["REPORTED_SECONDARY_ROLE"],
    };
  }

  if (proposal.reportedRole !== "original_research" && proposal.reportedRole !== "reanalysis") {
    return {
      sourceId: sourceRevisionId,
      anchorId: anchor.id,
      accepted: false,
      classification: "unknown",
      reasonCodes: ["ROLE_NOT_AFFIRMATIVE_PRIMARY"],
    };
  }

  const excerpt = normalizeMatchText(anchor.rawExcerpt);
  if (SELF_SECONDARY_RE.test(excerpt)) {
    return {
      sourceId: sourceRevisionId,
      anchorId: anchor.id,
      accepted: false,
      classification: "secondary",
      reasonCodes: ["EXCERPT_SELF_IDENTIFIES_SECONDARY"],
    };
  }

  // Substantive original-research checks (no keyword-only certification).
  const hasMinSubstance = excerpt.length >= 60;
  const empiricalCheck = assessAffirmativeStudyEmpiricalWork(excerpt);
  const headingText =
    anchor.locator.kind === "html"
      ? anchor.locator.heading
      : anchor.locator.kind === "table"
        ? anchor.locator.heading ?? ""
        : proposal.sectionHint ?? "";
  const hasMethodOrDataGrounding =
    anchor.locator.kind === "table" ||
    METHODS_HEADING_RE.test(headingText) ||
    (proposal.groundedFieldCount ?? 0) > 0;

  if (!hasMinSubstance) reasons.push("EXCERPT_TOO_SHORT_FOR_PROVENANCE");
  if (!empiricalCheck.hasAffirmativeWork) {
    for (const code of empiricalCheck.reasonCodes) {
      if (!reasons.includes(code)) reasons.push(code);
    }
  } else if (!empiricalCheck.hasSpecificityInAffirmativeContext) {
    if (!reasons.includes("MISSING_QUANT_OR_METHOD_SPECIFICITY")) {
      reasons.push("MISSING_QUANT_OR_METHOD_SPECIFICITY");
    }
  }
  if (!hasMethodOrDataGrounding) reasons.push("MISSING_METHODS_OR_DATA_GROUNDING");

  // Require excerpt substance + empirical action + specificity + methods/data grounding.
  if (reasons.length > 0) {
    return {
      sourceId: sourceRevisionId,
      anchorId: anchor.id,
      accepted: false,
      classification: "unknown",
      reasonCodes: reasons,
    };
  }

  return {
    sourceId: sourceRevisionId,
    anchorId: anchor.id,
    accepted: true,
    classification: "primary_original",
    reasonCodes: ["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"],
  };
}

// ---------------------------------------------------------------------------
// Clause & scope validator (domain-agnostic)
// ---------------------------------------------------------------------------

/**
 * Validates that a claim/link stays within the scope, certainty/modality,
 * negation polarity, time window, and units supported by the verified anchor.
 */
export function validateClauseScope(params: {
  claim: Pick<Claim, "normalizedProposition" | "modality" | "kind" | "time" | "metric">;
  anchor: Anchor;
  role: "support" | "challenge" | "context" | "attribution";
}): ScopeCheckResult {
  const { claim, anchor, role } = params;
  const issues: ScopeIssueCode[] = [];
  const reasons: string[] = [];

  if (anchor.verification !== "verified" || !anchor.rawExcerpt.trim()) {
    return {
      ok: false,
      accepted: false,
      validationState: "rejected",
      issues: ["EMPTY_EVIDENCE"],
      reasons: ["Anchor is unverified or has an empty excerpt."],
      hedgedEvidence: false,
      strongClaim: false,
      overlapRatio: 0,
    };
  }

  const prop = normalizeMatchText(claim.normalizedProposition);
  const excerpt = normalizeMatchText(anchor.rawExcerpt);

  const propTokens = contentTokens(prop);
  const excerptTokens = contentTokens(excerpt);
  let shared = 0;
  for (const t of propTokens) {
    if (excerptTokens.has(t)) shared += 1;
  }
  const overlapRatio = propTokens.size > 0 ? shared / propTokens.size : 0;

  const hedgedEvidence = HEDGED_EVIDENCE_RE.test(excerpt);
  const strongClaim =
    claim.modality === "asserted" && STRONG_CERTAINTY_RE.test(prop);

  // Attribution-only passages (e.g., speaker/interview/press quote) cannot certify empirical assertions.
  if (
    claim.kind === "empirical" &&
    role === "support" &&
    anchor.locator.kind === "media" &&
    anchor.locator.channel === "transcript"
  ) {
    issues.push("ATTRIBUTION_NOT_EMPIRICAL");
    reasons.push("Spoken transcript records attribution and cannot directly establish an empirical claim.");
  } else if (
    claim.kind === "empirical" &&
    role === "support" &&
    ATTRIBUTION_VERBS_RE.test(excerpt) &&
    !EMPIRICAL_ACTION_RE.test(excerpt)
  ) {
    issues.push("ATTRIBUTION_NOT_EMPIRICAL");
    reasons.push("Excerpt reports what someone said rather than primary empirical evidence.");
  }

  // Modality overreach: unqualified asserted certainty paired with hedged/tentative evidence,
  // or explicit certainty terms absent from the anchored excerpt.
  if (role === "support" && hedgedEvidence && (strongClaim || claim.modality === "asserted")) {
    issues.push("MODALITY_OVERREACH");
    reasons.push(
      "Proposition asserts certainty, but the anchored excerpt uses hedged or tentative language.",
    );
  } else if (role === "support") {
    const evForCertainty = buildEvidenceGroundingSets(excerpt);
    const strongMatches = prop.match(new RegExp(STRONG_CERTAINTY_RE.source, "gi")) ?? [];
    for (const sm of strongMatches) {
      if (!tokenSupported(sm.toLowerCase(), evForCertainty)) {
        issues.push("MODALITY_OVERREACH");
        reasons.push(
          `Proposition introduces certainty term "${sm}" absent from the anchored excerpt.`,
        );
        break;
      }
    }
  }

  // Negation mismatch on a `support` link (scoped to the matching clause/list item,
  // ignoring epistemic caveats like "cannot rule out").
  if (role === "support") {
    const scopeUnit = selectMatchingScopeUnit(prop, excerpt);
    const propNegBase = prop.replace(EPISTEMIC_CAVEAT_RE, " ");
    const excNegBase = scopeUnit.matchedText.replace(EPISTEMIC_CAVEAT_RE, " ");
    const propNeg = NEGATION_RE.test(propNegBase) || CLAUSE_NEGATION_RE.test(propNegBase);
    const excNeg = NEGATION_RE.test(excNegBase) || CLAUSE_NEGATION_RE.test(excNegBase);
    if (propNeg !== excNeg && overlapRatio >= 0.25) {
      issues.push("NEGATION_CONFLICT");
      reasons.push(
        "Support link has conflicting negation polarity between proposition and excerpt.",
      );
    }
  }

  // Time / year mismatch when both proposition/claim.time and excerpt specify explicit years.
  const propYears = extractYears(`${prop} ${claim.time ?? ""}`);
  const excYears = extractYears(excerpt);
  if (propYears.size > 0 && excYears.size > 0) {
    const missingYears = Array.from(propYears).filter((y) => !excYears.has(y));
    if (missingYears.length > 0) {
      issues.push("YEAR_MISMATCH");
      reasons.push(
        `Claim references year(s) ${missingYears.join(", ")} absent from excerpt year(s) ${Array.from(excYears).join(", ")}.`,
      );
    }
  }

  // Unit mismatch (exact canonical units + coarse group check so mm != km and °C != °F).
  const propUnits = extractUnits(`${prop} ${claim.metric ?? ""}`);
  const excUnits = extractUnits(excerpt);
  const propExactUnits = extractNormalizedExactUnits(`${prop} ${claim.metric ?? ""}`);
  const excExactUnits = extractNormalizedExactUnits(excerpt);
  if (propExactUnits.size > 0 && excExactUnits.size > 0) {
    const missingUnits = Array.from(propExactUnits).filter((u) => !excExactUnits.has(u));
    if (missingUnits.length > 0) {
      issues.push("UNIT_MISMATCH");
      reasons.push(
        `Claim unit(s) (${missingUnits.join(", ")}) do not match excerpt unit(s) (${Array.from(excExactUnits).join(", ")}).`,
      );
    }
  } else if (propUnits.size > 0 && excUnits.size > 0) {
    const sharesUnit = Array.from(propUnits).some((u) => excUnits.has(u));
    if (!sharesUnit) {
      issues.push("UNIT_MISMATCH");
      reasons.push(
        `Claim units (${Array.from(propUnits).join(", ")}) do not match excerpt units (${Array.from(excUnits).join(", ")}).`,
      );
    }
  }

  // Irrelevant citation guard: require meaningful content overlap unless role is contextual.
  if (role !== "context" && propTokens.size >= 3 && shared === 0) {
    issues.push("IRRELEVANT_CITATION");
    reasons.push("Anchored excerpt shares no substantive terms with the proposition.");
  }

  // Structural alignment guard: protect argument order, number/subject bindings,
  // comparison direction, negation scope, and restrictive/numeric qualifiers.
  if (role === "support") {
    const structural = checkStructuralAlignment({
      claimText: prop,
      claimTime: claim.time,
      excerptText: excerpt,
      role,
    });
    if (!structural.ok) {
      for (const code of structural.issueCodes) {
        if (!issues.includes(code)) issues.push(code);
      }
      for (const r of structural.reasons) {
        if (!reasons.includes(r)) reasons.push(r);
      }
    }
  }

  const hardRejectIssues: ScopeIssueCode[] = [
    "EMPTY_EVIDENCE",
    "IRRELEVANT_CITATION",
    "NEGATION_CONFLICT",
    "YEAR_MISMATCH",
    "UNIT_MISMATCH",
    "ARGUMENT_ORDER_MISMATCH",
    "NUMBER_BINDING_MISMATCH",
    "DIRECTION_MISMATCH",
    "QUALIFIER_DROPPED",
    "UNSUPPORTED_QUALIFIER",
    "EXACT_SPAN_MISMATCH",
  ];
  const hasHardReject = issues.some((i) => hardRejectIssues.includes(i));
  const hasProvisional = issues.some(
    (i) => i === "MODALITY_OVERREACH" || i === "ATTRIBUTION_NOT_EMPIRICAL",
  );

  if (hasHardReject) {
    return {
      ok: false,
      accepted: false,
      validationState: "rejected",
      issues,
      reasons,
      hedgedEvidence,
      strongClaim,
      overlapRatio,
    };
  }
  if (hasProvisional) {
    return {
      ok: false,
      accepted: false,
      validationState: "provisional",
      issues,
      reasons,
      hedgedEvidence,
      strongClaim,
      overlapRatio,
    };
  }
  return {
    ok: true,
    accepted: true,
    validationState: "accepted",
    issues: [],
    reasons: ["Scope, modality, and polarity align with the verified excerpt."],
    hedgedEvidence,
    strongClaim,
    overlapRatio,
  };
}

// ---------------------------------------------------------------------------
// Grounded ObservationProposal builder (fields MUST match replayed anchors)
// ---------------------------------------------------------------------------

function normalizeForContainment(s: string): string {
  return normalizeMatchText(s).toLowerCase();
}

function fieldGroundedInText(value: string | undefined, combinedNormText: string): string | undefined {
  if (!value || typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) return undefined;
  const norm = normalizeForContainment(trimmed);
  if (norm.length < 2) return undefined;
  return combinedNormText.includes(norm) ? trimmed : undefined;
}

/**
 * Selects a grounded citation identifier for `sourceLabel`: DOI > arXiv ID >
 * unambiguous paper title prefix/alias actually present in source metadata.
 */
export function selectGroundedSourceLabel(params: {
  source: SourceRevision;
  doi?: string | null;
  arxivId?: string | null;
  candidateLabel?: string | null;
  anchoredText?: string;
  /** When true, sourceLabel MUST appear verbatim inside anchoredText (required by originMatch.ts). */
  requireInAnchor?: boolean;
}): string | undefined {
  const anchoredNorm = normalizeForContainment(params.anchoredText ?? "");
  const inAnchor = (val: string) =>
    anchoredNorm.length > 0 && anchoredNorm.includes(normalizeForContainment(val));

  // Prefer the explicit candidateLabel first (especially the cited paper's DOI/alias in reuse passages!).
  if (params.candidateLabel && params.candidateLabel.trim().length >= 3) {
    const cand = params.candidateLabel.trim();
    if (inAnchor(cand)) {
      return cand.slice(0, 120);
    }
    if (!params.requireInAnchor) {
      const titleNorm = normalizeForContainment(params.source.title);
      const urlNorm = normalizeForContainment(params.source.canonicalUrl ?? "");
      const candNorm = normalizeForContainment(cand);
      if (titleNorm.includes(candNorm) || urlNorm.includes(candNorm)) {
        return cand.slice(0, 120);
      }
    }
  }
  if (params.doi && /^10\.\d{4,9}\/\S+$/i.test(params.doi.trim())) {
    const doi = params.doi.trim().toLowerCase();
    if (!params.requireInAnchor || inAnchor(doi)) {
      return doi;
    }
  }
  if (params.arxivId && /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(params.arxivId.trim())) {
    const arxiv = `arXiv:${params.arxivId.trim()}`;
    if (!params.requireInAnchor || inAnchor(params.arxivId.trim())) {
      return arxiv;
    }
  }
  if (!params.requireInAnchor && params.source.title && params.source.title.trim().length >= 4) {
    return params.source.title.trim().slice(0, 100);
  }
  return undefined;
}

/**
 * Verifies every proposed ObservationProposal field against T03-replayed anchors.
 * Strips any ungrounded or fabricated field rather than passing it to matchOrigins.
 */
export function groundObservationProposal(params: {
  raw: RawObservationProposal;
  anchorsById: ReadonlyMap<string, Anchor>;
  sourcesById: ReadonlyMap<string, SourceRevision>;
  doiBySourceId?: ReadonlyMap<string, string | null>;
  arxivBySourceId?: ReadonlyMap<string, string | null>;
}): GroundedObservationProposal | null {
  const { raw, anchorsById, sourcesById } = params;
  const source = sourcesById.get(raw.sourceRevisionId);
  if (!source) return null;

  const validAnchors: Anchor[] = [];
  for (const aid of raw.anchorIds) {
    const anchor = anchorsById.get(aid);
    if (
      anchor &&
      anchor.sourceRevisionId === raw.sourceRevisionId &&
      anchor.verification === "verified"
    ) {
      validAnchors.push(anchor);
    }
  }
  if (validAnchors.length === 0) return null;

  const combinedNormText = normalizeForContainment(
    validAnchors.map((a) => a.rawExcerpt).join(" "),
  );
  const strippedFields: string[] = [];
  const warnings: string[] = [];

  const checkField = (name: string, val: string | undefined): string | undefined => {
    if (!val || !val.trim()) return undefined;
    const grounded = fieldGroundedInText(val, combinedNormText);
    if (!grounded) {
      strippedFields.push(name);
      warnings.push(`Stripped ungrounded observation field "${name}" (not verbatim in verified anchor).`);
    }
    return grounded;
  };

  const instrument = checkField("instrument", raw.instrument);
  const eventId = checkField("eventId", raw.eventId);
  const eventDate = checkField("eventDate", raw.eventDate);
  const sample = checkField("sample", raw.sample);
  const programId = checkField("programId", raw.programId);
  const analysisOf = checkField("analysisOf", raw.analysisOf);
  const reuseQuote = checkField("reuseQuote", raw.reuseQuote);

  let reuseOfSourceRevisionId: string | undefined;
  if (raw.reuseOfSourceRevisionId) {
    if (
      raw.reuseOfSourceRevisionId !== raw.sourceRevisionId &&
      sourcesById.has(raw.reuseOfSourceRevisionId)
    ) {
      reuseOfSourceRevisionId = raw.reuseOfSourceRevisionId;
    } else {
      strippedFields.push("reuseOfSourceRevisionId");
      warnings.push("Stripped invalid or self-referential reuseOfSourceRevisionId.");
    }
  }

  // originMatch.ts treats any presence of sourceLabel as declaring reuse, requiring
  // reuseOfSourceRevisionId + reuseQuote + sourceLabel together. Only emit sourceLabel
  // on proposals that actually declare grounded reuse of another source revision.
  const sourceLabel = reuseOfSourceRevisionId
    ? selectGroundedSourceLabel({
        source,
        candidateLabel: raw.sourceLabel,
        anchoredText: combinedNormText,
        requireInAnchor: true,
      })
    : undefined;

  const proposal: ObservationProposal = {
    sourceRevisionId: raw.sourceRevisionId,
    anchorIds: validAnchors.map((a) => a.id),
    ...(instrument !== undefined ? { instrument } : {}),
    ...(eventId !== undefined ? { eventId } : {}),
    ...(eventDate !== undefined ? { eventDate } : {}),
    ...(sample !== undefined ? { sample } : {}),
    ...(programId !== undefined ? { programId } : {}),
    ...(analysisOf !== undefined ? { analysisOf } : {}),
    ...(reuseOfSourceRevisionId !== undefined ? { reuseOfSourceRevisionId } : {}),
    ...(reuseQuote !== undefined ? { reuseQuote } : {}),
    ...(sourceLabel !== undefined ? { sourceLabel } : {}),
  };

  const labelParts = [instrument, eventId, eventDate, sample].filter(Boolean);
  const fallbackLabel =
    raw.label && fieldGroundedInText(raw.label, combinedNormText)
      ? raw.label.trim().slice(0, 120)
      : labelParts.length > 0
        ? labelParts.join(" · ").slice(0, 120)
        : `Observation from ${source.title.slice(0, 60)}`;

  const target =
    raw.target && fieldGroundedInText(raw.target, combinedNormText)
      ? raw.target.trim().slice(0, 100)
      : null;

  return {
    proposalId: raw.proposalId,
    proposal,
    label: fallbackLabel,
    target,
    strippedFields,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Evidence graph compilation & shared engine evaluation
// ---------------------------------------------------------------------------

function makeStableId(prefix: string, seed: string): string {
  return `${prefix}:${sha256String(seed).slice(0, 10)}`;
}

function findRoot(parent: Map<string, string>, id: string): string {
  let curr = id;
  const seen = new Set<string>();
  while (!seen.has(curr)) {
    seen.add(curr);
    const p = parent.get(curr);
    if (!p || p === curr) return curr;
    curr = p;
  }
  return curr;
}

export interface CompileEvidenceGraphInput {
  run: RunRecord;
  plan: ResearchPlan;
  approval: PlanApproval;
  sources: readonly SourceRevision[];
  anchors: readonly Anchor[];
  claims: readonly ClaimProposal[];
  rawObservations: readonly RawObservationProposal[];
  linkProposals: readonly ClaimLinkProposal[];
  factTraces: readonly FactTraceRecord[];
  events: readonly RunEvent[];
  doiBySourceId?: ReadonlyMap<string, string | null>;
  arxivBySourceId?: ReadonlyMap<string, string | null>;
  originMatcher?: OriginMatcherFn;
  extraUnknowns?: readonly UnknownItem[];
}

/**
 * Compiles verified sources, T03-replayed anchors, grounded observation proposals,
 * origin-match checks, and scope-validated links into a validated `InvestigationSnapshot`,
 * then evaluates the baseline scenario, independent origins, and bounded cuts using
 * the shared deterministic engine (`shared/engine.ts`).
 */
export async function compileEvidenceGraph(
  input: CompileEvidenceGraphInput,
): Promise<CompiledEvidenceResult> {
  const sourcesById = new Map<string, SourceRevision>(
    input.sources.map((s) => [s.id, s]),
  );
  const anchorsById = new Map<string, Anchor>(
    input.anchors
      .filter((a) => a.verification === "verified" && sourcesById.has(a.sourceRevisionId))
      .map((a) => [a.id, a]),
  );

  // 1. Ground ObservationProposals strictly against replayed anchors.
  const groundedObservations: GroundedObservationProposal[] = [];
  const groundedByProposalId = new Map<string, GroundedObservationProposal>();
  const unknowns: UnknownItem[] = [...(input.extraUnknowns ?? [])];

  for (const raw of input.rawObservations) {
    const g = groundObservationProposal({
      raw,
      anchorsById,
      sourcesById,
      doiBySourceId: input.doiBySourceId,
      arxivBySourceId: input.arxivBySourceId,
    });
    if (!g) {
      unknowns.push({
        id: makeStableId("unk", `obs_drop:${raw.proposalId}`),
        kind: "unresolved_origin",
        description: `Observation proposal "${raw.proposalId}" lacked a verified anchor on its source.`,
        relatedIds: [raw.sourceRevisionId],
      });
      continue;
    }
    groundedObservations.push(g);
    groundedByProposalId.set(g.proposalId, g);
  }

  // 2. Load real originMatch.ts (or DI matcher); fail closed to `unknown` if unavailable.
  const { matcher, available: originMatcherAvailable } = await loadOriginMatcher(
    input.originMatcher,
  );
  if (!originMatcherAvailable && groundedObservations.length >= 2) {
    unknowns.push({
      id: makeStableId("unk", "origin_matcher_unavailable"),
      kind: "origin_matcher_unavailable",
      description:
        "Automated origin matcher (originMatch.ts) is unavailable; cross-document observation overlaps remain unknown.",
      relatedIds: groundedObservations.map((g) => g.proposal.sourceRevisionId),
    });
  }

  // 3. Create initial Observation records (1 per grounded proposal).
  const obsIdByProposalId = new Map<string, string>();
  const groundedByObsId = new Map<string, GroundedObservationProposal>();
  const obsById = new Map<string, Observation>();
  for (const g of groundedObservations) {
    const obsId = makeStableId("obs", `${g.proposal.sourceRevisionId}:${g.proposalId}`);
    obsIdByProposalId.set(g.proposalId, obsId);
    groundedByObsId.set(obsId, g);
    const datasetId = g.proposal.eventId ?? g.proposal.programId ?? null;
    const obs: Observation = {
      id: obsId,
      datasetOrEventId: datasetId,
      label: g.label,
      instrument: g.proposal.instrument ?? null,
      target: g.target,
      timeWindow: g.proposal.eventDate
        ? { start: g.proposal.eventDate, end: null, label: g.proposal.eventDate }
        : null,
      identityAnchorIds: [...g.proposal.anchorIds],
      independenceStatus: "unknown",
      reusedFromObservationId: null,
    };
    obsById.set(obsId, obs);
  }

  // 4. Pairwise origin matching across distinct sources/proposals.
  const originMatches: OriginPairEvaluation[] = [];
  const parent = new Map<string, string>();
  for (const obsId of obsById.keys()) parent.set(obsId, obsId);
  const pairHadUnknown = new Set<string>();
  const pairHadShared = new Set<string>();
  const pairHadDistinct = new Set<string>();
  const sharedMatchAnchorsByObsId = new Map<string, Set<string>>();

  const anchorList = Array.from(anchorsById.values());
  for (let i = 0; i < groundedObservations.length; i++) {
    for (let j = i + 1; j < groundedObservations.length; j++) {
      const left = groundedObservations[i];
      const right = groundedObservations[j];
      const leftObsId = obsIdByProposalId.get(left.proposalId)!;
      const rightObsId = obsIdByProposalId.get(right.proposalId)!;

      // Strip reuse-citation fields only when comparing against a third source that
      // is NOT the declared reuse target, so unrelated pairs are compared on their
      // actual observation scope fields rather than falsely returning "unknown".
      const stripReuseIfOtherSource = (
        p: ObservationProposal,
        otherSourceId: string,
      ): ObservationProposal => {
        if (!p.reuseOfSourceRevisionId || p.reuseOfSourceRevisionId === otherSourceId) {
          return p;
        }
        const {
          reuseOfSourceRevisionId: _rSrc,
          reuseQuote: _rQuote,
          sourceLabel: _sLabel,
          ...rest
        } = p;
        return rest;
      };
      const leftForPair = stripReuseIfOtherSource(left.proposal, right.proposal.sourceRevisionId);
      const rightForPair = stripReuseIfOtherSource(right.proposal, left.proposal.sourceRevisionId);

      let result: OriginMatchResult;
      try {
        result = matcher(leftForPair, rightForPair, anchorList);
        if (!["shared", "distinct", "unknown"].includes(result.status)) {
          result = { status: "unknown", anchorIds: [], reason: "invalid_origin_match_status" };
        }
      } catch {
        result = { status: "unknown", anchorIds: [], reason: "origin_matcher_error" };
      }

      // Only accept valid verified anchor IDs returned by matchOrigins.
      const validMatchAnchors = Array.from(
        new Set((result.anchorIds ?? []).filter((id) => anchorsById.has(id))),
      );
      if (result.status === "shared" && validMatchAnchors.length === 0) {
        // Fail closed: cannot merge observations without grounded match anchor(s).
        result = {
          status: "unknown",
          anchorIds: [],
          reason: "shared_match_missing_verified_anchor",
        };
      } else {
        result = { ...result, anchorIds: validMatchAnchors };
      }

      originMatches.push({
        leftProposalId: left.proposalId,
        rightProposalId: right.proposalId,
        leftSourceId: left.proposal.sourceRevisionId,
        rightSourceId: right.proposal.sourceRevisionId,
        leftObservationId: leftObsId,
        rightObservationId: rightObsId,
        result,
      });

      if (result.status === "shared") {
        const rootL = findRoot(parent, leftObsId);
        const rootR = findRoot(parent, rightObsId);
        const [canonical, child] = rootL < rootR ? [rootL, rootR] : [rootR, rootL];
        if (canonical !== child) parent.set(child, canonical);
        pairHadShared.add(leftObsId);
        pairHadShared.add(rightObsId);
        for (const oid of [leftObsId, rightObsId]) {
          let set = sharedMatchAnchorsByObsId.get(oid);
          if (!set) {
            set = new Set<string>();
            sharedMatchAnchorsByObsId.set(oid, set);
          }
          for (const aid of validMatchAnchors) set.add(aid);
        }
      } else if (result.status === "distinct") {
        pairHadDistinct.add(leftObsId);
        pairHadDistinct.add(rightObsId);
      } else {
        pairHadUnknown.add(leftObsId);
        pairHadUnknown.add(rightObsId);
        unknowns.push({
          id: makeStableId("unk", `origin:${leftObsId}:${rightObsId}`),
          kind: "unresolved_origin",
          description: `Overlap between "${obsById.get(leftObsId)!.label}" and "${obsById.get(rightObsId)!.label}" is unknown (${result.reason}).`,
          relatedIds: [left.proposal.sourceRevisionId, right.proposal.sourceRevisionId, leftObsId, rightObsId],
        });
      }
    }
  }

  // Finalize observation reuse pointers and independence status (fail closed to `unknown`).
  const observations: Observation[] = [];
  for (const obs of obsById.values()) {
    const root = findRoot(parent, obs.id);
    const isReused = root !== obs.id;
    const matchAnchors = Array.from(sharedMatchAnchorsByObsId.get(obs.id) ?? []);
    const identityAnchorIds = Array.from(new Set([...obs.identityAnchorIds, ...matchAnchors]));

    let independenceStatus: ObservationIndependence = "unknown";
    if (isReused || pairHadShared.has(obs.id)) {
      independenceStatus = "shared";
    } else if (
      pairHadDistinct.has(obs.id) &&
      !pairHadUnknown.has(obs.id) &&
      identityAnchorIds.length > 0
    ) {
      independenceStatus = "confirmed_independent";
    } else if (
      groundedObservations.length === 1 &&
      (obs.instrument || obs.datasetOrEventId) &&
      identityAnchorIds.length > 0
    ) {
      independenceStatus = "confirmed_independent";
    } else {
      independenceStatus = "unknown";
    }

    observations.push({
      ...obs,
      identityAnchorIds,
      independenceStatus,
      reusedFromObservationId: isReused ? root : null,
    });
  }
  const finalizedObsById = new Map<string, Observation>(
    observations.map((o) => [o.id, o]),
  );

  // 5. Compile Claim records.
  const claims: Claim[] = [];
  const claimById = new Map<string, Claim>();
  const questionText = input.run.input.text;
  for (const cp of input.claims) {
    if (claimById.has(cp.claimId)) continue;
    const spanText = cp.inputSpanText.trim() || questionText.slice(0, 200);
    const foundIdx = questionText.indexOf(spanText);
    const startOffset = foundIdx >= 0 ? foundIdx : 0;
    const endOffset = startOffset + spanText.length;
    const claim: Claim = {
      id: cp.claimId,
      inputSpan: { text: spanText, startOffset, endOffset },
      normalizedProposition: cp.proposition.trim(),
      scope: cp.scope.trim() || "Within inspected public evidence",
      time: cp.time ?? null,
      metric: cp.metric ?? null,
      modality: cp.modality,
      kind: cp.kind,
      attributedSpeaker: cp.attributedSpeaker ?? null,
    };
    claims.push(claim);
    claimById.set(claim.id, claim);
  }

  // Fallback claim derived directly from the input if planner emitted none.
  if (claims.length === 0) {
    const fallbackClaim: Claim = {
      id: "claim:input-1",
      inputSpan: {
        text: questionText,
        startOffset: 0,
        endOffset: questionText.length,
      },
      normalizedProposition: questionText,
      scope: "Within inspected public evidence",
      time: null,
      metric: null,
      modality: "possible",
      kind: ATTRIBUTION_VERBS_RE.test(questionText) ? "attribution" : "empirical",
      attributedSpeaker: null,
    };
    claims.push(fallbackClaim);
    claimById.set(fallbackClaim.id, fallbackClaim);
  }

  // 6. Validate each ClaimLinkProposal, build Analyses, Links, Routes & Comparison rows.
  const analyses: Analysis[] = [];
  const analysisByKey = new Map<string, Analysis>();
  const links: EvidenceLink[] = [];
  const seenLinkIds = new Set<string>();
  const routes: EvidenceRoute[] = [];
  const scopeChecks: CompiledEvidenceResult["scopeChecks"] = [];
  const comparison: ComparisonRow[] = [];

  const pushLink = (link: EvidenceLink) => {
    if (seenLinkIds.has(link.id)) return;
    seenLinkIds.add(link.id);
    links.push(link);
  };

  // Add provisional/accepted links for pairwise origin matches.
  for (const om of originMatches) {
    if (om.result.status === "shared") {
      pushLink({
        id: makeStableId("lnk", `reuse:${om.leftObservationId}:${om.rightObservationId}`),
        from: { kind: "observation", id: om.rightObservationId },
        to: { kind: "observation", id: om.leftObservationId },
        relation: "copies",
        anchorIds: om.result.anchorIds,
        rationale: om.result.reason.slice(0, 200),
        validationState: "accepted",
      });
    } else if (om.result.status === "unknown") {
      pushLink({
        id: makeStableId("lnk", `overlap_unk:${om.leftObservationId}:${om.rightObservationId}`),
        from: { kind: "observation", id: om.rightObservationId },
        to: { kind: "observation", id: om.leftObservationId },
        relation: "mentions",
        anchorIds: om.result.anchorIds,
        rationale: `Provisional overlap check: ${om.result.reason}`.slice(0, 200),
        validationState: "provisional",
      });
    }
  }

  for (let idx = 0; idx < input.linkProposals.length; idx++) {
    const lp = input.linkProposals[idx];
    const claim = claimById.get(lp.claimId);
    const source = sourcesById.get(lp.sourceId);
    const anchor = anchorsById.get(lp.anchorId);
    if (!claim || !source || !anchor || anchor.sourceRevisionId !== source.id) continue;

    const check = validateClauseScope({
      claim,
      anchor,
      role: lp.role,
    });
    scopeChecks.push({
      claimId: claim.id,
      anchorId: anchor.id,
      sourceId: source.id,
      role: lp.role,
      check,
    });

    if (!check.accepted) {
      unknowns.push({
        id: makeStableId("unk", `scope:${claim.id}:${anchor.id}:${lp.role}`),
        kind: "scope_uncertainty",
        description: `Link (${lp.role}) for claim "${claim.id}" was ${check.validationState}: ${check.reasons.join(" ")}`,
        relatedIds: [claim.id, source.id, anchor.id],
      });
    }

    // Resolve observation IDs tied to this source/proposal.
    const linkedObsIds: string[] = [];
    if (lp.proposalId && obsIdByProposalId.has(lp.proposalId)) {
      linkedObsIds.push(obsIdByProposalId.get(lp.proposalId)!);
    } else {
      for (const g of groundedObservations) {
        if (g.proposal.sourceRevisionId === source.id) {
          const oid = obsIdByProposalId.get(g.proposalId);
          if (oid && !linkedObsIds.includes(oid)) linkedObsIds.push(oid);
        }
      }
    }
    const sortedObsIds = Array.from(new Set(linkedObsIds)).sort();

    // Compile analysis record for empirical support/challenge links.
    let analysis: Analysis | null = null;
    if (lp.role === "support" || lp.role === "challenge") {
      const aKey = `${source.id}:${lp.role}`;
      analysis = analysisByKey.get(aKey) ?? null;
      if (!analysis) {
        const aId = makeStableId("ana", aKey);
        analysis = {
          id: aId,
          label: (lp.analysisLabel || `${lp.role === "challenge" ? "Challenge" : "Support"} analysis in ${source.title}`).slice(0, 120),
          method: (lp.methodSummary || "Anchored passage inspection from source document.").slice(0, 240),
          requiredObservationIds: [...sortedObsIds],
          output: anchor.rawExcerpt.slice(0, 220),
          assumptions: lp.caveats ? lp.caveats.slice(0, 4) : [],
          methodAnchorIds: [anchor.id],
          subresults: [],
        };
        analysisByKey.set(aKey, analysis);
        analyses.push(analysis);
      } else {
        analysis.requiredObservationIds = Array.from(
          new Set([...analysis.requiredObservationIds, ...sortedObsIds]),
        ).sort();
        if (!analysis.methodAnchorIds.includes(anchor.id)) {
          analysis.methodAnchorIds.push(anchor.id);
        }
      }
    }

    const relation =
      lp.role === "challenge"
        ? "challenges"
        : lp.role === "attribution"
          ? "reports"
          : lp.role === "context"
            ? "contextualizes"
            : "supports";

    const linkId = makeStableId("lnk", `${claim.id}:${source.id}:${anchor.id}:${lp.role}:${idx}`);
    pushLink({
      id: linkId,
      from: analysis
        ? { kind: "analysis", id: analysis.id }
        : { kind: "source", id: source.id },
      to: { kind: "claim", id: claim.id },
      relation,
      anchorIds: [anchor.id],
      rationale: (lp.rationale || check.reasons[0] || "Anchored link.").slice(0, 240),
      validationState: check.validationState,
    });

    // Record uses_observation links for accepted observation-backed analyses.
    if (analysis) {
      for (const oid of sortedObsIds) {
        pushLink({
          id: makeStableId("lnk", `uses:${analysis.id}:${oid}`),
          from: { kind: "analysis", id: analysis.id },
          to: { kind: "observation", id: oid },
          relation: "uses_observation",
          anchorIds: Array.from(
            new Set([anchor.id, ...(finalizedObsById.get(oid)?.identityAnchorIds ?? [])]),
          ),
          rationale: "Analysis cites verified observation anchor.",
          validationState: check.accepted ? "accepted" : "provisional",
        });
      }
    }

    // Side-by-side comparison row (retains accepted, provisional, AND rejected for transparency).
    const dataUsed = sortedObsIds.map((oid) => {
      const o = finalizedObsById.get(oid)!;
      const g = groundedByObsId.get(oid);
      return {
        observationId: o.id,
        label: o.label,
        independenceStatus: o.independenceStatus,
        reusedFromObservationId: o.reusedFromObservationId ?? null,
        instrument: o.instrument,
        eventId: o.datasetOrEventId,
        eventDate: o.timeWindow?.start ?? null,
        sample: g?.proposal.sample ?? null,
        programId: g?.proposal.programId ?? null,
      };
    });
    let originStatus: ObservationIndependence | "none" = "none";
    if (dataUsed.length > 0) {
      if (dataUsed.some((d) => d.independenceStatus === "shared")) {
        originStatus = "shared";
      } else if (dataUsed.some((d) => d.independenceStatus === "unknown")) {
        originStatus = "unknown";
      } else {
        originStatus = "confirmed_independent";
      }
    }
    comparison.push({
      rowId: makeStableId("cmp", `${claim.id}:${source.id}:${anchor.id}:${lp.role}`),
      sourceId: source.id,
      sourceTitle: source.title,
      canonicalUrl: source.canonicalUrl,
      analysisId: analysis?.id ?? null,
      claimId: claim.id,
      proposition: claim.normalizedProposition,
      role: lp.role,
      anchorId: anchor.id,
      locator: formatAnchorLocator(anchor),
      verbatimExcerpt: anchor.rawExcerpt.slice(0, 320),
      dataUsed,
      originStatus,
      interpretation: lp.rationale.slice(0, 240),
      caveats: lp.caveats ? [...lp.caveats] : check.hedgedEvidence ? ["Source uses hedged/tentative language."] : [],
      scopeMatch: check.validationState,
      scopeIssues: check.issues,
    });

    // Only accepted links compile into grounded EvidenceRoutes.
    if (check.accepted && (lp.role === "support" || lp.role === "challenge" || lp.role === "attribution")) {
      const side: RouteSide = lp.role === "challenge" ? "challenge" : "support";
      const routeKind: EvidenceRoute["routeKind"] =
        lp.role === "attribution" || claim.kind === "attribution"
          ? "attribution"
          : "empirical";
      const requiredAnalysisIds = analysis ? [analysis.id] : [];
      const requiredObservationIds = analysis
        ? Array.from(new Set([...analysis.requiredObservationIds])).sort()
        : [];
      const requiredAnchorIds = Array.from(
        new Set([
          anchor.id,
          ...(analysis?.methodAnchorIds ?? []),
        ]),
      );
      const routeId = makeStableId("rte", `${claim.id}:${side}:${source.id}:${anchor.id}`);
      if (!routes.some((r) => r.id === routeId)) {
        routes.push({
          id: routeId,
          claimId: claim.id,
          side,
          routeKind,
          requiredAnchorIds,
          requiredObservationIds,
          requiredAnalysisIds,
          requiredLinkIds: [linkId],
          scopeConditions: [claim.scope],
          assumptions: analysis?.assumptions ?? [],
          grounding: {
            status: "grounded",
            leafAnchorIds: [anchor.id],
            visitedPathIds: [],
            cycleDetected: false,
            externalGroundedRouteId: null,
          },
        });
      }
    }
  }

  // Flag missing challenge routes per empirical claim (keep uncertainty explicit).
  for (const claim of claims) {
    if (claim.kind !== "empirical") continue;
    const hasChallenge = routes.some(
      (r) => r.claimId === claim.id && r.side === "challenge",
    );
    if (!hasChallenge) {
      unknowns.push({
        id: makeStableId("unk", `no_challenge:${claim.id}`),
        kind: "missing_challenge",
        description: `No verified competing interpretation route was compiled for empirical claim "${claim.id}".`,
        relatedIds: [claim.id],
      });
    }
  }

  // 7. Build draft snapshot, evaluate baseline scenario via shared engine, and validate!
  const baseGraph = {
    run: input.run,
    sources: [...input.sources],
    anchors: Array.from(anchorsById.values()),
    claims,
    observations,
    analyses,
    links,
    routes,
  };

  let baselineScenario;
  let independentOrigins: IndependentOriginsSummary | null = null;
  const cuts: BoundedCutResult[] = [];
  try {
    const evaluated = evaluateScenarioDetailed(baseGraph, {
      id: "scen:baseline",
      mode: "baseline",
    });
    baselineScenario = evaluated.scenario;
    independentOrigins = countIndependentOrigins(baseGraph);

    // Compute bounded minimum cuts (<= 2) for every claim × side × removalKind.
    for (const claim of claims) {
      for (const side of ["support", "challenge"] as const) {
        for (const removalKind of ["source", "observation"] as const) {
          const cut = findBoundedCuts(baseGraph, {
            claimId: claim.id,
            side,
            removalKind,
            maxSize: 2,
          });
          if (cut.status !== "already_unsupported") {
            cuts.push(cut);
          }
        }
      }
    }
  } catch {
    baselineScenario = {
      id: "scen:baseline",
      baselineVersion: input.run.snapshotVersion,
      mode: "baseline" as const,
      hiddenSourceIds: [],
      excludedObservationIds: [],
      excludedAnalysisIds: [],
      clauseChanges: [],
    };
  }

  const snapshot: InvestigationSnapshot = {
    contractId: CONTRACT_ID,
    schemaVersion: SCHEMA_VERSION,
    run: input.run,
    plan: input.plan,
    approval: input.approval,
    factTraces: [...input.factTraces],
    sources: [...input.sources],
    anchors: Array.from(anchorsById.values()),
    claims,
    observations,
    analyses,
    links,
    routes,
    scenarios: [baselineScenario],
    events: [...input.events],
  };

  const validation = validateInvestigationSnapshot(snapshot);
  return {
    snapshot: validation.ok ? snapshot : null,
    validation,
    originMatcherAvailable,
    originMatches,
    independentOrigins,
    cuts,
    comparison,
    unknowns,
    scopeChecks,
  };
}

// ---------------------------------------------------------------------------
// Linked-prose answer guard (zero unlinked empirical prose allowed)
// ---------------------------------------------------------------------------

/**
 * Validates every proposed answer clause against a valid claim, verified direct anchors,
 * a complete grounded route with compatible role/side/kind, scope rules, and strict
 * assertion/qualifier grounding. Drops any clause with unsupported additions (never
 * passing them via lexical overlap), invalid/mismatched anchors, or missing routes.
 * Falls back cleanly to literal verified source excerpts (clearly distinguished from
 * verified empirical claims) plus explicit unknowns when no synthesized clause survives.
 */
export function validateAndBuildLinkedAnswer(params: {
  proposedClauses: readonly ProposedAnswerClause[];
  anchorsById: ReadonlyMap<string, Anchor>;
  claimsById: ReadonlyMap<string, Claim>;
  routes: readonly EvidenceRoute[];
  unknowns: readonly UnknownItem[];
  linksById?: ReadonlyMap<string, EvidenceLink>;
  observationsById?: ReadonlyMap<string, Observation>;
  analysesById?: ReadonlyMap<string, Analysis>;
}): {
  answer: string;
  validatedClauses: ValidatedAnswerClause[];
  rejectedClauses: RejectedAnswerClause[];
  usedLiteralFallback: boolean;
} {
  const validatedClauses: ValidatedAnswerClause[] = [];
  const rejectedClauses: RejectedAnswerClause[] = [];

  for (let i = 0; i < params.proposedClauses.length; i++) {
    const pc = params.proposedClauses[i];
    const text = normalizeMatchText(pc.text);
    if (!text) continue;

    // 1. Require a non-empty valid claimId present in claimsById.
    const claimId = typeof pc.claimId === "string" ? pc.claimId.trim() : "";
    const claimRef = claimId ? params.claimsById.get(claimId) : undefined;
    if (!claimId || !claimRef) {
      rejectedClauses.push({
        text,
        claimId: pc.claimId,
        reasonCodes: ["MISSING_CLAIM"],
        reason: "Answer clause must reference a valid existing claim ID.",
      });
      continue;
    }

    // 2. Validate ALL cited anchor IDs (reject empty, missing, unverified, indirect, or blank excerpts).
    const requestedAnchorIds = Array.from(new Set(pc.anchorIds));
    if (requestedAnchorIds.length === 0) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["UNLINKED_CLAUSE"],
        reason: "Empirical/factual clause lacks any T03-verified direct anchor ID.",
      });
      continue;
    }

    const badAnchorCodes: string[] = [];
    let badAnchorReason = "";
    const validAnchors: Anchor[] = [];
    for (const aid of requestedAnchorIds) {
      const a = aid ? params.anchorsById.get(aid) : undefined;
      if (!a || a.verification !== "verified") {
        badAnchorCodes.push("INVALID_OR_UNVERIFIED_ANCHOR");
        if (!badAnchorReason) {
          badAnchorReason = `Cited anchor "${aid}" is missing or not T03-verified.`;
        }
      } else if (a.access !== "direct") {
        badAnchorCodes.push("ANCHOR_ACCESS_NOT_DIRECT");
        if (!badAnchorReason) {
          badAnchorReason = `Cited anchor "${aid}" does not have direct source access (${a.access}).`;
        }
      } else if (!a.rawExcerpt.trim()) {
        badAnchorCodes.push("EMPTY_EVIDENCE");
        if (!badAnchorReason) {
          badAnchorReason = `Cited anchor "${aid}" has an empty excerpt.`;
        }
      } else {
        validAnchors.push(a);
      }
    }
    if (badAnchorCodes.length > 0) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: Array.from(new Set(badAnchorCodes)),
        reason: badAnchorReason,
      });
      continue;
    }
    const validAnchorIds = validAnchors.map((a) => a.id);

    // 3. Enforce claim/clause kind, role, and modality compatibility.
    if (pc.kind !== claimRef.kind) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["KIND_MISMATCH"],
        reason: `Clause kind "${pc.kind}" does not match claim kind "${claimRef.kind}".`,
      });
      continue;
    }
    if (pc.role === "attribution" && pc.kind !== "attribution") {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["ATTRIBUTION_NOT_EMPIRICAL"],
        reason: "Attribution role cannot certify an empirical clause.",
      });
      continue;
    }
    if (pc.kind === "empirical" && pc.role !== "support" && pc.role !== "challenge") {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["INCOMPATIBLE_ROLE_KIND"],
        reason: `Empirical clause requires role "support" or "challenge", got "${pc.role}".`,
      });
      continue;
    }
    if (claimRef.modality !== "asserted" && pc.modality === "asserted") {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["MODALITY_OVERREACH"],
        reason: `Clause upgrades claim modality from "${claimRef.modality}" to "asserted".`,
      });
      continue;
    }

    // 4. Require anchored, complete, grounded route(s) with compatible role/side/kind covering every cited anchor.
    const compatibleCompleteRoutes = params.routes.filter((r) => {
      if (r.claimId !== claimRef.id) return false;
      if (
        !isCompleteGroundedRoute({
          route: r,
          anchorsById: params.anchorsById,
          linksById: params.linksById,
          observationsById: params.observationsById,
          analysesById: params.analysesById,
        })
      ) {
        return false;
      }
      if (pc.role === "support") {
        if (r.side !== "support") return false;
        if (pc.kind === "empirical" && r.routeKind !== "empirical") return false;
        if (pc.kind === "attribution" && r.routeKind !== "attribution") return false;
      } else if (pc.role === "challenge") {
        if (r.side !== "challenge") return false;
        if (pc.kind === "empirical" && r.routeKind !== "empirical") return false;
        if (pc.kind === "attribution" && r.routeKind !== "attribution") return false;
      } else if (pc.role === "attribution") {
        if (r.routeKind !== "attribution") return false;
      } else {
        // context clauses do not back empirical claims
        return false;
      }
      return r.requiredAnchorIds.some((aid) => validAnchorIds.includes(aid));
    });

    if (compatibleCompleteRoutes.length === 0) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["NO_MATCHING_ROUTE"],
        reason: `No complete grounded route for claim "${claimRef.id}" matches role "${pc.role}", kind "${pc.kind}", and the cited anchor(s).`,
      });
      continue;
    }

    const coveredAnchorIds = new Set(
      compatibleCompleteRoutes.flatMap((r) => r.requiredAnchorIds),
    );
    const uncoveredAnchorIds = validAnchorIds.filter((aid) => !coveredAnchorIds.has(aid));
    if (uncoveredAnchorIds.length > 0) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["ANCHOR_ROUTE_MISMATCH"],
        reason: `Cited anchor(s) (${uncoveredAnchorIds.join(", ")}) do not belong to any compatible grounded route for claim "${claimRef.id}".`,
      });
      continue;
    }

    const routeLeafAnchorIds = new Set(
      compatibleCompleteRoutes.flatMap((r) => r.grounding.leafAnchorIds),
    );
    if (!validAnchorIds.some((aid) => routeLeafAnchorIds.has(aid))) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: ["ANCHOR_ROUTE_MISMATCH"],
        reason: `Clause must cite at least one leaf anchor grounded in a compatible route for claim "${claimRef.id}".`,
      });
      continue;
    }

    // 5. Validate scope/modality/polarity against ALL cited anchors.
    const targetClaim = {
      normalizedProposition: text,
      modality: pc.modality,
      kind: pc.kind,
      time: claimRef.time ?? null,
      metric: claimRef.metric ?? null,
    };

    const anchorChecks = validAnchors.map((anchor) =>
      validateClauseScope({
        claim: targetClaim,
        anchor,
        role: pc.role,
      }),
    );

    const failedCheck = anchorChecks.find((c) => !c.accepted);
    if (failedCheck) {
      const codes = Array.from(new Set(anchorChecks.flatMap((c) => c.issues)));
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: codes.length > 0 ? codes : ["SCOPE_VALIDATION_FAILED"],
        reason: failedCheck.reasons[0] ?? "Clause failed scope alignment check.",
      });
      continue;
    }

    // 6. Strict assertion- and qualifier-level grounding check (no passing unsupported additions by overlap).
    const grounding = validateAnswerClauseGrounding({
      text,
      modality: pc.modality,
      role: pc.role,
      anchors: validAnchors,
    });
    if (!grounding.ok) {
      rejectedClauses.push({
        text,
        claimId,
        reasonCodes: grounding.reasonCodes,
        reason: grounding.reason,
      });
      continue;
    }

    const matchingRouteIds = compatibleCompleteRoutes.map((r) => r.id);

    validatedClauses.push({
      clauseId: `ans:${i + 1}`,
      text,
      claimId,
      kind: pc.kind,
      role: pc.role,
      anchorIds: validAnchorIds,
      routeIds: matchingRouteIds,
      modality: pc.modality,
      literalFallback: false,
    });
  }

  let usedLiteralFallback = false;
  if (validatedClauses.length === 0) {
    // Literal verified excerpt fallback — clearly distinguished from verified empirical claims!
    const anchors = Array.from(params.anchorsById.values()).filter(
      (a) =>
        a.verification === "verified" &&
        a.access === "direct" &&
        a.rawExcerpt.trim().length > 0,
    );
    if (anchors.length > 0) {
      usedLiteralFallback = true;
      for (const anchor of anchors.slice(0, 4)) {
        const loc = formatAnchorLocator(anchor);
        const fullExcerpt = normalizeMatchText(anchor.rawExcerpt);
        const maxFallbackLen = 400;
        const shownExcerpt =
          fullExcerpt.length > maxFallbackLen
            ? `${fullExcerpt.slice(0, maxFallbackLen).trimEnd()} [truncated]`
            : fullExcerpt;
        validatedClauses.push({
          clauseId: `ans:lit-${validatedClauses.length + 1}`,
          text: `Source excerpt (unverified literal fallback, not a verified empirical claim; ${loc}): "${shownExcerpt}"`,
          claimId: null,
          kind: anchor.locator.kind === "media" ? "attribution" : "empirical",
          role: "context",
          anchorIds: [anchor.id],
          routeIds: [],
          modality: "reported",
          literalFallback: true,
        });
      }
    }
  }

  const lines: string[] = [];
  if (usedLiteralFallback) {
    lines.push(
      "Verified empirical synthesis unavailable — showing literal anchored source excerpt(s) only (unverified fallback, not verified empirical claims):",
    );
  }
  for (const vc of validatedClauses) {
    const tag = vc.anchorIds.map((id) => `[${id}]`).join(" ");
    lines.push(`${vc.text} ${tag}`);
  }
  if (params.unknowns.length > 0) {
    lines.push(
      `Unknowns/gaps (${params.unknowns.length}): ${params.unknowns
        .slice(0, 4)
        .map((u) => u.description)
        .join(" | ")}`,
    );
  }
  const answer =
    lines.length > 0
      ? lines.join("\n")
      : "No verified anchored evidence was available to support an empirical answer.";

  return {
    answer,
    validatedClauses,
    rejectedClauses,
    usedLiteralFallback,
  };
}
