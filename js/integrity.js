/* 快捷方式保险库：仅使用 chrome.storage.local，HMAC-SHA256 完整性签名。 */

import { base64ToBytes, bytesToBase64, sanitizeShortcutList } from "./util.js";
import { t } from "./i18n.js";

const VAULT_KEY = "shortcutVault";
const KEY_KEY = "vaultHmacKey";
const FORMAT = 1;
const MAX_SHORTCUTS = 200;

let cachedKey = null;
let keyLoadPromise = null;

function runtimeCompat() {
  return typeof chrome !== "undefined" && chrome.storage?.local;
}

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    if (!runtimeCompat()) { reject(new Error(t("error.storageUnavailable"))); return; }
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(result || {});
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    if (!runtimeCompat()) { reject(new Error(t("error.storageUnavailable"))); return; }
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function storageRemove(keys) {
  return new Promise((resolve, reject) => {
    if (!runtimeCompat()) { reject(new Error(t("error.storageUnavailable"))); return; }
    chrome.storage.local.remove(keys, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function withLock(name, callback) {
  if (navigator.locks?.request) {
    return navigator.locks.request(name, { mode: "exclusive" }, callback);
  }
  return callback();
}

/**
 * 规范化单个快捷方式。size 与 categories 是后加的字段，只有存在时才写入：
 * 这样旧版本写下的保险库（没有这些字段）仍然能通过签名校验。
 */
function canonicalShortcut(shortcut) {
  return {
    id: shortcut.id,
    title: shortcut.title,
    url: shortcut.url,
    icon: shortcut.icon,
    iconUrl: shortcut.iconUrl,
    createdAt: shortcut.createdAt,
    ...(shortcut.size ? { size: shortcut.size } : {}),
    ...(shortcut.category ? { category: shortcut.category } : {})
  };
}

/** 分类只保存有序的名称列表（含没有快捷方式的空分类），去重并丢掉空串。 */
function canonicalCategories(categories) {
  if (!categories || typeof categories !== "object" || !Array.isArray(categories.names)) return null;
  const names = [];
  for (const name of categories.names) {
    if (typeof name === "string" && name && !names.includes(name)) names.push(name);
  }
  return names.length ? { names } : null;
}

function canonicalPayload({ revision, updatedAt, shortcuts, categories }) {
  const cats = canonicalCategories(categories);
  return JSON.stringify({
    format: FORMAT,
    revision,
    updatedAt,
    shortcuts: shortcuts.map(canonicalShortcut),
    ...(cats ? { categories: cats } : {})
  });
}

async function importHmacKey(base64) {
  const raw = base64ToBytes(base64);
  if (raw.byteLength !== 32) throw new Error(t("error.keyLength"));
  return crypto.subtle.importKey(
    "raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}

async function getStoredKey() {
  if (cachedKey) return cachedKey;
  if (!keyLoadPromise) {
    keyLoadPromise = (async () => {
      const record = await storageGet(KEY_KEY);
      const value = record[KEY_KEY];
      if (!value || typeof value.value !== "string") return null;
      cachedKey = await importHmacKey(value.value);
      return cachedKey;
    })().finally(() => { keyLoadPromise = null; });
  }
  return keyLoadPromise;
}

async function createAndStoreKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = bytesToBase64(bytes);
  const key = await importHmacKey(encoded);
  await storageSet({ [KEY_KEY]: { version: 1, value: encoded, createdAt: new Date().toISOString() } });
  cachedKey = key;
  return key;
}

async function getKeyForWrite() {
  return (await getStoredKey()) || createAndStoreKey();
}

function decodeEnvelope(value) {
  if (!value || typeof value !== "object") return null;
  if (value.format !== FORMAT) return null;
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) return null;
  if (typeof value.updatedAt !== "string" || Number.isNaN(Date.parse(value.updatedAt))) return null;
  if (typeof value.signature !== "string" || value.signature.length < 20) return null;
  if (!Array.isArray(value.shortcuts)) return null;
  return value;
}

function invalidResult(raw, reason) {
  return { status: "invalid", shortcuts: [], categories: null, revision: 0, updatedAt: null, error: reason, raw };
}

/** 读取并验证保险库。不会在密钥缺失时悄悄生成替代密钥。 */
export async function readVault() {
  const record = await storageGet([VAULT_KEY, KEY_KEY]);
  const raw = record[VAULT_KEY];
  if (raw == null) {
    return { status: "empty", shortcuts: [], categories: null, revision: 0, updatedAt: null, error: null, raw: null };
  }
  const envelope = decodeEnvelope(raw);
  if (!envelope) return invalidResult(raw, t("error.vaultFormat"));
  if (envelope.shortcuts.length > MAX_SHORTCUTS) return invalidResult(raw, t("error.vaultCount"));

  const stored = record[KEY_KEY];
  if (!stored?.value) return invalidResult(raw, t("error.keyMissing"));

  let key;
  try { key = await importHmacKey(stored.value); }
  catch { return invalidResult(raw, t("error.keyCorrupt")); }

  let bytes;
  try {
    bytes = base64ToBytes(envelope.signature);
    const payload = new TextEncoder().encode(canonicalPayload(envelope));
    const ok = await crypto.subtle.verify("HMAC", key, bytes, payload);
    if (!ok) return invalidResult(raw, t("error.signatureMismatch"));
  } catch {
    return invalidResult(raw, t("error.verifyFailed"));
  }

  let shortcuts;
  try { shortcuts = sanitizeShortcutList(envelope.shortcuts); }
  catch (error) { return invalidResult(raw, error.message || t("error.shortcutStructure")); }

  // 校验成功后缓存密钥，后续写入无需重复导入。
  cachedKey = key;
  return {
    status: "ok",
    shortcuts,
    categories: canonicalCategories(envelope.categories),
    revision: envelope.revision,
    updatedAt: envelope.updatedAt,
    error: null,
    raw
  };
}

async function signAndStore(revision, updatedAt, shortcuts, categories = null) {
  const key = await getKeyForWrite();
  const cats = canonicalCategories(categories);
  const payload = {
    format: FORMAT,
    revision,
    updatedAt,
    shortcuts: shortcuts.map(canonicalShortcut),
    ...(cats ? { categories: cats } : {})
  };
  const signature = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(canonicalPayload(payload))
  );
  const envelope = { ...payload, signature: bytesToBase64(new Uint8Array(signature)) };
  await storageSet({ [VAULT_KEY]: envelope });
  return {
    status: "ok",
    shortcuts: shortcuts.map((s) => ({ ...s })),
    categories: cats,
    revision,
    updatedAt,
    error: null,
    raw: envelope
  };
}

/**
 * 在跨标签页互斥锁中完成「读取 → 校验 → 修改 → 重新签名 → 写回」。
 * mutator 接收 (当前快捷方式数组, 当前分类)，可以：
 *   - 返回新数组（只改快捷方式，分类保持不变）；
 *   - 返回 { shortcuts, categories }（同时改分类；categories 省略则保持不变）。
 */
export async function mutateVault(mutator) {
  return withLock("nami:vault-write", async () => {
    const current = await readVault();
    if (current.status === "invalid") {
      const error = new Error(t("error.vaultWriteBlocked"));
      error.code = "VAULT_INVALID";
      throw error;
    }
    const base = current.shortcuts.map((s) => ({ ...s }));
    const currentCategories = { names: current.categories ? [...current.categories.names] : [] };
    const next = await mutator(base, currentCategories);
    const nextShortcuts = Array.isArray(next) ? next : next?.shortcuts;
    const nextCategories = Array.isArray(next) ? currentCategories : (next?.categories ?? currentCategories);
    if (!Array.isArray(nextShortcuts)) throw new Error(t("error.internalNotArray"));
    if (nextShortcuts.length > MAX_SHORTCUTS) throw new Error(t("error.tooManyShortcuts", { count: MAX_SHORTCUTS }));
    const safe = sanitizeShortcutList(nextShortcuts);
    const revision = (current.revision || 0) + 1;
    return signAndStore(revision, new Date().toISOString(), safe, nextCategories);
  });
}

/** 仅在用户明确确认重置/导入时调用。resetKey=true 会废弃旧密钥。categories 省略则沿用现有分类。 */
export async function replaceVault(shortcuts, { resetKey = false, categories = null } = {}) {
  return withLock("nami:vault-write", async () => {
    const safe = sanitizeShortcutList(shortcuts);
    let nextCategories = categories;
    if (resetKey) {
      await storageRemove([VAULT_KEY, KEY_KEY]);
      cachedKey = null;
    } else {
      const current = await readVault();
      if (current.status === "invalid") {
        const error = new Error(t("error.vaultCorrupt"));
        error.code = "VAULT_INVALID";
        throw error;
      }
      if (nextCategories == null) nextCategories = current.categories;
    }
    return signAndStore(1, new Date().toISOString(), safe, nextCategories);
  });
}

/** 清空快捷方式，但保留分类（界面上只承诺清空快捷方式）。 */
export async function clearVault() {
  return withLock("nami:vault-write", async () => {
    let categories = null;
    try { categories = (await readVault()).categories; } catch { categories = null; }
    await storageRemove([VAULT_KEY, KEY_KEY]);
    cachedKey = null;
    return signAndStore(1, new Date().toISOString(), [], categories);
  });
}

export async function getVaultForExport() {
  const current = await readVault();
  if (current.status === "invalid") {
    const error = new Error(t("error.vaultCorruptExport"));
    error.code = "VAULT_INVALID";
    throw error;
  }
  return current;
}