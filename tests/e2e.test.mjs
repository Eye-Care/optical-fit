/* Phase 3B — end-to-end UI workflow test in Chromium.
 * Drives the real application: customer → prescription → validation → correction
 * → revision history → restore → archive → blocked delete → reload → Arabic/RTL.
 * Run with: node --test tests/e2e.test.mjs */

import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, openApp, startServer } from "./support/harness.mjs";

const visible = (page, selector) => page.waitForSelector(selector, { state: "visible", timeout: 15000 });
const hidden = (page, selector) => page.waitForSelector(selector, { state: "hidden", timeout: 15000 });
const text = async (page, selector) => (await page.locator(selector).textContent())?.trim() ?? "";

async function fill(page, field, value) {
  const selector = `#prescriptionForm [data-field="${field}"]`;
  await visible(page, selector);
  await page.fill(selector, value);
}

test("complete prescription workflow through the interface", async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  let app;
  try {
    app = await openApp(browser, server.origin);
    const { page } = app;

    /* --- 1. create a customer through the existing Phase 3A interface --- */
    await page.click('[data-page="customers"]');
    await visible(page, "#customersPage");
    await page.click("#addCustomerButton");
    await visible(page, "#customerFormPage");
    await page.fill('#customerForm [name="name"]', "Nadia Al-Harbi");
    await page.fill('#customerForm [name="phone"]', "+966 55 123 4567");
    await page.click('#customerForm button[type="submit"]');
    await visible(page, "#customerProfilePage");
    assert.match(await text(page, "#customerProfileHeading"), /Nadia Al-Harbi/);
    assert.match(await text(page, "#customerProfileReference"), /^C-00001$/);

    /* the profile offers the prescription section and a clear action */
    await visible(page, "#customerPrescriptionsPanel");
    await visible(page, "#newPrescriptionFromProfile");
    await visible(page, "#emptyCustomerPrescriptions");

    /* --- 2. invalid input is refused, values stay on screen --- */
    await page.click("#newPrescriptionFromProfile");
    await visible(page, "#prescriptionFormPage");
    assert.match(await text(page, "#prescriptionFormCustomer"), /Nadia Al-Harbi/);
    await fill(page, "od.sph", "two");
    await page.click('#prescriptionForm button[type="submit"]');
    await visible(page, '#prescriptionForm [data-error="od.sph"]');
    assert.match(await text(page, '#prescriptionForm [data-error="od.sph"]'), /number/i);
    await visible(page, "#prescriptionFormError");
    assert.equal(await page.inputValue('#prescriptionForm [data-field="od.sph"]'), "two", "the typed value is preserved");

    /* --- 3. create a valid prescription with both eyes, prism and PD --- */
    await fill(page, "prescriber.name", "Dr. S. Karim");
    await fill(page, "od.sph", "-2.25");
    await fill(page, "od.cyl", "-0.75");
    await fill(page, "od.axis", "90");
    await fill(page, "od.prism.horizontal.magnitude", "1");
    await page.selectOption('#prescriptionForm [data-field="od.prism.horizontal.base"]', "BI");
    await fill(page, "od.prism.vertical.magnitude", "0.5");
    await page.selectOption('#prescriptionForm [data-field="od.prism.vertical.base"]', "BU");
    await fill(page, "os.sph", "-2.00");
    await fill(page, "os.cyl", "-0.50");
    await fill(page, "os.axis", "85");
    await fill(page, "pd.distance.od", "31.5");
    await fill(page, "pd.distance.os", "32");
    await fill(page, "notes", "First pair");

    await page.click('#prescriptionForm button[type="submit"]');
    await visible(page, "#prescriptionViewPage");
    const reference = await text(page, "#prescriptionViewHeading");
    assert.match(reference, /^RX-0000\d$/);
    assert.equal(await text(page, "#prescriptionViewRevision"), "Current");

    const eyes = await text(page, "#prescriptionEyesBlock");
    assert.match(eyes, /-2\.25/, "right eye sphere");
    assert.match(eyes, /-2\.00/, "left eye sphere is independent");
    assert.match(eyes, /90°/, "axis is printed with its degree sign");
    assert.match(eyes, /1\.00Δ BI/, "horizontal prism keeps its own base");
    assert.match(eyes, /0\.50Δ BU/, "vertical prism keeps its own base");
    assert.ok(await page.locator('#prescriptionEyesBlock td[dir="ltr"]').count() >= 8, "values are isolated LTR");
    const pdBlock = await text(page, "#prescriptionPdBlock");
    assert.match(pdBlock, /31\.5/);
    assert.match(pdBlock, /32/);
    const derived = await text(page, "#prescriptionDerivedBlock");
    assert.match(derived, /Spherical equivalent/i);
    assert.match(derived, /-2\.63/, "spherical equivalent of -2.25/-0.75 is -2.63");
    assert.match(derived, /-3\.00/, "the perpendicular meridian is -3.00");
    assert.match(derived, /not a clinical approval/i);

    /* --- 4. correct it: the confirmation dialog lists the change --- */
    await page.click("#correctPrescription");
    await visible(page, "#prescriptionFormPage");
    await fill(page, "od.sph", "-2.50");
    await fill(page, "correctionNote", "typo on the paper");
    await page.click('#prescriptionForm button[type="submit"]');
    await page.waitForSelector("#dialogBackdrop:not([hidden])", { timeout: 10000 });
    const details = await text(page, "#dialogDetails");
    assert.match(details, /-2\.25 → -2\.50/, "the dialog shows before and after");
    await page.click("#dialogConfirm");
    await visible(page, "#prescriptionViewPage");
    await page.waitForFunction(() => /Revision 2/.test(document.querySelector("#prescriptionViewRevision")?.textContent || ""));
    assert.match(await text(page, "#prescriptionEyesBlock"), /-2\.50/);

    /* --- 5. revision history keeps revision 1 intact --- */
    await page.click("#viewRevisionHistory");
    await visible(page, "#prescriptionHistoryPage");
    assert.equal(await page.locator("#prescriptionHistoryList .revision-panel").count(), 2);
    const firstPanel = await text(page, "#prescriptionHistoryList .revision-panel.is-current");
    assert.match(firstPanel, /Revision 2/);
    const oldPanel = await text(page, "#prescriptionHistoryList .revision-panel:nth-child(2)");
    assert.match(oldPanel, /Revision 1/);
    assert.match(oldPanel, /-2\.25/, "the previous revision still holds its own values");
    assert.match(oldPanel, /typo on the paper/, "the correction note is stored with the revision");

    /* --- 6. restore revision 1 as a new revision --- */
    await page.click('#prescriptionHistoryList button[data-action="restore"]');
    await page.waitForSelector("#dialogBackdrop:not([hidden])", { timeout: 10000 });
    assert.match(await text(page, "#dialogMessage"), /Revision 1.*new revision \(3\)/s);
    await page.click("#dialogConfirm");
    await visible(page, "#prescriptionViewPage");
    await page.waitForFunction(() => /Revision 3/.test(document.querySelector("#prescriptionViewRevision")?.textContent || ""));
    assert.match(await text(page, "#prescriptionEyesBlock"), /-2\.25/, "restored values are current again");

    /* history is append-only: three revisions are still listed */
    await page.click("#viewRevisionHistory");
    await visible(page, "#prescriptionHistoryPage");
    assert.equal(await page.locator("#prescriptionHistoryList .revision-panel").count(), 3);

    /* --- 7. back to the customer: the prescription is listed there --- */
    await page.click("#backToPrescriptionView");
    await visible(page, "#prescriptionViewPage");
    await page.click("#backToCustomerFromPrescription");
    await visible(page, "#customerProfilePage");
    assert.equal(await page.locator("#customerPrescriptionsBody tr").count(), 1);
    assert.match(await text(page, "#customerPrescriptionsCount"), /1 prescription/);
    assert.match(await text(page, "#customerPrescriptionsLatest"), /Latest:/);

    /* --- 8. archiving keeps the prescription available --- */
    await page.click("#archiveCustomer");
    await page.waitForSelector("#dialogBackdrop:not([hidden])", { timeout: 10000 });
    await page.click("#dialogConfirm");
    await visible(page, "#customerArchivedPrescriptionNote");
    assert.equal(await page.locator("#customerPrescriptionsBody tr").count(), 1, "history survives archiving");
    await assert.rejects(page.waitForSelector("#newPrescriptionFromProfile", { state: "visible", timeout: 1000 }));

    /* --- 9. deletion is refused while prescriptions exist --- */
    await page.click("#deleteCustomer");
    await page.waitForSelector("#dialogBackdrop:not([hidden])", { timeout: 10000 });
    assert.equal(await text(page, "#dialogTitle"), "Customer has prescriptions");
    await page.click("#dialogCancel");
    await hidden(page, "#dialogBackdrop");
    await visible(page, "#customerProfilePage");

    /* --- 10. records survive a reload --- */
    await page.reload({ waitUntil: "load" });
    await visible(page, "#pageContent");
    await page.waitForFunction(() => document.querySelector("#prescriptionCount")?.textContent === "1");
    assert.equal(await text(page, "#prescriptionCount"), "1", "the dashboard counts prescriptions");
    await page.click('[data-page="prescriptions"]');
    await visible(page, "#prescriptionsPage");
    assert.equal(await page.locator("#prescriptionsTableBody tr").count(), 1);
    assert.match(await text(page, "#prescriptionsTableBody"), /RX-0000/);

    /* search and filter */
    await page.fill("#prescriptionSearch", "nothing-matches-this");
    await page.waitForFunction(() => document.querySelectorAll("#prescriptionsTableBody tr").length === 0);
    await visible(page, "#emptyPrescriptions");
    assert.match(await text(page, "#emptyPrescriptionsTitle"), /No prescriptions match/);
    await page.fill("#prescriptionSearch", "");
    await page.waitForFunction(() => document.querySelectorAll("#prescriptionsTableBody tr").length === 1);
    await page.selectOption("#prescriptionTypeFilter", "progressive");
    await page.waitForFunction(() => document.querySelectorAll("#prescriptionsTableBody tr").length === 0);
    await page.selectOption("#prescriptionTypeFilter", "single-vision");
    await page.waitForFunction(() => document.querySelectorAll("#prescriptionsTableBody tr").length === 1);

    /* --- 10b. restoring the customer makes the records actionable again --- */
    await page.click('[data-page="customers"]');
    await visible(page, "#customersPage");
    await page.selectOption("#customerFilter", "all");
    await page.waitForFunction(() => document.querySelectorAll("#customersTableBody tr").length === 1);
    await page.click('#customersTableBody button[data-action="open"]');
    await visible(page, "#customerProfilePage");
    await page.click("#archiveCustomer");
    await visible(page, "#newPrescriptionFromProfile");
    assert.equal(await page.locator("#customerPrescriptionsBody tr").count(), 1);

    /* the global "New prescription" action lets the operator choose a customer */
    await page.click('[data-page="prescriptions"]');
    await visible(page, "#prescriptionsPage");
    await page.click("#addPrescriptionButton");
    await visible(page, "#prescriptionFormPage");
    assert.equal(await page.locator('#prescriptionForm [data-field="customerId"]').isEnabled(), true);
    assert.equal(await page.locator('#prescriptionForm [data-field="customerId"] option').count(), 1);
    await page.click("#cancelPrescriptionForm");
    await visible(page, "#prescriptionsPage");

    /* --- 11. Arabic + RTL keeps values LTR and the layout intact --- */
    await page.click('[data-page="dashboard"]');
    await page.click("#languageButton");
    await page.waitForFunction(() => document.documentElement.dir === "rtl");
    assert.equal(await page.getAttribute("html", "lang"), "ar");
    await page.click('[data-page="prescriptions"]');
    await visible(page, "#prescriptionsPage");
    assert.equal(await text(page, "#prescriptionsHeading"), "الوصفات الطبية");
    await page.click('#prescriptionsTableBody button[data-action="open"]');
    await visible(page, "#prescriptionViewPage");
    const arabicEyes = await text(page, "#prescriptionEyesBlock");
    assert.match(arabicEyes, /-2\.25/, "optical values stay Latin numerals in Arabic");
    assert.match(arabicEyes, /BI/, "prism base letters stay Latin in Arabic");
    assert.ok(await page.locator('#prescriptionEyesBlock td[dir="ltr"]').count() >= 8);

    /* --- 12. dark theme, then the narrow layout --- */
    await page.click("#themeButton");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await visible(page, "#menuButton");
    assert.equal(await page.locator("#menuButton").isVisible(), true);

    assert.deepEqual(app.errors, [], `page errors: ${app.errors.join(" | ")}`);
  } finally {
    if (app) await app.context.close();
    await browser.close();
    await server.close();
  }
});
