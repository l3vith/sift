import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  approveResearchPlan,
  assertBoundInputsMatch,
  extractPlanExecutionBinding,
  PlanApprovalError,
  resolveExecutionLimits,
  resolveProposalLimits,
  validateAndNormalizeRunInput,
} from "./approvalGuard.ts";
import {
  executeResearchRun,
  proposeResearchPlan,
  type ResearchMode,
} from "./research.ts";
import {
  DEFAULT_RUNS_DIR,
  loadRedactedTrace,
  loadRunArtifact,
} from "./runStore.ts";
import type { ResearchPlan, RunInput, RunLimits } from "../../shared/types.ts";

function parseArgs(argv: string[]): { command: string; flags: Map<string, string> } {
  const command = argv[0] ?? "help";
  const flags = new Map<string, string>();
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(key, next);
      i += 1;
    } else {
      flags.set(key, "true");
    }
  }
  return { command, flags };
}

function parseIntFlag(flags: Map<string, string>, name: string): number | undefined {
  const raw = flags.get(name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Flag --${name} must be a positive integer.`);
  }
  return n;
}

function parseLimitFlags(flags: Map<string, string>): Partial<RunLimits> | undefined {
  const mapping: Array<[string, keyof RunLimits]> = [
    ["max-citation-hops", "maxCitationHops"],
    ["max-docs", "maxDocuments"],
    ["max-searches", "maxSearchRequests"],
    ["max-model-calls", "maxModelCalls"],
    ["max-concurrent-fetches", "maxConcurrentFetches"],
    ["deadline-seconds", "deadlineSeconds"],
  ];
  const out: Partial<RunLimits> = {};
  let hasAny = false;
  for (const [flag, key] of mapping) {
    const val = parseIntFlag(flags, flag);
    if (val !== undefined) {
      out[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function printUsage(): void {
  console.log(`Sift T05 research CLI (explicit approval required before live execution)

Commands:
  propose (--question "<claim or question>" | --url "<public http(s) url>") [--out <plan.json>] [limit options]
      Creates a draft plan bound to exact input and allowed budget and prints its workflowDigest.
      Runs zero network/model calls. When --url is supplied, both --url and optional --question may be provided.

  run --plan <plan.json> --approve-digest <sha256:...> [options]
      Verifies exact digest, input binding, and bounded limits, then runs live unseeded retrieval + Codex + T05 verification.
      Options:
        --mode agent|baseline|both     (default: agent; "both" mints separate single-use approvals)
        --max-citation-hops <N>        (default: plan bound, server cap: 4)
        --max-docs <N>                 (default: plan bound, server cap: 16)
        --max-searches <N>             (default: plan bound, server cap: 12)
        --max-model-calls <N>          (default: plan bound, server cap: 24)
        --max-concurrent-fetches <N>   (default: plan bound, server cap: 4)
        --deadline-seconds <N>         (default: plan bound, server cap: 300)
        --data-dir <path>              (default: ../.local/runs)

  compare --run-id <run:...> [--data-dir <path>]
      Prints the side-by-side anchored comparison, origin matches, unknowns, and bounded cuts.

  trace --run-id <run:...> [--data-dir <path>]
      Prints a saved redacted trace record (no untrusted prose or secrets).
`);
}

interface PlanFilePayload {
  input: RunInput;
  plan: ResearchPlan;
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return;
  }

  if (command === "propose") {
    const question = flags.get("question")?.trim();
    const url = flags.get("url")?.trim();
    if (!question && !url) {
      throw new Error('Missing required flag: --question "<claim or question>" or --url "<public http(s) url>"');
    }
    if (url) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        throw new Error(`Invalid --url value: "${url}"`);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error("--url must use http:// or https:// scheme.");
      }
    }
    const input: RunInput = url
      ? { kind: "url", text: question || url, sourceUrl: url }
      : { kind: "claim", text: question! };
    const proposedLimits = resolveProposalLimits(parseLimitFlags(flags));
    const plan = proposeResearchPlan(input, { limits: proposedLimits });
    const payload: PlanFilePayload = { input, plan };
    const outPath = flags.get("out");
    if (outPath) {
      const abs = resolve(outPath);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, JSON.stringify(payload, null, 2), "utf8");
      console.log(
        JSON.stringify(
          {
            ok: true,
            status: "awaiting_approval",
            planPath: abs,
            planId: plan.id,
            planRevision: plan.revision,
            workflowDigest: plan.workflowDigest,
            limits: proposedLimits,
            clauses: plan.clauses,
            unresolvedTerms: plan.unresolvedTerms,
            nextCommand: `node --experimental-strip-types src/cli.ts run --plan "${abs}" --approve-digest "${plan.workflowDigest}" --mode agent`,
          },
          null,
          2,
        ),
      );
      return;
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (command === "run") {
    const planPath = flags.get("plan");
    const approveDigest = flags.get("approve-digest")?.trim();
    if (flags.has("question") || flags.has("url")) {
      throw new PlanApprovalError(
        "INPUT_MISMATCH",
        "Execution blocked: --question/--url cannot be overridden at run time; propose a new plan and approve its digest.",
      );
    }
    if (!planPath) {
      throw new Error(
        "Execution blocked: --plan <plan.json> is required. Run `propose` first to review the plan.",
      );
    }
    if (!approveDigest) {
      throw new Error(
        "Execution blocked: explicit --approve-digest <sha256:...> is required before any tool/model calls.",
      );
    }

    const raw = await readFile(resolve(planPath), "utf8");
    const parsed = JSON.parse(raw) as PlanFilePayload;
    if (!parsed?.plan || !parsed?.input?.text) {
      throw new Error("Invalid plan file: expected { input, plan } JSON.");
    }

    if (approveDigest !== parsed.plan.workflowDigest) {
      throw new PlanApprovalError(
        "APPROVAL_STALE",
        `Supplied --approve-digest (${approveDigest}) does not match plan workflowDigest (${parsed.plan.workflowDigest}).`,
      );
    }

    // Verify plan digest, exact input binding, and bounded limits before minting any approval.
    const binding = extractPlanExecutionBinding(parsed.plan);
    const normalizedInput = validateAndNormalizeRunInput(parsed.input);
    assertBoundInputsMatch(binding.input, normalizedInput, "Plan file input");

    const modeFlag = (flags.get("mode") ?? "agent").toLowerCase();
    if (!["agent", "baseline", "both"].includes(modeFlag)) {
      throw new Error("--mode must be one of: agent, baseline, both.");
    }
    const modes: ResearchMode[] =
      modeFlag === "both" ? ["baseline", "agent"] : [modeFlag as ResearchMode];

    const limits = resolveExecutionLimits(binding.maxLimits, parseLimitFlags(flags));
    const dataDir = flags.get("data-dir") ?? DEFAULT_RUNS_DIR;

    const controller = new AbortController();
    const onSigint = () => {
      controller.abort(new Error("SIGINT"));
    };
    process.once("SIGINT", onSigint);

    try {
      const summaries = [];
      let parentRunId: string | null = null;
      for (const mode of modes) {
        // Each executed mode (including baseline+agent paired runs) gets its own single-use approval.
        const approval = approveResearchPlan(parsed.plan, {
          decidedBy: "cli-user",
          note:
            modes.length === 2
              ? `Approved ${mode} run of paired baseline+agent execution via explicit --approve-digest CLI flag.`
              : "Approved via explicit --approve-digest CLI flag.",
        });
        const result = await executeResearchRun({
          plan: parsed.plan,
          approval,
          input: parsed.input,
          mode,
          parentRunId,
          limits,
          signal: controller.signal,
          dataDir,
          persist: true,
        });
        if (!parentRunId) parentRunId = result.run.id;
        summaries.push({
          runId: result.run.id,
          mode: result.mode,
          status: result.run.status,
          traceId: result.telemetry.traceId,
          telemetryStatus: result.telemetry.status,
          gate: result.gate,
          ...(result.t05Gate ? { t05Gate: result.t05Gate } : {}),
          scores: result.scores,
          answer: result.answer,
          verifiedCitationCount: result.verifiedCitations.length,
          rejectedCitationCount: result.rejectedCitations.length,
          ...(result.snapshot
            ? {
                graph: {
                  valid: true,
                  claimCount: result.snapshot.claims.length,
                  observationCount: result.snapshot.observations.length,
                  independentObservationCount:
                    result.independentOrigins?.independentObservationCount ?? 0,
                  analysisCount: result.snapshot.analyses.length,
                  routeCount: result.snapshot.routes.length,
                },
              }
            : result.snapshotValidation && !result.snapshotValidation.ok
              ? {
                  graph: {
                    valid: false,
                    errorCount: result.snapshotValidation.errors.length,
                  },
                }
              : {}),
          ...(result.comparison ? { comparison: result.comparison } : {}),
          ...(result.originMatches ? { originMatches: result.originMatches } : {}),
          ...(result.answerClauses ? { answerClauses: result.answerClauses } : {}),
          ...(result.rejectedAnswerClauses ? { rejectedAnswerClauses: result.rejectedAnswerClauses } : {}),
          ...(result.unknowns ? { unknowns: result.unknowns } : {}),
          ...(result.cuts ? { cuts: result.cuts } : {}),
          gaps: result.gaps,
          savedPaths: result.savedPaths,
        });
      }
      console.log(JSON.stringify(modes.length === 1 ? summaries[0] : { runs: summaries }, null, 2));
    } finally {
      process.removeListener("SIGINT", onSigint);
    }
    return;
  }

  if (command === "compare") {
    const runId = flags.get("run-id")?.trim();
    if (!runId) throw new Error("Missing required flag: --run-id <run:...>");
    const dataDir = flags.get("data-dir") ?? DEFAULT_RUNS_DIR;
    const saved = await loadRunArtifact<Record<string, unknown>>(dataDir, runId);
    if (!saved) {
      throw new Error(`No saved run.json found for runId "${runId}" in ${dataDir}.`);
    }
    console.log(
      JSON.stringify(
        {
          runId,
          mode: saved.mode,
          t05Gate: saved.t05Gate ?? null,
          snapshotValid: saved.snapshotValid ?? null,
          answer: saved.answer ?? null,
          answerClauses: saved.answerClauses ?? [],
          rejectedAnswerClauses: saved.rejectedAnswerClauses ?? [],
          comparison: saved.comparison ?? [],
          originMatches: saved.originMatches ?? [],
          independentOrigins: saved.independentOrigins ?? null,
          cuts: saved.cuts ?? [],
          unknowns: saved.unknowns ?? [],
          gaps: saved.gaps ?? [],
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "trace") {
    const runId = flags.get("run-id")?.trim();
    if (!runId) throw new Error("Missing required flag: --run-id <run:...>");
    const dataDir = flags.get("data-dir") ?? DEFAULT_RUNS_DIR;
    const trace = await loadRedactedTrace(dataDir, runId);
    if (!trace) {
      throw new Error(`No redacted trace found for runId "${runId}" in ${dataDir}.`);
    }
    console.log(JSON.stringify(trace, null, 2));
    return;
  }

  printUsage();
  throw new Error(`Unknown command: ${command}`);
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof PlanApprovalError ? { code: err.code } : {}),
    }),
  );
  process.exitCode = 1;
});
