export * from "../../shared/contracts.ts";
import {
  validateInvestigationSnapshot,
  type InvestigationSnapshot,
  type ValidationResult,
} from "../../shared/contracts.ts";

/**
 * Parses raw JSON text and runs full contract validation, including
 * typed locators, approval binding, cycle grounding, and dangling references.
 */
export function parseAndValidateSnapshot(
  rawJson: string,
): ValidationResult<InvestigationSnapshot> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      errors: [
        {
          path: "$",
          code: "INVALID_FORMAT",
          message:
            err instanceof Error
              ? `Invalid JSON payload: ${err.message}`
              : "Invalid JSON payload.",
        },
      ],
    };
  }
  return validateInvestigationSnapshot(parsed);
}
