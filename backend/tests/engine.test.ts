import test from "node:test";
import assert from "node:assert/strict";
import {
  countIndependentOrigins, evaluateScenario, evaluateScenarioDetailed,
  findBoundedCuts, restoreBaseline,
  type CutRemovalKind, type ScenarioInput,
} from "../src/engine.ts";
import { SECOND_SYNTHETIC_SNAPSHOT as alternate, VALID_SYNTHETIC_SNAPSHOT as primary } from "../../shared/fixtures/index.ts";
import type { EvidenceRoute, InvestigationSnapshot, RouteSide } from "../../shared/types.ts";
import { validateInvestigationSnapshot } from "../src/contracts.ts";

const kinds = {
  source: ["sources", "hiddenSourceIds"],
  observation: ["observations", "excludedObservationIds"],
  analysis: ["analyses", "excludedAnalysisIds"],
} as const;
const removalKinds = Object.keys(kinds) as CutRemovalKind[];
const sides = ["support", "challenge"] as const;

function snapshotWithUnremovableAlternative(): InvestigationSnapshot {
  const snapshot = structuredClone(primary);
  const grounded = snapshot.routes.find(({ id }) => id === "route:cycle-grounded")!;
  const peer = snapshot.routes.find(({ id }) => id === "route:cycle-grounded-peer")!;
  const direct: EvidenceRoute = {
    ...grounded,
    id: "route:alternate-grounded-leaf",
    requiredObservationIds: [],
    requiredAnalysisIds: [],
    upstreamRouteIds: [],
  };
  snapshot.routes.push(direct);
  peer.upstreamRouteIds!.push(direct.id);
  snapshot.scenarios = snapshot.scenarios.map((scenario) => evaluateScenario(snapshot, scenario));
  return snapshot;
}

function exhaustiveCuts(
  snapshot: InvestigationSnapshot, claimId: string, side: RouteSide,
  kind: CutRemovalKind, scenario: ScenarioInput = {},
) {
  const [collection, field] = kinds[kind];
  const survivalKey = side === "support" ? "survivingSupportRouteIds" : "survivingChallengeRouteIds";
  const survivors = (additional: string[]) => evaluateScenario(snapshot, {
    ...scenario,
    [field]: [...(scenario[field] ?? []), ...additional],
  }).clauseChanges.find((change) => change.claimId === claimId)![survivalKey];

  if (survivors([]).length === 0) return { status: "already_unsupported", cuts: [] };
  const ids = snapshot[collection].map(({ id }) => id).sort();
  const singles = ids.map((id) => [id]).filter((cut) => survivors(cut).length === 0);
  if (singles.length) return { status: "cut_found", cuts: singles };
  const pairs = ids.flatMap((id, index) => ids.slice(index + 1).map((other) => [id, other]));
  const cuts = pairs.filter((cut) => survivors(cut).length === 0);
  if (cuts.length) return { status: "cut_found", cuts };
  return {
    status: survivors(ids).length ? "impossible" : "none_within_bound",
    cuts: [],
  };
}

test("bounded cuts match exhaustive enumeration across all fixtures, sides and kinds", (t) => {
  let comparisons = 0;
  const start = performance.now();
  for (const snapshot of [primary, alternate, snapshotWithUnremovableAlternative()]) {
    for (const scenario of [undefined, ...snapshot.scenarios]) {
      for (const { id: claimId } of snapshot.claims) {
        for (const side of sides) {
          for (const removalKind of removalKinds) {
            const actual = findBoundedCuts(snapshot, { claimId, side, removalKind, scenario });
            const expected = exhaustiveCuts(snapshot, claimId, side, removalKind, scenario);
            assert.deepEqual(
              { status: actual.status, cuts: actual.cuts }, expected,
              [snapshot.run.id, scenario?.id, claimId, side, removalKind].join(" "),
            );
            comparisons++;
          }
        }
      }
    }
  }
  assert.equal(comparisons, 300);
  t.diagnostic(`${comparisons} comparisons in ${(performance.now() - start).toFixed(1)} ms`);
});

test("one surviving alternative makes the entire route unremovable for that kind", () => {
  const snapshot = snapshotWithUnremovableAlternative();
  const validated = validateInvestigationSnapshot(snapshot);
  assert.ok(validated.ok, validated.ok ? undefined : JSON.stringify(validated.errors));

  const request = { claimId: "claim:C_grounded_peer", side: "support" } as const;
  for (const removalKind of ["observation", "analysis"] as const) {
    const [collection, field] = kinds[removalKind];
    const scenario = evaluateScenario(snapshot, { [field]: snapshot[collection].map(({ id }) => id) });
    const peer = scenario.clauseChanges.find(({ claimId }) => claimId === request.claimId)!;
    assert.equal(peer.status, "supported");

    const cut = findBoundedCuts(snapshot, { ...request, removalKind });
    assert.equal(cut.status, "impossible");
    assert.deepEqual(cut.cuts, []);
    assert.deepEqual(cut.unremovableRouteIds, ["route:cycle-grounded-peer"]);
  }
  const sources = findBoundedCuts(snapshot, { ...request, removalKind: "source" });
  assert.equal(sources.status, "cut_found");
  assert.deepEqual(sources.cuts, [["src:s1"]]);
});

test("PLAN section 5 verdicts and reasons follow report and observation exclusions", () => {
  const cases = [
    { input: {}, statuses: ["disputed", "supported", "supported"], repairs: false },
    { input: { hiddenSourceIds: ["src:s1"] }, statuses: ["challenged", "supported", "supported"], repairs: false, kind: "source", broken: 1 },
    { input: { excludedObservationIds: ["obs:M"] }, statuses: ["unresolved", "supported", "supported"], repairs: true, kind: "observation", broken: 2 },
    { input: { excludedObservationIds: ["obs:N"] }, statuses: ["supported", "supported", "unresolved"], repairs: true, kind: "observation", broken: 1 },
  ];
  for (const { input, statuses, repairs, kind, broken } of cases) {
    const { clauseChanges } = evaluateScenario(primary, input);
    const rows = ["E", "H", "J"].map((id) => clauseChanges.find((change) => change.claimId === "claim:" + id)!);
    assert.deepEqual(rows.map((row) => row.status), statuses);
    assert.equal(rows[0].requiresReanalysis, repairs);
    assert.equal(rows[0].brokenRoutes.length, broken ?? 0);
    for (const route of rows[0].brokenRoutes) {
      assert.equal(route.brokenByKind, kind);
      const brokenIds = input.hiddenSourceIds ?? input.excludedObservationIds;
      assert.deepEqual(route.brokenByIds, brokenIds);
      assert.ok(route.reason.includes(brokenIds![0]));
    }
  }
});

test("grounded cycles lose support with their upstream leaf, ungrounded cycles never count", () => {
  for (const [kind, id] of [["source", "src:s1"], ["observation", "obs:M"], ["analysis", "ana:A1"]] as const) {
    const cut = findBoundedCuts(primary, { claimId: "claim:C_grounded_peer", side: "support", removalKind: kind });
    assert.deepEqual(cut.cuts, [[id]]);
  }
  const cycle = restoreBaseline(primary).clauseChanges.find((change) => change.claimId === "claim:C_ungrounded")!;
  assert.equal(cycle.status, "unresolved");
  assert.equal(cycle.brokenRoutes[0].brokenByKind, "cycle");
  assert.deepEqual(cycle.survivingSupportRouteIds, []);
});

test("upstream exclusions explain the lost grounded cycle and require reanalysis", () => {
  for (const [kind, id] of [["observation", "obs:M"], ["analysis", "ana:A1"]] as const) {
    const scenario = evaluateScenario(primary, { [kinds[kind][1]]: [id] });
    const peer = scenario.clauseChanges.find((row) => row.claimId === "claim:C_grounded_peer")!;
    assert.equal(peer.status, "unresolved");
    assert.equal(peer.requiresReanalysis, true);
    assert.equal(peer.brokenRoutes[0].brokenByKind, kind);
    assert.deepEqual(peer.brokenRoutes[0].brokenByIds, [id]);
    assert.match(peer.brokenRoutes[0].reason, /requires reanalysis/);
  }
});

test("a copied upstream route inherits data and analysis cuts independently of report access", () => {
  const snapshot = structuredClone(primary);
  const peer = snapshot.routes.find((route) => route.id === "route:cycle-grounded-peer")!;
  const report = snapshot.routes.find((route) => route.id === "route:H-copied")!;
  const copy: EvidenceRoute = {
    ...peer,
    id: "route:peer-copy",
    routeKind: "copied_report",
    copiedFromRouteId: peer.id,
    upstreamRouteIds: [],
    requiredLinkIds: [],
    requiredAnchorIds: report.requiredAnchorIds,
  };
  snapshot.routes.push(copy);
  snapshot.scenarios = snapshot.scenarios.map((scenario) => evaluateScenario(snapshot, scenario));
  const validated = validateInvestigationSnapshot(snapshot);
  assert.ok(validated.ok, validated.ok ? undefined : JSON.stringify(validated.errors));

  const claim = (scenario: ScenarioInput) => evaluateScenario(snapshot, scenario)
    .clauseChanges.find((row) => row.claimId === peer.claimId)!;
  const hidden = { hiddenSourceIds: ["src:s1"] };
  assert.deepEqual(claim(hidden).survivingSupportRouteIds, [copy.id]);
  const survivingMiri = countIndependentOrigins(snapshot, hidden).provenanceGroups
    .find((group) => group.rootObservationId === "obs:M")!;
  assert.deepEqual(survivingMiri.copiedRouteIds, [copy.id]);
  assert.equal(survivingMiri.survivingInScenario, true);
  for (const [kind, id] of [["observation", "obs:M"], ["analysis", "ana:A1"]] as const) {
    const input = { ...hidden, [kinds[kind][1]]: [id] };
    assert.equal(claim(input).status, "unresolved");
    assert.equal(claim(input).requiresReanalysis, true);
    const brokenCopy = claim(input).brokenRoutes.find((route) => route.routeId === copy.id)!;
    assert.equal(brokenCopy.brokenByKind, kind);
    assert.deepEqual(brokenCopy.brokenByIds, [id]);
    for (const scenario of [undefined, hidden]) {
      const request = { claimId: peer.claimId, side: "support", removalKind: kind, scenario } as const;
      assert.deepEqual(findBoundedCuts(snapshot, request).cuts, [[id]]);
      assert.deepEqual(exhaustiveCuts(snapshot, peer.claimId, "support", kind, scenario).cuts, [[id]]);
    }
  }
});

test("copy preserves access across hiding its parent, but adds no independent origin", () => {
  const hidden = evaluateScenario(alternate, { hiddenSourceIds: ["src:s1"] });
  const excluded = evaluateScenario(alternate, { excludedObservationIds: ["obs:M"] });
  const support = (scenario: typeof hidden) => scenario.clauseChanges.find((change) => change.claimId === "claim:E")!.survivingSupportRouteIds;
  assert.ok(support(hidden).includes("route:E-support-copied"));
  assert.deepEqual(support(excluded), ["route:E-support-independent"]);
  assert.equal(excluded.clauseChanges.find((change) => change.claimId === "claim:H")!.status, "supported");

  const origins = countIndependentOrigins(alternate);
  const miri = origins.provenanceGroups.find((group) => group.rootObservationId === "obs:M")!;
  assert.ok(miri.copiedRouteIds.includes("route:E-support-copied"));
  assert.deepEqual(miri.memberObservationIds, ["obs:M"]);
  assert.equal(origins.independentObservationCount, 2);
  assert.equal(countIndependentOrigins(alternate, { hiddenSourceIds: ["src:c2"] }).independentObservationCount, 2);
  assert.equal(countIndependentOrigins(alternate, { excludedObservationIds: ["obs:M"] }).independentObservationCount, 1);
});

test("cut ties are stable and empty, impossible and above-bound sides are distinct", () => {
  const support = { claimId: "claim:E", side: "support" } as const;
  const source = { ...support, removalKind: "source" } as const;
  const tied = structuredClone(primary);
  const original = tied.routes.find((route) => route.id === "route:E-support")!;
  const secondAnchor = tied.anchors.find((anchor) => anchor.sourceRevisionId === "src:s2")!;
  original.requiredAnchorIds.push(secondAnchor.id);
  assert.deepEqual(findBoundedCuts(tied, source).cuts, [["src:s1"], ["src:s2"]]);
  tied.sources.reverse();
  tied.anchors.reverse();
  assert.deepEqual(findBoundedCuts(tied, source).cuts, [["src:s1"], ["src:s2"]]);

  assert.equal(findBoundedCuts(primary, { claimId: "claim:H", side: "challenge", removalKind: "source" }).status, "already_unsupported");
  assert.equal(findBoundedCuts(primary, { claimId: "claim:H", side: "support", removalKind: "observation" }).status, "impossible");
  assert.equal(findBoundedCuts(alternate, source).status, "none_within_bound");
  assert.deepEqual(findBoundedCuts(alternate, { ...support, removalKind: "observation" }).cuts, [["obs:M", "obs:N_indep"]]);
  assert.equal(findBoundedCuts(alternate, { ...support, removalKind: "observation", maxSize: 1 }).status, "none_within_bound");
});

test("scenarios reject unknown inputs and preserve the immutable baseline across exclusion order", () => {
  for (const snapshot of [primary, alternate]) {
    const before = structuredClone(snapshot);
    const baseline = restoreBaseline(snapshot);
    const ids = snapshot.sources.slice(0, 2).map(({ id }) => id);
    const observation = snapshot.observations[0].id;
    assert.deepEqual(
      evaluateScenario(snapshot, { hiddenSourceIds: ids, excludedObservationIds: [observation] }),
      evaluateScenario(snapshot, { excludedObservationIds: [observation, observation], hiddenSourceIds: [...ids].reverse() }),
    );
    assert.deepEqual(restoreBaseline(snapshot), baseline);
    assert.deepEqual(snapshot, before);
    assert.ok(evaluateScenarioDetailed(snapshot).elapsedMs >= 0);
    for (const [, field] of Object.values(kinds)) {
      assert.throws(() => evaluateScenario(snapshot, { [field]: ["unknown"] }), { code: "UNKNOWN_ID" });
    }
    assert.throws(() => findBoundedCuts(snapshot, { claimId: "unknown", side: "support", removalKind: "source" }), { code: "UNKNOWN_ID" });
  }
});
