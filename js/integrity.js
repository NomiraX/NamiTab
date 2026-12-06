/* 快捷方式保险库：仅使用 chrome.storage.local，HMAC-SHA256 完整性签名。 */

import { base64ToBytes, bytesToBase64, sanitizeShortcutList } from "./util.js";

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
    if (!runtimeCompat()) { reject(new Error("扩展存储不可用。")); return; }
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(result || {});
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    if (!runtimeCompat()) { reject(new Error("扩展存储不可用。")); return; }
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function storageRemove(keys) {
  return new Promise((resolve, reject) => {
    if (!runtimeCompat()) { reject(new Error("扩展存储不可用。")); return; }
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

function canonicalShortcut(shortcut) {
  return {
    id: shortcut.id,
    title: shortcut.title,
    url: shortcut.url,
    icon: shortcut.icon,
    iconUrl: shortcut.iconUrl,
    createdAt: shortcut.createdAt,
    ...(shortcut.category ? { category: shortcut.category } : {})
  };
}

function canonicalPayload({ revision, updatedAt, shortcuts }) {
  return JSON.stringify({
    format: FORMAT,
    revision,
    updatedAt,
    shortcuts: shortcuts.map(canonicalShortcut)
  });
}

async function importHmacKey(base64) {
  const raw = base64ToBytes(base64);
  if (raw.byteLength !== 32) throw new Error("签名密钥长度无效。");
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
  return { status: "invalid", shortcuts: [], revision: 0, updatedAt: null, error: reason, raw };
}

/** 读取并验证保险库。不会在密钥缺失时悄悄生成替代密钥。 */
export async function readVault() {
  const record = await storageGet([VAULT_KEY, KEY_KEY]);
  const raw = record[VAULT_KEY];
  if (raw == null) {
    return { status: "empty", shortcuts: [], revision: 0, updatedAt: null, error: null, raw: null };
  }
  const envelope = decodeEnvelope(raw);
  if (!envelope) return invalidResult(raw, "保险库格式无效。");
  if (envelope.shortcuts.length > MAX_SHORTCUTS) return invalidResult(raw, "快捷方式数量异常。");

  const stored = record[KEY_KEY];
  if (!stored?.value) return invalidResult(raw, "签名密钥缺失，无法验证快捷方式。");

  let key;
  try { key = await importHmacKey(stored.value); }
  catch { return invalidResult(raw, "签名密钥损坏。"); }

  let bytes;
  try {
    bytes = base64ToBytes(envelope.signature);
    const payload = new TextEncoder().encode(canonicalPayload(envelope));
    const ok = await crypto.subtle.verify("HMAC", key, bytes, payload);
    if (!ok) return invalidResult(raw, "完整性签名不匹配，快捷方式可能被篡改。");
  } catch {
    return invalidResult(raw, "无法校验完整性签名。");
  }

  let shortcuts;
  try { shortcuts = sanitizeShortcutList(envelope.shortcuts); }
  catch (error) { return invalidResult(raw, error.message || "快捷方式数据结构异常。"); }

  // 校验成功后缓存密钥，后续写入无需重复导入。
  cachedKey = key;
  return {
    status: "ok",
    shortcuts,
    revision: envelope.revision,
    updatedAt: envelope.updatedAt,
    error: null,
    raw
  };
}

async function signAndStore(revision, updatedAt, shortcuts) {
  const key = await getKeyForWrite();
  const payload = {
    format: FORMAT,
    revision,
    updatedAt,
    shortcuts: shortcuts.map(canonicalShortcut)
  };
  const signature = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(canonicalPayload(payload))
  );
  const envelope = { ...payload, signature: bytesToBase64(new Uint8Array(signature)) };
  await storageSet({ [VAULT_KEY]: envelope });
  return {
    status: "ok",
    shortcuts: shortcuts.map((s) => ({ ...s })),
    revision,
    updatedAt,
    error: null,
    raw: envelope
  };
}

/**
 * 在跨标签页互斥锁中完成「读取 → 校验 → 修改 → 重新签名 → 写回」。
 * mutator 接收当前数组，应返回新数组（可以原地修改后返回）。
 */
export async function mutateVault(mutator) {
  return withLock("xitab:vault-write", async () => {
    const current = await readVault();
    if (current.status === "invalid") {
      const error = new Error("快捷方式保险库完整性校验失败，已停止写入。");
      error.code = "VAULT_INVALID";
      throw error;
    }
    const base = current.shortcuts.map((s) => ({ ...s }));
    const next = await mutator(base);
    if (!Array.isArray(next)) throw new Error("内部错误：修改结果不是数组。");
    if (next.length > MAX_SHORTCUTS) throw new Error(`快捷方式最多 ${MAX_SHORTCUTS} 个。`);
    const safe = sanitizeShortcutList(next);
    const revision = (current.revision || 0) + 1;
    return signAndStore(revision, new Date().toISOString(), safe);
  });
}

/** 仅在用户明确确认重置/导入时调用。resetKey=true 会废弃旧密钥。 */
export async function replaceVault(shortcuts, { resetKey = false } = {}) {
  return withLock("xitab:vault-write", async () => {
    const safe = sanitizeShortcutList(shortcuts);
    if (resetKey) {
      await storageRemove([VAULT_KEY, KEY_KEY]);
      cachedKey = null;
    } else {
      const current = await readVault();
      if (current.status === "invalid") {
        const error = new Error("保险库已损坏，请选择重置后再导入。");
        error.code = "VAULT_INVALID";
        throw error;
      }
    }
    return signAndStore(1, new Date().toISOString(), safe);
  });
}

export async function clearVault() {
  return withLock("xitab:vault-write", async () => {
    await storageRemove([VAULT_KEY, KEY_KEY]);
    cachedKey = null;
    const empty = await signAndStore(1, new Date().toISOString(), []);
    return empty;
  });
}

export async function getVaultForExport() {
  const current = await readVault();
  if (current.status === "invalid") {
    const error = new Error("保险库损坏，无法导出。");
    error.code = "VAULT_INVALID";
    throw error;
  }
  return current;
}