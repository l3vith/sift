import { readFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert/strict";
import { receipt } from "./src/replay.ts";
import { verifyLiveInvestigationReceipt } from "./src/liveReplay.ts";
try {
  const saved = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (saved && saved.receiptVersion === "sift.investigation.v1") {
    const result = verifyLiveInvestigationReceipt(saved);
    if (!result.ok) {
      console.error(`Live investigation replay failed. ${result.summary}`);
      process.exitCode = 1;
    } else {
      console.log(
        `Live investigation replay verified (${result.runId ?? "run"}). ${result.summary}`,
      );
    }
  } else {
    const expected = receipt(saved.plan, saved.excluded);
    deepStrictEqual(saved, expected);
    console.log(
      "Sample dependencies and fact decisions match the local reference. Scientific claims were not reverified.",
      expected.scenario,
    );
  }
} catch {
  console.error(
    "Replay failed. Check the receipt path, version, plan, evidence and outcomes.",
  );
  process.exitCode = 1;
}
