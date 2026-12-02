import { openDatabase, countRecords, saveSetting, getSetting } from "./database.js";
import { translations } from "./i18n.js";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const on = (selector, event, handler) => { const el = $(selector); if (el) el.addEventListener(event, handler); return el; };
const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
const setHidden = (selector, hidden) => { const el = $(selector); if (el) el.hidden = hidden; };
let language = "en", theme = "light", editingId = null, cachedFrames = [], currentPage = "dashboard";
let stats = { frames: 0, customers: 0, assessments: 0, materials: 0 };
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
function focusPageHeading() {
  const heading = currentPage === "dashboard" ? $("#dashboardHeading") : currentPage === "frames" ? $("#framesHeading") : $("#frameFormTitle");
  if (heading) heading.focus();
}
function pageTitleKey(page) {
  if (page === "frames") return "frames";
  if (page === "frame-form") return editingId ? "editFrame" : "addNewFrame";
  return "dashboard";
}
function updatePageHeading() {
  setText("#pageTitle", t(pageTitleKey(currentPage)));
  if (currentPage === "frame-form") setText("#frameFormTitle", t(pageTitleKey(currentPage)));
}
function renderStats() {
  setText("#frameCount", stats.frames);
  setText("#customerCount", stats.customers);
  setText("#assessmentCount", stats.assessments);
  setText("#materialCount", stats.materials);
  setText("#materialFoot", stats.materials > 0 ? t("materialsAvailable") : t("catalogEmpty"));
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
  } else {
    toast(t("pageComing")); showPage("dashboard"); return;
  }
  currentPage = page;
  updatePageHeading();
  $$(".nav-item[data-page]").forEach(el => {
    const active = el.dataset.page === page || (page === "frame-form" && el.dataset.page === "frames");
    el.classList.toggle("active", active);
    if (active) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
  });
  if (sidebarIsOpen()) setSidebarOpen(false);
  focusPageHeading();
}
async function getAllFrames() {
  const db = await openDatabase();
  return new Promise((resolve,reject) => {
    const tx = db.transaction("frames","readonly"), req = tx.objectStore("frames").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}
async function putFrame(frame) {
  const db = await openDatabase();
  return new Promise((resolve,reject) => {
    const tx = db.transaction("frames","readwrite");
    const req = tx.objectStore("frames").put(frame);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}
async function deleteFrame(id) {
  const db = await openDatabase();
  return new Promise((resolve,reject) => {
    const tx = db.transaction("frames","readwrite");
    tx.objectStore("frames").delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}
async function updateCounts() {
  try {
    const [frames,customers,assessments,materials] = await Promise.all([
      countRecords("frames"),countRecords("customers"),countRecords("assessments"),countRecords("materials")
    ]);
    stats = { frames, customers, assessments, materials };
    renderStats();
  } catch (error) { console.error(error); }
}
function framePd(frame) { return Number(frame.a) + Number(frame.dbl); }
function frameSize(frame) { return `${Number(frame.a)}□${Number(frame.dbl)}${frame.b ? `-${Number(frame.b)}` : ""}${frame.temple ? `–${Number(frame.temple)}` : ""}`; }
function escapeHtml(value="") { return String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch])); }
const SHAPE_KEYS = { round:"shapeRound", rectangle:"shapeRectangle", oval:"shapeOval", square:"shapeSquare", "cat-eye":"shapeCatEye", aviator:"shapeAviator", geometric:"shapeGeometric", other:"shapeOther" };
function shapeLabel(value) { const key = SHAPE_KEYS[value]; return key ? t(key) : (value || "—"); }
function sourceLabel(source) {
  const map = {"traced":t("frameTracer"),"manufacturer":t("manufacturerData"),"manual-measurement":t("manualMeasurement"),"estimated":t("estimatedGeometry"),"not-entered":t("notEntered")};
  return map[source] || t("unknown");
}
async function renderFrames() {
  if (!$("#framesTableBody")) return;
  try { cachedFrames = await getAllFrames(); } catch(e) { console.error(e); return; }
  const query = ($("#frameSearch")?.value || "").trim().toLowerCase();
  const shape = $("#shapeFilter")?.value || "";
  const sort = $("#sortFrames")?.value || "newest";
  let rows = cachedFrames.filter(f => (!shape || f.shape === shape) && (!query || [f.code,f.brand,f.model,f.color,frameSize(f)].join(" ").toLowerCase().includes(query)));
  if (sort === "code") rows.sort((a,b) => a.code.localeCompare(b.code));
  else if (sort === "pd") rows.sort((a,b) => framePd(a)-framePd(b));
  else rows.sort((a,b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  const results = $("#frameResults");
  if (results) results.innerHTML = `<bdi>${rows.length}</bdi> ${escapeHtml(t("frameSavedCount"))}`;
  $("#framesTableWrap")?.classList.toggle("is-empty", rows.length === 0);
  setHidden("#emptyFrames", rows.length !== 0);
  const tableBody = $("#framesTableBody");
  if (tableBody) tableBody.innerHTML = rows.map(f => `<tr>
    <td><span class="frame-code">${escapeHtml(f.code)}</span></td>
    <td>${escapeHtml([f.brand,f.model].filter(Boolean).join(" / ") || "—")}<span class="sub-cell">${escapeHtml(f.color || "")}</span></td>
    <td><span dir="ltr">${escapeHtml(frameSize(f))}</span></td><td><span dir="ltr">${framePd(f).toFixed(1)} mm</span></td>
    <td><span dir="ltr">${f.ed ? `${Number(f.ed).toFixed(1)} mm` : "—"}</span><span class="sub-cell"><span class="source-tag ${["traced","manufacturer","manual-measurement"].includes(f.edSource) ? "confirmed" : ""}">${escapeHtml(sourceLabel(f.edSource))}</span></span></td>
    <td>${escapeHtml(shapeLabel(f.shape))}</td>
    <td><div class="table-actions"><button data-action="edit" data-id="${f.id}">${t("editFrame")}</button><button data-action="duplicate" data-id="${f.id}">${t("duplicate")}</button><button data-action="delete" data-id="${f.id}">${t("delete")}</button></div></td>
  </tr>`).join("");
  await updateCounts();
}
async function openFrameForm(frame=null) {
  const form = $("#frameForm");
  if (!form) { toast(t("pageComing")); return; }
  if (!cachedFrames.length) {
    try { cachedFrames = await getAllFrames(); } catch (error) { console.warn("Frames could not be loaded:", error); }
  }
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
}
async function handleFrameSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget, data = Object.fromEntries(new FormData(form).entries());
  for (const key of ["a","b","dbl","temple","ed","price","quantity"]) data[key] = data[key] === "" ? null : Number(data[key]);
  if (!data.code?.trim() || !(data.a > 0) || !(data.b > 0) || !(data.dbl > 0)) { toast(t("requiredFields")); return; }
  if ([data.a,data.b,data.dbl].some(v => !Number.isFinite(v) || v <= 0)) { toast(t("invalidDimensions")); return; }
  const duplicate = cachedFrames.find(f => f.code.toLowerCase() === data.code.trim().toLowerCase() && f.id !== editingId);
  if (duplicate) { toast(t("codeExists")); return; }
  data.code = data.code.trim(); data.createdAt = editingId ? cachedFrames.find(f=>f.id===editingId)?.createdAt : new Date().toISOString(); data.updatedAt = new Date().toISOString();
  if (editingId) data.id = editingId;
  try { await putFrame(data); } catch (error) { console.error(error); toast(t("saveFailed")); return; }
  toast(editingId ? t("updatedFrame") : t("savedFrame"));
  editingId = null; await renderFrames(); showPage("frames");
}
async function handleTableAction(event) {
  const button = event.target.closest("button[data-action]"); if (!button) return;
  const id = Number(button.dataset.id), frame = cachedFrames.find(f=>f.id===id); if (!frame) return;
  if (button.dataset.action === "edit") openFrameForm(frame);
  if (button.dataset.action === "duplicate") {
    const copy = {...frame}; delete copy.id; copy.code = `${frame.code}-COPY`; copy.createdAt = new Date().toISOString(); copy.updatedAt = copy.createdAt;
    if (cachedFrames.some(f=>f.code.toLowerCase()===copy.code.toLowerCase())) copy.code = `${frame.code}-COPY-${Date.now().toString().slice(-4)}`;
    try { await putFrame(copy); toast(t("duplicateFrame")); await renderFrames(); } catch (error) { console.error(error); toast(t("saveFailed")); }
  }
  if (button.dataset.action === "delete" && confirm(t("confirmDelete"))) {
    try { await deleteFrame(id); toast(t("deletedFrame")); await renderFrames(); } catch (error) { console.error(error); toast(t("saveFailed")); }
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
function bindEvents() {
  on("#languageButton", "click", async()=>{language=language==="en"?"ar":"en";applyLanguage();writePreferenceMirror();await persist("language",language);});
  on("#themeButton", "click", async()=>{theme=theme==="light"?"dark":"light";applyTheme();writePreferenceMirror();await persist("theme",theme);});
  on("#menuButton", "click", () => {
    const next = !sidebarIsOpen();
    setSidebarOpen(next);
    if (next) { const first = $("#sidebar .nav-item.active") || $("#sidebar .nav-item"); if (first) first.focus(); }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && sidebarIsOpen()) setSidebarOpen(false, true);
  });
  if (typeof MOBILE_QUERY.addEventListener === "function") MOBILE_QUERY.addEventListener("change", syncSidebarA11y);
  else if (typeof MOBILE_QUERY.addListener === "function") MOBILE_QUERY.addListener(syncSidebarA11y);
  $$("[data-page]").forEach(button=>button.addEventListener("click",()=>showPage(button.dataset.page)));
  on("#addFrameButton", "click",()=>openFrameForm());
  on("#emptyAddFrame", "click",()=>openFrameForm());
  on("#backToFrames", "click",()=>showPage("frames"));
  on("#cancelFrameForm", "click",()=>showPage("frames"));
  on("#frameForm", "submit", handleFrameSubmit);
  const form = $("#frameForm");
  if (form) ["a","b","dbl"].forEach(name => { const field = form.elements[name]; if (field) field.addEventListener("input", updateGeometryPreview); });
  on("#framesTableBody", "click", handleTableAction);
  on("#frameSearch", "input", renderFrames);
  on("#shapeFilter", "change", renderFrames);
  on("#sortFrames", "change", renderFrames);
}
async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try { await navigator.serviceWorker.register("./service-worker.js"); } catch(error) { console.warn("Service worker:",error); }
}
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
  await runStep("serviceWorker", registerServiceWorker);
}
init();
