import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SCRIPT_PATH = join(__dirname, "..", "src", "bridge.js");
const BRIDGE_SOURCE = await readFile(BRIDGE_SCRIPT_PATH, "utf8");

function loadBridgeSandbox({
  origin = "tauri://localhost",
  location,
  invokeHandler,
  nativeFetch,
}) {
  const callbacks = new Map();
  let nextCallbackId = 1;
  const unregistered = [];

  const internals = {
    invoke: invokeHandler ?? (async () => ({ status: 200, contentType: "application/json", body: "[]" })),
    transformCallback(fn) {
      const id = nextCallbackId++;
      callbacks.set(id, fn);
      return id;
    },
    unregisterCallback(id) {
      unregistered.push(id);
      callbacks.delete(id);
    },
  };

  const sandboxWindow = {
    location: location ?? { origin },
    __TAURI_INTERNALS__: internals,
    fetch: nativeFetch ?? (async () => new Response("native", { status: 200 })),
  };

  const context = vm.createContext({
    window: sandboxWindow,
    URL,
    Headers,
    Request,
    Response,
    ReadableStream,
    TextEncoder,
    TextDecoder,
    DOMException,
    AbortController,
    Object,
    Promise,
    Date,
    Math,
    Error,
    queueMicrotask,
  });

  vm.runInContext(BRIDGE_SOURCE, context, { filename: "bridge.js" });

  function extractChannelId(channel) {
    const serialized = channel.toJSON();
    assert.match(serialized, /^__CHANNEL__:\d+$/);
    return Number(serialized.split(":")[1]);
  }

  function sendChannelMessage(channel, message, index) {
    const cb = callbacks.get(extractChannelId(channel));
    assert.ok(cb, "channel callback must still be registered");
    cb({ message, index });
  }

  function endChannel(channel, index) {
    const cb = callbacks.get(extractChannelId(channel));
    if (cb) cb({ end: true, index });
  }

  return {
    window: sandboxWindow,
    callbacks,
    unregistered,
    sendChannelMessage,
    endChannel,
  };
}

test("ignores non-tauri origins so browser dev and remote pages stay untouched", async () => {
  for (const origin of ["http://localhost:1420", "http://127.0.0.1:1420", "https://example.com"]) {
    let nativeCalls = 0;
    let invokeCalls = 0;
    const { window } = loadBridgeSandbox({
      origin,
      nativeFetch: async () => {
        nativeCalls += 1;
        return new Response("native", { status: 200 });
      },
      invokeHandler: async () => {
        invokeCalls += 1;
        return {};
      },
    });
    const res = await window.fetch("/api/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(await res.text(), "native");
    assert.equal(nativeCalls, 1);
    assert.equal(invokeCalls, 0);
  }
});

test("only intercepts exact POST /api/pilot and /api/pilot/openui on same origin", async () => {
  let nativeCalls = 0;
  let invokeCalls = 0;
  const { window } = loadBridgeSandbox({
    nativeFetch: async () => {
      nativeCalls += 1;
      return new Response("passthrough", { status: 200 });
    },
    invokeHandler: async () => {
      invokeCalls += 1;
      return {};
    },
  });

  const passthroughCases = [
    ["/api/pilot", { method: "GET" }],
    ["/api/pilot/extra", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["/api/pilot?foo=1", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["/api/pilot/", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["/runs/execute/extra", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
    ["https://evil.example/api/pilot", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
  ];

  for (const [url, init] of passthroughCases) {
    const res = await window.fetch(url, init);
    assert.equal(await res.text(), "passthrough");
  }
  assert.equal(nativeCalls, passthroughCases.length);
  assert.equal(invokeCalls, 0);
});

test("routes exact live JSON endpoints and replays event streams through the cancellable channel", async () => {
  const calls = [];
  let eventChannel = null;
  const sandbox = loadBridgeSandbox({
    invokeHandler: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "live_request") {
        return { status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) };
      }
      if (cmd === "live_events_stream") {
        eventChannel = args.onEvent;
        queueMicrotask(() => {
          sandbox.sendChannelMessage(eventChannel, { event: "headers", data: { status: 200, contentType: "text/event-stream" } }, 0);
          sandbox.sendChannelMessage(eventChannel, { event: "chunk", data: "id: 2\nevent: research\n\ndata" }, 1);
          sandbox.sendChannelMessage(eventChannel, { event: "end" }, 2);
          sandbox.endChannel(eventChannel, 3);
        });
      }
    },
  });
  const edited = await sandbox.window.fetch("/runs/plan-1/plan", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ planRevision: 1 }),
  });
  assert.equal(edited.status, 200);
  assert.equal(calls[0].cmd, "live_request");
  assert.equal(calls[0].args.method, "PATCH");
  assert.equal(calls[0].args.path, "/runs/plan-1/plan");
  assert.equal(calls[0].args.body, JSON.stringify({ planRevision: 1 }));

  const history = await sandbox.window.fetch("/runs");
  assert.equal(history.status, 200);
  assert.equal(calls[1].args.method, "GET");
  assert.equal(calls[1].args.path, "/runs");

  const events = await sandbox.window.fetch("/runs/run%3Aagent-1/events?after=1");
  assert.equal(events.status, 200);
  assert.equal(await events.text(), "id: 2\nevent: research\n\ndata");
  assert.equal(calls[2].cmd, "live_events_stream");
  assert.equal(calls[2].args.path, "/runs/run:agent-1/events?after=1");
});

test("aborting live event replay closes the bridge stream", async () => {
  const cancelled = [];
  let activeChannel;
  let requestId = "";
  const sandbox = loadBridgeSandbox({
    invokeHandler: async (cmd, args) => {
      if (cmd === "live_events_stream") {
        requestId = args.requestId;
        activeChannel = args.onEvent;
        queueMicrotask(() => sandbox.sendChannelMessage(activeChannel, {
          event: "headers",
          data: { status: 200, contentType: "text/event-stream" },
        }, 0));
      } else if (cmd === "pilot_cancel") {
        cancelled.push(args.requestId);
        return true;
      }
    },
  });
  const controller = new AbortController();
  const response = await sandbox.window.fetch("/runs/run%3Aagent-1/events?after=2", { signal: controller.signal });
  const reader = response.body.getReader();
  controller.abort();
  await assert.rejects(() => reader.read(), (err) => err.name === "AbortError");
  assert.deepEqual(cancelled, [requestId]);
});

test("rejects non-application/json content-type and oversized bodies", async () => {
  let invokeCalls = 0;
  const { window } = loadBridgeSandbox({
    invokeHandler: async () => {
      invokeCalls += 1;
      return {};
    },
  });

  const wrongType = await window.fetch("/api/pilot", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: "{}",
  });
  assert.equal(wrongType.status, 403);
  assert.deepEqual(await wrongType.json(), { error: "Local chat only" });

  const tooBig = await window.fetch("/api/pilot/openui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "x".repeat(1024 * 1024 + 1),
  });
  assert.equal(tooBig.status, 413);
  assert.equal(invokeCalls, 0);
});

test("forwards POST /api/pilot via pilot_request preserving status and headers", async () => {
  let seen = null;
  const { window } = loadBridgeSandbox({
    invokeHandler: async (cmd, args) => {
      seen = { cmd, args };
      return {
        status: 200,
        contentType: "application/json; charset=utf-8",
        cacheControl: "no-store",
        xContentTypeOptions: "nosniff",
        body: '[{"type":"TOOL_CALL_START"}]',
      };
    },
  });

  const res = await window.fetch("/api/pilot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"input":"chart","history":[]}',
  });
  assert.equal(seen.cmd, "pilot_request");
  assert.equal(seen.args.body, '{"input":"chart","history":[]}');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await res.text(), '[{"type":"TOOL_CALL_START"}]');
});

test("streams POST /api/pilot/openui incrementally in order and cleans up callback", async () => {
  let activeChannel = null;
  const { window, callbacks, sendChannelMessage, endChannel } = loadBridgeSandbox({
    origin: "http://tauri.localhost",
    invokeHandler: async (cmd, args) => {
      assert.equal(cmd, "pilot_openui_stream");
      activeChannel = args.onEvent;
      queueMicrotask(() => {
        sendChannelMessage(
          activeChannel,
          {
            event: "headers",
            data: {
              status: 200,
              contentType: "text/plain; charset=utf-8",
              cacheControl: "no-store",
              xContentTypeOptions: "nosniff",
            },
          },
          0,
        );
        sendChannelMessage(activeChannel, { event: "chunk", data: "root = " }, 1);
      });
    },
  });

  const res = await window.fetch("/api/pilot/openui", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/plain" },
    body: '{"input":"hi","history":[],"libraryPrompt":"x"}',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  const first = await reader.read();
  assert.equal(first.done, false);
  assert.equal(decoder.decode(first.value), "root = ");

  // Send out-of-order chunk 3 then chunk 2 to verify channel reordering.
  sendChannelMessage(activeChannel, { event: "end" }, 4);
  sendChannelMessage(activeChannel, { event: "chunk", data: "→])" }, 3);
  sendChannelMessage(activeChannel, { event: "chunk", data: "Stack([" }, 2);
  endChannel(activeChannel, 5);

  const second = await reader.read();
  const third = await reader.read();
  const done = await reader.read();

  assert.equal(decoder.decode(second.value), "Stack([");
  assert.equal(decoder.decode(third.value), "→])");
  assert.equal(done.done, true);
  assert.equal(callbacks.size, 0, "callback should be unregistered after end");
});

test("returns clean JSON error before headers and errors stream after headers", async () => {
  const preStream = loadBridgeSandbox({
    invokeHandler: async (_cmd, args) => {
      queueMicrotask(() => {
        preStream.sendChannelMessage(
          args.onEvent,
          { event: "error", data: { status: 503, message: "Backend down", afterHeaders: false } },
          0,
        );
      });
    },
  });
  const res1 = await preStream.window.fetch("/api/pilot/openui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(res1.status, 503);
  assert.deepEqual(await res1.json(), { error: "Backend down" });

  let midChannel = null;
  const midStream = loadBridgeSandbox({
    invokeHandler: async (_cmd, args) => {
      midChannel = args.onEvent;
      queueMicrotask(() => {
        midStream.sendChannelMessage(
          midChannel,
          { event: "headers", data: { status: 200, contentType: "text/plain; charset=utf-8" } },
          0,
        );
        midStream.sendChannelMessage(midChannel, { event: "chunk", data: "partial" }, 1);
      });
    },
  });
  const res2 = await midStream.window.fetch("/api/pilot/openui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const reader = res2.body.getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), "partial");
  midStream.sendChannelMessage(
    midChannel,
    { event: "error", data: { status: 502, message: "Truncated stream", afterHeaders: true } },
    2,
  );
  await assert.rejects(() => reader.read(), /Truncated stream/);
});

test("forwards AbortSignal cancellation to pilot_cancel", async () => {
  const cancelled = [];
  let streamId = "";
  const { window, sendChannelMessage } = loadBridgeSandbox({
    invokeHandler: async (cmd, args) => {
      if (cmd === "pilot_openui_stream") {
        streamId = args.requestId;
        queueMicrotask(() => {
          sendChannelMessage(
            args.onEvent,
            { event: "headers", data: { status: 200, contentType: "text/plain; charset=utf-8" } },
            0,
          );
        });
      } else if (cmd === "pilot_cancel") {
        cancelled.push(args.requestId);
        return true;
      }
    },
  });

  const controller = new AbortController();
  const res = await window.fetch("/api/pilot/openui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  controller.abort();
  await assert.rejects(() => reader.read(), (err) => err.name === "AbortError");
  assert.deepEqual(cancelled, [streamId]);
});

test("handles WKWebView opaque origin 'null' strictly for tauri://localhost only", async () => {
  let invokeCalls = 0;
  const allowed = loadBridgeSandbox({
    location: { protocol: "tauri:", hostname: "localhost", port: "", origin: "null" },
    invokeHandler: async (cmd) => {
      assert.equal(cmd, "pilot_request");
      invokeCalls += 1;
      return { status: 200, contentType: "application/json", body: "[]" };
    },
  });
  const okRes = await allowed.window.fetch("/api/pilot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(okRes.status, 200);
  assert.equal(invokeCalls, 1);

  for (const deniedLoc of [
    { protocol: "file:", hostname: "", port: "", origin: "null" },
    { protocol: "tauri:", hostname: "evil.example", port: "", origin: "null" },
    { protocol: "tauri:", hostname: "localhost", port: "9999", origin: "null" },
  ]) {
    let deniedInvokes = 0;
    const denied = loadBridgeSandbox({
      location: deniedLoc,
      invokeHandler: async () => {
        deniedInvokes += 1;
        return {};
      },
    });
    const res = await denied.window.fetch("/api/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(await res.text(), "native");
    assert.equal(deniedInvokes, 0);
  }
});
