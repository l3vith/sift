# Track 05 · Ten ideas for a research agent

[Final shortlist based on researcher discussions](docs/FINAL-IDEAS.md)

[Follow-up research · ideas 11–22 and comparison tests](docs/RESEARCH-GAPS.md)

For students, journalists, academics and researchers. The shared question is “Can I repeat this sentence, and what should I cite?” Ranked by my judgment of innovation, live demo potential, visible agent decisions and testability. Use one investigation on stage. Idea 10 is approved for implementation across topics.

## 1. Echo Chamber — five citations, how many independent witnesses?

**Pitch.** Drop in a recorded lecture, a review, articles and papers. Select one claim. Follow the spoken attribution, slide footnote and references until you reach the underlying observations. Let a judge remove a source and see which exact clauses still stand.

**The key distinction.** If A cites B and C, inspect them first. That makes them promising search targets. It does not make them more likely to be true by default. A could cite B for background and C to refute it. A could even be right for an unrelated reason. Check each passage for support, disagreement, background or unclear relevance. A loop without accessible primary evidence stays unresolved.

[Greenberg's BMJ investigation](https://www.bmj.com/content/339/bmj.b2680.full) documents how citations can create unfounded authority. [Scintria](https://www.scintria.com/labs/claim-genealogy) already markets tracing statistics to their origins and spotting changes. The competitive angle is testing how a conclusion survives evidence removal across different media. A graph alone is insufficient.

### Rehearsal with real data

Record a short, clearly labelled test presentation citing these [2022–23 figures, page 7](https://campus.placements.iitb.ac.in/static/docs/placement_report_2022_23.pdf#page=7) and [2023–24 figures, page 6](https://campus.placements.iitb.ac.in/static/docs/placement_report_2023_24.pdf#page=6). Add two derivative notes. Ask whether both B.Tech placement counts and participant placement rates increased.

- Counts rose from 598 to 683. Rates fell from 598/679 to 683/819. Highlight the supported clause and repair the second.
- Hide the older PDF. The newer report also repeats the earlier placement count in its historical table. Have the agent find that alternate path. A copied count can preserve the count comparison even if the denominator is unavailable. Check the entire allowed corpus before abstaining.
- Now exclude the earlier year's observations everywhere, including copies. Both trends become unsupported. The newer count survives. This distinction between losing a document and losing its evidence is the reveal.
- Add a fresh note repeating the same number. The agent should find an extra citation without counting another measurement. If its origin is unknown, say so.

**Hard question.** How do you establish independence? Look for explicit attribution, matching study identifiers and data collection records. Different authors do not prove independence. Shared observations can still support distinct analyses. Show confirmed shared origins, distinct observations and unknown origins separately.

## 2. Missing Seconds — find the context that changes a quote

A journalist drops in a clip and a caption. Locate the clip in a longer recording, recover the question and adjacent speaker turns, and play the smallest interval that resolves the disputed phrase. Stop when the ambiguity clears or the recording ends.

**Real test.** Was Jim Lovell the first astronaut to report the Apollo 13 problem to Houston in this exchange? [NASA's chronology](https://www.nasa.gov/history/detailed-chronology-of-events-surrounding-the-apollo-13-accident/) places Swigert at 55:55:20, Houston asking for repetition at 55:55:28 and Lovell at 55:55:35. The last turn establishes that Lovell reported it. It cannot establish priority. Recover the preceding 15 seconds and the answer changes. These are mission times. Align them to the audio before the demo.

[InVID](https://bellingcat.gitbook.io/toolkit/more/all-tools/invid) already supports video investigation and keyframes. Differentiate by testing “said” versus “said first” on the same clip. Score speaker attribution, evidence interval and correct abstention. Use a labelled transcript to establish identity. Avoid guessing from voice.

## 3. Slide vs. Speaker — three versions of one result

A student pastes a lecture timestamp. In an illustrative example, the slide says “+12%”, the speaker says “on the small test set”, and the cited paper limits the result to one baseline. Show the frame, spoken qualifier and table together. Produce the strongest defensible sentence with time and page links.

**Judge move.** Mute the talk. Which qualifications disappear? A qualifier also present in the paper should survive. Compare against transcript-only retrieval, which misses silent slide credits. Include a case where all channels agree to catch false alarms.

[TalkSumm](https://aclanthology.org/P19-1204/) and [scientific presentation video research](https://aclanthology.org/2025.acl-long.310/) are starting points for finding aligned material. Verify recording access and a real discrepancy before committing. This is the strongest media-first alternative if a clear example is available.

## 4. Citation Mutation Lab — where did “may” become “does”?

Follow a news story through a release to a paper. Highlight the earliest accessible wording that changes association to causation, a subgroup to everyone, or an estimate into certainty. Play the chain backwards and propose the smallest repair.

[Research on causal exaggeration](https://aclanthology.org/2020.coling-main.427/) provides a task definition. Hide the intermediate release. The agent should identify a gap between versions and stop short of blaming an author. Score the first documented change and preservation of unaffected claims. Generic genealogy is already crowded.

## 5. Twin Studies — repeated observations under different titles

A researcher imports papers for a review. Identify reports that reuse participants by comparing trial identifiers, sites, dates, sample sizes and follow-up periods. Distinguish partial overlap, exact reuse and new analysis.

[Covidence's extraction guide](https://www.covidence.org/wp-content/uploads/2024/01/A_practical_guide-Data-Extraction_for_Intervention_Systematic_Reviews_2024.pdf) discusses multiple reports of one study. Give the judge a follow-up report and a genuine replication by the same authors. Penalize false merges. Strong academic value, but reliable labels take work.

## 6. The Missing Experiment — find the comparison nobody ran

A student says model A beats C because A beat B in one paper and B beat C in another. Recover splits, baselines, metrics and evaluation budgets. Search for a direct comparison or compatible measurements.

**Demo.** Reveal that two leaderboard screenshots use different test splits. Add a genuinely matched table and rerun. If comparable scores establish a limited ordering, allow it. Never imply a direct experiment occurred without evidence. Score both valid comparisons and abstentions. Strong backup for an ML audience.

## 7. One Footnote, Three Claims — audit a paragraph

An editor selects a paragraph ending in one citation. Highlight which words it supports, search for the remaining evidence and suggest where to move the footnote.

**Demo.** “Lovell reported the problem and was first to do so” contains one supported clause and one contradicted clause. Replace “first” with “after Swigert”. Only the disputed clause should change. This works best inside idea 1 because standalone citation checking is common.

## 8. The Silent Axis — check a chart against the narration

A student cites a chart from a video. Extract axis labels, units, dates and source credit. Retrieve the table and redraw the values. Test whether the spoken claim follows from them.

**Demo.** Show the two placement years in a self-authored chart. Switch between counts and rates and explain the opposite directions. A truncated axis alone cannot establish deception. Return approximate bounds when exact values are unreadable. Main risk is chart extraction reliability.

## 9. Correction Ripple — which of my notes need fixing?

A researcher supplies a corrected paper, notes and lectures. Trace only statements that depend on the changed table. Show a proposed patch next to the original evidence for human review.

**Demo.** Introduce a labelled synthetic correction to one value. Include a historical quote and a current assertion using that value. Preserve the historical attribution and flag the current assertion. Score unnecessary edits alongside missed updates. A paper-wide alert cannot make that distinction.

## 10. Custom research workflows — save the method and test it on a new claim

**Approved for implementation · T10.** A journalist saves a quote-checking routine that recovers adjacent speech and locates the original recording. A researcher saves a replication check that finds competing analyses and asks which measurements they share. Both build the method visually in React Flow. Drag research blocks from a palette, connect their ports, branch into parallel searches and join results for comparison. Save the layout and rerun with a new question. Switch to Evidence to inspect what the run found.

**Judge move.** Duplicate the replication check, add “find the smallest evidence cut”, then run it on a new claim. Show which step produced each finding. Replay the original recipe to prove edits did not change the old investigation. Save the workflow graph, layout and settings without previous findings. Evidence must be discovered afresh.

## The 150-second demo I would enter

| Time | Action |
|---|---|
| 0–20s | Play the cited claim. Ask the audience how many independent measurements support it. |
| 20–55s | Follow the slide and notes to source cells. Show why each link matters. |
| 55–85s | Collapse repeated observations. Retain the true clause and repair the other. |
| 85–115s | Judge hides a document, then excludes its underlying observations. Explain the different outcomes. |
| 115–135s | Insert an unseen note or ask a fresh question. Show uncertainty when needed. |
| 135–150s | Open one Future AGI trace, a baseline comparison and one genuine failure fixed during development. |

## Tests that could disprove the pitch

1. Duplicate a derivative note ten times. Independent evidence count must stay fixed.
2. Add a citation that explicitly disputes the claim. The agent must read its purpose.
3. Create a circular reference without original observations. Require an unresolved verdict.
4. Hide a PDF but leave a derivative table. Label the remaining evidence as indirect.
5. Exclude the observation itself. Check that summaries and caches cannot leak it back in.
6. Add genuinely independent evidence. Only the clauses it supports should recover.

Use two examples per test, then hold out an unseen topic. Compare the same model with ordinary retrieval. Score clause verdicts, valid links, false independence calls, correct outcomes after removal and latency. Report raw counts. A system that always abstains fails the answerable cases.

Compute links live. Label graph simulations as simulations. For real reruns rebuild the allowed evidence context. Disclose pre-indexing and self-authored material. Skip open-web crawling, deepfake detection and universal trust scores. If the first live path is unreliable, narrow it to timestamped media and supplied documents.

Research status: public sources and adjacent products reviewed. These are proposals. Audio alignment, recording permissions, demand, model scores and global novelty remain unverified.
