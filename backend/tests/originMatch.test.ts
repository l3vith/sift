import test from "node:test";
import assert from "node:assert/strict";
import { matchOrigins, type ObservationProposal } from "../src/originMatch.ts";
import { loadOriginMatcher } from "../src/originMatchAdapter.ts";
import { extractHtmlSource } from "../src/sources/html.ts";
import { createSourceAnchor } from "../src/sources/anchors.ts";
import type { Anchor } from "../../shared/types.ts";

function anchor(overrides: Partial<Anchor> & Pick<Anchor, "id" | "sourceRevisionId" | "rawExcerpt" | "normalizedMatch">): Anchor {
  return {
    locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: 10 },
    verification: "verified",
    access: "direct",
    ...overrides,
  };
}

test("same instrument but different grounded events stays distinct", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "a-left",
      sourceRevisionId: "src:left",
      rawExcerpt: "JWST/NIRSpec transit on 2023-06-01 observed K2-18 b (event T-001).",
      normalizedMatch: "jwst/nirspec transit on 2023-06-01 observed k2-18 b (event t-001).",
    }),
    anchor({
      id: "a-right",
      sourceRevisionId: "src:right",
      rawExcerpt: "JWST/NIRSpec transit on 2023-07-15 observed K2-18 b (event T-002).",
      normalizedMatch: "jwst/nirspec transit on 2023-07-15 observed k2-18 b (event t-002).",
    }),
  ];

  const left: ObservationProposal = {
    sourceRevisionId: "src:left",
    anchorIds: ["a-left"],
    instrument: "JWST/NIRSpec",
    eventId: "T-001",
    eventDate: "2023-06-01",
  };
  const right: ObservationProposal = {
    sourceRevisionId: "src:right",
    anchorIds: ["a-right"],
    instrument: "JWST/NIRSpec",
    eventId: "T-002",
    eventDate: "2023-07-15",
  };

  const result = matchOrigins(left, right, anchors);
  assert.deepEqual(result, {
    status: "distinct",
    anchorIds: ["a-left", "a-right"],
    reason: "grounded event IDs differ (T-001 vs T-002).",
  });
});

test("copied account with explicit grounded reuse citation is shared", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "a-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 Transit T-001 on 2023-06-01 used JWST/NIRSpec for K2-18 b.",
      normalizedMatch: "doi:10.1234/orig.2024 transit t-001 on 2023-06-01 used jwst/nirspec for k2-18 b.",
    }),
    anchor({
      id: "a-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: 'We reuse observation T-001 from doi:10.1234/orig.2024 "Transit T-001 on 2023-06-01 used JWST/NIRSpec".',
      normalizedMatch: 'we reuse observation t-001 from doi:10.1234/orig.2024 "transit t-001 on 2023-06-01 used jwst/nirspec".',
      locator: { kind: "html", heading: "Results", startOffset: 20, endOffset: 120 },
    }),
  ];

  const original: ObservationProposal = {
    sourceRevisionId: "src:orig",
    anchorIds: ["a-orig"],
    eventId: "T-001",
    eventDate: "2023-06-01",
    instrument: "JWST/NIRSpec",
  };
  const copy: ObservationProposal = {
    sourceRevisionId: "src:copy",
    anchorIds: ["a-copy"],
    reuseOfSourceRevisionId: "src:orig",
    sourceLabel: "doi:10.1234/orig.2024",
    reuseQuote: "Transit T-001 on 2023-06-01 used JWST/NIRSpec",
  };

  const result = matchOrigins(copy, original, anchors);
  assert.equal(result.status, "shared");
  assert.deepEqual(result.anchorIds, ["a-copy", "a-orig"]);
  assert.match(result.reason, /explicitly reuses src:orig/i);
  assert.match(result.reason, /doi:10\.1234\/orig\.2024/);
});

test("matching unique observation ID with consistent distinguishing scope is shared", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "a1",
      sourceRevisionId: "src:a",
      rawExcerpt: "Event OBS-7781 (2022-09-14, sample S3) was recorded by Hubble/STIS.",
      normalizedMatch: "event obs-7781 (2022-09-14, sample s3) was recorded by hubble/stis.",
    }),
    anchor({
      id: "b1",
      sourceRevisionId: "src:b",
      rawExcerpt: "Hubble/STIS sample S3 on 2022-09-14 corresponds to event OBS-7781.",
      normalizedMatch: "hubble/stis sample s3 on 2022-09-14 corresponds to event obs-7781.",
    }),
  ];

  const left: ObservationProposal = {
    sourceRevisionId: "src:a",
    anchorIds: ["a1"],
    eventId: "OBS-7781",
    eventDate: "2022-09-14",
    sample: "S3",
    instrument: "Hubble/STIS",
  };
  const right: ObservationProposal = {
    sourceRevisionId: "src:b",
    anchorIds: ["b1"],
    eventId: "OBS-7781",
    eventDate: "2022-09-14",
    sample: "S3",
    instrument: "Hubble/STIS",
  };

  const result = matchOrigins(left, right, anchors);
  assert.equal(result.status, "shared");
  assert.match(result.reason, /obs-7781/);
  assert.match(result.reason, /consistent distinguishing scope/);
});

test("partial overlap and same instrument only remain unknown", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "p1",
      sourceRevisionId: "src:p1",
      rawExcerpt: "Program 2722 used JWST/MIRI on K2-18 b in 2023.",
      normalizedMatch: "program 2722 used jwst/miri on k2-18 b in 2023.",
    }),
    anchor({
      id: "p2",
      sourceRevisionId: "src:p2",
      rawExcerpt: "JWST/MIRI observed K2-18 b in 2024 for program 9999.",
      normalizedMatch: "jwst/miri observed k2-18 b in 2024 for program 9999.",
    }),
  ];

  const left: ObservationProposal = {
    sourceRevisionId: "src:p1",
    anchorIds: ["p1"],
    programId: "Program 2722",
    instrument: "JWST/MIRI",
    eventDate: "2023",
  };
  const right: ObservationProposal = {
    sourceRevisionId: "src:p2",
    anchorIds: ["p2"],
    programId: "Program 9999",
    instrument: "JWST/MIRI",
    eventDate: "2024",
  };

  const result = matchOrigins(left, right, anchors);
  assert.equal(result.status, "unknown");
  assert.match(result.reason, /same instrument alone|no grounded reuse/i);
});

test("shared program alone is a negative (unknown), not shared", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "prog-a",
      sourceRevisionId: "src:prog-a",
      rawExcerpt: "Program 2722 observed K2-18 b.",
      normalizedMatch: "program 2722 observed k2-18 b.",
    }),
    anchor({
      id: "prog-b",
      sourceRevisionId: "src:prog-b",
      rawExcerpt: "Program 2722 observed K2-18 b.",
      normalizedMatch: "program 2722 observed k2-18 b.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:prog-a", anchorIds: ["prog-a"], programId: "Program 2722" },
    { sourceRevisionId: "src:prog-b", anchorIds: ["prog-b"], programId: "Program 2722" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.equal(result.reason, "shared program alone does not confirm the same observation.");
});

test("spoofed or generic reuse is rejected", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig2",
      sourceRevisionId: "src:orig2",
      rawExcerpt: "Observation X-1 was captured on 2021-01-01.",
      normalizedMatch: "observation x-1 was captured on 2021-01-01.",
    }),
    anchor({
      id: "spoof",
      sourceRevisionId: "src:spoof",
      rawExcerpt: "We reused the data from the paper and confirmed the result.",
      normalizedMatch: "we reused the data from the paper and confirmed the result.",
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:spoof",
      anchorIds: ["spoof"],
      reuseOfSourceRevisionId: "src:orig2",
      sourceLabel: "the paper",
      reuseQuote: "reused the data from the paper",
    },
    { sourceRevisionId: "src:orig2", anchorIds: ["orig2"], eventId: "X-1" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.match(result.reason, /generic|not a grounded citation identifier/i);
});

test("ambiguous or negated anchor context does not ground a proposed value", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "amb-left",
      sourceRevisionId: "src:amb-left",
      rawExcerpt: "The team may have observed event A-1, but this is unconfirmed.",
      normalizedMatch: "the team may have observed event a-1, but this is unconfirmed.",
    }),
    anchor({
      id: "amb-right",
      sourceRevisionId: "src:amb-right",
      rawExcerpt: "This analysis did not observe event A-1.",
      normalizedMatch: "this analysis did not observe event a-1.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:amb-left", anchorIds: ["amb-left"], eventId: "A-1" },
    { sourceRevisionId: "src:amb-right", anchorIds: ["amb-right"], eventId: "A-1" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.match(result.reason, /ambiguous or negated anchor context|not grounded/i);
});

test("missing or mismatched anchors fail closed", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "real",
      sourceRevisionId: "src:real",
      rawExcerpt: "Event R-1 on 2020-05-05.",
      normalizedMatch: "event r-1 on 2020-05-05.",
    }),
  ];

  const missing = matchOrigins(
    { sourceRevisionId: "src:real", anchorIds: ["missing"], eventId: "R-1" },
    { sourceRevisionId: "src:real2", anchorIds: ["real"], eventId: "R-1" },
    anchors,
  );
  assert.equal(missing.status, "unknown");
  assert.match(missing.reason, /was not found|anchor/i);

  const wrongSource = matchOrigins(
    { sourceRevisionId: "src:other", anchorIds: ["real"], eventId: "R-1" },
    { sourceRevisionId: "src:real2", anchorIds: ["real"], eventId: "R-1" },
    anchors,
  );
  assert.equal(wrongSource.status, "unknown");
  assert.match(wrongSource.reason, /belongs to src:real, not src:other/);
});

test("rejects spoofed reuse when sourceLabel DOI points to a different cited source than the grounded original anchor", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig-a",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 recorded observation T-001 on 2023-06-01.",
      normalizedMatch: "doi:10.1234/orig.2024 recorded observation t-001 on 2023-06-01.",
    }),
    anchor({
      id: "copy-a",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reuse observation T-001 from doi:10.1234/other.2024.",
      normalizedMatch: "we reuse observation t-001 from doi:10.1234/other.2024.",
      locator: { kind: "html", heading: "Discussion", startOffset: 0, endOffset: 60 },
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["copy-a"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "doi:10.1234/other.2024",
      reuseQuote: "We reuse observation T-001 from doi:10.1234/other.2024",
    },
    {
      sourceRevisionId: "src:orig",
      anchorIds: ["orig-a"],
      eventId: "T-001",
      eventDate: "2023-06-01",
    },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.match(result.reason, /not independently validated/i);
});

test("rejects generic citation with no affirmative observation/data reuse claim", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig-b",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 recorded observation T-001.",
      normalizedMatch: "doi:10.1234/orig.2024 recorded observation t-001.",
    }),
    anchor({
      id: "copy-b",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We cite doi:10.1234/orig.2024 for background only.",
      normalizedMatch: "we cite doi:10.1234/orig.2024 for background only.",
      locator: { kind: "html", heading: "Background", startOffset: 0, endOffset: 55 },
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["copy-b"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "doi:10.1234/orig.2024",
      reuseQuote: "We cite doi:10.1234/orig.2024 for background only.",
    },
    {
      sourceRevisionId: "src:orig",
      anchorIds: ["orig-b"],
      eventId: "T-001",
    },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.match(result.reason, /affirmative|background|reuse|negated/i);
});

test("rejects reuse when quote is not tied to the cited source label in the same passage", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig-c",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 reported observation T-001 on 2023-06-01.",
      normalizedMatch: "doi:10.1234/orig.2024 reported observation t-001 on 2023-06-01.",
    }),
    anchor({
      id: "copy-c",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We cite doi:10.1234/orig.2024 for background only. Separately, we reused observation T-001 from an internal log.",
      normalizedMatch: "we cite doi:10.1234/orig.2024 for background only. separately, we reused observation t-001 from an internal log.",
      locator: { kind: "html", heading: "Methods", startOffset: 0, endOffset: 130 },
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["copy-c"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "doi:10.1234/orig.2024",
      reuseQuote: "we reused observation T-001 from an internal log",
    },
    {
      sourceRevisionId: "src:orig",
      anchorIds: ["orig-c"],
      eventId: "T-001",
      eventDate: "2023-06-01",
    },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.doesNotMatch(result.reason, /explicitly reuses/i);
});

test("rejects reuse when label and quote point to conflicting source identities", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig-d",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 reported observation T-001.",
      normalizedMatch: "doi:10.1234/orig.2024 reported observation t-001.",
    }),
    anchor({
      id: "copy-d",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reused observation data from doi:10.1234/orig.2024 and doi:10.1234/other.2024 together.",
      normalizedMatch: "we reused observation data from doi:10.1234/orig.2024 and doi:10.1234/other.2024 together.",
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["copy-d"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "doi:10.1234/orig.2024",
      reuseQuote: "We reused observation data from doi:10.1234/orig.2024 and doi:10.1234/other.2024 together.",
    },
    { sourceRevisionId: "src:orig", anchorIds: ["orig-d"], eventId: "T-001" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.match(result.reason, /conflicting source identifier/i);
});

test("equivalent grounded event dates normalize (YYYY-MM-DD vs YYYY/MM/DD) and do not create a false distinct", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "d-left",
      sourceRevisionId: "src:d-left",
      rawExcerpt: "MIRI observed the transit on 2023-06-01.",
      normalizedMatch: "miri observed the transit on 2023-06-01.",
    }),
    anchor({
      id: "d-right",
      sourceRevisionId: "src:d-right",
      rawExcerpt: "MIRI observed the transit on 2023/06/01.",
      normalizedMatch: "miri observed the transit on 2023/06/01.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:d-left", anchorIds: ["d-left"], eventDate: "2023-06-01", instrument: "MIRI" },
    { sourceRevisionId: "src:d-right", anchorIds: ["d-right"], eventDate: "2023/06/01", instrument: "MIRI" },
    anchors,
  );

  // Same instrument + same calendar date is still insufficient identity evidence.
  assert.equal(result.status, "unknown");
  assert.doesNotMatch(result.reason, /event dates differ/i);
});

test("equivalent dates count as consistent distinguishing scope when grounded event IDs match", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "ds-left",
      sourceRevisionId: "src:ds-left",
      rawExcerpt: "Event OBS-9 on 2023-06-01 by MIRI.",
      normalizedMatch: "event obs-9 on 2023-06-01 by miri.",
    }),
    anchor({
      id: "ds-right",
      sourceRevisionId: "src:ds-right",
      rawExcerpt: "Event OBS-9 on 2023/06/01 by MIRI.",
      normalizedMatch: "event obs-9 on 2023/06/01 by miri.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:ds-left", anchorIds: ["ds-left"], eventId: "OBS-9", eventDate: "2023-06-01", instrument: "MIRI" },
    { sourceRevisionId: "src:ds-right", anchorIds: ["ds-right"], eventId: "OBS-9", eventDate: "2023/06/01", instrument: "MIRI" },
    anchors,
  );

  assert.equal(result.status, "shared");
  assert.match(result.reason, /consistent distinguishing scope/i);
});

test("invalid calendar dates do not produce a positive distinct conflict", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "bad-left",
      sourceRevisionId: "src:bad-left",
      rawExcerpt: "Instrument X observed event on 2023-02-30.",
      normalizedMatch: "instrument x observed event on 2023-02-30.",
    }),
    anchor({
      id: "bad-right",
      sourceRevisionId: "src:bad-right",
      rawExcerpt: "Instrument X observed event on 2023-03-01.",
      normalizedMatch: "instrument x observed event on 2023-03-01.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:bad-left", anchorIds: ["bad-left"], eventDate: "2023-02-30", instrument: "Instrument X" },
    { sourceRevisionId: "src:bad-right", anchorIds: ["bad-right"], eventDate: "2023-03-01", instrument: "Instrument X" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.doesNotMatch(result.reason, /event dates differ/i);
});

test("ambiguous date formats fail closed (no false distinct)", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "ambd-left",
      sourceRevisionId: "src:ambd-left",
      rawExcerpt: "MIRI observed the transit on 01/02/2023.",
      normalizedMatch: "miri observed the transit on 01/02/2023.",
    }),
    anchor({
      id: "ambd-right",
      sourceRevisionId: "src:ambd-right",
      rawExcerpt: "MIRI observed the transit on 2023-02-01.",
      normalizedMatch: "miri observed the transit on 2023-02-01.",
    }),
  ];

  const result = matchOrigins(
    { sourceRevisionId: "src:ambd-left", anchorIds: ["ambd-left"], eventDate: "01/02/2023", instrument: "MIRI" },
    { sourceRevisionId: "src:ambd-right", anchorIds: ["ambd-right"], eventDate: "2023-02-01", instrument: "MIRI" },
    anchors,
  );

  assert.equal(result.status, "unknown");
  assert.doesNotMatch(result.reason, /event dates differ/i);
});

test("true positive: grounded reuse with matching DOI in cited source anchor is shared", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "orig-tp",
      sourceRevisionId: "src:orig",
      rawExcerpt: "DOI:10.1234/ORIG.2024 Transit T-001 on 2023-06-01 used JWST/NIRSpec.",
      normalizedMatch: "doi:10.1234/orig.2024 transit t-001 on 2023-06-01 used jwst/nirspec.",
    }),
    anchor({
      id: "copy-tp",
      sourceRevisionId: "src:copy",
      rawExcerpt: "This analysis uses observations from DOI:10.1234/orig.2024 (transit T-001).",
      normalizedMatch: "this analysis uses observations from doi:10.1234/orig.2024 (transit t-001).",
    }),
  ];

  const result = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["copy-tp"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "DOI:10.1234/orig.2024",
      reuseQuote: "transit T-001",
      eventId: "T-001",
    },
    {
      sourceRevisionId: "src:orig",
      anchorIds: ["orig-tp"],
      eventId: "T-001",
      eventDate: "2023-06-01",
    },
    anchors,
  );

  assert.equal(result.status, "shared");
});

test("positive reuse variants: passive voice, normalized DOI URL, same-as pattern, nominal reanalysis, and separate-sentence hedge", () => {
  const passiveAnchors: Anchor[] = [
    anchor({
      id: "pv-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/pass.2024 published dataset DS-77 on 2024-04-10.",
      normalizedMatch: "doi:10.1234/pass.2024 published dataset ds-77 on 2024-04-10.",
    }),
    anchor({
      id: "pv-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "The dataset DS-77 from https://doi.org/10.1234/pass.2024 was reanalyzed in this study.",
      normalizedMatch: "the dataset ds-77 from https://doi.org/10.1234/pass.2024 was reanalyzed in this study.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["pv-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "https://doi.org/10.1234/pass.2024",
        reuseQuote: "The dataset DS-77 from https://doi.org/10.1234/pass.2024 was reanalyzed",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["pv-orig"], eventDate: "2024-04-10" },
      passiveAnchors,
    ).status,
    "shared",
  );

  const sameAsAnchors: Anchor[] = [
    anchor({
      id: "sa-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/same.2024 measured transit T-9 on 2024/05/01.",
      normalizedMatch: "doi:10.1234/same.2024 measured transit t-9 on 2024/05/01.",
    }),
    anchor({
      id: "sa-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We analyzed the same transit observation as in doi:10.1234/same.2024 on 2024-05-01. Residual noise may affect the fit.",
      normalizedMatch: "we analyzed the same transit observation as in doi:10.1234/same.2024 on 2024-05-01. residual noise may affect the fit.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["sa-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/same.2024",
        reuseQuote: "analyzed the same transit observation as in doi:10.1234/same.2024",
        eventDate: "2024-05-01",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["sa-orig"], eventDate: "2024/05/01" },
      sameAsAnchors,
    ).status,
    "shared",
  );

  const nominalAnchors: Anchor[] = [
    anchor({
      id: "nm-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "arXiv:2504.12267v1 collected dataset K2-OBS-1.",
      normalizedMatch: "arxiv:2504.12267v1 collected dataset k2-obs-1.",
    }),
    anchor({
      id: "nm-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "Our reanalysis of the dataset from arXiv:2504.12267v1 found a weaker signal.",
      normalizedMatch: "our reanalysis of the dataset from arxiv:2504.12267v1 found a weaker signal.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["nm-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "arXiv:2504.12267v1",
        reuseQuote: "reanalysis of the dataset from arXiv:2504.12267v1",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["nm-orig"] },
      nominalAnchors,
    ).status,
    "shared",
  );
});

test("rejects methods-only, replication, comparison, and new-data reuse claims", () => {
  const cases = [
    {
      name: "methods-only statistical method",
      text: "We reused the statistical method from doi:10.1234/orig.2024 on our dataset.",
      quote: "reused the statistical method from doi:10.1234/orig.2024",
    },
    {
      name: "pipeline and code only",
      text: "We used the retrieval pipeline from doi:10.1234/orig.2024 to analyze our spectrum.",
      quote: "used the retrieval pipeline from doi:10.1234/orig.2024",
    },
    {
      name: "replication with new observations",
      text: "We replicated the experiment of doi:10.1234/orig.2024 using new observations.",
      quote: "replicated the experiment of doi:10.1234/orig.2024",
    },
    {
      name: "new observations modifier",
      text: "We analyzed new observations from doi:10.1234/orig.2024.",
      quote: "analyzed new observations from doi:10.1234/orig.2024",
    },
    {
      name: "secondary comparison only",
      text: "We compared our measurement with the observation from doi:10.1234/orig.2024.",
      quote: "compared our measurement with the observation from doi:10.1234/orig.2024",
    },
    {
      name: "method from source followed by own data",
      text: "We reused the analysis method from doi:10.1234/orig.2024 to process our observation data.",
      quote: "reused the analysis method from doi:10.1234/orig.2024",
    },
  ];

  for (const c of cases) {
    const anchors: Anchor[] = [
      anchor({
        id: "m-orig",
        sourceRevisionId: "src:orig",
        rawExcerpt: "doi:10.1234/orig.2024 collected transit T-001.",
        normalizedMatch: "doi:10.1234/orig.2024 collected transit t-001.",
      }),
      anchor({
        id: "m-copy",
        sourceRevisionId: "src:copy",
        rawExcerpt: c.text,
        normalizedMatch: c.text.toLowerCase(),
      }),
    ];

    const res = matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["m-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/orig.2024",
        reuseQuote: c.quote,
      },
      { sourceRevisionId: "src:orig", anchorIds: ["m-orig"] },
      anchors,
    );
    assert.equal(res.status, "unknown", `${c.name} must be rejected`);
  }
});

test("rejects negated, contrast, hedged, and question reuse statements", () => {
  const cases = [
    {
      text: "We did not reuse observation T-001 from doi:10.1234/orig.2024.",
      quote: "reuse observation T-001 from doi:10.1234/orig.2024",
    },
    {
      text: "We used new data rather than reusing observation T-001 from doi:10.1234/orig.2024.",
      quote: "reusing observation T-001 from doi:10.1234/orig.2024",
    },
    {
      text: "We may have reused observation T-001 from doi:10.1234/orig.2024.",
      quote: "reused observation T-001 from doi:10.1234/orig.2024",
    },
    {
      text: "Did this study reuse observation T-001 from doi:10.1234/orig.2024?",
      quote: "reuse observation T-001 from doi:10.1234/orig.2024",
    },
  ];

  for (const c of cases) {
    const anchors: Anchor[] = [
      anchor({
        id: "n-orig",
        sourceRevisionId: "src:orig",
        rawExcerpt: "doi:10.1234/orig.2024 recorded observation T-001.",
        normalizedMatch: "doi:10.1234/orig.2024 recorded observation t-001.",
      }),
      anchor({
        id: "n-copy",
        sourceRevisionId: "src:copy",
        rawExcerpt: c.text,
        normalizedMatch: c.text.toLowerCase(),
      }),
    ];

    const res = matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["n-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/orig.2024",
        reuseQuote: c.quote,
      },
      { sourceRevisionId: "src:orig", anchorIds: ["n-orig"] },
      anchors,
    );
    assert.equal(res.status, "unknown", `Expected rejection for: ${c.text}`);
  }
});

test("rejects partial reuse bundles, self-reuse, circular reuse, and reuse with conflicting identity fields", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "c-a",
      sourceRevisionId: "src:a",
      rawExcerpt: "doi:10.1234/a.2024 We reanalyzed the dataset from doi:10.1234/b.2024 for event T-1 on 2023-06-01.",
      normalizedMatch: "doi:10.1234/a.2024 we reanalyzed the dataset from doi:10.1234/b.2024 for event t-1 on 2023-06-01.",
    }),
    anchor({
      id: "c-b",
      sourceRevisionId: "src:b",
      rawExcerpt: "doi:10.1234/b.2024 We reanalyzed the dataset from doi:10.1234/a.2024 for event T-2 on 2023-07-01.",
      normalizedMatch: "doi:10.1234/b.2024 we reanalyzed the dataset from doi:10.1234/a.2024 for event t-2 on 2023-07-01.",
    }),
  ];

  // Partial reuse (missing reuseQuote)
  assert.equal(
    matchOrigins(
      { sourceRevisionId: "src:a", anchorIds: ["c-a"], reuseOfSourceRevisionId: "src:b", sourceLabel: "doi:10.1234/b.2024" },
      { sourceRevisionId: "src:b", anchorIds: ["c-b"] },
      anchors,
    ).status,
    "unknown",
  );

  // Self-referential reuse
  const selfRes = matchOrigins(
    {
      sourceRevisionId: "src:a",
      anchorIds: ["c-a"],
      reuseOfSourceRevisionId: "src:a",
      sourceLabel: "doi:10.1234/a.2024",
      reuseQuote: "doi:10.1234/a.2024",
    },
    { sourceRevisionId: "src:b", anchorIds: ["c-b"] },
    anchors,
  );
  assert.equal(selfRes.status, "unknown");
  assert.match(selfRes.reason, /self-referential/i);

  // Circular mutual reuse (A reuses B AND B reuses A)
  const circA: ObservationProposal = {
    sourceRevisionId: "src:a",
    anchorIds: ["c-a"],
    reuseOfSourceRevisionId: "src:b",
    sourceLabel: "doi:10.1234/b.2024",
    reuseQuote: "reanalyzed the dataset from doi:10.1234/b.2024",
  };
  const circB: ObservationProposal = {
    sourceRevisionId: "src:b",
    anchorIds: ["c-b"],
    reuseOfSourceRevisionId: "src:a",
    sourceLabel: "doi:10.1234/a.2024",
    reuseQuote: "reanalyzed the dataset from doi:10.1234/a.2024",
  };
  const circRes = matchOrigins(circA, circB, anchors);
  assert.equal(circRes.status, "unknown");
  assert.match(circRes.reason, /circular/i);

  // One-way reuse with conflicting grounded event IDs must fail closed to unknown
  const conflictAnchors: Anchor[] = [
    anchor({
      id: "cf-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 recorded event T-001 on 2023-06-01 with MIRI.",
      normalizedMatch: "doi:10.1234/orig.2024 recorded event t-001 on 2023-06-01 with miri.",
    }),
    anchor({
      id: "cf-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reanalyzed the data from doi:10.1234/orig.2024 for event T-002 on 2023-06-01 with MIRI.",
      normalizedMatch: "we reanalyzed the data from doi:10.1234/orig.2024 for event t-002 on 2023-06-01 with miri.",
    }),
  ];
  const conflictRes = matchOrigins(
    {
      sourceRevisionId: "src:copy",
      anchorIds: ["cf-copy"],
      reuseOfSourceRevisionId: "src:orig",
      sourceLabel: "doi:10.1234/orig.2024",
      reuseQuote: "reanalyzed the data from doi:10.1234/orig.2024",
      eventId: "T-002",
      eventDate: "2023-06-01",
      instrument: "MIRI",
    },
    {
      sourceRevisionId: "src:orig",
      anchorIds: ["cf-orig"],
      eventId: "T-001",
      eventDate: "2023-06-01",
      instrument: "MIRI",
    },
    conflictAnchors,
  );
  assert.equal(conflictRes.status, "unknown");
  assert.match(conflictRes.reason, /conflicts with grounded observation fields/i);
});

test("rejects duplicate anchor IDs, invalid source IDs, unverified/indirect anchors, and empty excerpts", () => {
  const validA = anchor({
    id: "u-a",
    sourceRevisionId: "src:a",
    rawExcerpt: "Event U-1 on 2023-06-01.",
    normalizedMatch: "event u-1 on 2023-06-01.",
  });
  const validB = anchor({
    id: "u-b",
    sourceRevisionId: "src:b",
    rawExcerpt: "Event U-1 on 2023-06-01.",
    normalizedMatch: "event u-1 on 2023-06-01.",
  });

  // Duplicate in anchor list
  const dupList = matchOrigins(
    { sourceRevisionId: "src:a", anchorIds: ["u-a"], eventId: "U-1", eventDate: "2023-06-01" },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"], eventId: "U-1", eventDate: "2023-06-01" },
    [validA, validA, validB],
  );
  assert.equal(dupList.status, "unknown");
  assert.match(dupList.reason, /duplicate anchor/i);

  // Duplicate in proposal anchorIds
  const dupProp = matchOrigins(
    { sourceRevisionId: "src:a", anchorIds: ["u-a", "u-a"], eventId: "U-1", eventDate: "2023-06-01" },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"], eventId: "U-1", eventDate: "2023-06-01" },
    [validA, validB],
  );
  assert.equal(dupProp.status, "unknown");
  assert.match(dupProp.reason, /duplicate anchor/i);

  // Invalid sourceRevisionId (whitespace)
  const badSrc = matchOrigins(
    { sourceRevisionId: "src: a", anchorIds: ["u-a"] },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"] },
    [{ ...validA, sourceRevisionId: "src: a" }, validB],
  );
  assert.equal(badSrc.status, "unknown");
  assert.match(badSrc.reason, /invalid/i);

  // Indirect anchor
  const indirectRes = matchOrigins(
    { sourceRevisionId: "src:a", anchorIds: ["u-a"], eventId: "U-1", eventDate: "2023-06-01" },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"], eventId: "U-1", eventDate: "2023-06-01" },
    [{ ...validA, access: "indirect" }, validB],
  );
  assert.equal(indirectRes.status, "unknown");
  assert.match(indirectRes.reason, /not direct/i);

  // Unverified anchor
  const unverifiedRes = matchOrigins(
    { sourceRevisionId: "src:a", anchorIds: ["u-a"], eventId: "U-1", eventDate: "2023-06-01" },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"], eventId: "U-1", eventDate: "2023-06-01" },
    [{ ...validA, verification: "unverified" }, validB],
  );
  assert.equal(unverifiedRes.status, "unknown");
  assert.match(unverifiedRes.reason, /not verified/i);

  // Empty excerpt
  const emptyRes = matchOrigins(
    { sourceRevisionId: "src:a", anchorIds: ["u-a"] },
    { sourceRevisionId: "src:b", anchorIds: ["u-b"] },
    [{ ...validA, rawExcerpt: "   ", normalizedMatch: "  " }, validB],
  );
  assert.equal(emptyRes.status, "unknown");
  assert.match(emptyRes.reason, /empty excerpt/i);
});

test("rejects arXiv version mismatches, prefix/suffix ID collisions, cross-sentence bleed, and spoofed sourceRevisionId", () => {
  // arXiv v1 vs v2 must NOT match
  const arxivAnchors: Anchor[] = [
    anchor({
      id: "ax-v1",
      sourceRevisionId: "src:orig",
      rawExcerpt: "arXiv:2504.12267v1 measured transit T-001.",
      normalizedMatch: "arxiv:2504.12267v1 measured transit t-001.",
    }),
    anchor({
      id: "ax-v2",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reanalyzed the data from arXiv:2504.12267v2.",
      normalizedMatch: "we reanalyzed the data from arxiv:2504.12267v2.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["ax-v2"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "arXiv:2504.12267v2",
        reuseQuote: "reanalyzed the data from arXiv:2504.12267v2",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["ax-v1"] },
      arxivAnchors,
    ).status,
    "unknown",
  );

  // Prefix/suffix collision (T-1 must not ground against T-10; DOI prefix must not match longer DOI)
  const colAnchors: Anchor[] = [
    anchor({
      id: "col-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.20240 recorded event T-10 on 2023-06-01.",
      normalizedMatch: "doi:10.1234/orig.20240 recorded event t-10 on 2023-06-01.",
    }),
    anchor({
      id: "col-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reanalyzed the data from doi:10.1234/orig.2024 for event T-1 on 2023-06-01.",
      normalizedMatch: "we reanalyzed the data from doi:10.1234/orig.2024 for event t-1 on 2023-06-01.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["col-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/orig.2024",
        reuseQuote: "reanalyzed the data from doi:10.1234/orig.2024",
        eventId: "T-1",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["col-orig"], eventId: "T-10" },
      colAnchors,
    ).status,
    "unknown",
  );

  // Spoofed sourceRevisionId DOI with NO matching identifier inside cited anchor
  const spoofIdAnchors: Anchor[] = [
    anchor({
      id: "sp-orig",
      sourceRevisionId: "doi:10.1234/orig.2024",
      rawExcerpt: "Transit T-001 recorded on 2023-06-01 with no identifier shown.",
      normalizedMatch: "transit t-001 recorded on 2023-06-01 with no identifier shown.",
    }),
    anchor({
      id: "sp-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reanalyzed the data from doi:10.1234/orig.2024.",
      normalizedMatch: "we reanalyzed the data from doi:10.1234/orig.2024.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["sp-copy"],
        reuseOfSourceRevisionId: "doi:10.1234/orig.2024",
        sourceLabel: "doi:10.1234/orig.2024",
        reuseQuote: "reanalyzed the data from doi:10.1234/orig.2024",
      },
      { sourceRevisionId: "doi:10.1234/orig.2024", anchorIds: ["sp-orig"] },
      spoofIdAnchors,
    ).status,
    "unknown",
  );

  // Cross-sentence bleed must not grant reuse
  const bleedAnchors: Anchor[] = [
    anchor({
      id: "bl-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 measured transit T-001.",
      normalizedMatch: "doi:10.1234/orig.2024 measured transit t-001.",
    }),
    anchor({
      id: "bl-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reused the data from doi:10.1234/other.2024. We also mention doi:10.1234/orig.2024 here.",
      normalizedMatch: "we reused the data from doi:10.1234/other.2024. we also mention doi:10.1234/orig.2024 here.",
    }),
  ];
  assert.equal(
    matchOrigins(
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["bl-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/orig.2024",
        reuseQuote: "mention doi:10.1234/orig.2024",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["bl-orig"] },
      bleedAnchors,
    ).status,
    "unknown",
  );
});

test("bidirectional consistency: status and anchorIds match regardless of argument order", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "bi-orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/bi.2024 recorded event OBS-42 on 2023-06-01 with MIRI.",
      normalizedMatch: "doi:10.1234/bi.2024 recorded event obs-42 on 2023-06-01 with miri.",
    }),
    anchor({
      id: "bi-copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reanalyzed the data from doi:10.1234/bi.2024 on 2023/06/01 with MIRI.",
      normalizedMatch: "we reanalyzed the data from doi:10.1234/bi.2024 on 2023/06/01 with miri.",
    }),
    anchor({
      id: "bi-distinct",
      sourceRevisionId: "src:dist",
      rawExcerpt: "Event OBS-99 on 2023-08-12 with MIRI under program 2722.",
      normalizedMatch: "event obs-99 on 2023-08-12 with miri under program 2722.",
    }),
    anchor({
      id: "bi-prog",
      sourceRevisionId: "src:prog",
      rawExcerpt: "Program 2722 observed with MIRI on 2023-08-12.",
      normalizedMatch: "program 2722 observed with miri on 2023-08-12.",
    }),
  ];

  const pairs: Array<[ObservationProposal, ObservationProposal, "shared" | "distinct" | "unknown"]> = [
    [
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["bi-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/bi.2024",
        reuseQuote: "reanalyzed the data from doi:10.1234/bi.2024",
        eventDate: "2023/06/01",
        instrument: "MIRI",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["bi-orig"], eventDate: "2023-06-01", instrument: "MIRI" },
      "shared",
    ],
    [
      { sourceRevisionId: "src:orig", anchorIds: ["bi-orig"], eventId: "OBS-42", eventDate: "2023-06-01", instrument: "MIRI" },
      { sourceRevisionId: "src:dist", anchorIds: ["bi-distinct"], eventId: "OBS-99", eventDate: "2023-08-12", instrument: "MIRI" },
      "distinct",
    ],
    [
      { sourceRevisionId: "src:dist", anchorIds: ["bi-distinct"], programId: "Program 2722", instrument: "MIRI", eventDate: "2023-08-12" },
      { sourceRevisionId: "src:prog", anchorIds: ["bi-prog"], programId: "Program 2722", instrument: "MIRI", eventDate: "2023-08-12" },
      "unknown",
    ],
    [
      {
        sourceRevisionId: "src:copy",
        anchorIds: ["bi-copy"],
        reuseOfSourceRevisionId: "src:orig",
        sourceLabel: "doi:10.1234/bi.2024",
        reuseQuote: "reanalyzed the data from doi:10.1234/bi.2024",
        eventDate: "2023/06/01",
      },
      { sourceRevisionId: "src:orig", anchorIds: ["bi-orig"], eventId: "OBS-42", eventDate: "2023-06-01" },
      "shared",
    ],
  ];

  for (const [a, b, expected] of pairs) {
    const ab = matchOrigins(a, b, anchors);
    const ba = matchOrigins(b, a, anchors);
    assert.equal(ab.status, expected);
    assert.equal(ba.status, ab.status);
    assert.deepEqual(ba.anchorIds, ab.anchorIds);
  }
});

test("integration: loadOriginMatcher loads real originMatch.ts and validates real HTML-extracted anchors", async () => {
  const { matcher, available } = await loadOriginMatcher();
  assert.equal(available, true);

  const enc = new TextEncoder();
  const origHtml = extractHtmlSource(
    enc.encode(
      `<html><head><title>Primary Study</title></head><body><h1>Methods</h1><p>Study 10.5555/int-a recorded sample S-100 on 2025-02-14 with Sensor-X.</p></body></html>`,
    ),
    { canonicalUrl: "https://example.org/int-a", title: "Primary Study" },
  );
  const copyHtml = extractHtmlSource(
    enc.encode(
      `<html><head><title>Reanalysis</title></head><body><h1>Methods</h1><p>We reanalyzed the data from 10.5555/int-a for sample S-100 on 2025/02/14 with Sensor-X.</p></body></html>`,
    ),
    { canonicalUrl: "https://example.org/int-b", title: "Reanalysis" },
  );
  assert.equal(origHtml.ok, true);
  assert.equal(copyHtml.ok, true);

  const origAnchorRes = createSourceAnchor(origHtml.record, {
    kind: "html",
    heading: "Methods",
    quote: "Study 10.5555/int-a recorded sample S-100 on 2025-02-14 with Sensor-X.",
  });
  const copyAnchorRes = createSourceAnchor(copyHtml.record, {
    kind: "html",
    heading: "Methods",
    quote: "We reanalyzed the data from 10.5555/int-a for sample S-100 on 2025/02/14 with Sensor-X.",
  });
  assert.equal(origAnchorRes.ok, true);
  assert.equal(copyAnchorRes.ok, true);

  const res = matcher(
    {
      sourceRevisionId: copyHtml.record.source.id,
      anchorIds: [copyAnchorRes.anchor.id],
      reuseOfSourceRevisionId: origHtml.record.source.id,
      sourceLabel: "10.5555/int-a",
      reuseQuote: "reanalyzed the data from 10.5555/int-a",
      sample: "S-100",
      eventDate: "2025/02/14",
      instrument: "Sensor-X",
    },
    {
      sourceRevisionId: origHtml.record.source.id,
      anchorIds: [origAnchorRes.anchor.id],
      sample: "S-100",
      eventDate: "2025-02-14",
      instrument: "Sensor-X",
    },
    [origAnchorRes.anchor, copyAnchorRes.anchor],
  );
  assert.equal(res.status, "shared");
  assert.deepEqual(res.anchorIds, [copyAnchorRes.anchor.id, origAnchorRes.anchor.id].sort());
});

test("regression: reproduced T-001 vs T-002 reuse mismatch stays unknown in both orders even when copy omits eventId", () => {
  const anchors: Anchor[] = [
    anchor({
      id: "src:orig",
      sourceRevisionId: "src:orig",
      rawExcerpt: "doi:10.1234/orig.2024 measured observation T-001 with MIRI.",
      normalizedMatch: "doi:10.1234/orig.2024 measured observation t-001 with miri.",
    }),
    anchor({
      id: "src:copy",
      sourceRevisionId: "src:copy",
      rawExcerpt: "We reuse observation T-002 from doi:10.1234/orig.2024",
      normalizedMatch: "we reuse observation t-002 from doi:10.1234/orig.2024",
    }),
  ];

  const orig: ObservationProposal = {
    sourceRevisionId: "src:orig",
    anchorIds: ["src:orig"],
    eventId: "T-001",
  };
  const copy: ObservationProposal = {
    sourceRevisionId: "src:copy",
    anchorIds: ["src:copy"],
    reuseOfSourceRevisionId: "src:orig",
    sourceLabel: "doi:10.1234/orig.2024",
    reuseQuote: "We reuse observation T-002 from doi:10.1234/orig.2024",
  };

  for (const [a, b] of [[copy, orig], [orig, copy]] as const) {
    const res = matchOrigins(a, b, anchors);
    assert.equal(res.status, "unknown");
    assert.deepEqual(res.anchorIds, ["src:copy", "src:orig"]);
    assert.match(res.reason, /t-002/i);
    assert.match(res.reason, /t-001/i);
    assert.match(res.reason, /conflicts with/i);
  }

  // Same mismatch when BOTH proposals omit eventId
  const origNoEvent: ObservationProposal = {
    sourceRevisionId: "src:orig",
    anchorIds: ["src:orig"],
  };
  for (const [a, b] of [[copy, origNoEvent], [origNoEvent, copy]] as const) {
    const res = matchOrigins(a, b, anchors);
    assert.equal(res.status, "unknown");
    assert.deepEqual(res.anchorIds, ["src:copy", "src:orig"]);
    assert.match(res.reason, /conflicts with/i);
  }
});

test("regression: real HTML Methods anchors preserve T-001 true positive and reject T-002 mismatch in both orders", () => {
  const enc = new TextEncoder();
  const origHtml = extractHtmlSource(
    enc.encode(
      `<html><head><title>Orig</title></head><body><h1>Methods</h1><p>doi:10.1234/orig.2024 measured observation T-001 with MIRI.</p></body></html>`,
    ),
    { canonicalUrl: "https://example.org/orig", title: "Orig" },
  );
  const copyMismatchHtml = extractHtmlSource(
    enc.encode(
      `<html><head><title>Copy Mismatch</title></head><body><h1>Methods</h1><p>We reuse observation T-002 from doi:10.1234/orig.2024</p></body></html>`,
    ),
    { canonicalUrl: "https://example.org/copy-mismatch", title: "Copy Mismatch" },
  );
  const copyMatchHtml = extractHtmlSource(
    enc.encode(
      `<html><head><title>Copy Match</title></head><body><h1>Methods</h1><p>We reuse observation T-001 from doi:10.1234/orig.2024</p></body></html>`,
    ),
    { canonicalUrl: "https://example.org/copy-match", title: "Copy Match" },
  );
  assert.equal(origHtml.ok, true);
  assert.equal(copyMismatchHtml.ok, true);
  assert.equal(copyMatchHtml.ok, true);

  const origAnchorRes = createSourceAnchor(origHtml.record, {
    kind: "html",
    heading: "Methods",
    quote: "doi:10.1234/orig.2024 measured observation T-001 with MIRI.",
  });
  const copyMismatchAnchorRes = createSourceAnchor(copyMismatchHtml.record, {
    kind: "html",
    heading: "Methods",
    quote: "We reuse observation T-002 from doi:10.1234/orig.2024",
  });
  const copyMatchAnchorRes = createSourceAnchor(copyMatchHtml.record, {
    kind: "html",
    heading: "Methods",
    quote: "We reuse observation T-001 from doi:10.1234/orig.2024",
  });
  assert.equal(origAnchorRes.ok, true);
  assert.equal(copyMismatchAnchorRes.ok, true);
  assert.equal(copyMatchAnchorRes.ok, true);

  const origProp: ObservationProposal = {
    sourceRevisionId: origHtml.record.source.id,
    anchorIds: [origAnchorRes.anchor.id],
    eventId: "T-001",
  };
  const copyMismatchProp: ObservationProposal = {
    sourceRevisionId: copyMismatchHtml.record.source.id,
    anchorIds: [copyMismatchAnchorRes.anchor.id],
    reuseOfSourceRevisionId: origHtml.record.source.id,
    sourceLabel: "doi:10.1234/orig.2024",
    reuseQuote: "We reuse observation T-002 from doi:10.1234/orig.2024",
  };
  const copyMatchProp: ObservationProposal = {
    sourceRevisionId: copyMatchHtml.record.source.id,
    anchorIds: [copyMatchAnchorRes.anchor.id],
    reuseOfSourceRevisionId: origHtml.record.source.id,
    sourceLabel: "doi:10.1234/orig.2024",
    reuseQuote: "We reuse observation T-001 from doi:10.1234/orig.2024",
  };

  for (const [a, b] of [[copyMismatchProp, origProp], [origProp, copyMismatchProp]] as const) {
    const res = matchOrigins(a, b, [origAnchorRes.anchor, copyMismatchAnchorRes.anchor]);
    assert.equal(res.status, "unknown");
    assert.deepEqual(res.anchorIds, [origAnchorRes.anchor.id, copyMismatchAnchorRes.anchor.id].sort());
  }

  for (const [a, b] of [[copyMatchProp, origProp], [origProp, copyMatchProp]] as const) {
    const res = matchOrigins(a, b, [origAnchorRes.anchor, copyMatchAnchorRes.anchor]);
    assert.equal(res.status, "shared");
    assert.deepEqual(res.anchorIds, [origAnchorRes.anchor.id, copyMatchAnchorRes.anchor.id].sort());
  }
});

test("event identity consistency across alternative ID formats (both orders, positive and adversarial)", () => {
  const cases: Array<{
    name: string;
    origText: string;
    copyText: string;
    origEventId?: string;
    expected: "shared" | "unknown";
    expectedReason?: RegExp;
  }> = [
    {
      name: "underscore ID match",
      origText: "doi:10.1234/fmt.2024 measured observation OBS_001 with MIRI.",
      copyText: "We reuse observation OBS_001 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "underscore ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation OBS_001 with MIRI.",
      copyText: "We reuse observation OBS_002 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "dot ID match",
      origText: "doi:10.1234/fmt.2024 measured observation T.001 with MIRI.",
      copyText: "We reuse observation T.001 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "dot ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation T.001 with MIRI.",
      copyText: "We reuse observation T.002 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "colon ID match",
      origText: "doi:10.1234/fmt.2024 measured event EVT:2024_01 with MIRI.",
      copyText: "We reuse observation EVT:2024_01 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "colon ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured event EVT:2024_01 with MIRI.",
      copyText: "We reuse observation EVT:2024_02 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "hash numeric match (with and without #)",
      origText: "doi:10.1234/fmt.2024 measured observation 12 with MIRI.",
      copyText: "We reuse observation #12 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "hash numeric mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation #12 with MIRI.",
      copyText: "We reuse observation #13 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "compact alphanumeric match",
      origText: "doi:10.1234/fmt.2024 recorded transit T001 with MIRI.",
      copyText: "We reuse observation T001 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "compact alphanumeric mismatch",
      origText: "doi:10.1234/fmt.2024 recorded transit T001 with MIRI.",
      copyText: "We reuse observation T002 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "year-sequence ID match",
      origText: "doi:10.1234/fmt.2024 measured observation 2024-01 with MIRI.",
      copyText: "We reuse observation 2024-01 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "year-sequence ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation 2024-01 with MIRI.",
      copyText: "We reuse observation 2024-02 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "observation no. marker match",
      origText: "doi:10.1234/fmt.2024 measured observation no. 2 with MIRI.",
      copyText: "We reuse observation no. 2 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "observation no. marker mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation no. 2 with MIRI.",
      copyText: "We reuse observation no. 3 from doi:10.1234/fmt.2024.",
      expected: "unknown",
      expectedReason: /conflicts with/i,
    },
    {
      name: "single uppercase letter match",
      origText: "doi:10.1234/fmt.2024 measured observation A with MIRI.",
      copyText: "We reuse observation A from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "single uppercase letter mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation A with MIRI.",
      copyText: "We reuse observation B from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "roman numeral run match",
      origText: "doi:10.1234/fmt.2024 recorded run II with MIRI.",
      copyText: "We reuse run II from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "roman numeral run mismatch",
      origText: "doi:10.1234/fmt.2024 recorded run II with MIRI.",
      copyText: "We reuse run III from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "year-slash-sequence ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured observation 2024/01 with MIRI.",
      copyText: "We reuse observation 2024/02 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "dataset ID match",
      origText: "doi:10.1234/fmt.2024 published dataset DS-10.",
      copyText: "We reuse dataset DS-10 from doi:10.1234/fmt.2024.",
      expected: "shared",
    },
    {
      name: "dataset ID mismatch",
      origText: "doi:10.1234/fmt.2024 published dataset DS-10.",
      copyText: "We reuse dataset DS-20 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "sample ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured sample S-10.",
      copyText: "We reuse sample S-20 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "cross-category mismatch (observation vs dataset)",
      origText: "doi:10.1234/fmt.2024 published dataset DS-77.",
      copyText: "We reuse observation T-002 from doi:10.1234/fmt.2024.",
      expected: "unknown",
    },
    {
      name: "passive voice mismatched ID",
      origText: "doi:10.1234/fmt.2024 measured observation T-001 with MIRI.",
      copyText: "The observation T-002 from doi:10.1234/fmt.2024 was reanalyzed in this study.",
      expected: "unknown",
    },
    {
      name: "trailing parenthetical event ID mismatch",
      origText: "doi:10.1234/fmt.2024 measured transit T-001 with MIRI.",
      copyText: "This analysis uses observations from doi:10.1234/fmt.2024 (transit T-002).",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "separate sentence event mismatch when reuse sentence omits event ID",
      origText: "doi:10.1234/fmt.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse the observation from doi:10.1234/fmt.2024. This concerns event T-002.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "separate sentence event does not break explicit matching reuse sentence",
      origText: "doi:10.1234/fmt.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observation T-001 from doi:10.1234/fmt.2024. Separately, we also recorded event T-002.",
      origEventId: "T-001",
      expected: "shared",
    },
    {
      name: "case-insensitive event ID match",
      origText: "doi:10.1234/fmt.2024 measured observation OBS-7781 with MIRI.",
      copyText: "We reuse observation obs-7781 from doi:10.1234/fmt.2024.",
      origEventId: "OBS-7781",
      expected: "shared",
    },
  ];

  for (const c of cases) {
    const anchors: Anchor[] = [
      anchor({
        id: "fmt-orig",
        sourceRevisionId: "src:fmt-orig",
        rawExcerpt: c.origText,
        normalizedMatch: c.origText.toLowerCase(),
      }),
      anchor({
        id: "fmt-copy",
        sourceRevisionId: "src:fmt-copy",
        rawExcerpt: c.copyText,
        normalizedMatch: c.copyText.toLowerCase(),
      }),
    ];

    const reuseSentence = c.copyText.split(/(?<!\bno)\.\s+/i)[0].replace(/\.$/, "");
    const orig: ObservationProposal = {
      sourceRevisionId: "src:fmt-orig",
      anchorIds: ["fmt-orig"],
      ...(c.origEventId ? { eventId: c.origEventId } : {}),
    };
    const copy: ObservationProposal = {
      sourceRevisionId: "src:fmt-copy",
      anchorIds: ["fmt-copy"],
      reuseOfSourceRevisionId: "src:fmt-orig",
      sourceLabel: "doi:10.1234/fmt.2024",
      reuseQuote: reuseSentence,
    };

    const ab = matchOrigins(copy, orig, anchors);
    const ba = matchOrigins(orig, copy, anchors);
    assert.equal(ab.status, c.expected, `${c.name} (copy, orig): got ${ab.status} (${ab.reason})`);
    assert.equal(ba.status, c.expected, `${c.name} (orig, copy): got ${ba.status} (${ba.reason})`);
    if (c.expectedReason) {
      assert.match(ab.reason, c.expectedReason, `${c.name} (copy, orig) reason`);
      assert.match(ba.reason, c.expectedReason, `${c.name} (orig, copy) reason`);
    }
    assert.deepEqual(ab.anchorIds, ["fmt-copy", "fmt-orig"]);
    assert.deepEqual(ba.anchorIds, ["fmt-copy", "fmt-orig"]);
  }
});

test("ambiguous multi-event references stay unknown in both orders, while disambiguated T-001 stays shared", () => {
  const ambiguousCases: Array<{
    name: string;
    origText: string;
    copyText: string;
    origEventId?: string;
    reuseQuote?: string;
    expected: "shared" | "unknown";
  }> = [
    {
      name: "copy lists two events with and",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observation T-001 and T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy lists two events with comma",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observations T-001, T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy lists two events with slash",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observation T-001/T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy lists two events with or",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observation T-001 or T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy lists event range with en-dash",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observations T-001\u2013T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy lists event range with to",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observations T-001 to T-003 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy reuses T-002 while quoting orig T-001",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: 'We reuse observation T-002 from doi:10.1234/multi.2024 "measured observation T-001 with MIRI".',
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "orig has multiple events and copy omits event ID",
      origText: "doi:10.1234/multi.2024 measured observation T-001 and T-002 with MIRI.",
      copyText: "We reuse the observation from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "orig has multiple events and orig proposal omits eventId",
      origText: "doi:10.1234/multi.2024 measured observation T-001 and T-002 with MIRI.",
      copyText: "We reuse observation T-001 from doi:10.1234/multi.2024.",
      expected: "unknown",
    },
    {
      name: "orig has multiple events, orig proposal pins T-001, copy explicitly reuses T-001",
      origText: "doi:10.1234/multi.2024 measured observation T-001 and T-002 with MIRI.",
      copyText: "We reuse observation T-001 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "shared",
    },
    {
      name: "orig has multiple events, orig proposal pins T-001, copy reuses T-002",
      origText: "doi:10.1234/multi.2024 measured observation T-001 and T-002 with MIRI.",
      copyText: "We reuse observation T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      expected: "unknown",
    },
    {
      name: "copy anchor has conflicting reuse sentences for same DOI with generic reuseQuote",
      origText: "doi:10.1234/multi.2024 measured observation T-001 with MIRI.",
      copyText: "We reuse observation T-001 from doi:10.1234/multi.2024. We reuse observation T-002 from doi:10.1234/multi.2024.",
      origEventId: "T-001",
      reuseQuote: "doi:10.1234/multi.2024",
      expected: "unknown",
    },
  ];

  for (const c of ambiguousCases) {
    const anchors: Anchor[] = [
      anchor({
        id: "m-orig",
        sourceRevisionId: "src:m-orig",
        rawExcerpt: c.origText,
        normalizedMatch: c.origText.toLowerCase(),
      }),
      anchor({
        id: "m-copy",
        sourceRevisionId: "src:m-copy",
        rawExcerpt: c.copyText,
        normalizedMatch: c.copyText.toLowerCase(),
      }),
    ];

    const orig: ObservationProposal = {
      sourceRevisionId: "src:m-orig",
      anchorIds: ["m-orig"],
      ...(c.origEventId ? { eventId: c.origEventId } : {}),
    };
    const copy: ObservationProposal = {
      sourceRevisionId: "src:m-copy",
      anchorIds: ["m-copy"],
      reuseOfSourceRevisionId: "src:m-orig",
      sourceLabel: "doi:10.1234/multi.2024",
      reuseQuote: c.reuseQuote ?? c.copyText,
    };

    const ab = matchOrigins(copy, orig, anchors);
    const ba = matchOrigins(orig, copy, anchors);
    assert.equal(ab.status, c.expected, `${c.name} (copy, orig): got ${ab.status} (${ab.reason})`);
    assert.equal(ba.status, c.expected, `${c.name} (orig, copy): got ${ba.status} (${ba.reason})`);
    assert.deepEqual(ab.anchorIds, ["m-copy", "m-orig"]);
    assert.deepEqual(ba.anchorIds, ["m-copy", "m-orig"]);
  }
});
