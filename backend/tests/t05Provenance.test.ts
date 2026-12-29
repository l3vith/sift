import assert from "node:assert/strict";
import test from "node:test";
import { createSourceAnchor, ingestBytesSource } from "../src/ingestion.ts";
import {
  evaluatePrimaryPassageProposal,
  type PrimaryPassageRole,
} from "../src/t05Verification.ts";

const enc = new TextEncoder();

const SECONDARY_WORK_TYPES = new Set([
  "review",
  "meta-analysis",
  "editorial",
  "news",
  "proceedings",
  "book",
  "reference-entry",
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function assessHtmlMethods(
  excerpt: string,
  options: {
    heading?: string;
    reportedRole?: PrimaryPassageRole;
    discoveryOrigin?: "search_candidate" | "followed_reference" | "unknown";
    workType?: string | null;
    verifierConfirmedOriginal?: boolean;
    cited?: boolean;
    groundedFieldCount?: number;
  } = {},
) {
  const heading = options.heading ?? "Methods";
  const html = `<html><head><title>Test Study</title></head><body><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(excerpt)}</p></body></html>`;
  const ingested = await ingestBytesSource({
    mime: "text/html",
    bytes: enc.encode(html),
    meta: { canonicalUrl: "https://example.org/study", title: "Test Study" },
  });
  assert.ok(ingested.ok, `Expected HTML ingest ok: ${ingested.ok ? "" : ingested.message}`);
  const created = createSourceAnchor(ingested.record, {
    kind: "html",
    heading,
    quote: excerpt,
  });
  assert.ok(created.ok, `Expected anchor ok: ${created.ok ? "" : created.reason}`);

  return evaluatePrimaryPassageProposal({
    proposal: {
      sourceId: ingested.record.source.id,
      anchorId: created.anchor.id,
      reportedRole: options.reportedRole ?? "original_research",
      sectionHint: heading,
      evidenceSummary: "Provenance assessment test",
      verifierConfirmedOriginal: options.verifierConfirmedOriginal ?? true,
      groundedFieldCount: options.groundedFieldCount,
    },
    anchor: created.anchor,
    sourceRevisionId: ingested.record.source.id,
    contentKind: "html",
    discoveryOrigin: options.discoveryOrigin ?? "search_candidate",
    workType: options.workType === undefined ? "article" : options.workType,
    secondaryWorkTypes: SECONDARY_WORK_TYPES,
    citedAnchorIds: options.cited === false ? [] : [created.anchor.id],
  });
}

test("manager repro: denial plus third-party attribution fails closed", async () => {
  const res = await assessHtmlMethods(
    "We did not collect data or conduct experiments. Other authors measured the temperature of 120 samples in 2021.",
  );
  assert.equal(res.accepted, false);
  assert.equal(res.classification, "unknown");
  assert.ok(res.reasonCodes.includes("MISSING_EMPIRICAL_ACTION"));
  assert.ok(res.reasonCodes.includes("DENIED_EMPIRICAL_WORK"));
  assert.ok(res.reasonCodes.includes("THIRD_PARTY_ATTRIBUTION_ONLY"));
});

test("manager positive: direct affirmative own-study measurement passes", async () => {
  const res = await assessHtmlMethods(
    "We measured the temperature of 120 samples with a calibrated sensor in 2021.",
  );
  assert.equal(res.accepted, true);
  assert.equal(res.classification, "primary_original");
  assert.deepEqual(res.reasonCodes, ["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"]);
});

test("denial and negated empirical work fail closed", async () => {
  const cases = [
    "We never collected any data or measured the 120 samples described in the 2021 report.",
    "No new experiments were conducted and no samples were measured in this study (2021).",
    "Neither data collection nor experiments were performed; we only discuss 120 samples from 2021.",
    "We have not yet collected data or measured the temperature of the 120 samples with a calibrated sensor.",
    "This paper did not test or evaluate any of the 120 samples reported in 2021.",
    "We failed to collect the 120 planned samples and did not perform the calibrated sensor measurements.",
    "Without collecting data or conducting experiments, this article summarizes 120 samples from 2021.",
    "We conducted no experiments and collected no data on the 120 samples from 2021.",
    "We did not collect new data, nor did we reanalyze the 120 samples from 2021.",
    "We did not collect data or conduct experiments, and we measured nothing across the 120 samples in 2021.",
    "We measured zero samples with a calibrated sensor in 2021.",
    "We did not collect data; instead, we cited the 120 samples reported in 2021.",
  ];

  for (const text of cases) {
    const res = await assessHtmlMethods(text);
    assert.equal(res.accepted, false, `Expected denial to be rejected: ${text}`);
    assert.equal(res.classification, "unknown", `Expected unknown for denial: ${text}`);
  }

  // Denied reanalysis even with reportedRole: "reanalysis"
  const deniedReanalysis = await assessHtmlMethods(
    "We did not reanalyze or collect data. Other authors reanalyzed 120 samples from 2021 with a linear model.",
    { reportedRole: "reanalysis" },
  );
  assert.equal(deniedReanalysis.accepted, false);
  assert.equal(deniedReanalysis.classification, "unknown");
});

test("third-party attribution fails closed without own empirical work", async () => {
  const cases = [
    "Other authors measured the temperature of 120 samples with a calibrated sensor in 2021.",
    "Smith et al. (2021) measured the temperature of 120 samples with a calibrated sensor.",
    "Previous studies collected 120 samples and evaluated them using a calibrated sensor in 2021.",
    "The temperature of 120 samples was measured by other authors using a calibrated sensor in 2021.",
    "Data from 120 samples were collected by Smith et al. (2021) using a calibrated sensor.",
    "In their 2021 study, Jones and Patel recorded 120 samples with a calibrated sensor.",
    "In prior work, 120 samples were measured with a calibrated sensor in 2021.",
    "Samples (n = 120) were measured with a calibrated sensor at 25 °C (Smith et al., 2021).",
    "We cite Smith et al. (2021), who measured the temperature of 120 samples with a calibrated sensor.",
    "We cite Smith et al. (2021), where 120 samples were measured with a calibrated sensor.",
    "We report that previous authors measured the temperature of 120 samples with a calibrated sensor in 2021.",
    "We observed that other authors measured the temperature of 120 samples with a calibrated sensor in 2021.",
    "We reported the temperature of 120 samples measured by Smith et al. (2021).",
    "Our overview describes an experiment in which 120 samples were measured with a calibrated sensor in 2021 by Smith et al.",
    "NASA measured global surface temperature anomalies across 120 stations using calibrated sensors in 2021.",
    "We summarized prior work and Smith measured 120 samples with a calibrated sensor in 2021.",
    "Other authors measured the temperature of 120 samples in 2021. We evaluated it.",
    "Smith et al. (2020) collected 120 samples in 2019, and we tested it.",
    "This paper tests the hypothesis by reviewing 120 samples measured in prior work.",
    "We cite 120 samples that were measured with a calibrated sensor in 2021.",
    "We describe an experiment in which 120 samples were measured with a calibrated sensor in 2021.",
    "We review studies that were conducted on 120 samples using a calibrated sensor in 2021.",
  ];

  for (const text of cases) {
    const res = await assessHtmlMethods(text);
    assert.equal(res.accepted, false, `Expected third-party text to be rejected: ${text}`);
    assert.equal(res.classification, "unknown", `Expected unknown for third-party text: ${text}`);
  }
});

test("prospective, planned, hypothetical, and interrogative passages fail closed", async () => {
  const cases = [
    "We will measure the temperature of 120 samples with a calibrated sensor in 2027.",
    "We plan to collect data and measure the temperature of 120 samples with a calibrated sensor.",
    "We propose to conduct experiments on 120 samples using a calibrated sensor in 2027.",
    "We aim to evaluate the sensor across 120 samples and record temperature drift over 12 months.",
    "Future work should measure the temperature of 120 samples with a calibrated sensor.",
    "This proposal outlines how we intend to collect 120 samples and analyze them in 2027.",
    "We would measure 120 samples with a calibrated sensor if additional funding were approved.",
    "The temperature of 120 samples will be measured with a calibrated sensor in future trials.",
    "In upcoming experiments, 120 samples are to be collected and tested with a calibrated sensor.",
    "We are going to measure the temperature of 120 samples with a calibrated sensor next month.",
    "Proposed protocol: we expect to recruit n = 120 participants and measure response times in 2027.",
    "We recommend that researchers measure 120 samples with a calibrated sensor in 2027.",
    "If we measured 120 samples with a calibrated sensor, we could estimate drift over 12 months.",
    "We could measure 120 samples with a calibrated sensor using this setup.",
    "We can measure 120 samples with a calibrated sensor using this protocol.",
    "We should test this protocol on 120 samples with a calibrated sensor.",
    "The 120 samples remain to be measured with a calibrated sensor in 2027.",
    "We hope to analyze 120 samples from the 2021 archive using a calibrated model.",
    "We seek to reanalyze 120 samples from the 2021 dataset with a linear model.",
    "Did we measure the temperature of 120 samples with a calibrated sensor in 2021?",
    "We may have measured 120 samples with a calibrated sensor in 2021.",
    "We would have measured 120 samples with a calibrated sensor in 2021 if equipment were available.",
    "120 samples could have been measured with a calibrated sensor in 2021.",
  ];

  for (const text of cases) {
    const res = await assessHtmlMethods(text);
    assert.equal(res.accepted, false, `Expected prospective/hypothetical text to be rejected: ${text}`);
    assert.equal(res.classification, "unknown", `Expected unknown for prospective text: ${text}`);
  }
});

test("quoted and reported results fail closed", async () => {
  const cases = [
    'Smith et al. (2021) wrote: "We measured the temperature of 120 samples with a calibrated sensor in 2021."',
    '"We measured the temperature of 120 samples with a calibrated sensor in 2021," the prior paper reported.',
    "As quoted in the appendix: 'We collected data and conducted experiments on 120 samples in 2021.'",
    "The transcript states, \u201cwe evaluated 120 samples with a calibrated sensor and recorded 4.2 \u00b0C drift.\u201d",
    'The original paper states: "We reanalyzed the data from 2019 across n = 16 panels using LaserVib-9."',
    'The author wrote: "We measured the temperature of 120 samples with a calibrated sensor in 2021',
    "According to Smith et al. (2021), we measured the temperature of 120 samples with a calibrated sensor.",
    "According to the original authors, they measured the temperature of 120 samples in 2021.",
    "As reported in [4], 120 samples were measured with a calibrated sensor in 2021.",
    "As described by Jones (2020), 120 samples were measured with a calibrated sensor in 2021.",
    "The 2021 report states that 120 samples were measured with a calibrated sensor.",
    "According to Smith et al. (2021), 40 samples were measured, and we measured 120 samples in 2021.",
  ];

  for (const text of cases) {
    const res = await assessHtmlMethods(text);
    assert.equal(res.accepted, false, `Expected quoted/reported text to be rejected: ${text}`);
    assert.equal(res.classification, "unknown", `Expected unknown for quoted/reported text: ${text}`);
  }
});

test("substantive true positives including passive methods, null results, and genuine reanalysis pass", async () => {
  const cases: Array<{ text: string; role?: PrimaryPassageRole; heading?: string }> = [
    {
      text: "We measured the temperature of 120 samples with a calibrated sensor in 2021.",
    },
    {
      text: "I recorded acoustic spectra across 18 rooms using Mic-2 in 2023.",
    },
    {
      text: "Our team collected 50 samples and analyzed them with a calibrated sensor in 2022.",
    },
    {
      text: "This study evaluated three architectures across n = 10 benchmarks on 2025-07-01.",
    },
    {
      text: "We used a calibrated sensor to measure the temperature of 120 samples in 2021.",
    },
    {
      text: "We used a calibrated sensor and measured the temperature of 120 samples in 2021.",
    },
    {
      text: "Using LaserVib-9, we measured damping across n = 16 panels on 2025-03-10.",
    },
    {
      text: "We measured 120 samples with a calibrated sensor in 2021 and observed that temperature rose by 2.1 °C.",
      heading: "Results",
    },
    {
      text: "We tested 50 samples using a calibrated sensor in 2021 and observed no statistically significant difference (p = 0.48).",
      heading: "Results",
    },
    {
      text: "We didn't exclude the patients' samples; we measured all 120 samples with a calibrated sensor in 2021.",
    },
    {
      text: "We assigned n = 120 samples to the 'control' condition and measured temperature with a calibrated sensor in 2021.",
    },
    {
      text: 'We asked participants "Would you recommend this intervention?" and measured response times across n = 120 samples in 2021.',
    },
    {
      text: "We measured 120 samples with a calibrated sensor in 2021; future work should test 500 samples.",
    },
    {
      text: "The temperature of 120 samples was measured with a calibrated sensor at 25 °C in 2021.",
    },
    {
      text: "All 240 spectra were collected using instrument Spec-4 between March 2023 and July 2023 and analyzed with a baseline-corrected pipeline.",
    },
    // Genuine reanalysis of previous data
    {
      text: "We reanalyzed the data from 10.7777/acoustics-a across n = 16 panels using LaserVib-9 on 2025-03-10 under project ACO-42.",
      role: "reanalysis",
    },
    {
      text: "We did not collect new data; instead, we reanalyzed the 2021 archive of 120 samples using a hierarchical model and estimated a 2.4 ± 0.5% shift.",
      role: "reanalysis",
    },
    {
      text: "Although no new experiments were conducted, we reanalyzed previously published data from Smith et al. (2020) across n = 80 samples using a corrected baseline.",
      role: "reanalysis",
    },
    {
      text: "Without collecting new data, we reanalyzed the 120 samples from the 2021 dataset using an updated sensor calibration.",
      role: "reanalysis",
    },
    {
      text: "Smith et al. (2020) collected 120 samples in 2019, and we reanalyzed those samples using a corrected thermal model in 2022.",
      role: "reanalysis",
    },
    {
      text: "We reanalyzed the data published by Smith et al. (2021) across n = 120 samples using a linear model.",
      role: "reanalysis",
    },
    {
      text: "Although no new data were collected, the 2021 archive of 120 samples was reanalyzed using a corrected sensor model.",
      role: "reanalysis",
    },
    {
      text: "We re-analyzed the 2021 dataset (n = 120 samples) using a mixed-effects model.",
      role: "reanalysis",
    },
    {
      text: "We reanalyzed data that were collected in 2021 across n = 120 samples using a corrected sensor model.",
      role: "reanalysis",
    },
    {
      text: "According to Smith et al. (2021), 40 samples were measured; however, we measured 120 samples with a calibrated sensor in 2021.",
    },
    {
      text: "We measured the temperature of 120 samples with a calibrated sensor in 2021 (Fig. 2). Earlier authors reported higher variance.",
    },
  ];

  for (const tc of cases) {
    const res = await assessHtmlMethods(tc.text, {
      reportedRole: tc.role ?? "original_research",
      heading: tc.heading ?? "Methods",
    });
    assert.equal(
      res.accepted,
      true,
      `Expected true positive to pass (${res.reasonCodes.join(", ")}): ${tc.text}`,
    );
    assert.equal(res.classification, "primary_original");
    assert.deepEqual(res.reasonCodes, ["PASSAGE_GROUNDED_ORIGINAL_RESEARCH"]);
  }
});

test("other provenance guardrails remain strict", async () => {
  const validText = "We measured the temperature of 120 samples with a calibrated sensor in 2021.";

  const verifierFalse = await assessHtmlMethods(validText, { verifierConfirmedOriginal: false });
  assert.equal(verifierFalse.accepted, false);
  assert.ok(verifierFalse.reasonCodes.includes("VERIFIER_REJECTED_PRIMARY"));

  const uncited = await assessHtmlMethods(validText, { cited: false });
  assert.equal(uncited.accepted, false);
  assert.ok(uncited.reasonCodes.includes("PROVENANCE_ANCHOR_NOT_CITED"));

  const noProv = await assessHtmlMethods(validText, { discoveryOrigin: "unknown" });
  assert.equal(noProv.accepted, false);
  assert.ok(noProv.reasonCodes.includes("MISSING_DISCOVERY_PROVENANCE"));

  const secondaryType = await assessHtmlMethods(validText, { workType: "review" });
  assert.equal(secondaryType.accepted, false);
  assert.equal(secondaryType.classification, "secondary");
  assert.ok(secondaryType.reasonCodes.includes("SECONDARY_TYPE_METADATA"));

  const nonMethods = await assessHtmlMethods(validText, { heading: "Introduction" });
  assert.equal(nonMethods.accepted, false);
  assert.ok(nonMethods.reasonCodes.includes("MISSING_METHODS_OR_DATA_GROUNDING"));
});
