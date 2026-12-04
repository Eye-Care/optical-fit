/* Phase 3B — database, transaction and revision-history tests in a real browser.
 * IndexedDB only exists in a browser, so these run in Chromium against the real
 * database module. They prove: atomic revision writes, stale-revision rejection,
 * rollback on failure, append-only history, restore, customer linkage/archival.
 * Run with: node --test tests/database.test.mjs */

import test from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, openApp, startServer } from "./support/harness.mjs";

test("prescription storage, atomic revisions and integrity", async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  let app;
  try {
    app = await openApp(browser, server.origin);
    const { page } = app;

    const result = await page.evaluate(async () => {
      const db = await import("/assets/js/database.js");
      const rules = await import("/assets/js/prescription-rules.js");
      await db.openDatabase();

      /* A throwaway profile: clear only this test's stores. */
      for (const store of ["customers", "prescriptions"]) {
        for (const record of await db.getAllRecords(store)) await db.deleteRecord(store, record.id);
      }

      const stamp = "2026-11-28T09:00:00.000Z";
      const customerId = await db.addRecord("customers", {
        name: "Nadia Al-Harbi", phone: "+966 55 123 4567", reference: "C-00001",
        archivedAt: null, createdAt: stamp, updatedAt: stamp
      });
      const otherId = await db.addRecord("customers", {
        name: "Omar Farouk", phone: "+966 55 765 4321", reference: "C-00002",
        archivedAt: null, createdAt: stamp, updatedAt: stamp
      });

      const built = rules.buildPrescription({
        customerId,
        date: "2026-11-28",
        type: "single-vision",
        prescriber: { name: "Dr. S. Karim", qualifications: "OD" },
        od: {
          sph: "-2.25", cyl: "-0.75", axis: "90", add: "",
          prism: { horizontal: { magnitude: "1", base: "BI" }, vertical: { magnitude: "0.5", base: "BU" } },
          va: "6/6"
        },
        os: { sph: "-2.00", cyl: "-0.50", axis: "85", add: "", prism: {}, va: "6/9" },
        pd: { mode: "monocular", distance: { od: "31.5", os: "32" } },
        notes: "First pair"
      });
      if (!built.valid) throw new Error(`fixture invalid: ${JSON.stringify(built.errors)}`);

      /* create: addRecord then the derived reference in a second write, exactly
         as the app does. */
      const id = await db.addRecord("prescriptions", {
        ...built.record, revision: 1, history: [], supersedes: null,
        createdAt: stamp, updatedAt: stamp
      });
      const created = await db.getRecord("prescriptions", id);
      created.reference = rules.prescriptionReference(id);
      await db.putRecord("prescriptions", created);

      const all = await db.getAllRecords("prescriptions");
      const forCustomer = rules.prescriptionsForCustomer(all, customerId);
      const forOther = rules.prescriptionsForCustomer(all, otherId);

      /* correction through one transaction */
      const correctedValues = rules.prescriptionValues({
        ...built.record, od: { ...built.record.od, sph: -2.5 }, notes: "Corrected"
      });
      const rev2 = await db.reviseRecord("prescriptions", id, 1, current =>
        rules.applyCorrectionRecord(current, correctedValues, { note: "typo", now: "2026-12-01T10:00:00.000Z" }));

      const afterCorrection = await db.getRecord("prescriptions", id);

      /* stale expectedRevision must be rejected and change nothing */
      let stale = null;
      try {
        await db.reviseRecord("prescriptions", id, 1, current =>
          rules.applyCorrectionRecord(current, correctedValues, { now: "2026-12-01T11:00:00.000Z" }));
      } catch (error) {
        stale = { name: error.name, actual: error.actualRevision, expected: error.expectedRevision, message: error.message };
      }
      const afterStale = await db.getRecord("prescriptions", id);

      /* a failing revise() aborts the whole transaction */
      const beforeFailure = JSON.stringify(afterStale);
      let failure = null;
      try {
        await db.reviseRecord("prescriptions", id, 2, () => { throw new Error("injected failure"); });
      } catch (error) {
        failure = { name: error.name, message: error.message };
      }
      const afterFailure = await db.getRecord("prescriptions", id);

      /* a revise() that returns nothing is rejected too */
      let empty = null;
      try {
        await db.reviseRecord("prescriptions", id, 2, () => null);
      } catch (error) {
        empty = error.message;
      }
      const afterEmpty = await db.getRecord("prescriptions", id);

      /* a missing record is a conflict, not a silent insert */
      let missing = null;
      try {
        await db.reviseRecord("prescriptions", 99999, 1, current => current);
      } catch (error) {
        missing = error.name;
      }

      /* restore revision 1 as revision 3 */
      const historyPrefix = JSON.stringify(afterEmpty.history);
      const rev3 = await db.reviseRecord("prescriptions", id, 2, current =>
        rules.applyRestoreRecord(current, 1, { now: "2026-12-02T10:00:00.000Z" }));
      const restored = await db.getRecord("prescriptions", id);

      /* archive keeps the prescription linked and readable */
      const storedCustomer = await db.getRecord("customers", customerId);
      await db.putRecord("customers", { ...storedCustomer, archivedAt: "2026-12-03T08:00:00.000Z" });
      const customersAfterArchive = await db.getAllRecords("customers");
      const linkAfterArchive = rules.prescriptionsForCustomer(await db.getAllRecords("prescriptions"), customerId).length;
      const issueAfterArchive = rules.prescriptionCustomerIssue(customersAfterArchive, customerId);
      const restoredCustomer = await db.getRecord("customers", customerId);
      await db.putRecord("customers", { ...restoredCustomer, archivedAt: null });
      const issueAfterRestore = rules.prescriptionCustomerIssue(await db.getAllRecords("customers"), customerId);

      return {
        created: {
          id,
          reference: created.reference,
          revision: created.revision,
          historyLength: Array.isArray(created.history) ? created.history.length : null,
          odSph: created.od.sph,
          osSph: created.os.sph,
          prismH: created.od.prism.horizontal,
          prismV: created.od.prism.vertical,
          pd: created.pd
        },
        forCustomer: forCustomer.length,
        forOther: forOther.length,
        forUnknownCustomer: rules.prescriptionsForCustomer(all, 4242).length,
        corrected: {
          revision: rev2.revision,
          currentSph: afterCorrection.od.sph,
          notes: afterCorrection.notes,
          historyLength: afterCorrection.history.length,
          snapshotRevision: afterCorrection.history[0].revision,
          snapshotSph: afterCorrection.history[0].values.od.sph,
          snapshotSavedBy: afterCorrection.history[0].savedBy,
          snapshotNote: afterCorrection.history[0].note,
          referenceKept: afterCorrection.reference === created.reference,
          customerKept: afterCorrection.customerId === customerId
        },
        stale,
        afterStale: { revision: afterStale.revision, historyLength: afterStale.history.length, odSph: afterStale.od.sph },
        failure,
        failureUnchanged: JSON.stringify(afterFailure) === beforeFailure,
        emptyRevisionError: empty,
        emptyRevisionUnchanged: JSON.stringify(afterEmpty) === beforeFailure,
        missingRecordConflict: missing,
        restored: {
          revision: restored.revision,
          currentSph: restored.od.sph,
          notes: restored.notes,
          historyLength: restored.history.length,
          historyPrefixIntact: JSON.stringify(restored.history.slice(0, afterEmpty.history.length)) === historyPrefix,
          lastSavedBy: restored.history[restored.history.length - 1].savedBy,
          lastNote: restored.history[restored.history.length - 1].note,
          rev3Reference: rev3.reference
        },
        archive: {
          linkAfterArchive,
          issueAfterArchive,
          issueAfterRestore,
          stackedRevision: restored.revision
        }
      };
    });

    assert.equal(result.created.reference, "RX-00001");
    assert.equal(result.created.revision, 1);
    assert.equal(result.created.historyLength, 0);
    assert.equal(result.created.odSph, -2.25);
    assert.equal(result.created.osSph, -2);
    assert.deepEqual(result.created.prismH, { magnitude: 1, base: "BI" });
    assert.deepEqual(result.created.prismV, { magnitude: 0.5, base: "BU" });
    assert.equal(result.created.pd.mode, "monocular");
    assert.equal(result.created.pd.distance.od, 31.5);
    assert.equal(result.created.pd.distance.binocular, null);

    assert.equal(result.forCustomer, 1, "the prescription belongs to its own customer");
    assert.equal(result.forOther, 0, "another customer sees none of it");
    assert.equal(result.forUnknownCustomer, 0);

    assert.equal(result.corrected.revision, 2);
    assert.equal(result.corrected.currentSph, -2.5);
    assert.equal(result.corrected.notes, "Corrected");
    assert.equal(result.corrected.historyLength, 1);
    assert.equal(result.corrected.snapshotRevision, 1);
    assert.equal(result.corrected.snapshotSph, -2.25);
    assert.equal(result.corrected.snapshotSavedBy, "edit");
    assert.equal(result.corrected.snapshotNote, "typo");
    assert.equal(result.corrected.referenceKept, true);
    assert.equal(result.corrected.customerKept, true);

    assert.equal(result.stale.name, "RevisionConflict");
    assert.equal(result.stale.actual, 2);
    assert.equal(result.stale.expected, 1);
    assert.equal(result.afterStale.revision, 2, "a stale write leaves the revision untouched");
    assert.equal(result.afterStale.historyLength, 1);
    assert.equal(result.afterStale.odSph, -2.5);

    assert.equal(result.failure.message, "injected failure");
    assert.equal(result.failureUnchanged, true, "an aborted revision leaves no partial write");
    assert.match(result.emptyRevisionError, /no record/i);
    assert.equal(result.emptyRevisionUnchanged, true);
    assert.equal(result.missingRecordConflict, "RevisionConflict");

    assert.equal(result.restored.revision, 3);
    assert.equal(result.restored.currentSph, -2.25, "restore brings back the chosen revision's values");
    assert.equal(result.restored.notes, "First pair");
    assert.equal(result.restored.historyLength, 2);
    assert.equal(result.restored.historyPrefixIntact, true, "earlier history entries are byte-identical");
    assert.equal(result.restored.lastSavedBy, "restore");
    assert.match(result.restored.lastNote, /restored revision 1/);
    assert.equal(result.restored.rev3Reference, result.created.reference);

    assert.equal(result.archive.linkAfterArchive, 1);
    assert.equal(result.archive.issueAfterArchive, "archived");
    assert.equal(result.archive.issueAfterRestore, null);
    assert.equal(app.errors.length, 0, `page errors: ${app.errors.join(" | ")}`);
  } finally {
    if (app) await app.context.close();
    await browser.close();
    await server.close();
  }
});
