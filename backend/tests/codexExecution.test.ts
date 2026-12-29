import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  classifyCodexExecError,
  CodexRunnerError,
  createCodexClient,
  retryBackoffMs,
  type CodexClient,
  type CodexExecFn,
} from "../src/codex.ts";
import {
  approveResearchPlan,
  executeResearchRun,
  proposeResearchPlan,
} from "../src/research.ts";
import type { AcademicProvider } from "../src/search.ts";

const FAKE_SECRET_KEY = "sk-testsecret0123456789abcdef";
const FAKE_FI_KEY = "fi-testsecret9876543210fedcba";
const FAKE_PROMPT_FRAGMENT = "SUPER_SECRET_PROMPT_FRAGMENT_XYZ";

function makeExecError(
  overrides: Partial<NodeJS.ErrnoException & { killed?: boolean; signal?: string }> = {},
): NodeJS.ErrnoException & { killed?: boolean; signal?: string } {
  const err = new Error(
    `Command failed: codex ${FAKE_SECRET_KEY} ${FAKE_PROMPT_FRAGMENT}`,
  ) as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
  err.code = "1" as unknown as string;
  Object.assign(err, overrides);
  return err;
}

test("classifyCodexExecError categorizes failures accurately and never leaks stderr, stdout, keys, or prompts", () => {
  const cases: Array<{
    name: string;
    err: Partial<NodeJS.ErrnoException & { killed?: boolean; signal?: string }>;
    stderr: string;
    stdout?: string;
    expectedCode: CodexRunnerError["code"];
    expectedCategory: CodexRunnerError["category"];
    expectedRetryable: boolean;
    expectedExitCode?: number | string | null;
  }> = [
    {
      name: "ENOENT unavailable",
      err: { code: "ENOENT" },
      stderr: "",
      expectedCode: "CODEX_UNAVAILABLE",
      expectedCategory: "unavailable",
      expectedRetryable: false,
      expectedExitCode: "ENOENT",
    },
    {
      name: "maxBuffer checked before killed",
      err: { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true },
      stderr: `overflow ${FAKE_SECRET_KEY}`,
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "buffer_overflow",
      expectedRetryable: false,
      expectedExitCode: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    },
    {
      name: "timeout via killed",
      err: { code: 143 as unknown as string, killed: true, signal: "SIGTERM" },
      stderr: `timed out ${FAKE_PROMPT_FRAGMENT}`,
      expectedCode: "CODEX_TIMEOUT",
      expectedCategory: "timeout",
      expectedRetryable: false,
      expectedExitCode: 143,
    },
    {
      name: "killed by SIGKILL",
      err: { code: undefined, killed: false, signal: "SIGKILL" },
      stderr: "oom",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "killed_by_signal",
      expectedRetryable: false,
      expectedExitCode: "SIGKILL",
    },
    {
      name: "auth 401",
      err: { code: 1 as unknown as string },
      stderr: `HTTP 401 Unauthorized using ${FAKE_SECRET_KEY}`,
      expectedCode: "CODEX_AUTH_MISSING",
      expectedCategory: "auth",
      expectedRetryable: false,
      expectedExitCode: 1,
    },
    {
      name: "rate limit 429",
      err: { code: 1 as unknown as string },
      stderr: `status code 429: rate limit exceeded for ${FAKE_FI_KEY}`,
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "rate_limited",
      expectedRetryable: true,
      expectedExitCode: 1,
    },
    {
      name: "transient server 503",
      err: { code: 1 as unknown as string },
      stderr: "Error: 503 Service Unavailable - server overloaded",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "transient_server",
      expectedRetryable: true,
      expectedExitCode: 1,
    },
    {
      name: "network disconnect",
      err: { code: 1 as unknown as string },
      stderr: "stream disconnected before completion: ECONNRESET",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "network",
      expectedRetryable: true,
      expectedExitCode: 1,
    },
    {
      name: "local sqlite busy",
      err: { code: 1 as unknown as string },
      stderr: "Error: database is locked (SQLITE_BUSY)",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "local_busy",
      expectedRetryable: true,
      expectedExitCode: 1,
    },
    {
      name: "context limit",
      err: { code: 1 as unknown as string },
      stderr: "context_length_exceeded: prompt is too long",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "context_limit",
      expectedRetryable: false,
      expectedExitCode: 1,
    },
    {
      name: "schema invalid",
      err: { code: 1 as unknown as string },
      stderr: "invalid_json_schema in text.format output schema",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "schema_invalid",
      expectedRetryable: false,
      expectedExitCode: 1,
    },
    {
      name: "model invalid",
      err: { code: 1 as unknown as string },
      stderr: "The requested model is not supported when using Codex with a ChatGPT account",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "model_invalid",
      expectedRetryable: false,
      expectedExitCode: 1,
    },
    {
      name: "cli usage error",
      err: { code: 2 as unknown as string },
      stderr: "error: unexpected argument '--bad-flag' found. Usage: codex exec",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "cli_usage",
      expectedRetryable: false,
      expectedExitCode: 2,
    },
    {
      name: "sandbox or fs permission error",
      err: { code: 1 as unknown as string },
      stderr: "Permission denied (EACCES) writing temp dir",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "sandbox_or_fs",
      expectedRetryable: false,
      expectedExitCode: 1,
    },
    {
      name: "unknown exit 1 without bare-number false positives",
      err: { code: 1 as unknown as string },
      stderr: `tokens used 500 port 4290 bytes 4012 path /tmp/${FAKE_SECRET_KEY} ${FAKE_PROMPT_FRAGMENT}`,
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "unknown",
      expectedRetryable: true,
      expectedExitCode: 1,
    },
    {
      name: "unsafe errno string sanitized to null",
      err: { code: `bad ${FAKE_SECRET_KEY}` },
      stderr: "oops",
      expectedCode: "CODEX_EXEC_FAILED",
      expectedCategory: "unknown",
      expectedRetryable: true,
      expectedExitCode: null,
    },
  ];

  for (const tc of cases) {
    const out = classifyCodexExecError(
      makeExecError(tc.err),
      tc.stderr,
      `stdout ${FAKE_SECRET_KEY} ${FAKE_PROMPT_FRAGMENT}`,
      30_000,
    );
    assert.equal(out.code, tc.expectedCode, `${tc.name}: code`);
    assert.equal(out.category, tc.expectedCategory, `${tc.name}: category`);
    assert.equal(out.retryable, tc.expectedRetryable, `${tc.name}: retryable`);
    if (tc.expectedExitCode !== undefined) {
      assert.equal(out.exitCode, tc.expectedExitCode, `${tc.name}: exitCode`);
    }
    assert.equal(out.message.includes(FAKE_SECRET_KEY), false, `${tc.name}: leaked key`);
    assert.equal(out.message.includes(FAKE_FI_KEY), false, `${tc.name}: leaked fi key`);
    assert.equal(out.message.includes(FAKE_PROMPT_FRAGMENT), false, `${tc.name}: leaked prompt`);
    assert.equal(out.message.includes("stderr"), false, `${tc.name}: leaked stderr`);
  }
});

test("createCodexClient skips retries for deterministic errors, retries transient failures inside budget, and preserves metadata", async () => {
  // Deterministic backoff ordering
  assert.ok(retryBackoffMs("rate_limited", 1) > retryBackoffMs("network", 1));
  assert.ok(retryBackoffMs("network", 1) > retryBackoffMs("unknown", 1));
  assert.ok(retryBackoffMs("rate_limited", 2) > retryBackoffMs("rate_limited", 1));

  // Non-retryable category fails on attempt 1 even with maxRetries: 2
  for (const category of [
    "schema_invalid",
    "context_limit",
    "model_invalid",
    "cli_usage",
    "sandbox_or_fs",
    "buffer_overflow",
    "killed_by_signal",
  ] as const) {
    let calls = 0;
    const client = createCodexClient({
      execFn: async () => {
        calls += 1;
        throw new CodexRunnerError(
          "CODEX_EXEC_FAILED",
          `Codex exec failed (exit 1, category: ${category}).`,
          1,
          { category, exitCode: 1, retryable: false },
        );
      },
      defaultMaxRetries: 2,
    });
    await assert.rejects(
      client.callStructured({
        prompt: "p",
        schema: { type: "object" },
        validate: () => ({ ok: true, value: {} }),
      }),
      (err: unknown) =>
        err instanceof CodexRunnerError &&
        err.code === "CODEX_EXEC_FAILED" &&
        err.category === category &&
        err.retryable === false &&
        err.exitCode === 1 &&
        err.attempts === 1,
    );
    assert.equal(calls, 1, `${category} should not retry`);
  }

  // Transient network error retries once and recovers
  let netCalls = 0;
  const recoveringExec: CodexExecFn = async () => {
    netCalls += 1;
    if (netCalls === 1) {
      throw new CodexRunnerError(
        "CODEX_EXEC_FAILED",
        "Codex exec failed (exit 1, category: network).",
        1,
        { category: "network", exitCode: 1, retryable: true },
      );
    }
    return JSON.stringify({ ok: true });
  };
  const recoveringClient = createCodexClient({ execFn: recoveringExec, defaultMaxRetries: 1 });
  const recovered = await recoveringClient.callStructured({
    prompt: "p",
    schema: { type: "object" },
    validate: (raw) =>
      raw && typeof raw === "object" && (raw as Record<string, unknown>).ok === true
        ? { ok: true, value: { ok: true } }
        : { ok: false, reason: "missing ok" },
    totalBudgetMs: 10_000,
  });
  assert.equal(recovered.value.ok, true);
  assert.equal(recovered.meta.attempts, 2);
  assert.equal(recovered.meta.retries, 1);

  // Exhausted retryable error preserves category, exitCode, retryable, and attempt count
  let exhaustedCalls = 0;
  const exhaustedClient = createCodexClient({
    execFn: async () => {
      exhaustedCalls += 1;
      throw new CodexRunnerError(
        "CODEX_EXEC_FAILED",
        "Codex exec failed (exit 1, category: transient_server).",
        1,
        { category: "transient_server", exitCode: 1, retryable: true },
      );
    },
    defaultMaxRetries: 1,
  });
  await assert.rejects(
    exhaustedClient.callStructured({
      prompt: "p",
      schema: { type: "object" },
      validate: () => ({ ok: true, value: {} }),
      totalBudgetMs: 10_000,
    }),
    (err: unknown) =>
      err instanceof CodexRunnerError &&
      err.code === "CODEX_EXEC_FAILED" &&
      err.category === "transient_server" &&
      err.exitCode === 1 &&
      err.retryable === true &&
      err.attempts === 2,
  );
  assert.equal(exhaustedCalls, 2);

  // Budget too small for backoff + 2s attempt does NOT retry
  let tightCalls = 0;
  const tightClient = createCodexClient({
    execFn: async () => {
      tightCalls += 1;
      throw new CodexRunnerError(
        "CODEX_EXEC_FAILED",
        "Codex exec failed (exit 1, category: rate_limited).",
        1,
        { category: "rate_limited", exitCode: 1, retryable: true },
      );
    },
    defaultMaxRetries: 2,
  });
  await assert.rejects(
    tightClient.callStructured({
      prompt: "p",
      schema: { type: "object" },
      validate: () => ({ ok: true, value: {} }),
      totalBudgetMs: 2_500, // 2500 - 1000ms backoff < 2000ms floor
    }),
    (err: unknown) =>
      err instanceof CodexRunnerError &&
      err.category === "rate_limited" &&
      err.attempts === 1,
  );
  assert.equal(tightCalls, 1);

  // Unknown thrown non-CodexRunnerError is sanitized and never echoes raw text
  const rawThrowClient = createCodexClient({
    execFn: async () => {
      throw new Error(`boom ${FAKE_SECRET_KEY} ${FAKE_PROMPT_FRAGMENT}`);
    },
    defaultMaxRetries: 0,
  });
  await assert.rejects(
    rawThrowClient.callStructured({
      prompt: "p",
      schema: { type: "object" },
      validate: () => ({ ok: true, value: {} }),
    }),
    (err: unknown) =>
      err instanceof CodexRunnerError &&
      err.code === "CODEX_EXEC_FAILED" &&
      err.category === "unknown" &&
      !err.message.includes(FAKE_SECRET_KEY) &&
      !err.message.includes(FAKE_PROMPT_FRAGMENT),
  );
});

test("executeResearchRun preserves retry budgets on T05 extraction, counts failed retries, and keeps traces sanitized", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sift-codex-exec-test-"));
  try {
    const htmlBody = `<!doctype html><html><head><title>Synthetic Study</title></head><body>
      <h1>Methods</h1>
      <p>We measured atmospheric absorption across n = 12 transits with SNR = 4.2 using instrument SPEC-1 on 2025-02-01.</p>
      <h1>Results</h1>
      <p>The signal shows an absorption amplitude of 120 ± 25 ppm in the test band.</p>
    </body></html>`;
    const provider: AcademicProvider = "openalex";
    const fakeApiFetcher = async (url: string) => ({
      url,
      mime: "application/json",
      bytes: new Uint8Array(
        Buffer.from(
          JSON.stringify({
            results: [
              {
                id: "https://openalex.org/W1",
                title: "Synthetic Study",
                publication_year: 2025,
                type: "article",
                primary_location: {
                  landing_page_url: "https://arxiv.org/html/2501.00001",
                  is_oa: true,
                },
                open_access: {
                  is_oa: true,
                  oa_url: "https://arxiv.org/html/2501.00001",
                },
              },
            ],
          }),
          "utf8",
        ),
      ),
    });
    const fakeSourceFetcher = async () => ({
      url: "https://arxiv.org/html/2501.00001",
      mime: "text/html",
      bytes: new Uint8Array(Buffer.from(htmlBody, "utf8")),
    });

    const input = { kind: "claim" as const, text: "Did Synthetic Study measure absorption across 12 transits?" };
    const plan = proposeResearchPlan(input);
    const approval = approveResearchPlan(plan);

    // Case 1: Transient rate_limited failure on T05 extraction recovers via bounded retry inside totalBudgetMs.
    let step = 0;
    let extCalls = 0;
    const seenExtOpts: Array<{ retryOnTimeout?: boolean; totalBudgetMs?: number; timeoutMs?: number; maxRetries?: number }> = [];
    const recoveringCodex: CodexClient = {
      model: "mock-model",
      async callStructured(req) {
        if (req.prompt.includes("Extract compact T05 structured evidence")) {
          seenExtOpts.push({
            retryOnTimeout: req.retryOnTimeout,
            totalBudgetMs: req.totalBudgetMs,
            timeoutMs: req.timeoutMs,
            maxRetries: req.maxRetries,
          });
          extCalls += 1;
          const client = createCodexClient({
            execFn: async () => {
              if (extCalls === 1) {
                extCalls += 1;
                throw new CodexRunnerError(
                  "CODEX_EXEC_FAILED",
                  "Codex exec failed (exit 1, category: rate_limited).",
                  1,
                  { category: "rate_limited", exitCode: 1, retryable: true },
                );
              }
              return JSON.stringify({
                claims: [],
                primaryProvenance: [],
                observations: [],
                claimLinks: [],
                answerClauses: [],
                unknowns: [],
              });
            },
            defaultMaxRetries: 1,
          });
          return client.callStructured(req);
        }
        step += 1;
        let out: Record<string, unknown>;
        if (step === 1) {
          out = {
            action: "search", reason: "find primary", query: "Synthetic Study absorption", purpose: "primary",
            candidateId: "", sourceId: "", leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "",
            quote: "", startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
          };
        } else if (step === 2) {
          const match = /"id":"([^"]+)"/.exec(req.prompt);
          out = {
            action: "open", reason: "open study", query: "", purpose: "",
            candidateId: match ? match[1] : "", sourceId: "", leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "",
            quote: "", startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
          };
        } else if (step === 3) {
          out = {
            action: "seek_challenge", reason: "check challenge", query: "Synthetic Study critique", purpose: "challenge",
            candidateId: "", sourceId: "", leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "",
            quote: "", startMs: 0, endMs: 0, targetClaim: "", answer: "", citations: [], gaps: [],
          };
        } else {
          out = {
            action: "finish", reason: "done", query: "", purpose: "",
            candidateId: "", sourceId: "", leadKind: "", leadValue: "", locatorKind: "", pageOrHeading: "",
            quote: "", startMs: 0, endMs: 0, targetClaim: "", answer: "Done", citations: [], gaps: [],
          };
        }
        const checked = req.validate(out);
        if (!checked.ok) throw new Error(checked.reason);
        return {
          value: checked.value,
          meta: {
            model: "mock-model",
            promptVersion: "sift-t04-codex-v1",
            promptSha256: "sha256:0000",
            promptChars: req.prompt.length,
            outputChars: 100,
            elapsedMs: 5,
            attempts: 1,
            retries: 0,
          },
        };
      },
    };

    const res1 = await executeResearchRun({
      plan,
      approval,
      input,
      mode: "agent",
      limits: { maxModelCalls: 8, maxDocuments: 2, maxSearchRequests: 3, deadlineSeconds: 60 },
      providers: [provider],
      apiFetcher: fakeApiFetcher,
      sourceFetcher: fakeSourceFetcher,
      codexClient: recoveringCodex,
      enableT05Analysis: true,
      dataDir: dir,
      persist: true,
    });
    assert.equal(seenExtOpts.length, 1);
    assert.equal(seenExtOpts[0].retryOnTimeout, false);
    assert.equal(seenExtOpts[0].maxRetries, 1);
    assert.equal(seenExtOpts[0].totalBudgetMs, seenExtOpts[0].timeoutMs);
    assert.equal(res1.scores.modelRetries, 1);
    assert.equal(res1.t05Gate?.blockers.includes("t05_extraction_failed"), false);

    // Case 2: Failed retryable planner call counts failed retries into modelRetries and keeps redacted trace allowlisted.
    const failingCodex: CodexClient = {
      model: "mock-model",
      async callStructured() {
        throw new CodexRunnerError(
          "CODEX_EXEC_FAILED",
          "Codex exec failed (exit 1, category: rate_limited).",
          2,
          { category: "rate_limited", exitCode: 1, retryable: true },
        );
      },
    };
    const res2 = await executeResearchRun({
      plan,
      approval: approveResearchPlan(plan),
      input,
      mode: "agent",
      limits: { maxModelCalls: 5, maxDocuments: 2, maxSearchRequests: 2, deadlineSeconds: 45 },
      providers: [provider],
      apiFetcher: fakeApiFetcher,
      sourceFetcher: fakeSourceFetcher,
      codexClient: failingCodex,
      enableT05Analysis: true,
      dataDir: dir,
      persist: true,
    });
    assert.equal(res2.run.status, "failed");
    assert.equal(res2.scores.modelRetries, 1);
    assert.ok(res2.gaps.some((g) => g.description.includes("rate_limited")));
    const traceJson = JSON.stringify(res2.redactedTrace);
    assert.ok(traceJson.includes("CODEX_EXEC_FAILED"));
    assert.equal(traceJson.includes("rate_limited"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
