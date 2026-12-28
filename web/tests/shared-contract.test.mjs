import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  getValidatedSyntheticFixture,
  validateInvestigationSnapshot,
  validateSharedFixturesReport,
} from "../src/sharedContract.ts";
import {
  INVALID_SYNTHETIC_CASES,
  SECOND_SYNTHETIC_SNAPSHOT,
} from "../../shared/fixtures/index.ts";

test("shared synthetic fixture validates cleanly from web", () => {
  const result = getValidatedSyntheticFixture();
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.contractId, CONTRACT_ID);
  assert.equal(result.value.schemaVersion, SCHEMA_VERSION);
  assert.equal(result.value.run.mode, "fixture");

  const second = validateInvestigationSnapshot(SECOND_SYNTHETIC_SNAPSHOT);
  assert.equal(second.ok, true);
});

test("shared contract rejects invalid fixtures and dangling references from web", () => {
  const summary = validateSharedFixturesReport();
  assert.equal(summary.validPassed, true);
  assert.equal(summary.rejectedInvalidCases, summary.totalInvalidCases);

  for (const invalidCase of INVALID_SYNTHETIC_CASES) {
    const res = validateInvestigationSnapshot(invalidCase.snapshot);
    assert.equal(res.ok, false, `Expected ${invalidCase.name} to fail`);
    if (!res.ok) {
      assert.ok(
        res.errors.some((err) => err.code === invalidCase.expectedCode),
        `Expected ${invalidCase.expectedCode} for ${invalidCase.name}`,
      );
    }
  }
});
