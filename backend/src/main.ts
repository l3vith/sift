import { pilot } from "./pilot.ts";
import {
  defaultOpenUiStreamRunner,
  OpenUiError,
  parseAndValidateOpenUiRequest,
  type OpenUiStreamRunner,
} from "./openui.ts";
import {
  defaultHttpApprovalRegistry,
  PlanApprovalError,
  resolveProposalLimits,
  type HttpApprovalRegistry,
} from "./approvalGuard.ts";
import {
  executeResearchRun,
  proposeResearchPlan,
  type ResearchMode,
} from "./research.ts";
import { DEFAULT_RUNS_DIR, loadRedactedTrace } from "./runStore.ts";
import type { PlanApproval, ResearchPlan, RunInput, RunLimits } from "../../shared/types.ts";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  parseAndValidateSnapshot,
} from "./contracts.ts";

const MAX_BODY_BYTES = 1024 * 1024;

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBoundedBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers?.["content-length"];
    if (typeof contentLengthHeader === "string") {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        fail(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("aborted", () => {
      fail(new Error("REQUEST_ABORTED"));
    });
    req.on("error", (err) => {
      fail(err instanceof Error ? err : new Error("REQUEST_ERROR"));
    });
  });
}

function isLoopbackRequest(req: IncomingMessage): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    req.socket.remoteAddress ?? "",
  );
}

function isLocalPilotRequest(req: IncomingMessage): boolean {
  return (
    ["http://localhost:1420", "http://127.0.0.1:1420"].includes(
      req.headers.origin ?? "",
    ) &&
    req.headers["content-type"] === "application/json" &&
    isLoopbackRequest(req)
  );
}

const ALLOWED_LOCAL_RUN_ORIGINS = new Set([
  "http://localhost:1420",
  "http://127.0.0.1:1420",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function isJsonContentType(req: IncomingMessage): boolean {
  const raw = req.headers["content-type"];
  if (typeof raw !== "string") return false;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function checkLocalRunRequest(
  req: IncomingMessage,
  options: { requireJson: boolean },
): { ok: true } | { ok: false; status: number; error: string } {
  if (!isLoopbackRequest(req)) {
    return { ok: false, status: 403, error: "Loopback requests only." };
  }
  const secFetchSite = req.headers["sec-fetch-site"];
  if (
    typeof secFetchSite === "string" &&
    secFetchSite.toLowerCase() === "cross-site"
  ) {
    return { ok: false, status: 403, error: "Cross-site requests blocked." };
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== "string" || !ALLOWED_LOCAL_RUN_ORIGINS.has(origin)) {
      return { ok: false, status: 403, error: "Disallowed Origin header." };
    }
  }
  if (options.requireJson && !isJsonContentType(req)) {
    return {
      ok: false,
      status: 415,
      error: "Content-Type must be application/json.",
    };
  }
  return { ok: true };
}

function approvalErrorStatus(err: PlanApprovalError): number {
  if (err.code === "LIMIT_INVALID" || err.code === "LIMIT_EXCEEDED") {
    return 400;
  }
  return 409;
}

export interface BackendServerOptions {
  openUiRunner?: OpenUiStreamRunner;
  approvalRegistry?: HttpApprovalRegistry;
  executeRun?: typeof executeResearchRun;
}

/**
 * Backend HTTP request handler exposing health, contract checks, local Codex pilot,
 * OpenUI streaming generation, and approved-plan T04 research routes.
 */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: BackendServerOptions = {},
): Promise<void> {
  try {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";

    if (method === "POST" && url === "/api/pilot") {
      if (!isLocalPilotRequest(req)) {
        writeJson(res, 403, { error: "Local chat only" });
        return;
      }
      try {
        writeJson(res, 200, await pilot(await readBoundedBody(req)));
      } catch {
        writeJson(res, 503, { error: "Codex unavailable or invalid request" });
      }
      return;
    }

    if (method === "POST" && url === "/api/pilot/openui") {
      if (!isLocalPilotRequest(req)) {
        writeJson(res, 403, { error: "Local chat only" });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBoundedBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          writeJson(res, 413, { error: "Request body too large" });
          return;
        }
        writeJson(res, 400, { error: "Invalid request" });
        return;
      }

      let parsed;
      try {
        parsed = parseAndValidateOpenUiRequest(rawBody);
      } catch {
        writeJson(res, 400, { error: "Invalid request" });
        return;
      }

      const runner = options.openUiRunner ?? defaultOpenUiStreamRunner;
      const controller = new AbortController();
      const onDisconnect = () => {
        if (!res.writableEnded) {
          controller.abort();
        }
      };
      req.once("aborted", onDisconnect);
      res.once("close", onDisconnect);

      let headersSent = false;
      try {
        await runner.stream(parsed, {
          signal: controller.signal,
          onDelta: (delta) => {
            if (!delta || res.destroyed || res.writableEnded) return;
            if (!headersSent) {
              res.writeHead(200, {
                "content-type": "text/plain; charset=utf-8",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
              });
              res.flushHeaders();
              headersSent = true;
            }
            res.write(delta, "utf8");
          },
        });
        if (headersSent && !res.writableEnded && !res.destroyed) {
          res.end();
        } else if (!headersSent && !res.writableEnded && !res.destroyed) {
          writeJson(res, 503, { error: "OpenUI stream unavailable" });
        }
      } catch (err) {
        if (headersSent) {
          if (!res.writableEnded && !res.destroyed) {
            res.destroy();
          }
        } else if (!controller.signal.aborted && !res.destroyed && !res.writableEnded) {
          if (err instanceof OpenUiError) {
            writeJson(res, err.statusCode, { error: err.publicMessage });
          } else {
            writeJson(res, 503, { error: "OpenUI stream unavailable" });
          }
        }
      } finally {
        req.off("aborted", onDisconnect);
        res.off("close", onDisconnect);
      }
      return;
    }

    if (method === "POST" && url === "/runs/propose") {
      const access = checkLocalRunRequest(req, { requireJson: true });
      if (!access.ok) {
        writeJson(res, access.status, { ok: false, error: access.error });
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(await readBoundedBody(req)) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const text = typeof parsed.question === "string" ? parsed.question.trim() : "";
      const rawUrl = typeof parsed.url === "string" ? parsed.url.trim() : "";
      if (!text && !rawUrl) {
        writeJson(res, 400, {
          ok: false,
          error: "question or url must be provided.",
        });
        return;
      }
      if (text.length > 2000 || rawUrl.length > 2000) {
        writeJson(res, 400, {
          ok: false,
          error: "question/url must be at most 2000 characters.",
        });
        return;
      }
      if (rawUrl) {
        try {
          const u = new URL(rawUrl);
          if (u.protocol !== "http:" && u.protocol !== "https:") {
            writeJson(res, 400, { ok: false, error: "url must use http or https." });
            return;
          }
          if (u.username || u.password) {
            writeJson(res, 400, {
              ok: false,
              error: "url must not contain embedded credentials.",
            });
            return;
          }
        } catch {
          writeJson(res, 400, { ok: false, error: "Invalid url format." });
          return;
        }
      }
      const input: RunInput = rawUrl
        ? { kind: "url", text: text || rawUrl, sourceUrl: rawUrl }
        : { kind: "claim", text };
      const registry = options.approvalRegistry ?? defaultHttpApprovalRegistry;
      let plan: ResearchPlan;
      let limits: RunLimits;
      try {
        limits = resolveProposalLimits(
          parsed.limits as Partial<RunLimits> | undefined,
        );
        plan = proposeResearchPlan(input, { limits });
        registry.registerProposal(input, plan);
      } catch (err) {
        if (err instanceof PlanApprovalError) {
          writeJson(res, approvalErrorStatus(err), {
            ok: false,
            code: err.code,
            error: err.message,
          });
          return;
        }
        writeJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to propose plan.",
        });
        return;
      }
      writeJson(res, 201, {
        ok: true,
        status: "awaiting_approval",
        input,
        plan,
        limits,
      });
      return;
    }

    if (method === "POST" && url === "/runs/approve") {
      const access = checkLocalRunRequest(req, { requireJson: true });
      if (!access.ok) {
        writeJson(res, access.status, { ok: false, error: access.error });
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(await readBoundedBody(req)) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const planId = typeof parsed.planId === "string" ? parsed.planId.trim() : "";
      const planRevision = parsed.planRevision;
      const workflowDigest =
        typeof parsed.workflowDigest === "string" ? parsed.workflowDigest.trim() : "";
      if (
        !planId ||
        typeof planRevision !== "number" ||
        !Number.isInteger(planRevision) ||
        planRevision < 1 ||
        !workflowDigest
      ) {
        writeJson(res, 400, {
          ok: false,
          error: "planId, integer planRevision, and workflowDigest are required.",
        });
        return;
      }
      const decidedBy =
        typeof parsed.decidedBy === "string" && parsed.decidedBy.trim().length > 0
          ? parsed.decidedBy.trim().slice(0, 80)
          : undefined;
      const note =
        typeof parsed.note === "string" && parsed.note.trim().length > 0
          ? parsed.note.trim().slice(0, 240)
          : undefined;
      const registry = options.approvalRegistry ?? defaultHttpApprovalRegistry;
      try {
        const approval = registry.approveProposal({
          planId,
          planRevision,
          workflowDigest,
          decidedBy,
          note,
        });
        writeJson(res, 201, { ok: true, approval });
      } catch (err) {
        if (err instanceof PlanApprovalError) {
          const status = err.code === "APPROVAL_UNKNOWN" ? 404 : 409;
          writeJson(res, status, { ok: false, code: err.code, error: err.message });
          return;
        }
        writeJson(res, 500, { ok: false, error: "Failed to approve plan." });
      }
      return;
    }

    if (method === "POST" && url === "/runs/execute") {
      const access = checkLocalRunRequest(req, { requireJson: true });
      if (!access.ok) {
        writeJson(res, access.status, { ok: false, error: access.error });
        return;
      }
      let parsed: {
        input?: RunInput;
        plan?: ResearchPlan;
        approval?: PlanApproval;
        mode?: unknown;
        limits?: Partial<RunLimits>;
      };
      try {
        parsed = JSON.parse(await readBoundedBody(req)) as typeof parsed;
      } catch {
        writeJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      if (!parsed.plan || !parsed.input?.text) {
        writeJson(res, 400, {
          ok: false,
          error: "input and plan are required.",
        });
        return;
      }
      if (
        parsed.mode !== undefined &&
        parsed.mode !== "agent" &&
        parsed.mode !== "baseline"
      ) {
        writeJson(res, 400, {
          ok: false,
          error: 'mode must be "agent" or "baseline".',
        });
        return;
      }
      const mode: ResearchMode = parsed.mode === "baseline" ? "baseline" : "agent";
      const registry = options.approvalRegistry ?? defaultHttpApprovalRegistry;
      const runFn = options.executeRun ?? executeResearchRun;
      let claim;
      try {
        claim = registry.verifyAndClaimExecution({
          input: parsed.input,
          plan: parsed.plan,
          approval: parsed.approval,
          limits: parsed.limits,
        });
      } catch (err) {
        if (err instanceof PlanApprovalError) {
          writeJson(res, approvalErrorStatus(err), {
            ok: false,
            code: err.code,
            error: err.message,
          });
          return;
        }
        writeJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid execution request.",
        });
        return;
      }
      try {
        const result = await runFn({
          input: claim.input,
          plan: claim.plan,
          approval: claim.approval,
          mode,
          limits: claim.limits,
          dataDir: process.env.SIFT_DATA_DIR || DEFAULT_RUNS_DIR,
          persist: true,
        });
        writeJson(res, 200, {
          ok: true,
          run: result.run,
          mode: result.mode,
          answer: result.answer,
          verifiedCitations: result.verifiedCitations,
          rejectedCitations: result.rejectedCitations,
          gaps: result.gaps,
          scores: result.scores,
          telemetry: {
            traceId: result.telemetry.traceId,
            status: result.telemetry.status,
          },
          gate: result.gate,
          ...(result.t05Gate ? { t05Gate: result.t05Gate } : {}),
          ...(result.snapshot ? { snapshot: result.snapshot } : {}),
          ...(result.comparison ? { comparison: result.comparison } : {}),
          ...(result.originMatches ? { originMatches: result.originMatches } : {}),
          ...(result.independentOrigins ? { independentOrigins: result.independentOrigins } : {}),
          ...(result.answerClauses ? { answerClauses: result.answerClauses } : {}),
          ...(result.rejectedAnswerClauses ? { rejectedAnswerClauses: result.rejectedAnswerClauses } : {}),
          ...(result.unknowns ? { unknowns: result.unknowns } : {}),
          ...(result.cuts ? { cuts: result.cuts } : {}),
        });
      } catch (err) {
        if (err instanceof PlanApprovalError) {
          writeJson(res, approvalErrorStatus(err), {
            ok: false,
            code: err.code,
            error: err.message,
          });
          return;
        }
        writeJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : "Run execution failed.",
        });
      } finally {
        claim.release();
      }
      return;
    }

    if (method === "GET" && url.startsWith("/runs/") && url.endsWith("/trace")) {
      const access = checkLocalRunRequest(req, { requireJson: false });
      if (!access.ok) {
        writeJson(res, access.status, { ok: false, error: access.error });
        return;
      }
      const rawId = url.slice("/runs/".length, -"/trace".length);
      const runId = decodeURIComponent(rawId);
      const trace = await loadRedactedTrace(
        process.env.SIFT_DATA_DIR || DEFAULT_RUNS_DIR,
        runId,
      );
      if (!trace) {
        writeJson(res, 404, { ok: false, error: "Trace not found." });
        return;
      }
      writeJson(res, 200, { ok: true, trace });
      return;
    }

    if (method === "GET" && url === "/health") {
      writeJson(res, 200, {
        ok: true,
        service: "sift-backend",
        contractId: CONTRACT_ID,
        schemaVersion: SCHEMA_VERSION,
      });
      return;
    }

    if (method === "POST" && url === "/contracts/validate") {
      let rawBody = "";
      try {
        rawBody = await readBoundedBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          writeJson(res, 413, {
            ok: false,
            error: "Request body exceeds 1 MiB limit.",
          });
          return;
        }
        writeJson(res, 400, {
          ok: false,
          error: "Failed to read request body.",
        });
        return;
      }

      const result = parseAndValidateSnapshot(rawBody);
      if (!result.ok) {
        const status = result.errors.some(
          ({ code, path }) =>
            (code === "INVALID_FORMAT" && path === "$") ||
            (code === "INVALID_TYPE" &&
              /^\$\.routes\[\d+\]\.(?:required\w+Ids|upstreamRouteIds)(?:\[\d+\])?$/.test(
                path,
              )),
        )
          ? 400
          : 422;
        writeJson(res, status, { ok: false, errors: result.errors });
        return;
      }

      writeJson(res, 200, {
        ok: true,
        contractId: result.value.contractId,
        schemaVersion: result.value.schemaVersion,
        runId: result.value.run.id,
        mode: result.value.run.mode,
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "Not found" });
  } catch {
    writeJson(res, 500, {
      ok: false,
      error: "Internal validation handler error.",
    });
  }
}

export function createBackendServer(options: BackendServerOptions = {}): http.Server {
  return http.createServer((req, res) => {
    handleRequest(req, res, options).catch(() => {
      writeJson(res, 500, {
        ok: false,
        error: "Unhandled request failure.",
      });
    });
  });
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  const host = process.env.SIFT_HOST || "127.0.0.1";
  const port = Number(process.env.SIFT_PORT || "8787");
  const server = createBackendServer();
  server.listen(port, host, () => {
    console.log(`sift-backend listening on http://${host}:${port}`);
  });
}
