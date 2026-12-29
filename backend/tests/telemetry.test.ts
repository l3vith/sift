import test from "node:test";
import assert from "node:assert/strict";
import { createTelemetry } from "../src/telemetry.ts";

const FI_ENV_KEYS = ["FI_API_KEY", "FI_SECRET_KEY", "FI_PROJECT_NAME"] as const;

type EnvSnapshot = Partial<Record<(typeof FI_ENV_KEYS)[number], string>>;

function withMockedEnvAndFetch(
  env: EnvSnapshot,
  mockFetch: typeof fetch,
  run: () => Promise<void>,
): Promise<void> {
  const prevEnv: EnvSnapshot = {};
  for (const key of FI_ENV_KEYS) {
    prevEnv[key] = process.env[key];
    const next = env[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }

  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;

  return run().finally(() => {
    globalThis.fetch = prevFetch;
    for (const key of FI_ENV_KEYS) {
      const prev = prevEnv[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });
}

function configuredEnv(overrides: EnvSnapshot = {}): EnvSnapshot {
  return {
    FI_API_KEY: "test-fi-api-key-value",
    FI_SECRET_KEY: "test-fi-secret-key-value",
    FI_PROJECT_NAME: "sift-test-project",
    ...overrides,
  };
}

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

function attrMap(
  attrs: Array<{ key: string; value: Record<string, unknown> }>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const attr of attrs) {
    const firstKey = Object.keys(attr.value)[0];
    out.set(attr.key, firstKey ? attr.value[firstKey] : undefined);
  }
  return out;
}

test("generates a unique non-zero 32-hex lowercase traceId per run", () => {
  const a = createTelemetry("run:alpha-1");
  const b = createTelemetry("run:beta-2");

  assert.match(a.traceId, /^[0-9a-f]{32}$/);
  assert.match(b.traceId, /^[0-9a-f]{32}$/);
  assert.notEqual(a.traceId, "0".repeat(32));
  assert.notEqual(a.traceId, b.traceId);
});

test("returns missing_credentials with zero network calls when any FI env var is absent or blank", async () => {
  const variants: EnvSnapshot[] = [
    {},
    { FI_API_KEY: "only-key" },
    { FI_API_KEY: "k", FI_SECRET_KEY: "s" },
    { FI_API_KEY: "   ", FI_SECRET_KEY: "s", FI_PROJECT_NAME: "p" },
    { FI_API_KEY: "k", FI_SECRET_KEY: "", FI_PROJECT_NAME: "p" },
    { FI_API_KEY: "k", FI_SECRET_KEY: "s", FI_PROJECT_NAME: "  " },
  ];

  for (const env of variants) {
    let calls = 0;
    await withMockedEnvAndFetch(
      env,
      async () => {
        calls += 1;
        return new Response(null, { status: 200 });
      },
      async () => {
        const telemetry = createTelemetry("run:missing-creds");
        telemetry.span({
          action: "search",
          startMs: 1_700_000_000_000,
          endMs: 1_700_000_000_250,
          status: "ok",
          count: 4,
        });
        const result = await telemetry.finish();
        assert.equal(calls, 0);
        assert.equal(result.status, "missing_credentials");
        assert.equal(result.traceId, telemetry.traceId);
        assert.equal(result.events.length, 1);
      },
    );
  }
});

test("exports one Future AGI OTLP/HTTP JSON trace with required headers and resource attributes", async () => {
  const captured: CapturedRequest[] = [];
  await withMockedEnvAndFetch(
    configuredEnv(),
    async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return new Response(null, { status: 200 });
    },
    async () => {
      const telemetry = createTelemetry("run:k218b-001");
      telemetry.span({
        action: "search",
        startMs: 1_700_000_000_000,
        endMs: 1_700_000_000_420,
        status: "ok",
        count: 6,
      });
      telemetry.span({
        action: "model_call",
        startMs: 1_700_000_000_420,
        endMs: 1_700_000_001_120,
        status: "complete",
      });
      telemetry.span({
        action: "seek-challenge",
        startMs: 1_700_000_001_120,
        endMs: 1_700_000_001_500,
        status: "failed",
        count: 0,
      });

      const result = await telemetry.finish();
      assert.equal(result.status, "sent");
      assert.equal(result.traceId, telemetry.traceId);
      assert.equal(result.events.length, 3);
      assert.equal(captured.length, 1);

      const req = captured[0]!;
      assert.equal(req.url, "https://api.futureagi.com/tracer/v1/traces");
      assert.equal(req.init.method, "POST");
      assert.equal(req.init.redirect, "error");
      assert.ok(req.init.signal instanceof AbortSignal);

      const headers = req.init.headers as Record<string, string>;
      assert.equal(headers["Content-Type"], "application/json");
      assert.equal(headers["X-Api-Key"], "test-fi-api-key-value");
      assert.equal(headers["X-Secret-Key"], "test-fi-secret-key-value");

      const body = JSON.parse(String(req.init.body)) as {
        resourceSpans: Array<{
          resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
          scopeSpans: Array<{
            scope: { name: string };
            spans: Array<{
              traceId: string;
              spanId: string;
              parentSpanId?: string;
              name: string;
              kind: number;
              startTimeUnixNano: string;
              endTimeUnixNano: string;
              attributes: Array<{ key: string; value: Record<string, unknown> }>;
              status: { code: number };
            }>;
          }>;
        }>;
      };

      assert.equal(body.resourceSpans.length, 1);
      const rs = body.resourceSpans[0]!;
      const resAttrs = attrMap(rs.resource.attributes);
      assert.equal(resAttrs.get("project_name"), "sift-test-project");
      assert.equal(resAttrs.get("project_type"), "observe");
      assert.equal(resAttrs.get("service.name"), "sift-backend");

      const spans = rs.scopeSpans[0]!.spans;
      assert.equal(spans.length, 4); // 1 root + 3 children

      const root = spans[0]!;
      assert.equal(root.name, "sift.run");
      assert.equal(root.traceId, telemetry.traceId);
      assert.equal(root.parentSpanId, undefined);
      assert.match(root.spanId, /^[0-9a-f]{16}$/);
      assert.equal(root.status.code, 2); // child had failed status
      const rootAttrs = attrMap(root.attributes);
      assert.equal(rootAttrs.get("fi.span.kind"), "AGENT");
      assert.equal(rootAttrs.get("sift.run_id"), "run:k218b-001");
      assert.equal(rootAttrs.get("sift.span_count"), "3");
      assert.equal(rootAttrs.get("sift.redacted"), true);

      const [s1, s2, s3] = spans.slice(1);
      assert.equal(s1!.name, "sift.search");
      assert.equal(s1!.parentSpanId, root.spanId);
      assert.equal(s1!.startTimeUnixNano, "1700000000000000000");
      assert.equal(s1!.endTimeUnixNano, "1700000000420000000");
      assert.equal(s1!.status.code, 1);
      assert.equal(attrMap(s1!.attributes).get("fi.span.kind"), "RETRIEVER");
      assert.equal(attrMap(s1!.attributes).get("sift.count"), "6");
      assert.equal(attrMap(s1!.attributes).get("sift.duration_ms"), "420");

      assert.equal(s2!.name, "sift.model_call");
      assert.equal(attrMap(s2!.attributes).get("fi.span.kind"), "LLM");
      assert.equal(attrMap(s2!.attributes).get("sift.count"), undefined);

      assert.equal(s3!.name, "sift.seek_challenge");
      assert.equal(attrMap(s3!.attributes).get("fi.span.kind"), "RETRIEVER");
      assert.equal(s3!.status.code, 2);
      assert.equal(attrMap(s3!.attributes).get("sift.count"), "0");

      // Credentials must never appear in payload body or returned events
      const serializedBody = String(req.init.body);
      const serializedResult = JSON.stringify(result);
      assert.ok(!serializedBody.includes("test-fi-api-key-value"));
      assert.ok(!serializedBody.includes("test-fi-secret-key-value"));
      assert.ok(!serializedResult.includes("test-fi-api-key-value"));
      assert.ok(!serializedResult.includes("test-fi-secret-key-value"));
    },
  );
});

test("enforces strict allowlists and strips extra sensitive fields from outbound payload and events", async () => {
  let capturedBody = "";
  const apiKey = "super-sensitive-api-key-12345";
  const secretKey = "super-sensitive-secret-67890";

  await withMockedEnvAndFetch(
    configuredEnv({ FI_API_KEY: apiKey, FI_SECRET_KEY: secretKey }),
    async (_input, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(null, { status: 200 });
    },
    async () => {
      const telemetry = createTelemetry(`run ${apiKey} private prompt`);
      telemetry.span({
        action: "search https://private.example/?token=leak",
        startMs: 1_700_000_000_500,
        endMs: 1_700_000_000_100, // reversed range must clamp
        status: "Authorization: Bearer leak-token-xyz",
        count: -7,
        // Extra untrusted fields passed at runtime must be ignored
        ...({
          prompt: "SENSITIVE_PROMPT_TEXT",
          excerpt: "PRIVATE_EXCERPT",
          headers: { authorization: "Bearer abc" },
          apiKey,
          secretKey,
        } as Record<string, unknown>),
      });

      const result = await telemetry.finish();
      assert.equal(result.status, "sent");
      assert.equal(result.events.length, 1);

      const ev = result.events[0] as Record<string, unknown>;
      assert.equal(ev.action, "unknown");
      assert.equal(ev.status, "unknown");
      assert.equal(ev.startMs, 1_700_000_000_500);
      assert.equal(ev.endMs, 1_700_000_000_500);
      assert.equal(ev.durationMs, 0);
      assert.equal("count" in ev, false);
      assert.equal("prompt" in ev, false);
      assert.equal("excerpt" in ev, false);
      assert.equal("headers" in ev, false);

      for (const secret of [
        apiKey,
        secretKey,
        "private.example",
        "leak-token-xyz",
        "SENSITIVE_PROMPT_TEXT",
        "PRIVATE_EXCERPT",
        "Bearer abc",
      ]) {
        assert.ok(!capturedBody.includes(secret), `payload leaked: ${secret}`);
        assert.ok(!JSON.stringify(result).includes(secret), `result leaked: ${secret}`);
      }

      const parsed = JSON.parse(capturedBody) as {
        resourceSpans: Array<{
          scopeSpans: Array<{
            spans: Array<{ attributes: Array<{ key: string; value: Record<string, unknown> }> }>;
          }>;
        }>;
      };
      const rootAttrs = attrMap(parsed.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes);
      assert.equal(rootAttrs.get("sift.run_id"), "redacted");
    },
  );
});

test("redacts a runId that equals the configured API key even if regex-safe", async () => {
  const apiKey = "fi1234567890abcdef";
  let capturedBody = "";

  await withMockedEnvAndFetch(
    configuredEnv({ FI_API_KEY: apiKey }),
    async (_input, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(null, { status: 200 });
    },
    async () => {
      const telemetry = createTelemetry(apiKey);
      const result = await telemetry.finish();
      assert.equal(result.status, "sent");
      assert.ok(!capturedBody.includes(apiKey));
      assert.ok(!JSON.stringify(result).includes(apiKey));
    },
  );
});

test("caps recorded spans at 256 and records sift.dropped_spans on the root span", async () => {
  let capturedBody = "";
  await withMockedEnvAndFetch(
    configuredEnv(),
    async (_input, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(null, { status: 200 });
    },
    async () => {
      const telemetry = createTelemetry("run:cap-check");
      for (let i = 0; i < 260; i += 1) {
        telemetry.span({
          action: "fetch",
          startMs: 1_700_000_000_000 + i,
          endMs: 1_700_000_000_001 + i,
          status: "ok",
          count: 1.9,
        });
      }
      const result = await telemetry.finish();
      assert.equal(result.status, "sent");
      assert.equal(result.events.length, 256);
      assert.equal((result.events[0] as { count?: number }).count, 1);

      const parsed = JSON.parse(capturedBody) as {
        resourceSpans: Array<{
          scopeSpans: Array<{
            spans: Array<{ attributes: Array<{ key: string; value: Record<string, unknown> }> }>;
          }>;
        }>;
      };
      const spans = parsed.resourceSpans[0]!.scopeSpans[0]!.spans;
      assert.equal(spans.length, 257); // 1 root + 256 children
      const rootAttrs = attrMap(spans[0]!.attributes);
      assert.equal(rootAttrs.get("sift.span_count"), "256");
      assert.equal(rootAttrs.get("sift.dropped_spans"), "4");
    },
  );
});

test("finish is idempotent and ignores spans added after finish", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(
    configuredEnv(),
    async () => {
      calls += 1;
      return new Response(null, { status: 202 });
    },
    async () => {
      const telemetry = createTelemetry("run:idempotent");
      telemetry.span({
        action: "plan",
        startMs: 1_700_000_000_000,
        endMs: 1_700_000_000_050,
        status: "ok",
      });

      const firstPromise = telemetry.finish();
      telemetry.span({
        action: "search",
        startMs: 1_700_000_000_060,
        endMs: 1_700_000_000_090,
        status: "ok",
      });
      const second = await telemetry.finish();
      const first = await firstPromise;

      assert.equal(calls, 1);
      assert.deepEqual(second, first);
      assert.equal(first.events.length, 1);

      // Mutating returned events must not affect subsequent finish() reads
      (first.events[0] as Record<string, unknown>).action = "tampered";
      first.events.push({ extra: true });
      const third = await telemetry.finish();
      assert.equal(calls, 1);
      assert.equal(third.events.length, 1);
      assert.equal((third.events[0] as Record<string, unknown>).action, "plan");
    },
  );
});

test("maps HTTP errors and network failures to failed without throwing or leaking secrets", async () => {
  for (const statusCode of [400, 401, 413, 500]) {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => new Response("secret backend error text", { status: statusCode }),
      async () => {
        const telemetry = createTelemetry(`run:http-${statusCode}`);
        telemetry.span({
          action: "verify",
          startMs: 1_700_000_000_000,
          endMs: 1_700_000_000_010,
          status: "ok",
        });
        const result = await telemetry.finish();
        assert.equal(result.status, "failed");
        assert.equal(result.traceId, telemetry.traceId);
        assert.ok(!JSON.stringify(result).includes("secret backend error text"));
        assert.ok(!JSON.stringify(result).includes("test-fi-api-key-value"));
      },
    );
  }

  await withMockedEnvAndFetch(
    configuredEnv(),
    async () => {
      throw new TypeError("network down test-fi-secret-key-value");
    },
    async () => {
      const telemetry = createTelemetry("run:net-err");
      const result = await telemetry.finish();
      assert.equal(result.status, "failed");
      assert.ok(!JSON.stringify(result).includes("test-fi-secret-key-value"));
    },
  );
});

test("aborts and returns failed when export exceeds timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let aborted = false;

  try {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          assert.ok(signal instanceof AbortSignal);
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        }),
      async () => {
        const telemetry = createTelemetry("run:timeout");
        const finishPromise = telemetry.finish();
        t.mock.timers.tick(5_000);
        const result = await finishPromise;
        assert.equal(aborted, true);
        assert.equal(result.status, "failed");
      },
    );
  } finally {
    t.mock.timers.reset();
  }
});

test("rejects FI_PROJECT_NAME with control characters or excessive length without calling fetch", async () => {
  for (const badProject of ["bad\nname", "x".repeat(129)]) {
    let calls = 0;
    await withMockedEnvAndFetch(
      configuredEnv({ FI_PROJECT_NAME: badProject }),
      async () => {
        calls += 1;
        return new Response(null, { status: 200 });
      },
      async () => {
        const telemetry = createTelemetry("run:bad-project");
        const result = await telemetry.finish();
        assert.equal(calls, 0);
        assert.equal(result.status, "failed");
      },
    );
  }
});

test("returns failed for OTLP 200 responses with rejected spans without leaking response contents", async () => {
  const secretMsg = "SECRET_COLLECTOR_REJECTION_DETAIL";
  const cases: Array<{ name: string; body: unknown }> = [
    { name: "numeric partialSuccess.rejectedSpans", body: { partialSuccess: { rejectedSpans: 2 } } },
    {
      name: "numeric rejection with errorMessage",
      body: { partialSuccess: { rejectedSpans: 1, errorMessage: secretMsg } },
    },
    { name: "string partialSuccess.rejectedSpans", body: { partialSuccess: { rejectedSpans: "2" } } },
    {
      name: "large int64 string rejectedSpans",
      body: { partialSuccess: { rejectedSpans: "9007199254740993" } },
    },
    { name: "snake_case numeric rejected_spans", body: { partial_success: { rejected_spans: 2 } } },
    { name: "snake_case string rejected_spans", body: { partial_success: { rejected_spans: "3" } } },
  ];

  for (const testCase of cases) {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => Response.json(testCase.body, { status: 200 }),
      async () => {
        const telemetry = createTelemetry("run:rejected-spans");
        telemetry.span({
          action: "verify",
          startMs: 1_700_000_000_000,
          endMs: 1_700_000_000_010,
          status: "ok",
        });
        const result = await telemetry.finish();
        assert.equal(result.status, "failed", testCase.name);
        const serialized = JSON.stringify(result);
        assert.ok(!serialized.includes(secretMsg), `${testCase.name} leaked errorMessage`);
        assert.ok(!serialized.includes("test-fi-api-key-value"), `${testCase.name} leaked key`);
      },
    );
  }
});

test("accepts valid OTLP empty object, zero rejections, and empty bodies", async () => {
  const warningMsg = "INTERNAL_COLLECTOR_WARNING_TEXT";
  const cases: Array<{ name: string; buildResponse: () => Response }> = [
    { name: "JSON {}", buildResponse: () => Response.json({}, { status: 200 }) },
    {
      name: "JSON {} with charset",
      buildResponse: () =>
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
    },
    {
      name: "JSON {} as default text/plain",
      buildResponse: () => new Response("{}", { status: 200 }),
    },
    {
      name: "empty partialSuccess",
      buildResponse: () => Response.json({ partialSuccess: {} }, { status: 200 }),
    },
    {
      name: "numeric zero rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: 0 } }, { status: 200 }),
    },
    {
      name: "string zero rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: "0" } }, { status: 200 }),
    },
    {
      name: "zero rejections with warning errorMessage",
      buildResponse: () =>
        Response.json(
          { partialSuccess: { rejectedSpans: 0, errorMessage: warningMsg } },
          { status: 200 },
        ),
    },
    {
      name: "snake_case zero rejected_spans",
      buildResponse: () =>
        Response.json({ partial_success: { rejected_spans: 0 } }, { status: 200 }),
    },
    {
      name: "snake_case string zero rejected_spans",
      buildResponse: () =>
        Response.json({ partial_success: { rejected_spans: "0" } }, { status: 200 }),
    },
    {
      name: "empty string body without JSON content-type",
      buildResponse: () => new Response("", { status: 200 }),
    },
    {
      name: "204 no content",
      buildResponse: () => new Response(null, { status: 204 }),
    },
    {
      name: "chunked valid OTLP response",
      buildResponse: () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('{"partialSuccess":'));
            controller.enqueue(encoder.encode('{"rejectedSpans":"0"}}'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    },
  ];

  for (const testCase of cases) {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => testCase.buildResponse(),
      async () => {
        const telemetry = createTelemetry("run:valid-otlp");
        const result = await telemetry.finish();
        assert.equal(result.status, "sent", testCase.name);
        assert.ok(!JSON.stringify(result).includes(warningMsg), `${testCase.name} leaked warning`);
      },
    );
  }
});

test("returns failed for malformed or non-OTLP 200 response bodies without leaking contents", async () => {
  const secretText = "LEAK_GUARD_NON_OTLP_BODY";
  const cases: Array<{ name: string; buildResponse: () => Response }> = [
    {
      name: "truncated JSON",
      buildResponse: () =>
        new Response(`{"partialSuccess": "${secretText}`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    },
    {
      name: "empty application/json body",
      buildResponse: () =>
        new Response("", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    },
    {
      name: "plain text ok",
      buildResponse: () => new Response(`ok ${secretText}`, { status: 200 }),
    },
    {
      name: "whitespace only",
      buildResponse: () => new Response("   ", { status: 200 }),
    },
    {
      name: "HTML page",
      buildResponse: () =>
        new Response(`<html><body>${secretText}</body></html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    },
    {
      name: "JSON {} with text/html content-type",
      buildResponse: () =>
        new Response("{}", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    },
    {
      name: "JSON {} with protobuf content-type",
      buildResponse: () =>
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/x-protobuf" },
        }),
    },
    {
      name: "JSON null",
      buildResponse: () =>
        new Response("null", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    },
    {
      name: "JSON boolean",
      buildResponse: () => Response.json(true, { status: 200 }),
    },
    {
      name: "JSON string",
      buildResponse: () => Response.json(secretText, { status: 200 }),
    },
    {
      name: "JSON array",
      buildResponse: () => Response.json([secretText], { status: 200 }),
    },
    {
      name: "non-OTLP object",
      buildResponse: () => Response.json({ ok: true, message: secretText }, { status: 200 }),
    },
    {
      name: "extra top-level key",
      buildResponse: () =>
        Response.json({ partialSuccess: {}, extra: secretText }, { status: 200 }),
    },
    {
      name: "duplicate camel and snake partialSuccess",
      buildResponse: () =>
        Response.json({ partialSuccess: {}, partial_success: {} }, { status: 200 }),
    },
    {
      name: "null partialSuccess",
      buildResponse: () => Response.json({ partialSuccess: null }, { status: 200 }),
    },
    {
      name: "array partialSuccess",
      buildResponse: () => Response.json({ partialSuccess: [] }, { status: 200 }),
    },
    {
      name: "unknown key inside partialSuccess",
      buildResponse: () =>
        Response.json({ partialSuccess: { unexpected: secretText } }, { status: 200 }),
    },
    {
      name: "duplicate camel and snake rejectedSpans",
      buildResponse: () =>
        Response.json(
          { partialSuccess: { rejectedSpans: 0, rejected_spans: 0 } },
          { status: 200 },
        ),
    },
    {
      name: "negative rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: -1 } }, { status: 200 }),
    },
    {
      name: "fractional rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: 0.5 } }, { status: 200 }),
    },
    {
      name: "leading zero string rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: "00" } }, { status: 200 }),
    },
    {
      name: "non-numeric string rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: "abc" } }, { status: 200 }),
    },
    {
      name: "boolean rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: false } }, { status: 200 }),
    },
    {
      name: "null rejectedSpans",
      buildResponse: () =>
        Response.json({ partialSuccess: { rejectedSpans: null } }, { status: 200 }),
    },
    {
      name: "non-string errorMessage",
      buildResponse: () =>
        Response.json({ partialSuccess: { errorMessage: 123 } }, { status: 200 }),
    },
    {
      name: "invalid UTF-8 bytes",
      buildResponse: () =>
        new Response(new Uint8Array([0xff, 0xfe]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    },
  ];

  for (const testCase of cases) {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => testCase.buildResponse(),
      async () => {
        const telemetry = createTelemetry("run:malformed-otlp");
        const result = await telemetry.finish();
        assert.equal(result.status, "failed", testCase.name);
        assert.ok(!JSON.stringify(result).includes(secretText), `${testCase.name} leaked body`);
      },
    );
  }
});

test("bounds oversized response reads and cancels the stream", async () => {
  // Streaming response exceeding 64 KiB without Content-Length
  let streamCanceled = false;
  let chunksProduced = 0;
  await withMockedEnvAndFetch(
    configuredEnv(),
    async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksProduced += 1;
          controller.enqueue(new Uint8Array(32 * 1024).fill(0x20));
        },
        cancel() {
          streamCanceled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const telemetry = createTelemetry("run:oversize-stream");
      const result = await telemetry.finish();
      assert.equal(result.status, "failed");
      assert.equal(streamCanceled, true);
      assert.ok(chunksProduced <= 4, `expected bounded read, got ${chunksProduced} chunks`);
    },
  );

  // Oversized Content-Length cancels without pulling stream chunks
  let pulled = false;
  let headerCanceled = false;
  await withMockedEnvAndFetch(
    configuredEnv(),
    async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull() {
            pulled = true;
          },
          cancel() {
            headerCanceled = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": "65537",
        },
      });
    },
    async () => {
      const telemetry = createTelemetry("run:oversize-header");
      const result = await telemetry.finish();
      assert.equal(result.status, "failed");
      assert.equal(pulled, false);
      assert.equal(headerCanceled, true);
    },
  );

  // Malformed Content-Length fails closed without reading
  let malformedCanceled = false;
  await withMockedEnvAndFetch(
    configuredEnv(),
    async () => {
      const stream = new ReadableStream<Uint8Array>({
        cancel() {
          malformedCanceled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": "not-a-number",
        },
      });
    },
    async () => {
      const telemetry = createTelemetry("run:bad-content-length");
      const result = await telemetry.finish();
      assert.equal(result.status, "failed");
      assert.equal(malformedCanceled, true);
    },
  );
});

test("aborts and returns failed when response body reading stalls past timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let canceled = false;

  try {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => {
        const stream = new ReadableStream<Uint8Array>({
          start() {
            // Never enqueue or close
          },
          cancel() {
            canceled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      async () => {
        const telemetry = createTelemetry("run:body-timeout");
        const finishPromise = telemetry.finish();
        // Yield once so fetch resolves and body reading starts before ticking
        await Promise.resolve();
        await Promise.resolve();
        t.mock.timers.tick(5_000);
        const result = await finishPromise;
        assert.equal(canceled, true);
        assert.equal(result.status, "failed");
      },
    );
  } finally {
    t.mock.timers.reset();
  }
});

test("returns failed without hanging when non-OK response body cancel stalls past timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  try {
    await withMockedEnvAndFetch(
      configuredEnv(),
      async () => {
        const stream = new ReadableStream<Uint8Array>({
          cancel() {
            return new Promise<void>(() => {
              // Never resolve cancel
            });
          },
        });
        return new Response(stream, { status: 500 });
      },
      async () => {
        const telemetry = createTelemetry("run:cancel-timeout");
        const finishPromise = telemetry.finish();
        await Promise.resolve();
        await Promise.resolve();
        t.mock.timers.tick(5_000);
        const result = await finishPromise;
        assert.equal(result.status, "failed");
      },
    );
  } finally {
    t.mock.timers.reset();
  }
});
