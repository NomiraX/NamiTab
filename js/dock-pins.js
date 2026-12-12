import { readVault } from "./integrity.js";
import { t } from "./i18n.js";

const pinsKey = "dockShortcutIds";

export async function readPins() {
  const data = await chrome.storage.local.get(pinsKey);
  return Array.isArray(data[pinsKey]) ? data[pinsKey] : [];
}

export async function listDockItems() {
  const ids = await readPins();
  if (!ids.length) return { items: [] };
  const vault = await readVault();
  const byId = new Map(vault.shortcuts.map(item => [item.id, item]));
  const items = [];
  for (const id of new Set(ids)) {
    const item = byId.get(id);
    if (item) items.push({ id, title: item.title, url: item.url, icon: item.icon });
  }
  return { items, unavailable: vault.status === "invalid" };
}

export function pinShortcut(id) {
  return navigator.locks.request(pinsKey, async () => {
    const vault = await readVault();
    const valid = new Set(vault.shortcuts.map(item => item.id));
    if (!valid.has(id)) throw new Error(t("error.shortcutUnavailable"));
    const ids = new Set((await readPins()).filter(key => valid.has(key)));
    ids.add(id);
    await chrome.storage.local.set({ [pinsKey]: [...ids] });
  });
}

export function updateDockPosition(id, targetId, after) {
  return navigator.locks.request(pinsKey, async () => {
    const ids = await readPins();
    if (!ids.includes(id) || id === targetId) return;
    const remaining = ids.filter(key => key !== id);
    if (targetId !== null) {
      const index = remaining.indexOf(targetId);
      if (index < 0) return;
      remaining.splice(index + Number(after), 0, id);
    }
    await chrome.storage.local.set({ [pinsKey]: remaining });
  });
}
