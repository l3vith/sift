import test from "node:test";
import assert from "node:assert/strict";
import { trace, facts, steps } from "../src/trace.ts";

const count = (rows) => ({
  total: rows.length,
  kept: rows.filter((r) => r.kept).length,
  dropped: rows.filter((r) => !r.kept).length,
});

const byId = (rows, id) => rows.find((r) => r.id === id);

test("default / earlyFilter=false filters excluded setup and other at brief only", () => {
  const result = trace({ setup: false, other: false });
  const explicitFalse = trace({
    setup: false,
    other: false,
    earlyFilter: false,
  });
  assert.deepEqual(explicitFalse, result);

  assert.equal(result.length, steps.length);
  const [source0, source1, compared, report] = result;

  assert.deepEqual(count(source0), { total: 3, kept: 3, dropped: 0 });
  assert.deepEqual(count(source1), { total: 3, kept: 3, dropped: 0 });
  assert.deepEqual(count(compared), {
    total: facts.length,
    kept: 5,
    dropped: 1,
  });
  assert.deepEqual(count(report), { total: 5, kept: 3, dropped: 2 });

  assert.equal(byId(compared, "program")?.kept, true);
  assert.equal(byId(report, "program")?.kept, true);
  assert.equal(byId(compared, "duplicate")?.kept, false);
  assert.equal(byId(report, "duplicate"), undefined);

  assert.equal(byId(compared, "setup")?.kept, true);
  assert.equal(byId(compared, "other")?.kept, true);
  assert.equal(byId(report, "setup")?.kept, false);
  assert.equal(byId(report, "other")?.kept, false);
  assert.match(
    byId(report, "setup").why,
    /Excluded by the approved brief settings/,
  );
  assert.match(
    byId(report, "other").why,
    /Excluded by the approved brief settings/,
  );
});

test("earlyFilter=true filters excluded setup/other at comparison with clear why", () => {
  const [source0, source1, compared, report] = trace({
    setup: false,
    other: true,
    earlyFilter: true,
  });

  assert.deepEqual(count(source0), { total: 3, kept: 3, dropped: 0 });
  assert.deepEqual(count(source1), { total: 3, kept: 3, dropped: 0 });
  assert.deepEqual(count(compared), { total: 6, kept: 4, dropped: 2 });
  assert.deepEqual(count(report), { total: 4, kept: 4, dropped: 0 });

  assert.equal(byId(compared, "program")?.kept, true);
  assert.equal(byId(report, "program")?.kept, true);
  assert.equal(byId(compared, "duplicate")?.kept, false);
  assert.equal(byId(report, "duplicate"), undefined);

  const setupAtCompare = byId(compared, "setup");
  assert.equal(setupAtCompare?.kept, false);
  assert.match(setupAtCompare.why, /comparison/i);
  assert.match(
    setupAtCompare.why,
    /Instrument setup does not establish replication/,
  );
  assert.equal(byId(report, "setup"), undefined);

  assert.equal(byId(compared, "other")?.kept, true);
  assert.equal(byId(report, "other")?.kept, true);
  assert.match(
    byId(report, "other").why,
    /Included by the approved brief settings/,
  );

  const [, , comparedNone, reportNone] = trace({
    setup: false,
    other: false,
    earlyFilter: true,
  });
  assert.deepEqual(count(comparedNone), { total: 6, kept: 3, dropped: 3 });
  assert.deepEqual(count(reportNone), { total: 3, kept: 3, dropped: 0 });
  assert.equal(byId(comparedNone, "other")?.kept, false);
  assert.match(byId(comparedNone, "other").why, /comparison/i);
  assert.equal(byId(reportNone, "other"), undefined);

  const [, , comparedAll, reportAll] = trace({
    setup: true,
    other: true,
    earlyFilter: true,
  });
  assert.deepEqual(count(comparedAll), { total: 6, kept: 5, dropped: 1 });
  assert.deepEqual(count(reportAll), { total: 5, kept: 5, dropped: 0 });
  assert.equal(byId(comparedAll, "duplicate")?.kept, false);
  assert.equal(byId(reportAll, "program")?.kept, true);
});
