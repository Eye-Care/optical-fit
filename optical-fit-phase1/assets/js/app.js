import { openDatabase, countRecords, saveSetting, getSetting } from "./database.js";
import { translations } from "./i18n.js";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
let language = "en", theme = "light", editingId = null, cachedFrames = [];

function t(key) { return translations[language][key] ?? key; }
function toast(message) {
  const el = $("#toast"); el.textContent = message; el.classList.add("show");
  window.setTimeout(() => el.classList.remove("show"), 2500);
}
function applyLanguage() {
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  $$("[data-i18n]").forEach(el => { const key = el.dataset.i18n; if (translations[language][key]) el.textContent = t(key); });
  $$("[data-i18n-placeholder]").forEach(el => { const key = el.dataset.i18nPlaceholder; if (translations[language][key]) el.placeholder = t(key); });
  $("#languageButton").textContent = language === "en" ? "ع" : "EN";
  $("#todayLabel").textContent = new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en", {weekday:"short",day:"numeric",month:"short",year:"numeric"}).format(new Date());
  document.title = language === "ar" ? "Optical Fit — التوافق البصري" : "Optical Fit";
  renderFrames();
}
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $("#themeButton").textContent = theme === "light" ? "☾" : "☀";
  $("#themeButton").title = theme === "light" ? "Switch to dark theme" : "Switch to light theme";
}
function showPage(page) {
  $("#pageContent").querySelectorAll(":scope > .module-page, :scope > .welcome-row, :scope > .stats-grid, :scope > .content-grid, :scope > .notice-panel, :scope > .footer").forEach(el => el.hidden = true);
  if (page === "dashboard") {
    $("#pageContent").querySelectorAll(":scope > .welcome-row, :scope > .stats-grid, :scope > .content-grid, :scope > .notice-panel, :scope > .footer").forEach(el => el.hidden = false);
    $("#pageTitle").textContent = t("dashboard");
  } else if (page === "frames") {
    $("#framesPage").hidden = false; $("#pageTitle").textContent = t("frames"); renderFrames();
  } else if (page === "frame-form") {
    $("#frameFormPage").hidden = false; $("#pageTitle").textContent = editingId ? t("editFrame") : t("addNewFrame");
  } else {
    toast(t("pageComing")); showPage("dashboard"); return;
  }
  $$(".nav-item[data-page]").forEach(el => el.classList.toggle("active", el.dataset.page === page || (page === "frame-form" && el.dataset.page === "frames")));
  $("#sidebar").classList.remove("open");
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
    $("#frameCount").textContent = frames; $("#customerCount").textContent = customers;
    $("#assessmentCount").textContent = assessments; $("#materialCount").textContent = materials || 11;
  } catch (error) { console.error(error); }
}
function framePd(frame) { return Number(frame.a) + Number(frame.dbl); }
function frameSize(frame) { return `${Number(frame.a)}□${Number(frame.dbl)}${frame.b ? `-${Number(frame.b)}` : ""}${frame.temple ? `–${Number(frame.temple)}` : ""}`; }
function escapeHtml(value="") { return String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch])); }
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
  $("#frameResults").textContent = `${rows.length} ${t("frameSavedCount")}`;
  $("#framesTableWrap").classList.toggle("is-empty", rows.length === 0);
  $("#emptyFrames").hidden = rows.length !== 0;
  $("#framesTableBody").innerHTML = rows.map(f => `<tr>
    <td><span class="frame-code">${escapeHtml(f.code)}</span></td>
    <td>${escapeHtml([f.brand,f.model].filter(Boolean).join(" / ") || "—")}<span class="sub-cell">${escapeHtml(f.color || "")}</span></td>
    <td>${escapeHtml(frameSize(f))}</td><td>${framePd(f).toFixed(1)} mm</td>
    <td>${f.ed ? `${Number(f.ed).toFixed(1)} mm` : "—"}<span class="sub-cell"><span class="source-tag ${["traced","manufacturer","manual-measurement"].includes(f.edSource) ? "confirmed" : ""}">${escapeHtml(sourceLabel(f.edSource))}</span></span></td>
    <td>${escapeHtml(f.shape)}</td>
    <td><div class="table-actions"><button data-action="edit" data-id="${f.id}">${t("editFrame")}</button><button data-action="duplicate" data-id="${f.id}">${t("duplicate")}</button><button data-action="delete" data-id="${f.id}">${t("delete")}</button></div></td>
  </tr>`).join("");
  await updateCounts();
}
function openFrameForm(frame=null) {
  editingId = frame?.id ?? null;
  const form = $("#frameForm"); form.reset();
  $("#frameFormTitle").textContent = editingId ? t("editFrame") : t("addNewFrame");
  if (frame) {
    for (const [key,value] of Object.entries(frame)) {
      const field = form.elements.namedItem(key);
      if (field && !["id","createdAt","updatedAt"].includes(key)) field.value = value ?? "";
    }
  } else { form.elements.quantity.value = 1; form.elements.edSource.value = "not-entered"; }
  updateGeometryPreview();
  showPage("frame-form");
}
function updateGeometryPreview() {
  const a = Number($("#frameForm").elements.a.value), b = Number($("#frameForm").elements.b.value), dbl = Number($("#frameForm").elements.dbl.value);
  $("#framePdOutput").value = a > 0 && dbl > 0 ? (a+dbl).toFixed(1) : "";
  $("#diagonalOutput").value = a > 0 && b > 0 ? Math.hypot(a,b).toFixed(1) : "";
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
  await putFrame(data);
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
    await putFrame(copy); toast(t("duplicateFrame")); await renderFrames();
  }
  if (button.dataset.action === "delete" && confirm(t("confirmDelete"))) { await deleteFrame(id); toast(t("deletedFrame")); await renderFrames(); }
}
async function loadPreferences() {
  try { language = (await getSetting("language")) || "en"; theme = (await getSetting("theme")) || "light"; }
  catch(error) { console.warn("Using defaults:",error); }
  applyLanguage(); applyTheme();
}
function bindEvents() {
  $("#languageButton").addEventListener("click", async()=>{language=language==="en"?"ar":"en";applyLanguage();await saveSetting("language",language);});
  $("#themeButton").addEventListener("click", async()=>{theme=theme==="light"?"dark":"light";applyTheme();await saveSetting("theme",theme);});
  $("#menuButton").addEventListener("click",()=>$("#sidebar").classList.toggle("open"));
  $$("[data-page]").forEach(button=>button.addEventListener("click",()=>showPage(button.dataset.page)));
  $("#addFrameButton").addEventListener("click",()=>openFrameForm());
  $("#emptyAddFrame").addEventListener("click",()=>openFrameForm());
  $("#backToFrames").addEventListener("click",()=>showPage("frames"));
  $("#cancelFrameForm").addEventListener("click",()=>showPage("frames"));
  $("#frameForm").addEventListener("submit",handleFrameSubmit);
  $("#frameForm").elements.a.addEventListener("input",updateGeometryPreview);
  $("#frameForm").elements.b.addEventListener("input",updateGeometryPreview);
  $("#frameForm").elements.dbl.addEventListener("input",updateGeometryPreview);
  $("#framesTableBody").addEventListener("click",handleTableAction);
  $("#frameSearch").addEventListener("input",renderFrames);
  $("#shapeFilter").addEventListener("change",renderFrames);
  $("#sortFrames").addEventListener("change",renderFrames);
}
async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try { await navigator.serviceWorker.register("./service-worker.js"); } catch(error) { console.warn("Service worker:",error); }
}
async function init() {
  try { await openDatabase(); } catch(error) { console.error(error); toast("Local database is unavailable in this browser."); }
  await loadPreferences(); bindEvents(); await updateCounts(); await registerServiceWorker();
}
init();
