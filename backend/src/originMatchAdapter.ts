import type { Anchor } from "../../shared/types.ts";

/**
 * Exact contract exported by the concurrently owned `./originMatch.ts` module.
 * All optional fields must come from grounded, replay-verified methods anchors.
 */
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

export interface OriginMatchResult {
  status: "shared" | "distinct" | "unknown";
  anchorIds: string[];
  reason: string;
}

export type OriginMatcherFn = (
  left: ObservationProposal,
  right: ObservationProposal,
  anchors: readonly Anchor[],
) => OriginMatchResult;

/**
 * Loads the concurrently owned `./originMatch.ts` (or compiled `./originMatch.js`)
 * when no test matcher is injected. Never stubs a fake `shared` or `distinct`
 * result: fails closed to `unknown` when the module is absent or throws.
 */
export async function loadOriginMatcher(
  injected?: OriginMatcherFn,
): Promise<{ matcher: OriginMatcherFn; available: boolean }> {
  if (typeof injected === "function") {
    return { matcher: injected, available: true };
  }

  try {
    const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
    const modUrl = new URL(`./originMatch${ext}`, import.meta.url).href;
    const mod = (await import(modUrl)) as {
      matchOrigins?: OriginMatcherFn;
    };
    if (typeof mod.matchOrigins === "function") {
      return { matcher: mod.matchOrigins, available: true };
    }
  } catch {
    // Module absent or failed to load; fail closed below.
  }

  return {
    available: false,
    matcher: () => ({
      status: "unknown",
      anchorIds: [],
      reason: "origin_matcher_unavailable",
    }),
  };
}
