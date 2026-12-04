/* Optical Fit — Phase 3B prescription rules.
 * Pure functions only: no DOM, no database, no translations. prescriptions.js
 * imports them in the browser and the Phase 3B test scripts import them in Node,
 * so validation, precision, calculations and the append-only revision rules are
 * proven outside the UI as well.
 *
 * Approved sources: Phase 3 Rev 3 §3.1–§3.6, §10.2–§10.4 and Revision 9 §5.8
 * (server-authoritative history is not part of this phase; local history follows
 * the same append-only contract with an expectedRevision precondition). */

import { codePointLength, isValidIsoDate } from "./validators.js";

export const RX_PREFIX = "RX-";
export const NOTES_MAX = 1000;
export const PRESCRIBER_NAME_MAX = 80;
export const PRESCRIBER_QUALIFICATIONS_MAX = 80;
export const VA_MAX = 12;
export const CORRECTION_NOTE_MAX = 160;
export const AXIS_MIN = 0;
export const AXIS_MAX = 180;
export const VERSION = 1;

export const PRESCRIPTION_TYPES = [
  "single-vision", "bifocal", "progressive", "reading", "other", "unspecified"
];

export const PD_MODES = ["monocular", "binocular"];
export const HORIZONTAL_BASES = ["BI", "BO"];
export const VERTICAL_BASES = ["BU", "BD"];

/* Unusual-value hints — typo detection only, never clinical limits. Every value
   saves exactly as typed; these thresholds only raise an advisory note. */
export const HINT_THRESHOLDS = {
  sphere: 20,
  cylinder: 10,
  additionMin: 0,
  additionMax: 4,
  prism: 10,
  monocularPdMin: 20,
  monocularPdMax: 45,
  binocularPdMin: 40,
  binocularPdMax: 90,
  dateYears: 5
};

const DECIMAL_SHAPE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const AXIS_SHAPE = /^[+-]?\d+$/;
const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

export function normalizeDigits(value) {
  return String(value ?? "").replace(ARABIC_DIGITS, ch => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/* Two decimals, rounding a tie away from zero on both sides of zero, so -2.625
   becomes -2.63 exactly as +2.625 becomes +2.63. Math.round alone would round a
   negative tie towards zero and bias every half-hundredth value. */
export function round2(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return numeric;
  const sign = numeric < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(numeric) * 100)) / 100;
}

export function prescriptionReference(id) {
  const numeric = Number(id);
  if (!Number.isSafeInteger(numeric) || numeric < 0) return "";
  return `${RX_PREFIX}${String(numeric).padStart(5, "0")}`;
}

function decimalsIn(text) {
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * Parses one optional decimal value. Missing stays `null` (never zero), a
 * non-numeric entry is rejected, and more than two decimals is a precision
 * error instead of a silent rounding — the entered value is never altered
 * behind the user's back (§3.5 allows two decimals; anything else is refused
 * with a message so the operator decides).
 */
export function parseDecimal(raw) {
  const text = normalizeDigits(raw).trim();
  if (!text) return { ok: true, value: null };
  if (!DECIMAL_SHAPE.test(text)) return { ok: false, reason: "number" };
  if (decimalsIn(text) > 2) return { ok: false, reason: "precision" };
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false, reason: "number" };
  return { ok: true, value: round2(value) };
}

/** Axis is an integer 0–180: a coordinate bound on the axis scale, not a
    clinical judgement, so 180 is valid and 200 or 90.5 are not. */
export function parseAxis(raw) {
  const text = normalizeDigits(raw).trim();
  if (!text) return { ok: true, value: null };
  if (!AXIS_SHAPE.test(text)) return { ok: false, reason: "axisRange" };
  const value = Number(text);
  if (!Number.isInteger(value) || value < AXIS_MIN || value > AXIS_MAX) {
    return { ok: false, reason: "axisRange" };
  }
  return { ok: true, value };
}

export function emptyPrismComponent() {
  return { magnitude: null, base: null };
}

export function emptyEye() {
  return {
    sph: null,
    cyl: null,
    axis: null,
    add: null,
    prism: { horizontal: emptyPrismComponent(), vertical: emptyPrismComponent() },
    va: null
  };
}

export function emptyPd() {
  return {
    mode: "monocular",
    distance: { od: null, os: null, binocular: null },
    near: { od: null, os: null, binocular: null }
  };
}

function cleanText(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim();
}

function buildPrismComponent(raw, path, kind, errors) {
  const magnitude = parseDecimal(raw?.magnitude);
  let value = null;
  let magnitudeOk = magnitude.ok;
  if (magnitude.ok) value = magnitude.value;
  else errors[`${path}.magnitude`] = magnitude.reason;

  const allowed = kind === "horizontal" ? HORIZONTAL_BASES : VERTICAL_BASES;
  const baseText = normalizeDigits(raw?.base).trim().toUpperCase();
  let base = null;
  if (baseText) {
    if (!allowed.includes(baseText)) {
      errors[`${path}.base`] = "prismBaseDirection";
      magnitudeOk = false;
    } else {
      base = baseText;
    }
  }

  if (magnitudeOk && !errors[`${path}.base`]) {
    if (value !== null && !base) errors[`${path}.base`] = "prismBaseRequired";
    if (value === null && base) errors[`${path}.base`] = "prismBaseWithoutMagnitude";
  }
  /* A base never survives without its own magnitude: the two components are
     independent, so nothing is inferred or carried across. */
  if (value === null) base = null;

  return { magnitude: value, base };
}

function buildEye(raw, prefix, errors) {
  const eye = emptyEye();
  const path = field => `${prefix}.${field}`;

  const read = (value, field) => {
    const parsed = parseDecimal(value);
    if (!parsed.ok) { errors[path(field)] = parsed.reason; return null; }
    return parsed.value;
  };

  eye.sph = read(raw?.sph, "sph");
  eye.cyl = read(raw?.cyl, "cyl");
  eye.add = read(raw?.add, "add");

  const hasCylinder = eye.cyl !== null && eye.cyl !== 0;
  const axis = parseAxis(raw?.axis);
  if (!axis.ok) {
    errors[path("axis")] = axis.reason;
    eye.axis = null;
  } else if (hasCylinder) {
    if (axis.value === null) errors[path("axis")] = "axisRequired";
    eye.axis = axis.value;
  } else {
    /* axis is disabled and cleared when there is no cylinder (§10.3) */
    eye.axis = null;
  }

  eye.prism.horizontal = buildPrismComponent(raw?.prism?.horizontal, path("prism.horizontal"), "horizontal", errors);
  eye.prism.vertical = buildPrismComponent(raw?.prism?.vertical, path("prism.vertical"), "vertical", errors);

  const va = cleanText(raw?.va);
  if (codePointLength(va) > VA_MAX) errors[path("va")] = "vaTooLong";
  eye.va = va || null;

  return eye;
}

function buildPd(raw, errors) {
  const mode = PD_MODES.includes(raw?.mode) ? raw.mode : "monocular";

  const readCell = (value, path) => {
    const parsed = parseDecimal(value);
    if (!parsed.ok) { errors[path] = parsed.reason; return null; }
    if (parsed.value !== null && !(parsed.value > 0)) { errors[path] = "pdPositive"; return null; }
    return parsed.value;
  };

  const pd = {
    mode,
    distance: {
      od: readCell(raw?.distance?.od, "pd.distance.od"),
      os: readCell(raw?.distance?.os, "pd.distance.os"),
      binocular: readCell(raw?.distance?.binocular, "pd.distance.binocular")
    },
    near: {
      od: readCell(raw?.near?.od, "pd.near.od"),
      os: readCell(raw?.near?.os, "pd.near.os"),
      binocular: readCell(raw?.near?.binocular, "pd.near.binocular")
    }
  };

  /* Only the cells that belong to the chosen mode are kept; the others are
     cleared, and the form shows them disabled so nothing disappears unseen. */
  if (mode === "binocular") {
    pd.distance.od = null; pd.distance.os = null;
    pd.near.od = null; pd.near.os = null;
  } else {
    pd.distance.binocular = null;
    pd.near.binocular = null;
  }
  return pd;
}

export function cloneValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function historyOf(record) {
  return Array.isArray(record?.history) ? record.history : [];
}

export function revisionOf(record) {
  const revision = Number(record?.revision);
  return Number.isInteger(revision) && revision >= 1 ? revision : 1;
}

/** Builds the canonical stored shape from a form payload or a stored record.
    `errors` holds field paths and message-key suffixes, never translated text. */
export function buildPrescription(input = {}, { keepIdentity = true } = {}) {
  const errors = {};
  const customerId = Number(input?.customerId);

  const record = {
    customerId: Number.isInteger(customerId) && customerId > 0 ? customerId : null,
    date: cleanText(input?.date),
    expiresOn: cleanText(input?.expiresOn) || null,
    type: PRESCRIPTION_TYPES.includes(input?.type) ? input.type : "unspecified",
    prescriber: {
      name: cleanText(input?.prescriber?.name),
      qualifications: cleanText(input?.prescriber?.qualifications)
    },
    od: buildEye(input?.od, "od", errors),
    os: buildEye(input?.os, "os", errors),
    pd: buildPd(input?.pd, errors),
    notes: cleanText(input?.notes)
  };

  if (!record.customerId) errors.customerId = "customerMissing";

  if (!record.date) errors.date = "dateRequired";
  else if (!isValidIsoDate(record.date)) errors.date = "dateInvalid";

  if (record.expiresOn) {
    if (!isValidIsoDate(record.expiresOn)) errors.expiresOn = "dateInvalid";
    else if (isValidIsoDate(record.date) && record.expiresOn < record.date) {
      errors.expiresOn = "expiryBeforeDate";
    }
  }

  if (codePointLength(record.notes) > NOTES_MAX) errors.notes = "notesTooLong";
  if (codePointLength(record.prescriber.name) > PRESCRIBER_NAME_MAX) errors["prescriber.name"] = "prescriberTooLong";
  if (codePointLength(record.prescriber.qualifications) > PRESCRIBER_QUALIFICATIONS_MAX) {
    errors["prescriber.qualifications"] = "prescriberTooLong";
  }

  if (keepIdentity) {
    if (input?.id !== undefined && input?.id !== null) {
      record.id = input.id;
      record.reference = String(input.reference ?? "") || prescriptionReference(input.id);
      record.revision = revisionOf(input);
      record.history = cloneValue(historyOf(input));
      record.supersedes = input.supersedes ?? null;
      record.createdAt = input.createdAt ?? null;
      record.updatedAt = input.updatedAt ?? null;
    }
  }

  return { record, valid: Object.keys(errors).length === 0, errors };
}

/** Validates a canonical record (numbers or null) without rewriting it. */
export function validatePrescription(record) {
  const { valid, errors } = buildPrescription(record);
  return { valid, errors };
}

/** The editorial fields a revision snapshot carries — identity, history and
    timestamps are deliberately excluded so a snapshot can never fork them. */
export function prescriptionValues(record = {}) {
  const built = buildPrescription(record, { keepIdentity: false }).record;
  return {
    date: built.date,
    expiresOn: built.expiresOn,
    type: built.type,
    prescriber: cloneValue(built.prescriber),
    od: cloneValue(built.od),
    os: cloneValue(built.os),
    pd: cloneValue(built.pd),
    notes: built.notes
  };
}

/** Spherical equivalent: sphere + half the cylinder. `null` when no sphere is
    recorded — a missing value is never treated as a zero. */
export function sphericalEquivalent(eye = {}) {
  const raw = eye?.sph;
  if (raw === null || raw === undefined || raw === "") return null;
  const sph = Number(raw);
  if (!Number.isFinite(sph)) return null;
  const cylRaw = eye?.cyl;
  const cyl = cylRaw === null || cylRaw === undefined || cylRaw === "" ? 0 : Number(cylRaw);
  return round2(sph + (Number.isFinite(cyl) ? cyl : 0) / 2);
}

/**
 * Principal meridian powers for one eye. The power along the recorded axis is
 * the sphere; the power on the meridian 90° away is sphere + cylinder. Both are
 * returned so callers never have to guess which is which, and no value is
 * derived when the sphere is missing.
 */
export function principalMeridianPowers(eye = {}) {
  const raw = eye?.sph;
  if (raw === null || raw === undefined || raw === "") return null;
  const sph = Number(raw);
  if (!Number.isFinite(sph)) return null;
  const cylRaw = eye?.cyl;
  const cyl = cylRaw === null || cylRaw === undefined || cylRaw === ""
    ? 0
    : (Number.isFinite(Number(cylRaw)) ? Number(cylRaw) : 0);
  const axisRaw = eye?.axis;
  const axis = axisRaw === null || axisRaw === undefined || axisRaw === "" ? null : Number(axisRaw);
  return {
    axis: Number.isInteger(axis) ? axis : null,
    atAxis: round2(sph),
    perpendicular: round2(sph + cyl)
  };
}

export function formatDioptre(value) {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  const fixed = Math.abs(numeric).toFixed(2);
  if (numeric > 0) return `+${fixed}`;
  if (numeric < 0) return `-${fixed}`;
  return fixed;
}

export function formatAxis(value) {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return `${numeric}°`;
}

export function formatPrism(component) {
  if (!component || component.magnitude === null || component.magnitude === undefined) return "—";
  const numeric = Number(component.magnitude);
  if (!Number.isFinite(numeric)) return "—";
  return `${numeric.toFixed(2)}Δ ${component.base ?? ""}`.trim();
}

export function formatPd(value) {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return String(Number(numeric.toFixed(2)));
}

export function eyeSummary(eye = {}) {
  if (!eye || typeof eye !== "object") return "—";
  const parts = [];
  if (eye.sph !== null && eye.sph !== undefined) {
    parts.push(formatDioptre(eye.sph));
    if (eye.cyl !== null && eye.cyl !== undefined && Number(eye.cyl) !== 0) {
      parts.push(`${formatDioptre(eye.cyl)} × ${formatAxis(eye.axis)}`);
    }
  }
  if (eye.add !== null && eye.add !== undefined) parts.push(`ADD ${formatDioptre(eye.add)}`);
  if (eye.prism?.horizontal?.magnitude !== null && eye.prism?.horizontal?.magnitude !== undefined) {
    parts.push(formatPrism(eye.prism.horizontal));
  }
  if (eye.prism?.vertical?.magnitude !== null && eye.prism?.vertical?.magnitude !== undefined) {
    parts.push(formatPrism(eye.prism.vertical));
  }
  return parts.length ? parts.join(" · ") : "—";
}

export function prescriptionSummary(record = {}) {
  const od = eyeSummary(record.od);
  const os = eyeSummary(record.os);
  if (od === "—" && os === "—") return "—";
  return `OD ${od} / OS ${os}`;
}

/* Advisory, typo-detection hints. Never a clinical judgement and never a block. */
export function prescriptionHints(record = {}, { now = new Date() } = {}) {
  const hints = [];
  const add = (path, key, params = {}) => hints.push({ path, key, params });

  const checkEye = (eye, prefix) => {
    if (!eye) return;
    if (Number.isFinite(eye.sph) && Math.abs(eye.sph) > HINT_THRESHOLDS.sphere) {
      add(`${prefix}.sph`, "hintSphere", { value: formatDioptre(eye.sph) });
    }
    if (Number.isFinite(eye.cyl) && Math.abs(eye.cyl) > HINT_THRESHOLDS.cylinder) {
      add(`${prefix}.cyl`, "hintCylinder", { value: formatDioptre(eye.cyl) });
    }
    if (Number.isFinite(eye.add) && (eye.add < HINT_THRESHOLDS.additionMin || eye.add > HINT_THRESHOLDS.additionMax)) {
      add(`${prefix}.add`, "hintAddition", { value: formatDioptre(eye.add) });
    }
    ["horizontal", "vertical"].forEach(kind => {
      const magnitude = eye.prism?.[kind]?.magnitude;
      if (Number.isFinite(magnitude) && Math.abs(magnitude) > HINT_THRESHOLDS.prism) {
        add(`${prefix}.prism.${kind}.magnitude`, "hintPrism", { value: formatPrism(eye.prism[kind]) });
      }
    });
  };

  checkEye(record.od, "od");
  checkEye(record.os, "os");

  const pd = record.pd;
  if (pd?.mode === "binocular") {
    ["distance", "near"].forEach(kind => {
      const value = pd[kind]?.binocular;
      if (Number.isFinite(value) && (value < HINT_THRESHOLDS.binocularPdMin || value > HINT_THRESHOLDS.binocularPdMax)) {
        add(`pd.${kind}.binocular`, "hintPdBinocular", { value: formatPd(value) });
      }
    });
  } else if (pd?.mode === "monocular") {
    ["distance", "near"].forEach(kind => {
      ["od", "os"].forEach(cell => {
        const value = pd[kind]?.[cell];
        if (Number.isFinite(value) && (value < HINT_THRESHOLDS.monocularPdMin || value > HINT_THRESHOLDS.monocularPdMax)) {
          add(`pd.${kind}.${cell}`, "hintPdMonocular", { value: formatPd(value) });
        }
      });
    });
  }

  if (record.date && isValidIsoDate(record.date)) {
    const limit = new Date(now.getTime());
    limit.setFullYear(limit.getFullYear() - HINT_THRESHOLDS.dateYears);
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (record.date > todayIso || record.date < limit.toISOString().slice(0, 10)) {
      add("date", "hintDate");
    }
  }

  const vaPattern = /^(\d+(\.\d+)?\/\d+(\.\d+)?|\d+\.\d+|\d+\/\d+)$/;
  ["od", "os"].forEach(prefix => {
    const va = record[prefix]?.va;
    if (va && !vaPattern.test(String(va).trim())) add(`${prefix}.va`, "hintVa");
  });

  return hints;
}

/** Append-only snapshot. `savedAt` is when those values became current, so a
    revision's history entry matches the moment it was written. */
export function buildRevisionSnapshot(record, { savedBy = "edit", note = "", now = new Date().toISOString() } = {}) {
  return {
    revision: revisionOf(record),
    savedAt: record?.updatedAt || record?.createdAt || now,
    savedBy: savedBy === "restore" ? "restore" : "edit",
    note: String(note ?? "").slice(0, CORRECTION_NOTE_MAX),
    values: prescriptionValues(record)
  };
}

/** Correction: snapshot the current values, then apply the new ones. */
export function applyCorrectionRecord(record, values, { note = "", now = new Date().toISOString() } = {}) {
  const snapshot = buildRevisionSnapshot(record, { savedBy: "edit", note, now });
  const next = {
    ...cloneValue(record),
    ...cloneValue(values),
    revision: revisionOf(record) + 1,
    history: [...historyOf(record), snapshot],
    updatedAt: now
  };
  return next;
}

/** Restore: the chosen revision's values become a new revision. The historical
    entry itself is never removed or rewritten. */
export function applyRestoreRecord(record, targetRevision, { now = new Date().toISOString() } = {}) {
  const entry = historyOf(record).find(item => Number(item?.revision) === Number(targetRevision));
  if (!entry) throw new Error("That revision is not part of this prescription's history.");
  const snapshot = buildRevisionSnapshot(record, {
    savedBy: "restore",
    note: `restored revision ${entry.revision}`,
    now
  });
  return {
    ...cloneValue(record),
    ...cloneValue(entry.values),
    revision: revisionOf(record) + 1,
    history: [...historyOf(record), snapshot],
    updatedAt: now
  };
}

/** Field-by-field difference used by the correction confirmation dialog. */
export function prescriptionDiff(before, after) {
  const a = prescriptionValues(before ?? {});
  const b = prescriptionValues(after ?? {});
  const changes = [];
  const compare = (path, from, to) => {
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) changes.push({ path, before: from ?? null, after: to ?? null });
  };

  ["date", "expiresOn", "type"].forEach(field => compare(field, a[field], b[field]));
  compare("prescriber.name", a.prescriber?.name, b.prescriber?.name);
  compare("prescriber.qualifications", a.prescriber?.qualifications, b.prescriber?.qualifications);
  compare("pd.mode", a.pd?.mode, b.pd?.mode);
  ["od", "os"].forEach(side => {
    ["sph", "cyl", "axis", "add", "va"].forEach(field => compare(`${side}.${field}`, a[side]?.[field], b[side]?.[field]));
    ["horizontal", "vertical"].forEach(kind => {
      compare(`${side}.prism.${kind}.magnitude`, a[side]?.prism?.[kind]?.magnitude, b[side]?.prism?.[kind]?.magnitude);
      compare(`${side}.prism.${kind}.base`, a[side]?.prism?.[kind]?.base, b[side]?.prism?.[kind]?.base);
    });
  });
  ["distance", "near"].forEach(kind => {
    ["od", "os", "binocular"].forEach(cell => {
      compare(`pd.${kind}.${cell}`, a.pd?.[kind]?.[cell], b.pd?.[kind]?.[cell]);
    });
  });
  compare("notes", a.notes, b.notes);
  return changes;
}

/** Per-customer count and latest prescription date (the customer list/profile
    columns). Records with no usable customer id are ignored. */
export function prescriptionStatsByCustomer(records) {
  const stats = new Map();
  for (const record of records || []) {
    if (!record || typeof record !== "object") continue;
    const customerId = Number(record.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) continue;
    const entry = stats.get(customerId) || { count: 0, last: "" };
    entry.count += 1;
    const date = String(record.date ?? "");
    if (date > entry.last) entry.last = date;
    stats.set(customerId, entry);
  }
  return stats;
}

export function latestPrescription(records) {
  let latest = null;
  for (const record of records || []) {
    if (!record) continue;
    if (!latest) { latest = record; continue; }
    if (String(record.date ?? "") > String(latest.date ?? "")) latest = record;
  }
  return latest;
}

/** Why a customer cannot receive a new prescription, or null when it can. */
export function prescriptionCustomerIssue(customers, customerId) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) return "missing";
  const customer = (customers || []).find(item => Number(item?.id) === id);
  if (!customer) return "missing";
  if (customer.archivedAt) return "archived";
  return null;
}

export function prescriptionsForCustomer(records, customerId) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) return [];
  return (records || []).filter(record => Number(record?.customerId) === id);
}

/** Newest prescription date first, reference as a stable tie-break. */
export function comparePrescriptions(a, b) {
  const byDate = String(b?.date ?? "").localeCompare(String(a?.date ?? ""));
  if (byDate !== 0) return byDate;
  return String(b?.reference ?? "").localeCompare(String(a?.reference ?? ""));
}

export function prescriptionMatches(record, { query = "", type = "", customerName = "" } = {}) {
  if (type && record?.type !== type) return false;
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    record?.reference,
    record?.date,
    record?.type,
    record?.prescriber?.name,
    customerName,
    record?.notes
  ].join(" ").toLowerCase();
  return haystack.includes(needle);
}
