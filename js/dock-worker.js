import { listDockItems, updateDockPosition } from "./dock-pins.js";

async function openPrivate(id) {
  const { items } = await listDockItems();
  const item = items.find(entry => entry.id === id);
  if (!item) throw new Error("快捷方式已移除");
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
    default: return;
  }
  task.then(result => respond(result ?? { ok: true }), error => respond({
    unavailable: true, items: [], error: error.message
  }));
  return true;
});
