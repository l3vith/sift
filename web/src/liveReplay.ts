import { validateInvestigationSnapshot } from "../../shared/validate.ts";
import {
  evaluateScenarioDetailed,
  findBoundedCuts,
  type BoundedCutResult,
} from "../../shared/engine.ts";
import {
  LIVE_RECEIPT_VERSION,
  type LiveInvestigationBundle,
  type LiveInvestigationReceipt,
  type LiveValidatedAnswerClause,
} from "../../shared/live.ts";
import type { ClauseScenarioChange, Scenario } from "../../shared/types.ts";

export function buildLiveInvestigationReceipt(
  bundle: LiveInvestigationBundle,
): LiveInvestigationReceipt {
  return {
    receiptVersion: LIVE_RECEIPT_VERSION,
    exportedAt: new Date().toISOString(),
    runId: bundle.runId,
    question: bundle.input?.text ?? bundle.run?.input?.text ?? null,
    plan: bundle.plan,
    snapshot: bundle.snapshot,
    answer: bundle.answer,
    answerClauses: bundle.answerClauses,
    rejectedAnswerClauses: bundle.rejectedAnswerClauses,
    comparison: bundle.comparison,
    unknowns: bundle.unknowns,
    cuts: bundle.cuts,
    gate: bundle.gate,
    t05Gate: bundle.t05Gate,
  };
}

export interface LiveReceiptReplayResult {
  ok: boolean;
  runId: string | null;
  verifiedClauses: number;
  recomputedCuts: number;
  errors: string[];
  summary: string;
}

function normalizeClauseChanges(
  changes: readonly ClauseScenarioChange[],
): string {
  return JSON.stringify(
    [...changes]
      .map((change) => ({
        claimId: change.claimId,
        status: change.status,
        requiresReanalysis: change.requiresReanalysis,
        access: change.access,
        survivingSupportRouteIds: [...change.survivingSupportRouteIds].sort(),
        survivingChallengeRouteIds: [
          ...change.survivingChallengeRouteIds,
        ].sort(),
        brokenRoutes: [...change.brokenRoutes]
          .map((broken) => ({
            routeId: broken.routeId,
            brokenByKind: broken.brokenByKind,
            brokenByIds: [...broken.brokenByIds].sort(),
            reason: broken.reason,
          }))
          .sort((a, b) => a.routeId.localeCompare(b.routeId)),
      }))
      .sort((a, b) => a.claimId.localeCompare(b.claimId)),
  );
}

function normalizeScenario(scenario: Scenario): string {
  return normalizeClauseChanges(scenario.clauseChanges);
}

function pickCutResult(cut: BoundedCutResult) {
  return {
    claimId: cut.claimId,
    side: cut.side,
    removalKind: cut.removalKind,
    status: cut.status,
    smallestSize: cut.smallestSize,
    cuts: cut.cuts,
    survivingRouteIds: [...cut.survivingRouteIds].sort(),
    unremovableRouteIds: [...cut.unremovableRouteIds].sort(),
    graphVersion: cut.graphVersion,
  };
}

/**
 * Offline, deterministic replay of a browser-exported live investigation
 * receipt. Validates the shared snapshot contract, recomputes the baseline
 * scenario and bounded cuts with the shared engine, and checks cited clause
 * references. Makes zero model or network calls and never re-verifies papers.
 */
export function verifyLiveInvestigationReceipt(
  raw: unknown,
): LiveReceiptReplayResult {
  const errors: string[] = [];
  const obj =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  if (!obj) {
    return {
      ok: false,
      runId: null,
      verifiedClauses: 0,
      recomputedCuts: 0,
      errors: ["Receipt must be an object."],
      summary: "Receipt must be an object.",
    };
  }
  if (obj.receiptVersion !== LIVE_RECEIPT_VERSION) {
    errors.push(`Unsupported receiptVersion: ${String(obj.receiptVersion)}.`);
  }
  const runId = typeof obj.runId === "string" ? obj.runId : null;
  let verifiedClauses = 0;
  let recomputedCuts = 0;

  if (!obj.snapshot) {
    errors.push("Receipt contains no investigation snapshot.");
  } else {
    const validation = validateInvestigationSnapshot(obj.snapshot);
    if (!validation.ok) {
      for (const issue of validation.errors.slice(0, 8)) {
        errors.push(`${issue.path}: ${issue.message}`);
      }
    } else {
      const snapshot = validation.value;
      const recomputed = evaluateScenarioDetailed(snapshot, {
        id: "scen:baseline",
        mode: "baseline",
      }).scenario;
      const storedBaseline = snapshot.scenarios.find(
        (s) => s.id === "scen:baseline" || s.mode === "baseline",
      );
      if (!storedBaseline) {
        errors.push("Snapshot has no stored baseline scenario to compare.");
      } else if (normalizeScenario(storedBaseline) !== normalizeScenario(recomputed)) {
        errors.push(
          "Stored baseline scenario does not match deterministic engine replay.",
        );
      }

      const cuts = Array.isArray(obj.cuts)
        ? (obj.cuts as BoundedCutResult[])
        : [];
      for (const cut of cuts) {
        if (
          !cut ||
          typeof cut.claimId !== "string" ||
          (cut.side !== "support" && cut.side !== "challenge") ||
          (cut.removalKind !== "source" &&
            cut.removalKind !== "observation" &&
            cut.removalKind !== "analysis")
        ) {
          errors.push("Receipt contains a malformed cut request record.");
          continue;
        }
        try {
          const replay = findBoundedCuts(snapshot, {
            claimId: cut.claimId,
            side: cut.side,
            removalKind: cut.removalKind,
            maxSize: 2,
          });
          recomputedCuts += 1;
          if (
            JSON.stringify(pickCutResult(cut)) !==
            JSON.stringify(pickCutResult(replay))
          ) {
            errors.push(
              `Cut ${cut.claimId}/${cut.side}/${cut.removalKind} does not match deterministic replay.`,
            );
          }
        } catch (err) {
          errors.push(
            `Cut replay failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const anchorIds = new Set(snapshot.anchors.map((a) => a.id));
      const claimIds = new Set(snapshot.claims.map((c) => c.id));
      const clauses = Array.isArray(obj.answerClauses)
        ? (obj.answerClauses as LiveValidatedAnswerClause[])
        : [];
      for (const clause of clauses) {
        if (typeof clause?.text !== "string" || !clause.text.trim()) {
          errors.push("Answer clause is missing text.");
          continue;
        }
        if (clause.claimId && !claimIds.has(clause.claimId)) {
          errors.push(
            `Answer clause references unknown claim "${clause.claimId}".`,
          );
        }
        for (const anchorId of clause.anchorIds ?? []) {
          if (!anchorIds.has(anchorId)) {
            errors.push(
              `Answer clause references unknown anchor "${anchorId}".`,
            );
          }
        }
        verifiedClauses += 1;
      }
    }
  }

  const ok = errors.length === 0;
  return {
    ok,
    runId,
    verifiedClauses,
    recomputedCuts,
    errors,
    summary: ok
      ? `Validated snapshot, ${verifiedClauses} answer clause(s), and ${recomputedCuts} deterministic cut(s). No model calls were made; scientific claims were not reverified.`
      : `${errors.length} issue(s): ${errors[0]}`,
  };
}
