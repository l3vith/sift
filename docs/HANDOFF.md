# Build handoff

Planning snapshot · 28 December 2026 · [l3vith/sift](https://github.com/l3vith/sift) · main

**Current milestone** · The [local workspace](adr/0004-replayable-workspace.md) supports plan approval, fact tracing, dockable tabs, a Cytoscape evidence graph and an offline stress test. Run the [README walkthrough](../README.md) before editing. Search and citation judgments are curated. There is no live provider or backend.

**Next assignment** · T00 then T01. Keep the existing replay and trace tests passing. Generalize the two-route example to an independent observation and a copied report. Test that excluding shared data leaves independent support intact and that restoring it reproduces the baseline. T02 can proceed independently.

| Task | State | Depends on | Owner / output |
|---|---|---|---|
| T00 Workspace and contracts | Frontend scaffold ready, backend and contracts pending | — | Unassigned · manifests, test runner, shared records |
| T01 Evidence engine | Sample replay only | T00 | Unassigned · route, comparison and cut tests |
| T02 Public evidence pack | Ready | — | Unassigned · verified locators, rights, negatives |
| T03 Source ingestion | Waiting | T00, first T02 example | Unassigned · timed and paged evidence |
| T04 Live planner and trace | Waiting | T00, T03 | Unassigned · real tool loop and baseline |
| T05 Verification and discovery | Waiting | T01, T04 | Unassigned · validated live routes |
| T06 Canvas and source viewer | Curated UI example only | T00 for fixture UI, T05 for live gate | Unassigned · browser workflow |
| T07 Scenario isolation | Waiting | T01, T05, T06 | Unassigned · restore and fresh run |
| T10 Plan approval and trace | Local sample UI only | T00 for editor, T04 for execution, T07 for cuts | Unassigned · agent proposal, editable plan, approval and per-fact decisions |
| T08 Evaluation | Ready for label design | T02 for labels, T07 and T10 for full run | Unassigned · paired cases and actual scores |
| T09 Release rehearsal | Waiting | T07, T08 | Unassigned · reproducibility and submission |

## Verified versus open

The papers identify programme 2722 and the reanalysis describes one transit per instrument. Original files are linked in [research](../deep-research.md). No exposure-file comparison. The interview chapter is a lead, not a checked quote. NASA opening frames and its timestamped transcript were inspected during research. Reacquire from the public links. Do not rely on old temporary files. No external publication, team registration or rights clearance established.

## Update template

Date and owner · task and status · changed paths · contract/version changes · exact checks and results · real versus fixture evidence · remaining risk · next task and unblock condition. Keep one current table. Append only short material findings below.

## Frontend baseline

In web/, npm run build and npm run tauri build -- --debug --no-bundle passed on macOS. Chromium smoke check at 1160 and 390 px covered all three fixture states, restore and graph rendering. Desktop runtime and signed installers untested. See [ADR 0003](adr/0003-plan-approval-and-fact-trace.md). Replace the walkthrough in src/trace.ts and scenario fixtures in src/Evidence.tsx with backend scenarios during T07. Keep a labelled fixture mode for regression testing. No n8n benchmark has been run.
