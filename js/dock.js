(() => {
  if (window.top !== window) return;

  // 文案：内容脚本是普通脚本，不能 import ES 模块（manifest 未开放 web_accessible_resources），
  // 因此统一向 service worker 索取当前语言的文案；取不到时先用下面的中文兜底，保证默认界面不变。
  const DOCK_TEXT_KEYS = [
    "dock.expand", "dock.label", "dock.saveFailed", "dock.unavailable", "dock.hint",
    "dock.reload", "dock.loading", "dock.addFailed", "dock.actionFailed",
    "dock.menuRemove", "dock.menuPrivate"
  ];
  const FALLBACK_TEXT = {
    "dock.expand": "展开 Nami 快捷栏",
    "dock.label": "Nami 快捷栏",
    "dock.saveFailed": "保存失败",
    "dock.unavailable": "快捷方式暂不可用",
    "dock.hint": "从 Nami 新标签页拖入快捷方式",
    "dock.reload": "请重新加载 Nami 并刷新网页",
    "dock.loading": "正在读取…",
    "dock.addFailed": "添加失败，请再试一次",
    "dock.actionFailed": "操作失败，请重新加载 Nami 后再试",
    "dock.menuRemove": "删除",
    "dock.menuPrivate": "无痕模式打开"
  };
  let dockText = { ...FALLBACK_TEXT };
  const tr = (key) => dockText[key] ?? FALLBACK_TEXT[key] ?? key;

  async function loadDockText() {
    try {
      const reply = await chrome.runtime.sendMessage({ type: "nami-i18n", keys: DOCK_TEXT_KEYS });
      if (reply?.strings) dockText = { ...FALLBACK_TEXT, ...reply.strings };
    } catch { /* 取不到就保持中文兜底 */ }
    edge.title = tr("dock.expand");
    edge.setAttribute("aria-label", edge.title);
    bar.setAttribute("aria-label", tr("dock.label"));
    for (const button of menuButtons) button.textContent = tr(button.dataset.textKey);
  }
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { all: initial !important; position: fixed !important; inset: 0 0 auto !important;
      z-index: 2147483647 !important; height: 0 !important; pointer-events: none !important;
      direction: ltr !important; color-scheme: dark; }
    :host([hidden]) { display: none !important; }
    *, *::before { box-sizing: border-box; }
    .edge { position: absolute; top: 0; left: 50%; transform: translateX(-50%);
      width: min(var(--handle-width, 160px), calc(100vw - 24px)); height: 9px; padding: 0; border: 0; border-radius: 10px;
      background: transparent; pointer-events: auto; }
    .edge::before { content: ""; position: absolute; top: 6px; inset-inline: 0;
      height: 4px; border-radius: 999px; background: rgba(255, 255, 255, 0.6);
      box-shadow: 0 0 0 1px rgba(23, 36, 45, 0.4), 0 1px 6px rgba(0, 0, 0, 0.35);
      transition: background 160ms ease; }
    .edge:hover::before { background: rgba(255, 255, 255, 0.92); }
    .bridge { position: absolute; top: 0; left: 50%; transform: translateX(-50%);
      padding: 9px 4px 4px; pointer-events: auto; max-width: 96vw; }
    [hidden] { display: none; }
    nav { display: flex; gap: 5px; align-items: center; padding: 7px;
      max-width: 100%; width: max-content; overflow-x: auto; overscroll-behavior-x: contain;
      scrollbar-width: thin; border-radius: 24px; border: 1px solid rgba(255, 255, 255, 0.24);
      background: linear-gradient(160deg, rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0) 40%), rgba(17, 25, 33, 0.8);
      backdrop-filter: blur(24px) saturate(1.5); box-shadow: 0 14px 40px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.2);
      font: 12px/1.2 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color: white; }
    a,button { display: grid; flex: 0 0 58px; justify-items: center; align-content: center; gap: 4px;
      width: 60px; padding: 5px 2px; border: 0; border-radius: 14px; font: inherit; color: inherit;
      background: transparent; text-decoration: none; cursor: pointer; }
    a:hover,button:hover { background: rgba(255, 255, 255, 0.11); }
    :focus-visible { outline: 2px solid #7ce4d4; outline-offset: -2px; }
    .tile { display: grid; place-items: center; width: 34px; height: 34px; overflow: hidden;
      border-radius: 12px; background: linear-gradient(155deg, #566b84, #3b4d63); font-size: 18px; font-weight: 600;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 4px 10px rgba(0, 0, 0, 0.28); }
    .tile img { width: 100%; height: 100%; object-fit: contain; }
    .name { max-width: 54px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .menu { position: absolute; top: calc(100% - 4px); margin: 0; padding: 5px;
      width: 158px; background: rgba(13, 23, 27, 0.97); border: 1px solid rgba(214, 244, 238, 0.18); border-radius: 14px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45); color: white; font: 14px/1.4 "Segoe UI", sans-serif; }
    .menu button { display: block; width: 100%; text-align: left; padding: 9px 11px; border-radius: 9px; }
    .menu button:hover { background: rgba(255, 255, 255, 0.08); }
    .menu button:first-child { color: #ffaaa5; }
    a[data-side="before"] { box-shadow: inset 2px 0 #7ce4d4; }
    a[data-side="after"] { box-shadow: inset -2px 0 #7ce4d4; }
    .note { padding: 0 10px; white-space: nowrap; }
    @media (prefers-reduced-motion: no-preference) {
      .bridge:not([hidden]) { animation: dock-enter 140ms ease-out; }
      @keyframes dock-enter { from { opacity: 0; translate: 0 -5px; } }
    }
  `);
  shadow.adoptedStyleSheets = [sheet];
  const edge = document.createElement("button");
  edge.type = "button";
  edge.title = tr("dock.expand");
  edge.setAttribute("aria-label", edge.title);
  edge.className = "edge";
  const bridge = document.createElement("div");
  bridge.className = "bridge";
  bridge.hidden = true;
  const bar = document.createElement("nav");
  bar.setAttribute("aria-label", tr("dock.label"));
  bridge.append(bar);
  shadow.append(edge, bridge);
  document.documentElement.append(host);

  function entry({ id, title, icon, url }) {
    const item = document.createElement("a");
    item.dataset.id = id;
    item.draggable = true;
    item.title = title;
    item.href = url;
    item.target = "_blank";
    item.rel = "noopener noreferrer";
    const tile = document.createElement("span");
    tile.className = "tile";
    tile.setAttribute("aria-hidden", "true");
    tile.textContent = Array.from(title)[0];
    if (icon) {
      const img = document.createElement("img");
      img.draggable = false;
      img.alt = "";
      img.onerror = () => img.replaceWith(Array.from(title)[0]);
      img.src = icon;
      tile.replaceChildren(img);
    }
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = title;
    item.append(tile, name);
    return item;
  }

  let session = 0;
  let timer;
  function hide() {
    clearTimeout(timer);
    timer = undefined;
    menu.hidden = true;
    session++;
    bridge.hidden = true;
    edge.hidden = false;
  }
  function queueHide() {
    if (!menu.hidden) return;
    clearTimeout(timer);
    timer = undefined;
    timer = setTimeout(hide, 100);
  }
  const onNewTab = location.protocol === "chrome-extension:";
  const widthKey = "dockHandleWidth";
  const widthInput = onNewTab ? document.getElementById("dock-width") : null;
  function applyWidth(value) {
    const width = Number.isFinite(value) ? Math.min(480, Math.max(64, Math.round(value))) : 160;
    edge.style.setProperty("--handle-width", width + "px");
    if (widthInput) {
      widthInput.value = String(width);
      document.getElementById("dock-width-value").value = width + " px";
      widthInput.parentElement.style.setProperty("--preview-width", width + "px");
    }
  }
  let widthRevision = 0;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[widthKey]) {
      widthRevision++;
      applyWidth(changes[widthKey].newValue);
    }
    // 界面语言变了就重新取一次文案。
    if (changes.settings) loadDockText();
  });
  chrome.storage.local.get(widthKey).then(data => {
    if (!widthRevision) applyWidth(data[widthKey]);
  }).catch(() => {});
  if (widthInput) {
    widthInput.addEventListener("input", () => {
      widthRevision++;
      applyWidth(widthInput.valueAsNumber);
    });
    widthInput.addEventListener("change", () => {
      chrome.storage.local.set({ [widthKey]: widthInput.valueAsNumber }).catch(() => {
        document.getElementById("dock-width-value").value = tr("dock.saveFailed");
      });
    });
  }
  const dragType = "application/x-nami-shortcut";
  const loadPins = () => import(chrome.runtime.getURL("js/dock-pins.js"));

  function showNote(text) {
    const note = document.createElement("span");
    note.className = "note";
    note.textContent = text;
    bar.replaceChildren(note);
  }

  async function refreshItems() {
    const ticket = ++session;
    try {
      const result = onNewTab
        ? await (await loadPins()).listDockItems()
        : await chrome.runtime.sendMessage({ type: "nami-dock-list" });
      if (ticket !== session) return;
      if (result.items.length) {
        bar.replaceChildren(...result.items.map(entry));
      } else {
        showNote(result.unavailable ? tr("dock.unavailable") : tr("dock.hint"));
      }
    } catch {
      if (ticket === session) showNote(tr("dock.reload"));
    }
  }

  function show(event) {
    clearTimeout(timer);
    timer = undefined;
    if (!event.isTrusted || document.fullscreenElement || !bridge.hidden) return;
    showNote(tr("dock.loading"));
    bridge.hidden = false;
    edge.hidden = true;
    refreshItems();
  }

  if (onNewTab) {
    edge.addEventListener("dragover", event => {
      if (event.dataTransfer.types.includes(dragType)) {
        event.preventDefault();
        show(event);
      }
    });
    bridge.addEventListener("dragover", event => {
      if (!event.dataTransfer.types.includes(dragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    });
    bridge.addEventListener("drop", async event => {
      const id = event.dataTransfer.getData(dragType);
      if (!event.isTrusted || !id) return;
      event.preventDefault();
      try {
        await (await loadPins()).pinShortcut(id);
        if (!bridge.hidden) await refreshItems();
      } catch {
        if (!bridge.hidden) showNote(tr("dock.addFailed"));
      }
    });
    document.addEventListener("dragend", event => {
      const rect = bridge.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY > rect.bottom) queueHide();
    });
  }
  edge.addEventListener("click", show);
  edge.addEventListener("pointerenter", event => {
    if (event.pointerType !== "touch") show(event);
  });

  const menu = document.createElement("div");
  menu.className = "menu";
  menu.hidden = true;
  bridge.append(menu);
  let selectedId;
  async function action(type, id, extra = {}) {
    try {
      if (onNewTab && type === "nami-dock-remove") {
        const { updateDockPosition } = await loadPins();
        await updateDockPosition(id, null, false);
      } else {
        const reply = await chrome.runtime.sendMessage({ type, id, ...extra });
        if (!reply?.ok) throw new Error(reply?.error || tr("dock.actionFailed"));
      }
      if (!bridge.hidden && type !== "nami-dock-private") await refreshItems();
    } catch (error) {
      if (!bridge.hidden) showNote(error.message);
    }
  }
  const menuButtons = [];
  for (const [textKey, type] of [["dock.menuRemove", "nami-dock-remove"], ["dock.menuPrivate", "nami-dock-private"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.textKey = textKey;
    button.textContent = tr(textKey);
    menuButtons.push(button);
    button.onclick = event => {
      if (!event.isTrusted) return;
      menu.hidden = true;
      action(type, selectedId);
    };
    menu.append(button);
  }
  bar.addEventListener("contextmenu", event => {
    const item = event.target.closest("a[data-id]");
    if (!event.isTrusted || !item) return;
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(timer);
    timer = undefined;
    selectedId = item.dataset.id;
    menu.hidden = false;
    const rect = item.getBoundingClientRect();
    const x = Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 4));
    menu.style.left = (x - bridge.getBoundingClientRect().left) + "px";
    menu.firstElementChild.focus({ preventScroll: true });
  });
  window.addEventListener("pointerdown", event => {
    if (!event.composedPath().includes(host)) hide();
  }, true);
  shadow.addEventListener("keydown", event => {
    if (event.key === "Escape") hide();
  });

  let dragging;
  function clearMarker() {
    bar.querySelector("[data-side]")?.removeAttribute("data-side");
  }
  function afterTarget(event, target) {
    const rect = target.getBoundingClientRect();
    return event.clientX >= rect.left + rect.width / 2;
  }
  bar.addEventListener("dragstart", event => {
    const item = event.target.closest("a[data-id]");
    if (!item) return;
    menu.hidden = true;
    dragging = item.dataset.id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-nami-pin", dragging);
  });
  bar.addEventListener("dragover", event => {
    const item = event.target.closest("a[data-id]");
    if (!dragging || !item) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearMarker();
    if (item.dataset.id !== dragging) item.dataset.side = afterTarget(event, item) ? "after" : "before";
  });
  bar.addEventListener("drop", event => {
    const item = event.target.closest("a[data-id]");
    if (!dragging || !item || !event.isTrusted) return;
    event.preventDefault();
    clearMarker();
    action("nami-dock-move", dragging, { targetId: item.dataset.id, after: afterTarget(event, item) });
    dragging = null;
  });
  bar.addEventListener("dragend", () => { dragging = null; clearMarker(); });
  window.addEventListener("pointermove", event => {
    if (!bridge.hidden && !dragging && !timer && !event.composedPath().includes(host)) queueHide();
  }, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", queueHide);
  bridge.addEventListener("pointerenter", () => { clearTimeout(timer); timer = undefined; });
  bridge.addEventListener("pointerleave", () => { if (!dragging) queueHide(); });
  bar.addEventListener("wheel", event => {
    if (bar.scrollWidth <= bar.clientWidth || !event.deltaY || event.ctrlKey) return;
    event.preventDefault();
    bar.scrollLeft += event.deltaY;
  }, { passive: false });
  window.addEventListener("blur", hide);
  document.addEventListener("visibilitychange", hide);
  function syncFullscreen() {
    host.hidden = Boolean(document.fullscreenElement);
    hide();
  }
  document.addEventListener("fullscreenchange", syncFullscreen);
  syncFullscreen();
  loadDockText();
})();
