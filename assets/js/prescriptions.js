/* Optical Fit — Phase 3B prescription module.
 * Owns the prescription cache, list, form, detail and revision history. Every
 * write goes through addRecord (create) or reviseRecord (correct/restore), so a
 * prescription is only ever appended to: no path in this module rewrites or
 * removes a historical revision. */

import { addRecord, getAllRecords, getRecord, putRecord, reviseRecord, RevisionConflict } from "./database.js";
import {
  applyCorrectionRecord,
  applyRestoreRecord,
  buildPrescription,
  cloneValue,
  comparePrescriptions,
  CORRECTION_NOTE_MAX,
  formatAxis,
  formatDioptre,
  formatPd,
  formatPrism,
  historyOf,
  NOTES_MAX,
  prescriptionCustomerIssue,
  prescriptionDiff,
  prescriptionHints,
  prescriptionMatches,
  prescriptionReference,
  prescriptionStatsByCustomer,
  prescriptionSummary,
  prescriptionValues,
  principalMeridianPowers,
  revisionOf,
  sphericalEquivalent
} from "./prescription-rules.js";

let deps = null;
let cachedPrescriptions = [];
let cachedCustomers = [];
let loaded = false;
let profileCustomerId = null;
let viewId = null;
let historyState = { id: null, expectedRevision: null };
let formState = null;
let formBaseline = null;

const $ = selector => document.querySelector(selector);
const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
const setHidden = (selector, hidden) => { const el = $(selector); if (el) el.hidden = hidden; };
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const t = key => deps.t(key);
const fmt = (key, params = {}) => deps.fmt(key, params);
const language = () => (deps && typeof deps.getLanguage === "function" ? deps.getLanguage() : "en");
const debounce = (fn, wait = 150) => { let timer = null; return (...args) => { window.clearTimeout(timer); timer = window.setTimeout(() => fn(...args), wait); }; };

const ERROR_KEYS = {
  customerMissing: "rxErrorCustomer",
  customerArchived: "rxErrorCustomerArchived",
  dateRequired: "rxErrorDateRequired",
  dateInvalid: "rxErrorDateInvalid",
  expiryBeforeDate: "rxErrorExpiryBeforeDate",
  number: "rxErrorNumber",
  precision: "rxErrorPrecision",
  axisRange: "rxErrorAxisRange",
  axisRequired: "rxErrorAxisRequired",
  prismBaseRequired: "rxErrorPrismBaseRequired",
  prismBaseWithoutMagnitude: "rxErrorPrismBaseWithoutMagnitude",
  prismBaseDirection: "rxErrorPrismBaseDirection",
  pdPositive: "rxErrorPdPositive",
  notesTooLong: "rxErrorNotesTooLong",
  vaTooLong: "rxErrorVaTooLong",
  prescriberTooLong: "rxErrorPrescriberTooLong"
};

const EYE_LABELS = { od: "eyeRightShort", os: "eyeLeftShort" };
const EYE_FIELDS = { sph: "sphere", cyl: "cylinder", axis: "axis", add: "addition", va: "visualAcuity" };
const PD_CELLS = { od: "pdRight", os: "pdLeft", binocular: "pdBinocular" };
const PD_KINDS = { distance: "pdDistance", near: "pdNear" };

const TYPE_KEYS = {
  "single-vision": "typeSingleVision",
  bifocal: "typeBifocal",
  progressive: "typeProgressive",
  reading: "typeReading",
  other: "typeOther",
  unspecified: "typeUnspecified"
};

export function initPrescriptions(dependencies) {
  deps = dependencies;
  bindEvents();
}

export function prescriptionPageTitleKey() {
  if (formState && formState.mode === "correct") return "correctPrescriptionTitle";
  if (formState && formState.mode === "duplicate") return "newPrescriptionTitle";
  return "newPrescriptionTitle";
}

export function prescriptionFormIsDirty() {
  const form = $("#prescriptionForm");
  if (!form || formBaseline === null) return false;
  return snapshotForm(form) !== formBaseline;
}

export function resetPrescriptionFormBaseline() {
  formBaseline = null;
  formState = null;
}

async function loadPrescriptions(force = false) {
  if (loaded && !force) return cachedPrescriptions;
  const [prescriptions, customers] = await Promise.all([
    getAllRecords("prescriptions"),
    getAllRecords("customers")
  ]);
  cachedPrescriptions = (prescriptions || [])
    .filter(record => record && typeof record === "object")
    .sort(comparePrescriptions);
  cachedCustomers = customers || [];
  loaded = true;
  return cachedPrescriptions;
}

function invalidate() {
  loaded = false;
}

function customerById(id) {
  return cachedCustomers.find(customer => Number(customer.id) === Number(id)) || null;
}

function customerLabel(customer) {
  if (!customer) return "";
  return `${customer.name} · ${customer.reference}`;
}

function recordById(id) {
  return cachedPrescriptions.find(record => Number(record.id) === Number(id)) || null;
}

function typeLabel(type) {
  return t(TYPE_KEYS[type] || "typeUnspecified");
}

function formatDate(value) {
  const raw = String(value ?? "");
  if (!raw) return "—";
  const date = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(language() === "ar" ? "ar-EG" : "en", {
    day: "numeric", month: "short", year: "numeric"
  }).format(date);
}

function formatDateTime(value) {
  const raw = String(value ?? "");
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(language() === "ar" ? "ar-EG" : "en", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
  }).format(date);
}

function countParts(count) {
  let category = "other";
  try { category = new Intl.PluralRules(language()).select(count); }
  catch (error) { category = count === 1 ? "one" : "other"; }
  const key = `prescriptionCount_${category}`;
  const label = t(key);
  const bare = language() === "ar" && ["zero", "one", "two"].includes(category);
  return { count, label, showCount: !bare };
}

function countText(count) {
  const parts = countParts(count);
  return parts.showCount ? `${parts.count} ${parts.label}` : parts.label;
}

/* ------------------------------------------------------------------ list */

export async function renderPrescriptions() {
  const body = $("#prescriptionsTableBody");
  if (!body || !deps) return;

  if (!loaded) body.innerHTML = `<tr><td colspan="7" class="table-loading">${escapeHtml(t("loadingRecords"))}</td></tr>`;
  try { await loadPrescriptions(); }
  catch (error) { console.error(error); deps.toast(t("dbUnavailable")); return; }

  const query = String($("#prescriptionSearch")?.value || "").trim();
  const type = $("#prescriptionTypeFilter")?.value || "";
  const sort = $("#prescriptionSort")?.value || "newest";

  let rows = cachedPrescriptions.filter(record => prescriptionMatches(record, {
    query, type, customerName: customerById(record.customerId)?.name || ""
  }));

  if (sort === "oldest") rows = rows.slice().sort((a, b) => comparePrescriptions(b, a));
  else if (sort === "reference") rows = rows.slice().sort((a, b) => String(a.reference).localeCompare(String(b.reference)));
  else rows = rows.slice().sort(comparePrescriptions);

  const results = $("#prescriptionResults");
  if (results) {
    const parts = countParts(rows.length);
    results.innerHTML = parts.showCount
      ? `<bdi>${parts.count}</bdi> ${escapeHtml(parts.label)}`
      : escapeHtml(parts.label);
  }

  const isEmpty = rows.length === 0;
  $("#prescriptionsTableWrap")?.classList.toggle("is-empty", isEmpty);
  setHidden("#emptyPrescriptions", !isEmpty);
  if (isEmpty) {
    if (!cachedPrescriptions.length) {
      setText("#emptyPrescriptionsTitle", t("noPrescriptions"));
      setText("#emptyPrescriptionsText", t("noPrescriptionsSub"));
    } else {
      setText("#emptyPrescriptionsTitle", t("noPrescriptionResults"));
      setText("#emptyPrescriptionsText", t("noPrescriptionResultsSub"));
    }
  }

  body.innerHTML = rows.map(record => {
    const customer = customerById(record.customerId);
    const revision = revisionOf(record);
    return `<tr>
      <td><span class="frame-code">${escapeHtml(record.reference || prescriptionReference(record.id))}</span></td>
      <td>${customer ? `${escapeHtml(customer.name)}<span class="sub-cell">${escapeHtml(customer.reference)}</span>` : `<span class="unlinked-tag">${escapeHtml(t("unlinkedPrescription"))}</span>`}</td>
      <td><span dir="ltr">${escapeHtml(formatDate(record.date))}</span></td>
      <td>${escapeHtml(typeLabel(record.type))}</td>
      <td><span class="revision-chip" dir="ltr">${revision}</span></td>
      <td class="rx-summary" dir="ltr">${escapeHtml(prescriptionSummary(record))}</td>
      <td><div class="table-actions">
        <button type="button" data-action="open" data-id="${record.id}">${escapeHtml(t("openPrescription"))}</button>
      </div></td>
    </tr>`;
  }).join("");
}

/* --------------------------------------------------- customer profile block */

export function renderCustomerPrescriptionSection(customerId) {
  profileCustomerId = Number(customerId);
  const body = $("#customerPrescriptionsBody");
  if (!body || !deps) return;

  if (!loaded) {
    body.innerHTML = `<tr><td colspan="5" class="table-loading">${escapeHtml(t("loadingRecords"))}</td></tr>`;
    loadPrescriptions().then(() => renderCustomerPrescriptionSection(customerId)).catch(error => console.error(error));
    return;
  }

  const customer = customerById(customerId);
  const records = cachedPrescriptions
    .filter(record => Number(record.customerId) === Number(customerId))
    .sort(comparePrescriptions);

  if (customer) {
    const stats = prescriptionStatsByCustomer(records).get(Number(customerId)) || { count: 0, last: "" };
    setText("#customerPrescriptionsCount", countText(stats.count));
    setHidden("#customerPrescriptionsSummary", stats.count === 0);
    setText("#customerPrescriptionsLatest", stats.last
      ? fmt("latestPrescriptionOn", { date: formatDate(stats.last) })
      : t("noPrescriptionsYet"));
  }

  const isArchived = Boolean(customer?.archivedAt);
  setHidden("#newPrescriptionFromProfile", isArchived || !customer);
  setHidden("#customerArchivedPrescriptionNote", !isArchived);

  const isEmpty = records.length === 0;
  $("#customerPrescriptionsWrap")?.classList.toggle("is-empty", isEmpty);
  setHidden("#emptyCustomerPrescriptions", !isEmpty);

  body.innerHTML = records.map(record => {
    const revision = revisionOf(record);
    return `<tr>
      <td><span class="frame-code">${escapeHtml(record.reference || prescriptionReference(record.id))}</span></td>
      <td><span dir="ltr">${escapeHtml(formatDate(record.date))}</span></td>
      <td>${escapeHtml(typeLabel(record.type))}${revision > 1 ? ` <span class="revision-chip" dir="ltr">${revision}</span>` : ""}</td>
      <td class="rx-summary" dir="ltr">${escapeHtml(prescriptionSummary(record))}</td>
      <td><div class="table-actions">
        <button type="button" data-action="open" data-id="${record.id}">${escapeHtml(t("openPrescription"))}</button>
      </div></td>
    </tr>`;
  }).join("");
}

/* ----------------------------------------------------------------- detail */

export async function openPrescription(id) {
  try { await loadPrescriptions(); }
  catch (error) { console.error(error); deps.toast(t("dbUnavailable")); return; }
  const record = recordById(id);
  if (!record) { deps.toast(t("prescriptionMissing")); deps.showPage("prescriptions"); return; }
  viewId = Number(id);
  renderPrescriptionDetail();
  deps.showPage("prescription-view");
}

export function renderPrescriptionDetail() {
  if (!deps) return;
  const record = recordById(viewId);
  if (!record) return;
  const customer = customerById(record.customerId);
  const revision = revisionOf(record);
  const history = historyOf(record);

  setText("#prescriptionViewHeading", record.reference || prescriptionReference(record.id));
  setText("#prescriptionViewCustomer", customer ? customerLabel(customer) : t("unlinkedPrescription"));
  setText("#prescriptionViewDate", formatDate(record.date));
  setText("#prescriptionViewType", typeLabel(record.type));
  setText("#prescriptionViewRevision", revision === 1
    ? t("revisionCurrent")
    : fmt("revisionLabel", { revision }));
  setHidden("#prescriptionViewRevisionChip", revision === 1);

  const expired = record.expiresOn ? (record.expiresOn < new Date().toISOString().slice(0, 10)) : false;
  setText("#prescriptionViewExpiry", record.expiresOn
    ? `${t("expiryLabel")}: ${formatDate(record.expiresOn)}${expired ? ` · ${t("prescriptionExpired")}` : ""}`
    : `${t("expiryLabel")}: ${t("notRecorded")}`);
  const expiry = $("#prescriptionViewExpiry");
  if (expiry) expiry.classList.toggle("is-expired", expired);

  $("#prescriptionEyesBlock").innerHTML = valuesTableHtml(record);
  $("#prescriptionPdBlock").innerHTML = pdHtml(record.pd);
  $("#prescriptionPrescriberBlock").innerHTML = prescriberHtml(record.prescriber);
  $("#prescriptionNotesBlock").textContent = record.notes || "—";
  $("#prescriptionDerivedBlock").innerHTML = derivedHtml(record);

  setText("#prescriptionViewHistoryCount", history.length
    ? fmt("revisionHistoryCount", { count: history.length + 1 })
    : t("noRevisionHistory"));

  setHidden("#viewRevisionHistory", history.length === 0);
  setHidden("#correctPrescription", !customer);
}

function valuesTableHtml(values) {
  const eyes = ["od", "os"];
  const head = `<tr>
    <th scope="col">${escapeHtml(t("eyeColumn"))}</th>
    <th scope="col">${escapeHtml(t("sphere"))}</th>
    <th scope="col">${escapeHtml(t("cylinder"))}</th>
    <th scope="col">${escapeHtml(t("axis"))}</th>
    <th scope="col">${escapeHtml(t("addition"))}</th>
    <th scope="col">${escapeHtml(t("prismHorizontalShort"))}</th>
    <th scope="col">${escapeHtml(t("prismVerticalShort"))}</th>
    <th scope="col">${escapeHtml(t("visualAcuityShort"))}</th>
  </tr>`;
  const rows = eyes.map(side => {
    const eye = values?.[side] || {};
    const eyeName = `${t(EYE_LABELS[side])} — ${t(side === "od" ? "eyeRight" : "eyeLeft")}`;
    return `<tr>
      <th scope="row">${escapeHtml(eyeName)}</th>
      <td dir="ltr"><bdi>${escapeHtml(formatDioptre(eye.sph))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(formatDioptre(eye.cyl))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(formatAxis(eye.axis))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(formatDioptre(eye.add))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(formatPrism(eye.prism?.horizontal))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(formatPrism(eye.prism?.vertical))}</bdi></td>
      <td dir="ltr"><bdi>${escapeHtml(eye.va || "—")}</bdi></td>
    </tr>`;
  }).join("");
  return `<div class="table-wrap rx-table-wrap">
    <table class="data-table rx-values">
      <thead>${head}</thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <p class="rx-legend">${escapeHtml(t("prismLegend"))}</p>`;
}

function pdHtml(pd) {
  const mode = pd?.mode === "binocular" ? "binocular" : "monocular";
  const cell = (kind, name) => {
    const value = pd?.[kind]?.[name];
    if (value === null || value === undefined) return "—";
    return formatPd(value);
  };
  const rows = ["distance", "near"].map(kind => {
    if (mode === "binocular") {
      return `<tr>
        <th scope="row">${escapeHtml(t(PD_KINDS[kind]))}</th>
        <td dir="ltr"><bdi>${escapeHtml(cell(kind, "binocular"))}</bdi> ${escapeHtml(t("unitMm"))}</td>
      </tr>`;
    }
    return `<tr>
      <th scope="row">${escapeHtml(t(PD_KINDS[kind]))}</th>
      <td dir="ltr"><bdi>${escapeHtml(cell(kind, "od"))}</bdi> ${escapeHtml(t("unitMm"))}</td>
      <td dir="ltr"><bdi>${escapeHtml(cell(kind, "os"))}</bdi> ${escapeHtml(t("unitMm"))}</td>
    </tr>`;
  }).join("");
  const head = mode === "binocular"
    ? `<tr><th scope="col">${escapeHtml(t("pdTypeColumn"))}</th><th scope="col">${escapeHtml(t("pdBinocular"))}</th></tr>`
    : `<tr><th scope="col">${escapeHtml(t("pdTypeColumn"))}</th><th scope="col">${escapeHtml(t("pdRight"))}</th><th scope="col">${escapeHtml(t("pdLeft"))}</th></tr>`;
  return `<div class="table-wrap rx-table-wrap">
    <table class="data-table rx-values">
      <thead>${head}</thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <p class="rx-legend">${escapeHtml(t(mode === "binocular" ? "pdModeBinocular" : "pdModeMonocular"))}</p>`;
}

function prescriberHtml(prescriber) {
  const lines = [
    prescriber?.name || "—",
    prescriber?.qualifications || ""
  ].filter(Boolean);
  return `<p class="profile-text">${escapeHtml(lines.join("\n"))}</p>`;
}

function derivedHtml(record) {
  const sides = ["od", "os"];
  const items = sides.map(side => {
    const eye = record[side];
    const meridians = principalMeridianPowers(eye);
    const equivalent = sphericalEquivalent(eye);
    if (!meridians) return "";
    const axisText = meridians.axis === null ? "" : ` ${formatAxis(meridians.axis)}`;
    return `<li>
      <strong>${escapeHtml(t(EYE_LABELS[side]))}</strong>
      <span dir="ltr"><bdi>${escapeHtml(t("principalMeridianAtAxis"))}${escapeHtml(axisText)}: ${escapeHtml(formatDioptre(meridians.atAxis))}</bdi></span>
      <span dir="ltr"><bdi>${escapeHtml(t("principalMeridianPerpendicular"))}: ${escapeHtml(formatDioptre(meridians.perpendicular))}</bdi></span>
      <span dir="ltr"><bdi>${escapeHtml(t("sphericalEquivalent"))}: ${escapeHtml(equivalent === null ? "—" : formatDioptre(equivalent))}</bdi></span>
    </li>`;
  }).filter(Boolean);
  if (!items.length) return `<p class="profile-text">${escapeHtml(t("derivedUnavailable"))}</p>`;
  return `<ul class="derived-list">${items.join("")}</ul>
    <p class="rx-legend">${escapeHtml(t("derivedNote"))}</p>`;
}

/* ---------------------------------------------------------------- history */

export function openPrescriptionHistory(id) {
  const record = recordById(id);
  if (!record) { deps.toast(t("prescriptionMissing")); return; }
  historyState = { id: Number(id), expectedRevision: revisionOf(record) };
  renderPrescriptionHistory();
  deps.showPage("prescription-history");
}

export function renderPrescriptionHistory() {
  if (!deps) return;
  const record = recordById(historyState.id);
  const list = $("#prescriptionHistoryList");
  if (!record || !list) return;

  setText("#prescriptionHistoryHeading", fmt("revisionHistoryHeading", { reference: record.reference }));
  setText("#prescriptionHistorySub", t("revisionHistorySub"));

  const current = `<article class="panel revision-panel is-current">
    <div class="revision-head">
      <div>
        <strong>${escapeHtml(fmt("revisionLabel", { revision: revisionOf(record) }))}</strong>
        <span class="revision-chip">${escapeHtml(t("revisionCurrent"))}</span>
      </div>
      <span class="revision-time">${escapeHtml(formatDateTime(record.updatedAt || record.createdAt))}</span>
    </div>
    ${valuesTableHtml(record)}
    ${pdHtml(record.pd)}
  </article>`;

  const history = historyOf(record).slice().reverse().map(entry => `<article class="panel revision-panel">
    <div class="revision-head">
      <div>
        <strong>${escapeHtml(fmt("revisionLabel", { revision: entry.revision }))}</strong>
        <span class="revision-tag">${escapeHtml(t(entry.savedBy === "restore" ? "revisionFromRestore" : "revisionFromEdit"))}</span>
      </div>
      <span class="revision-time">${escapeHtml(formatDateTime(entry.savedAt))}</span>
    </div>
    ${entry.note ? `<p class="revision-note">${escapeHtml(entry.note)}</p>` : ""}
    ${valuesTableHtml(entry.values)}
    ${pdHtml(entry.values?.pd)}
    <div class="module-actions revision-actions">
      <button class="secondary-button" type="button" data-action="restore" data-revision="${entry.revision}">${escapeHtml(t("restoreRevision"))}</button>
    </div>
  </article>`).join("");

  list.innerHTML = current + history;
}

async function restoreRevision(revision) {
  const record = recordById(historyState.id);
  if (!record) { deps.toast(t("prescriptionMissing")); return; }
  const entry = historyOf(record).find(item => Number(item.revision) === Number(revision));
  if (!entry) { deps.toast(t("prescriptionMissing")); return; }

  const details = [
    `${t("revisionSavedAt")}: ${formatDateTime(entry.savedAt)}`,
    `${t("prescriptionDateLabel")}: ${formatDate(entry.values?.date)}`
  ];
  const confirmed = await deps.openDialog({
    title: t("restoreRevisionTitle"),
    message: fmt("restoreRevisionMessage", {
      from: revision,
      to: revisionOf(record) + 1
    }),
    details,
    confirmText: t("restoreRevision"),
    cancelText: t("cancel")
  });
  if (!confirmed) return;

  try {
    const next = await reviseRecord("prescriptions", record.id, historyState.expectedRevision, stored =>
      applyRestoreRecord(stored, revision, { now: new Date().toISOString() }));
    invalidate();
    await loadPrescriptions(true);
    deps.refreshCounts();
    deps.toast(fmt("prescriptionRestored", { revision: revisionOf(next) }));
    historyState = { id: record.id, expectedRevision: revisionOf(next) };
    viewId = record.id;
    renderPrescriptionDetail();
    deps.showPage("prescription-view");
  } catch (error) {
    handleWriteError(error, record.id);
  }
}

/* ------------------------------------------------------------------- form */

function field(form, path) {
  return form?.querySelector(`[data-field="${path}"]`) || null;
}

function readEye(form, side) {
  const value = path => String(field(form, `${side}.${path}`)?.value ?? "");
  return {
    sph: value("sph"),
    cyl: value("cyl"),
    axis: value("axis"),
    add: value("add"),
    prism: {
      horizontal: { magnitude: value("prism.horizontal.magnitude"), base: value("prism.horizontal.base") },
      vertical: { magnitude: value("prism.vertical.magnitude"), base: value("prism.vertical.base") }
    },
    va: value("va")
  };
}

function readForm(form) {
  const value = path => String(field(form, path)?.value ?? "");
  return {
    customerId: formState?.lockCustomer ? formState.customerId : value("customerId"),
    date: value("date"),
    expiresOn: value("expiresOn"),
    type: value("type"),
    prescriber: { name: value("prescriber.name"), qualifications: value("prescriber.qualifications") },
    od: readEye(form, "od"),
    os: readEye(form, "os"),
    pd: {
      mode: value("pd.mode"),
      distance: { od: value("pd.distance.od"), os: value("pd.distance.os"), binocular: value("pd.distance.binocular") },
      near: { od: value("pd.near.od"), os: value("pd.near.os"), binocular: value("pd.near.binocular") }
    },
    notes: value("notes")
  };
}

export async function openPrescriptionForm({ customerId = null, id = null, lockCustomer = false } = {}) {
  const form = $("#prescriptionForm");
  if (!form || !deps) return;
  try { await loadPrescriptions(true); }
  catch (error) { console.error(error); deps.toast(t("dbUnavailable")); return; }

  const source = id ? recordById(id) : null;
  const targetCustomerId = customerId ?? source?.customerId ?? null;
  const customer = customerById(targetCustomerId);

  if (!customer) {
    deps.toast(t("rxErrorCustomer"));
    return;
  }
  if (customer.archivedAt) {
    deps.toast(t("rxErrorCustomerArchived"));
    return;
  }

  /* A correction can never move to another customer, and a prescription opened
     from a profile is created for that customer. Only the global "New
     prescription" button lets the operator pick one. */
  formState = {
    mode: source ? "correct" : "new",
    id: source ? Number(source.id) : null,
    customerId: Number(customer.id),
    expectedRevision: source ? revisionOf(source) : null,
    lockCustomer: Boolean(source) || Boolean(lockCustomer)
  };

  form.reset();
  clearErrors(form);

  populateCustomerSelect(form, customer, formState.lockCustomer);
  setText("#prescriptionFormCustomer", customerLabel(customer));
  setText("#prescriptionFormTitle", t(source ? "correctPrescriptionTitle" : "newPrescriptionTitle"));
  setText("#prescriptionFormMode", source
    ? fmt("correctionModeLabel", { reference: source.reference, from: revisionOf(source), to: revisionOf(source) + 1 })
    : t("newPrescriptionModeLabel"));

  const set = (path, value) => { const el = field(form, path); if (el) el.value = value === null || value === undefined ? "" : String(value); };
  const values = source ? prescriptionValues(source) : null;

  set("date", values?.date || new Date().toISOString().slice(0, 10));
  set("expiresOn", values?.expiresOn || "");
  set("type", values?.type || "single-vision");
  set("prescriber.name", values?.prescriber?.name || "");
  set("prescriber.qualifications", values?.prescriber?.qualifications || "");

  ["od", "os"].forEach(side => {
    const eye = values?.[side];
    set(`${side}.sph`, eye?.sph ?? "");
    set(`${side}.cyl`, eye?.cyl ?? "");
    set(`${side}.axis`, eye?.axis ?? "");
    set(`${side}.add`, eye?.add ?? "");
    set(`${side}.prism.horizontal.magnitude`, eye?.prism?.horizontal?.magnitude ?? "");
    set(`${side}.prism.horizontal.base`, eye?.prism?.horizontal?.base ?? "");
    set(`${side}.prism.vertical.magnitude`, eye?.prism?.vertical?.magnitude ?? "");
    set(`${side}.prism.vertical.base`, eye?.prism?.vertical?.base ?? "");
    set(`${side}.va`, eye?.va ?? "");
  });

  const pd = values?.pd;
  set("pd.mode", pd?.mode || "monocular");
  ["distance", "near"].forEach(kind => {
    set(`pd.${kind}.od`, pd?.[kind]?.od ?? "");
    set(`pd.${kind}.os`, pd?.[kind]?.os ?? "");
    set(`pd.${kind}.binocular`, pd?.[kind]?.binocular ?? "");
  });
  set("notes", values?.notes || "");
  set("correctionNote", "");

  const noteField = $("#correctionNoteField");
  if (noteField) noteField.hidden = !source;
  const noteCounter = $("#correctionNoteCounter");
  if (noteCounter) noteCounter.hidden = !source;

  syncEyeControls(form, "od");
  syncEyeControls(form, "os");
  syncPdMode(form);
  updateHints(form);
  updateCorrectionCounter();

  setHidden("#prescriptionWarning", true);
  setHidden("#prescriptionFormError", true);
  setText("#prescriptionFormError", "");

  formBaseline = snapshotForm(form);
  deps.showPage("prescription-form");
  const firstField = field(form, "date");
  if (firstField) firstField.focus();
}

function populateCustomerSelect(form, customer, lock = false) {
  const select = field(form, "customerId");
  if (!select) return;
  const active = cachedCustomers
    .filter(item => !item.archivedAt)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), language()));
  select.innerHTML = active.map(item => `<option value="${item.id}">${escapeHtml(`${item.name} · ${item.reference}`)}</option>`).join("");
  select.value = String(customer.id);
  select.disabled = lock;
  setHidden("#prescriptionCustomerLocked", !lock);
}

function syncEyeControls(form, side) {
  const cyl = String(field(form, `${side}.cyl`)?.value ?? "").trim();
  const axis = field(form, `${side}.axis`);
  const hasCylinder = cyl !== "" && Number(cyl) !== 0;
  if (axis) {
    axis.disabled = !hasCylinder;
    if (!hasCylinder) axis.value = "";
  }
  ["horizontal", "vertical"].forEach(kind => {
    const magnitude = String(field(form, `${side}.prism.${kind}.magnitude`)?.value ?? "").trim();
    const base = field(form, `${side}.prism.${kind}.base`);
    if (!base) return;
    base.disabled = magnitude === "";
    if (magnitude === "") base.value = "";
  });
}

function syncPdMode(form) {
  const mode = String(field(form, "pd.mode")?.value || "monocular");
  ["distance", "near"].forEach(kind => {
    ["od", "os"].forEach(cell => {
      const input = field(form, `pd.${kind}.${cell}`);
      if (!input) return;
      input.disabled = mode === "binocular";
      if (input.disabled) input.value = "";
    });
    const binocular = field(form, `pd.${kind}.binocular`);
    if (binocular) {
      binocular.disabled = mode !== "binocular";
      if (binocular.disabled) binocular.value = "";
    }
  });
}

function updateHints(form) {
  const raw = readForm(form);
  const built = buildPrescription(raw, { keepIdentity: false });
  const hints = prescriptionHints(built.record);
  const strip = $("#prescriptionWarning");
  if (!strip) return;
  strip.hidden = hints.length === 0;
  strip.innerHTML = hints.map(hint => `<span>${escapeHtml(fmt(hint.key, hint.params || {}))}</span>`).join("");
}

function updateCorrectionCounter() {
  const form = $("#prescriptionForm");
  const note = field(form, "correctionNote");
  const counter = $("#correctionNoteCounter");
  if (note && counter) {
    counter.textContent = `${String(note.value || "").length} / ${CORRECTION_NOTE_MAX}`;
  }
  const notes = field(form, "notes");
  const notesCounter = $("#prescriptionNotesCounter");
  if (notes && notesCounter) {
    notesCounter.textContent = `${String(notes.value || "").length} / ${NOTES_MAX}`;
  }
}

function snapshotForm(form) {
  if (!form) return null;
  return JSON.stringify([...form.querySelectorAll("[data-field]")].map(el => [el.dataset.field, String(el.value).trim()]));
}

function clearErrors(form) {
  form.querySelectorAll("[data-error]").forEach(node => { node.hidden = true; node.textContent = ""; });
  form.querySelectorAll("[aria-invalid='true']").forEach(node => node.removeAttribute("aria-invalid"));
}

function showErrors(form, errors) {
  Object.keys(errors).forEach(path => {
    const input = field(form, path);
    const message = form.querySelector(`[data-error="${path}"]`);
    if (input) input.setAttribute("aria-invalid", "true");
    if (message) {
      message.textContent = t(ERROR_KEYS[errors[path]] || "prescriptionFormError");
      message.hidden = false;
    }
  });
}

function focusFirstError(form, errors) {
  const order = [
    "date", "expiresOn", "type",
    "od.sph", "od.cyl", "od.axis", "od.add", "od.prism.horizontal.magnitude", "od.prism.horizontal.base",
    "od.prism.vertical.magnitude", "od.prism.vertical.base", "od.va",
    "os.sph", "os.cyl", "os.axis", "os.add", "os.prism.horizontal.magnitude", "os.prism.horizontal.base",
    "os.prism.vertical.magnitude", "os.prism.vertical.base", "os.va",
    "pd.distance.od", "pd.distance.os", "pd.distance.binocular",
    "pd.near.od", "pd.near.os", "pd.near.binocular",
    "notes"
  ];
  const path = order.find(item => errors[item]);
  const input = path ? field(form, path) : null;
  if (input) input.focus();
}

async function handleSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  clearErrors(form);
  setHidden("#prescriptionFormError", true);

  const raw = readForm(form);
  const { record, errors } = buildPrescription(raw, { keepIdentity: false });

  const customers = await getAllRecords("customers").catch(error => {
    console.error(error);
    return null;
  });
  const issue = prescriptionCustomerIssue(customers || [], record.customerId);
  if (issue === "missing") errors.customerId = "customerMissing";
  if (issue === "archived") errors.customerId = "customerArchived";

  if (Object.keys(errors).length) {
    showErrors(form, errors);
    focusFirstError(form, errors);
    setHidden("#prescriptionFormError", false);
    setText("#prescriptionFormError", t("prescriptionFormError"));
    const summary = $("#prescriptionFormError");
    if (summary) {
      summary.tabIndex = -1;
      summary.focus();
    }
    deps.toast(t("prescriptionFormError"));
    return;
  }

  const now = new Date().toISOString();

  if (formState.mode === "new") {
    const payload = {
      ...record,
      revision: 1,
      history: [],
      supersedes: null,
      createdAt: now,
      updatedAt: now
    };
    try {
      const id = await addRecord("prescriptions", payload);
      payload.id = id;
      payload.reference = prescriptionReference(id);
      await putRecord("prescriptions", { ...payload });
      await finishWrite(id, t("prescriptionSaved"));
    } catch (error) {
      console.error(error);
      deps.toast(t("rxSaveFailed"));
    }
    return;
  }

  /* Correction: show the exact changes first, then one atomic revision write. */
  let current;
  try { current = await getRecord("prescriptions", formState.id); }
  catch (error) {
    console.error(error);
    deps.toast(t("rxSaveFailed"));
    return;
  }
  if (!current) {
    deps.toast(t("prescriptionMissing"));
    return;
  }
  if (revisionOf(current) !== formState.expectedRevision) {
    handleWriteError(new RevisionConflict("stale", {
      id: current.id,
      expectedRevision: formState.expectedRevision,
      actualRevision: revisionOf(current)
    }), current.id);
    return;
  }

  const changes = prescriptionDiff(current, record);
  if (!changes.length) {
    deps.toast(t("prescriptionUnchanged"));
    return;
  }

  const confirmed = await deps.openDialog({
    title: t("correctionConfirmTitle"),
    message: fmt("correctionConfirmMessage", {
      reference: current.reference,
      from: revisionOf(current),
      to: revisionOf(current) + 1
    }),
    details: changes.map(change => describeChange(change)),
    confirmText: t("correctionConfirm"),
    cancelText: t("cancel")
  });
  if (!confirmed) return;

  const note = String(field(form, "correctionNote")?.value ?? "").trim();
  try {
    const next = await reviseRecord("prescriptions", formState.id, formState.expectedRevision, stored =>
      applyCorrectionRecord(stored, prescriptionValues(record), { note, now }));
    await finishWrite(next.id, fmt("prescriptionCorrected", { revision: revisionOf(next) }));
  } catch (error) {
    handleWriteError(error, formState?.id ?? null);
  }
}

async function finishWrite(id, message) {
  formState = null;
  formBaseline = null;
  invalidate();
  await loadPrescriptions(true);
  deps.refreshCounts();
  deps.invalidateCustomerCache?.();
  deps.toast(message);
  const record = recordById(id);
  if (record) {
    profileCustomerId = record.customerId;
    renderCustomerPrescriptionSection(record.customerId);
  }
  viewId = Number(id);
  renderPrescriptionDetail();
  deps.showPage("prescription-view");
}

function handleWriteError(error, id) {
  const conflict = error instanceof RevisionConflict || error?.name === "RevisionConflict";
  if (!conflict) {
    console.error(error);
    deps.toast(t("correctionFailed"));
    return;
  }
  showConflict(error, id);
}

async function showConflict(error, id) {
  const actual = error?.actualRevision;
  const reload = await deps.openDialog({
    title: t("conflictTitle"),
    message: fmt("conflictMessage", {
      actual: actual ?? "?",
      expected: error?.expectedRevision ?? formState?.expectedRevision ?? "?"
    }),
    details: [t("conflictNoOverwrite")],
    confirmText: t("reloadLatest"),
    cancelText: t("close")
  });
  if (!reload) return;
  formState = null;
  formBaseline = null;
  invalidate();
  try { await loadPrescriptions(true); }
  catch (loadError) { console.error(loadError); deps.toast(t("dbUnavailable")); return; }
  const record = id ? recordById(id) : null;
  if (record) {
    viewId = Number(record.id);
    deps.invalidateCustomerCache?.();
    renderPrescriptionDetail();
    deps.showPage("prescription-view");
  } else {
    deps.showPage("prescriptions");
  }
}

/* -------------------------------------------------- change description */

function describeChange(change) {
  const label = fieldLabel(change.path);
  const before = formatFieldValue(change.path, change.before);
  const after = formatFieldValue(change.path, change.after);
  return `${label}: ${before} → ${after}`;
}

function fieldLabel(path) {
  const parts = String(path).split(".");
  if (EYE_LABELS[parts[0]]) {
    const eye = t(EYE_LABELS[parts[0]]);
    const rest = parts.slice(1).join(".");
    if (EYE_FIELDS[rest]) return `${eye} ${t(EYE_FIELDS[rest])}`;
    if (rest === "prism.horizontal.magnitude") return `${eye} ${t("prismHorizontal")}`;
    if (rest === "prism.horizontal.base") return `${eye} ${t("prismHorizontal")} ${t("prismBase")}`;
    if (rest === "prism.vertical.magnitude") return `${eye} ${t("prismVertical")}`;
    if (rest === "prism.vertical.base") return `${eye} ${t("prismVertical")} ${t("prismBase")}`;
    return `${eye} ${rest}`;
  }
  if (parts[0] === "pd") {
    if (parts[1] === "mode") return t("pdMode");
    const kind = PD_KINDS[parts[1]] || "";
    const cell = PD_CELLS[parts[2]] || "";
    return `${t(kind)} ${t(cell)}`.trim();
  }
  const map = {
    date: "prescriptionDateLabel",
    expiresOn: "expiryLabel",
    type: "typeLabel",
    "prescriber.name": "prescriberName",
    "prescriber.qualifications": "prescriberQualifications",
    notes: "notes"
  };
  return map[path] ? t(map[path]) : path;
}

function formatFieldValue(path, value) {
  if (value === null || value === undefined || value === "") return "—";
  if (/\.sph$|\.cyl$|\.add$|\.prism\.(horizontal|vertical)\.magnitude$/.test(path)) {
    const numeric = Number(value);
    if (path.endsWith("magnitude")) return `${numeric.toFixed(2)}Δ`;
    return formatDioptre(numeric);
  }
  if (/\.axis$/.test(path)) return formatAxis(value);
  if (/^pd\.(distance|near)\./.test(path)) return `${formatPd(value)} ${t("unitMm")}`;
  if (path === "pd.mode") return value === "binocular" ? t("pdModeBinocular") : t("pdModeMonocular");
  if (path === "type") return typeLabel(value);
  return String(value);
}

/* --------------------------------------------------------------- events */

function bindEvents() {
  $("#addPrescriptionButton")?.addEventListener("click", async () => {
    try { await loadPrescriptions(); } catch (error) { console.warn("Prescriptions could not be loaded:", error); }
    const customer = cachedCustomers.find(item => !item.archivedAt);
    if (!customer) { deps.toast(t("noCustomers")); deps.showPage("customers"); return; }
    await openPrescriptionForm({ customerId: customer.id });
  });

  $("#prescriptionSearch")?.addEventListener("input", debounce(renderPrescriptions, 150));
  $("#prescriptionTypeFilter")?.addEventListener("change", renderPrescriptions);
  $("#prescriptionSort")?.addEventListener("change", renderPrescriptions);
  $("#prescriptionsTableBody")?.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    if (button.dataset.action === "open") openPrescription(Number(button.dataset.id));
  });

  $("#customerPrescriptionsBody")?.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    if (button.dataset.action === "open") openPrescription(Number(button.dataset.id));
  });

  $("#backFromPrescriptionForm")?.addEventListener("click", () => deps.navigate("prescriptions"));
  $("#cancelPrescriptionForm")?.addEventListener("click", () => deps.navigate("prescriptions"));
  $("#prescriptionForm")?.addEventListener("submit", handleSubmit);

  const form = $("#prescriptionForm");
  form?.addEventListener("input", event => {
    const target = event.target;
    if (target?.dataset?.field) {
      const message = form.querySelector(`[data-error="${target.dataset.field}"]`);
      if (message) { message.hidden = true; message.textContent = ""; }
      target.removeAttribute("aria-invalid");
      if (/\.cyl$/.test(target.dataset.field)) syncEyeControls(form, target.dataset.field.split(".")[0]);
      if (/prism\.(horizontal|vertical)\.magnitude$/.test(target.dataset.field)) {
        syncEyeControls(form, target.dataset.field.split(".")[0]);
      }
      if (target.dataset.field === "correctionNote" || target.dataset.field === "notes") updateCorrectionCounter();
      updateHints(form);
    }
  });
  form?.addEventListener("change", event => {
    if (event.target?.dataset?.field === "pd.mode") syncPdMode(form);
    if (event.target?.dataset?.field === "customerId") updateHints(form);
  });

  $("#backToPrescriptionList")?.addEventListener("click", () => deps.navigate("prescriptions"));
  $("#backToCustomerFromPrescription")?.addEventListener("click", () => {
    const record = recordById(viewId);
    if (record) {
      deps.openCustomer(record.customerId);
    } else {
      deps.navigate("customers");
    }
  });

  $("#correctPrescription")?.addEventListener("click", async () => {
    const record = recordById(viewId);
    if (record) await openPrescriptionForm({ id: record.id });
  });
  $("#viewRevisionHistory")?.addEventListener("click", () => {
    if (viewId) openPrescriptionHistory(viewId);
  });

  $("#prescriptionHistoryList")?.addEventListener("click", event => {
    const button = event.target.closest("button[data-action='restore']");
    if (!button) return;
    restoreRevision(Number(button.dataset.revision));
  });
  $("#backToPrescriptionView")?.addEventListener("click", () => {
    if (historyState.id) openPrescription(historyState.id);
    else deps.navigate("prescriptions");
  });
}

/* Called by the customer module after a customer is removed or archived so a
   stale prescription cache can never show a linked customer that is gone. */
export function invalidatePrescriptionCache() {
  invalidate();
}
