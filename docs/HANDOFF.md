# Build handoff

Integration snapshot · 29 December 2026 · [l3vith/sift](https://github.com/l3vith/sift) · main

**Current milestone** · The [local workspace](adr/0004-replayable-workspace.md) uses curated research. The TypeScript backend provides health and snapshot validation only. No live provider is connected.

**Next assignment** · T03 can start with the pinned paper passages and timed NASA examples. Keep evaluation labels out of ingestion.

| Task | State | Depends on | Owner / output |
|---|---|---|---|
| T00 Workspace and contracts | Offline checks passed | — | Shared TypeScript contracts and backend validation |
| T01 Evidence engine | Offline checks passed | T00 | Shared engine, bounded cuts and compatible web replay |
| T02 Public evidence pack | Source-pack gate passed | — | [Verification report](handoffs/T02.md) · 18 checked and 2 unchecked locators |
| T03 Source ingestion | Ready | T00, first T02 example | Unassigned · timed and paged evidence |
| T04 Live planner and trace | Waiting | T00, T03 | Unassigned · real tool loop and baseline |
| T05 Verification and discovery | Waiting | T01, T04 | Unassigned · validated live routes |
| T06 Canvas and source viewer | Curated UI example only | T00 for fixture UI, T05 for live gate | Unassigned · browser workflow |
| T07 Scenario isolation | Waiting | T01, T05, T06 | Unassigned · restore and fresh run |
| T10 Plan approval and trace | Local sample UI only | T00 for editor, T04 for execution, T07 for cuts | Unassigned · agent proposal, editable plan, approval and per-fact decisions |
| T08 Evaluation | Ready for label design | T02 for labels, T07 and T10 for full run | Unassigned · paired cases and actual scores |
| T09 Release rehearsal | Waiting | T07, T08 | Unassigned · reproducibility and submission |

## Verified versus open

29 December 2026 · Integration owner verified T00 and T01 on Node 24.13.0. In backend/ and web/, npm test (26 and 8 passed) and npm run build exited 0. Original five tests unchanged. All 300 exhaustive cut comparisons matched in 82.3 ms. The final regression distinguishes an alternative that survives every eligible removal from a feasible cut above the bound. Web build retains chunk size and module directive warnings.

Browser fixture verification before the final cut-only change · In web/, npm run preview -- --host 127.0.0.1 --port 4178 --strictPort served the build. Approved the sample plan, excluded JWST GO 2722 and exported a receipt. npm run replay -- <downloaded-receipt.json> exited 0 with two readable documents, zero usable routes and both analyses requiring reanalysis. No live research or desktop verification.

T02 · The integration check parsed the manifest and labels with PowerShell ConvertFrom-Json and confirmed all 20 references across six cases resolve to checked locators in the correct investigation. Backend and web npm test both exited 0. Use the K2-18 b papers and NASA frames and player captions. Interview speech and the standalone NASA transcript remain unchecked. No individual exposure comparison, evaluation scores or blanket redistribution clearance.

## Update template

Date and owner · task and status · changed paths · contract/version changes · exact checks and results · real versus fixture evidence · remaining risk · next task and unblock condition. Keep one current table. Append only short material findings below.

## Frontend baseline

In web/, npm run build and npm run tauri build -- --debug --no-bundle passed on macOS. Chromium smoke check at 1160 and 390 px covered all three fixture states, restore and graph rendering. Desktop runtime and signed installers untested. See [ADR 0003](adr/0003-plan-approval-and-fact-trace.md). Replace the walkthrough in src/trace.ts and scenario fixtures in src/Evidence.tsx with backend scenarios during T07. Keep a labelled fixture mode for regression testing. No n8n benchmark has been run.
