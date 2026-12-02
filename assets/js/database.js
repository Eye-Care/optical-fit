const DB_NAME = "optical-fit-db";
const DB_VERSION = 1;
const STORES = ["frames","customers","prescriptions","materials","lens_products","laboratories","assessments","settings","backups"];

let connection = null;
let opening = null;

function requestError(request) {
  return request.error || new Error("The local database request failed.");
}

/**
 * Opens (and caches) a single connection. The schema is intentionally unchanged
 * from version 1: existing installs keep their records, and no upgrade is forced.
 */
export function openDatabase() {
  if (connection) return Promise.resolve(connection);
  if (opening) return opening;
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("IndexedDB is not available in this browser."));
  }
  opening = new Promise((resolve, reject) => {
    let request;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); }
    catch (error) { opening = null; reject(error); return; }

    request.onupgradeneeded = () => {
      const db = request.result;
      try {
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            const store = db.createObjectStore(name, { keyPath: "id", autoIncrement: true });
            store.createIndex("createdAt", "createdAt", { unique: false });
          }
        }
      } catch (error) {
        // Never leave a half-built schema: abort the upgrade and report it.
        try { request.transaction.abort(); } catch (abortError) { /* already aborted */ }
        opening = null;
        reject(error);
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      connection = db;
      opening = null;
      // Another tab wants to upgrade: release our connection and stop caching it.
      db.onversionchange = () => { db.close(); connection = null; };
      db.onclose = () => { connection = null; };
      resolve(db);
    };

    request.onerror = () => { opening = null; reject(requestError(request)); };
    request.onblocked = () => {
      opening = null;
      reject(new Error("The local database is blocked by another open tab. Close other tabs and try again."));
    };
  });
  return opening;
}

export function closeDatabase() {
  if (connection) { connection.close(); connection = null; }
}

async function withTransaction(storeNames, mode, work) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(storeNames, mode); }
    catch (error) { connection = null; reject(error); return; }

    let result;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error || new Error("The database transaction failed."));
    };

    tx.oncomplete = () => { if (!settled) { settled = true; resolve(result); } };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);

    try { work(tx, value => { result = value; }); }
    catch (error) {
      try { tx.abort(); } catch (abortError) { /* already aborted */ }
      fail(error);
    }
  });
}

export async function getAllRecords(storeName) {
  return withTransaction(storeName, "readonly", (tx, set) => {
    const request = tx.objectStore(storeName).getAll();
    request.onsuccess = () => set(request.result || []);
  });
}

export async function countRecords(storeName) {
  return withTransaction(storeName, "readonly", (tx, set) => {
    const request = tx.objectStore(storeName).count();
    request.onsuccess = () => set(request.result);
  });
}

export async function getRecord(storeName, id) {
  return withTransaction(storeName, "readonly", (tx, set) => {
    const request = tx.objectStore(storeName).get(id);
    request.onsuccess = () => set(request.result);
  });
}

export async function putRecord(storeName, value) {
  return withTransaction(storeName, "readwrite", (tx, set) => {
    const request = tx.objectStore(storeName).put(value);
    request.onsuccess = () => set(request.result);
  });
}

export async function addRecord(storeName, value) {
  return withTransaction(storeName, "readwrite", (tx, set) => {
    const request = tx.objectStore(storeName).add(value);
    request.onsuccess = () => set(request.result);
  });
}

export async function addRecords(storeName, values) {
  if (!values.length) return 0;
  return withTransaction(storeName, "readwrite", tx => {
    const store = tx.objectStore(storeName);
    values.forEach(value => store.add(value));
  }).then(() => values.length);
}

export async function deleteRecord(storeName, id) {
  return withTransaction(storeName, "readwrite", tx => {
    tx.objectStore(storeName).delete(id);
  });
}

export async function saveSetting(key, value) {
  return withTransaction("settings", "readwrite", tx => {
    tx.objectStore("settings").put({ id: key, value, updatedAt: new Date().toISOString() });
  }).then(() => true);
}

export async function getSetting(key) {
  return withTransaction("settings", "readonly", (tx, set) => {
    const request = tx.objectStore("settings").get(key);
    request.onsuccess = () => set(request.result?.value);
  });
}

export async function addBackup(record) {
  return addRecord("backups", { ...record, createdAt: new Date().toISOString() });
}
