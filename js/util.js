/* Nami · 通用工具：URL 校验、DOM 构建、图标探测。全部为本地代码。 */

import { t, getLocale } from "./i18n.js";

export const SEARCH_ENGINES = Object.freeze([
  { id: "bing", label: "Bing", url: "https://www.bing.com/search?q=" },
  { id: "google", label: "Google", url: "https://www.google.com/search?q=" },
  { id: "baidu", label: "百度", url: "https://www.baidu.com/s?wd=" },
  { id: "duckduckgo", label: "DuckDuckGo", url: "https://duckduckgo.com/?q=" },
  { id: "sogou", label: "搜狗", url: "https://www.sogou.com/web?query=" },
  { id: "so360", label: "360 搜索", url: "https://www.so.com/s?q=" }
]);

/** 会收到用户收藏域名的第三方图标服务（设置里可以关闭）。 */
export const THIRD_PARTY_ICON_HOSTS = new Set([
  "api.iconify.design",
  "cdn.simpleicons.org",
  "www.google.com",
  "icons.duckduckgo.com"
]);

/** 判断图标地址是否来自第三方服务；站点自己恰好同名的地址不算。 */
export function isThirdPartyIconUrl(value, pageUrl) {
  try {
    const host = new URL(value).hostname;
    if (!THIRD_PARTY_ICON_HOSTS.has(host)) return false;
    return !pageUrl || new URL(pageUrl).hostname !== host;
  } catch {
    return false;
  }
}

export const BLOCKED_SCHEMES = new Set([
  "javascript:", "data:", "vbscript:", "file:", "chrome:", "chrome-extension:",
  "edge:", "about:", "view-source:", "filesystem:", "blob:", "ws:", "wss:"
]);

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** 创建元素，只通过 textContent 写入文本，避免把外部字符串当 HTML 解析。 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node && key !== "list") {
      try { node[key] = value; } catch { node.setAttribute(key, value); }
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function svgIcon(name, className = "svg-icon") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function cleanText(value, maxLength = 64) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export class UrlValidationError extends Error {
  constructor(message, code = "INVALID_URL") {
    super(message);
    this.name = "UrlValidationError";
    this.code = code;
  }
}

/**
 * 只接受 http/https。拒绝 javascript/data/file/edge 等协议、账号密码与超长地址。
 * 返回 URL 对象，不保留用户输入中的控制字符。
 */
export function normalizeUrl(input) {
  if (typeof input !== "string") throw new UrlValidationError(t("error.enterUrl"));
  let raw = input.trim();
  if (!raw) throw new UrlValidationError(t("error.enterUrl"));
  if (raw.length > 2048) throw new UrlValidationError(t("error.urlTooLong"));
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new UrlValidationError(t("error.urlInvisible"));

  const lower = raw.toLowerCase();
  for (const scheme of BLOCKED_SCHEMES) {
    if (lower.startsWith(scheme)) throw new UrlValidationError(t("error.urlScheme"));
  }

  if (raw.startsWith("//")) raw = `https:${raw}`;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    // 用户直接输入 example.com 或 example.com/path 时补 https。
    raw = `https://${raw.replace(/^\/+/, "")}`;
  }

  let url;
  try { url = new URL(raw); } catch { throw new UrlValidationError(t("error.urlFormat")); }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlValidationError(t("error.urlHttpOnly"));
  }
  if (!url.hostname) throw new UrlValidationError(t("error.urlNoHost"));
  if (url.username || url.password) throw new UrlValidationError(t("error.urlCredentials"));
  if (url.href.length > 2048) throw new UrlValidationError(t("error.urlTooLong"));
  if (url.hostname.length > 253) throw new UrlValidationError(t("error.urlHostTooLong"));

  return url;
}

export function titleFromUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./i, "") || t("shortcut.newTitle");
  } catch {
    return t("shortcut.newTitle");
  }
}

export function sanitizeIconData(value) {
  if (typeof value !== "string") return "";
  if (value.length > 65536) return "";
  const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  if (!match) return "";
  const body = match[2].replace(/\s/g, "");
  if (!body || body.length > 65500) return "";
  // base64 长度必须是 4 的倍数，拒绝损坏的转义串。
  if (body.length % 4 !== 0) return "";
  return `data:image/${match[1]};base64,${body}`;
}

export function sanitizeRemoteIcon(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

/** 快捷方式图标占格：1x1 标准、2x2 大图标。 */
export const SHORTCUT_SIZES = new Set(["1x1", "2x2"]);

const LEGACY_SHORTCUT_SIZES = { small: "1x1", medium: "1x1", large: "2x2", wide: "1x1" };

export function sanitizeShortcut(input, { keepId = true } = {}) {
  if (!input || typeof input !== "object") throw new UrlValidationError(t("error.badShortcut"), "BAD_SHORTCUT");
  let url;
  try { url = normalizeUrl(input.url); } catch (error) {
    if (error instanceof UrlValidationError) throw error;
    throw new UrlValidationError(t("error.badShortcutUrl"), "BAD_SHORTCUT");
  }
  const title = cleanText(input.title, 64) || titleFromUrl(url.href);
  const id = keepId && typeof input.id === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(input.id)
    ? input.id
    : uid();
  const createdAt = typeof input.createdAt === "string" && !Number.isNaN(Date.parse(input.createdAt))
    ? new Date(input.createdAt).toISOString()
    : new Date().toISOString();
  const icon = sanitizeIconData(input.icon);
  const iconUrl = sanitizeRemoteIcon(input.iconUrl);
  const category = cleanText(input.category, 32);
  const size = SHORTCUT_SIZES.has(input.size)
    ? input.size
    : (LEGACY_SHORTCUT_SIZES[input.size] || "1x1");
  return { id, title, url: url.href, icon, iconUrl, createdAt, size, ...(category ? { category } : {}) };
}

export function sanitizeShortcutList(items) {
  if (!Array.isArray(items)) throw new UrlValidationError(t("error.badShortcutList"), "BAD_SHORTCUT");
  if (items.length > 200) throw new UrlValidationError(t("error.tooManyShortcuts", { count: 200 }), "TOO_MANY");
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const shortcut = sanitizeShortcut(item);
    if (seen.has(shortcut.id)) shortcut.id = uid();
    seen.add(shortcut.id);
    result.push(shortcut);
  }
  return result;
}

const CUSTOM_ENGINE_ID = /^custom-[a-z0-9]{4,24}$/;
const MAX_CUSTOM_ENGINES = 8;

/** 搜索地址模板：含 %s 时替换为关键词，否则直接追加在末尾。 */
export function buildSearchUrl(engine, query) {
  const encoded = encodeURIComponent(String(query).slice(0, 500));
  const template = String(engine?.url || "");
  return template.includes("%s") ? template.replaceAll("%s", encoded) : template + encoded;
}

export function searchUrl(engineId, query) {
  const engine = SEARCH_ENGINES.find((e) => e.id === engineId) || SEARCH_ENGINES[0];
  return buildSearchUrl(engine, query);
}

/** 校验一个自定义搜索引擎；地址模板原样保留，只在需要时补上 https://。 */
export function sanitizeCustomEngine(input) {
  if (!input || typeof input !== "object") return null;
  const label = cleanText(input.label, 24);
  let template = typeof input.url === "string" ? input.url.trim() : "";
  if (!label || !template || template.length > 2048) return null;
  if (template.startsWith("//")) template = `https:${template}`;
  else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(template)) template = `https://${template.replace(/^\/+/, "")}`;
  let probe;
  try { probe = new URL(template.replaceAll("%s", "nami")); } catch { return null; }
  if (probe.protocol !== "http:" && probe.protocol !== "https:") return null;
  if (!probe.hostname || probe.username || probe.password) return null;
  const id = typeof input.id === "string" && CUSTOM_ENGINE_ID.test(input.id)
    ? input.id
    : `custom-${uid().replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 12)}`;
  return { id, label, url: template };
}

/** 校验自定义引擎列表：按名称去重，并限制数量。 */
export function sanitizeCustomEngines(list) {
  if (!Array.isArray(list)) return [];
  const result = [];
  const seen = new Set();
  for (const item of list) {
    const engine = sanitizeCustomEngine(item);
    if (!engine) continue;
    const labelKey = engine.label.toLowerCase();
    if (seen.has(engine.id) || seen.has(labelKey)) continue;
    seen.add(engine.id);
    seen.add(labelKey);
    result.push(engine);
    if (result.length >= MAX_CUSTOM_ENGINES) break;
  }
  return result;
}

/** 两段式顶级域名：取品牌名时要多跳一级。 */
const TWO_PART_TLDS = new Set([
  "com.cn", "net.cn", "org.cn", "gov.cn", "ac.cn", "com.hk", "com.tw", "com.sg",
  "co.jp", "co.kr", "co.uk", "co.in", "com.au", "com.br", "com.mx", "com.tr"
]);

/** 从主机名取出品牌名，例如 t.bilibili.com → bilibili、www.baidu.com.cn → baidu。 */
export function brandSlug(hostname) {
  const labels = String(hostname || "").replace(/^www\./i, "").split(".").filter(Boolean);
  if (labels.length < 2) return "";
  const lastTwo = labels.slice(-2).join(".").toLowerCase();
  const index = TWO_PART_TLDS.has(lastTwo) ? labels.length - 3 : labels.length - 2;
  return index >= 0 ? labels[index].toLowerCase() : "";
}

/**
 * 图标候选，按清晰度从高到低排列：矢量图标优先，其次是大尺寸 PNG，最后才是站点自带的 16px ico。
 * 全部是纯图片 GET，不读取网页内容，也不需要额外主机权限。
 */
export function remoteFaviconCandidates(pageUrl, { thirdParty = true } = {}) {
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== "https:") return [];
    const origin = url.origin;
    const slug = brandSlug(url.hostname);
    const candidates = [`${origin}/favicon.svg`];
    if (slug) {
      // 品牌矢量图标保留原始配色：宫格是白底，彩色或纯黑标志都清晰。
      // logos 有配色版本且接口快；simple-icons 覆盖更广，同样输出品牌色。
      // （旧版把 simple-icons 染成近白色 #e8f6f4，结果在白底宫格里完全隐身。）
      candidates.push(
        `https://api.iconify.design/logos/${slug}.svg`,
        `https://cdn.simpleicons.org/${slug}`
      );
    }
    candidates.push(
      `${origin}/apple-touch-icon.png`,
      `https://www.google.com/s2/favicons?domain=${encodeURIComponent(url.hostname)}&sz=256`,
      `${origin}/favicon.png`,
      `${origin}/favicon.ico`,
      // 兜底：站点根路径没有 favicon 时，向 DuckDuckGo 的图标服务取（仍是纯图片 GET）
      `https://icons.duckduckgo.com/ip3/${url.hostname}.ico`
    );
    // 关闭第三方图标服务后，只保留站点自己的图标地址
    return thirdParty ? candidates : candidates.filter((item) => !isThirdPartyIconUrl(item, pageUrl));
  } catch {
    return [];
  }
}
function loadImage(url, timeout = 3500) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    let done = false;
    const timer = setTimeout(() => finish(false), timeout);
    function finish(ok) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      image.onload = image.onerror = null;
      if (ok && image.naturalWidth > 0) resolve(url);
      else reject(new Error("icon load failed"));
    }
    image.referrerPolicy = "no-referrer";
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    image.src = url;
  });
}

/**
 * 直接向目标站点探测常见 favicon 路径。只发出图片 GET，不读取页面内容，
 * 不携带 referrer，不需要 host 权限；若都不存在则返回空字符串。
 */
/**
 * 按清晰度顺序探测图标：每批并发三个，取批内第一个加载成功的。
 * 分批而不是一次全发，避免几十个请求同时排队导致全部超时。
 */
export async function probeFavicon(pageUrl, options = {}) {
  const candidates = remoteFaviconCandidates(pageUrl, options);
  for (let start = 0; start < candidates.length; start += 3) {
    const batch = candidates.slice(start, start + 3);
    const results = await Promise.allSettled(batch.map((url) => loadImage(url)));
    const index = results.findIndex((result) => result.status === "fulfilled");
    if (index >= 0) return batch[index];
  }
  return "";
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = el("a", { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function readJsonFile(file, maxBytes = 2_000_000) {
  return new Promise((resolve, reject) => {
    if (!(file instanceof File) || file.size > maxBytes) {
      reject(new Error(t("error.fileTooLarge")));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(t("error.readFileFailed")));
    reader.onload = () => {
      try { resolve(JSON.parse(String(reader.result))); }
      catch { reject(new Error(t("error.invalidJson"))); }
    };
    reader.readAsText(file);
  });
}

export function debounce(fn, wait = 150) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function formatDate(date = new Date(), locale = getLocale()) {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric", month: "long", day: "numeric", weekday: "long"
    }).format(date);
  } catch {
    return date.toDateString();
  }
}

export function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 5) return t("greeting.night");
  if (hour < 11) return t("greeting.morning");
  if (hour < 13) return t("greeting.noon");
  if (hour < 18) return t("greeting.afternoon");
  if (hour < 23) return t("greeting.evening");
  return t("greeting.night");
}

export function isMac() {
  return /Mac|iPhone|iPad/.test(navigator.platform);
}