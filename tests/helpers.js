/* 测试用：内存版 chrome.storage.local 与旧版保险库签名。 */
import { bytesToBase64 } from "../js/util.js";

let instance = 0;

/**
 * 每个用例加载一份独立的 integrity 模块：
 * 它有模块级的签名密钥缓存，共用实例会让换了存储的用例互相污染。
 */
export async function loadIntegrity() {
  instance += 1;
  return import(`../js/integrity.js?instance=${instance}`);
}

export function installChromeStorage() {
  const store = new Map();
  const listeners = [];
  const clone = (value) => (value === undefined ? undefined : structuredClone(value));
  const local = {
    get(keys, cb) {
      const result = {};
      const list = keys == null ? [...store.keys()] : (typeof keys === "string" ? [keys] : keys);
      for (const key of list) if (store.has(key)) result[key] = clone(store.get(key));
      if (typeof cb === "function") { queueMicrotask(() => cb(result)); return undefined; }
      return Promise.resolve(result);
    },
    set(items, cb) {
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: clone(store.get(key)), newValue: clone(value) };
        store.set(key, clone(value));
      }
      const notify = () => listeners.forEach((fn) => fn(changes, "local"));
      if (typeof cb === "function") { queueMicrotask(() => { notify(); cb(); }); return undefined; }
      return Promise.resolve().then(notify);
    },
    remove(keys, cb) {
      for (const key of [].concat(keys)) store.delete(key);
      if (typeof cb === "function") { queueMicrotask(() => cb()); return undefined; }
      return Promise.resolve();
    }
  };
  globalThis.chrome = {
    runtime: { id: "nami-test", lastError: null },
    storage: { local, onChanged: { addListener: (fn) => listeners.push(fn) } }
  };
  return { store, listeners };
}

/** 按旧版规则（不带 size、不带 categories）生成签名后的保险库。 */
export async function signLegacyEnvelope({ shortcuts, revision = 1, updatedAt = "2026-01-01T00:00:00.000Z" }) {
  const legacy = (s) => ({
    id: s.id, title: s.title, url: s.url, icon: s.icon, iconUrl: s.iconUrl, createdAt: s.createdAt,
    ...(s.category ? { category: s.category } : {})
  });
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const payload = { format: 1, revision, updatedAt, shortcuts: shortcuts.map(legacy) };
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(payload)));
  return {
    envelope: { ...payload, signature: bytesToBase64(new Uint8Array(signature)) },
    keyRecord: { version: 1, value: bytesToBase64(keyBytes), createdAt: updatedAt }
  };
}

export const sampleShortcut = (overrides = {}) => ({
  id: "nami0001aaaa",
  title: "GitHub",
  url: "https://github.com/",
  icon: "",
  iconUrl: "",
  createdAt: "2026-01-05T09:00:00.000Z",
  ...overrides
});
