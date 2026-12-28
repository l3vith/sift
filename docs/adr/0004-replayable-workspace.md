# 0004 · Separate the research plan from the evidence it produces

Accepted for the local prototype.

Dockview hosts Chat, Workflow, Knowledge graph and Stress test. Dragging tabs, moving nodes, changing filters and resizing panes are presentation changes. Keep these separate from plan approval and evidence exclusions. Persist layout locally. Keep the list available for keyboard and small-screen use.

React Flow displays the method and per-step decisions. Cytoscape.js renders the evidence network from typed nodes and relations in [knowledgeGraph.ts](../../web/src/knowledgeGraph.ts). The browser keeps a local graph snapshot. Green and red describe the sample's verification labels. Retention is independent. A well-sourced detail can be omitted for scope, and an unverified claim is not necessarily false.

[Replay](../../web/src/replay.ts) traverses reports and shared-data relations. Hiding a document suppresses its route. Excluding the shared observation leaves both publications readable but marks both analyses as requiring reanalysis. Restoring inputs recovers the baseline. The checker rebuilds the curated graph from the submitted plan and compares the entire receipt. It cannot authenticate who submitted it or verify the papers.

The current fixture has one reporting document and one tracked observation per route. Before accepting arbitrary investigations, model multiple necessary observations, alternative support, missing provenance and cycles explicitly. Add a second fixture with independent evidence that survives exclusion. Version the records and rules with every saved run.
