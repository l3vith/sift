import type {
  AccessLevel,
  Analysis,
  Anchor,
  BrokenRouteDetail,
  Claim,
  ClauseScenarioChange,
  ClauseStatus,
  EvidenceLink,
  EvidenceRoute,
  RunRecord,
  Observation,
  ObservationIndependence,
  RouteGroundingStatus,
  RouteSide,
  RunMode,
  Scenario,
  ScenarioMode,
  SourceRevision,
} from "./types.ts";

export type EngineErrorCode =
  | "UNKNOWN_ID"
  | "INVALID_ARGUMENT"
  | "INVALID_SNAPSHOT";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

export interface ScenarioInput {
  id?: string;
  mode?: ScenarioMode;
  hiddenSourceIds?: readonly string[];
  excludedObservationIds?: readonly string[];
  excludedAnalysisIds?: readonly string[];
}

export interface DerivedRouteGrounding {
  routeId: string;
  directAnchorsValid: boolean;
  directLinksValid: boolean;
  invalidUpstreamRouteIds: string[];
  reachableLeafAnchorIds: string[];
  cycleDetected: boolean;
  derivedStatus: RouteGroundingStatus;
  invalidReasons: string[];
}

export interface ProvenanceGroup {
  rootObservationId: string;
  memberObservationIds: string[];
  independenceStatus: ObservationIndependence;
  dependentRouteIds: string[];
  dependentSourceIds: string[];
  copiedRouteIds: string[];
  survivingInScenario: boolean;
}

export interface ScenarioEvaluationResult {
  scenario: Scenario;
  provenanceGroups: ProvenanceGroup[];
  independentObservationCount: number;
  copiedRouteCount: number;
  elapsedMs: number;
}

export type CutRemovalKind = "source" | "observation" | "analysis";

export type BoundedCutStatus =
  | "cut_found"
  | "already_unsupported"
  | "impossible"
  | "none_within_bound";

export interface BoundedCutRequest {
  claimId: string;
  side: RouteSide;
  removalKind: CutRemovalKind;
  scenario?: ScenarioInput;
  maxSize?: number;
}

export interface BoundedCutCoverage {
  evaluatedRoutes: number;
  totalRoutesForClaimSide: number;
  snapshotMode: RunMode;
  isPartialRun: boolean;
  warning: string | null;
}

export interface BoundedCutResult {
  claimId: string;
  side: RouteSide;
  removalKind: CutRemovalKind;
  status: BoundedCutStatus;
  message: string;
  smallestSize: 1 | 2 | null;
  cuts: string[][];
  survivingRouteIds: string[];
  unremovableRouteIds: string[];
  graphVersion: number;
  coverage: BoundedCutCoverage;
}

export interface IndependentOriginsSummary {
  independentObservationCount: number;
  provenanceGroups: ProvenanceGroup[];
  duplicateReportRouteIds: string[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(ids: Iterable<string>): string[] {
  return Array.from(new Set(ids)).sort(compareStrings);
}

// Evaluators consume the dependency fields of an already validated graph.
type EngineSource = Pick<SourceRevision, "id" | "accessStatus">;
type EngineAnchor = Pick<Anchor, "id" | "sourceRevisionId" | "verification" | "access">;
type EngineClaim = Pick<Claim, "id" | "kind">;
type EngineObservation = Pick<Observation, "id" | "reusedFromObservationId" | "independenceStatus">;
type EngineAnalysis = Pick<Analysis, "id" | "requiredObservationIds" | "methodAnchorIds">;
type EngineLink = Pick<EvidenceLink, "id" | "from" | "to" | "relation" | "anchorIds" | "validationState">;

export interface EvidenceGraphInput {
  run: Pick<RunRecord, "snapshotVersion" | "mode" | "status" | "gaps">;
  sources: readonly EngineSource[];
  anchors: readonly EngineAnchor[];
  claims: readonly EngineClaim[];
  observations: readonly EngineObservation[];
  analyses: readonly EngineAnalysis[];
  links: readonly EngineLink[];
  routes: readonly EvidenceRoute[];
}

interface SnapshotIndex {
  sourcesById: Map<string, EngineSource>;
  anchorsById: Map<string, EngineAnchor>;
  claimsById: Map<string, EngineClaim>;
  observationsById: Map<string, EngineObservation>;
  analysesById: Map<string, EngineAnalysis>;
  linksById: Map<string, EngineLink>;
  routesById: Map<string, EvidenceRoute>;
}

function buildIndex(snapshot: EvidenceGraphInput): SnapshotIndex {
  const sourcesById = new Map<string, EngineSource>();
  for (const s of snapshot.sources ?? []) {
    if (s && typeof s.id === "string") sourcesById.set(s.id, s);
  }
  const anchorsById = new Map<string, EngineAnchor>();
  for (const a of snapshot.anchors ?? []) {
    if (a && typeof a.id === "string") anchorsById.set(a.id, a);
  }
  const claimsById = new Map<string, EngineClaim>();
  for (const c of snapshot.claims ?? []) {
    if (c && typeof c.id === "string") claimsById.set(c.id, c);
  }
  const observationsById = new Map<string, EngineObservation>();
  for (const o of snapshot.observations ?? []) {
    if (o && typeof o.id === "string") observationsById.set(o.id, o);
  }
  const analysesById = new Map<string, EngineAnalysis>();
  for (const ana of snapshot.analyses ?? []) {
    if (ana && typeof ana.id === "string") analysesById.set(ana.id, ana);
  }
  const linksById = new Map<string, EngineLink>();
  for (const l of snapshot.links ?? []) {
    if (l && typeof l.id === "string") linksById.set(l.id, l);
  }
  const routesById = new Map<string, EvidenceRoute>();
  for (const r of snapshot.routes ?? []) {
    if (r && typeof r.id === "string") routesById.set(r.id, r);
  }
  return {
    sourcesById,
    anchorsById,
    claimsById,
    observationsById,
    analysesById,
    linksById,
    routesById,
  };
}

function getDirectAnchorIds(route: EvidenceRoute, index: SnapshotIndex): string[] {
  const ids = new Set<string>();
  for (const aId of route.requiredAnchorIds ?? []) {
    ids.add(aId);
  }
  for (const anaId of route.requiredAnalysisIds ?? []) {
    const ana = index.analysesById.get(anaId);
    if (ana) {
      for (const mId of ana.methodAnchorIds ?? []) {
        ids.add(mId);
      }
    }
  }
  for (const lId of route.requiredLinkIds ?? []) {
    const link = index.linksById.get(lId);
    if (link) {
      for (const aId of link.anchorIds ?? []) {
        ids.add(aId);
      }
    }
  }
  return Array.from(ids);
}

function getRootObservationId(
  obsId: string,
  index: SnapshotIndex,
): string {
  let current = obsId;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const obs = index.observationsById.get(current);
    if (!obs || !obs.reusedFromObservationId) {
      return current;
    }
    current = obs.reusedFromObservationId;
  }
  return current;
}

function getObservationLineage(
  obsId: string,
  index: SnapshotIndex,
): string[] {
  const lineage: string[] = [];
  let current: string | null | undefined = obsId;
  const visited = new Set<string>();
  while (typeof current === "string" && !visited.has(current)) {
    visited.add(current);
    lineage.push(current);
    const obs = index.observationsById.get(current);
    current = obs?.reusedFromObservationId;
  }
  return lineage;
}

function getEffectiveObservationIds(
  routeId: string,
  index: SnapshotIndex,
  visited = new Set<string>(),
): string[] {
  if (visited.has(routeId)) return [];
  visited.add(routeId);
  const route = index.routesById.get(routeId);
  if (!route) return [];

  const obsIds = new Set<string>();
  for (const oId of route.requiredObservationIds ?? []) {
    obsIds.add(oId);
  }
  for (const anaId of route.requiredAnalysisIds ?? []) {
    const ana = index.analysesById.get(anaId);
    if (ana) {
      for (const oId of ana.requiredObservationIds ?? []) {
        obsIds.add(oId);
      }
    }
  }
  if (typeof route.copiedFromRouteId === "string" && route.copiedFromRouteId.length > 0) {
    for (const parentObs of getEffectiveObservationIds(
      route.copiedFromRouteId,
      index,
      visited,
    )) {
      obsIds.add(parentObs);
    }
  }
  return Array.from(obsIds);
}

function getEffectiveAnalysisIds(
  routeId: string,
  index: SnapshotIndex,
  visited = new Set<string>(),
): string[] {
  if (visited.has(routeId)) return [];
  visited.add(routeId);
  const route = index.routesById.get(routeId);
  if (!route) return [];

  const anaIds = new Set<string>();
  for (const aId of route.requiredAnalysisIds ?? []) {
    anaIds.add(aId);
  }
  if (typeof route.copiedFromRouteId === "string" && route.copiedFromRouteId.length > 0) {
    for (const parentAna of getEffectiveAnalysisIds(
      route.copiedFromRouteId,
      index,
      visited,
    )) {
      anaIds.add(parentAna);
    }
  }
  return Array.from(anaIds);
}

function groundingParents(route: EvidenceRoute): readonly string[] {
  if (route.routeKind === "copied_report") {
    return route.copiedFromRouteId ? [route.copiedFromRouteId] : [];
  }
  return route.requiredAnchorIds.length === 0 ? route.upstreamRouteIds ?? [] : [];
}

function acceptsUpstreamPremise(
  route: EvidenceRoute,
  upstream: EvidenceRoute,
  index: SnapshotIndex,
): boolean {
  if (upstream.claimId === route.claimId) return upstream.side === route.side;
  if (upstream.side !== "support") return false;
  return route.requiredLinkIds.some((id) => {
    const link = index.linksById.get(id);
    return link?.validationState === "accepted" &&
      link.from.kind === "claim" && link.from.id === upstream.claimId &&
      link.to.kind === "claim" && link.to.id === route.claimId &&
      link.relation === (route.side === "support" ? "supports" : "challenges");
  });
}

function computeRouteAndClaimCycles(
  snapshot: EvidenceGraphInput,
): { cyclicRouteIds: Set<string>; cyclicClaimIds: Set<string> } {
  const routeAdj = new Map<string, string[]>();
  for (const r of snapshot.routes ?? []) {
    if (!r || typeof r.id !== "string") continue;
    const neighbors: string[] = [];
    if (typeof r.copiedFromRouteId === "string" && r.copiedFromRouteId.length > 0) {
      neighbors.push(r.copiedFromRouteId);
    }
    for (const up of r.upstreamRouteIds ?? []) {
      if (typeof up === "string" && up.length > 0) {
        neighbors.push(up);
      }
    }
    routeAdj.set(r.id, neighbors);
  }

  const cyclicRouteIds = new Set<string>();
  for (const startId of routeAdj.keys()) {
    const visited = new Set<string>();
    const stack = [...(routeAdj.get(startId) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === startId) {
        cyclicRouteIds.add(startId);
        break;
      }
      if (!visited.has(next)) {
        visited.add(next);
        for (const n of routeAdj.get(next) ?? []) {
          stack.push(n);
        }
      }
    }
  }

  const claimAdj = new Map<string, string[]>();
  for (const link of snapshot.links ?? []) {
    if (
      link &&
      link.from?.kind === "claim" &&
      link.to?.kind === "claim" &&
      typeof link.from.id === "string" &&
      typeof link.to.id === "string"
    ) {
      const list = claimAdj.get(link.from.id) ?? [];
      list.push(link.to.id);
      claimAdj.set(link.from.id, list);
    }
  }

  const cyclicClaimIds = new Set<string>();
  for (const startClaim of claimAdj.keys()) {
    const visited = new Set<string>();
    const stack = [...(claimAdj.get(startClaim) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === startClaim) {
        cyclicClaimIds.add(startClaim);
        break;
      }
      if (!visited.has(next)) {
        visited.add(next);
        for (const n of claimAdj.get(next) ?? []) {
          stack.push(n);
        }
      }
    }
  }

  return { cyclicRouteIds, cyclicClaimIds };
}

/**
 * Derives actual grounded leaf paths and cycle membership for every route
 * from verified, accessible anchors and accepted links, using least fixed-point
 * propagation so ungrounded self-referential cycles can never bootstrap grounding.
 */
export function deriveAllRouteGroundings(
  snapshot: EvidenceGraphInput,
  hiddenSourceIds: ReadonlySet<string> = new Set(),
  excludedObservationIds: ReadonlySet<string> = new Set(),
  excludedAnalysisIds: ReadonlySet<string> = new Set(),
): Map<string, DerivedRouteGrounding> {
  const index = buildIndex(snapshot);
  const { cyclicRouteIds, cyclicClaimIds } = computeRouteAndClaimCycles(
    snapshot,
  );

  const directValid = new Map<string, boolean>();
  const directLinksValidMap = new Map<string, boolean>();
  const notExcludedMap = new Map<string, boolean>();
  const invalidReasonsMap = new Map<string, string[]>();
  const invalidUpstreamMap = new Map<string, string[]>();
  const leavesMap = new Map<string, Set<string>>();

  for (const route of snapshot.routes ?? []) {
    if (!route || typeof route.id !== "string") continue;
    const reasons: string[] = [];

    const invalidUpstreamIds = (route.upstreamRouteIds ?? []).filter((id) => {
      const upstream = index.routesById.get(id);
      return !upstream || !acceptsUpstreamPremise(route, upstream, index);
    });
    invalidUpstreamMap.set(route.id, invalidUpstreamIds);
    let linksValid = invalidUpstreamIds.length === 0;
    if (!linksValid) {
      reasons.push(`Upstream premises lack a valid inference: ${invalidUpstreamIds.join(", ")}.`);
    }
    for (const lId of route.requiredLinkIds ?? []) {
      const link = index.linksById.get(lId);
      if (!link) {
        linksValid = false;
        reasons.push(`Missing link "${lId}".`);
      } else if (link.validationState !== "accepted") {
        linksValid = false;
        reasons.push(`Link "${lId}" has validationState "${link.validationState}".`);
      }
    }

    let anchorsValid = true;
    if (route.routeKind === "copied_report") {
      const parent = index.routesById.get(route.copiedFromRouteId ?? "");
      if (
        !parent ||
        parent.claimId !== route.claimId ||
        parent.side !== route.side ||
        (parent.routeKind === "attribution" && index.claimsById.get(route.claimId)?.kind !== "attribution") ||
        parent.grounding.status !== "grounded"
      ) {
        anchorsValid = false;
        reasons.push("Copied report requires a grounded parent for the same claim and side.");
      }
      if (route.requiredAnchorIds.length === 0) {
        anchorsValid = false;
        reasons.push("Copied report requires its own accessible report anchor.");
      }
    }
    const directAnchors = getDirectAnchorIds(route, index);
    for (const aId of directAnchors) {
      const anchor = index.anchorsById.get(aId);
      if (!anchor) {
        anchorsValid = false;
        reasons.push(`Missing anchor "${aId}".`);
        continue;
      }
      if (anchor.verification !== "verified") {
        anchorsValid = false;
        reasons.push(`Anchor "${aId}" is "${anchor.verification}", not verified.`);
      }
      const source = index.sourcesById.get(anchor.sourceRevisionId);
      if (!source) {
        anchorsValid = false;
        reasons.push(`Missing source "${anchor.sourceRevisionId}" for anchor "${aId}".`);
      } else if (
        source.accessStatus !== "accessible" ||
        hiddenSourceIds.has(source.id)
      ) {
        anchorsValid = false;
        reasons.push(`Source "${source.id}" is not accessible.`);
      }
    }

    let notExcluded = true;
    for (const obsId of getEffectiveObservationIds(route.id, index)) {
      const lineage = getObservationLineage(obsId, index);
      for (const ancObsId of lineage) {
        if (excludedObservationIds.has(ancObsId)) {
          notExcluded = false;
          reasons.push(`Observation "${ancObsId}" is excluded.`);
        }
      }
    }
    for (const anaId of getEffectiveAnalysisIds(route.id, index)) {
      if (excludedAnalysisIds.has(anaId)) {
        notExcluded = false;
        reasons.push(`Analysis "${anaId}" is excluded.`);
      }
    }

    directLinksValidMap.set(route.id, linksValid);
    directValid.set(route.id, anchorsValid);
    notExcludedMap.set(route.id, notExcluded);
    invalidReasonsMap.set(route.id, reasons);

    const baseLeaves = new Set<string>();
    if (
      anchorsValid &&
      linksValid &&
      notExcluded &&
      route.routeKind !== "copied_report"
    ) {
      for (const aId of route.requiredAnchorIds ?? []) {
        const anchor = index.anchorsById.get(aId);
        const source = anchor
          ? index.sourcesById.get(anchor.sourceRevisionId)
          : undefined;
        if (
          anchor &&
          anchor.verification === "verified" &&
          source &&
          source.accessStatus === "accessible" &&
          !hiddenSourceIds.has(source.id)
        ) {
          baseLeaves.add(aId);
        }
      }
    }
    leavesMap.set(route.id, baseLeaves);
  }

  // Least fixed-point propagation along upstream/copied routes.
  let changed = true;
  while (changed) {
    changed = false;
    for (const route of snapshot.routes ?? []) {
      if (!route || typeof route.id !== "string") continue;
      if (
        !directValid.get(route.id) ||
        !directLinksValidMap.get(route.id) ||
        !notExcludedMap.get(route.id)
      ) {
        continue;
      }

      const routeLeaves = leavesMap.get(route.id)!;
      for (const upId of groundingParents(route)) {
        const upLeaves = leavesMap.get(upId);
        if (!upLeaves || upLeaves.size === 0) continue;
        for (const leaf of upLeaves) {
          if (!routeLeaves.has(leaf)) {
            routeLeaves.add(leaf);
            changed = true;
          }
        }
      }
    }
  }

  const result = new Map<string, DerivedRouteGrounding>();
  for (const route of snapshot.routes ?? []) {
    if (!route || typeof route.id !== "string") continue;
    const directAnchorsValid = directValid.get(route.id) ?? false;
    const directLinksValid = directLinksValidMap.get(route.id) ?? false;
    const notExcluded = notExcludedMap.get(route.id) ?? false;
    const reachableLeafAnchorIds = uniqueSorted(leavesMap.get(route.id) ?? []);
    const cycleDetected =
      cyclicRouteIds.has(route.id) || cyclicClaimIds.has(route.claimId);
    const invalidReasons = invalidReasonsMap.get(route.id) ?? [];

    let derivedStatus: RouteGroundingStatus;
    if (
      directAnchorsValid &&
      directLinksValid &&
      notExcluded &&
      reachableLeafAnchorIds.length > 0
    ) {
      derivedStatus = "grounded";
    } else if (cycleDetected) {
      derivedStatus = "ungrounded_cycle";
    } else {
      derivedStatus = "missing_leaf";
    }

    result.set(route.id, {
      routeId: route.id,
      directAnchorsValid,
      directLinksValid,
      invalidUpstreamRouteIds: invalidUpstreamMap.get(route.id) ?? [],
      reachableLeafAnchorIds,
      cycleDetected,
      derivedStatus,
      invalidReasons,
    });
  }

  return result;
}

function safeIdText(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" || typeof value === "boolean") return `${value}`;
  return typeof value;
}

function validateAndNormalizeScenarioInput(
  index: SnapshotIndex,
  input?: ScenarioInput,
): {
  id: string;
  mode: ScenarioMode;
  hiddenSources: Set<string>;
  excludedObservations: Set<string>;
  excludedAnalyses: Set<string>;
  sortedHidden: string[];
  sortedObs: string[];
  sortedAna: string[];
} {
  const hiddenInput = input?.hiddenSourceIds ?? [];
  const obsInput = input?.excludedObservationIds ?? [];
  const anaInput = input?.excludedAnalysisIds ?? [];

  for (const sId of hiddenInput) {
    if (typeof sId !== "string" || !index.sourcesById.has(sId)) {
      throw new EngineError("UNKNOWN_ID", `Unknown source ID ${safeIdText(sId)}.`);
    }
  }
  for (const oId of obsInput) {
    if (typeof oId !== "string" || !index.observationsById.has(oId)) {
      throw new EngineError(
        "UNKNOWN_ID",
        `Unknown observation ID ${safeIdText(oId)}.`,
      );
    }
  }
  for (const aId of anaInput) {
    if (typeof aId !== "string" || !index.analysesById.has(aId)) {
      throw new EngineError(
        "UNKNOWN_ID",
        `Unknown analysis ID ${safeIdText(aId)}.`,
      );
    }
  }

  const sortedHidden = uniqueSorted(hiddenInput);
  const sortedObs = uniqueSorted(obsInput);
  const sortedAna = uniqueSorted(anaInput);
  const isBaselineEmpty =
    sortedHidden.length === 0 && sortedObs.length === 0 && sortedAna.length === 0;

  const mode: ScenarioMode =
    input?.mode ?? (isBaselineEmpty ? "baseline" : "simulation");
  const id =
    input?.id ??
    (isBaselineEmpty
      ? "scen:baseline"
      : `scen:${uniqueSorted([
          ...sortedHidden.map((s) => `h:${s}`),
          ...sortedObs.map((o) => `o:${o}`),
          ...sortedAna.map((a) => `a:${a}`),
        ]).join("+")}`);

  return {
    id,
    mode,
    hiddenSources: new Set(sortedHidden),
    excludedObservations: new Set(sortedObs),
    excludedAnalyses: new Set(sortedAna),
    sortedHidden,
    sortedObs,
    sortedAna,
  };
}

function getBestAccessLevel(
  anchorIds: Iterable<string>,
  index: SnapshotIndex,
  hiddenSources: ReadonlySet<string>,
): AccessLevel | "none" {
  let best: AccessLevel | "none" = "none";
  for (const aId of anchorIds) {
    const anchor = index.anchorsById.get(aId);
    if (!anchor) continue;
    const source = index.sourcesById.get(anchor.sourceRevisionId);
    if (!source || source.accessStatus !== "accessible" || hiddenSources.has(source.id)) {
      continue;
    }
    if (anchor.verification !== "verified") {
      if (best === "none") best = "unverified";
      continue;
    }
    if (anchor.access === "direct") {
      return "direct";
    }
    if (anchor.access === "indirect") {
      best = "indirect";
    } else if (best === "none") {
      best = "unverified";
    }
  }
  return best;
}

interface RouteEvaluation {
  route: EvidenceRoute;
  survives: boolean;
  survivesWithoutHidden: boolean;
  requiresReanalysis: boolean;
  brokenDetail: BrokenRouteDetail | null;
}

// A copy uses its own document for access and its parent's path for origin.
function* walkGrounding(
  root: EvidenceRoute,
  index: SnapshotIndex,
  follow: (id: string, ignoreHidden: boolean) => boolean = () => true,
) {
  const seen = new Set<string>();
  const queue = [{ id: root.id, ignoreHidden: false }];
  for (const { id, ignoreHidden } of queue) {
    const key = `${ignoreHidden}:${id}`;
    const route = index.routesById.get(id);
    if (!route || seen.has(key) || !follow(id, ignoreHidden)) continue;
    seen.add(key);
    yield { route, ignoreHidden };
    for (const parentId of uniqueSorted(groundingParents(route))) {
      queue.push({ id: parentId, ignoreHidden: ignoreHidden || route.routeKind === "copied_report" });
    }
  }
}

function evaluateRoutes(
  snapshot: EvidenceGraphInput,
  index: SnapshotIndex,
  hiddenSources: ReadonlySet<string>,
  excludedObservations: ReadonlySet<string>,
  excludedAnalyses: ReadonlySet<string>,
): Map<string, RouteEvaluation> {
  const baselineGroundings = deriveAllRouteGroundings(snapshot);
  const checks = new Map<string, {
    baselineGrounded: boolean;
    blockedSources: string[];
    unavailableSources: string[];
    failedAnchors: string[];
    observations: string[];
    analyses: string[];
  }>();
  for (const route of snapshot.routes) {
    const blockedSources = new Set<string>();
    const unavailableSources = new Set<string>();
    const failedAnchors: string[] = [];
    for (const id of getDirectAnchorIds(route, index)) {
      const anchor = index.anchorsById.get(id);
      if (!anchor || anchor.verification !== "verified") failedAnchors.push(id);
      if (!anchor) continue;
      const sourceId = anchor.sourceRevisionId;
      if (hiddenSources.has(sourceId)) blockedSources.add(sourceId);
      if (index.sourcesById.get(sourceId)?.accessStatus !== "accessible") {
        unavailableSources.add(sourceId);
      }
    }
    const observations = getEffectiveObservationIds(route.id, index)
      .flatMap((id) => getObservationLineage(id, index))
      .filter((id) => excludedObservations.has(id));
    const analyses = getEffectiveAnalysisIds(route.id, index).filter((id) => excludedAnalyses.has(id));
    checks.set(route.id, {
      baselineGrounded: route.grounding.status === "grounded" &&
        baselineGroundings.get(route.id)?.derivedStatus === "grounded",
      blockedSources: uniqueSorted(blockedSources),
      unavailableSources: uniqueSorted(unavailableSources),
      failedAnchors: uniqueSorted(failedAnchors),
      observations: uniqueSorted(observations),
      analyses: uniqueSorted(analyses),
    });
  }

  function survivingPaths(originPaths?: ReadonlySet<string>) {
    const available = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const route of snapshot.routes) {
        if (available.has(route.id)) continue;
        const check = checks.get(route.id)!;
        if (!check.baselineGrounded || check.observations.length || check.analyses.length ||
            (originPaths && check.blockedSources.length)) continue;

        const parents = groundingParents(route);
        const inheritedPaths = route.routeKind === "copied_report" && originPaths
          ? originPaths : available;
        const directLeaf = route.routeKind !== "copied_report" && route.requiredAnchorIds.length > 0;
        if (directLeaf || parents.some((id) => inheritedPaths.has(id))) {
          available.add(route.id);
          changed = true;
        }
      }
    }
    return available;
  }

  const originPaths = survivingPaths();
  const visiblePaths = hiddenSources.size ? survivingPaths(originPaths) : originPaths;
  const evaluations = new Map<string, RouteEvaluation>();
  for (const route of snapshot.routes) {
    const survives = visiblePaths.has(route.id);
    const survivesWithoutHidden = originPaths.has(route.id);
    let brokenDetail: BrokenRouteDetail | null = null;
    let requiresReanalysis = false;

    if (!survives) {
      // Only trace paths that were grounded in the baseline. Existing cycles
      // without a leaf cannot explain the loss of a usable route.
      for (const step of walkGrounding(route, index, (id) => checks.get(id)?.baselineGrounded === true)) {
        const check = checks.get(step.route.id)!;
        const { observations, analyses } = check;
        const sources = step.ignoreHidden ? [] : check.blockedSources;
        requiresReanalysis ||= !survivesWithoutHidden && (observations.length > 0 || analyses.length > 0);
        if (brokenDetail) continue;
        if (sources.length) {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "source",
            brokenByIds: sources,
            reason: `Source ${sources.join(", ")} is hidden or unavailable.`,
          };
        } else if (observations.length) {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "observation",
            brokenByIds: observations,
            reason: `Excluded observation ${observations.join(", ")}; dependent empirical analysis requires reanalysis.`,
          };
        } else if (analyses.length) {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "analysis",
            brokenByIds: analyses,
            reason: `Excluded analysis ${analyses.join(", ")}; route requires reanalysis.`,
          };
        }
      }

      if (!brokenDetail) {
        const isCycle = baselineGroundings.get(route.id)?.cycleDetected;
        const { unavailableSources, failedAnchors } = checks.get(route.id)!;
        if (isCycle) {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "cycle",
            brokenByIds: [route.id],
            reason: `Route ${route.id} is an ungrounded cycle without an external grounded leaf.`,
          };
        } else if (unavailableSources.length && !failedAnchors.length) {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "source",
            brokenByIds: unavailableSources,
            reason: `Source ${unavailableSources.join(", ")} is hidden or unavailable.`,
          };
        } else {
          brokenDetail = {
            routeId: route.id,
            brokenByKind: "anchor",
            brokenByIds: failedAnchors.length ? failedAnchors : uniqueSorted(route.requiredAnchorIds),
            reason: failedAnchors.length
              ? `Anchor verification failed or missing for ${failedAnchors.join(", ")}.`
              : `Route ${route.id} lost its grounded leaf path.`,
          };
        }
      }
    }
    evaluations.set(route.id, { route, survives, survivesWithoutHidden, requiresReanalysis, brokenDetail });
  }

  return evaluations;
}

function buildProvenanceGroups(
  snapshot: EvidenceGraphInput,
  index: SnapshotIndex,
  evaluations: Map<string, RouteEvaluation>,
): {
  provenanceGroups: ProvenanceGroup[];
  independentObservationCount: number;
  copiedRouteCount: number;
  duplicateReportRouteIds: string[];
} {
  const membersByRoot = new Map<string, Set<string>>();
  for (const obs of snapshot.observations ?? []) {
    const rootId = getRootObservationId(obs.id, index);
    const set = membersByRoot.get(rootId) ?? new Set<string>();
    set.add(obs.id);
    membersByRoot.set(rootId, set);
  }

  const routesByRoot = new Map<string, Set<string>>();
  const sourcesByRoot = new Map<string, Set<string>>();
  const copiedByRoot = new Map<string, Set<string>>();
  const survivingRoots = new Set<string>();
  const duplicateReportRouteIds: string[] = [];

  for (const route of snapshot.routes ?? []) {
    const ev = evaluations.get(route.id);
    const isCopy =
      route.routeKind === "copied_report" ||
      (typeof route.copiedFromRouteId === "string" && route.copiedFromRouteId.length > 0);
    if (isCopy) {
      duplicateReportRouteIds.push(route.id);
    }

    const effObs = new Set(getEffectiveObservationIds(route.id, index));
    if (ev?.survives) {
      for (const { route: premise } of walkGrounding(route, index, (id, ignoreHidden) => {
        const result = evaluations.get(id);
        return ignoreHidden ? result?.survivesWithoutHidden === true : result?.survives === true;
      })) {
        for (const id of getEffectiveObservationIds(premise.id, index)) effObs.add(id);
      }
    }
    const routeDirectAnchors = getDirectAnchorIds(route, index);
    const routeSources = new Set<string>();
    for (const aId of routeDirectAnchors) {
      const a = index.anchorsById.get(aId);
      if (a) routeSources.add(a.sourceRevisionId);
    }

    for (const obsId of effObs) {
      const rootId = getRootObservationId(obsId, index);
      const rSet = routesByRoot.get(rootId) ?? new Set<string>();
      rSet.add(route.id);
      routesByRoot.set(rootId, rSet);

      const sSet = sourcesByRoot.get(rootId) ?? new Set<string>();
      for (const sId of routeSources) sSet.add(sId);
      sourcesByRoot.set(rootId, sSet);

      if (isCopy) {
        const cSet = copiedByRoot.get(rootId) ?? new Set<string>();
        cSet.add(route.id);
        copiedByRoot.set(rootId, cSet);
      }

      if (ev?.survives) {
        survivingRoots.add(rootId);
      }
    }
  }

  const provenanceGroups: ProvenanceGroup[] = [];
  for (const rootId of uniqueSorted(membersByRoot.keys())) {
    const rootObs = index.observationsById.get(rootId);
    provenanceGroups.push({
      rootObservationId: rootId,
      memberObservationIds: uniqueSorted(membersByRoot.get(rootId) ?? []),
      independenceStatus: rootObs?.independenceStatus ?? "unknown",
      dependentRouteIds: uniqueSorted(routesByRoot.get(rootId) ?? []),
      dependentSourceIds: uniqueSorted(sourcesByRoot.get(rootId) ?? []),
      copiedRouteIds: uniqueSorted(copiedByRoot.get(rootId) ?? []),
      survivingInScenario: survivingRoots.has(rootId),
    });
  }

  const independentObservationCount = provenanceGroups.filter(
    (g) => g.survivingInScenario && g.independenceStatus !== "unknown",
  ).length;

  return {
    provenanceGroups,
    independentObservationCount,
    copiedRouteCount: duplicateReportRouteIds.length,
    duplicateReportRouteIds: uniqueSorted(duplicateReportRouteIds),
  };
}

/**
 * Pure deterministic scenario evaluator with provenance grouping and timing.
 * Never mutates the input snapshot and produces order-independent results.
 */
export function evaluateScenarioDetailed(
  snapshot: EvidenceGraphInput,
  input?: ScenarioInput,
): ScenarioEvaluationResult {
  const start = performance.now();
  const index = buildIndex(snapshot);
  const normalized = validateAndNormalizeScenarioInput(index, input);
  const evaluations = evaluateRoutes(
    snapshot,
    index,
    normalized.hiddenSources,
    normalized.excludedObservations,
    normalized.excludedAnalyses,
  );

  const clauseChanges: ClauseScenarioChange[] = [];
  for (const claim of snapshot.claims ?? []) {
    const claimRoutes = (snapshot.routes ?? []).filter(
      (r) => r.claimId === claim.id,
    );
    const survivingSupportRouteIds: string[] = [];
    const survivingChallengeRouteIds: string[] = [];
    const brokenRoutes: BrokenRouteDetail[] = [];
    let requiresReanalysis = false;

    for (const route of claimRoutes) {
      const ev = evaluations.get(route.id)!;
      if (ev.survives) {
        if (route.side === "support") {
          survivingSupportRouteIds.push(route.id);
        } else {
          survivingChallengeRouteIds.push(route.id);
        }
      } else {
        if (ev.requiresReanalysis) {
          requiresReanalysis = true;
        }
        if (ev.brokenDetail) {
          brokenRoutes.push(ev.brokenDetail);
        }
      }
    }

    const hasSupport = survivingSupportRouteIds.length > 0;
    const hasChallenge = survivingChallengeRouteIds.length > 0;
    const status: ClauseStatus =
      hasSupport && hasChallenge
        ? "disputed"
        : hasSupport
          ? "supported"
          : hasChallenge
            ? "challenged"
            : "unresolved";

    let access: AccessLevel | "none";
    const survivingRoutes = claimRoutes.filter(
      (r) => evaluations.get(r.id)?.survives,
    );
    if (survivingRoutes.length > 0) {
      const survivingAnchorIds: string[] = [];
      for (const r of survivingRoutes) {
        const directIds = getDirectAnchorIds(r, index);
        if (directIds.length > 0) {
          for (const aId of directIds) {
            survivingAnchorIds.push(aId);
          }
        } else {
          for (const leafId of r.grounding.leafAnchorIds ?? []) {
            survivingAnchorIds.push(leafId);
          }
        }
      }
      access = getBestAccessLevel(
        survivingAnchorIds,
        index,
        normalized.hiddenSources,
      );
    } else {
      const allClaimAnchorIds: string[] = [];
      for (const r of claimRoutes) {
        for (const aId of getDirectAnchorIds(r, index)) {
          allClaimAnchorIds.push(aId);
        }
      }
      access = getBestAccessLevel(
        allClaimAnchorIds,
        index,
        normalized.hiddenSources,
      );
    }

    clauseChanges.push({
      claimId: claim.id,
      status,
      requiresReanalysis,
      access,
      survivingSupportRouteIds,
      survivingChallengeRouteIds,
      brokenRoutes,
    });
  }

  const provenance = buildProvenanceGroups(snapshot, index, evaluations);

  const scenario: Scenario = {
    id: normalized.id,
    baselineVersion: snapshot.run.snapshotVersion,
    mode: normalized.mode,
    hiddenSourceIds: normalized.sortedHidden,
    excludedObservationIds: normalized.sortedObs,
    excludedAnalysisIds: normalized.sortedAna,
    clauseChanges,
  };

  const elapsedMs = Math.round((performance.now() - start) * 1000) / 1000;

  return {
    scenario,
    provenanceGroups: provenance.provenanceGroups,
    independentObservationCount: provenance.independentObservationCount,
    copiedRouteCount: provenance.copiedRouteCount,
    elapsedMs,
  };
}

/**
 * Evaluates a scenario against an immutable snapshot and returns the Scenario record.
 */
export function evaluateScenario(
  snapshot: EvidenceGraphInput,
  input?: ScenarioInput,
): Scenario {
  return evaluateScenarioDetailed(snapshot, input).scenario;
}

/**
 * Restores the immutable baseline scenario (empty exclusions).
 */
export function restoreBaseline(snapshot: EvidenceGraphInput): Scenario {
  return evaluateScenario(snapshot, {
    id: "scen:baseline",
    mode: "baseline",
    hiddenSourceIds: [],
    excludedObservationIds: [],
    excludedAnalysisIds: [],
  });
}

/**
 * Computes provenance groups and proves copied/duplicate reports do not create
 * new independent observations.
 */
export function countIndependentOrigins(
  snapshot: EvidenceGraphInput,
  scenario?: ScenarioInput,
): IndependentOriginsSummary {
  const index = buildIndex(snapshot);
  const normalized = validateAndNormalizeScenarioInput(index, scenario);
  const evaluations = evaluateRoutes(
    snapshot,
    index,
    normalized.hiddenSources,
    normalized.excludedObservations,
    normalized.excludedAnalyses,
  );
  const provenance = buildProvenanceGroups(snapshot, index, evaluations);
  return {
    independentObservationCount: provenance.independentObservationCount,
    provenanceGroups: provenance.provenanceGroups,
    duplicateReportRouteIds: provenance.duplicateReportRouteIds,
  };
}

/**
 * Finds all smallest cuts of size at most 2 (singletons, then pairs, returning all
 * smallest ties in stable lexicographical order) for a specified claim side and removal kind.
 */
export function findBoundedCuts(
  snapshot: EvidenceGraphInput,
  request: BoundedCutRequest,
): BoundedCutResult {
  const index = buildIndex(snapshot);

  if (typeof request.claimId !== "string" || !index.claimsById.has(request.claimId)) {
    throw new EngineError(
      "UNKNOWN_ID",
      `Unknown claim ID ${safeIdText(request.claimId)}.`,
    );
  }
  if (request.side !== "support" && request.side !== "challenge") {
    throw new EngineError(
      "INVALID_ARGUMENT",
      `Invalid route side ${safeIdText(request.side)}.`,
    );
  }
  if (
    request.removalKind !== "source" &&
    request.removalKind !== "observation" &&
    request.removalKind !== "analysis"
  ) {
    throw new EngineError(
      "INVALID_ARGUMENT",
      `Invalid removalKind ${safeIdText(request.removalKind)}.`,
    );
  }

  const maxSize = request.maxSize ?? 2;
  if (!Number.isInteger(maxSize) || maxSize < 1 || maxSize > 2) {
    throw new EngineError(
      "INVALID_ARGUMENT",
      "Bounded cuts require maxSize to be 1 or 2.",
    );
  }

  const normalized = validateAndNormalizeScenarioInput(index, request.scenario);
  const baselineOrCurrent = evaluateRoutes(
    snapshot,
    index,
    normalized.hiddenSources,
    normalized.excludedObservations,
    normalized.excludedAnalyses,
  );

  const routesForClaimSide = (snapshot.routes ?? []).filter(
    (r) => r.claimId === request.claimId && r.side === request.side,
  );
  const survivingRoutes = routesForClaimSide.filter(
    (r) => baselineOrCurrent.get(r.id)?.survives,
  );
  const survivingRouteIds = survivingRoutes.map((r) => r.id);

  const isPartialRun =
    snapshot.run.status === "partial" || snapshot.run.gaps.length > 0;
  const coverage: BoundedCutCoverage = {
    evaluatedRoutes: routesForClaimSide.length,
    totalRoutesForClaimSide: routesForClaimSide.length,
    snapshotMode: snapshot.run.mode,
    isPartialRun,
    warning: isPartialRun
      ? "Partial investigation coverage: bounded cut reflects currently inspected routes only."
      : null,
  };

  if (survivingRoutes.length === 0) {
    return {
      claimId: request.claimId,
      side: request.side,
      removalKind: request.removalKind,
      status: "already_unsupported",
      message: "already unsupported on this side",
      smallestSize: null,
      cuts: [],
      survivingRouteIds: [],
      unremovableRouteIds: [],
      graphVersion: snapshot.run.snapshotVersion,
      coverage,
    };
  }

  const evaluateWithRemoval = (cutIds: Iterable<string>) => {
    const nextHidden = new Set(normalized.hiddenSources);
    const nextObs = new Set(normalized.excludedObservations);
    const nextAna = new Set(normalized.excludedAnalyses);
    const removals = request.removalKind === "source"
      ? nextHidden : request.removalKind === "observation" ? nextObs : nextAna;
    for (const id of cutIds) removals.add(id);
    return evaluateRoutes(snapshot, index, nextHidden, nextObs, nextAna);
  };

  // An alternative path can survive even when the route has removable dependencies.
  const allRemovalIds = request.removalKind === "source"
    ? index.sourcesById.keys()
    : request.removalKind === "observation" ? index.observationsById.keys() : index.analysesById.keys();
  const fullRemoval = evaluateWithRemoval(allRemovalIds);
  const unremovableRouteIds = survivingRouteIds.filter((id) => fullRemoval.get(id)?.survives);
  if (unremovableRouteIds.length > 0) {
    return {
      claimId: request.claimId,
      side: request.side,
      removalKind: request.removalKind,
      status: "impossible",
      message: `Survives every allowed ${request.removalKind} removal: ${unremovableRouteIds.join(", ")}.`,
      smallestSize: null,
      cuts: [],
      survivingRouteIds,
      unremovableRouteIds,
      graphVersion: snapshot.run.snapshotVersion,
      coverage,
    };
  }

  // Project each surviving route to candidate dependencies for singleton and pair checks.
  const projections = new Map<string, Set<string>>();
  for (const route of survivingRoutes) {
    const removable = new Set<string>();
    for (const { route: dependency, ignoreHidden } of walkGrounding(route, index, (id, ignoreHidden) => {
      const evaluation = baselineOrCurrent.get(id);
      return ignoreHidden ? evaluation?.survivesWithoutHidden === true : evaluation?.survives === true;
    })) {
      if (ignoreHidden && request.removalKind === "source") continue;
      if (request.removalKind === "source") {
        for (const anchorId of getDirectAnchorIds(dependency, index)) {
          const anchor = index.anchorsById.get(anchorId);
          if (anchor) removable.add(anchor.sourceRevisionId);
        }
      } else if (request.removalKind === "observation") {
        for (const obsId of getEffectiveObservationIds(dependency.id, index)) {
          for (const member of getObservationLineage(obsId, index)) {
            removable.add(member);
          }
        }
      } else {
        for (const anaId of getEffectiveAnalysisIds(dependency.id, index)) {
          removable.add(anaId);
        }
      }
    }

    projections.set(route.id, removable);
  }

  const candidateSet = new Set<string>();
  for (const s of projections.values()) {
    for (const id of s) candidateSet.add(id);
  }
  const candidates = uniqueSorted(candidateSet);

  const breaksAllSurviving = (cutIds: readonly string[]): boolean => {
    // Fast hitting-set precheck
    for (const route of survivingRoutes) {
      const proj = projections.get(route.id)!;
      if (!cutIds.some((id) => proj.has(id))) {
        return false;
      }
    }

    // Confirm against full route evaluation (handles cycles & disjunctive upstream paths)
    const nextEval = evaluateWithRemoval(cutIds);
    return survivingRoutes.every((r) => !nextEval.get(r.id)?.survives);
  };

  // Singletons first in stable lexicographical order
  const singletonCuts: string[][] = [];
  for (const id of candidates) {
    if (breaksAllSurviving([id])) {
      singletonCuts.push([id]);
    }
  }

  if (singletonCuts.length > 0) {
    return {
      claimId: request.claimId,
      side: request.side,
      removalKind: request.removalKind,
      status: "cut_found",
      message: `Found ${singletonCuts.length} smallest cut(s) of size 1.`,
      smallestSize: 1,
      cuts: singletonCuts,
      survivingRouteIds,
      unremovableRouteIds: [],
      graphVersion: snapshot.run.snapshotVersion,
      coverage,
    };
  }

  // Pairs next in stable lexicographical order
  if (maxSize >= 2) {
    const pairCuts: string[][] = [];
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        const pair = [candidates[i], candidates[j]];
        if (breaksAllSurviving(pair)) {
          pairCuts.push(pair);
        }
      }
    }

    if (pairCuts.length > 0) {
      return {
        claimId: request.claimId,
        side: request.side,
        removalKind: request.removalKind,
        status: "cut_found",
        message: `Found ${pairCuts.length} smallest cut(s) of size 2.`,
        smallestSize: 2,
        cuts: pairCuts,
        survivingRouteIds,
        unremovableRouteIds: [],
        graphVersion: snapshot.run.snapshotVersion,
        coverage,
      };
    }
  }

  return {
    claimId: request.claimId,
    side: request.side,
    removalKind: request.removalKind,
    status: "none_within_bound",
    message: "no cut of size at most two found",
    smallestSize: null,
    cuts: [],
    survivingRouteIds,
    unremovableRouteIds: [],
    graphVersion: snapshot.run.snapshotVersion,
    coverage,
  };
}
