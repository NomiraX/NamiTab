import { listDockItems, updateDockPosition } from "./dock-pins.js";
import { t, setLanguage } from "./i18n.js";

const SETTINGS_KEY = "settings";

/**
 * 内容脚本不是 ES 模块（manifest 未开放 web_accessible_resources），
 * 无法直接 import 文案表；由 service worker 按当前语言取好再回传。
 */
async function localeStrings(keys) {
  let choice = "auto";
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    choice = stored?.[SETTINGS_KEY]?.language || "auto";
  } catch { /* 读不到设置就按 auto 处理 */ }
  setLanguage(choice);
  const strings = {};
  for (const key of keys || []) strings[key] = t(key);
  return strings;
}

async function openPrivate(id) {
  const { items } = await listDockItems();
  const item = items.find(entry => entry.id === id);
  if (!item) throw new Error(t("error.shortcutRemoved"));
  await chrome.windows.create({ url: item.url, incognito: true });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  let task;
  switch (message?.type) {
    case "nami-dock-list": task = listDockItems(); break;
    case "nami-dock-remove": task = updateDockPosition(message.id, null, false); break;
    case "nami-dock-move": task = updateDockPosition(message.id, message.targetId, message.after === true); break;
    case "nami-dock-private": task = openPrivate(message.id); break;
    case "nami-i18n": task = localeStrings(message.keys); break;
    default: return;
  }
  task.then(result => respond(result ?? { ok: true }), error => respond({
    unavailable: true, items: [], error: error.message
  }));
  return true;
});
