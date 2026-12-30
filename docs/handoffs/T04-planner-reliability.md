# T04 planner reliability

30 December 2026 · Planner reliability pass for the two current live receipts.

## Evidence

- `.local/runs/run_agent-b24ce41c`: the last planner step timed out at 24,998 ms. At that point the approved 180-second run had roughly 28 seconds left outside the existing 75-second T05 reserve. T05 extraction and verification then used 48.8s and 7.9s, respectively; the run stayed partial and retained its verified citations.
- `.local/runs/run_agent-045959e4`: no planner timeout. A DOI open failed with `FETCH_FAILED`; T05 extraction and verification completed and synthesis used a literal fallback. The run stayed partial.

## Change

`research.ts` raises the per-planner-call ceiling from 25s to 40s. The call still uses the existing planner cap, which subtracts the reserved T05 extraction and verification time from the shared deadline. That means a larger call can use only otherwise-unallocated time. The planner prompt already receives the approved plan fields (revision, digest, scope, clauses, unresolved terms and settings); the new regression checks this remains generic and present.

No timeout retry was added: the Codex call's total budget remains the same as its deadline cap, and retrying could spend the time reserved for extraction or verification. Timeout and budget failures continue to produce explicit gaps and partial/failed status.

## Checks

- `cd backend && npm run typecheck` — exit 0.
- `cd backend && npm run build` — exit 0.
- `cd backend && npm test` — exit 0, **223/223 passed**.
- `git diff --check` — exit 0.
- No live calls were run.

## Remaining risk

The 40-second ceiling is an offline-tested bound, not proof that a fresh live run will finish. The live gate remains blocked until a fresh run satisfies its existing evidence and telemetry requirements.
