// Local walkthrough data. Production runs must supply the plan and decisions.
export const steps = [
  {
    title: "Original study",
    description: "Read the MIRI observations and isolate the measurement.",
  },
  {
    title: "Reanalysis",
    description: "Check which observations the second team used.",
  },
  {
    title: "Compare methods",
    description: "Match shared observations and flag repeated evidence.",
  },
  {
    title: "Research brief",
    description: "Separate independent measurements from independent analyses.",
  },
];
export const facts = [
  {
    id: "miri",
    source: 0,
    text: "The original study analyzed a MIRI transit of K2-18 b.",
    reason: "Identifies the observation behind the initial claim.",
  },
  {
    id: "program",
    source: 0,
    text: "The original observation belongs to JWST program 2722.",
    reason: "Keep the first program reference to compare with the reanalysis.",
  },
  {
    id: "setup",
    source: 0,
    text: "The observation used the F560W filter and FASTR1 readout.",
    reason: "Instrument setup does not establish replication.",
  },
  {
    id: "reuse",
    source: 1,
    text: "The joint reanalysis uses the same MIRI transit.",
    reason: "Retain the record of reuse without counting another transit.",
  },
  {
    id: "other",
    source: 1,
    text: "The reanalysis also includes NIRISS and NIRSpec.",
    reason: "Additional instruments put the comparison in context.",
  },
  {
    id: "duplicate",
    source: 1,
    text: "The observations belong to JWST program 2722.",
    reason:
      "This program ID already appears in the original methods. It cannot establish a separate observation.",
  },
];
export type Fact = (typeof facts)[number];
export type Plan = { setup: boolean; other: boolean; earlyFilter?: boolean };
function isOptional(id: string): id is "setup" | "other" {
  return id === "setup" || id === "other";
}
export function trace(plan: Plan) {
  const earlyFilter = plan.earlyFilter === true;
  const extracted = facts.map((f) => ({
    ...f,
    kept: true,
    why: "Extracted from the methods section for comparison.",
  }));
  const compared = extracted.map((f) => {
    if (f.id === "duplicate") return { ...f, kept: false, why: f.reason };
    if (earlyFilter && isOptional(f.id) && !plan[f.id]) {
      return {
        ...f,
        kept: false,
        why:
          "Excluded at comparison by the approved brief settings." +
          (f.id === "setup" ? " " + f.reason : ""),
      };
    }
    return {
      ...f,
      kept: true,
      why:
        f.id === "setup"
          ? "Preserved for the optional instrument setup check."
          : f.reason,
    };
  });
  const report = compared
    .filter((f) => f.kept)
    .map((f) => {
      if (!isOptional(f.id)) return { ...f, kept: true, why: f.reason };
      const kept = plan[f.id];
      return {
        ...f,
        kept,
        why: kept
          ? "Included by the approved brief settings."
          : "Excluded by the approved brief settings. " +
            (f.id === "setup" ? f.reason : ""),
      };
    });
  return [
    extracted.filter((f) => f.source === 0),
    extracted.filter((f) => f.source === 1),
    compared,
    report,
  ];
}
