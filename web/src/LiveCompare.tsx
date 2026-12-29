import type { LiveInvestigationController } from "./useLiveInvestigation.ts";
import {
  buildComparisonView,
  type LiveComparisonView,
} from "./liveGraph.ts";
import { ArrowUpRight, Info } from "lucide-react";
import "./live.css";

function rolePlainLabel(role: string): string {
  switch (role) {
    case "support":
      return "Supports";
    case "challenge":
      return "Challenges";
    case "context":
      return "Context";
    case "attribution":
      return "Attribution";
    default:
      return role;
  }
}

function independenceLabel(status: string): string {
  switch (status) {
    case "shared":
      return "Shared underlying observation";
    case "confirmed_independent":
      return "Confirmed independent observation";
    case "unknown":
      return "Independence unknown";
    default:
      return "No observation linked";
  }
}

function scopeMatchLabel(scopeMatch: string): string {
  switch (scopeMatch) {
    case "accepted":
      return "Scope accepted";
    case "provisional":
      return "Provisional scope";
    case "rejected":
      return "Scope rejected";
    default:
      return scopeMatch;
  }
}

export default function LiveCompare({
  live,
  onSelectAnchor,
  compact = false,
}: {
  live: LiveInvestigationController;
  onSelectAnchor?: (anchorId: string) => void;
  compact?: boolean;
}) {
  const snapshot = live.bundle?.snapshot ?? null;
  const view: LiveComparisonView = buildComparisonView(snapshot, {
    comparison: live.bundle?.comparison ?? [],
    unknowns: live.bundle?.unknowns ?? [],
    gaps: live.bundle?.gaps ?? [],
    rejectedAnswerClauses: live.bundle?.rejectedAnswerClauses ?? [],
    cuts: live.bundle?.cuts ?? [],
    independentOrigins: live.bundle?.independentOrigins ?? null,
  });

  const selectedClaim =
    view.claims.find((c) => c.claimId === live.selectedClaimId) ??
    view.claims[0] ??
    null;

  const rows = selectedClaim
    ? [
        ...view.supportRows,
        ...view.challengeRows,
        ...view.contextRows,
        ...view.otherRows,
      ].filter((row) => row.claimId === selectedClaim.claimId)
    : [
        ...view.supportRows,
        ...view.challengeRows,
        ...view.contextRows,
        ...view.otherRows,
      ];

  const supportRows = rows.filter((r) => r.role === "support");
  const challengeRows = rows.filter((r) => r.role === "challenge");
  const contextRows = rows.filter((r) => r.role === "context" || r.role === "attribution");

  const labelById = new Map<string, string>();
  if (snapshot) {
    for (const s of snapshot.sources) labelById.set(s.id, s.title);
    for (const o of snapshot.observations) labelById.set(o.id, o.label);
    for (const a of snapshot.analyses) labelById.set(a.id, a.label);
    for (const c of snapshot.claims) labelById.set(c.id, c.normalizedProposition);
    for (const a of snapshot.anchors) labelById.set(a.id, a.rawExcerpt.slice(0, 80));
  }

  function selectAnchor(anchorId: string) {
    live.selectAnchor(anchorId);
    onSelectAnchor?.(anchorId);
  }

  return (
    <div className={compact ? "liveCompare liveCompare-compact" : "liveCompare"}>
      {!snapshot && (
        <div className="liveNotice" role="status">
          <Info />
          No validated investigation snapshot is attached to this run. Comparison
          tables require the snapshot produced by the live verification stage.
        </div>
      )}

      {selectedClaim && (
        <div className="liveCompareClaimBar" aria-live="polite">
          <div>
            <small>Selected claim</small>
            <strong>{selectedClaim.proposition}</strong>
            <span className="liveMuted">Scope: {selectedClaim.scope}</span>
          </div>
          <div className="liveCompareBadges">
            <span className="liveStatusBadge">{selectedClaim.statusLabel}</span>
            {selectedClaim.requiresReanalysis && (
              <span className="liveStatusBadge liveStatusBadge-warn">Requires reanalysis</span>
            )}
            <span className="liveMuted">
              {selectedClaim.survivingSupportCount} support route(s) ·{" "}
              {selectedClaim.survivingChallengeCount} challenge route(s)
            </span>
          </div>
        </div>
      )}

      {view.claims.length > 1 && (
        <div className="liveClaimTabs" role="group" aria-label="Choose claim to compare">
          {view.claims.map((claim) => (
            <button
              key={claim.claimId}
              type="button"
              aria-pressed={selectedClaim?.claimId === claim.claimId}
              onClick={() => live.selectClaim(claim.claimId)}
            >
              {claim.proposition.slice(0, 48)}
              {claim.proposition.length > 48 ? "…" : ""} · {claim.statusLabel}
            </button>
          ))}
        </div>
      )}

      <section className="liveCompareSection" aria-label="Supporting and challenging interpretations">
        <h3>Supporting and challenging interpretations</h3>
        {!selectedClaim && <p className="liveMuted">No claims are recorded in this snapshot.</p>}
        {selectedClaim && rows.length === 0 && (
          <p className="liveMuted">
            No comparison rows were produced for the selected claim.
          </p>
        )}
        {[
          ["Supports", supportRows],
          ["Challenges", challengeRows],
          ["Context and attribution", contextRows],
        ].map(([heading, list]) => {
          const typed = list as typeof rows;
          if (typed.length === 0) return null;
          return (
            <div key={heading as string} className="liveCompareGroup">
              <h4>{heading as string}</h4>
              <ul className="liveCompareRows">
                {typed.map((row) => (
                  <li key={row.rowId} className="liveCompareRow">
                    <div className="liveCompareRowHead">
                      <strong>{row.sourceTitle}</strong>
                      <span className="liveChip">{rolePlainLabel(row.role)}</span>
                      <span className="liveChip">{scopeMatchLabel(row.scopeMatch)}</span>
                    </div>
                    <p className="liveCompareExcerpt">“{row.verbatimExcerpt}”</p>
                    <p className="liveMuted">
                      {row.locator} · {independenceLabel(row.originStatus)}
                    </p>
                    {row.interpretation && (
                      <p className="liveCompareInterpretation">{row.interpretation}</p>
                    )}
                    {row.dataUsed.length > 0 && (
                      <div className="liveCompareData">
                        <small>Data used</small>
                        <ul>
                          {row.dataUsed.map((data) => (
                            <li key={data.observationId}>
                              {data.label} · {independenceLabel(data.independenceStatus)}
                              {data.reusedFromObservationId
                                ? ` · reuses ${data.reusedFromObservationId}`
                                : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {row.caveats.length > 0 && (
                      <p className="liveMuted">Caveats: {row.caveats.join("; ")}</p>
                    )}
                    <div className="liveCompareActions">
                      <button
                        type="button"
                        onClick={() => selectAnchor(row.anchorId)}
                      >
                        Inspect passage <ArrowUpRight />
                      </button>
                      {row.canonicalUrl && (
                        <a
                          href={row.canonicalUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="liveSourceLink"
                        >
                          Open source <ArrowUpRight />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>

      <section className="liveCompareSection" aria-label="Original reports, analyses and shared observations">
        <h3>Independent and shared observations</h3>
        <p className="liveMuted">
          {view.independentObservationCount !== null
            ? `${view.independentObservationCount} independent origin(s) counted by the deterministic engine.`
            : "No independent-origin summary was recorded for this run."}
        </p>
        {view.observations.length === 0 && (
          <p className="liveMuted">No observations were grounded in verified passages.</p>
        )}
        <ul className="liveObservationList">
          {view.observations.map((obs) => (
            <li
              key={obs.id}
              className={obs.shared ? "liveObservation liveObservation-shared" : "liveObservation"}
            >
              <div className="liveObservationHead">
                <strong>{obs.label}</strong>
                <span
                  className={
                    obs.shared
                      ? "liveChip liveChip-shared"
                      : "liveChip"
                  }
                >
                  {independenceLabel(obs.independenceStatus)}
                </span>
              </div>
              <p className="liveMuted">
                {[obs.instrument, obs.target].filter(Boolean).join(" · ") || "Scope fields not recorded"}
                {obs.reusedFromObservationId
                  ? ` · reuses ${obs.reusedFromObservationId}`
                  : ""}
              </p>
              {obs.routeIds.length > 0 && (
                <p className="liveMuted">
                  Dependent routes: {obs.routeIds.length}
                </p>
              )}
            </li>
          ))}
        </ul>
        {view.sharedGroups.length > 0 && (
          <div className="liveProvenanceGroups">
            <h4>Origin groups</h4>
            <ul>
              {view.sharedGroups.map((group) => (
                <li key={group.rootObservationId}>
                  <strong>{group.rootObservationId}</strong> ·{" "}
                  {independenceLabel(group.independenceStatus)} · members:{" "}
                  {group.memberObservationIds.join(", ")}
                  {group.dependentRouteIds.length > 0
                    ? ` · dependent routes: ${group.dependentRouteIds.length}`
                    : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="liveCompareSection" aria-label="Verified findings and unresolved gaps">
        <h3>Verified findings and unresolved gaps</h3>
        {view.unknowns.length === 0 &&
          view.gaps.length === 0 &&
          view.rejectedClauses.length === 0 &&
          view.cuts.length === 0 && (
            <p className="liveMuted">No unresolved items were recorded for this run.</p>
          )}
        {view.unknowns.length > 0 && (
          <div className="liveGapGroup">
            <h4>Unknowns ({view.unknowns.length})</h4>
            <ul>
              {view.unknowns.map((unknown) => (
                <li key={unknown.id}>
                  <code className="liveCodeBadge">{unknown.kind}</code>{" "}
                  {unknown.description}
                </li>
              ))}
            </ul>
          </div>
        )}
        {view.gaps.length > 0 && (
          <div className="liveGapGroup">
            <h4>Coverage gaps ({view.gaps.length})</h4>
            <ul>
              {view.gaps.map((gap) => (
                <li key={gap.id}>
                  <code className="liveCodeBadge">{gap.kind}</code> {gap.description}
                </li>
              ))}
            </ul>
          </div>
        )}
        {view.rejectedClauses.length > 0 && (
          <div className="liveGapGroup">
            <h4>Withheld clauses ({view.rejectedClauses.length})</h4>
            <ul>
              {view.rejectedClauses.map((clause, index) => (
                <li key={index}>
                  <strong>{clause.text}</strong> — {clause.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {view.cuts.length > 0 && (
          <div className="liveGapGroup">
            <h4>Smallest known removals (deterministic cuts)</h4>
            <ul>
              {view.cuts.map((cut, index) => (
                <li key={`${cut.claimId}-${cut.side}-${cut.removalKind}-${index}`}>
                  <strong>
                    {cut.side} · {cut.removalKind}
                  </strong>{" "}
                  — {cut.message}
                  {cut.cuts.length > 0 && (
                    <>
                      {" "}
                      (
                      {cut.cuts
                        .map((ids) =>
                          ids
                            .map((id) => labelById.get(id) ?? id)
                            .join(" + "),
                        )
                        .join("; ")}
                      )
                    </>
                  )}
                  {cut.coverage.isPartialRun && (
                    <span className="liveMuted"> · partial coverage warning</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
