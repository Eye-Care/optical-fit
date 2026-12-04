/* Phase 3B — pure prescription rule tests (plain Node, no framework).
 * Run with: node --test tests/rules.test.mjs  (or npm run test:rules)
 * These functions carry the validation, precision and revision contract, so
 * they are proven outside the browser as well. */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as rules from "../assets/js/prescription-rules.js";
import { translations } from "../assets/js/i18n.js";
import { findPhoneDuplicate, normalizeCustomer, validateCustomer } from "../assets/js/validators.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = "2026-12-04T09:00:00.000Z";

function payload(overrides = {}) {
  return {
    customerId: 12,
    date: "2026-11-28",
    expiresOn: "",
    type: "single-vision",
    prescriber: { name: "Dr. S. Karim", qualifications: "OD, MSc" },
    od: {
      sph: "-2.25", cyl: "-0.75", axis: "90", add: "",
      prism: { horizontal: { magnitude: "1", base: "BI" }, vertical: { magnitude: "0.5", base: "BU" } },
      va: "6/6"
    },
    os: {
      sph: "-2.00", cyl: "-0.50", axis: "85", add: "",
      prism: { horizontal: { magnitude: "", base: "" }, vertical: { magnitude: "", base: "" } },
      va: "6/9"
    },
    pd: { mode: "monocular", distance: { od: "31.5", os: "32" }, near: {} },
    notes: "First pair",
    ...overrides
  };
}

function storedRecord(overrides = {}) {
  const built = rules.buildPrescription(payload());
  assert.equal(built.valid, true);
  return {
    ...built.record,
    id: 41,
    reference: "RX-00041",
    revision: 1,
    history: [],
    supersedes: null,
    createdAt: "2026-11-28T09:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
    ...overrides
  };
}

test("1. a valid prescription is created with every value stored as entered", () => {
  const { record, valid, errors } = rules.buildPrescription(payload());
  assert.equal(valid, true);
  assert.deepEqual(errors, {});
  assert.equal(record.customerId, 12);
  assert.equal(record.date, "2026-11-28");
  assert.equal(record.type, "single-vision");
  assert.equal(record.od.sph, -2.25);
  assert.equal(record.od.cyl, -0.75);
  assert.equal(record.od.axis, 90);
  assert.equal(record.od.prism.horizontal.magnitude, 1);
  assert.equal(record.od.prism.horizontal.base, "BI");
  assert.equal(record.od.prism.vertical.magnitude, 0.5);
  assert.equal(record.od.prism.vertical.base, "BU");
  assert.equal(record.od.va, "6/6");
  assert.equal(record.pd.distance.od, 31.5);
  assert.equal(record.pd.distance.os, 32);
  assert.equal(record.notes, "First pair");
  assert.equal(rules.prescriptionReference(41), "RX-00041");
  assert.equal(rules.prescriptionReference(7), "RX-00007");
});

test("2. invalid values are rejected with field-level reasons", () => {
  const notNumber = rules.buildPrescription(payload({ od: { ...payload().od, sph: "two" } }));
  assert.equal(notNumber.valid, false);
  assert.equal(notNumber.errors["od.sph"], "number");

  const tooPrecise = rules.buildPrescription(payload({ od: { ...payload().od, cyl: "-0.755" } }));
  assert.equal(tooPrecise.errors["od.cyl"], "precision");

  const axisRange = rules.buildPrescription(payload({ od: { ...payload().od, axis: "200" } }));
  assert.equal(axisRange.errors["od.axis"], "axisRange");

  const axisFraction = rules.buildPrescription(payload({ od: { ...payload().od, axis: "90.5" } }));
  assert.equal(axisFraction.errors["od.axis"], "axisRange");

  const axisMissing = rules.buildPrescription(payload({ od: { ...payload().od, axis: "" } }));
  assert.equal(axisMissing.errors["od.axis"], "axisRequired");

  const baseMissing = rules.buildPrescription(payload({
    od: { ...payload().od, prism: { horizontal: { magnitude: "1.5", base: "" }, vertical: { magnitude: "", base: "" } } }
  }));
  assert.equal(baseMissing.errors["od.prism.horizontal.base"], "prismBaseRequired");

  const baseWrongAxis = rules.buildPrescription(payload({
    od: { ...payload().od, prism: { horizontal: { magnitude: "1.5", base: "BU" }, vertical: { magnitude: "", base: "" } } }
  }));
  assert.equal(baseWrongAxis.errors["od.prism.horizontal.base"], "prismBaseDirection");

  const baseWithoutMagnitude = rules.buildPrescription(payload({
    od: { ...payload().od, prism: { horizontal: { magnitude: "", base: "BI" }, vertical: { magnitude: "", base: "" } } }
  }));
  assert.equal(baseWithoutMagnitude.errors["od.prism.horizontal.base"], "prismBaseWithoutMagnitude");

  const negativePd = rules.buildPrescription(payload({ pd: { mode: "monocular", distance: { od: "-3", os: "" } } }));
  assert.equal(negativePd.errors["pd.distance.od"], "pdPositive");

  const zeroPd = rules.buildPrescription(payload({ pd: { mode: "monocular", distance: { od: "0", os: "" } } }));
  assert.equal(zeroPd.errors["pd.distance.od"], "pdPositive");

  assert.equal(rules.buildPrescription(payload({ date: "" })).errors.date, "dateRequired");
  assert.equal(rules.buildPrescription(payload({ date: "2026-02-30" })).errors.date, "dateInvalid");
  assert.equal(rules.buildPrescription(payload({ expiresOn: "2026-01-01" })).errors.expiresOn, "expiryBeforeDate");
  assert.equal(rules.buildPrescription(payload({ customerId: null })).errors.customerId, "customerMissing");
  assert.equal(rules.buildPrescription(payload({ notes: "x".repeat(1001) })).errors.notes, "notesTooLong");
  assert.equal(rules.buildPrescription(payload({ od: { ...payload().od, va: "x".repeat(13) } })).errors["od.va"], "vaTooLong");
  assert.equal(rules.buildPrescription(payload({ prescriber: { name: "x".repeat(81) } })).errors["prescriber.name"], "prescriberTooLong");
});

test("3. a missing value is not zero, and zero is stored as zero", () => {
  const empty = rules.buildPrescription(payload({
    od: { sph: "", cyl: "", axis: "", add: "", prism: { horizontal: { magnitude: "", base: "" }, vertical: { magnitude: "", base: "" } }, va: "" },
    pd: { mode: "monocular", distance: { od: "", os: "" }, near: {} }
  }));
  assert.equal(empty.valid, true);
  assert.equal(empty.record.od.sph, null);
  assert.equal(empty.record.od.cyl, null);
  assert.equal(empty.record.od.add, null);
  assert.equal(empty.record.od.va, null);
  assert.equal(empty.record.pd.distance.od, null);
  assert.equal(rules.formatDioptre(empty.record.od.sph), "—");
  assert.equal(rules.sphericalEquivalent(empty.record.od), null);

  const zero = rules.buildPrescription(payload({ od: { ...payload().od, sph: "0", cyl: "0", axis: "", add: "0" } }));
  assert.equal(zero.valid, true);
  assert.equal(zero.record.od.sph, 0);
  assert.equal(zero.record.od.cyl, 0);
  assert.equal(zero.record.od.add, 0);
  assert.equal(rules.formatDioptre(zero.record.od.sph), "0.00");
  assert.equal(rules.sphericalEquivalent(zero.record.od), 0);
  /* axis is cleared when there is no cylinder (§10.3), never kept without meaning */
  assert.equal(zero.record.od.axis, null);
  const axisWithoutCylinder = rules.buildPrescription(payload({ od: { ...payload().od, cyl: "0", axis: "90" } }));
  assert.equal(axisWithoutCylinder.record.od.axis, null);
  assert.equal(axisWithoutCylinder.valid, true);
});

test("4. right and left eye hold independent values", () => {
  const { record } = rules.buildPrescription(payload({
    od: { ...payload().od, sph: "-4.25", cyl: "-1.25", axis: "110" },
    os: { ...payload().os, sph: "+1.75", cyl: "-0.25", axis: "20" }
  }));
  assert.equal(record.od.sph, -4.25);
  assert.equal(record.os.sph, 1.75);
  assert.equal(record.od.axis, 110);
  assert.equal(record.os.axis, 20);
  assert.notEqual(record.od.cyl, record.os.cyl);
  assert.equal(rules.eyeSummary(record.od).includes("-4.25"), true);
  assert.equal(rules.eyeSummary(record.os).includes("+1.75"), true);
});

test("5. monocular and binocular PD are stored separately", () => {
  const mono = rules.buildPrescription(payload({
    pd: { mode: "monocular", distance: { od: "31.5", os: "32.5", binocular: "64" }, near: { od: "29", os: "30", binocular: "59" } }
  })).record.pd;
  assert.equal(mono.mode, "monocular");
  assert.equal(mono.distance.od, 31.5);
  assert.equal(mono.distance.os, 32.5);
  assert.equal(mono.distance.binocular, null);
  assert.equal(mono.near.od, 29);
  assert.equal(mono.near.binocular, null);

  const bino = rules.buildPrescription(payload({
    pd: { mode: "binocular", distance: { od: "31.5", os: "32.5", binocular: "64" }, near: { binocular: "59" } }
  })).record.pd;
  assert.equal(bino.mode, "binocular");
  assert.equal(bino.distance.binocular, 64);
  assert.equal(bino.distance.od, null);
  assert.equal(bino.distance.os, null);
  assert.equal(bino.near.binocular, 59);
  /* nothing is summed or carried across modes */
  const onlyMono = rules.buildPrescription(payload({ pd: { mode: "binocular", distance: { od: "31.5", os: "32.5" } } })).record.pd;
  assert.equal(onlyMono.distance.binocular, null);
});

test("6. horizontal and vertical prism are independent components", () => {
  const both = rules.buildPrescription(payload()).record.od.prism;
  assert.deepEqual(both.horizontal, { magnitude: 1, base: "BI" });
  assert.deepEqual(both.vertical, { magnitude: 0.5, base: "BU" });

  const verticalOnly = rules.buildPrescription(payload({
    od: { ...payload().od, prism: { horizontal: { magnitude: "", base: "" }, vertical: { magnitude: "2", base: "BD" } } }
  })).record.od.prism;
  assert.deepEqual(verticalOnly.horizontal, { magnitude: null, base: null });
  assert.deepEqual(verticalOnly.vertical, { magnitude: 2, base: "BD" });

  const horizontalOnly = rules.buildPrescription(payload({
    od: { ...payload().od, prism: { horizontal: { magnitude: "3.25", base: "BO" }, vertical: { magnitude: "", base: "" } } }
  })).record.od.prism;
  assert.deepEqual(horizontalOnly.horizontal, { magnitude: 3.25, base: "BO" });
  assert.deepEqual(horizontalOnly.vertical, { magnitude: null, base: null });

  assert.equal(rules.formatPrism(both.horizontal), "1.00Δ BI");
  assert.equal(rules.formatPrism(both.vertical), "0.50Δ BU");
  assert.equal(rules.formatPrism(verticalOnly.horizontal), "—");
});

test("7. principal meridian powers are calculated correctly and independently", () => {
  const meridians = rules.principalMeridianPowers({ sph: -2, cyl: -1, axis: 90 });
  assert.deepEqual(meridians, { axis: 90, atAxis: -2, perpendicular: -3 });

  const positive = rules.principalMeridianPowers({ sph: 1.5, cyl: 0.5, axis: 180 });
  assert.equal(positive.atAxis, 1.5);
  assert.equal(positive.perpendicular, 2);

  const sphereOnly = rules.principalMeridianPowers({ sph: -4.25, cyl: null, axis: null });
  assert.deepEqual(sphereOnly, { axis: null, atAxis: -4.25, perpendicular: -4.25 });

  assert.equal(rules.principalMeridianPowers({ sph: null, cyl: -1, axis: 90 }), null);
  assert.equal(rules.principalMeridianPowers({}), null);
});

test("8. spherical equivalent is calculated correctly", () => {
  assert.equal(rules.sphericalEquivalent({ sph: -2, cyl: -1 }), -2.5);
  assert.equal(rules.sphericalEquivalent({ sph: -2, cyl: null }), -2);
  assert.equal(rules.sphericalEquivalent({ sph: 1.5, cyl: 0.5 }), 1.75);
  assert.equal(rules.sphericalEquivalent({ sph: -1.25, cyl: -0.5 }), -1.5);
  assert.equal(rules.sphericalEquivalent({ sph: 0, cyl: 0 }), 0);
  assert.equal(rules.sphericalEquivalent({ sph: null, cyl: -1 }), null);
  assert.equal(rules.sphericalEquivalent({}), null);
});

test("9/17. per-customer counts and latest prescription dates are correct", () => {
  const records = [
    { customerId: 12, date: "2026-01-10", reference: "RX-00001" },
    { customerId: 12, date: "2026-06-02", reference: "RX-00002" },
    { customerId: 12, date: "2025-12-31", reference: "RX-00003" },
    { customerId: 13, date: "2026-03-03", reference: "RX-00004" },
    { customerId: "nope", date: "2026-03-03" }
  ];
  const stats = rules.prescriptionStatsByCustomer(records);
  assert.deepEqual(stats.get(12), { count: 3, last: "2026-06-02" });
  assert.deepEqual(stats.get(13), { count: 1, last: "2026-03-03" });
  assert.equal(stats.size, 2);
  assert.equal(rules.latestPrescription(records).reference, "RX-00002");
  assert.deepEqual(rules.prescriptionsForCustomer(records, 12).map(r => r.reference), ["RX-00001", "RX-00002", "RX-00003"]);
  assert.deepEqual(rules.prescriptionsForCustomer(records, 99), []);
});

test("10. a prescription must reference an existing, active customer", () => {
  const customers = [
    { id: 12, name: "Nadia", archivedAt: null },
    { id: 13, name: "Omar", archivedAt: "2026-12-01T00:00:00.000Z" }
  ];
  assert.equal(rules.prescriptionCustomerIssue(customers, 12), null);
  assert.equal(rules.prescriptionCustomerIssue(customers, 13), "archived");
  assert.equal(rules.prescriptionCustomerIssue(customers, 404), "missing");
  assert.equal(rules.prescriptionCustomerIssue([], 12), "missing");
  assert.equal(rules.prescriptionCustomerIssue(customers, null), "missing");
  assert.equal(rules.buildPrescription(payload({ customerId: 0 })).errors.customerId, "customerMissing");
});

test("11/14. a correction keeps the previous revision byte-identical", () => {
  const record = storedRecord();
  const before = JSON.parse(JSON.stringify(record));
  const corrected = rules.prescriptionValues({ ...record, od: { ...record.od, sph: -2.5 }, notes: "Corrected" });
  const next = rules.applyCorrectionRecord(record, corrected, { note: "checked against the paper", now: NOW });

  assert.equal(next.revision, 2);
  assert.equal(next.od.sph, -2.5);
  assert.equal(next.notes, "Corrected");
  assert.equal(next.updatedAt, NOW);
  assert.equal(next.history.length, 1);

  const snapshot = next.history[0];
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.savedBy, "edit");
  assert.equal(snapshot.note, "checked against the paper");
  assert.equal(snapshot.savedAt, record.updatedAt);
  assert.deepEqual(snapshot.values, rules.prescriptionValues(before));
  assert.equal(snapshot.values.od.sph, -2.25);

  /* the stored object is never mutated, and no earlier entry is dropped */
  assert.deepEqual(record, before);
  assert.notEqual(next.history, record.history);
  assert.equal(record.history.length, 0);
  assert.deepEqual(rules.prescriptionValues(next.history[0].values), rules.prescriptionValues(before));
});

test("13/14. restoring an earlier revision appends a new revision and erases nothing", () => {
  const record = storedRecord();
  const rev2 = rules.applyCorrectionRecord(record, rules.prescriptionValues({
    ...record, od: { ...record.od, sph: -3 }, notes: "second"
  }), { note: "first correction", now: "2026-12-01T10:00:00.000Z" });
  const rev3 = rules.applyCorrectionRecord(rev2, rules.prescriptionValues({
    ...rev2, od: { ...rev2.od, sph: -4 }, notes: "third"
  }), { note: "second correction", now: "2026-12-02T10:00:00.000Z" });

  assert.equal(rev3.revision, 3);
  assert.equal(rev3.history.length, 2);
  const historyBeforeRestore = JSON.parse(JSON.stringify(rev3.history));

  const restored = rules.applyRestoreRecord(rev3, 1, { now: "2026-12-04T09:00:00.000Z" });
  assert.equal(restored.revision, 4);
  assert.equal(restored.od.sph, -2.25);
  assert.equal(restored.notes, "First pair");
  assert.equal(restored.history.length, 3);
  assert.equal(restored.history[0].savedBy, "edit");
  assert.equal(restored.history[2].savedBy, "restore");
  assert.match(restored.history[2].note, /restored revision 1/);
  assert.equal(restored.history[2].values.od.sph, -4);
  /* every earlier entry is unchanged, in the same order */
  assert.deepEqual(restored.history.slice(0, 2), historyBeforeRestore);
  assert.deepEqual(rev3.history, historyBeforeRestore);
  assert.throws(() => rules.applyRestoreRecord(rev3, 99), /not part of this prescription's history/);
});

test("14. nothing in the module can rewrite history or drop entries", () => {
  const exported = Object.keys(rules).sort();
  assert.deepEqual(exported.filter(name => /^(delete|remove|prune|trim|clear|overwrite)/i.test(name)), []);
  assert.equal(typeof rules.applyCorrectionRecord, "function");
  assert.equal(typeof rules.applyRestoreRecord, "function");
  assert.deepEqual(rules.historyOf({ history: null }), []);
  assert.deepEqual(rules.historyOf({}), []);
  assert.equal(rules.revisionOf({}), 1);
  assert.equal(rules.revisionOf({ revision: 7 }), 7);
  /* a snapshot never carries identity or history fields */
  const snapshot = rules.buildRevisionSnapshot(storedRecord(), { now: NOW });
  assert.deepEqual(Object.keys(snapshot).sort(), ["note", "revision", "savedAt", "savedBy", "values"]);
  assert.equal("id" in snapshot.values, false);
  assert.equal("history" in snapshot.values, false);
  assert.equal("customerId" in snapshot.values, false);
});

test("18. search and type filtering match the intended records", () => {
  const record = storedRecord();
  assert.equal(rules.prescriptionMatches(record, { query: "RX-00041" }), true);
  assert.equal(rules.prescriptionMatches(record, { query: "Nadia", customerName: "Nadia Al-Harbi" }), true);
  assert.equal(rules.prescriptionMatches(record, { query: "2026-11-28" }), true);
  assert.equal(rules.prescriptionMatches(record, { query: "progressive" }), false);
  assert.equal(rules.prescriptionMatches(record, { query: "", type: "single-vision" }), true);
  assert.equal(rules.prescriptionMatches(record, { query: "", type: "progressive" }), false);
  assert.equal(rules.prescriptionMatches(record, { query: "nothing-here" }), false);
});

test("formatting keeps signs, units and bases unambiguous", () => {
  assert.equal(rules.formatDioptre(1.25), "+1.25");
  assert.equal(rules.formatDioptre(-0.75), "-0.75");
  assert.equal(rules.formatDioptre(0), "0.00");
  assert.equal(rules.formatDioptre(null), "—");
  assert.equal(rules.formatAxis(180), "180°");
  assert.equal(rules.formatAxis(null), "—");
  assert.equal(rules.formatPd(31.5), "31.5");
  assert.equal(rules.formatPd(null), "—");
  assert.equal(rules.prescriptionSummary({ od: { sph: -2, cyl: -1, axis: 90 }, os: {} }), "OD -2.00 · -1.00 × 90° / OS —");
});

test("Arabic-Indic digits are accepted and normalised, never reinterpreted", () => {
  assert.equal(rules.parseDecimal("٢.٥٠").value, 2.5);
  assert.equal(rules.parseDecimal("۲.۲۵").value, 2.25);
  assert.equal(rules.parseAxis("٩٠").value, 90);
  const { record, valid } = rules.buildPrescription(payload({ od: { ...payload().od, sph: "-٢.٢٥" } }));
  assert.equal(valid, true);
  assert.equal(record.od.sph, -2.25);
});

test("advisory hints are typo checks only and never block a save", () => {
  const extreme = rules.buildPrescription(payload({
    date: "2015-01-01",
    od: { ...payload().od, sph: "-24.00", cyl: "-12.00", add: "6.00", prism: { horizontal: { magnitude: "12", base: "BI" }, vertical: { magnitude: "", base: "" } }, va: "CF 1m" },
    pd: { mode: "monocular", distance: { od: "50", os: "31.5" } }
  }));
  assert.equal(extreme.valid, true, "unusual values still save");
  const hints = rules.prescriptionHints(extreme.record, { now: new Date(NOW) });
  const keys = hints.map(hint => hint.key);
  for (const key of ["hintSphere", "hintCylinder", "hintAddition", "hintPrism", "hintPdMonocular", "hintDate", "hintVa"]) {
    assert.ok(keys.includes(key), `expected hint ${key}`);
  }
  const normal = rules.buildPrescription(payload());
  assert.deepEqual(rules.prescriptionHints(normal.record, { now: new Date(NOW) }), []);
});

test("a synonym payload is validated without rewriting entered values", () => {
  const input = payload({ od: { ...payload().od, sph: "+2.0", add: "+1.5" } });
  const { record } = rules.buildPrescription(input);
  assert.equal(record.od.sph, 2);
  assert.equal(record.od.add, 1.5);
  assert.equal(input.od.sph, "+2.0", "the caller's input object is untouched");
  const twoDecimals = rules.buildPrescription(payload({ od: { ...payload().od, sph: "+2.00" } }));
  assert.equal(twoDecimals.record.od.sph, 2);

  /* the canonical validator accepts a stored record without rewriting it */
  const stored = storedRecord();
  assert.deepEqual(rules.validatePrescription(stored), { valid: true, errors: {} });
  assert.deepEqual(rules.validatePrescription({ ...stored, od: { ...stored.od, axis: 200 } }).errors, { "od.axis": "axisRange" });
});

test("diff describes every changed field for the confirmation dialog", () => {
  const before = storedRecord();
  const after = rules.buildPrescription({
    ...payload(),
    od: { ...payload().od, sph: "-2.50" },
    pd: { mode: "binocular", distance: { binocular: "64" } }
  }).record;
  const changes = rules.prescriptionDiff(before, after);
  const paths = changes.map(change => change.path);
  assert.ok(paths.includes("od.sph"));
  assert.ok(paths.includes("pd.mode"));
  assert.ok(paths.includes("pd.distance.binocular"));
  assert.ok(paths.includes("pd.distance.od"));
  assert.equal(changes.find(change => change.path === "od.sph").before, -2.25);
  assert.equal(changes.find(change => change.path === "od.sph").after, -2.5);
  assert.deepEqual(rules.prescriptionDiff(before, rules.buildPrescription(payload()).record), []);
});

test("19. English and Arabic contain the same keys and the same prescription text", () => {
  const en = Object.keys(translations.en).sort();
  const ar = Object.keys(translations.ar).sort();
  assert.deepEqual(en, ar, "both languages must define exactly the same keys");

  const files = [
    path.join(ROOT, "index.html"),
    ...["app.js", "customers.js", "prescriptions.js", "database.js", "validators.js", "i18n.js"]
      .map(file => path.join(ROOT, "assets", "js", file))
  ];
  const used = new Set();
  const patterns = [
    /\bt\(\s*["'`]([A-Za-z0-9_]+)["'`]\s*\)/g,
    /\bfmt\(\s*["'`]([A-Za-z0-9_]+)["'`]/g,
    /data-i18n(?:-placeholder|-aria-label|-title)?="([A-Za-z0-9_]+)"/g
  ];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) used.add(match[1]);
    }
  }

  const dynamic = [
    ...Object.values({
      customerMissing: "rxErrorCustomer", customerArchived: "rxErrorCustomerArchived",
      dateRequired: "rxErrorDateRequired", dateInvalid: "rxErrorDateInvalid",
      expiryBeforeDate: "rxErrorExpiryBeforeDate", number: "rxErrorNumber", precision: "rxErrorPrecision",
      axisRange: "rxErrorAxisRange", axisRequired: "rxErrorAxisRequired",
      prismBaseRequired: "rxErrorPrismBaseRequired", prismBaseWithoutMagnitude: "rxErrorPrismBaseWithoutMagnitude",
      prismBaseDirection: "rxErrorPrismBaseDirection", pdPositive: "rxErrorPdPositive",
      notesTooLong: "rxErrorNotesTooLong", vaTooLong: "rxErrorVaTooLong",
      prescriberTooLong: "rxErrorPrescriberTooLong"
    }),
    "typeSingleVision", "typeBifocal", "typeProgressive", "typeReading", "typeOther", "typeUnspecified",
    "hintSphere", "hintCylinder", "hintAddition", "hintPrism", "hintPdMonocular", "hintPdBinocular", "hintDate", "hintVa",
    "revisionFromRestore", "revisionFromEdit", "eyeRightShort", "eyeLeftShort", "prescriptionViewBreadcrumb",
    "revisionHistoryBreadcrumb", "customerCount_zero", "customerCount_one", "customerCount_two",
    "customerCount_few", "customerCount_many", "customerCount_other",
    "prescriptionCount_zero", "prescriptionCount_one", "prescriptionCount_two",
    "prescriptionCount_few", "prescriptionCount_many", "prescriptionCount_other",
    "frameCount_zero", "frameCount_one", "frameCount_two", "frameCount_few", "frameCount_many", "frameCount_other",
    "shapeRound", "shapeRectangle", "shapeOval", "shapeSquare", "shapeCatEye", "shapeAviator",
    "shapeGeometric", "shapeOther", "fullRim", "semiRimless", "rimless"
  ];
  for (const key of dynamic) used.add(key);

  const missingEn = [...used].filter(key => !(key in translations.en)).sort();
  const missingAr = [...used].filter(key => !(key in translations.ar)).sort();
  assert.deepEqual(missingEn, [], `missing English keys: ${missingEn.join(", ")}`);
  assert.deepEqual(missingAr, [], `missing Arabic keys: ${missingAr.join(", ")}`);

  /* the prescription workflow is genuinely translated, not English-only */
  for (const key of ["prescriptionsTitle", "newPrescription", "sphere", "prismHorizontal", "restoreRevision", "rxErrorAxisRange", "revisionCurrent"]) {
    assert.notEqual(translations.ar[key], translations.en[key], `${key} is not translated`);
  }
  assert.equal(translations.ar.eyeRightShort, "OD", "eye abbreviations stay the standard Latin codes");
  assert.equal(translations.ar.baseBI.startsWith("BI"), true, "prism base letters stay Latin");
  assert.equal(/[٠-٩]/.test(translations.ar.rxErrorAxisRange) || /[\u0600-\u06FF]/.test(translations.ar.rxErrorAxisRange), true);
});

test("20. customer rules and behaviour are unchanged", () => {
  const customer = normalizeCustomer({ name: "  Nadia   Al-Harbi ", phone: "+966 55 123 4567", email: "Nadia@Example.com" });
  assert.equal(customer.name, "Nadia Al-Harbi");
  assert.equal(customer.email, "Nadia@example.com");
  assert.equal(validateCustomer(customer).valid, true);
  assert.equal(validateCustomer({ name: "", phone: "1" }).valid, false);
  const customers = [{ id: 1, phone: "+966 55 123 4567", name: "A" }];
  assert.equal(findPhoneDuplicate(customers, "966551234567").id, 1);
  assert.equal(findPhoneDuplicate(customers, "0551234567"), null);
});
