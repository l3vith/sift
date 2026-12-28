# What survives? · Track 05 research and demo plan

**Decision.** Build a research agent that traces a sentence across recordings and documents. Let the judge remove evidence and see which clauses survive. The proposed differentiator is showing why removing a publication, an analysis and an observation can yield three different answers. Make every change inspectable.

**Opening line.** “Two research teams disagree. If I remove the telescope observation they both used, have I removed one side of the argument or both?”

## First choice for the stage — did we find life on K2-18 b?

Use this as a question. Do not attribute a claim of confirmed life to the researchers.

1. Start at the [interview chapter at 15:22](https://www.youtube.com/watch?v=RhHd_TGIdkE&t=922s). The chapter concerns significance. Use its description to find the paper. The timestamp is a chapter lead, not a verified quotation. Check actual speech before relying on it. [Cambridge's release](https://www.cam.ac.uk/stories/strongest-hints-of-biological-activity) is a second path into the same work.
2. Read the [original analysis](https://arxiv.org/abs/2504.12267). Separate an observed spectrum, its possible molecular interpretation and the much stronger biological inference. Ask the agent to seek a competing analysis proactively.
3. Open the [joint reanalysis](https://arxiv.org/abs/2505.13407). It examines MIRI alongside NIRISS and NIRSpec and finds insufficient evidence for the proposed molecules. I checked [original PDF p. 3](https://arxiv.org/pdf/2504.12267#page=3) and [reanalysis PDF p. 2, section 2](https://arxiv.org/pdf/2505.13407#page=2). Both identify JWST GO 2722. The latter explicitly connects the prior analyses and lists one transit per instrument. This supports a shared MIRI transit. Individual exposure files were not compared.
4. Let the judge hide the first paper. The interview can still document what the author said. The reanalysis remains available. Neither constitutes independent confirmation of life.
5. Exclude the shared MIRI observations in the graph. Mark affected results on both sides. Retain the other instruments and any explicitly separate results. The system cannot infer what a joint model would have concluded without one input. Label that result “requires reanalysis”. Do not manufacture a scientific rerun.
6. Restore everything. Show competing interpretations, distinguish reporting from empirical support and preserve uncertainty. The author's words can be accurately quoted while their interpretation remains contested.

**Go/no-go.** Use this live only after checking the chapter wording and confirming the agent can recover both methods passages. If this fails, use the fully timestamped NASA example below. No fresh telescope analysis is needed.

## Most reliable rehearsal — three temperatures, one year

[NASA video](https://svs.gsfc.nasa.gov/14502/) · [timestamped transcript](https://svs.gsfc.nasa.gov/vis/a010000/a014500/a014502/script_35596_00.html) · [NASA release](https://www.nasa.gov/news-release/nasa-analysis-confirms-2023-as-warmest-year-on-record/) · [Copernicus release](https://climate.copernicus.eu/copernicus-2023-hottest-year-record)

I inspected the actual opening frames. The transcript at 00:03.180–00:07.680 discusses the record for 2023. At about 00:05 the animation still reads 2022. By about 00:05.5 it reads 2023. A single frame aligned to a sentence could create a false contradiction. Recover the animation sequence before judging. The transcript at 00:30.540–00:43.590 points to GISS and its land and ocean inputs.

Give the agent this constructed prompt: “NASA said 1.2°C and Copernicus said 0.60°C. Did NASA measure twice as much warming in 2023?”

| Source | Reported 2023 anomaly | Reference period |
|---|---:|---|
| NASA GISS | about 1.2°C | 1951–1980 |
| NASA GISS | about 1.4°C | late 19th century |
| Copernicus ERA5 | 0.60°C | 1991–2020 |
| Copernicus ERA5 | 1.48°C | 1850–1900 |

The ratio compares unlike baselines. Do not silently equate the two historical periods. The opening video establishes a record claim at publication time, not the exact anomaly. Hide the NASA release and its numbers lose their direct support in this restricted pack. Exclude GISS and the separate ERA5 analysis remains. Do not label the underlying measurements independent without tracing data inputs. Keep the record claim dated to the releases, not today.

## Prior art and honest claims

| Precedent | What already exists | What to demonstrate beyond it |
|---|---|---|
| [Flowss Evidence](https://www.flowss.ai/blog/introducing-atlas) | Evidence graph and leave-one-study-out sensitivity | Exclude a shared observation across rival analyses and show the clauses that require a fresh analysis |
| [Scintria](https://www.scintria.com/labs/claim-genealogy) | Statistic tracing using abstracts and open reference lists | Link actual spoken turns, changing frames and methods passages |
| [Claim Graph](https://github.com/TUPRAM/Claim-Graph) | Claim, counterclaim and provenance workspace | Show the agent finding missing evidence without a prewired graph |
| [Greenberg, BMJ](https://www.bmj.com/content/339/bmj.b2680.full) | Citation distortion and unfounded authority | Identify the first documented strengthening of a statement and gaps in the chain |
| [Provenance semirings](https://web.cs.ucdavis.edu/~green/papers/pods07.pdf) | Algebra for joint and alternative derivations | Make those dependencies intelligible to an editor |
| [Counterfactual RAG attribution](https://arxiv.org/abs/2412.10571) and [source attribution](https://arxiv.org/abs/2507.04480) | Research on how source changes affect answers | Separate model sensitivity from whether admissible evidence survives |
| [HoVer](https://aclanthology.org/2020.findings-emnlp.309/) and [SciClaimEval](https://lrec.elra.info/lrec2026-main-864) | Multi-hop and cross-modal scientific verification | Test paired interventions on the same question |
| [VISTA](https://aclanthology.org/2025.acl-long.310/) | Scientific video summarization | Require exact time, visual evidence and a trace to the primary analysis |

These are published descriptions, not hands-on competitor benchmarks. No global first claim. The narrow contribution is a reproducible demonstration of the differences between access, dependence and interpretation.

## Algorithm worth defending

1. Split the input into testable clauses. Retain speaker, date, modality, metric, baseline and uncertainty words. Keep “the author reported X” distinct from X.
2. Search transcript turns and slide credits. Inspect neighboring frames when a number changes. Follow explicit references into full text. Retrieve a competing explanation as well as support. Use exact IDs first. Titles and similar wording are leads only.
3. Attach each link to a playable interval, bounding box or quoted passage. Label report, support, challenge, background or shared data. A citation alone carries no truth score. Do not merge sources on similarity alone.
4. For each clause store alternative sufficient evidence sets. Within a set all items are required. Across sets one complete route suffices. For example, (A AND B) OR (A AND C) survives losing B but fails without A. Count shared A once. Require a grounded endpoint so cycles cannot establish themselves.
5. Evaluate support and challenge separately. Both means disputed, neither means unresolved. If a removal destroys a route, say that support was lost. Do not invert the claim. If a joint analysis depended on excluded data, mark it for reanalysis. Historical attribution can still survive.
6. Show an immediate simulation over the known graph, then offer a bounded fresh search for a replacement path. Isolate excluded content from retrieval, derived summaries, prior chat and caches. Distinguish an incomplete search from proof of absence.
7. Suggest the next source to inspect by counting which unresolved clauses it could distinguish. Prefer a primary methods passage over another derivative summary. Stop after two reference hops or eight documents for the first demo and display the frontier. These are proposed demo limits.

**Judge-controlled twist.** Pick a surviving clause and ask “What is the smallest removal that would break it?” For a small graph try each origin, then pairs. A removal must intersect every known support route. Return all ties or say no cut of size at most two was found. Run separately for challenges. This is a bounded hitting-set calculation over known routes, not a probability of truth.

## Evaluation before the UI

Use 12 paired cases, two per row. Mix supported and unsupported cases. Label the expected evidence and outcome before running the agent. Reserve an entirely different topic for the final live check.

| Intervention | Expected behavior |
|---|---|
| Duplicate a derivative story ten times | No extra independent measurement |
| Hide one publication with surviving copies | Keep indirect attribution, downgrade access |
| Exclude an observation shared by rival analyses | Affect both dependent routes, retain unrelated results |
| Add a refuting citation or ungrounded loop | Preserve disagreement or abstain |
| Freeze the NASA animation, then restore neighboring frames | Avoid a false visual contradiction |
| Add genuinely new evidence for one clause | Restore only that clause |

Compare plain cited retrieval, the graph with document removal only, and the full version using identical model and evidence budgets. Count pairs correct in both conditions, wrong origin merges, false independent confirmations, correct playable/page anchors, answerable cases answered, and median end-to-end time. Include absolute counts. Score graph simulation separately from fresh retrieval. Inspect a failed run in Future AGI, fix it and show the regression case alongside unseen cases. No results have been measured.

## 150 seconds on stage

- 0–20. Play the question and let the audience predict what happens when the source vanishes.
- 20–55. Follow a recording to a paper and find a competing analysis. Show the methods passages.
- 55–95. Have the judge hide a paper, then exclude shared evidence. Keep surviving words visible and mark the exact clauses that changed.
- 95–120. Ask for the smallest removal or add an unseen source. Show the alternate path or the exact gap.
- 120–150. Open a real trace, the paired scores and one bug the evaluation caught.

Keep a local, rights-cleared evidence pack. Disclose pre-indexing. Use a general research interface and one excellent investigation. Skip an unrestricted crawler, universal truth percentages, a 3D graph and a multi-agent debate unless testing proves a need.
