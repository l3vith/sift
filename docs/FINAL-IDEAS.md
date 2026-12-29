# Sift · Final product shortlist

29 December 2026 · Research recommendation. This supersedes the ranking in [the brainstorm](../ideas.md) and [follow-up](RESEARCH-GAPS.md). It does not change approved engineering scope.

Start with someone preparing a literature review or fact-checking a draft. The unit of work is a sentence they intend to publish. A reader should be able to challenge a word, inspect its evidence and request a targeted repair.

I searched public discussions for citation errors, missing studies, contradictory results, overlap, search history, notes and interviews. These are selected anecdotes. They support the problem statements, not prevalence, purchase intent or a measured advantage over a particular agent. Ranking weighs direct user pain, fit with Sift and whether a judge can falsify the result.

## Build one connected demonstration

### 1. Check the exact words a citation supports

A [reviewer](https://www.reddit.com/r/AskAcademia/comments/1wfvkdi/) recognized a misrepresentation of their own work. A [Deep Research user](https://www.reddit.com/r/ChatGPT/comments/1x32q4c/) found mismatches after opening citations.

Let users paste a paragraph and select any phrase. Show the source passage, page, accessible material and the narrowest supported rewrite. Preserve qualifiers, scope and attribution. If only an abstract was read, show it. Test by replacing “associated with” with “caused” on an observational claim. Flag the change and leave an unrelated supported clause intact.

### 2. Count independent observations and challenge them

Researchers describe [partially overlapping samples](https://www.researchgate.net/post/Should_you_include_studies_in_a_systematic_review_that_have_overlapping_samples) and [duplicate cases in large databases](https://www.researchgate.net/post/How_to_deal_with_studies_from_large_databases_in_meta-analysis_and_prevent_duplicate_cases).

Separate documents, analyses and observations. Show the passage establishing reuse. If overlap is uncertain, compare both assumptions. Hide one report, then exclude the shared data. Preserve independently supported clauses and historical attribution. Partial overlap must never collapse to a confident single count.

### 3. Diagnose a missed paper and repair the search

A [reviewer found relevant references absent from their own search](https://www.reddit.com/r/research/comments/1o23snl/). A [doctoral writer](https://www.reddit.com/r/PhD/comments/1ftcon2/) describes getting lost following citations.

Let the reader provide a known missing paper. Replay the search one restriction at a time. Show whether a synonym, date filter or database change recovers it and how many additional candidates that adds. If the cause cannot be isolated, say so. After approval, search specifically for missing evidence. Stop at the budget and show unresolved leads. Test with a synonym-only match, a duplicate and an inaccessible record. Recovering one known paper cannot establish full coverage.

### 4. Preserve a reproducible methods record

A [review author](https://www.reddit.com/r/academia/comments/1cdp6rp/) had six articles but could no longer reconstruct the queries that produced them.

Record platform, exact query, date, results, failure state, citation hops, exclusions and manual additions. Export the history with the brief. Replay saved decisions separately from rerunning a changing index. Test with a timeout, a valid empty response and a hand-added paper. Never invent a query to explain a hand-added source.

## Next additions, in order

5. **Explain disagreements.** A [PhD researcher](https://www.reddit.com/r/PhD/comments/1x8yjlg/) struggled to distinguish conflicting findings from method differences. Compare population, measure, time window and analysis with linked passages. Test with different endpoints and a genuine disagreement. A method difference alone cannot prove why results diverged.
6. **Remember why a source mattered.** A [doctoral reader](https://www.reddit.com/r/PhD/comments/1wrgp3x/) forgot which argument each saved paper served. [Zotero users](https://forums.zotero.org/discussion/77809/best-practices-for-organizing-quotes-in-zotero) describe organizing quotations. Save the user's purpose, source version, excerpt and target paragraph together. Retrieve by argument and retain a rejected source's exclusion reason.
7. **Return to interview context.** A [journalist](https://www.reddit.com/r/Journalism/comments/1whwbej/) describes working from one- to two-hour interviews. Click a draft quotation to play the authorized recording with the preceding question and following qualification. Test a clipped quote followed by a correction. Require human confirmation of uncertain speakers.

## Decision for the hackathon

Keep the current K2-18 b demonstration. Let a judge replace “two analyses” with “two independent observations.” Trace the unsupported wording to the shared transit. Remove it, show the changed sentence, then offer to find a separate observation. Let the judge inspect why a new candidate qualified or failed. Hand over the search record and replayable decision.

The existing sample demonstrates dependency removal and local replay. Live phrase checking, search diagnosis and a complete methods log are proposals. Defer sponsor graphs, time travel, code auditing and general workflow authoring until this loop works. Retain the existing workflow as the place to inspect and approve it.

Compare against Claude and Codex with identical materials, explicit instructions, tools and time. Give a second reader the output. Measure time to locate the passage, incorrect edits, missed duplicates and whether that reader can reproduce the decision. If a generic agent matches the result and handoff effort, the differentiation remains unproven.
