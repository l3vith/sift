import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256String } from "./sources/normalize.ts";

export const CODEX_PROMPT_VERSION = "sift-t04-codex-v1" as const;

export type CodexErrorCode =
  | "CODEX_ABORTED"
  | "CODEX_TIMEOUT"
  | "CODEX_UNAVAILABLE"
  | "CODEX_AUTH_MISSING"
  | "CODEX_EXEC_FAILED"
  | "CODEX_MALFORMED_OUTPUT";

export type CodexFailureCategory =
  | "aborted"
  | "unavailable"
  | "timeout"
  | "auth"
  | "rate_limited"
  | "transient_server"
  | "network"
  | "local_busy"
  | "context_limit"
  | "schema_invalid"
  | "model_invalid"
  | "cli_usage"
  | "sandbox_or_fs"
  | "buffer_overflow"
  | "killed_by_signal"
  | "malformed_output"
  | "unknown";

export interface CodexRunnerErrorDetails {
  category?: CodexFailureCategory;
  exitCode?: number | string | null;
  retryable?: boolean;
}

const SAFE_ERRNO_RE = /^[A-Z0-9_]{1,40}$/;

function defaultCategoryForCode(code: CodexErrorCode): CodexFailureCategory {
  switch (code) {
    case "CODEX_ABORTED":
      return "aborted";
    case "CODEX_UNAVAILABLE":
      return "unavailable";
    case "CODEX_TIMEOUT":
      return "timeout";
    case "CODEX_AUTH_MISSING":
      return "auth";
    case "CODEX_MALFORMED_OUTPUT":
      return "malformed_output";
    case "CODEX_EXEC_FAILED":
    default:
      return "unknown";
  }
}

function defaultRetryableForCategory(category: CodexFailureCategory): boolean {
  switch (category) {
    case "rate_limited":
    case "transient_server":
    case "network":
    case "local_busy":
    case "malformed_output":
    case "unknown":
      return true;
    default:
      return false;
  }
}

function sanitizeExitCode(raw: unknown): number | string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === "string" && SAFE_ERRNO_RE.test(raw)) return raw;
  return null;
}

export class CodexRunnerError extends Error {
  readonly code: CodexErrorCode;
  readonly attempts: number;
  readonly category: CodexFailureCategory;
  readonly exitCode: number | string | null;
  readonly retryable: boolean;

  constructor(
    code: CodexErrorCode,
    message: string,
    attempts = 1,
    details: CodexRunnerErrorDetails = {},
  ) {
    super(message);
    this.name = "CodexRunnerError";
    this.code = code;
    this.attempts = attempts;
    this.category = details.category ?? defaultCategoryForCode(code);
    this.exitCode = sanitizeExitCode(details.exitCode);
    this.retryable = details.retryable ?? defaultRetryableForCategory(this.category);
  }
}

const AUTH_ERR_RE =
  /(?:\bhttp(?:\/\d(?:\.\d)?)?\s+|\bstatus(?:\s+code)?\s*[:=]?\s*|\berror\s+)401\b|\bunauthorized\b|\bnot logged in\b|\blogin required\b|\bmissing auth\b|\bauthentication\s+(?:failed|required|error)\b|\btoken\s+expired\b|\bre-?authenticate\b|\binvalid[-_\s]+api[-_\s]?key\b|\bincorrect api key\b/;
const RATE_LIMIT_ERR_RE =
  /(?:\bhttp(?:\/\d(?:\.\d)?)?\s+|\bstatus(?:\s+code)?\s*[:=]?\s*|\berror\s+)429\b|\brate[-_\s]?limit|\btoo many requests\b|\busage limit\b|\binsufficient[-_\s]?quota\b|\bquota\s+(?:exceeded|exhausted)\b/;
const TRANSIENT_SERVER_ERR_RE =
  /(?:\bhttp(?:\/\d(?:\.\d)?)?\s+|\bstatus(?:\s+code)?\s*[:=]?\s*|\berror\s+)(?:500|502|503|504)\b|\binternal server error\b|\bbad gateway\b|\bservice unavailable\b|\bgateway timeout\b|\boverloaded\b|\bserver[-_\s]?error\b|\bat capacity\b|\btemporarily unavailable\b|\bupstream\s+(?:error|timeout|connect)\b|\btry again later\b/;
const NETWORK_ERR_RE =
  /\beconnreset\b|\beconnrefused\b|\benotfound\b|\betimedout\b|\behostunreach\b|\benetunreach\b|\beai_again\b|\bsocket hang up\b|\bnetwork error\b|\bconnection\s+(?:reset|refused|closed|failed|aborted)\b|\bstream disconnected\b|\btls\s+(?:handshake|error)\b|\bssl\s+error\b|\bdns\s+(?:error|failure|lookup)\b/;
const LOCAL_BUSY_ERR_RE =
  /\bdatabase is locked\b|\bsqlite_busy\b|\bresource temporarily unavailable\b|\bebusy\b|\beagain\b/;
const CONTEXT_LIMIT_ERR_RE =
  /(?:\bhttp(?:\/\d(?:\.\d)?)?\s+|\bstatus(?:\s+code)?\s*[:=]?\s*|\berror\s+)413\b|\bcontext[-_\s]?length[-_\s]?exceeded\b|\bmaximum context\b|\bprompt is too long\b|\btoo many tokens\b|\brequest too large\b|\bpayload too large\b/;
const SCHEMA_INVALID_ERR_RE =
  /\binvalid[-_\s]?json[-_\s]?schema\b|\binvalid schema\b|\boutput[-_\s]schema\b|\btext\.format\b|\badditionalproperties\b/;
const MODEL_INVALID_ERR_RE =
  /\bmodel[-_\s]?not[-_\s]?found\b|\bmodel does not exist\b|\bunsupported model\b|\bunknown model\b|\bnot supported when using codex\b/;
const CLI_USAGE_ERR_RE =
  /\bunexpected argument\b|\bunknown option\b|\bunrecognized option\b|\binvalid value for\b|\bfor more information, try '--help'|\busage:\s+codex\b/;
const SANDBOX_FS_ERR_RE =
  /\beacces\b|\beperm\b|\bpermission denied\b|\bread-only file system\b|\benospc\b|\bno space left\b/;

/**
 * Deterministically classifies a `codex exec` failure into a sanitized error
 * code and category. Never copies raw stderr, stdout, prompts, or secrets.
 */
export function classifyCodexExecError(
  err: NodeJS.ErrnoException & { killed?: boolean; signal?: string },
  stderr: string | undefined,
  stdout: string | undefined,
  timeoutMs: number,
): CodexRunnerError {
  const exitCode = sanitizeExitCode(err.code);
  const exitLabel = exitCode !== null ? String(exitCode) : "error";

  if (err.code === "ENOENT") {
    return new CodexRunnerError(
      "CODEX_UNAVAILABLE",
      "codex CLI is not available on PATH.",
      1,
      { category: "unavailable", exitCode, retryable: false },
    );
  }

  // Check maxBuffer before `killed` because Node sets `killed: true` on stdio overflow too.
  if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return new CodexRunnerError(
      "CODEX_EXEC_FAILED",
      `Codex exec failed (exit ${exitLabel}, category: buffer_overflow).`,
      1,
      { category: "buffer_overflow", exitCode, retryable: false },
    );
  }

  if (err.killed || err.signal === "SIGTERM") {
    return new CodexRunnerError(
      "CODEX_TIMEOUT",
      `Codex call exceeded timeout of ${timeoutMs}ms.`,
      1,
      { category: "timeout", exitCode, retryable: false },
    );
  }

  if (typeof err.signal === "string" && /^SIG[A-Z0-9]+$/.test(err.signal)) {
    return new CodexRunnerError(
      "CODEX_EXEC_FAILED",
      `Codex exec failed (signal ${err.signal}, category: killed_by_signal).`,
      1,
      { category: "killed_by_signal", exitCode: err.signal, retryable: false },
    );
  }

  const combinedErr = `${stderr ?? ""}\n${stdout ?? ""}\n${err.message ?? ""}`.toLowerCase();

  if (AUTH_ERR_RE.test(combinedErr)) {
    return new CodexRunnerError(
      "CODEX_AUTH_MISSING",
      "Codex CLI authentication failed or is missing. Run `codex login` before live execution.",
      1,
      { category: "auth", exitCode, retryable: false },
    );
  }

  const rules: Array<{ re: RegExp; category: CodexFailureCategory; retryable: boolean }> = [
    { re: RATE_LIMIT_ERR_RE, category: "rate_limited", retryable: true },
    { re: TRANSIENT_SERVER_ERR_RE, category: "transient_server", retryable: true },
    { re: NETWORK_ERR_RE, category: "network", retryable: true },
    { re: LOCAL_BUSY_ERR_RE, category: "local_busy", retryable: true },
    { re: CONTEXT_LIMIT_ERR_RE, category: "context_limit", retryable: false },
    { re: SCHEMA_INVALID_ERR_RE, category: "schema_invalid", retryable: false },
    { re: MODEL_INVALID_ERR_RE, category: "model_invalid", retryable: false },
    { re: CLI_USAGE_ERR_RE, category: "cli_usage", retryable: false },
    { re: SANDBOX_FS_ERR_RE, category: "sandbox_or_fs", retryable: false },
  ];

  for (const rule of rules) {
    if (rule.re.test(combinedErr)) {
      return new CodexRunnerError(
        "CODEX_EXEC_FAILED",
        `Codex exec failed (exit ${exitLabel}, category: ${rule.category}).`,
        1,
        { category: rule.category, exitCode, retryable: rule.retryable },
      );
    }
  }

  return new CodexRunnerError(
    "CODEX_EXEC_FAILED",
    `Codex exec failed (exit ${exitLabel}, category: unknown).`,
    1,
    { category: "unknown", exitCode, retryable: true },
  );
}

export function retryBackoffMs(category: CodexFailureCategory, attempt: number): number {
  const n = Math.max(1, Math.trunc(attempt));
  if (category === "rate_limited") return 1_000 * n;
  if (category === "transient_server" || category === "network" || category === "local_busy") {
    return 500 * n;
  }
  if (category === "malformed_output") return 150 * n;
  return 250 * n;
}

export interface CodexCallMetadata {
  model: string;
  promptVersion: string;
  promptSha256: string;
  promptChars: number;
  outputChars: number;
  elapsedMs: number;
  attempts: number;
  retries: number;
}

export interface CodexStructuredResult<T> {
  value: T;
  meta: CodexCallMetadata;
}

export interface CodexStructuredRequest<T> {
  prompt: string;
  schema: Record<string, unknown>;
  validate: (raw: unknown) => { ok: true; value: T } | { ok: false; reason: string };
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Hard wall-clock cap across all attempts and retry sleeps. */
  totalBudgetMs?: number;
  /** Defaults to false so timed-out calls never double run latency. */
  retryOnTimeout?: boolean;
  maxRetries?: number;
  model?: string;
}

export type CodexExecFn = (params: {
  prompt: string;
  schemaPath: string;
  outputPath: string;
  cwd: string;
  timeoutMs: number;
  model?: string;
  signal?: AbortSignal;
}) => Promise<string>;

/**
 * Invokes the locally signed-in `codex exec` CLI with strict isolation:
 * - ephemeral session (no session persisted to disk)
 * - read-only sandbox
 * - shell_tool disabled
 * - built-in web_search disabled
 * - subagents disabled
 * - user config and execpolicy rules ignored
 * - isolated temp working directory
 * - strict JSON schema output
 */
export const defaultCodexExec: CodexExecFn = async ({
  prompt,
  schemaPath,
  outputPath,
  cwd,
  timeoutMs,
  model,
  signal,
}) => {
  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--disable",
    "shell_tool",
    "--no-subagents",
    "--web-search",
    "disabled",
    "--output-schema",
    schemaPath,
    "-o",
    outputPath,
    "--color",
    "never",
  ];
  if (model && /^[a-zA-Z0-9._-]+$/.test(model)) {
    args.push("-m", model);
  }
  args.push("-");

  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CodexRunnerError("CODEX_ABORTED", "Codex call canceled before launch."));
      return;
    }

    let settled = false;
    const finishError = (err: CodexRunnerError) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(err);
    };

    const child = execFile(
      "codex",
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        killSignal: "SIGTERM",
      },
      async (err, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener("abort", onAbort);

        if (signal?.aborted) {
          reject(new CodexRunnerError("CODEX_ABORTED", "Codex call was canceled."));
          return;
        }
        if (err) {
          const errno = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          reject(classifyCodexExecError(errno, stderr, stdout, timeoutMs));
          return;
        }

        // Prefer -o output file; fall back to stdout if absent/empty.
        try {
          const fileOut = await readFile(outputPath, "utf8");
          if (fileOut.trim().length > 0) {
            resolve(fileOut);
            return;
          }
        } catch {
          // fall back to stdout
        }
        resolve(stdout);
      },
    );

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      finishError(new CodexRunnerError("CODEX_ABORTED", "Codex call was canceled."));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdin?.on("error", () => {
      // Child exit handler reports the root cause cleanly.
    });
    child.stdin?.end(prompt, "utf8");
  });
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CodexRunnerError("CODEX_ABORTED", "Canceled during retry backoff."));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CodexRunnerError("CODEX_ABORTED", "Canceled during retry backoff."));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  // Strip accidental fenced code blocks without inventing content.
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) return fenced[1].trim();
  return trimmed;
}

export interface CodexClient {
  model: string;
  callStructured<T>(req: CodexStructuredRequest<T>): Promise<CodexStructuredResult<T>>;
}

export function createCodexClient(options: {
  execFn?: CodexExecFn;
  model?: string;
  defaultTimeoutMs?: number;
  defaultMaxRetries?: number;
} = {}): CodexClient {
  const execFn = options.execFn ?? defaultCodexExec;
  const model = options.model ?? (process.env.SIFT_CODEX_MODEL?.trim() || "codex-cli-default");
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 45_000;
  const defaultMaxRetries = options.defaultMaxRetries ?? 1;

  return {
    model,
    async callStructured<T>(
      req: CodexStructuredRequest<T>,
    ): Promise<CodexStructuredResult<T>> {
      const startedAt = Date.now();
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const totalBudgetMs = req.totalBudgetMs;
      const deadlineAt =
        totalBudgetMs !== undefined ? startedAt + Math.max(0, totalBudgetMs) : null;
      const retryOnTimeout = req.retryOnTimeout === true;
      const maxRetries = Math.max(0, Math.min(req.maxRetries ?? defaultMaxRetries, 3));
      const chosenModel = req.model ?? (model === "codex-cli-default" ? undefined : model);
      const promptSha256 = `sha256:${sha256String(req.prompt)}`;
      const promptChars = req.prompt.length;

      const remainingBudgetMs = (): number | null =>
        deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now());

      if (deadlineAt !== null && remainingBudgetMs()! < 500) {
        throw new CodexRunnerError(
          "CODEX_TIMEOUT",
          "Codex call skipped because remaining time budget is exhausted.",
          0,
        );
      }

      const dir = await mkdtemp(join(tmpdir(), "sift-t04-codex-"));
      try {
        const schemaPath = join(dir, "schema.json");
        const outputPath = join(dir, "last.json");
        await writeFile(schemaPath, JSON.stringify(req.schema), "utf8");

        let lastError: CodexRunnerError | null = null;
        let repairNote = "";
        let totalOutputChars = 0;

        for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
          if (req.signal?.aborted) {
            throw new CodexRunnerError("CODEX_ABORTED", "Codex call was canceled.", attempt);
          }
          const rem = remainingBudgetMs();
          if (rem !== null && rem < 500) {
            throw (
              lastError ??
              new CodexRunnerError(
                "CODEX_TIMEOUT",
                "Codex call exceeded total time budget.",
                attempt,
              )
            );
          }
          const attemptTimeoutMs =
            rem !== null ? Math.min(timeoutMs, rem) : timeoutMs;

          const effectivePrompt = repairNote
            ? `${req.prompt}\n\n[FORMAT REPAIR REQUIRED — attempt ${attempt}]: ${repairNote} Return ONLY a single valid JSON object matching the schema.`
            : req.prompt;

          let rawOut: string;
          try {
            rawOut = await execFn({
              prompt: effectivePrompt,
              schemaPath,
              outputPath,
              cwd: dir,
              timeoutMs: attemptTimeoutMs,
              model: chosenModel,
              signal: req.signal,
            });
          } catch (err) {
            const cErr =
              err instanceof CodexRunnerError
                ? new CodexRunnerError(err.code, err.message, attempt, {
                    category: err.category,
                    exitCode: err.exitCode,
                    retryable: err.retryable,
                  })
                : new CodexRunnerError(
                    "CODEX_EXEC_FAILED",
                    "Codex exec failed (exit error, category: unknown).",
                    attempt,
                    { category: "unknown", exitCode: null, retryable: true },
                  );

            const canRetryThisError =
              cErr.code === "CODEX_TIMEOUT"
                ? retryOnTimeout
                : cErr.code !== "CODEX_ABORTED" &&
                  cErr.code !== "CODEX_UNAVAILABLE" &&
                  cErr.code !== "CODEX_AUTH_MISSING" &&
                  cErr.retryable;
            if (!canRetryThisError) {
              throw cErr;
            }
            lastError = cErr;
            const backoffMs = retryBackoffMs(cErr.category, attempt);
            const afterRem = remainingBudgetMs();
            if (attempt <= maxRetries && (afterRem === null || afterRem - backoffMs >= 2_000)) {
              await sleep(backoffMs, req.signal);
              continue;
            }
            throw cErr;
          }

          totalOutputChars = rawOut.length;
          let parsed: unknown;
          try {
            parsed = JSON.parse(extractJsonObject(rawOut));
          } catch {
            lastError = new CodexRunnerError(
              "CODEX_MALFORMED_OUTPUT",
              "Model response was not valid JSON.",
              attempt,
            );
            repairNote = "Previous output was not valid JSON.";
            const backoffMs = retryBackoffMs("malformed_output", attempt);
            const afterRem = remainingBudgetMs();
            if (attempt <= maxRetries && (afterRem === null || afterRem - backoffMs >= 2_000)) {
              await sleep(backoffMs, req.signal);
              continue;
            }
            throw lastError;
          }

          const check = req.validate(parsed);
          if (!check.ok) {
            lastError = new CodexRunnerError(
              "CODEX_MALFORMED_OUTPUT",
              `Model response failed validation: ${check.reason}`,
              attempt,
            );
            repairNote = `Previous JSON failed validation: ${check.reason}.`;
            const backoffMs = retryBackoffMs("malformed_output", attempt);
            const afterRem = remainingBudgetMs();
            if (attempt <= maxRetries && (afterRem === null || afterRem - backoffMs >= 2_000)) {
              await sleep(backoffMs, req.signal);
              continue;
            }
            throw lastError;
          }

          return {
            value: check.value,
            meta: {
              model: chosenModel ?? "codex-cli-default",
              promptVersion: CODEX_PROMPT_VERSION,
              promptSha256,
              promptChars,
              outputChars: totalOutputChars,
              elapsedMs: Date.now() - startedAt,
              attempts: attempt,
              retries: attempt - 1,
            },
          };
        }

        throw lastError ?? new CodexRunnerError("CODEX_EXEC_FAILED", "Codex call exhausted retries.");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
