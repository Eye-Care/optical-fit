import { openDatabase, countRecords, getAllRecords, putRecord, addRecord, addRecords, deleteRecord, addBackup, saveSetting, getSetting } from "./database.js";
import { translations } from "./i18n.js";
import { activeCustomerCount, customerFormIsDirty, customerPageTitleKey, initCustomers, invalidateCustomerCache, openCustomerProfile, renderCustomerProfile, renderCustomers, resetCustomerFormBaseline } from "./customers.js";
import { initPrescriptions, invalidatePrescriptionCache, openPrescriptionForm, prescriptionFormIsDirty, prescriptionPageTitleKey, renderPrescriptionDetail, renderPrescriptionHistory, renderPrescriptions, resetPrescriptionFormBaseline } from "./prescriptions.js";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const on = (selector, event, handler) => { const el = $(selector); if (el) el.addEventListener(event, handler); return el; };
const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
const setHidden = (selector, hidden) => { const el = $(selector); if (el) el.hidden = hidden; };
const debounce = (fn, wait = 150) => { let timer = null; return (...args) => { window.clearTimeout(timer); timer = window.setTimeout(() => fn(...args), wait); }; };
const normalizeCode = value => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const formatMeasure = value => (Number.isFinite(Number(value)) && value !== null && value !== "" ? String(Number(value)) : "—");
let language = "en", theme = "light", editingId = null, cachedFrames = [], currentPage = "dashboard";
let stats = { frames: 0, customers: 0, prescriptions: 0, assessments: 0, materials: 0 };
const LANGUAGES = ["en", "ar"], THEMES = ["light", "dark"];
const PREFERENCE_KEY = "optical-fit-preferences";
const THEME_COLORS = { light: "#f5f7fb", dark: "#151823" };
const MOBILE_QUERY = window.matchMedia("(max-width: 700px)");

function t(key) { return translations[language][key] ?? key; }
function toast(message) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message; el.classList.add("show");
  window.setTimeout(() => el.classList.remove("show"), 2500);
}
function applyLanguage() {
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  $$("[data-i18n]").forEach(el => { const key = el.dataset.i18n; if (translations[language][key]) el.textContent = t(key); });
  $$("[data-i18n-placeholder]").forEach(el => { const key = el.dataset.i18nPlaceholder; if (translations[language][key]) el.placeholder = t(key); });
  $$("[data-i18n-aria-label]").forEach(el => { const key = el.dataset.i18nAriaLabel; if (translations[language][key]) el.setAttribute("aria-label", t(key)); });
  $$("[data-i18n-title]").forEach(el => { const key = el.dataset.i18nTitle; if (translations[language][key]) el.title = t(key); });
  applyButtonLabels();
  const today = $("#todayLabel");
  if (today) today.textContent = new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en", {weekday:"short",day:"numeric",month:"short",year:"numeric"}).format(new Date());
  document.title = language === "ar" ? "Optical Fit — التوافق البصري" : "Optical Fit";
  updatePageHeading();
  renderStats();
  renderFrames();
  if (currentPage === "customers") renderCustomers();
  else if (currentPage === "customer-profile") renderCustomerProfile();
  else if (currentPage === "prescriptions") renderPrescriptions();
  else if (currentPage === "prescription-view") renderPrescriptionDetail();
  else if (currentPage === "prescription-history") renderPrescriptionHistory();
  renderConnectionStatus();
}
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  setText("#themeButton", theme === "light" ? "☾" : "☀");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[theme] || THEME_COLORS.light);
  applyButtonLabels();
}
function applyButtonLabels() {
  setText("#languageButton", language === "en" ? "ع" : "EN");
  const languageButton = $("#languageButton");
  if (languageButton) languageButton.title = t("switchLanguage");
  const themeButton = $("#themeButton");
  if (themeButton) themeButton.title = t(theme === "light" ? "switchToDark" : "switchToLight");
  syncSidebarA11y();
}
function readPreferenceMirror() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(PREFERENCE_KEY) || "null");
    return stored && typeof stored === "object" ? stored : {};
  } catch (error) { console.warn("Preference mirror is unreadable:", error); return {}; }
}
function writePreferenceMirror() {
  try { window.localStorage.setItem(PREFERENCE_KEY, JSON.stringify({ language, theme })); }
  catch (error) { console.warn("Preference mirror is unavailable:", error); }
}
function sidebarIsOpen() {
  const sidebar = $("#sidebar");
  return Boolean(sidebar && sidebar.classList.contains("open"));
}
function syncSidebarA11y() {
  const sidebar = $("#sidebar"), menuButton = $("#menuButton");
  const isMobile = MOBILE_QUERY.matches;
  const open = sidebarIsOpen();
  const expanded = isMobile ? open : true;
  if (sidebar) {
    const inactive = isMobile && !open;
    if ("inert" in sidebar) sidebar.inert = inactive; else sidebar.toggleAttribute("inert", inactive);
    if (inactive) sidebar.setAttribute("aria-hidden", "true"); else sidebar.removeAttribute("aria-hidden");
  }
  if (menuButton) {
    menuButton.setAttribute("aria-expanded", String(expanded));
    menuButton.setAttribute("aria-label", t(expanded ? "closeMenu" : "openMenu"));
  }
}
function setSidebarOpen(open, returnFocus = false) {
  const sidebar = $("#sidebar");
  const wasOpen = sidebarIsOpen();
  if (sidebar) sidebar.classList.toggle("open", open);
  syncSidebarA11y();
  if (!open && returnFocus && wasOpen) $("#menuButton")?.focus();
}
const PAGE_HEADINGS = {
  dashboard: "#dashboardHeading",
  frames: "#framesHeading",
  "frame-form": "#frameFormTitle",
  customers: "#customersHeading",
  "customer-form": "#customerFormTitle",
  "customer-profile": "#customerProfileHeading",
  prescriptions: "#prescriptionsHeading",
  "prescription-form": "#prescriptionFormTitle",
  "prescription-view": "#prescriptionViewHeading",
  "prescription-history": "#prescriptionHistoryHeading"
};
function focusPageHeading() {
  const heading = $(PAGE_HEADINGS[currentPage]);
  if (heading) heading.focus();
}
function pageTitleKey(page) {
  if (page === "frames") return "frames";
  if (page === "frame-form") return editingId ? "editFrame" : "addNewFrame";
  if (page === "customers") return "customersTitle";
  if (page === "customer-form") return customerPageTitleKey();
  if (page === "customer-profile") return "customerProfileBreadcrumb";
  if (page === "prescriptions") return "prescriptionsTitle";
  if (page === "prescription-form") return prescriptionPageTitleKey();
  if (page === "prescription-view") return "prescriptionViewBreadcrumb";
  if (page === "prescription-history") return "revisionHistoryBreadcrumb";
  return "dashboard";
}
function updatePageHeading() {
  setText("#pageTitle", t(pageTitleKey(currentPage)));
  if (currentPage === "frame-form") setText("#frameFormTitle", t(pageTitleKey(currentPage)));
}
function renderStats() {
  setText("#frameCount", stats.frames);
  setText("#customerCount", stats.customers);
  setText("#prescriptionCount", stats.prescriptions);
  setText("#assessmentCount", stats.assessments);
  setText("#materialCount", stats.materials);
  setText("#materialFoot", stats.materials > 0 ? t("materialsAvailable") : t("catalogEmpty"));
  setText("#prescriptionFoot", stats.prescriptions > 0 ? t("prescriptionsStored") : t("prescriptionsEmpty"));
}
const SETUP_CHECKS = {
  shell: () => Boolean($(".app-shell")),
  i18n: () => Boolean(translations.en && translations.ar && Object.keys(translations.ar).length && Object.keys(translations.en).length === Object.keys(translations.ar).length),
  theme: () => document.documentElement.dataset.theme === "light" || document.documentElement.dataset.theme === "dark",
  frames: () => Boolean($("#framesPage") && $("#frameForm")),
  calculator: () => Boolean($("#calculatorPage"))
};
function renderSetupProgress() {
  const items = $$("[data-check]");
  if (!items.length) return;
  let done = 0;
  items.forEach(item => {
    const check = SETUP_CHECKS[item.dataset.check];
    let complete = false;
    try { complete = check ? Boolean(check()) : false; } catch (error) { console.warn("Setup check failed:", error); }
    item.classList.toggle("done", complete);
    const marker = item.querySelector("span");
    if (marker) marker.textContent = complete ? "✓" : "○";
    if (complete) done++;
  });
  setText("#setupProgressLabel", `${done} / ${items.length}`);
  const fill = $("#setupProgressTrack");
  if (fill) fill.style.width = `${(done / items.length) * 100}%`;
}
function showPage(page) {
  const content = $("#pageContent");
  if (!content) return;
  content.querySelectorAll(":scope > .module-page, :scope > .welcome-row, :scope > .stats-grid, :scope > .content-grid, :scope > .notice-panel, :scope > .footer").forEach(el => el.hidden = true);
  if (page === "dashboard") {
    content.querySelectorAll(":scope > .welcome-row, :scope > .stats-grid, :scope > .content-grid, :scope > .notice-panel, :scope > .footer").forEach(el => el.hidden = false);
  } else if (page === "frames") {
    setHidden("#framesPage", false); renderFrames();
  } else if (page === "frame-form") {
    setHidden("#frameFormPage", false);
  } else if (page === "customers") {
    setHidden("#customersPage", false); renderCustomers();
  } else if (page === "customer-form") {
    setHidden("#customerFormPage", false);
  } else if (page === "customer-profile") {
    setHidden("#customerProfilePage", false); renderCustomerProfile();
  } else if (page === "prescriptions") {
    setHidden("#prescriptionsPage", false); renderPrescriptions();
  } else if (page === "prescription-form") {
    setHidden("#prescriptionFormPage", false);
  } else if (page === "prescription-view") {
    setHidden("#prescriptionViewPage", false); renderPrescriptionDetail();
  } else if (page === "prescription-history") {
    setHidden("#prescriptionHistoryPage", false); renderPrescriptionHistory();
  } else {
    toast(t("pageComing")); showPage("dashboard"); return;
  }
  currentPage = page;
  updatePageHeading();
  $$(".nav-item[data-page]").forEach(el => {
    const active = el.dataset.page === page
      || (page === "frame-form" && el.dataset.page === "frames")
      || (["customer-form", "customer-profile"].includes(page) && el.dataset.page === "customers")
      || (["prescription-form", "prescription-view", "prescription-history"].includes(page) && el.dataset.page === "prescriptions");
    el.classList.toggle("active", active);
    if (active) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
  });
  if (sidebarIsOpen()) setSidebarOpen(false);
  focusPageHeading();
}
let framesLoaded = false;
async function loadFrames(force = false) {
  if (framesLoaded && !force) return cachedFrames;
  cachedFrames = await getAllRecords("frames");
  framesLoaded = true;
  return cachedFrames;
}
function rememberFrame(frame) {
  const index = cachedFrames.findIndex(item => item.id === frame.id);
  if (index >= 0) cachedFrames[index] = frame; else cachedFrames.push(frame);
  framesLoaded = true;
}
function forgetFrame(id) {
  cachedFrames = cachedFrames.filter(item => item.id !== id);
  framesLoaded = true;
}
function uniqueCopyCode(code) {
  const base = `${String(code).trim()}-COPY`;
  const taken = new Set(cachedFrames.map(frame => normalizeCode(frame.code)));
  let candidate = base, counter = 1;
  while (taken.has(normalizeCode(candidate))) candidate = `${base}-${++counter}`;
  return candidate;
}
async function updateCounts() {
  try {
    const [frames,customers,prescriptions,assessments,materials] = await Promise.all([
      countRecords("frames"),activeCustomerCount(),countRecords("prescriptions"),countRecords("assessments"),countRecords("materials")
    ]);
    stats = { frames, customers, prescriptions, assessments, materials };
    renderStats();
  } catch (error) { console.error(error); }
}
function framePd(frame) { return Number(frame.a) + Number(frame.dbl); }
function frameSize(frame) {
  const width = Number(frame.a), bridge = Number(frame.dbl), temple = Number(frame.temple);
  if (!Number.isFinite(width) || !Number.isFinite(bridge)) return "—";
  const base = `${formatMeasure(width)}□${formatMeasure(bridge)}`;
  return Number.isFinite(temple) && temple > 0 ? `${base}–${formatMeasure(temple)}` : base;
}
function frameCountParts(count) {
  let category = "other";
  try { category = new Intl.PluralRules(language).select(count); } catch (error) { category = count === 1 ? "one" : "other"; }
  const key = `frameCount_${category}`;
  const label = t(translations[language][key] ? key : "frameCount_other");
  const bare = language === "ar" && ["zero", "one", "two"].includes(category);
  return { count, label, showCount: !bare };
}
function frameCountLabel(count) { return frameCountParts(count).label; }
function frameCountText(count) {
  const parts = frameCountParts(count);
  return parts.showCount ? `${parts.count} ${parts.label}` : parts.label;
}
function escapeHtml(value="") { return String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch])); }
const SHAPE_KEYS = { round:"shapeRound", rectangle:"shapeRectangle", oval:"shapeOval", square:"shapeSquare", "cat-eye":"shapeCatEye", aviator:"shapeAviator", geometric:"shapeGeometric", other:"shapeOther" };
function shapeLabel(value) { const key = SHAPE_KEYS[value]; return key ? t(key) : (value || "—"); }
function sourceLabel(source) {
  const map = {"traced":t("frameTracer"),"manufacturer":t("manufacturerData"),"manual-measurement":t("manualMeasurement"),"estimated":t("estimatedGeometry"),"not-entered":t("notEntered")};
  return map[source] || t("unknown");
}
async function renderFrames() {
  const tableBody = $("#framesTableBody");
  if (!tableBody) return;
  try { await loadFrames(); } catch (error) { console.error(error); toast(t("dbUnavailable")); return; }
  const query = ($("#frameSearch")?.value || "").trim().toLowerCase();
  const shape = $("#shapeFilter")?.value || "";
  const sort = $("#sortFrames")?.value || "newest";
  let rows = cachedFrames.filter(f => (!shape || f.shape === shape) && (!query || [f.code,f.brand,f.model,f.color,frameSize(f),f.temple,f.b,f.ed,shapeLabel(f.shape)].join(" ").toLowerCase().includes(query)));
  if (sort === "code") rows.sort((a,b) => a.code.localeCompare(b.code));
  else if (sort === "pd") rows.sort((a,b) => framePd(a)-framePd(b));
  else rows.sort((a,b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  const results = $("#frameResults");
  if (results) {
    const parts = frameCountParts(rows.length);
    results.innerHTML = parts.showCount
      ? `<bdi>${parts.count}</bdi> ${escapeHtml(parts.label)}`
      : escapeHtml(parts.label);
  }
  $("#framesTableWrap")?.classList.toggle("is-empty", rows.length === 0);
  setHidden("#emptyFrames", rows.length !== 0);
  tableBody.innerHTML = rows.map(f => `<tr>
    <td><span class="frame-code">${escapeHtml(f.code)}</span></td>
    <td>${escapeHtml([f.brand,f.model].filter(Boolean).join(" / ") || "—")}<span class="sub-cell">${escapeHtml(f.color || "")}</span></td>
    <td><span dir="ltr">${escapeHtml(frameSize(f))}</span>${f.b ? `<span class="sub-cell">${escapeHtml(t("lensHeight"))}: <span dir="ltr">${escapeHtml(formatMeasure(f.b))} ${escapeHtml(t("unitMm"))}</span></span>` : ""}</td><td><span dir="ltr">${framePd(f).toFixed(1)} ${escapeHtml(t("unitMm"))}</span></td>
    <td><span dir="ltr">${f.ed ? `${Number(f.ed).toFixed(1)} ${escapeHtml(t("unitMm"))}` : "—"}</span><span class="sub-cell"><span class="source-tag ${["traced","manufacturer","manual-measurement"].includes(f.edSource) ? "confirmed" : ""}">${escapeHtml(sourceLabel(f.edSource))}</span></span></td>
    <td>${escapeHtml(shapeLabel(f.shape))}</td>
    <td><div class="table-actions"><button data-action="edit" data-id="${f.id}">${t("editFrame")}</button><button data-action="duplicate" data-id="${f.id}">${t("duplicate")}</button><button data-action="delete" data-id="${f.id}">${t("delete")}</button></div></td>
  </tr>`).join("");
  await updateCounts();
}
async function openFrameForm(frame=null) {
  const form = $("#frameForm");
  if (!form) { toast(t("pageComing")); return; }
  try { await loadFrames(); } catch (error) { console.warn("Frames could not be loaded:", error); }
  editingId = frame?.id ?? null;
  form.reset();
  if (frame) {
    for (const [key,value] of Object.entries(frame)) {
      const field = form.elements.namedItem(key);
      if (field && !["id","createdAt","updatedAt"].includes(key)) field.value = value ?? "";
    }
  } else {
    if (form.elements.quantity) form.elements.quantity.value = 1;
    if (form.elements.edSource) form.elements.edSource.value = "not-entered";
  }
  updateGeometryPreview();
  formBaseline = snapshotForm();
  currentPage = "frame-form";
  updatePageHeading();
  showPage("frame-form");
}
function updateGeometryPreview() {
  const form = $("#frameForm");
  if (!form) return;
  const a = Number(form.elements.a?.value), b = Number(form.elements.b?.value), dbl = Number(form.elements.dbl?.value);
  const pdOutput = $("#framePdOutput"), diagonalOutput = $("#diagonalOutput");
  if (pdOutput) pdOutput.value = a > 0 && dbl > 0 ? (a+dbl).toFixed(1) : "";
  if (diagonalOutput) diagonalOutput.value = a > 0 && b > 0 ? Math.hypot(a,b).toFixed(1) : "";
  renderEdGuidance();
}
async function handleFrameSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = readFrameForm(form);
  if (!data.code) { toast(t("requiredFields")); form.elements.code?.focus(); return; }
  if (!data.shape || !data.mounting) { toast(t("requiredFields")); return; }
  if (invalidMeasurements(data).length) { toast(t("invalidDimensions")); return; }
  if (data.quantity !== null && (!Number.isInteger(data.quantity) || data.quantity < 0)) data.quantity = null;
  if (data.price !== null && (!Number.isFinite(data.price) || data.price < 0)) data.price = null;
  const duplicate = cachedFrames.find(frame => normalizeCode(frame.code) === normalizeCode(data.code) && frame.id !== editingId);
  if (duplicate) { toast(t("codeExists")); return; }
  const now = new Date().toISOString();
  data.updatedAt = now;
  try {
    if (editingId) {
      const existing = cachedFrames.find(frame => frame.id === editingId);
      data.id = editingId;
      data.createdAt = existing?.createdAt ?? now;
      await putRecord("frames", data);
      rememberFrame({ ...data });
    } else {
      data.createdAt = now;
      const id = await addRecord("frames", data);
      rememberFrame({ ...data, id });
    }
  } catch (error) { console.error(error); toast(t("saveFailed")); return; }
  toast(editingId ? t("updatedFrame") : t("savedFrame"));
  editingId = null;
  formBaseline = null;
  await renderFrames();
  showPage("frames");
}
async function handleTableAction(event) {
  const button = event.target.closest("button[data-action]"); if (!button) return;
  const id = Number(button.dataset.id), frame = cachedFrames.find(item => item.id === id); if (!frame) return;
  if (button.dataset.action === "edit") { openFrameForm(frame); return; }
  if (button.dataset.action === "duplicate") {
    const copy = { ...frame };
    delete copy.id;
    copy.code = uniqueCopyCode(frame.code);
    copy.createdAt = new Date().toISOString();
    copy.updatedAt = copy.createdAt;
    try {
      const newId = await addRecord("frames", copy);
      rememberFrame({ ...copy, id: newId });
      toast(t("duplicateFrame"));
      await renderFrames();
    } catch (error) { console.error(error); toast(t("saveFailed")); }
    return;
  }
  if (button.dataset.action === "delete") {
    const confirmed = await openDialog({
      title: t("deleteFrameTitle"),
      message: fmt("deleteFrameMessage", { code: frame.code }),
      confirmText: t("delete"),
      cancelText: t("cancel"),
      tone: "danger"
    });
    if (!confirmed) return;
    try {
      await deleteRecord("frames", id);
      forgetFrame(id);
      toast(t("deletedFrame"));
      await renderFrames();
    } catch (error) { console.error(error); toast(t("saveFailed")); }
  }
}
async function loadPreferences() {
  const mirror = readPreferenceMirror();
  if (LANGUAGES.includes(mirror.language)) language = mirror.language;
  if (THEMES.includes(mirror.theme)) theme = mirror.theme;
  try {
    const storedLanguage = await getSetting("language");
    const storedTheme = await getSetting("theme");
    if (LANGUAGES.includes(storedLanguage)) language = storedLanguage;
    if (THEMES.includes(storedTheme)) theme = storedTheme;
  } catch (error) { console.warn("Using the mirrored preferences:", error); }
  applyLanguage(); applyTheme(); writePreferenceMirror();
}
async function persist(key, value) {
  try { await saveSetting(key, value); }
  catch (error) { console.warn(`Preference "${key}" could not be saved:`, error); }
}
let formBaseline = null;
let dialogSettle = null;
let dialogReturnFocus = null;
const fmt = (key, params = {}) => Object.entries(params).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), t(key));
const TEXT_FIELDS = ["code","brand","model","color","material","supplier","notes"];
const NUMBER_FIELDS = ["a","b","dbl","temple","ed","price","quantity"];
const MEASUREMENT_LIMITS = { a: [1, 100], b: [1, 100], dbl: [1, 40], temple: [1, 250], ed: [1, 120] };
const IMPORT_FORMAT_VERSION = 1;

function readFrameForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  TEXT_FIELDS.forEach(key => { data[key] = String(data[key] ?? "").trim(); });
  NUMBER_FIELDS.forEach(key => {
    const raw = String(data[key] ?? "").trim();
    data[key] = raw === "" ? null : Number(raw);
  });
  return data;
}
function invalidMeasurements(data) {
  return Object.entries(MEASUREMENT_LIMITS).filter(([key, [min, max]]) => {
    const value = data[key];
    if (value === null || value === undefined) return key === "a" || key === "b" || key === "dbl";
    return !Number.isFinite(value) || value < min || value > max;
  }).map(([key]) => key);
}
function assessEd({ a, b, ed }) {
  const value = Number(ed);
  if (!(value > 0) || !(a > 0) || !(b > 0)) return { level: "none" };
  const diagonal = Math.hypot(a, b);
  const minimum = Math.max(a, b);
  const tolerance = 0.5;
  if (value < minimum - tolerance) return { level: "warn", key: "edBelowMinimum", reference: minimum };
  if (value > diagonal + tolerance) return { level: "warn", key: "edAboveDiagonal", reference: diagonal };
  return { level: "ok" };
}
function renderEdGuidance() {
  const warning = $("#edWarning"), form = $("#frameForm");
  if (!warning || !form) return;
  const a = Number(form.elements.a?.value), b = Number(form.elements.b?.value), ed = Number(form.elements.ed?.value);
  const source = form.elements.edSource?.value ?? "not-entered";
  const messages = [];
  const assessment = assessEd({ a, b, ed });
  if (assessment.level === "warn") messages.push(fmt(assessment.key, { value: assessment.reference.toFixed(1) }));
  if (ed > 0 && source === "not-entered") messages.push(t("edSourceMissing"));
  warning.hidden = messages.length === 0;
  warning.textContent = messages.join(" ");
}
function snapshotForm() {
  const form = $("#frameForm");
  if (!form) return null;
  return JSON.stringify([...new FormData(form).entries()].map(([key, value]) => [key, String(value).trim()]));
}
function formIsDirty() {
  if (currentPage === "frame-form" && formBaseline !== null && snapshotForm() !== formBaseline) return true;
  if (currentPage === "customer-form") return customerFormIsDirty();
  if (currentPage === "prescription-form") return prescriptionFormIsDirty();
  return false;
}
function trapFocus(event, container) {
  if (!container) return;
  const focusable = [...container.querySelectorAll("button:not([hidden]), [href], input, select, textarea")]
    .filter(el => !el.disabled && el.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
function openDialog({ title, message = "", details = [], confirmText = "", cancelText = "", tone = "primary", cancelHidden = false }) {
  const backdrop = $("#dialogBackdrop");
  if (!backdrop) return Promise.resolve(false);
  setText("#dialogTitle", title);
  setText("#dialogMessage", message);
  const list = $("#dialogDetails");
  if (list) {
    list.innerHTML = details.map(item => `<li>${escapeHtml(item)}</li>`).join("");
    list.hidden = details.length === 0;
  }
  const confirmButton = $("#dialogConfirm"), cancelButton = $("#dialogCancel");
  if (confirmButton) {
    confirmButton.textContent = confirmText || t("close");
    confirmButton.className = `primary-button${tone === "danger" ? " danger-button" : ""}`;
  }
  if (cancelButton) { cancelButton.textContent = cancelText || t("cancel"); cancelButton.hidden = cancelHidden; }
  dialogReturnFocus = document.activeElement;
  backdrop.hidden = false;
  document.documentElement.classList.add("dialog-open");
  const preferred = !cancelHidden && cancelButton ? cancelButton : confirmButton;
  if (preferred) preferred.focus();
  return new Promise(resolve => {
    dialogSettle = result => {
      dialogSettle = null;
      backdrop.hidden = true;
      document.documentElement.classList.remove("dialog-open");
      if (dialogReturnFocus && typeof dialogReturnFocus.focus === "function") dialogReturnFocus.focus();
      dialogReturnFocus = null;
      resolve(result);
    };
  });
}
async function navigate(page) {
  if (formIsDirty()) {
    const customerDraft = currentPage === "customer-form";
    const prescriptionDraft = currentPage === "prescription-form";
    const discard = await openDialog({
      title: t("discardTitle"),
      message: t(customerDraft ? "discardCustomerMessage" : prescriptionDraft ? "discardPrescriptionMessage" : "discardMessage"),
      confirmText: t("discardChanges"),
      cancelText: t("keepEditing"),
      tone: "danger"
    });
    if (!discard) return;
    formBaseline = null;
    resetCustomerFormBaseline();
    resetPrescriptionFormBaseline();
  }
  showPage(page);
}
async function exportFrames() {
  let frames;
  try { frames = await getAllRecords("frames"); }
  catch (error) { console.error(error); toast(t("dbUnavailable")); return; }
  if (!frames.length) { toast(t("exportEmpty")); return; }
  const payload = {
    app: "optical-fit",
    kind: "frames",
    formatVersion: IMPORT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    count: frames.length,
    frames: frames.map(frame => ({ ...frame }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `optical-fit-frames-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(fmt("exportDone", { count: frameCountText(frames.length) }));
}
function validateImportedFrame(entry) {
  if (!entry || typeof entry !== "object") return null;
  const frame = { ...entry };
  TEXT_FIELDS.forEach(key => { frame[key] = String(frame[key] ?? "").trim(); });
  if (!frame.code) return null;
  for (const key of NUMBER_FIELDS) {
    const raw = frame[key];
    if (raw === null || raw === undefined || raw === "") { frame[key] = null; continue; }
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    frame[key] = value;
  }
  if (!(frame.a > 0) || !(frame.b > 0) || !(frame.dbl > 0)) return null;
  if (invalidMeasurements(frame).length) return null;
  if (!frame.shape) frame.shape = "other";
  if (!frame.mounting) frame.mounting = "full-rim";
  return frame;
}
async function importFramesFile(file) {
  let parsed;
  try { parsed = JSON.parse(await file.text()); }
  catch (error) {
    console.warn("Import file is not JSON:", error);
    await openDialog({ title: t("importTitle"), message: t("importFileInvalid"), confirmText: t("close"), cancelHidden: true });
    return;
  }
  const looksValid = parsed && parsed.app === "optical-fit" && parsed.kind === "frames"
    && Number(parsed.formatVersion) === IMPORT_FORMAT_VERSION && Array.isArray(parsed.frames);
  if (!looksValid) {
    await openDialog({ title: t("importTitle"), message: t("importFileIncompatible"), confirmText: t("close"), cancelHidden: true });
    return;
  }
  let existing;
  try { existing = await getAllRecords("frames"); }
  catch (error) { console.error(error); toast(t("dbUnavailable")); return; }
  const knownCodes = new Set(existing.map(frame => normalizeCode(frame.code)));
  const accepted = [];
  let duplicates = 0, invalid = 0;
  for (const entry of parsed.frames) {
    const frame = validateImportedFrame(entry);
    if (!frame) { invalid++; continue; }
    const code = normalizeCode(frame.code);
    if (knownCodes.has(code)) { duplicates++; continue; }
    knownCodes.add(code);
    accepted.push(frame);
  }
  if (!accepted.length && !duplicates && !invalid) {
    await openDialog({ title: t("importTitle"), message: t("importFileEmpty"), confirmText: t("close"), cancelHidden: true });
    return;
  }
  const confirmed = await openDialog({
    title: t("importTitle"),
    message: `${t("importPreviewMessage")} ${t("importBackupNote")}`,
    details: [
      fmt("importNewCount", { count: String(accepted.length) }),
      fmt("importDuplicateCount", { count: String(duplicates) }),
      fmt("importInvalidCount", { count: String(invalid) })
    ],
    confirmText: t("importConfirm"),
    cancelText: t("cancel")
  });
  if (!confirmed) return;
  if (!accepted.length) { toast(t("importNone")); return; }
  const now = new Date().toISOString();
  const prepared = accepted.map(frame => {
    const copy = { ...frame };
    if (copy.id !== undefined) copy.sourceId = copy.id;
    delete copy.id;
    copy.createdAt = copy.createdAt || now;
    copy.updatedAt = now;
    copy.importedAt = now;
    return copy;
  });
  try {
    await addBackup({ kind: "frames", reason: "before-import", count: existing.length, formatVersion: IMPORT_FORMAT_VERSION, frames: existing });
    await addRecords("frames", prepared);
  } catch (error) { console.error(error); toast(t("saveFailed")); return; }
  framesLoaded = false;
  await renderFrames();
  toast(fmt("importDone", { count: frameCountText(prepared.length) }));
}
function bindEvents() {
  on("#languageButton", "click", async()=>{language=language==="en"?"ar":"en";applyLanguage();writePreferenceMirror();await persist("language",language);});
  on("#themeButton", "click", async()=>{theme=theme==="light"?"dark":"light";applyTheme();writePreferenceMirror();await persist("theme",theme);});
  on("#menuButton", "click", () => {
    const next = !sidebarIsOpen();
    setSidebarOpen(next);
    if (next) { const first = $("#sidebar .nav-item.active") || $("#sidebar .nav-item"); if (first) first.focus(); }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (dialogSettle) { event.preventDefault(); dialogSettle(false); return; }
      if (sidebarIsOpen()) setSidebarOpen(false, true);
    }
    if (event.key === "Tab" && dialogSettle) trapFocus(event, $("#dialogBackdrop .dialog"));
  });
  if (typeof MOBILE_QUERY.addEventListener === "function") MOBILE_QUERY.addEventListener("change", syncSidebarA11y);
  else if (typeof MOBILE_QUERY.addListener === "function") MOBILE_QUERY.addListener(syncSidebarA11y);
  $$("[data-page]").forEach(button=>button.addEventListener("click",()=>navigate(button.dataset.page)));
  on("#addFrameButton", "click",()=>openFrameForm());
  on("#emptyAddFrame", "click",()=>openFrameForm());
  on("#backToFrames", "click",()=>navigate("frames"));
  on("#cancelFrameForm", "click",()=>navigate("frames"));
  on("#frameForm", "submit", handleFrameSubmit);
  const form = $("#frameForm");
  if (form) ["a","b","dbl","ed"].forEach(name => { const field = form.elements[name]; if (field) field.addEventListener("input", updateGeometryPreview); });
  const edSourceField = form?.elements.edSource;
  if (edSourceField) edSourceField.addEventListener("change", updateGeometryPreview);
  on("#framesTableBody", "click", handleTableAction);
  on("#frameSearch", "input", debounce(renderFrames, 150));
  on("#shapeFilter", "change", renderFrames);
  on("#sortFrames", "change", renderFrames);
  on("#updateApp", "click", () => promptUpdate());
  on("#installApp", "click", () => promptInstall());
  on("#exportFrames", "click", () => exportFrames());
  on("#importFrames", "click", () => $("#importFile")?.click());
  on("#importFile", "change", async event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await importFramesFile(file);
  });
  on("#dialogConfirm", "click", () => { if (dialogSettle) dialogSettle(true); });
  on("#dialogCancel", "click", () => { if (dialogSettle) dialogSettle(false); });
  on("#dialogBackdrop", "click", event => { if (dialogSettle && event.target === event.currentTarget) dialogSettle(false); });
  window.addEventListener("beforeunload", event => {
    if (!formIsDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  initCustomers({
    t,
    fmt,
    toast,
    openDialog,
    showPage,
    navigate,
    getLanguage: () => language,
    refreshCounts: updateCounts,
    openPrescriptionForm,
    invalidatePrescriptionCache
  });
  initPrescriptions({
    t,
    fmt,
    toast,
    openDialog,
    showPage,
    navigate,
    getLanguage: () => language,
    refreshCounts: updateCounts,
    openCustomer: id => openCustomerProfile(id),
    invalidateCustomerCache
  });
}
const UPDATE_RELOAD_TIMEOUT = 8000;
const UPDATE_CHECK_INTERVAL = 5 * 60 * 1000;
let swRegistration = null;
let installPrompt = null;
let updateNotified = false;
let updateReloadPending = false;
let lastOnlineState = null;
let lastUpdateCheck = Date.now();

function renderConnectionStatus(announce = false, forcedState = null) {
  /* navigator.onLine is only an indication and can lag behind the real event, so an
     explicit online/offline event always wins over the property. */
  const online = typeof forcedState === "boolean" ? forcedState : navigator.onLine !== false;
  const changed = lastOnlineState !== null && lastOnlineState !== online;
  lastOnlineState = online;
  setText("#connectionLabel", t(online ? "connectionOnline" : "connectionOffline"));
  setText("#connectionDetail", t(online ? "connectionOnlineDetail" : "connectionOfflineDetail"));
  setText("#connectionPillText", t(online ? "connectionOnlineShort" : "connectionOfflineShort"));
  ["#connectionDot", "#connectionPillDot"].forEach(selector => {
    const dot = $(selector);
    if (dot) dot.classList.toggle("is-offline", !online);
  });
  const card = $("#connectionCard");
  if (card) card.classList.toggle("is-offline", !online);
  if (announce && changed) toast(t(online ? "connectionRestoredNotice" : "connectionLostNotice"));
}
function appIsStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}
function renderInstallState() {
  if (appIsStandalone()) {
    setHidden("#installApp", true);
    setHidden("#installHint", true);
    return;
  }
  setHidden("#installApp", !installPrompt);
  setHidden("#installHint", Boolean(installPrompt));
}
async function promptInstall() {
  if (!installPrompt) { renderInstallState(); return; }
  const confirmed = await openDialog({
    title: t("installPromptTitle"),
    message: t("installPromptMessage"),
    confirmText: t("installConfirm"),
    cancelText: t("installLater")
  });
  if (!confirmed) return;
  const prompt = installPrompt;
  installPrompt = null;
  try {
    prompt.prompt();
    const choice = await prompt.userChoice;
    toast(choice && choice.outcome === "accepted" ? t("installAccepted") : t("installDismissed"));
  } catch (error) {
    console.warn("Install prompt failed:", error);
    toast(t("installFailed"));
  }
  renderInstallState();
}
function showUpdateAvailable() {
  setHidden("#updateApp", false);
  if (updateNotified) return;
  updateNotified = true;
  toast(t("updateNotice"));
}
async function promptUpdate() {
  const waiting = swRegistration && swRegistration.waiting;
  if (!waiting) { setHidden("#updateApp", true); return; }
  const confirmed = await openDialog({
    title: t("updateTitle"),
    message: t("updateMessage"),
    details: [t("updateKeepsData")],
    confirmText: t("updateConfirm"),
    cancelText: t("updateLater")
  });
  if (!confirmed) return;
  updateReloadPending = true;
  waiting.postMessage({ type: "SKIP_WAITING" });
  window.setTimeout(() => {
    if (!updateReloadPending) return;
    updateReloadPending = false;
    toast(t("updateFailed"));
  }, UPDATE_RELOAD_TIMEOUT);
}
async function registerServiceWorker() {
  renderInstallState();
  renderConnectionStatus();
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register("./service-worker.js", { scope: "./", updateViaCache: "none" });
    swRegistration = registration;
    if (registration.waiting && navigator.serviceWorker.controller) showUpdateAvailable();
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state !== "installed" || !navigator.serviceWorker.controller) return;
        swRegistration = registration;
        showUpdateAvailable();
      });
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!updateReloadPending) return;
      updateReloadPending = false;
      window.location.reload();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL) return;
      lastUpdateCheck = Date.now();
      registration.update().catch(() => {});
    });
  } catch (error) {
    console.warn("Service worker registration failed:", error);
  }
}
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  renderInstallState();
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  renderInstallState();
  toast(t("installInstalled"));
});
window.addEventListener("online", () => renderConnectionStatus(true, true));
window.addEventListener("offline", () => renderConnectionStatus(true, false));
async function runStep(name, task) {
  try { await task(); }
  catch (error) { console.error(`[Optical Fit] Startup step "${name}" failed:`, error); }
}
async function init() {
  await runStep("database", async () => {
    try { await openDatabase(); }
    catch (error) { console.error(error); toast(t("dbUnavailable")); }
  });
  await runStep("preferences", loadPreferences);
  await runStep("sidebar", syncSidebarA11y);
  await runStep("events", bindEvents);
  await runStep("counts", updateCounts);
  await runStep("progress", renderSetupProgress);
  await runStep("connection", () => renderConnectionStatus());
  await runStep("install", renderInstallState);
  await runStep("serviceWorker", registerServiceWorker);
}
init();
