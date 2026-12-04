/* Optical Fit — Phase 3A customer module.
 * Owns the customer cache, list, form and profile. The prescriptions store is
 * read only for the list's count/last-date columns; no prescription is created,
 * edited or printed here (that is Phase 3B). */

import { addRecord, deleteRecord, getAllRecords, putRecord } from "./database.js";
import { prescriptionStatsByCustomer } from "./prescription-rules.js";
import { renderCustomerPrescriptionSection } from "./prescriptions.js";
import {
  countActiveCustomers,
  customerReference,
  findPhoneDuplicate,
  findSoftDuplicate,
  normalizeCustomer,
  normalizeStoredCustomer,
  phoneDigits,
  validateCustomer,
  ADDRESS_MAX,
  NOTES_MAX
} from "./validators.js";

let deps = null;
let cachedCustomers = null;
let cachedPrescriptions = [];
let loaded = false;
let editingId = null;
let profileId = null;
let formBaseline = null;

const $ = selector => document.querySelector(selector);
const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
const setHidden = (selector, hidden) => { const el = $(selector); if (el) el.hidden = hidden; };
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const t = key => deps.t(key);
const fmt = (key, params = {}) => deps.fmt(key, params);
const debounce = (fn, wait = 150) => { let timer = null; return (...args) => { window.clearTimeout(timer); timer = window.setTimeout(() => fn(...args), wait); }; };

const ERROR_KEYS = {
  name: "customerNameInvalid",
  phone: "customerPhoneInvalid",
  phoneAlt: "customerPhoneAltInvalid",
  email: "customerEmailInvalid",
  dateOfBirth: "customerDobInvalid",
  address: "customerAddressTooLong",
  notes: "customerNotesTooLong"
};

export function initCustomers(dependencies) {
  deps = dependencies;
  bindEvents();
}

export function customerFormIsDirty() {
  const form = $("#customerForm");
  if (!form || formBaseline === null) return false;
  return snapshotForm(form) !== formBaseline;
}

export function resetCustomerFormBaseline() {
  formBaseline = null;
  editingId = null;
}

export function customerPageTitleKey() {
  return editingId ? "editCustomerTitle" : "newCustomerTitle";
}

export function currentCustomerId() {
  return profileId;
}

export async function activeCustomerCount() {
  await loadCustomers();
  return countActiveCustomers(cachedCustomers);
}

async function loadCustomers(force = false) {
  if (loaded && !force) return cachedCustomers;
  const [customers, prescriptions] = await Promise.all([
    getAllRecords("customers"),
    getAllRecords("prescriptions")
  ]);
  cachedCustomers = (customers || []).map(normalizeStoredCustomer)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  cachedPrescriptions = prescriptions || [];
  loaded = true;
  return cachedCustomers;
}

function invalidate() {
  loaded = false;
}

/** Lets the prescription module force a fresh read of the customer list after
    a customer is edited, archived or restored. */
export function invalidateCustomerCache() {
  invalidate();
}

function prescriptionStats() {
  return prescriptionStatsByCustomer(cachedPrescriptions);
}

function language() {
  return deps && typeof deps.getLanguage === "function" ? deps.getLanguage() : "en";
}

function formatDate(value) {
  const raw = String(value ?? "");
  if (!raw) return "—";
  const date = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(date.getTime())) return "—";
  const locale = language() === "ar" ? "ar-EG" : "en";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

function customerCountParts(count) {
  let category = "other";
  try { category = new Intl.PluralRules(language()).select(count); }
  catch (error) { category = count === 1 ? "one" : "other"; }
  const resolved = t(`customerCount_${category}`);
  const bare = language() === "ar" && ["zero", "one", "two"].includes(category);
  return { count, label: resolved, showCount: !bare };
}

function customerCountText(count) {
  const parts = customerCountParts(count);
  return parts.showCount ? `${parts.count} ${parts.label}` : parts.label;
}

export async function renderCustomers() {
  const body = $("#customersTableBody");
  if (!body || !deps) return;
  try { await loadCustomers(); }
  catch (error) { console.error(error); deps.toast(t("dbUnavailable")); return; }

  const query = String($("#customerSearch")?.value || "").trim();
  const filter = $("#customerFilter")?.value || "active";
  const sort = $("#customerSort")?.value || "newest";
  const stats = prescriptionStats();
  const needle = query.toLowerCase();
  const digits = phoneDigits(query);

  let rows = cachedCustomers.filter(customer => {
    if (filter === "active" && customer.archivedAt) return false;
    if (filter === "archived" && !customer.archivedAt) return false;
    if (!needle) return true;
    const haystack = [
      customer.name, customer.reference, customer.phone, customer.phoneAlt,
      customer.email, customer.address
    ].join(" ").toLowerCase();
    if (haystack.includes(needle)) return true;
    /* Digits-only comparison so a query typed without formatting still matches. */
    return digits.length >= 3
      && [phoneDigits(customer.phone), phoneDigits(customer.phoneAlt)].some(value => value.includes(digits));
  });

  if (sort === "name") rows = rows.slice().sort((a, b) => a.name.localeCompare(b.name, language()));
  else if (sort === "prescriptions") {
    rows = rows.slice().sort((a, b) => {
      const diff = (stats.get(b.id)?.count || 0) - (stats.get(a.id)?.count || 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name, language());
    });
  } else {
    rows = rows.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  }

  const results = $("#customerResults");
  if (results) {
    const parts = customerCountParts(rows.length);
    results.innerHTML = parts.showCount
      ? `<bdi>${parts.count}</bdi> ${escapeHtml(parts.label)}`
      : escapeHtml(parts.label);
  }

  const archivedCount = cachedCustomers.filter(customer => customer.archivedAt).length;
  const isEmpty = rows.length === 0;
  $("#customersTableWrap")?.classList.toggle("is-empty", isEmpty);
  setHidden("#emptyCustomers", !isEmpty);
  if (isEmpty) {
    if (!cachedCustomers.length) {
      setText("#emptyCustomersTitle", t("noCustomers"));
      setText("#emptyCustomersText", t("noCustomersSub"));
      setHidden("#emptyAddCustomer", false);
    } else if (filter === "archived" && !archivedCount) {
      setText("#emptyCustomersTitle", t("noArchivedCustomers"));
      setText("#emptyCustomersText", t("noArchivedCustomersSub"));
      setHidden("#emptyAddCustomer", true);
    } else {
      setText("#emptyCustomersTitle", t("noCustomerResults"));
      setText("#emptyCustomersText", t("noCustomerResultsSub"));
      setHidden("#emptyAddCustomer", true);
    }
  }

  body.innerHTML = rows.map(customer => {
    const entry = stats.get(customer.id) || { count: 0, last: "" };
    const contact = customer.email || String(customer.address || "").split("\n")[0] || "";
    const archived = Boolean(customer.archivedAt);
    return `<tr${archived ? ' class="is-archived"' : ""}>
    <td><span class="frame-code">${escapeHtml(customer.reference)}</span></td>
    <td>${escapeHtml(customer.name)}${archived ? `<span class="archived-tag">${escapeHtml(t("archivedBadge"))}</span>` : ""}<span class="sub-cell" dir="ltr">${escapeHtml(customer.phone)}</span></td>
    <td><span dir="ltr">${entry.count}</span></td>
    <td><span dir="ltr">${entry.last ? escapeHtml(formatDate(entry.last)) : "—"}</span></td>
    <td>${contact ? escapeHtml(contact) : "—"}</td>
    <td><div class="table-actions">
      <button type="button" data-action="open" data-id="${customer.id}">${escapeHtml(t("openCustomer"))}</button>
      <button type="button" data-action="edit" data-id="${customer.id}">${escapeHtml(t("editCustomer"))}</button>
      <button type="button" data-action="${archived ? "restore" : "archive"}" data-id="${customer.id}">${escapeHtml(t(archived ? "restoreCustomer" : "archiveCustomer"))}</button>
      <button type="button" data-action="delete" data-id="${customer.id}">${escapeHtml(t("deleteCustomer"))}</button>
    </div></td>
  </tr>`;
  }).join("");
}

export async function openCustomerForm(customer = null) {
  const form = $("#customerForm");
  if (!form || !deps) return;
  try { await loadCustomers(); }
  catch (error) { console.warn("Customers could not be loaded:", error); }

  editingId = customer?.id ?? null;
  form.reset();
  clearErrors(form);
  updateCounters();
  setText("#customerFormTitle", t(customerPageTitleKey()));
  form.elements.reference.value = customer ? customer.reference : "";
  form.elements.reference.placeholder = t("customerReferencePending");
  if (customer) {
    form.elements.name.value = customer.name;
    form.elements.phone.value = customer.phone;
    form.elements.phoneAlt.value = customer.phoneAlt;
    form.elements.email.value = customer.email;
    form.elements.dateOfBirth.value = customer.dateOfBirth;
    form.elements.address.value = customer.address;
    form.elements.notes.value = customer.notes;
  }
  updateCounters();
  formBaseline = snapshotForm(form);
  deps.showPage("customer-form");
}

export async function openCustomerProfile(id) {
  try { await loadCustomers(); }
  catch (error) { console.error(error); deps.toast(t("dbUnavailable")); return; }
  profileId = Number(id);
  if (!cachedCustomers.some(customer => customer.id === profileId)) {
    deps.showPage("customers");
    return;
  }
  renderCustomerProfile();
  deps.showPage("customer-profile");
}

export function renderCustomerProfile() {
  if (!deps) return;
  const customer = cachedCustomers?.find(item => item.id === profileId);
  if (!customer) return;

  setText("#customerProfileHeading", customer.name);
  setText("#customerProfileReference", customer.reference);
  setText("#customerProfilePhone", customer.phone || "—");
  const phoneLink = $("#customerProfilePhone");
  if (phoneLink) phoneLink.dir = "ltr";
  setHidden("#customerArchivedBadge", !customer.archivedAt);
  setText("#archiveCustomer", t(customer.archivedAt ? "restoreCustomer" : "archiveCustomer"));

  const contact = [
    customer.phone ? `${t("customerPhoneShort")}: ${customer.phone}` : "",
    customer.phoneAlt ? `${t("customerPhoneAltShort")}: ${customer.phoneAlt}` : "",
    customer.email ? `${t("customerEmailShort")}: ${customer.email}` : "",
    customer.address || ""
  ].filter(Boolean);
  setText("#profileContact", contact.length ? contact.join("\n") : t("noContactDetails"));

  const record = [
    `${t("recordCreated")}: ${formatDate(customer.createdAt)}`,
    `${t("recordUpdated")}: ${formatDate(customer.updatedAt)}`
  ];
  if (customer.dateOfBirth) record.unshift(`${t("customerDobShort")}: ${formatDate(customer.dateOfBirth)}`);
  if (customer.archivedAt) record.push(`${t("recordArchived")}: ${formatDate(customer.archivedAt)}`);
  setText("#profileRecord", record.join("\n"));

  setText("#profileNotes", customer.notes || "—");
  setHidden("#customerArchivedPrescriptionNote", !customer.archivedAt);
  setHidden("#newPrescriptionFromProfile", Boolean(customer.archivedAt));
  renderCustomerPrescriptionSection(customer.id);
}

async function handleSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  clearErrors(form);

  const raw = Object.fromEntries(new FormData(form).entries());
  const data = normalizeCustomer(raw);
  const result = validateCustomer(data);
  if (!result.valid) {
    showErrors(form, result.errors);
    focusFirstError(form, result.errors);
    deps.toast(t("customerFormError"));
    return;
  }

  const duplicate = findPhoneDuplicate(cachedCustomers, data.phone, editingId);
  if (duplicate) {
    const openExisting = await deps.openDialog({
      title: t("duplicatePhoneTitle"),
      message: t("duplicatePhoneMessage"),
      details: [`${duplicate.name} · ${duplicate.phone} · ${duplicate.reference}`],
      confirmText: t("openExistingCustomer"),
      cancelText: t("cancel")
    });
    if (openExisting) await openCustomerProfile(duplicate.id);
    return;
  }

  const similar = findSoftDuplicate(cachedCustomers, data, editingId);
  if (similar) {
    const proceed = await deps.openDialog({
      title: t("softDuplicateTitle"),
      message: t("softDuplicateMessage"),
      details: [`${similar.name} · ${similar.reference}`],
      confirmText: t("saveAnyway"),
      cancelText: t("cancel")
    });
    if (!proceed) return;
  }

  const now = new Date().toISOString();
  const existing = editingId ? cachedCustomers.find(customer => customer.id === editingId) : null;
  const record = {
    ...data,
    updatedAt: now,
    archivedAt: existing?.archivedAt ?? null
  };

  try {
    if (editingId) {
      record.id = editingId;
      record.reference = existing?.reference || customerReference(editingId);
      record.createdAt = existing?.createdAt || now;
      await putRecord("customers", record);
    } else {
      record.createdAt = now;
      const id = await addRecord("customers", record);
      record.id = id;
      record.reference = customerReference(id);
      await putRecord("customers", { ...record });
    }
  } catch (error) {
    console.error(error);
    deps.toast(t("saveFailed"));
    return;
  }

  const wasEditing = Boolean(editingId);
  invalidate();
  deps.invalidatePrescriptionCache?.();
  formBaseline = null;
  editingId = null;
  deps.toast(t(wasEditing ? "customerUpdated" : "customerSaved"));
  await loadCustomers();
  await deps.refreshCounts();
  await openCustomerProfile(record.id);
}

async function toggleArchive(customer, archived) {
  const now = new Date().toISOString();
  const updated = { ...customer, archivedAt: archived ? now : null, updatedAt: now };
  try {
    await putRecord("customers", updated);
  } catch (error) {
    console.error(error);
    deps.toast(t("saveFailed"));
    return;
  }
  invalidate();
  deps.invalidatePrescriptionCache?.();
  await loadCustomers();
  await deps.refreshCounts();
  deps.toast(t(archived ? "customerArchived" : "customerRestored"));
  if (profileId === customer.id) renderCustomerProfile();
  await renderCustomers();
}

async function archiveWithConfirm(customer) {
  const confirmed = await deps.openDialog({
    title: t("customerArchiveTitle"),
    message: fmt("customerArchiveMessage", { name: customer.name }),
    confirmText: t("archiveCustomer"),
    cancelText: t("cancel")
  });
  if (confirmed) await toggleArchive(customer, true);
}

async function prescriptionCountFor(customerId) {
  let records = cachedPrescriptions;
  try { records = await getAllRecords("prescriptions"); }
  catch (error) { console.warn("Prescriptions could not be re-read before delete:", error); }
  return (records || []).filter(record => Number(record?.customerId) === Number(customerId)).length;
}

async function deleteCustomer(customer) {
  /* Read the prescriptions store fresh: a stale cache must never allow a delete. */
  const linkedPrescriptions = await prescriptionCountFor(customer.id);
  if (linkedPrescriptions > 0) {
    const archive = await deps.openDialog({
      title: t("customerDeleteBlockedTitle"),
      message: t("customerDeleteBlockedMessage"),
      confirmText: t("archiveInstead"),
      cancelText: t("cancel")
    });
    if (archive) await toggleArchive(customer, true);
    return;
  }
  const confirmed = await deps.openDialog({
    title: t("customerDeleteTitle"),
    message: fmt("customerDeleteMessage", { name: customer.name }),
    confirmText: t("customerDeleteConfirm"),
    cancelText: t("cancel"),
    tone: "danger"
  });
  if (!confirmed) return;
  try {
    await deleteRecord("customers", customer.id);
  } catch (error) {
    console.error(error);
    deps.toast(t("saveFailed"));
    return;
  }
  invalidate();
  deps.invalidatePrescriptionCache?.();
  await loadCustomers();
  await deps.refreshCounts();
  deps.toast(t("customerDeleted"));
  if (profileId === customer.id) {
    profileId = null;
    deps.showPage("customers");
    await renderCustomers();
    return;
  }
  await renderCustomers();
}

function snapshotForm(form) {
  if (!form) return null;
  return JSON.stringify([...new FormData(form).entries()].map(([key, value]) => [key, String(value).trim()]));
}

function clearErrors(form) {
  form.querySelectorAll("[data-error]").forEach(node => { node.hidden = true; node.textContent = ""; });
  form.querySelectorAll("[aria-invalid='true']").forEach(node => node.removeAttribute("aria-invalid"));
}

function showErrors(form, errors) {
  Object.keys(errors).forEach(field => {
    const input = form.elements[field];
    const message = form.querySelector(`[data-error="${field}"]`);
    if (input) input.setAttribute("aria-invalid", "true");
    if (message) {
      message.textContent = t(ERROR_KEYS[field] || "customerFormError");
      message.hidden = false;
    }
  });
}

function focusFirstError(form, errors) {
  const order = ["name", "phone", "phoneAlt", "email", "dateOfBirth", "address", "notes"];
  const field = order.find(name => errors[name]);
  if (field && form.elements[field]) form.elements[field].focus();
}

function updateCounters() {
  const form = $("#customerForm");
  if (!form) return;
  const limits = { address: ADDRESS_MAX, notes: NOTES_MAX };
  Object.entries(limits).forEach(([field, limit]) => {
    const counter = form.querySelector(`[data-counter="${field}"]`);
    if (!counter) return;
    const length = String(form.elements[field]?.value ?? "").length;
    counter.textContent = `${length} / ${limit}`;
    counter.classList.toggle("is-near-limit", length > limit * 0.9);
  });
}

async function handleTableAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const id = Number(button.dataset.id);
  const customer = cachedCustomers?.find(item => item.id === id);
  if (!customer) return;
  const action = button.dataset.action;
  if (action === "open") { await openCustomerProfile(id); return; }
  if (action === "edit") { await openCustomerForm(customer); return; }
  if (action === "archive") { await archiveWithConfirm(customer); return; }
  if (action === "restore") { await toggleArchive(customer, false); return; }
  if (action === "delete") { await deleteCustomer(customer); return; }
}

function bindEvents() {
  $("#addCustomerButton")?.addEventListener("click", () => openCustomerForm());
  $("#emptyAddCustomer")?.addEventListener("click", () => openCustomerForm());
  $("#backToCustomers")?.addEventListener("click", () => deps.navigate("customers"));
  $("#cancelCustomerForm")?.addEventListener("click", () => deps.navigate("customers"));
  $("#backToCustomerList")?.addEventListener("click", () => deps.navigate("customers"));

  const form = $("#customerForm");
  form?.addEventListener("submit", handleSubmit);
  form?.addEventListener("input", event => {
    const field = event.target;
    if (field && field.name) {
      const message = form.querySelector(`[data-error="${field.name}"]`);
      if (message) { message.hidden = true; message.textContent = ""; }
      field.removeAttribute("aria-invalid");
    }
    updateCounters();
  });

  $("#customerSearch")?.addEventListener("input", debounce(renderCustomers, 150));
  $("#customerFilter")?.addEventListener("change", renderCustomers);
  $("#customerSort")?.addEventListener("change", renderCustomers);
  $("#customersTableBody")?.addEventListener("click", handleTableAction);

  $("#editCustomer")?.addEventListener("click", () => {
    const customer = cachedCustomers?.find(item => item.id === profileId);
    if (customer) openCustomerForm(customer);
  });
  $("#archiveCustomer")?.addEventListener("click", async () => {
    const customer = cachedCustomers?.find(item => item.id === profileId);
    if (!customer) return;
    if (customer.archivedAt) await toggleArchive(customer, false);
    else await archiveWithConfirm(customer);
  });
  $("#deleteCustomer")?.addEventListener("click", async () => {
    const customer = cachedCustomers?.find(item => item.id === profileId);
    if (customer) await deleteCustomer(customer);
  });
  $("#newPrescriptionFromProfile")?.addEventListener("click", async () => {
    const customer = cachedCustomers?.find(item => item.id === profileId);
    if (!customer) return;
    if (customer.archivedAt) { deps.toast(t("rxErrorCustomerArchived")); return; }
    await deps.openPrescriptionForm({ customerId: customer.id, lockCustomer: true });
  });
}
