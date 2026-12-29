import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  BuiltinActionType,
  Renderer,
  createParser,
  createStreamingParser,
} from "@openuidev/react-lang";
import {
  MAX_HISTORY_ENTRY_CHARS,
  MAX_HISTORY_TURNS,
  MAX_LIBRARY_PROMPT_CHARS,
  MAX_STREAM_CHARS,
  OPENUI_ENDPOINT,
  buildOpenUIHistory,
  buildOpenUIPayload,
  formatOpenUIActionMessage,
  hasMarkdownFence,
  isAbortError,
  streamOpenUI,
} from "../src/openuiProtocol.ts";

let viteServer;
let libMod;

test.before(async () => {
  viteServer = await createServer({
    logLevel: "error",
    server: { middlewareMode: true },
  });
  libMod = await viteServer.ssrLoadModule("/src/openuiLibrary.tsx");
});

test.after(async () => {
  await viteServer?.close();
});

const FULL_MOCK_PROGRAM = [
  'root = Stack([head, lead, metrics, secVisuals, secCompare, secFlow, quote, caveat, choice, prefs, actions], "md")',
  'head = Text("K2-18 b evidence brief", "heading")',
  'lead = Text("Illustrative view separating published papers from underlying observations.", "lead")',
  "metrics = MetricRow([m1, m2, m3])",
  'm1 = Metric("Papers", "2", "illustrative", "Published accounts")',
  'm2 = Metric("Shared transits", "1", "overlap", "Reused input", true)',
  'm3 = Metric("Independent runs", "0", "gap", "Missing replication")',
  'secVisuals = Section([cols, spark, breakdown, tbl], "Quantitative summary", "Illustrative")',
  'cols = Columns([bar, line], "2")',
  'bar = BarChart("Evidence layers", [{label: "Papers", value: 2}, {label: "Analyses", value: 2}, {label: "Transits", value: 1, highlight: true}], "items", "horizontal", "Illustrative counts")',
  'line = LineChart("Claimed vs independent", [{name: "Claimed", points: [{x: "2023", y: 2}, {x: "2025", y: 3}], accent: true}, {name: "Independent", points: [{x: "2023", y: 1}, {x: "2025", y: 1}]}], "count", "Illustrative series")',
  'spark = SparkCompare("Overlap check", "Shared dataset", 1, "Unique datasets", 0, "transits")',
  'breakdown = BreakdownBar("Route status", [{label: "Reused data", value: 2, accent: true}, {label: "Independent", value: 0}], "routes")',
  'tbl = Table(["Layer", "Count", "Verified"], [["Papers", 2, false], ["Transits", 1, false]], "Layer counts", "Unverified illustrative table")',
  'secCompare = Section([comp], "Original vs reanalysis", "Methods")',
  'comp = Comparison("Key assumptions", "Original", "Reanalysis", [{criterion: "Transit", left: "MIRI run", right: "Same MIRI run", advantage: "tie"}, {criterion: "Conclusion", left: "Stronger hint", right: "More cautious", advantage: "right"}], "Illustrative", "Illustrative")',
  'secFlow = Section([timeline, steps], "Sequence & next checks", "Chronology")',
  'timeline = Timeline([{date: "Step 1", label: "Initial analysis", detail: "Reported candidate signal", status: "accent"}, {date: "Step 2", label: "Reanalysis", detail: "Reused same transit", status: "caution"}], "Illustrative sequence")',
  'steps = Steps([{title: "Check program ID", detail: "Confirm whether observations overlap", status: "done"}, {title: "Seek new transit", detail: "Requires independent data", status: "blocked"}], "Verification plan")',
  'quote = Quote("<script>alert(1)</script> Illustrative paraphrase only", "Model draft", "Unanchored", "illustrative")',
  'caveat = Callout("Not verified evidence", "All values in this generated mock are illustrative only.", "caution")',
  'choice = ChoiceGroup("Which stress test should we run next?", [{label: "Hide original paper", description: "Test attribution survival"}, {label: "Exclude shared transit", description: "Check remaining empirical routes"}], "Choose one option to continue.")',
  'prefs = PreferenceForm("View preferences", [{id: "focus", label: "Focus", kind: "chips", options: ["Overlap", "Methods"], defaultValue: "Overlap"}, {id: "detail", label: "Depth", kind: "select", options: ["Concise", "Detailed"], defaultValue: "Concise"}, {id: "showGaps", label: "Show gaps", kind: "checkbox", defaultValue: "true"}, {id: "note", label: "Question", kind: "text", placeholder: "Optional note"}], "Explicit user submit only", "Apply preferences")',
  'actions = ActionBar([{label: "Show timeline only", prompt: "Render a compact Timeline view.", variant: "secondary"}])',
].join("\n");

test("libraryPrompt obeys size budget, syntax clarity, and disables tool execution", () => {
  const prompt = libMod.SIFT_OPENUI_LIBRARY_PROMPT;
  assert.ok(typeof prompt === "string" && prompt.length > 500);
  assert.ok(
    prompt.length <= MAX_LIBRARY_PROMPT_CHARS,
    `prompt length ${prompt.length} exceeds ${MAX_LIBRARY_PROMPT_CHARS}`,
  );
  assert.match(prompt, /root = Stack/);
  assert.match(prompt, /POSITIONAL/i);
  assert.match(prompt, /illustrative|unverified/i);
  assert.doesNotMatch(prompt, /## Data Queries|## Tool Calls|toolProvider/i);
});

test("every example in SIFT_OPENUI_EXAMPLES parses cleanly with OpenUI parser", () => {
  const parser = createParser(libMod.siftOpenUILibrary.toJSONSchema(), "Stack");
  for (const [idx, example] of libMod.SIFT_OPENUI_EXAMPLES.entries()) {
    const res = parser.parse(example);
    assert.ok(res.root, `Example ${idx} should yield a valid root`);
    const errors = res.meta?.errors ?? [];
    assert.deepEqual(errors, [], `Example ${idx} produced parser errors: ${JSON.stringify(errors)}`);
  }
});

test("deterministic chunked OpenUI stream parses progressively and renders safely", async () => {
  const chunks = [];
  const step = 37;
  for (let i = 0; i < FULL_MOCK_PROGRAM.length; i += step) {
    chunks.push(FULL_MOCK_PROGRAM.slice(i, i + step));
  }

  const encoder = new TextEncoder();
  let capturedRequest = null;
  const mockFetch = async (url, init) => {
    capturedRequest = { url, init };
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  };

  const deltas = [];
  const streamingParser = createStreamingParser(
    libMod.siftOpenUILibrary.toJSONSchema(),
    "Stack",
  );
  let lastParsed = null;

  const finalText = await streamOpenUI({
    input: "Compare K2-18 b evidence layers with a chart and follow-up question",
    history: ['{"user":"hi","openui":"root = Stack([])"}'],
    libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
    fetchImpl: mockFetch,
    onDelta: (delta, accumulated) => {
      deltas.push(delta);
      lastParsed = streamingParser.push(delta);
      assert.ok(accumulated.length >= delta.length);
    },
  });

  assert.equal(capturedRequest.url, OPENUI_ENDPOINT);
  assert.equal(capturedRequest.init.method, "POST");
  assert.equal(capturedRequest.init.headers["Content-Type"], "application/json");
  const body = JSON.parse(capturedRequest.init.body);
  assert.deepEqual(Object.keys(body).sort(), ["history", "input", "libraryPrompt"]);
  assert.ok(deltas.length > 5, "should receive multiple streamed chunks");
  assert.equal(finalText, FULL_MOCK_PROGRAM);
  assert.ok(lastParsed?.root, "streaming parser should finish with valid root");
  assert.deepEqual(lastParsed.meta?.errors ?? [], []);

  // SSR render using the real OpenUI Renderer
  const html = renderToStaticMarkup(
    React.createElement(Renderer, {
      response: finalText,
      library: libMod.siftOpenUILibrary,
      isStreaming: false,
      onAction: () => {},
    }),
  );

  assert.ok(html.includes("K2-18 b evidence brief"));
  assert.ok(html.includes("Evidence layers"));
  assert.ok(html.includes("Which stress test should we run next?"));
  assert.ok(html.includes("Hide original paper"));
  assert.ok(html.includes("View preferences"));
  assert.ok(html.includes("Apply preferences"));
  assert.ok(html.includes("oui-sr-only"), "charts should expose accessible table alternatives");
  // Untrusted markup must be escaped, never rendered as raw <script>
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("streamOpenUI decodes split multi-byte UTF-8 characters safely", async () => {
  const text = 'root = Stack([t])\nt = Text("K2-18 b — naïve café • 2×", "body")';
  const bytes = new TextEncoder().encode(text);
  const emDashIdx = bytes.indexOf(0xe2);
  assert.ok(emDashIdx > 0);
  const parts = [bytes.slice(0, emDashIdx + 1), bytes.slice(emDashIdx + 1)];

  const mockFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const p of parts) controller.enqueue(p);
          controller.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );

  const out = await streamOpenUI({
    input: "utf8 check",
    history: [],
    libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
    fetchImpl: mockFetch,
    onDelta: () => {},
  });
  assert.equal(out, text);
});

test("buildOpenUIHistory filters to 4 Codex-only turns each <= 4000 chars", () => {
  const huge = "x".repeat(6000);
  const turns = [
    { mode: "sample", input: "sample turn should be excluded", status: "done" },
    { mode: "agui", input: "agui turn should be excluded", status: "done" },
    { mode: "openui", input: "turn 1", response: huge, status: "done" },
    { mode: "openui", input: "turn 2", response: "root = Stack([])", status: "done" },
    { mode: "openui", input: "turn 3", response: "root = Stack([])", status: "error" },
    { mode: "openui", input: "turn 4", response: "root = Stack([])", status: "streaming" },
    { mode: "openui", input: "turn 5", response: "root = Stack([])", reply: "Option A", status: "done" },
    { mode: "openui", input: "turn 6", response: "root = Stack([])", status: "done" },
    { mode: "openui", input: "turn 7", response: "root = Stack([])", status: "stopped" },
  ];

  const history = buildOpenUIHistory(turns);
  assert.equal(history.length, MAX_HISTORY_TURNS);
  for (const entry of history) {
    assert.ok(entry.length <= MAX_HISTORY_ENTRY_CHARS);
    assert.ok(!entry.includes("sample turn"));
    assert.ok(!entry.includes("agui turn"));
  }
  const parsedLast = JSON.parse(history[history.length - 1]);
  assert.equal(parsedLast.user, "turn 7");
  assert.equal(parsedLast.status, "stopped");
  assert.ok(history.some((h) => h.includes("Option A")));
});

test("buildOpenUIPayload rejects empty input and oversized libraryPrompt", () => {
  assert.throws(() =>
    buildOpenUIPayload({
      input: "   ",
      history: [],
      libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
    }),
  );
  assert.throws(() =>
    buildOpenUIPayload({
      input: "hi",
      history: [],
      libraryPrompt: "a".repeat(MAX_LIBRARY_PROMPT_CHARS + 1),
    }),
  );
});

test("formatOpenUIActionMessage allows ContinueConversation and blocks OpenUrl/unknown", () => {
  const blocked = formatOpenUIActionMessage({
    type: BuiltinActionType.OpenUrl,
    humanFriendlyMessage: "Open link",
    params: { url: "https://evil.example" },
  });
  assert.equal(blocked, null);

  const unknown = formatOpenUIActionMessage({
    type: "exec_shell",
    humanFriendlyMessage: "Run command",
    params: {},
  });
  assert.equal(unknown, null);

  const allowed = formatOpenUIActionMessage({
    type: BuiltinActionType.ContinueConversation,
    humanFriendlyMessage: "Overlap · Concise",
    params: {
      question: "View preferences",
      prompt: "Apply these preferences to the next view.",
    },
    formState: { focus: "Overlap", showGaps: true },
  });
  assert.ok(allowed);
  assert.equal(allowed.label, "Overlap · Concise");
  assert.match(allowed.input, /View preferences/);
  assert.match(allowed.input, /focus=Overlap/);
  assert.match(allowed.input, /showGaps=yes/);
});

test("streamOpenUI handles abort, HTTP errors, and oversized stream limit", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      streamOpenUI({
        input: "stop me",
        history: [],
        libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
        signal: ac.signal,
        fetchImpl: async () => new Response("never"),
        onDelta: () => {},
      }),
    (err) => isAbortError(err),
  );

  await assert.rejects(
    () =>
      streamOpenUI({
        input: "fail me",
        history: [],
        libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
        fetchImpl: async () => new Response("Backend busy", { status: 503 }),
        onDelta: () => {},
      }),
    /503.*Backend busy/,
  );

  const tooBig = "a".repeat(MAX_STREAM_CHARS + 10);
  await assert.rejects(
    () =>
      streamOpenUI({
        input: "huge",
        history: [],
        libraryPrompt: libMod.SIFT_OPENUI_LIBRARY_PROMPT,
        fetchImpl: async () =>
          new Response(tooBig, {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          }),
        onDelta: () => {},
      }),
    /exceeded/,
  );
});

test("malformed syntax, unknown components, and markdown fences are flagged cleanly", () => {
  const parser = createParser(libMod.siftOpenUILibrary.toJSONSchema(), "Stack");
  const fenced = '```openui\nroot = Stack([t])\nt = Text("hi")\n```';
  assert.equal(hasMarkdownFence(fenced), true);

  const bad = 'root = UnknownScriptWidget("run")';
  const res = parser.parse(bad);
  assert.ok((res.meta?.errors?.length ?? 0) > 0 || !res.root);

  const partial = 'root = Stack([t])\nt = Text("still streamin';
  const partialRes = parser.parse(partial);
  assert.ok(partialRes !== null);
});

test("automatic OpenUI devtools mount is disabled before App loads in main.tsx", async () => {
  const { readFile } = await import("node:fs/promises");
  const flag = Symbol.for("openui.devtools.autoMount");
  const prev = globalThis[flag];
  delete globalThis[flag];
  try {
    await import("../src/disableOpenUIDevtools.ts");
    assert.equal(globalThis[flag], true);
  } finally {
    if (prev === undefined) delete globalThis[flag];
    else globalThis[flag] = prev;
  }

  const mainSource = await readFile(
    new URL("../src/main.tsx", import.meta.url),
    "utf8",
  );
  const disableIdx = mainSource.indexOf('import "./disableOpenUIDevtools"');
  const appIdx = mainSource.indexOf('import App from "./App"');
  assert.ok(disableIdx >= 0, "main.tsx must import ./disableOpenUIDevtools");
  assert.ok(
    appIdx > disableIdx,
    "main.tsx must import ./disableOpenUIDevtools before ./App",
  );
});
