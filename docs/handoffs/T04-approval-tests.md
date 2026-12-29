# T04 — Approval Guard Test Migration Hand-off

Date: 29 December 2026
Owner: T04 approval guard integration test migration

## Scope

Owned files only:
- [codexExecution.test.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/codexExecution.test.ts)
- [research.test.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/research.test.ts)
- [t05.test.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/t05.test.ts)
- [T04-approval-tests.md](file:///Users/smit/Desktop/Projects/hackathon/docs/handoffs/T04-approval-tests.md)

Read [T04-approvals.md](file:///Users/smit/Desktop/Projects/hackathon/docs/handoffs/T04-approvals.md) first. No production code, `shared/`, or other workers' files were modified. No commits or secrets.

## Changes made (test setup only; all assertions and intent preserved)

1. [codexExecution.test.ts:533](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/codexExecution.test.ts#L533):
   - Replaced reused `approval` with `approval: approveResearchPlan(plan)` on the second `executeResearchRun` call (`res2`), since `res1` consumes the first single-use approval.
2. [research.test.ts:701](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/research.test.ts#L701):
   - Replaced reused `approval` with `approval: approveResearchPlan(plan)` on the cancellation `executeResearchRun` call.
3. [research.test.ts:1124-1145](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/research.test.ts#L1124-L1145):
   - Removed the shared outer `const approval = approveResearchPlan(plan);` and minted `approval: approveResearchPlan(plan)` inside `runScenario` so each scenario receives a fresh single-use approval.
4. [t05.test.ts:2867](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/t05.test.ts#L2867):
   - Changed `proposeResearchPlan(input)` to `proposeResearchPlan(input, { limits: { deadlineSeconds: 180 } })` so the proposed plan binds the `180`s deadline before execution at [t05.test.ts:2971](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/t05.test.ts#L2971).

## Verification

### Affected tests + typecheck

```sh
cd backend && npm run typecheck && node --experimental-strip-types --test tests/codexExecution.test.ts tests/research.test.ts tests/t05.test.ts
```

- `tsc -p tsconfig.json --noEmit`: passed (exit code 0, 0 errors).
- Test run result (exit code 1): **32 tests, 31 passed, 1 failed, 0 cancelled, 0 skipped, 0 todo**.
  - All 4 migrated approval guard tests **passed**:
    - `codexExecution.test.ts`: `executeResearchRun preserves retry budgets on T05 extraction, counts failed retries, and keeps traces sanitized` (passed)
    - `research.test.ts`: `budget, duplicate query skipping, cancellation, telemetry error resilience, and redaction work` (passed)
    - `research.test.ts`: `gate fails closed on missing citation, unrelated anchor, conflicting/stale human verification, and passes only when fully verified` (passed)
    - `t05.test.ts`: `agent run prefers resolved OA PDF, prevents shared-passageId context pollution, uses dynamic extraction budget with verifier reserve, and counts actual model attempts` (passed)
  - 1 unrelated failure (not edited — assertion preserved):
    - `research.test.ts:621`: `agent loop executes search -> open -> follow_reference -> inspect_passage -> inspect_interval -> seek_challenge -> finish` — failed asserting `a.errorCode === "MISSING_CAPTIONS"`; concurrent changes in `backend/src/sources/` validate non-cue records as `INVALID_LOCATOR`.

### Full backend suite check

```sh
cd backend && npm test
```

- Result (exit code 1): **186 tests, 173 passed, 4 failed, 0 cancelled, 0 skipped, 9 todo**.
- `approvalGuard.test.ts`: **8/8 passed**.
- Zero `APPROVAL_ALREADY_USED` or `LIMIT_EXCEEDED` failures remain.
- All 4 failures are outside the T04 approval guard migration and stem from concurrent in-progress edits in `backend/src/sources/`:
  1. `tests/research.test.ts:621` — `inspect_interval` expecting `MISSING_CAPTIONS` on HTML record.
  2. `tests/research.test.ts:1106` — `secondary-only PDF/HTML...` returned `failed` instead of `complete` (PDF extraction failed; passed on the earlier affected-tests run before the concurrent edit landed).
  3. `tests/sources.test.ts:106` — `PDF extraction failed: findDominantGutter is not defined`.
  4. `tests/sources.test.ts:535` — `Reload and replay verify stable locators...` (depends on PDF extraction).
- 9 `todo` items are pre-existing (`tests/t05Independent.test.ts` and `tests/t05ScopeAudit.test.ts`).

## Remaining risks / next steps

- Owner of `backend/src/sources/` should finish the in-progress `findDominantGutter` refactor and coordinate with `research.test.ts` owner on whether `inspect_interval` on an HTML record should return `INVALID_LOCATOR` or `MISSING_CAPTIONS`.
- Re-run `cd backend && npm test` once the `backend/src/sources/` changes settle.
