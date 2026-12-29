# Sift research opportunities · 29 December 2026

**Give a skeptical reader control over the exact words they can defend.** Start with journalists and student editors checking a draft before publication. They need to know which sentence to change, why, and how to get the missing evidence before deadline. Academics can use the same controls during review. This audience choice is a hypothesis. No user interviews or head-to-head runs have been conducted.

## Where to compete

[Claude Research](https://www.anthropic.com/research/multi-agent-research-system) can plan and parallelize searches. [Codex](https://openai.com/codex/) can build and run bespoke checks. [Elicit](https://support.elicit.com/en/articles/14759154-systematic-reviews-in-elicit) already guides screening and extraction. Treat these as strong baselines. A sufficiently equipped agent could implement every idea here. Test whether a second reader can reproduce the decision without reconstructing the first person's prompts, scripts or assumptions.

The current K2-18 b sample already lets you remove shared data. The next product step is to carry that intervention all the way into an editable sentence, then have the agent try to repair the gap. The following proposals extend [the original ten](../ideas.md). None are shipped features.

## Build these three together

### 11. Edit a claim and see exactly where support ends

A writer changes “two analyses” to “two independent observations” and keeps the citation. Let the writer edit inline. Track the subject, quantity, independence qualifier, time and attribution against anchored evidence. Highlight only the unsupported words. Offer the smallest defensible rewrite and show the supporting passages before applying it.

**Test** — Change “two analyses of one observation” to “two independent observations.” Flag independence and the observation count. Preserve the existence of two analyses. A harmless paraphrase should trigger no warning. If a proposed interpretation cannot be resolved, request review.

### 12. Search for the one missing piece

When support fails, show the evidence that would change the decision. Offer the reader a choice between narrowing the sentence and spending a bounded search budget. For an independent observation, search for distinct acquisition dates, instruments and observation identifiers. Explain why each candidate qualifies, duplicates prior evidence or remains ambiguous.

**Test** — Supply a copy, a reanalysis, a genuinely distinct comparable measurement and a record with no identifier. Only the distinct measurement can satisfy the independence requirement. It may still disagree with the claim. Keep disagreement visible. Run the approved search in a clean context and preserve the original result.

### 13. Replay what was knowable on a particular date

A fact-checker needs to distinguish an incorrect statement from one superseded later. Store the period being measured separately from release date, revision date and retrieval time. Require archived versions for historical claims. Recompute affected sentences when the reader moves the cutoff. Preserve attributed historical quotes.

**Real test** — The [July 3 BLS release](https://www.bls.gov/news.release/archives/empsit_07032025.htm) estimated June 2025 US nonfarm payroll growth at 147,000. The [August 1 release](https://www.bls.gov/news.release/archives/empsit_08012025.htm) revised June to 14,000. Both concern June. At the August cutoff, preserve “BLS initially reported 147,000” and update “the latest estimate is 147,000.” At the July cutoff, the August document must never enter model context. Avoid calling either value final.

## Nine more opportunities

| ID | Pain and product behavior | Adversarial acceptance test |
|---|---|---|
| 14 | A student cites methods behind a paywall. Show the exact material the agent saw for each clause, from metadata through supplement. | Abstract supports the result but omits subgroup size. Keep the result attributed and leave size unresolved until the relevant page is available. |
| 15 | A literature review silently changes its rules. Let the reviewer change one eligibility criterion and see the newly admitted papers and affected sentences. | Shift the year threshold by one. Only boundary papers change eligibility. Never label an unscreened paper excluded. |
| 16 | A search failure gets summarized as “no evidence.” Preserve platform, exact query, date, result limits, failures and inaccessible leads. | Simulate a timeout, an empty result and a truncated list. Report three distinct states and retry only the failed request. |
| 17 | Two studies call different measures “engagement.” Compare instrument, scoring, cutoff, population and time window before pooling. | Separate minutes watched from daily visits. Allow equivalent units after conversion. Missing definitions require review. |
| 18 | A headline emphasizes a secondary outcome. Compare a dated preregistration, amendments and published outcomes side by side. | Detect a changed primary endpoint and locate a documented amendment. Never infer intent or misconduct. |
| 19 | Multiple experts disclose the same sponsor. Show funding relationships separately from shared datasets. | Two different cohorts, one sponsor, one missing disclosure. Keep both cohorts distinct. Missing disclosure means unknown. |
| 20 | A statistic changes because the denominator changed. Attach a reproducible calculation to the sentence with source cells, filters and units. | 80 placements among 100 applicants and 200 eligible students gives 80% or 40%. A draft saying “80% of eligible students” must fail. |
| 21 | A paper and its analysis disagree. Connect a draft claim to documented filters in a supplied script diff and run log. Treat code as text. | A dropped subgroup affects one estimate. Flag only that estimate for reanalysis. A comment-only change should pass. |
| 22 | Reviewers disagree about whether two sources share data. Preserve competing interpretations and compute what holds under both. | Toggle a provisional shared-data link. Keep the publication count fixed and show the range of independent observation counts under the two assumptions. |

## Evidence behind the bets

- [PRISMA reporting checklist](https://www.prisma-statement.org/s/PRISMA_2020_expanded_checklist-yc78.pdf) motivates recording search coverage. [DeepResearchGym](https://arxiv.org/abs/2505.19253) explains the reproducibility problem with changing retrieval results.
- [Cochrane on selective reporting](https://www.cochrane.org/authors/handbooks-and-manuals/handbook/current/chapter-08) and [measurement practices](https://doi.org/10.1177/2515245920952393) motivate checking endpoints and definitions. [Sponsorship research](https://pubmed.ncbi.nlm.nih.gov/28207923/) motivates making disclosures inspectable without assigning a truth score.
- [Crossref](https://www.crossref.org/documentation/retrieve-metadata/retraction-watch/) warns that coverage of corrections is incomplete. Absence of an alert cannot certify a source. [ALFRED vintage dates](https://fred.stlouisfed.org/docs/api/fred/series_observations.html) show a practical way to retrieve historical data releases.

These sources document relevant research problems and existing capabilities. They do not establish that a specific model fails these tasks.

## Stage and evaluation

**0–30 seconds** — Ask a judge to strengthen one phrase in the K2-18 b draft. **30–70** — Trace the edited phrase to both papers and one transit. **70–110** — Exclude the transit, preserve the attribution and show the smallest safe rewrite. **110–150** — Ask the agent for independent evidence. Show a rejected duplicate and either a grounded new candidate or a bounded gap. Export the decision. Label any fixture replay explicitly. Keep the BLS example for a second-domain test.

Run six cases with one trap and one clean control each, covering edits, shared data, dates, inaccessible text, measurement definitions and denominators. Freeze identical source packs. Give Claude and Codex the same explicit checklist, file access, time and tool budget, including permission to write checking code. Record model versions and costs. Separately test live search with equal query limits. Blind reviewers to system identity when scoring outputs.

Track missed unsupported edits, false alarms on controls, correct preservation of unaffected clauses, future-source leaks, and time for a second person to reproduce a changed conclusion. A proposed pilot gate is zero future-source leaks, at least five of six traps caught, at most one false alarm and faster median handoff than the strongest baseline at equal or better accuracy. Twelve cases guide development only. If a checklist matches Sift, drop the superiority claim and investigate where readers still spend time.
