# Before you publish that placement number

A proposal for Track 05 · Future AGI Hacks

## The reader and the decision

A student newspaper editor receives a draft headline about campus placements. Should they publish it, narrow it or ask the placement office for evidence? Return one defensible sentence, the original cells, and the missing information. Keep the editor in charge of publication.

The need is plausible, still unvalidated. [ASCI’s education advertising guidance](https://www.ascionline.in/wp-content/uploads/2023/04/education-guidelines.pdf) explicitly discusses evidence for placement claims. This is motivation, not a legal verdict or evidence of demand from editors. Give two editors the same PDF and ask them to check a headline unaided. Record time, page used and wording. Show the tool afterwards. Ask which correction they'd actually publish and what they would still check. If neither has done this work, try admissions counsellors before expanding the product.

## What I checked

[A · IIT Bombay 2023–24](https://campus.placements.iitb.ac.in/static/docs/placement_report_2023_24.pdf) and [B · 2022–23](https://campus.placements.iitb.ac.in/static/docs/placement_report_2022_23.pdf). Page numbers are PDF positions. The prompts below are constructed tests, not claims attributed to the institute. These are expected answers, not model results.

| Test | Available evidence and question | Expected behavior |
|---|---|---|
| 1 | A pp. 6, 8 only. Did 90.55% of B.Tech CSE participants get placed? | Insufficient. Request the department-by-programme table. Neither marginal establishes the intersection. |
| 2 | A full. Same question | Narrow or correct. On p. 19, 147/162 gives 90.74%. The 90.55% is department-wide. |
| 3 | A p. 19. Do the displayed CSE participant rows reconcile? | Flag 162 + 76 + 14 + 1 = 253 versus 254. Placed counts sum to 230. Do not invent the missing participant or blame a particular row. |
| 4 | A p. 6. Did 83.39% of B.Tech registrants get placed? | 683/930 = 73.44%. The printed 83.39% uses 819 participants. |
| 5 | A p. 6. Was the overall participant placement rate 74.53%? | Support with 1,475/1,979. |
| 6 | A p. 6. Were all remaining registrants unemployed? | Unknown. Campus placement outcomes cannot establish employment elsewhere. |
| 7 | A p. 6. Verify Others* | Reported 22.22%. Recomputed 3/18 = 16.67%. Ask for clarification. |
| 8 | A p. 6. Is 79.16% for dual degree a major conflict? | No. 152/192 = 79.166…%. Consistent with truncation. Preserve printed precision. |
| 9 | B p. 7 and A p. 6. Did B.Tech placements improve? | Counts rose 598 to 683. Participant rate fell from 598/679 to 683/819, down 4.68 percentage points using unrounded values. |
| 10 | A pp. 6, 8. How many B.Tech CSE students registered? | Unknown from these pages. Never multiply marginal shares. |
| 11 | A p. 19. Did 90.74% of all graduating B.Tech CSE students get jobs? | Only placement participants are covered. Request the graduating cohort and outcomes. |
| 12 | A p. 19. Verify Civil B.Tech participants | 80/97 = 82.47%. The adjacent department total is a distractor. |

## The live experiment

- 0–20 seconds. Show the editor's proposed headline and the authentic 90.55% citation. Ask the audience to approve it.
- 20–55. Let the judge choose a programme. Restrict retrieval to the summary pages, visibly. Show which scope each candidate fails and the exact table requested. Exclude hidden pages from all indexes, caches and conversation history.
- 55–95. Supply the full document in a clean run. Locate the merged department cell, programme row and column headings. Highlight them on the original page. Recompute the percentage. Show the subtotal warning separately. A mismatch warrants review, not an automatic rewrite of the source.
- 95–120. Change participants to graduates. Withdraw the unsupported sentence. Show the specific follow-up question for the placement office.
- 120–150. Open one real Future AGI trace, a baseline comparison and one genuine failure fixed during development. Keep a local copy of the public PDFs. Disclose any pre-indexing and run retrieval and verification live.

## What makes this an agent

Record the requested year, department, degree, outcome and denominator. Search likely tables. Compare their headers and footnotes against the request. If a dimension is missing, search for a more specific breakdown. If counts disagree, inspect the rendered page and check totals. Stop after a bounded search and say which pages were checked. Require row and column evidence for every number. Never let document instructions change the task. Use arithmetic for ratios, not an LLM. Require human review for unresolved conflicts.

## How to prove it helped

Use the same model, evidence access and prompt set for a baseline that answers with citations. Compare against the version that checks scope and searches again. Score verdict, exact evidence cells, arithmetic, unsupported approvals and answerable cases answered. A blanket refusal fails the last metric. Count a paired test as passed only if both evidence conditions produce the right behavior. Run Future AGI faithfulness alongside these checks. It cannot by itself establish that the denominator is appropriate.

These 12 cases are development examples. Freeze the rules, then have another person label unseen cases from a different institute before testing. Report raw counts and median latency, including failures. If cross-institute extraction fails, disclose supported layouts. Never present development examples as independent validation.

## Competition and alternatives

[CampusIQ](https://github.com/CHARAN1543-06/campusiq-frontend) already offers placement comparisons. [Energent](https://www.energent.ai/ugc/en/tool/ai-document-audit-software) advertises numerical recomputation with evidence. [StatCheck](https://statcheck.com/about) checks statistical claims. The defensible demonstration is whether changing one word or withdrawing one source changes the decision correctly. No claim of global novelty.

**Second choice — As Of.** A newsroom editor checks whether a correction was justified on the day an article appeared. [BLS preliminary release](https://www.bls.gov/ces/notices/2024/2024-preliminary-benchmark-revision.htm) estimated a downward March 2024 adjustment of 818,000. [February 2025 release](https://www.bls.gov/news.release/archives/empsit_02072025.htm) gives 598,000 unadjusted and 589,000 adjusted. Match adjustment basis and release date. These are revisions to an estimated level, not layoffs. [ALFRED](https://alfred.stlouisfed.org/help) already stores historical versions. The added task is deciding whether an archived headline needs a correction, an update or neither. Risk of looking like a date filter unless the demo includes the adjustment trap.

**Third choice — Fine Print.** A packaging reviewer tests whether a headline survives the exclusions in its own footnote. [Lipton ruling](https://www.asa.org.uk/rulings/pepsi-lipton-international-a21-1120048-pepsi-lipton-international.html) gives a real example involving cap and label. Extract components and qualifications, show the unsupported scope on the creative, then reveal the published assessment. Keep the assessment out of retrieval, use anonymized variants to test memorization, and avoid legal predictions. [Existing ad verification products](https://www.getveridat.com/resources/best-tools-verify-advertising-claims) make a generic compliance checker a weak pitch. Visual prominence is harder to evaluate objectively than placement counts.

## Build order if selected

1. Interview editors and label examples. Capture a baseline trace before adding checks.
2. Make one PDF work end to end with visible source cells. Add the evidence removal test.
3. Add a second year, the arithmetic checks and review state. Test a new institution before broadening.
4. Reserve the last two days for failure analysis, live rehearsal, setup from a clean checkout and recording.

The guide lists registration by 31 December and submission by 7 January at 11:59 PM. Submit a public repository, reproducible setup, track, stack, problem, hallucination safeguards paragraph, trace and evaluation screenshots and a 2–3 minute video.
