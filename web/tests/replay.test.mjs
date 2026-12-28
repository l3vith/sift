import test from "node:test";
import assert from "node:assert/strict";
import { receipt } from "../src/replay.ts";
const plan = { setup: false, other: true };
test("Two analyses share one MIRI transit. Removing data differs from hiding a report.", () => {
  const { baseline, scenario } = receipt(plan, ["obs:miri-2722"]);
  assert.equal(baseline.observations, 1);
  assert.equal(baseline.usable, 2);
  assert.equal(scenario.documents, 2);
  assert.deepEqual(
    scenario.routes.map((r) => r.state),
    ["Requires reanalysis", "Requires reanalysis"],
  );
  const hidden = receipt(plan, ["src:original"]).scenario;
  assert.equal(hidden.usable, 1);
  assert.equal(hidden.observations, 1);
  assert.equal(hidden.documents, 1);
  assert.throws(() => receipt(plan, ["unknown"]));
});
test("An omitted fact is not an unverified claim", () => {
  const sample = receipt(plan, []);
  const setup = sample.evidence.find((n) => n.factId === "setup");
  assert.equal(setup.verification, "verified");
  assert.equal(setup.retention, "dropped");
  assert.deepEqual(sample, receipt(plan, []));
});
test("Receipt survives JSON export with missing optional fields", () => {
  for (const earlyFilter of [true, false]) {
    const record = receipt({ ...plan, earlyFilter }, ["obs:miri-2722"]);
    assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  }
});
