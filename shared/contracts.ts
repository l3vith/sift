export * from "./types.ts";
export * from "./digest.ts";
export * from "./engine.ts";
export * from "./validate.ts";

import { computeWorkflowDigest, type DigestiblePlanContent } from "./digest.ts";
import type { InvestigationSnapshot } from "./types.ts";

/**
 * Replace the early T00 fixture's placeholder with its recorded plan digest.
 * Any other legacy plan requires explicit approval of a new revision.
 */
export function migrateLegacySnapshot(
  raw: InvestigationSnapshot,
): InvestigationSnapshot {
  const clone = JSON.parse(JSON.stringify(raw)) as InvestigationSnapshot;
  const digest = computeWorkflowDigest(
    clone.plan as unknown as DigestiblePlanContent,
  );
  const placeholder = "sha256:wf-k218b-rev1";
  const recordedDigest =
    "sha256:49d5de4a531ea19163fa38c08a818a652a7065763d05d09d6a3361642a3b6737";
  if (
    clone.plan.workflowDigest === placeholder &&
    clone.run.mode === "fixture" &&
    clone.run.id === "run:synthetic-k218b-01" &&
    clone.plan.id === "plan:k218b-rev1" &&
    digest === recordedDigest
  ) {
    clone.plan.workflowDigest = digest;
    if (clone.approval?.workflowDigest === placeholder) {
      clone.approval.workflowDigest = digest;
    }
  }
  return clone;
}
