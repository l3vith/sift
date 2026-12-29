import test from "node:test";
import assert from "node:assert/strict";
import { readCall, sample, answer } from "../src/pilotEvents.ts";
test("clarification and matching result", () => {
  for (const prompt of ["ask me first", "what if"]) {
    const q = sample(prompt, "a");
    assert.equal(q.name, "ask");
    for (const choice of q.options) {
      const result = answer("a", choice);
      assert.equal(result.toolCallId, "a");
      assert.equal(sample(result.content, "b").view, choice);
    }
  }
});
test("reject mismatched tool calls and unknown widgets", () => {
  const start = {
    type: "TOOL_CALL_START",
    toolCallId: "a",
    toolCallName: "visualize",
  };
  const args = {
    type: "TOOL_CALL_ARGS",
    toolCallId: "a",
    delta: '{"view":"Chart"}',
  };
  const end = { type: "TOOL_CALL_END", toolCallId: "a" };
  assert.throws(() => readCall([start, args, { ...end, toolCallId: "b" }]));
  assert.throws(() =>
    readCall([start, { ...args, delta: '{"view":"html"}' }, end]),
  );
});

test("choose visuals without format instructions", () => {
  assert.equal(sample("How many papers?", "a").view, "Chart");
  assert.equal(sample("Are the studies independent?", "b").view, "Graph");
  assert.equal(sample("Show exact values", "c").view, "Table");
  assert.equal(sample("What if we remove evidence?", "d").name, "ask");
});
