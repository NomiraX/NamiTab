/* 本地壁纸来源句柄：只存于浏览器 IndexedDB，不上传。 */

import { t } from "./i18n.js";

const DB_NAME = "xitab-local";
const DB_VERSION = 1;
const STORE = "wallpaperRoots";
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: "id" });
          store.createIndex("addedAt", "addedAt");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error(t("error.dbOpen")));
      request.onblocked = () => reject(new Error(t("error.dbLocked")));
    });
  }
  return dbPromise;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionToPromise(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error(t("error.dbWrite")));
    transaction.onabort = () => reject(transaction.error || new Error(t("error.dbAbort")));
  });
}

export async function listWallpaperRoots() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const rows = await requestToPromise(tx.objectStore(STORE).getAll());
  return (rows || []).sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)));
}

export async function addWallpaperRoot(handle) {
  const db = await openDb();
  const record = {
    id: crypto.randomUUID(),
    name: handle.name || t("source.defaultName"),
    handle,
    addedAt: new Date().toISOString()
  };
  const tx = db.transaction(STORE, "readwrite");
  const done = transactionToPromise(tx);
  await Promise.all([requestToPromise(tx.objectStore(STORE).put(record)), done]);
  return record;
}

// Keep the index with its source so deleting a source deletes its cache atomically.
export async function saveWallpaperIndex(rootId, projects, scanStarted) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const request = store.get(rootId);
  request.onsuccess = () => {
    const root = request.result;
    if (root && !(root.scanStarted > scanStarted)) {
      store.put({ ...root, indexVersion: 7, projects, scanStarted });
    }
  };
  await transactionToPromise(tx);
}

export async function removeWallpaperRoot(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const done = transactionToPromise(tx);
  await Promise.all([requestToPromise(tx.objectStore(STORE).delete(id)), done]);
}

export async function clearWallpaperRoots() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const done = transactionToPromise(tx);
  await Promise.all([requestToPromise(tx.objectStore(STORE).clear()), done]);
}

export async function isSameRoot(handle, otherHandle) {
  if (!handle || !otherHandle) return false;
  if (typeof handle.isSameEntry === "function") {
    try { return await handle.isSameEntry(otherHandle); } catch { return false; }
  }
  return false;
}

export async function permissionForRoot(handle) {
  if (!handle) return "denied";
  if (typeof handle.queryPermission !== "function") return "granted";
  try { return await handle.queryPermission({ mode: "read" }); }
  catch { return "denied"; }
}

export async function requestPermissionForRoot(handle) {
  if (!handle) return "denied";
  if (typeof handle.requestPermission !== "function") return "granted";
  try { return await handle.requestPermission({ mode: "read" }); }
  catch { return "denied"; }
}

export async function pickWallpaperRoot() {
  if (typeof window.showDirectoryPicker !== "function") {
    const error = new Error(t("error.fsaUnsupported"));
    error.code = "FSA_UNSUPPORTED";
    throw error;
  }
  return window.showDirectoryPicker({
    id: "xitab-wallpaper-source",
    mode: "read"
  });
}
