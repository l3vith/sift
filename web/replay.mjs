import { readFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert/strict";
import { receipt } from "./src/replay.ts";
try {
  const saved = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const expected = receipt(saved.plan, saved.excluded);
  deepStrictEqual(saved, expected);
  console.log(
    "Sample dependencies and fact decisions match the local reference. Scientific claims were not reverified.",
    expected.scenario,
  );
} catch {
  console.error(
    "Replay failed. Check the receipt path, version, plan, evidence and outcomes.",
  );
  process.exitCode = 1;
}
