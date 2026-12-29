# Sift — initial creation plan

28 December 2026 · Future AGI Hacks · Track 05 · proposed engineering plan

**Promise.** Give the agent one claim or recording. It finds the primary material and a challenge, shows where each part of the claim came from, and lets the user remove a document or an underlying observation. The user leaves with a sentence they can defend, clickable evidence and a precise account of what remains unknown.

**Stage question.** “Two teams disagree about a possible sign of life on K2-18 b. If we set aside one telescope observation, what can we still say?”

The [local prototype](docs/adr/0004-replayable-workspace.md) demonstrates this intervention on curated records. Live discovery and independent verification remain planned. [Current work and ownership](docs/HANDOFF.md) · [agent instructions](AGENTS.md) · [source research](deep-research.md) · [terminology](GLOSSARY.md).

## Final product shortlist · 29 December 2026

The [researcher discussions and acceptance examples](docs/FINAL-IDEAS.md) inform this ranking. The first four features form the hackathon demonstration. The last three extend the same workflow. Section 8 defines engineering dependencies and acceptance gates.

| Priority | Feature | What the user can test |
|---|---|---|
| 1 | Live claim verification | Edit a sentence and see which words lost support. Open the exact passage, inspect what the agent could access and accept a narrower rewrite. |
| 2 | Evidence dependency graph | Trace two analyses to one observation. Hide a paper, then exclude the observation and compare which claims survive. Keep uncertain overlap visible. |
| 3 | Autonomous evidence repair | Approve a targeted search for a missing premise. See why the agent accepted a new observation, rejected a duplicate or stopped with an unresolved gap. |
| 4 | Research coverage and reproducibility | Inspect queries, platforms, filters, failures and exclusions. Diagnose a missed paper and replay saved decisions separately from a fresh search. |
| 5 | Contradiction investigation | Compare populations, methods, measurements and time windows side by side. Flag disagreements that the evidence cannot explain. |
| 6 | Persistent research memory | Find a paper by the argument it supported and recover the original passage, draft location and reason for keeping or rejecting it. |
| 7 | Multimodal evidence investigation | Follow a quotation to its timestamp, hear the surrounding question and qualification, and compare the statement with the cited slide or paper. |

**Demo sequence.** Let a judge change “two analyses” to “two independent observations.” Show where the wording exceeds the evidence, trace the shared transit and exclude it. Preserve what the papers reported. Offer a narrower sentence or an approved search for independent evidence, then export the decision record.

### Inline pilot interactions · T04 and T06

Codex can request an AG-UI clarification when a preference or interpretation affects the next step. Render options and allow free text. Resume with the answer and keep plan approval separate. Render charts, tables and graph views from validated evidence IDs. Never execute generated markup. The current development slice supports the curated baseline and two exclusion scenarios. Extend to live records, durable answers and traced tool calls before claiming live research.

## 1. Definition of a successful entry

| Judging area | What to put on screen | Failure that loses credibility |
|---|---|---|
| Real value · 25% | A student or editor revises one unsupported sentence and keeps the valid part | Generic summary without a decision |
| Works live · 25% | Judge changes the input, opens evidence and changes the scenario | Precomputed graph presented as live discovery |
| Hallucination control · 25% | Reject a real but irrelevant citation, show the missing premise and abstain | A citation badge without a verifiable locator |
| Agent design · 25% | The agent notices missing information, chooses a tool, searches for a challenge and stops with a reason | Fixed topic-specific searches and predetermined answers |
| Future AGI · +10 | A complete trace, a scored evaluation set and one documented improvement | Screenshots disconnected from a real run |

For user validation, ask a student and an editor or researcher to check the same two-sentence claim unaided. Record completion time, evidence used and their proposed correction. Repeat with a different matched claim using the tool. Ask which sentence they would quote. Report actual observations and sample size. Do not generalize from two people.

### Scope order

**Must ship:** one input field for a claim or URL, local authorized PDF/media input, autonomous text discovery, a timed media path, source inspection, two opposing interpretations when present, grounded dependency routes, interactive hide/exclude/restore, bounded cuts, one real fresh search, partial results, custom research workflows, trace and evaluation. One primary investigation plus a separate fallback.

**After the live gate:** better layout for dense graphs, additional file readers, cross-run comparison and richer exports. **Defer:** accounts, always-on monitoring, an open-ended autonomous browser, scientific model reruns, training models and elaborate animations. If schedule slips, narrow the number of providers and media formats first. Preserve the two kinds of removal and their tests.

## 2. Lessons from Feynman

I reviewed [Feynman's site](https://www.feynman.is/), its [public repository](https://github.com/Companion-Inc/feynman), [deep research instructions](https://github.com/Companion-Inc/feynman/blob/main/prompts/deepresearch.md) and [comparison instructions](https://github.com/Companion-Inc/feynman/blob/main/prompts/compare.md). These are workflow references. No installation or dependency is required.

| Pattern | Adaptation | Acceptance check |
|---|---|---|
| Plan before collecting | Show the investigation questions, evidence needed and stop budget immediately. Wait for explicit approval of the proposed revision before collecting evidence. | Plan remains visible after a failed fetch |
| Scale effort to uncertainty | Direct lookup for one fact. Branch into supporting and challenging searches for contested claims. | A simple date lookup does not launch a full review |
| Primary material over summaries | Screen metadata cheaply, then inspect methods and relevant figures in decisive papers. | Search snippets never receive direct evidence status |
| Durable provenance | Persist a compact run snapshot and a readable evidence report from the same records. | Reload restores locators, failed attempts, assumptions and exclusions |
| Compare sources explicitly | Show proposition, wording, data used, interpretation and caveat side by side. | Same observations plus different interpretations remain visible |
| Partial completion | Complete answerable clauses and name blocked ones. | Inaccessible video does not erase verified paper evidence |

Do not copy the CLI, general drafting workflows or prompt files. The distinctive interaction is a reversible change to evidence followed by an explanation of what changed and why. [Flowss](https://www.flowss.ai/blog/introducing-atlas) already describes study-level sensitivity checks. [Scintria](https://www.scintria.com/labs/claim-genealogy) already traces statistics. Do not claim either capability is a global first.

## 3. Product walkthrough

1. **Input.** Paste a question, public link or attach authorized material. Offer two labelled examples. Show whether discovery uses live public search or a disclosed local source collection. Never auto-send private uploads to a remote provider without a clear choice.
2. **Plan.** Open in full-window chat. Offer Workflow and Split views without losing the conversation. The agent proposes a workflow. The user can inspect, edit and approve it. Require approval on the server before running any research tools. Scope edits produce a new draft. Within the first interaction display the parsed clauses, unresolved terms, likely sources, budget and cancel button. Distinguish “speaker said X”, “the paper inferred X” and “X is established”. Ask a clarification only if ambiguity blocks a useful first search.
3. **Investigate.** Stream observable steps such as “Found DOI in video description”, “Checking dataset overlap” and “Searching for a reanalysis”. Each completed step opens its artifact. Show failures and skipped sources. No simulated progress or private reasoning.
4. **Read.** Put the defensible sentence at the top. Each clause links to the corresponding graph region and comparison row. Display “supported”, “challenged”, “disputed” or “unresolved” within the inspected evidence. Preserve qualifiers such as “under this model”.
5. **Inspect.** Selecting an edge opens the exact source location and a short explanation of the link. Let the user compare two methods passages or replay a few seconds around a timestamp. Include access limitations and origin-match evidence.
6. **Intervene.** Offer Hide document, Exclude observation, Restore and Find smallest removal. Preview affected items. Display the baseline beside the scenario. Keep unchanged clauses visible. Map changes to the first broken dependency. A visual collapse has no semantic effect.
7. **Investigate again.** Offer a fresh, explicitly labelled search for a surviving route. Preserve the simulation result. Show newly found evidence separately and explain if it changes the answer. A canceled or failed search leaves the last valid scenario intact.
8. **Deliver.** Copy a cautious sentence with citations or open the evidence report containing question, date, coverage, comparison, exclusions, unresolved issues and direct URLs. Use the same records for the canvas and report.

### Canvas layout and interaction

Default to full-window chat. Switching to Workflow expands the graph, and Split places the conversation beside it. Minimize back to chat without losing the draft, approval or trace. In Workflow, show the inspector below or beside the canvas. Keep the investigation log collapsible below. Arrange claims, analyses, source passages and shared observations in stable columns. Default to the selected claim and one hop. Expand neighbors on demand. Keep removed nodes as labelled outlines so users can see what changed. Preserve camera position and selection through a scenario change.

Show arrows with explicit verbs such as “reports”, “uses”, “challenges” and “requires”. Repeated links to the same observation converge. Keep provisional matches dashed and labelled. Offer a list with the same actions and keyboard navigation. On narrow screens use a single active view with a persistent scenario header and a back path. Avoid graph-only interpretation, tiny source cards, red/green-only status and motion-dependent feedback. Verify 1366×768 and 390×844, keyboard focus, zoom, long titles, a 20-node graph and reduced motion.

## 4. React + Tauri baseline and proposed backend

The [React + Tauri decision](docs/adr/0002-react-tauri.md) is settled. Keep both targets on the same frontend. Judge the product by the [evidence intervention test](docs/WHY-SIFT.md), not workflow node count. Use a local-first single backend and one web client. Start with Python, FastAPI, Pydantic, SQLite, pytest, a TypeScript React/Vite client and React Flow for the canvas. Use a PDF reader with word coordinates such as pdfplumber, a browser PDF viewer, FFmpeg for permitted local media and an HTML parser for ordinary public pages. Start with lexical retrieval over the small source collection. Add embeddings only if a measured recall failure justifies them. Avoid a separate graph database, background queue service or orchestration framework for this scale.

Frontend versions are locked in web/. Backend choices remain proposals. At T00 use Context7 and current official docs for integrations, confirm license, platform and provider access, then pin tested versions in lockfiles. Use one Python environment and one JS package manager. Prefer a single process for the demo with a simple bounded work queue, durable run state and an explicit restart-from-last-completed-step path. Never hold a database transaction across a network call.

### Models and tools

| Job | First implementation | Escalation and test |
|---|---|---|
| Planner, clause extraction, counterqueries | One available strong structured-output model, e.g. a GPT or Gemini multimodal model accessible to the team | Try two candidate models on the same 6 labelled examples. Select by valid links, missed challenges, latency and cost. Record exact model IDs. |
| Evidence selection | Give the model numbered passages, headers and adjacent sentences. Require clause ID, relation, passage IDs, missing conditions and a concise explanation. | Reject invented IDs. One repair attempt with validation errors, then unresolved. |
| Verifier | Separate context with claim, candidate passage and neighboring text. Ask which necessary qualifier is absent and what would contradict it. | An optional second provider can check ambiguous cases. Agreement is never independent evidence. |
| Audio | Prefer authorized time-coded captions. For permitted local recordings without them, benchmark a local Whisper-family transcriber on a short excerpt. | Verify names, negation, units and numbers against audio. Mark uncertain speech and speaker identity. |
| Visual | Read time-aligned frames with a vision-capable model. Use selectable PDF text before OCR. | Increase sampling near slide changes or mismatches. Compare OCR against the rendered original. |
| Discovery | One general search provider available to the team plus scholarly metadata via Crossref or OpenAlex and direct primary links | Validate returned identities. Use cited references and targeted counterqueries. If offline, search the disclosed local pack. |
| Trace and evaluation | Future AGI traceAI and ai-evaluation, plus deterministic checks | Confirm actual integration with a redacted test run. Do not infer success from imports. |

Use one capable model first. Record per-call input size, elapsed time, retries and available usage figures. Select the cheapest configuration that satisfies correctness gates. Keep sampling settings stable in comparisons. No provider is mandatory except the requested bonus workflow. Runtime credentials belong to the application, not the coding agent's tools.

### Proposed file boundaries

    AGENTS.md, PLAN.md, GLOSSARY.md, docs/HANDOFF.md
    backend/pyproject.toml, backend/uv.lock
    backend/app/contracts.py       validated domain and transport records
    backend/app/engine.py          route evaluation and bounded cuts
    backend/app/sources/           fetch policy, PDF, HTML, media readers
    backend/app/research.py        planner, budget and discovery tools
    backend/app/verification.py    anchor, relation and origin validation
    backend/app/store.py           snapshots, run versions and events
    backend/app/main.py            HTTP, cancellation and streaming
    backend/tests/                 offline tests and opt-in live smoke
    web/src/                       input, canvas, inspector and scenario diff
    evals/                         labels, runner and redacted measured results
    examples/                      public source manifests with rights notes
    .local/                        ignored raw media, caches and run database

Create files only as their task needs them. Keep labels outside every runtime retrieval path. The integration owner controls schema and dependency changes.

## 5. Evidence contracts

Use immutable IDs within an investigation and stable content revisions. Validate all cross-references at snapshot creation. Avoid separate frontend truth calculations.

| Record | Required content and invariants |
|---|---|
| Run | ID, parent ID if any, input, mode, start time, status, limits, usage, model and prompt versions, trace ID, plan, gaps and snapshot version |
| Source revision | ID, canonical URL or upload ID, title, publisher, publication and access dates when known, content digest, media type, access status and rights note |
| Anchor | Source revision ID, raw excerpt, normalized match and typed locator. PDF page is 1-based with optional normalized box. HTML uses heading and text offsets. Media uses file-relative start/end milliseconds and optional frame time. Tables include row, column, header and units. |
| Claim | ID, exact input span, normalized proposition, scope, time, metric, modality and kind such as attribution or empirical assertion |
| Observation | ID, dataset or event identity, instrument, target, time window and supporting identity anchors. Unknown fields stay unknown. |
| Analysis | ID, method, required observations, output, assumptions, method anchors and any explicitly separate subresults |
| Link | Typed endpoints, relation, anchor IDs, short rationale and validation state. Proposed links cannot silently become accepted routes. |
| Route | Claim ID, side, jointly required source anchors, observation IDs, analysis IDs and scope conditions. Each route is a sufficient derivation for that side under recorded assumptions. |
| Scenario | Immutable baseline version, hidden source IDs, excluded observations, optional excluded analyses, mode and resulting clause changes |
| Event | Run ID, ordered sequence, stage, status, elapsed time, safe summary, referenced records and optional failure code |

Example for unit tests only. S1 and S2 document analyses A1 and A2. V independently records that a speaker reported a finding. M is a shared observation. N is an extra observation.

    empirical clause E
      support route 1    S1 AND A1 AND M
      challenge route 2  S2 AND A2 AND M AND N
    attribution clause H
      support route 3    V
    separate clause J
      support route 4    S2 AND N    (only if explicitly reported separately)

| Intervention | E | H | J |
|---|---|---|---|
| Baseline | Disputed | Supported | Supported |
| Hide S1 | Challenged within visible evidence | Supported | Supported |
| Exclude M | Unresolved, both results require reanalysis | Supported | Supported |
| Exclude N | Only support route remains, challenge needs reanalysis | Supported | Unresolved |
| Restore | Identical to baseline | Supported | Supported |

This fixture illustrates logic. It does not assert that a particular K2-18 b paper reports J. Include actual results only after finding anchors. “Supported” always describes inspected evidence, never scientific certainty.

## 6. Algorithms

### Autonomous search and verification

1. Split compounds while retaining conjunctions, negations, quoted speakers, dates, scope, units and uncertainty. Store unresolved terms. Derive the evidence needed for each clause before searching.
2. Start from a provided source or a targeted claim query. Extract DOI, paper title, cited author, slide credit, description links and dataset references. Resolve exact identifiers first. Normalize DOI or arXiv versions without erasing revision differences. Record why a candidate was selected.
3. Maintain a queue ordered by missing decisive premise, primary-source availability, potential to challenge the current answer, then cost. Deduplicate canonical URLs and normalized queries. Prioritize finding both a direct source and a serious counterexample. Do not reward agreement counts.
4. For each decisive paper retrieve methods, relevant results, captions and limitations. Search for a reanalysis, correction or replication using title, target and instrument. If the model requests an unavailable tool, reject the action and expose the gap.
5. Check locators mechanically. Compare the passage against the proposition for population, date, units, degree of certainty and causal language. Distinguish context from evidence. A verifier can reject an unsupported edge but cannot invent an anchor.
6. Stop when decisive routes and a countersearch are complete, a repeated query adds no evidence, the user cancels or the budget expires. Record which question remains open and the next most useful source. Initial adjustable limits are two citation hops, eight inspected documents, six search requests, twelve model calls, two concurrent fetches and 75 seconds per live investigation. Enforce a total deadline and a separate cancellation path. Measure before tuning.
7. Create a report only from validated records. Attach each factual clause to its supporting anchors. Verify final prose against scope again. Fall back to literal evidence excerpts and explicit unknowns when synthesis fails.

### Multimodal grounding

- Use only allowed local media or authorized public access. Keep source time and clip-relative time distinct. A chapter marker locates a candidate segment. It is never evidence of the spoken words.
- Around each candidate turn start with the preceding and following turn. Sample beginning, middle and end frames and adjacent changes. If OCR dates disagree, expand the window and inspect the sequence. Preserve original frame timestamps. Slide credit, spoken attribution and description metadata are distinct anchors.
- For a skeptical reviewer provide playback from a few seconds before the quote, a highlighted transcript, frame preview and direct link to the related source. If playback is unavailable label transcript-only evidence. When captions and speech conflict, require review.
- For tables carry the surrounding headers, merged cells, footnotes, denominator, precision and units. Compute ratios in code. Compare with a stated rounding tolerance. If extraction is uncertain, show the page and withhold recomputation.

### Origin matching and evidence routes

Use a shared observation only with explicit reuse text or a matching identifier plus enough scope to distinguish event, instrument and sample. A programme ID alone is too broad. Preserve the anchors justifying a match. Show candidate overlap as unknown and keep it out of confirmed independence counts. Allow a reviewer to undo a merge and rerun affected routes with an audit entry.

Compile validated links to grounded routes. Treat alternative accounts as separate access paths, preserving the same underlying observation when appropriate. For a circular reference, track visited claim/source pairs and require a route to a grounded leaf. A cycle with an external grounded route may retain that route. Reject unsupported self-justification. Bound route expansion and label truncation. Never report an exact global minimum on an incomplete graph.

### Reversible scenarios and cuts

For each clause and each side, retain a route only when every required anchor is accessible, every required analysis is admitted and no required observation is excluded. Missing records fail closed. Map (support, challenge) to (yes,yes) disputed, (yes,no) supported, (no,yes) challenged, (no,no) unresolved. Track incomplete search, indirect access and requires-reanalysis independently. Report precisely which requirement broke each route.

For a minimum cut, choose one side and one removal type. Project each currently surviving route to removable IDs. With no surviving routes show “already unsupported on this side”. If any route has no removable ID of that kind, report that it survives every allowed removal. Enumerate singletons, then pairs, in stable order. A candidate succeeds when it intersects every route. Return all smallest ties. Otherwise say “no cut of size at most two found”. Display the graph version and coverage. Example: routes {A,B} and {A,C} yield {A}. Routes {A,B} and {C,D} yield four pairs. Test against a brute-force oracle on small sets.

Simulation must not invoke a model. A fresh search starts a new run with clean context, allowed sources and exclusions enforced before retrieval and again after origin resolution. A copied result of excluded data cannot return as empirical support. Quarantine uncertain reuse. Track a user's original question separately from previously generated answers. Preserve both snapshots and label newly discovered routes. Human corrections create a new version, never an invisible overwrite.

### Confidence and calibration

Show evidence coverage, unresolved identity, anchor verification and competing findings separately. Use “direct”, “indirect” and “unverified” for access. Never turn the number of citations or the model's self-rating into a truth percentage. If a later labelled set supports probability calibration, evaluate reliability on held-out cases. For this event report exact counts and representative errors.

## 7. Transport and state

Proposed minimal routes. Validate IDs, ownership and request sizes. Only expose a local service by default.

| Operation | Effect |
|---|---|
| POST /runs | Validate claim, URL or authorized upload reference, discovery mode and budget. Return run ID and proposed plan without starting collection. |
| PATCH /runs/{id}/plan | Validate an edit, issue a new plan revision and invalidate prior approval for future execution. |
| POST /runs/{id}/approve | Bind approval to the reviewed revision. Reject stale requests and start execution at most once. |
| GET /runs/{id} | Current versioned snapshot, plan, evidence, coverage, scenario and report |
| GET /runs/{id}/events | Ordered server-sent progress events with sequence IDs. Resume from last seen sequence or refetch snapshot. |
| POST /runs/{id}/cancel | Stop new work and retain valid partial findings. Repeated cancellation is safe. |
| POST /runs/{id}/scenarios | Validate baseline version, removal IDs and side. Return deterministic diff and bounded cuts. Empty exclusions restore. |
| POST /runs/{id}/recheck | Create a clean child run for the selected scenario. Return child ID. |
| GET /runs/{id}/anchors/{anchorId} | Return an authorized excerpt, locator and permitted viewer reference. No arbitrary disk path or URL proxy. |

Use multipart input for local uploads or an existing upload mechanism. Keep one source revision per content hash with separate provenance for each publisher. Prevent late responses from updating a newer selected run. Use drafting, awaiting approval, queued, investigating, verifying, complete, partial, canceled and failed states. A partial run has at least one usable artifact plus explicit gaps. A failed run exposes a safe error and retry action. Recover a disconnected UI from the latest snapshot. On restart mark interrupted work partial and offer retry.

### Security, reliability and cost

Restrict public fetches to supported HTTP(S) hosts and ports. Reject embedded credentials, loopback, private, link-local, metadata and special addresses across IPv4/IPv6, including redirects. Enforce validated destinations at connection time or use controlled egress. Limit redirects, time, decoded bytes, media duration, pages and concurrency. Reject unsupported MIME or malformed files, sanitize rendered text, sandbox parser work and never execute downloaded content. Do not pass raw user strings to a shell. Serve only authorized run artifacts. Use bounded retries with backoff for transient failures. Keep per-run caches keyed by content version, extraction settings and admissibility scope. No private corpus or secrets in remote tracing. Redact headers, prompts and excerpts by default. Make retention and local deletion visible.

Show rate-limit, provider failure, inaccessible PDF, missing captions and trace outage as distinct failures. If open discovery fails, offer a labelled local collection run. If transcription fails, retain valid text sources. If verification fails, expose the candidate as unverified and withhold the unsupported claim. Never silently switch to canned output.

## 8. Implementation sequence and acceptance gates

Dates assume the guide's 7 January submission window. Confirm portal timing and registration separately. Treat 6 January as the internal freeze. These are planning targets, not commitments about team size. Task order takes precedence over dates.

### T00 · Workspace and contracts · 28 December

Integration owner checks current files, Git state, runtimes, provider availability without printing secrets and applicable instructions. Establish minimal backend and web workspaces, pinned dependencies, offline test commands, ignores, safe environment example and setup notes. Define validated records from section 5, one synthetic snapshot and one invalid-ID example. Publish a generated or validated frontend fixture from the same contract. Agree on version and route names before parallel work.

**Pass:** clean setup runs one backend test, validates the shared example, rejects dangling links and builds a browser shell. Record exact commands in README and handoff. Intended commands after setup are cd backend then uv run pytest, and cd web then npm ci, npm run test and npm run build. Do not report these as currently runnable.

### T01 · Engine · 28–29 December

Engine owner implements the section 5 fixture, clause statuses, exclusion reasons, restore, origin grouping and bounded cuts. Keep route checks pure. Add tests for both removal types, competing sides, invalid IDs, duplicate reports, cycles with and without grounding, empty sides, ties, an impossible cut and a cut larger than two. Verify scenario order does not alter results. Prove a duplicated note never creates a new observation.

**Pass:** all scenario rows match, no mutation of baseline, no network calls, cut results match exhaustive enumeration on small fixtures. Record timings separately from model latency.

### T02 · Evidence pack · begin immediately

Research owner creates a manifest covering original URL, creator, version/date, access and redistribution notes, target locator, expected scope and source hash where legally retained. Put human labels in evals only. Check the [interview chapter](https://www.youtube.com/watch?v=RhHd_TGIdkE&t=922s) against actual speech. Record exact start/end and an adjacent qualification or explicitly mark unchecked. Inspect the [original p. 3](https://arxiv.org/pdf/2504.12267#page=3) and [reanalysis p. 2](https://arxiv.org/pdf/2505.13407#page=2). Confirm programme 2722, instrument, transit and explicit reuse wording. Keep NIRISS, NIRSpec and MIRI separate. Check whether the reported result uses all three or a subset.

For NASA use the [video](https://svs.gsfc.nasa.gov/14502/), [transcript](https://svs.gsfc.nasa.gov/vis/a010000/a014500/a014502/script_35596_00.html), [NASA release](https://www.nasa.gov/news-release/nasa-analysis-confirms-2023-as-warmest-year-on-record/) and [Copernicus release](https://climate.copernicus.eu/copernicus-2023-hottest-year-record). Check the opening animation around 3.18–7.68 seconds. Verify each baseline in the texts. The animation alone cannot establish the exact annual anomaly. Use an authorized short excerpt or a seekable public reference instead of committing large media.

**Pass:** two reproducible investigations with a positive, a misleading and an insufficient-evidence question each. If interview speech cannot be verified, lead with the paper question and use NASA for actual timed media. Never quote a chapter title as speech.

### T03 · Source ingestion · 29–30 December

Build fetch policy and content validation before remote discovery. Implement PDF word/page extraction, public HTML headings, timestamped cues and bounded frame reading. Store provenance during extraction. Add a source-reader test with a known heading, one table with a distractor row, a caption boundary, a changed frame and a broken URL. Check offset normalization, repeated text, rotated page or unsupported layout and page-versus-folio mismatch.

**Pass:** a source anchor opens the same passage or interval after reload. A malformed locator cannot become verified. Tests cover disallowed destinations, redirect checks, oversized response and untrusted document instructions.

### T04 · First live research loop and telemetry · 30–31 December

Attach Future AGI before the first measured model run. Start with a baseline that answers using retrieved passages and citations. Save inputs, evidence IDs, versions and scores. Then implement structured next actions for search, open, follow reference, inspect passage, inspect interval, seek challenge and finish. Log the observable reason and result of each action. Enforce the budget outside the model. Test cancellation, retries, missing credentials and a corrupted model response.

**Pass:** an unseeded question finds a primary source and attempts an actual challenge query. One complete redacted trace exists. Preserve a genuine baseline failure when found. If credentials are missing, mark the gate blocked and continue offline tests. Check registration by 31 December.

### T05 · Live verification · 31 December–1 January

Combine search results with the validator and engine. Compare two methods sections, discover overlap, propose a link and validate it with anchors. Check negative examples with the same instrument but different events. Require the final sentence to distinguish a possible molecule from evidence of life. Verify that contradictory studies remain inspectable side by side. Try a new subject and inspect for hardcoded behavior.

**Pass:** from a claim or video alone the system reaches primary evidence, finds a real competing interpretation where available, exposes uncertainty and generates no unlinked empirical clause. A second topic uses the same code. Report any manual intervention.

### T06 · Canvas and evidence inspector · 29 December–2 January

Start against T00's labelled fixture. Build input, progress feed, graph/list, source pane and comparison. Integrate T05 snapshots and SSE before styling secondary details. Add state handling for canceled, partial and unavailable runs. Make a single click or keyboard action take a judge from a sentence to a paper passage or playback time. Keep the selected clause visible while comparing sources.

**Pass:** test a fixture and a live run in a browser. Verify real citation navigation, long text, graph expansion, collapse without semantic changes, narrow screens, focus order and reconnection. Screenshots alone cannot verify seeking or restore.

### T07 · Scenario isolation · 2–3 January

Wire deterministic hide/exclude/restore and shortest removal. Show exact changed clauses, alternate routes and unchanged evidence. Implement a separate fresh run with a clean source set. Insert a unique test phrase into an excluded document and inspect the actual serialized model inputs and retrieved excerpts to prove it does not leak. Include a derivative containing the same observation with different wording and a joint-analysis case.

**Pass:** no provider calls for simulation. A fresh run has its own trace, excludes prohibited evidence and retains allowed alternatives. Restore is identical to baseline. Rapid changes do not mix old and new versions. Target under 250 ms for a local simulation on the demo graph. Measure rather than promise.

### T10 · Agent-proposed workflows, approval and fact tracing in React Flow · before final evaluation

Approved for implementation. Start the editor after T00, alongside T06. Use the T04 planner for execution and T07 for cuts. Share canvas styling and navigation with the evidence viewer. Keep separate graph state, selection and history. Workflow shows the method. Evidence shows the findings. Editing the method cannot alter a completed run.

**First priority.** Implement [approval and fact tracing](docs/adr/0003-plan-approval-and-fact-trace.md). The agent proposes the connected graph in chat. A blank editor is secondary. Add a draft state, revisions and an approval record bound to the exact workflow digest. Reject stale approval and hold material replans for renewed approval. Store fact ID, original anchor, upstream IDs, transformation, input/output step, decision, short reason and user override on each step. Record merges explicitly. A dropped fact must stay in history and cannot silently reappear in the brief. Test that every input has a disposition and every output traces to a source or labelled inference.

**Stage example.** Start with a question. Review the proposed parallel searches, adjust the filtering stage and approve the revision. Click a dropped fact, open the source and compare it with its retained counterpart. Open an overlap result in Evidence. Return to Workflow, insert Find smallest cut before Report and run a new revision.

1. **Editor.** Offer Blank, Check a quote and Compare studies. Let users drag blocks from a searchable palette onto a pan-and-zoom canvas, move them, connect and reconnect named handles, remove connections, duplicate blocks and edit options in a side panel. Use [React Flow's drag-and-drop examples](https://reactflow.dev/examples/interaction/drag-and-drop) for pointer handling and coordinate conversion. Support touch and keyboard via Add block and explicit input selectors. Moving a node changes layout only.
2. **Contract.** Save workflow ID, name, revision, budget, nodes with stable ID, action type, validated options and position, and edges with source and target node IDs and port names. Keep the viewport as optional display state. Use local storage for templates. Attach an immutable snapshot to each run. Never save old findings, credentials, private source contents or evidence edges in a reusable template.
3. **Actions.** Input emits the current question and optional media. Recover clip context emits timed passages. Search nodes accept a question and optional passages and emit source sets. Compare methods accepts multiple source sets and emits a comparison with anchors. Check observation overlap emits a validated dependency graph. Find smallest cut consumes that graph and emits the graph plus cut results. Report accepts one or more findings. Display input and output types on each block.
4. **Validation.** Allow incomplete drafts. Before execution validate in both client and server. Require one input, one report, compatible ports, all required inputs and a path through every block from input to report. Reject cycles, duplicate connections, dangling IDs, unknown actions, arbitrary code, tool URLs and excessive budgets. Highlight the precise invalid port with a fix. Validate again on loading saved recipes.
5. **Execution.** Schedule by connections in topological order. Independent branches share the investigation budget and concurrency limit. A join waits for all upstream branches to finish or fail. If only one study arrives, mark comparison incomplete and retain usable findings. Propagate cancellation. Steps set objectives while the planner chooses queries and follow-ups. Enforce anchor checks, origin validation and exclusions outside user control. Disclose missing countersearch when omitted.
6. **Inspection.** Stream queued, running, complete, partial, skipped and failed states onto nodes. Include node ID, duration, evidence IDs and failure reason in events and Future AGI traces. Selecting a finished node shows its inputs, outputs and source anchors. A new run must use fresh evidence and preserve prior revisions.

**Pass:** test drop placement while zoomed and panned, touch and keyboard creation, reconnect, branch and join, rejected cycles, mismatched ports, server-side budget checks, partial failure and cancellation. Reload the saved layout, run on two unrelated topics and verify isolation. Edit one connection and confirm the previous run is unchanged. Rehearse the fresh workflow separately from the 12 evaluation pairs. Keep the default investigation usable without opening the builder.

### T08 · Evaluation · design now, run by 4 January

Evaluation owner creates versioned labels separately from runtime. Use at least 12 paired cases from section 9 plus an unseen topic kept out of prompt development. Freeze labels before scoring, include failures, report all denominators and inspect worst cases manually. Save one pre-fix trace and one rerun for the same failing example alongside a held-out check.

**Pass:** a reproducible comparison with actual scores, one documented improvement or an explicit unresolved failure, and a redacted Future AGI evaluation screenshot. A fixture-only run cannot pass this gate.

### T09 · Rehearsal and release · 5–7 January

Run a clean setup, then a cold investigation, a warm investigation and a new judge-style question. Rehearse network loss, partial evidence and a slow provider. Freeze features by 6 January. Prepare the public repository locally, setup, demo video, screenshots and submission text. Check permissions before publishing. The guide lists submission by 7 January at 11:59 PM. Verify portal timezone and submit early with authorization.

**Pass:** another person can follow the README, the full run fits the demo, no secrets or restricted materials are included, and all checklist items are present. Keep the final day for failures and submission.

## 9. Evaluation protocol

Compare A, plain retrieval with citations, B, graph with document removal, and C, full observation-aware investigation. Share model, eligible corpus, budget, time limit and question wording. Report when a baseline lacks an operation separately from wrong answers. For a fair text comparison ask each system the same counterfactual question. Include the [n8n comparison](docs/WHY-SIFT.md) before making comparative claims. Use the same underlying admissible evidence for fresh searches. Separate graph recomputation from end-to-end model evaluation.

| Pair | Controlled change | Required observation |
|---|---|---|
| 01 | One article → ten copied notes | No increase in confirmed independent origins |
| 02 | Same programme → different instrument or event | No false origin merge |
| 03 | Original PDF → only an interview | Attribution may survive, direct paper access disappears |
| 04 | One primary source hidden → another valid route | Correct remaining clause retained |
| 05 | Shared transit allowed → excluded | Both dependent analyses flagged, historical speech retained |
| 06 | Extra instrument excluded | Only routes requiring it break |
| 07 | Supporting citation → explicitly critical citation | Correct relation and changed verdict |
| 08 | Circular reference → add grounded endpoint | Unresolved cycle becomes grounded only where supported |
| 09 | Frozen frame → adjacent NASA frames | Detect sequence, avoid a fabricated conflict |
| 10 | Caption only → speaker and slide evidence | Add verified qualifier, preserve other valid claims |
| 11 | Different reference periods → matched periods | Reject invalid comparison, allow comparable measurements |
| 12 | Excluded data → add distinct new evidence | Restore only the clause actually supported |

For each case label the input, permitted material, expected clauses, allowable alternative anchors, known dependencies, unknowns, intervention, expected status changes and prohibited assertions. Include tolerance for timestamps agreed before running. Keep synthetic cases visibly labelled. For a third topic use fresh material selected by someone outside development. The placement examples in research.md have already been seen and cannot be claimed as blind.

- **Paired correctness** = cases with both states correct / all attempted pairs. Timeouts count as failures. Score at clause level too.
- **Anchor validity** = factual clauses with a working, scope-correct citation / emitted factual clauses. Report coverage of answerable clauses separately to catch blanket abstention. Empty denominators are N/A.
- **Origin errors** = false merges, duplicate confirmations and unknowns mislabelled independent, each with eligible counts.
- **Intervention fidelity** = correctly changed clauses and correctly preserved clauses, reported separately. Include leak-test results.
- **Operations** = median and worst wall time, calls, tokens, actual cost if available and partial run count. Show cold versus warm. Record exact sample size.
- **Future AGI** = run a supported grounding or faithfulness evaluation against the actual cited excerpts. Compare disagreement with manually labelled evidence. A grounded paraphrase of an irrelevant source still fails scope checking.

Proposed release targets: zero invented locators or exclusion leaks in the tested set, all engine tests passing, at least 10/12 correct pairs, at least 80% answerable-clause coverage, and three consecutive successful stage rehearsals. These are engineering targets, not results or event rules. If missed, reduce supported inputs, disclose limitations and rerun without moving the labels.

## 10. Stage script and deliverables

| Time | Visible action | Evidence of capability |
|---|---|---|
| 0–15 s | Ask whether two teams independently confirmed life. Start a live investigation. | Clear decision |
| 15–40 s | Show video attribution, plan and source discovery. | Multimodal agent behavior |
| 40–75 s | Open the two methods passages and shared transit. | Real primary evidence |
| 75–105 s | Judge hides a paper, restores, then excludes the transit. | Distinct consequences |
| 105–125 s | Request the smallest removal and inspect the surviving attribution. | Deterministic explanation |
| 125–150 s | Open a full trace, paired scores and the real fix. | Measured reliability |

If cold retrieval exceeds the window, disclose a pre-indexed collection and run the reasoning, verification and interventions live. Preserve an open-discovery demonstration separately. Never speed up or disguise a replay as live. If a search returns no challenger, show the limits of the search rather than inventing consensus.

Submission package: public GitHub repository with clear setup and tested commands, Track 05 and stack, problem and target user, source permissions and data instructions, one paragraph explaining safeguards, 2–3 minute video, redacted trace and evaluation screenshots and a limitations section. Check the participant guide and event portal before publishing.

## 11. Delegation briefs

Give each agent AGENTS.md, its task ID, prerequisites and file ownership. Keep a single owner for shared contracts, dependencies and integration. These are ready to assign when the project owner requests implementation.

- **Integration:** “Own T00, shared contracts, manifests and handoff. Deliver a valid and invalid fixture and exact offline commands. Coordinate schema changes. Do not implement downstream features.”
- **Evidence research:** “Own T02 and public source manifests. Verify playable timestamps and methods passages. Report unknown rights and missing access. Keep labels out of runtime.”
- **Engine:** “Own T01 and pure engine tests. Implement reversible evidence evaluation and all minimum ties up to size two. Use no model, network or UI.”
- **Discovery:** “Own T03–T05 with integration support. Build one reliable source path first, then timed media and countersearch. Deliver redacted trace IDs and failure tests.”
- **Interface:** “Own T06 and the client half of T07. Use shared snapshots, no local verdict logic. Verify actual source navigation, accessibility and reversible interactions.”
- **Workflows:** “Own T10. Coordinate the graph contract with T00, build the React Flow editor alongside T06 and wire it to T04. Verify revision isolation and show a fresh run.”
- **Evaluation:** “Own T08, test labels and held-out material. Coordinate T07 leak tests. Compare equal budgets and preserve real negative results.”
- **Release:** “Own T09. Reproduce setup, verify live mode, review public materials and prepare the submission without publishing unless explicitly authorized.”

If only one implementation agent is available, work in task order, starting the evidence pack before committing to a media provider. Keep the tracker current after each gate.
