import test from "node:test";
import assert from "node:assert/strict";
import { receipt } from "../src/replay.ts";

test("version 1 retains the mixed-exclusion receipt and restore behavior", () => {
  const plan = { setup: true, other: false, earlyFilter: true };
  const baseline = receipt(plan, []);
  const mixed = receipt(plan, ["src:original", "obs:miri-2722", "src:original"]);

  assert.equal(mixed.version, 1);
  assert.deepEqual(mixed.excluded, ["obs:miri-2722", "src:original"]);
  assert.deepEqual(mixed.baseline, baseline.scenario);
  assert.deepEqual(mixed.scenario, {
    routes: [
      { source: "src:original", claim: "fact:miri", observation: "obs:miri-2722", state: "Hidden" },
      { source: "src:reanalysis", claim: "fact:reuse", observation: "obs:miri-2722", state: "Requires reanalysis" },
    ],
    documents: 1,
    usable: 0,
    observations: 0,
  });
  assert.deepEqual(mixed.evidence, baseline.evidence);
  assert.deepEqual(mixed.links, baseline.links);
  assert.deepEqual(receipt(plan, []), baseline);
});
