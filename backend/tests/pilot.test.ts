import test from "node:test";
import assert from "node:assert/strict";
import { pilot } from "../src/pilot.ts";
test("invalid prompts and history fail before Codex invocation", async () => {
  for (const data of [
    { input: "", history: [] },
    { input: "x", history: [{}] },
    { input: "x".repeat(1001), history: [] },
  ]) {
    await assert.rejects(pilot(JSON.stringify(data)), /invalid/);
  }
});
