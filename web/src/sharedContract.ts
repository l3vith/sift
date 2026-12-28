import {
  CONTRACT_ID,
  SCHEMA_VERSION,
  validateInvestigationSnapshot,
  type InvestigationSnapshot,
  type ValidationResult,
} from "../../shared/contracts.ts";
import {
  INVALID_SYNTHETIC_CASES,
  VALID_SYNTHETIC_SNAPSHOT,
} from "../../shared/fixtures/index.ts";

export { CONTRACT_ID, SCHEMA_VERSION, validateInvestigationSnapshot };
export type { InvestigationSnapshot, ValidationResult };

/**
 * Validates the shared synthetic fixture using the pure shared contract.
 * Keeps frontend replay and UI decoupled until T06/T07 integration.
 */
export function getValidatedSyntheticFixture(): ValidationResult<InvestigationSnapshot> {
  return validateInvestigationSnapshot(VALID_SYNTHETIC_SNAPSHOT);
}

export function validateSharedFixturesReport(): {
  validPassed: boolean;
  rejectedInvalidCases: number;
  totalInvalidCases: number;
} {
  const validResult = validateInvestigationSnapshot(VALID_SYNTHETIC_SNAPSHOT);
  let rejectedInvalidCases = 0;
  for (const invalidCase of INVALID_SYNTHETIC_CASES) {
    const res = validateInvestigationSnapshot(invalidCase.snapshot);
    if (!res.ok) {
      rejectedInvalidCases++;
    }
  }
  return {
    validPassed: validResult.ok,
    rejectedInvalidCases,
    totalInvalidCases: INVALID_SYNTHETIC_CASES.length,
  };
}
