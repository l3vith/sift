# T04 — Approval Integrity Hand-off

Date: 29 December 2026
Owner: T04 approval integrity implementation sub-agent

## Problem reproduced

The supervisor reproduced approving a plan for photosynthesis and then executing quasars twice (6 mock searches). Root causes:

1. `proposeResearchPlan` did not bind the exact input text, kind, `sourceUrl`, `uploadId`, or allowed `RunLimits` into the `workflowDigest` (only truncated `scope` and partial `node:input.options`).
2. `verifyPlanApproval` never checked `options.input` or `options.limits` against the reviewed plan and never enforced server-side finite integer ceilings.
3. Neither `executeResearchRun` nor HTTP `/runs/execute` tracked issued approvals or blocked duplicate/concurrent reuse; clients could pass fabricated or replayed approval IDs directly to `/runs/execute`.
4. `POST /runs/propose`, `POST /runs/execute`, and `GET /runs/:id/trace` checked only loopback socket address without local `Origin`, `Sec-Fetch-Site`, or `application/json` `Content-Type` checks.
5. `cli.ts run --mode both` reused the same `PlanApproval` object for both `baseline` and `agent` runs and did not verify `parsed.input` or budget bounds against the plan before approving.

## Changes made

- **New** [approvalGuard.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/src/approvalGuard.ts):
  - Centralizes `DEFAULT_RUN_LIMITS`, `SERVER_MAX_LIMITS` (`maxCitationHops: 4`, `maxDocuments: 16`, `maxSearchRequests: 12`, `maxModelCalls: 24`, `maxConcurrentFetches: 4`, `deadlineSeconds: 300`), `PlanApprovalError` (adds `INPUT_MISMATCH`, `LIMIT_INVALID`, `LIMIT_EXCEEDED`, `APPROVAL_ALREADY_USED`, `APPROVAL_IN_FLIGHT`, `APPROVAL_UNKNOWN`), `validateAndNormalizeRunInput`, `buildInputNodeBindingOptions`, `resolveProposalLimits`, `resolveExecutionLimits`, `extractPlanExecutionBinding`, `assertBoundInputsMatch`, `ApprovalLedger`, `approveResearchPlan`, `verifyPlanApproval`, `verifyAndClaimExecutionApproval`, and `HttpApprovalRegistry`.
  - Rejects non-finite, negative, zero, non-integer, unknown, or out-of-bounds limits; blocks post-approval budget escalation while allowing tightening; clamps omitted limits to the approved plan budget.
  - Preserves exact `kind`, `text`, `sourceUrl` (validating `http:`/`https:` and rejecting embedded credentials), and `uploadId` without normalizing away meaningful URL or question differences.
  - Enforces single-use, concurrency-safe synchronous approval claiming (`APPROVAL_IN_FLIGHT` / `APPROVAL_ALREADY_USED`) and rejects unknown/client-invented approval IDs (`APPROVAL_UNKNOWN`). Consumes approval permanently on run finish, including failed or canceled runs.
  - Layout-only node `position` changes remain valid (`shared/digest.ts` untouched).
- **Surgical edits** to [research.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/src/research.ts) (imports, re-exports, `proposeResearchPlan`, removed duplicate inline approval helpers, and first lines of `executeResearchRun` delegating to `executeResearchRunWithClaim` with `finally { approvalClaim.release(); }`; zero formatting or retrieval/budget edits).
- **Updated** [cli.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/src/cli.ts):
  - `propose` validates/binds optional limit flags into `plan` and outputs `limits`.
  - `run` rejects `--question`/`--url` overrides, verifies `plan.json` digest + exact input binding + bounded limits before approving, and mints **separate single-use approvals** for paired `--mode both` (`baseline` and `agent`).
  - Added `--max-citation-hops` and `--max-concurrent-fetches` flags.
- **Updated** [main.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/src/main.ts):
  - Added server-owned `POST /runs/approve` backed by `HttpApprovalRegistry` (defaulting to `defaultHttpApprovalRegistry`, injectable via `BackendServerOptions`).
  - `POST /runs/propose` validates optional `limits` and URL credentials, binds exact input + budget, and registers the proposal server-side.
  - `POST /runs/execute` requires a server-minted approval from `POST /runs/approve`, rejects forged/client-chosen IDs, replayed/concurrent uses, mismatched inputs, tampered plans, invalid `mode`, and invalid/escalated limits, and passes server-owned `input`/`plan`/`approval`/`limits` to `executeRun`.
  - Enforces loopback socket, allowed local `Origin` (when present: `localhost`/`127.0.0.1` ports `1420` and `5173`), blocks `Sec-Fetch-Site: cross-site`, and requires `application/json` `Content-Type` on run POST routes (`415` otherwise).
  - Returns `400` for `LIMIT_INVALID`/`LIMIT_EXCEEDED`, `404` for unknown proposal on `/runs/approve`, and `409` for approval/input/stale/replay errors.
- **New** [approvalGuard.test.ts](file:///Users/smit/Desktop/Projects/hackathon/backend/tests/approvalGuard.test.ts): 8 offline test suites with mocked providers and zero network covering supervisor repro, URL/kind/upload/long-question mismatches, tampered/missing bindings, layout-only moves, invalid/escalated/tightened limits, duplicate/parallel/forged/failed-run approvals, explicit new consent, paired separate approvals, HTTP server-owned registry + origin/MIME/expiry checks, and CLI offline checks.

## Verification

Command run in `backend/`:

```sh
npm run typecheck && npm run build && npm test
```

Results (exit code `1` due to 4 pre-existing tests relying on the old weak behavior; no other workers' tests or `shared/` files were edited):

- `tsc -p tsconfig.json --noEmit`: passed (0 errors).
- `tsc -p tsconfig.json`: passed (0 errors).
- `approvalGuard.test.ts`: **8/8 passed** (0 network calls).
- Total suite: **178 tests, 171 passed, 4 failed, 0 cancelled, 0 skipped, 3 TODO**.
  - The 3 `TODO` items are pre-existing in `tests/t05Independent.test.ts` (unrelated to approvals).

### Legacy test incompatibilities (not edited — owned by other workers)

1. `backend/tests/codexExecution.test.ts:533` — `APPROVAL_ALREADY_USED`: reuses `approval` from line 413 for `res2` after `res1` (line 500) consumed it. Owner fix: pass `approval: approveResearchPlan(plan)` for `res2`.
2. `backend/tests/research.test.ts:701` — `APPROVAL_ALREADY_USED`: reuses `approval` from line 632 for the cancellation check after line 634 consumed it. Owner fix: pass `approval: approveResearchPlan(plan)` for the canceled call.
3. `backend/tests/research.test.ts:1278` — `APPROVAL_ALREADY_USED`: `runScenario` (line 1144) reuses a single `approval` (line 1124) across 8 sequential scenarios. Owner fix: mint `approval: approveResearchPlan(plan)` inside `runScenario`.
4. `backend/tests/t05.test.ts:2971` — `LIMIT_EXCEEDED`: line 2867 calls `proposeResearchPlan(input)` with default `deadlineSeconds: 75`, then line 2978 executes with `deadlineSeconds: 180`. Owner fix: call `proposeResearchPlan(input, { limits: { deadlineSeconds: 180 } })`.

## Remaining limitations

- **In-memory state**: `ApprovalLedger` and `HttpApprovalRegistry` are in-process memory stores (with 30-minute TTL and 500-entry cap on the HTTP registry). Server restart invalidates pending proposals and unconsumed approvals (fail closed). If durable cross-restart approval audit/replay prevention is needed, persist consumed approval IDs in `runStore`.
- **Cross-process CLI invocations**: Each CLI `run` invocation with explicit `--approve-digest` is treated as explicit new consent and mints fresh single-use approval(s) in that process. It does not persist a cross-process digest consumption log.
- **Same-process `ApprovalLedger` cap**: `ApprovalLedger` keeps records in memory without eviction (acceptable for a local single-user process; add bounded TTL/persistence if long-lived server load grows).
- **Origin allowlist**: Currently permits absent `Origin` (for direct loopback CLI/test clients when `Sec-Fetch-Site` is not `cross-site` and `Content-Type` is `application/json`) and explicit local dev origins `http://localhost:1420`, `http://127.0.0.1:1420`, `http://localhost:5173`, `http://127.0.0.1:5173`. If another local UI port is used, add it to `ALLOWED_LOCAL_RUN_ORIGINS`.
- **Shared contracts unchanged**: `shared/types.ts`, `shared/digest.ts`, and `shared/validate.ts` were not modified; input and limit bindings live inside `workflow.nodes[input].options` which is already covered by `computeWorkflowDigest`.
- **No live provider calls, no commits, no push.**
