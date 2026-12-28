# Why use Sift alongside a research agent or n8n?

## The judge gets to challenge the answer

Ask a judge to pick a source they distrust. Hide it and show the surviving analysis. Then ask whether that analysis used the same telescope observation. Select the shared observation and watch both routes change to “Requires reanalysis”. The papers remain available to establish what their authors reported.

A person can ask Claude or Codex to perform this analysis or write a checker. Sift makes the challenge repeatable for a reader who never saw the conversation. The reader can inspect which facts were dropped, change an assumption and replay an exported decision against the local fixture without a model account. The current demo proves consistency for one curated example. It says nothing about comparative accuracy on fresh inputs.

For a fair comparison, give each system the same papers, a duplicate summary and an independent measurement. Score whether it identifies the duplicate, preserves independent support, separates attribution from empirical support and restores the original result. Publish the inputs and errors before making performance claims.

**Use n8n to run a process. Use Sift when you need to defend a sentence.** A researcher should be able to see which observations support each clause, set one aside and get a precise explanation of what can still be said. The workflow editor is a way to repeat the method. Lead with the evidence, not the editor.

## Give n8n a strong baseline

n8n [links data items across nodes](https://docs.n8n.io/data/data-mapping/data-item-linking/), supports [retrieval](https://docs.n8n.io/advanced-ai/rag-in-n8n/) and [evaluations](https://docs.n8n.io/advanced-ai/evaluations/overview/). A [published workflow using Lenz](https://n8n.io/workflows/20543-write-and-fact-check-google-docs-articles-with-openai-and-lenz/) already checks claims, rechecks edits and requests approval. Drag-and-drop, agents, citations, human review and fact-checking alone are weak selling points.

A capable team can implement these ideas in n8n with custom code or call Sift as a service. The advantage to earn is how little specialist setup a researcher needs to investigate dependence, see exact evidence and rerun a defensible method. For scheduled searches and delivery to other apps, prefer n8n.

## The user-visible difference

A workflow link says which step produced a result. An evidence link says why a particular sentence depends on a particular observation. Two separate search branches can return two papers derived from one measurement. Counting branches, URLs or teams cannot establish replication.

| Judge action | What Sift must demonstrate |
|---|---|
| Add ten reports quoting one study | More access paths, unchanged count of confirmed underlying observations |
| Click “independently confirmed” | Open the two methods passages side by side and explain the overlap or label it unknown |
| Hide a paper | Remove direct access while preserving verified quotations and alternate routes |
| Exclude a shared observation | Trace the impact across both supporting and challenging analyses, including derivative reports |
| Ask what survives | Preserve unaffected clauses and show a minimal defensible rewrite with evidence for each change |
| Ask what to investigate next | Identify the smallest known removal that breaks support and seek a genuinely separate observation |

Simulation runs over a known graph without a model call. A fresh search is separate. A result needing scientific reanalysis stays unresolved. Never calculate a hypothetical scientific finding by deleting a node.

## A 45-second pitch

“Two teams, two papers. Did they observe the same thing twice? Open both methods sections. They reuse the same MIRI transit. Hide the first paper and the second is still readable. Set aside that transit instead and both interpretations need reanalysis. The other instruments still exist. Here is the sentence I can defend.”

Suggested wording: “Two teams analyzed overlapping observations and reached different interpretations. These papers do not establish an independent replication of the MIRI observation.”

[Original methods, p. 3](https://arxiv.org/pdf/2504.12267#page=3) · [Joint reanalysis, p. 2](https://arxiv.org/pdf/2505.13407#page=2). Shared programme membership alone is insufficient. Check the instrument, transit count and explicit reuse statement. The UI currently demonstrates hand-authored states only.

## How to test the advantage before claiming it

Give both systems the same corpus, model budget, question and intervention instructions. Let the n8n implementation use item linking, extraction, a verifier, custom code and a report. Disclose any hand-labelled dependencies on either side. Ask a second person to introduce an unseen derivative article, then remove a shared observation. Measure setup minutes separately from time to a correct, cited revision. Record false independence claims, affected clauses missed, unaffected clauses discarded, and whether the user had to edit the workflow or rerun a model. Repeat on a different topic. Publish errors and costs. No comparative performance claim until this is run.

**Release test:** if the demo only shows connected nodes and a polished report, n8n is a reasonable choice. Sift earns its place when a user can challenge a conclusion without rebuilding the automation.
