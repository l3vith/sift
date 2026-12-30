import test from "node:test";
import assert from "node:assert/strict";
import { VALID_SYNTHETIC_SNAPSHOT } from "../../shared/fixtures/index.ts";
import {
  buildLiveGraph,
  buildAnchorOpenUrlWeb,
  buildComparisonView,
  claimStatusLabel,
  computeLiveLayout,
  computeVisibleNodeIds,
  filterLiveGraph,
  formatLiveLocator,
  highlightEvidencePath,
  highlightSharedObservations,
  resolveAnchorInspectorView,
} from "../src/liveGraph.ts";

const snapshot = structuredClone(VALID_SYNTHETIC_SNAPSHOT);

test("source links use the stored PDF page or media interval instead of a stale fragment", () => {
  const source = { canonicalUrl: "https://example.org/paper.pdf#page=12" };
  assert.equal(
    buildAnchorOpenUrlWeb(source, { kind: "pdf", page: 4, printedFolio: "4", box: null }),
    "https://example.org/paper.pdf#page=4",
  );
  assert.equal(
    buildAnchorOpenUrlWeb(source, { kind: "media", startMs: 12000, endMs: 18250 }),
    "https://example.org/paper.pdf#t=12,18.25",
  );
});

test("live graph converts validated snapshot records with explicit relationship labels", () => {
  const model = buildLiveGraph(snapshot);
  assert.equal(model.runId, snapshot.run.id);
  assert.equal(model.nodes.filter((n) => n.kind === "source").length, snapshot.sources.length);
  assert.equal(model.nodes.filter((n) => n.kind === "anchor").length, snapshot.anchors.length);
  assert.equal(model.nodes.filter((n) => n.kind === "observation").length, snapshot.observations.length);
  assert.equal(model.nodes.filter((n) => n.kind === "analysis").length, snapshot.analyses.length);
  assert.equal(model.nodes.filter((n) => n.kind === "claim").length, snapshot.claims.length);
  assert.deepEqual(model.claimIds.length, snapshot.claims.length);

  const allowedLabels = new Set([
    "Supports",
    "Challenges",
    "Reports",
    "Uses",
    "Depends on",
    "Reuses",
    "Cites",
    "Reanalyzes",
    "Mentions",
    "Contextualizes",
  ]);
  const labels = new Set(model.edges.map((e) => e.label));
  for (const edge of model.edges) {
    assert.ok(allowedLabels.has(edge.label), `Unexpected edge label ${edge.label}`);
    assert.ok(model.nodes.some((n) => n.id === edge.source));
    assert.ok(model.nodes.some((n) => n.id === edge.target));
  }
  assert.ok(labels.has("Supports"));
  assert.ok(labels.has("Challenges"));
  assert.ok(labels.has("Reports"));
  assert.ok(labels.has("Reuses"));
  assert.ok(labels.has("Uses"));

  const nodes = new Map(model.nodes.map((n) => [n.id, n]));
  assert.equal(nodes.get("obs:M").shared, true);
  assert.equal(nodes.get("obs:N").shared, false);
  assert.ok(model.sharedObservationIds.includes("obs:M"));

  const layout = computeLiveLayout(model);
  for (const node of model.nodes) {
    assert.ok(layout[node.id]);
    assert.ok(Number.isFinite(layout[node.id].x));
    assert.ok(Number.isFinite(layout[node.id].y));
  }
});

test("live graph defaults to the selected claim and one hop, then expands and collapses without semantic changes", () => {
  const model = buildLiveGraph(snapshot);
  const focusId = model.claimIds[0];
  const focusEdges = model.edges.filter(
    (e) => e.source === focusId || e.target === focusId,
  );
  const immediateNeighbors = new Set(
    focusEdges.map((e) => (e.source === focusId ? e.target : e.source)),
  );
  const defaultVisible = computeVisibleNodeIds(model, { focusId });
  assert.ok(defaultVisible.has(focusId));
  for (const neighbor of immediateNeighbors) {
    assert.ok(defaultVisible.has(neighbor), `Expected immediate neighbor ${neighbor}`);
  }
  assert.ok(
    model.nodes.some((n) => !defaultVisible.has(n.id)),
    "default claim-centered view should collapse distant nodes",
  );

  const anchorInDefault = model.nodes.find(
    (n) => n.kind === "anchor" && defaultVisible.has(n.id) && n.sourceId,
  );
  assert.ok(anchorInDefault);
  assert.equal(defaultVisible.has(anchorInDefault.sourceId), false);

  const beforeStatuses = JSON.stringify(model.baselineByClaim);
  const expanded = computeVisibleNodeIds(model, {
    focusId,
    expandedIds: [anchorInDefault.id],
  });
  assert.ok(expanded.has(anchorInDefault.sourceId));
  assert.ok(expanded.size > defaultVisible.size);

  const collapsed = computeVisibleNodeIds(model, { focusId, expandedIds: [] });
  assert.equal(collapsed.has(anchorInDefault.sourceId), false);
  assert.equal(JSON.stringify(model.baselineByClaim), beforeStatuses);

  const all = computeVisibleNodeIds(model, { focusId, showAll: true });
  assert.equal(all.size, model.nodes.length);
});

test("graph filtering affects visibility only and never mutates verdicts or evidence", () => {
  const model = buildLiveGraph(snapshot);
  const before = JSON.stringify(model);
  const nodeById = new Map(model.nodes.map((n) => [n.id, n]));

  const sources = filterLiveGraph(model, { kind: "source" });
  assert.ok(sources.size > 0);
  assert.ok([...sources].every((id) => nodeById.get(id).kind === "source"));

  const miri = filterLiveGraph(model, { query: "MIRI" });
  assert.ok(miri.size > 0);
  assert.ok([...miri].every((id) => nodeById.has(id)));

  const combined = filterLiveGraph(model, { query: "obs:M", kind: "observation" });
  assert.deepEqual([...combined], ["obs:M"]);

  assert.equal(JSON.stringify(model), before);
  assert.equal(
    JSON.stringify(buildLiveGraph(snapshot).baselineByClaim),
    JSON.stringify(model.baselineByClaim),
  );
});

test("evidence path highlighting follows a selected sentence to its claim, route and source", () => {
  const model = buildLiveGraph(snapshot);
  const focusId = model.claimIds[0];
  const route = snapshot.routes.find((r) => r.claimId === focusId);
  assert.ok(route);
  const anchorId = route.requiredAnchorIds[0];
  const highlight = highlightEvidencePath(model, {
    claimId: focusId,
    clauseAnchorIds: [anchorId],
    clauseRouteIds: [route.id],
  });
  assert.ok(highlight.nodeIds.has(focusId));
  assert.ok(highlight.nodeIds.has(anchorId));
  const anchorNode = model.nodes.find((n) => n.id === anchorId);
  assert.ok(anchorNode?.sourceId);
  assert.ok(highlight.nodeIds.has(anchorNode.sourceId));
  assert.ok(highlight.edgeIds.size > 0);

  const before = JSON.stringify(model);
  highlightEvidencePath(model, { claimId: model.claimIds[1] });
  assert.equal(JSON.stringify(model), before);
});

test("shared observation highlighting includes reuse-linked observations without merging provenance", () => {
  const model = buildLiveGraph(snapshot);
  const shared = highlightSharedObservations(model);
  assert.ok(shared.nodeIds.has("obs:M"));

  const withReuse = structuredClone(snapshot);
  const second = withReuse.observations.find((o) => o.id === "obs:N");
  second.reusedFromObservationId = "obs:M";
  const reuseModel = buildLiveGraph(withReuse);
  const reuseShared = highlightSharedObservations(reuseModel);
  assert.ok(reuseShared.nodeIds.has("obs:M"));
  assert.ok(reuseShared.nodeIds.has("obs:N"));
  assert.ok(
    reuseModel.edges.some(
      (e) =>
        e.source === "obs:N" &&
        e.target === "obs:M" &&
        e.label === "Reuses",
    ),
  );
});

test("source inspector resolves PDF, HTML, media, table and unavailable-source limitations", () => {
  const pdf = resolveAnchorInspectorView(snapshot, "anc:s1-pdf-miri", {
    remote: null,
    contextStatus: "unavailable",
    selectedClaimId: "claim:E",
  });
  assert.ok(pdf);
  assert.equal(pdf.sourceTitle, "Original K2-18 b MIRI study (synthetic fixture)");
  assert.equal(pdf.locatorKind, "pdf");
  assert.equal(pdf.pdf.page, 3);
  assert.equal(pdf.pdf.printedFolio, "3");
  assert.equal(pdf.pdf.folioDistinctFromPage, false);
  assert.ok(pdf.pdf.box);
  assert.equal(pdf.openUrl, "https://arxiv.org/abs/2504.12267#page=3");
  assert.equal(pdf.verified, true);
  assert.ok(
    pdf.limitations.some((l) => l.includes("Stored source context is unavailable")),
  );
  assert.ok(pdf.relatedRoutes.length > 0);

  const withRemote = resolveAnchorInspectorView(snapshot, "anc:s1-pdf-miri", {
    remote: {
      runId: snapshot.run.id,
      anchor: snapshot.anchors.find((a) => a.id === "anc:s1-pdf-miri"),
      source: snapshot.sources.find((s) => s.id === "src:s1"),
      author: "Dr. Ada Lovelace",
      verified: true,
      locatorLabel: "PDF page 3",
      openUrl: "https://arxiv.org/abs/2504.12267#page=12",
      context: { before: "Leading methods context.", after: "Following discussion.", section: "Methods" },
      cues: null,
      table: null,
      limitations: [],
      relatedRouteIds: [],
      relatedLinkIds: [],
    },
    selectedClaimId: "claim:E",
  });
  assert.ok(withRemote);
  assert.equal(withRemote.openUrl, "https://arxiv.org/abs/2504.12267#page=3");
  assert.equal(withRemote.author, "Dr. Ada Lovelace");
  assert.equal(withRemote.context.before, "Leading methods context.");
  assert.equal(withRemote.context.after, "Following discussion.");

  const mismatched = structuredClone(snapshot);
  const reuseAnchor = mismatched.anchors.find((a) => a.id === "anc:s2-pdf-reuse");
  reuseAnchor.locator.printedFolio = "ii";
  const folioView = resolveAnchorInspectorView(mismatched, "anc:s2-pdf-reuse");
  assert.equal(folioView.pdf.folioDistinctFromPage, true);
  assert.match(folioView.locatorLabel, /printed folio ii/);

  const media = resolveAnchorInspectorView(snapshot, "anc:v1-media-quote", {
    remote: {
      runId: snapshot.run.id,
      anchor: snapshot.anchors.find((a) => a.id === "anc:v1-media-quote"),
      source: snapshot.sources.find((s) => s.id === "src:v1"),
      author: null,
      verified: true,
      locatorLabel: "transcript 15:22–15:38.500",
      openUrl: "https://www.youtube.com/watch?v=RhHd_TGIdkE#t=922,938.5",
      context: null,
      cues: {
        previous: "Previous question from the interviewer.",
        matched: ["Speaker described preliminary hints."],
        next: "Next qualification from the speaker.",
      },
      table: null,
      limitations: [],
      relatedRouteIds: [],
      relatedLinkIds: [],
    },
    selectedClaimId: "claim:H",
  });
  assert.ok(media);
  assert.equal(media.media.timestampLabel, "15:22–15:38.500");
  assert.match(media.openUrl, /#t=922,938\.5$/);
  assert.equal(media.cues.previous, "Previous question from the interviewer.");
  assert.equal(media.cues.matched.length, 1);

  const table = resolveAnchorInspectorView(snapshot, "anc:s2-table-niriss");
  assert.ok(table);
  assert.equal(table.locatorKind, "table");
  assert.ok(table.table);
  assert.equal(table.table.rowHeader, "NIRISS and NIRSpec");
  assert.equal(table.table.columnHeader, "Transits");
  assert.ok(table.table.units !== null);
  assert.ok(table.table.footnotes.length > 0);

  const html = resolveAnchorInspectorView(snapshot, "anc:c1-html-copy");
  assert.ok(html);
  assert.equal(html.locatorKind, "html");
  assert.equal(html.html.heading, "Interview summary");
  assert.equal(html.html.startOffset, 120);
  assert.equal(html.verified, false);
  assert.ok(
    html.limitations.some((l) => l.includes('Anchor access is recorded as "indirect"')),
  );
  assert.equal(html.context, null);

  const unavailableSnapshot = structuredClone(snapshot);
  unavailableSnapshot.sources = unavailableSnapshot.sources.map((s) =>
    s.id === "src:s1" ? { ...s, accessStatus: "unavailable" } : s,
  );
  const unavailable = resolveAnchorInspectorView(
    unavailableSnapshot,
    "anc:s1-pdf-miri",
    { remote: null, contextStatus: "unavailable" },
  );
  assert.ok(unavailable);
  assert.equal(unavailable.verified, false);
  assert.equal(unavailable.context, null);
  assert.ok(
    unavailable.limitations.some((l) =>
      l.includes('Source access is recorded as "unavailable"'),
    ),
  );
  assert.equal(formatLiveLocator(unavailableSnapshot.anchors[0].locator), pdf.locatorLabel);
});

test("comparison view partitions roles and uses backend-backed plain-language statuses", () => {
  const view = buildComparisonView(snapshot, {
    comparison: [
      {
        rowId: "cmp:1",
        sourceId: "src:s1",
        sourceTitle: "Original K2-18 b MIRI study (synthetic fixture)",
        canonicalUrl: "https://arxiv.org/abs/2504.12267",
        analysisId: "ana:A1",
        claimId: "claim:E",
        proposition: "MIRI transit observations establish a biological molecular signal on K2-18 b.",
        role: "support",
        anchorId: "anc:s1-pdf-miri",
        locator: "PDF page 3",
        verbatimExcerpt: "Synthetic excerpt",
        dataUsed: [],
        originStatus: "shared",
        interpretation: "Supports the claim.",
        caveats: [],
        scopeMatch: "accepted",
        scopeIssues: [],
      },
      {
        rowId: "cmp:2",
        sourceId: "src:s2",
        sourceTitle: "Joint reanalysis of K2-18 b (synthetic fixture)",
        canonicalUrl: "https://arxiv.org/abs/2505.13407",
        analysisId: "ana:A2",
        claimId: "claim:E",
        proposition: "MIRI transit observations establish a biological molecular signal on K2-18 b.",
        role: "challenge",
        anchorId: "anc:s2-pdf-reuse",
        locator: "PDF page 2",
        verbatimExcerpt: "Synthetic excerpt 2",
        dataUsed: [],
        originStatus: "shared",
        interpretation: "Challenges the claim.",
        caveats: ["Shared observation"],
        scopeMatch: "accepted",
        scopeIssues: [],
      },
    ],
    unknowns: [
      { id: "unk:1", kind: "unresolved_origin", description: "Overlap unknown.", relatedIds: [] },
    ],
    gaps: [],
    rejectedAnswerClauses: [],
    cuts: [],
    independentOrigins: {
      independentObservationCount: 1,
      provenanceGroups: [
        {
          rootObservationId: "obs:M",
          memberObservationIds: ["obs:M"],
          independenceStatus: "shared",
          dependentRouteIds: ["route:E-support"],
          dependentSourceIds: ["src:s1", "src:s2"],
          copiedRouteIds: [],
          survivingInScenario: true,
        },
      ],
      duplicateReportRouteIds: [],
    },
  });
  assert.equal(view.supportRows.length, 1);
  assert.equal(view.challengeRows.length, 1);
  assert.equal(view.claims.length, snapshot.claims.length);
  assert.equal(view.unknowns.length, 1);
  assert.equal(view.observations.find((o) => o.id === "obs:M").shared, true);
  assert.equal(view.observations.find((o) => o.id === "obs:N").shared, false);
  assert.ok(view.claims.every((c) => typeof c.statusLabel === "string"));
  assert.equal(view.independentObservationCount, 1);

  const baseState = {
    claimId: "claim:x",
    requiresReanalysis: false,
    access: "none",
    survivingSupportRouteIds: [],
    survivingChallengeRouteIds: [],
    brokenRouteCount: 0,
    routeCount: 0,
  };
  assert.equal(claimStatusLabel({ ...baseState, status: "unresolved" }), "Insufficient evidence");
  assert.equal(
    claimStatusLabel({ ...baseState, status: "unresolved", routeCount: 1 }),
    "Unresolved",
  );
  assert.equal(claimStatusLabel({ ...baseState, status: "supported", routeCount: 1 }), "Supported");
  assert.equal(claimStatusLabel({ ...baseState, status: "challenged", routeCount: 1 }), "Challenged");
  assert.equal(claimStatusLabel({ ...baseState, status: "disputed", routeCount: 2 }), "Disputed");
});
