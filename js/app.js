/* Nami · 新标签页应用逻辑（无远程代码、无 host 权限）。 */

import { readPins, pinShortcut, updateDockPosition } from "./dock-pins.js";
import {
  t, setLanguage, getLanguage, getLocale, applyI18n, LANGUAGE_CHOICES
} from "./i18n.js";

import {
  $, $$, el, svgIcon, uid, clamp, cleanText,
  normalizeUrl, UrlValidationError, titleFromUrl,
  sanitizeIconData, sanitizeShortcutList,
  buildSearchUrl, SEARCH_ENGINES, probeFavicon, SHORTCUT_SIZES,
  sanitizeCustomEngine, sanitizeCustomEngines, isThirdPartyIconUrl,
  downloadJson, readJsonFile, debounce, formatDate
} from "./util.js";
import {
  readVault, mutateVault, replaceVault, clearVault, getVaultForExport
} from "./integrity.js";
import { buildBackup, parseBackup } from "./backup.js";
import {
  listWallpaperRoots, addWallpaperRoot, removeWallpaperRoot,
  isSameRoot, permissionForRoot, requestPermissionForRoot, pickWallpaperRoot
} from "./db.js";
import {
  scanRoots, createWallpaperNode, previewUrlFor, wallpaperFile,
  wallpaperSearchHints, WallpaperAccessError
} from "./wallpaper.js";

const SETTINGS_KEY = "settings";
const LAST_WALLPAPER_KEY = "nami.lastWallpaper";
const LEGACY_LAST_WALLPAPER_KEY = "xitab.lastWallpaper";
const VAULT_STORAGE_KEY = "shortcutVault";
const DOCK_PINS_KEY = "dockShortcutIds";
const DOCK_WIDTH_KEY = "dockHandleWidth";
const ROTATION_CHOICES = new Set([5, 15, 30, 60, 120]);
const WALLPAPER_MODES = new Set(["each-tab", "fixed", "interval"]);

const DEFAULT_SETTINGS = Object.freeze({
  wallpaperEnabled: true,
  wallpaperMode: "each-tab",
  rotationMinutes: 30,
  fit: "cover",
  blur: 0,
  dim: 26,
  tintEnabled: false,
  tintColor: "#39c5bb",
  tintStrength: 35,
  iconOpacity: 100,
  shortcutsPerRow: 0,
  animations: true,
  mute: true,
  iconMode: "direct",
  iconThirdParty: true,
  iconSourceVersion: 0,
  searchEngine: "bing",
  customEngines: [],
  language: "auto",
  nickname: "",
  wallpaperId: null,
  onboarded: false
});

const state = {
  settings: { ...DEFAULT_SETTINGS },
  shortcuts: [],
  categories: [],
  categoriesMigrated: false,
  needsCategoryMigration: false,
  vault: { status: "loading", shortcuts: [], error: null, raw: null },
  roots: [],
  rootStates: [],
  projects: [],
  current: null,
  currentSlide: null,
  liveSlides: new Set(),
  pendingVideoRetry: null,
  wallpaperToken: 0,
  scanToken: 0,
  scanning: false,
  permissionError: false,
  rotationTimer: 0,
  dateGreetingKey: "",
  manualPause: false,
  settingsWriteChain: Promise.resolve(),
  scheduleSettingsSave: null,
  toastTimer: 0,
  contextShortcutId: null,
  contextCategoryName: null,
  contextDockPinned: false,
  contextDockUnavailable: false,
  editingShortcut: null,
  pendingIcon: undefined,
  savingShortcut: false,
  iconProbeToken: 0,
  probedIconUrl: undefined,
  probedIconFor: "",
  pickingSource: false,
  libraryFilter: "",
  libraryCache: new Map(),
  libraryUrls: new Set(),
  libraryOpen: false,
  welcomeShown: false,
  engineMenuOpen: false
};

const ui = {};
const homeCategoryLabel = "Home";
/** 旧版把分类存在 localStorage；现在随保险库一起签名与导出，这里只用于一次性迁移。 */
const legacyCategoryPrefix = "xitab.category.";
const legacyCategoryOrderKey = "xitab.categoryOrder";
let activeCategory = "";

/** 读取旧版 localStorage 里的分类（没有旧数据时返回 null）。 */
function readLegacyCategories() {
  try {
    const stored = [];
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(legacyCategoryPrefix)) stored.push(key.slice(legacyCategoryPrefix.length));
    }
    let order = [];
    const parsed = JSON.parse(localStorage.getItem(legacyCategoryOrderKey));
    if (Array.isArray(parsed)) order = parsed.filter((name) => typeof name === "string" && name);
    const list = [...new Set([...order, ...stored])].filter(Boolean);
    return list.length ? list : null;
  } catch {
    return null;
  }
}

function clearLegacyCategories() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(legacyCategoryPrefix)) localStorage.removeItem(key);
    }
    localStorage.removeItem(legacyCategoryOrderKey);
  } catch { /* 忽略：清不掉也不影响使用 */ }
}

/** 当前分类顺序：保险库里的有序列表，再补上只出现在快捷方式上的分类。 */
function categoryNames() {
  const names = new Set([""]);
  for (const name of state.categories) names.add(name);
  for (const shortcut of state.shortcuts) {
    if (shortcut.category) names.add(shortcut.category);
  }
  const sorted = [];
  for (const name of state.categories) {
    if (names.delete(name)) sorted.push(name);
  }
  return sorted.concat([...names]);
}

/** 把分类顺序写回保险库（与快捷方式共用同一次签名）。 */
async function saveCategoryOrder(names) {
  const list = [...new Set(names.filter(Boolean))];
  const result = await persistShortcuts((items) => ({ shortcuts: items, categories: { names: list } }));
  return Boolean(result);
}

function categoryIcon(name) {
  if (!name) return "home";
  const icons = [[/编程|开发|代码/, "code"], [/设计|绘画/, "design"], [/产品/, "product"],
    [/人工智能|AI/i, "spark"], [/摸鱼|游戏|娱乐/, "game"], [/起飞|旅行/, "plane"]];
  return icons.find(([pattern]) => pattern.test(name))?.[1] || "folder";
}

function renderCategories() {
  const list = document.getElementById("category-list");
  list.replaceChildren(...categoryNames().map(name => {
    const label = name || homeCategoryLabel;
    const button = el("button", { type: "button", title: label },
      svgIcon("rail-" + categoryIcon(name)), el("span", { text: label }));
    button.draggable = true;
    button.dataset.category = name;
    if (name === activeCategory) button.setAttribute("aria-current", "page");
    return button;
  }));
  document.getElementById("shortcuts-title").textContent = activeCategory || homeCategoryLabel;
}

function bindCategories() {
  const rail = document.querySelector(".category-sidebar");
  document.addEventListener("dragover", event => {
    if (!dragShortcutId && !rail.contains(event.target) && !rail.classList.contains("is-drag-target")) return;
    const limit = rail.classList.contains("is-drag-target") ? rail.offsetWidth + 8 : 12;
    rail.classList.toggle("is-drag-target", event.clientX <= limit || rail.contains(event.target));
  });
  const endRailDrag = () => rail.classList.remove("is-drag-target");
  document.addEventListener("dragend", endRailDrag);
  document.addEventListener("drop", endRailDrag);
  const form = document.getElementById("category-form");
  const input = form.querySelector("input");
  const add = document.getElementById("category-add");
  const submit = form.querySelector('[type="submit"]');
  let editing = "";
  async function changeCategory(source, destination) {
    const order = categoryNames();
    const names = destination
      ? order.map(name => (name === source ? destination : name))
      : order.filter(name => name !== source);
    const result = await persistShortcuts(items => ({
      shortcuts: items.map(item => (item.category === source ? { ...item, category: destination } : item)),
      categories: { names: names.filter(Boolean) }
    }));
    if (!result) return false;
    if (activeCategory === source) activeCategory = destination;
    renderShortcuts();
    return true;
  }
  function closeForm() {
    editing = "";
    form.hidden = true;
    add.hidden = false;
    form.reset();
    input.setCustomValidity("");
    add.focus();
  }
  function openForm(name) {
    editing = name;
    input.setCustomValidity("");
    input.value = name;
    submit.textContent = name ? t("action.save") : t("action.create");
    add.hidden = true;
    form.hidden = false;
    input.focus();
    input.select();
  }
  add.onclick = () => openForm("");
  async function deleteCategory(source) {
    const confirmed = await askConfirm({
      title: t("dialog.deleteCategoryTitle", { name: source }),
      message: t("dialog.deleteCategoryMessage", { home: homeCategoryLabel }),
      confirmText: t("action.deleteCategory"), danger: true
    });
    if (confirmed && await changeCategory(source, "")) closeForm();
  }
  document.getElementById("category-cancel").onclick = closeForm;
  input.oninput = () => input.setCustomValidity("");
  form.onsubmit = async event => {
    event.preventDefault();
    const name = cleanText(input.value, 32);
    if (editing && name === editing) { closeForm(); return; }
    if (!name || name.toLowerCase() === homeCategoryLabel.toLowerCase() || categoryNames().includes(name)) {
      input.setCustomValidity(t("error.categoryName"));
      input.reportValidity();
      return;
    }
    if (editing) {
      if (await changeCategory(editing, name)) closeForm();
      return;
    }
    const saved = await saveCategoryOrder([...categoryNames(), name]);
    if (!saved) return;
    activeCategory = name;
    closeForm();
    renderShortcuts();
  };
  const list = document.getElementById("category-list");
  let draggedCategory = null;
  function clearInsertionMark() {
    list.querySelector("[data-insert]")?.removeAttribute("data-insert");
  }
  function insertAfter(event, target) {
    const rect = target.getBoundingClientRect();
    return event.clientY >= rect.top + rect.height / 2;
  }
  function finishCategoryDrag() {
    draggedCategory?.classList.remove("category-dragging");
    draggedCategory = null;
    clearInsertionMark();
  }
  list.addEventListener("dragstart", event => {
    const button = event.target.closest("button[data-category]");
    if (!button) return;
    draggedCategory = button;
    button.classList.add("category-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-nami-category", button.dataset.category);
    button.addEventListener("dragend", finishCategoryDrag, { once: true });
  });
  list.addEventListener("dragover", event => {
    const target = event.target.closest("button[data-category]");
    if (draggedCategory && target) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      clearInsertionMark();
      if (target !== draggedCategory) target.dataset.insert = insertAfter(event, target) ? "after" : "before";
      return;
    }
    if (!dragShortcutId || !target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    target.classList.add("category-drop");
  });
  list.addEventListener("dragleave", event => {
    const target = event.target.closest("button[data-category]");
    if (target && !target.contains(event.relatedTarget)) {
      target.removeAttribute("data-insert");
      target.classList.remove("category-drop");
    }
  });
  list.addEventListener("drop", async event => {
    const target = event.target.closest("button[data-category]");
    if (draggedCategory && target) {
      event.preventDefault();
      const source = draggedCategory.dataset.category;
      finishCategoryDrag();
      const order = categoryNames();
      if (source === target.dataset.category || !order.includes(source)) return;
      order.splice(order.indexOf(source), 1);
      const index = order.indexOf(target.dataset.category);
      if (index < 0) return;
      order.splice(index + Number(insertAfter(event, target)), 0, source);
      await saveCategoryOrder(order);
      renderCategories();
      return;
    }
    if (!dragShortcutId || !target) return;
    event.preventDefault();
    const id = dragShortcutId;
    const category = target.dataset.category;
    handleDragEnd();
    if (category === activeCategory) return;
    const saved = await persistShortcuts(items => items.map(item =>
      item.id === id ? { ...item, category } : item
    ));
    if (saved?.shortcuts.some(item => item.id === id && (item.category || "") === category)) {
      showToast(t("toast.movedToCategory", { category: category || homeCategoryLabel }));
    }
  });
  list.onclick = event => {
    const button = event.target.closest("button[data-category]");
    if (!button) return;
    if (!form.hidden) closeForm();
    activeCategory = button.dataset.category;
    renderShortcuts();
    document.querySelector("#category-list [aria-current]").focus();
  };
  // 右键分类标签 → 弹出改名/删除子菜单
  list.addEventListener("contextmenu", event => {
    const button = event.target.closest("button[data-category]");
    if (!button) return;
    event.preventDefault();
    showCategoryMenu(event, button.dataset.category);
  });
  // 键盘路径：菜单键或 Shift+F10 打开同一位子菜单
  list.addEventListener("keydown", event => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const button = event.target.closest("button[data-category]");
    if (!button) return;
    event.preventDefault();
    const rect = button.getBoundingClientRect();
    showCategoryMenu(event, button.dataset.category, { x: rect.right + 4, y: rect.top });
  });
  ui.contextCategoryMenu.addEventListener("click", event => {
    const action = event.target.closest("[data-category-action]");
    if (!action) return;
    const name = state.contextCategoryName;
    hideCategoryMenu();
    if (!name) return;
    if (action.dataset.categoryAction === "rename") openForm(name);
    else if (action.dataset.categoryAction === "delete") deleteCategory(name);
  });
  // 分类与快捷方式都在保险库里：其它标签页写入后，这里重新读取并刷新。
  chrome.storage?.onChanged?.addListener(async (changes, area) => {
    if (area !== "local" || !changes[VAULT_STORAGE_KEY]) return;
    try {
      applyVault(await readVault());
      if (!categoryNames().includes(activeCategory)) activeCategory = "";
      renderShortcuts();
    } catch { /* 读取失败时保持当前界面 */ }
  });
}

const scheduleSettingsSave = debounce(() => saveSettingsNow(), 260);
state.scheduleSettingsSave = scheduleSettingsSave;

/* ------------------------------------------------------------------ */
/* bootstrap                                                           */
/* ------------------------------------------------------------------ */

async function init() {
  cacheDom();

  try {
    const stored = await storageGet(SETTINGS_KEY);
    state.settings = normalizeSettings(stored[SETTINGS_KEY]);
  } catch (error) {
    showToast(t("toast.readSettingsFailed", { message: error.message }));
  }

  // 语言先于任何渲染确定：静态文案走 applyI18n，动态文案走 t()。
  setLanguage(state.settings.language);
  applyI18n(document);
  document.title = t("app.title");

  buildEngineOptions();
  bindEvents();
  bindCategories();
  bindSettingsExtras();
  startDateUpdates();
  fillAppVersion();
  applyAppearance();
  buildEngineOptions();
  renderEngineList();

  await initVault();
  await initWallpaper();
  refreshShortcutIconsOnce().catch(() => {});

  if (!state.settings.onboarded && state.roots.length === 0) {
    setTimeout(maybeShowWelcome, 320);
  } else if (window.matchMedia("(pointer: fine)").matches) {
    ui.searchInput.focus({ preventScroll: true });
  }
}

function cacheDom() {
  const id = (name) => document.getElementById(name);
  Object.assign(ui, {
    wallpaperRoot: id("wallpaper-root"),
    permissionButton: id("wallpaper-permission-btn"),
    libraryButton: id("wallpaper-library-btn"),
    settingsButton: id("settings-btn"),
    date: id("date"),
    clock: id("clock"),
    searchForm: id("search-form"),
    searchInput: id("search-input"),
    engineButton: id("engine-button"),
    engineLabel: id("engine-label"),
    engineMenu: id("engine-menu"),
    engineList: id("engine-list"),
    shortcutsGrid: id("shortcuts-grid"),
    shortcutCount: id("shortcut-count"),
    shortcutsEmpty: id("shortcuts-empty"),
    wallpaperPrev: id("wallpaper-prev"),
    wallpaperNext: id("wallpaper-next"),
    wallpaperPlayPause: id("wallpaper-playpause"),
    wallpaperMute: id("wallpaper-mute"),
    securityBadge: id("security-badge"),
    securityBadgeText: id("security-badge-text"),
    toast: id("toast"),
    vaultBanner: id("vault-banner"),
    vaultBannerText: id("vault-banner-text"),
    vaultDownload: id("vault-download"),
    vaultReset: id("vault-reset"),
    dialogShortcut: id("shortcut-dialog"),
    shortcutForm: id("shortcut-form"),
    shortcutDialogTitle: id("shortcut-dialog-title"),
    shortcutTitle: id("shortcut-title"),
    shortcutUrl: id("shortcut-url"),
    shortcutUrlPreview: id("shortcut-url-preview"),
    shortcutIconPreview: id("shortcut-icon-preview"),
    shortcutIconFile: id("shortcut-icon-file"),
    shortcutIconClear: id("shortcut-icon-clear"),
    shortcutError: id("shortcut-error"),
    shortcutSave: id("shortcut-save"),
    dialogSettings: id("settings-dialog"),
    settingWallpaperEnabled: id("setting-wallpaper-enabled"),
    settingWallpaperMode: id("setting-wallpaper-mode"),
    settingRotation: id("setting-rotation"),
    settingFit: id("setting-fit"),
    settingMute: id("setting-mute"),
    settingBlur: id("setting-blur"),
    blurValue: id("blur-value"),
    settingDim: id("setting-dim"),
    dimValue: id("dim-value"),
    tintEnabled: id("setting-tint-enabled"),
    tintColor: id("setting-tint-color"),
    tintStrength: id("setting-tint-strength"),
    tintStrengthValue: id("tint-strength-value"),
    settingIconOpacity: id("setting-icon-opacity"),
    settingShortcutsPerRow: id("setting-shortcuts-per-row"),
    shortcutsPerRowValue: id("shortcuts-per-row-value"),
    iconOpacityValue: id("icon-opacity-value"),
    settingAnimations: id("setting-animations"),
    sourceAdd: id("source-add"),
    sourceRescan: id("source-rescan"),
    wallpaperSources: id("wallpaper-sources"),
    pathWorkshop: id("path-workshop"),
    pathLocal: id("path-local"),
    settingEngine: id("setting-engine"),
    settingIconMode: id("setting-icon-mode"),
    settingNickname: id("setting-nickname"),
    vaultStatus: id("vault-status"),
    dataExport: id("data-export"),
    dataImport: id("data-import"),
    dataImportFile: id("data-import-file"),
    dataClear: id("data-clear"),
    dialogLibrary: id("library-dialog"),
    libraryStatus: id("library-status"),
    libraryFilterInput: id("library-filter"),
    libraryRefresh: id("library-refresh"),
    libraryRandom: id("library-random"),
    libraryGrid: id("library-grid"),
    libraryEmpty: id("library-empty"),
    dialogWelcome: id("welcome-dialog"),
    welcomePick: id("welcome-pick"),
    welcomeSkip: id("welcome-skip"),
    welcomePath: id("welcome-path"),
    contextMenu: id("context-menu"),
    contextCategoryMenu: id("category-menu")
  });
}

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

/** 每行快捷方式数量：0 表示按宽度自动排列，1–18 表示固定列数。 */
function normalizePerRow(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_SETTINGS.shortcutsPerRow;
  return Math.round(clamp(parsed, 0, 18));
}

function perRowLabel(value) {
  return value > 0 ? t("count.items", { count: value }) : t("label.auto");
}

function applyShortcutsPerRow(value) {
  // 写在网格元素上：内联样式优先于响应式媒体查询里的 --shortcuts-min。
  const target = ui.shortcutsGrid || document.getElementById("shortcuts-grid") || document.documentElement;
  if (value > 0) {
    target.style.setProperty("--shortcuts-columns", String(value));
    target.style.setProperty("--shortcuts-min", "0px");
  } else {
    target.style.removeProperty("--shortcuts-columns");
    target.style.removeProperty("--shortcuts-min");
  }
}
function normalizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const bool = (key, fallback) => (typeof input[key] === "boolean" ? input[key] : fallback);
  const mode = WALLPAPER_MODES.has(input.wallpaperMode) ? input.wallpaperMode : DEFAULT_SETTINGS.wallpaperMode;
  const fit = input.fit === "contain" ? "contain" : "cover";
  const iconMode = input.iconMode === "local" ? "local" : "direct";
  const customEngines = sanitizeCustomEngines(input.customEngines);
  const engine = [...SEARCH_ENGINES, ...customEngines].some((item) => item.id === input.searchEngine)
    ? input.searchEngine : DEFAULT_SETTINGS.searchEngine;
  const rotation = ROTATION_CHOICES.has(Number(input.rotationMinutes))
    ? Number(input.rotationMinutes) : DEFAULT_SETTINGS.rotationMinutes;
  const wallpaperId = typeof input.wallpaperId === "string" && input.wallpaperId.length <= 300
    ? input.wallpaperId : null;
  return {
    wallpaperEnabled: bool("wallpaperEnabled", DEFAULT_SETTINGS.wallpaperEnabled),
    wallpaperMode: mode,
    rotationMinutes: rotation,
    fit,
    blur: clamp(input.blur, 0, 20),
    dim: clamp(input.dim, 0, 70),
    tintEnabled: bool("tintEnabled", DEFAULT_SETTINGS.tintEnabled),
    tintColor: /^#[0-9a-f]{6}$/i.test(input.tintColor) ? input.tintColor : DEFAULT_SETTINGS.tintColor,
    tintStrength: Math.round(clamp(input.tintStrength ?? DEFAULT_SETTINGS.tintStrength, 0, 100)),
    iconOpacity: Math.round(clamp(input.iconOpacity ?? DEFAULT_SETTINGS.iconOpacity, 30, 100)),
    shortcutsPerRow: normalizePerRow(input.shortcutsPerRow),
    animations: bool("animations", DEFAULT_SETTINGS.animations),
    mute: bool("mute", DEFAULT_SETTINGS.mute),
    iconMode,
    iconThirdParty: bool("iconThirdParty", DEFAULT_SETTINGS.iconThirdParty),
    iconSourceVersion: Math.round(clamp(Number(input.iconSourceVersion) || 0, 0, 99)),
    searchEngine: engine,
    customEngines,
    language: LANGUAGE_CHOICES.includes(input.language) ? input.language : DEFAULT_SETTINGS.language,
    nickname: cleanText(input.nickname, 24),
    wallpaperId,
    onboarded: bool("onboarded", false)
  };
}

function patchSettings(patch, { immediate = false } = {}) {
  state.settings = normalizeSettings({ ...state.settings, ...patch });
  applyAppearance();
  if (immediate) saveSettingsNow();
  else scheduleSettingsSave();
}

function applyAppearance() {
  const settings = state.settings;
  const root = document.documentElement;
  root.style.setProperty("--wallpaper-blur", `${settings.blur}px`);
  root.style.setProperty("--wallpaper-dim", `${settings.dim / 100}`);
  root.style.setProperty("--wallpaper-fit", settings.fit);
  root.style.setProperty("--icon-opacity", String(settings.iconOpacity / 100));
  applyShortcutsPerRow(settings.shortcutsPerRow);
  root.toggleAttribute("data-tinted", settings.tintEnabled && settings.tintStrength > 0);
  root.style.setProperty("--page-tint", settings.tintColor);
  root.style.setProperty("--tint-opacity", String(settings.tintStrength / 250));
  ui.tintColor.disabled = ui.tintStrength.disabled = !settings.tintEnabled;
  document.body.dataset.fit = settings.fit;
  document.body.classList.toggle("animations", settings.animations);
  updateEngineLabel();
  updateDateAndGreeting(true);
  updateMuteIcon();
  if (ui.settingRotation) {
    ui.settingRotation.disabled = settings.wallpaperMode !== "interval";
  }
}

function saveSettingsNow() {
  const snapshot = { ...state.settings };
  state.settingsWriteChain = state.settingsWriteChain
    .catch(() => {})
    .then(() => storageSet({ [SETTINGS_KEY]: snapshot }))
    .catch((error) => {
      showToast(t("toast.saveSettingsFailed", { message: error.message }));
    });
  return state.settingsWriteChain;
}

function storageUsable() {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

function storageGet(key) {
  return new Promise((resolve, reject) => {
    if (!storageUsable()) { reject(new Error(t("error.storageUnavailable"))); return; }
    chrome.storage.local.get(key, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result || {});
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    if (!storageUsable()) { reject(new Error(t("error.storageUnavailable"))); return; }
    chrome.storage.local.set(items, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

/* ------------------------------------------------------------------ */
/* clock                                                               */
/* ------------------------------------------------------------------ */

function startDateUpdates() {
  updateDateAndGreeting(true);
  updateClock();
  window.setInterval(() => updateDateAndGreeting(false), 60000);
  window.setInterval(updateClock, 1000);
}

function updateDateAndGreeting(force) {
  const now = new Date();
  const key = `${getLanguage()}:${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  if (!force && key === state.dateGreetingKey) return;
  state.dateGreetingKey = key;
  ui.date.textContent = formatDate(now, getLocale());
}

function updateClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  ui.clock.textContent = `${hh}:${mm}`;
}

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

/** 内置引擎 + 用户自定义引擎。 */
function allEngines() {
  return [...SEARCH_ENGINES, ...(state.settings.customEngines || [])];
}

function findEngine(engineId) {
  return allEngines().find((item) => item.id === engineId) || SEARCH_ENGINES[0];
}

function buildEngineOptions() {
  if (!ui.settingEngine) return;
  ui.settingEngine.replaceChildren();
  for (const engine of SEARCH_ENGINES) {
    ui.settingEngine.append(el("option", { value: engine.id, text: engine.label }));
  }
  const custom = state.settings.customEngines || [];
  if (custom.length) {
    const group = el("optgroup", { label: t("option.custom") });
    for (const engine of custom) group.append(el("option", { value: engine.id, text: engine.label }));
    ui.settingEngine.append(group);
  }
  ui.settingEngine.value = state.settings.searchEngine;
  renderEngineList();
}

function engineMark(engine) {
  if (engine.id.startsWith("custom-")) {
    return el("span", { class: "engine-mark is-letter", "aria-hidden": "true", text: engine.label.slice(0, 1).toUpperCase() });
  }
  return el("span", { class: "engine-mark" }, svgIcon(`engine-${engine.id}`));
}

function renderEngineList() {
  ui.engineList.replaceChildren();
  for (const engine of allEngines()) {
    const selected = engine.id === state.settings.searchEngine;
    const button = el("button", {
      class: "engine-option",
      type: "button",
      role: "option",
      "aria-selected": selected ? "true" : "false",
      dataset: { engine: engine.id }
    }, engineMark(engine), el("span", { text: engine.label }), selected ? svgIcon("check", "svg-icon check") : null);
    ui.engineList.append(button);
  }
}

function updateEngineLabel() {
  const engine = findEngine(state.settings.searchEngine);
  ui.engineLabel.replaceChildren(engineMark(engine));
  ui.engineLabel.title = engine.label;
  ui.engineButton.setAttribute("aria-label", t("aria.engineLabel", { label: engine.label }));
}

function toggleEngineMenu(show) {
  const next = typeof show === "boolean" ? show : !state.engineMenuOpen;
  state.engineMenuOpen = next;
  ui.engineMenu.hidden = !next;
  ui.engineButton.setAttribute("aria-expanded", String(next));
  if (next) {
    const selected = ui.engineList.querySelector('[aria-selected="true"]');
    (selected || ui.engineList.querySelector("button"))?.focus();
  }
}

function selectEngine(engineId) {
  if (!allEngines().some((engine) => engine.id === engineId)) return;
  patchSettings({ searchEngine: engineId }, { immediate: true });
  renderEngineList();
  toggleEngineMenu(false);
  ui.engineButton.focus();
}

function resolveDirectUrl(raw) {
  let value = raw.trim();
  if (!value) return { type: "empty" };
  if (value.startsWith("//")) value = `https:${value}`;
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(value) || /^127(?:\.\d{1,3}){3}(:\d+)?([/?#].*)?$/.test(value)) {
    try { return { type: "url", url: normalizeUrl(value) }; }
    catch (error) { return { type: "error", message: error.message }; }
  }
  if (/^https?:\/\//i.test(value)) {
    try { return { type: "url", url: normalizeUrl(value) }; }
    catch (error) { return { type: "error", message: error.message }; }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    try { return { type: "url", url: normalizeUrl(value) }; }
    catch (error) { return { type: "error", message: error.message }; }
  }
  if (/^(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,62}\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#].*)?$/i.test(value)) {
    try { return { type: "url", url: normalizeUrl(value) }; }
    catch (error) { return { type: "error", message: error.message }; }
  }
  return { type: "search" };
}

/** 在新标签页打开目标地址，当前的新标签页保持不动（与 Dock 图标的 target="_blank" 一致）。 */
function openInNewTab(url) {
  const link = el("a", { href: url, target: "_blank", rel: "noopener noreferrer" });
  document.body.append(link);
  link.click();
  link.remove();
}

function submitSearch(event) {
  event.preventDefault();
  const raw = ui.searchInput.value.trim();
  if (!raw) { ui.searchInput.focus(); return; }
  const resolved = resolveDirectUrl(raw);
  if (resolved.type === "empty") return;
  if (resolved.type === "error") { showToast(resolved.message); return; }
  if (resolved.type === "url") {
    openInNewTab(resolved.url.href);
    return;
  }
  openInNewTab(buildSearchUrl(findEngine(state.settings.searchEngine), raw));
}

function focusSearch() {
  ui.searchInput.focus();
  ui.searchInput.select();
}

/* ------------------------------------------------------------------ */
/* waiting                                                             */
/* ------------------------------------------------------------------ */

function svgButton(name, label, className = "icon-button") {
  const button = el("button", { class: className, type: "button", "aria-label": label, title: label });
  button.append(svgIcon(name));
  return button;
}

function firstLetter(title) {
  const chars = Array.from(String(title || "").trim());
  return chars.length ? chars[0].toUpperCase() : "?";
}

/* ------------------------------------------------------------------ */
/* vault                                                               */
/* ------------------------------------------------------------------ */

const ICON_SOURCE_VERSION = 3;

/**
 * 旧版本把站点自带的 16px ico 当作快捷方式图标，放大后发虚。
 * 图标来源升级后一次性重新探测并写回保险库，之后不再重复。
 */
async function refreshShortcutIconsOnce() {
  if (state.settings.iconSourceVersion >= ICON_SOURCE_VERSION) return;
  if (state.settings.iconMode !== "direct" || !vaultIsUsable()) {
    patchSettings({ iconSourceVersion: ICON_SOURCE_VERSION }, { immediate: true });
    return;
  }
  const options = { thirdParty: state.settings.iconThirdParty };
  const targets = state.shortcuts.filter((shortcut) => !shortcut.icon && shortcut.url);
  const updates = new Map();
  const queue = [...targets];
  const worker = async () => {
    while (queue.length) {
      const shortcut = queue.shift();
      const probed = await probeFavicon(shortcut.url, options).catch(() => "");
      if (probed && probed !== shortcut.iconUrl) updates.set(shortcut.id, probed);
      else if (!probed && !options.thirdParty && isThirdPartyIconUrl(shortcut.iconUrl, shortcut.url)) {
        // 关闭第三方服务后，清掉已经缓存的第三方图标地址
        updates.set(shortcut.id, "");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker));
  if (updates.size) {
    await persistShortcuts((list) => list.map((item) => (
      updates.has(item.id) ? { ...item, iconUrl: updates.get(item.id) } : item
    )));
  }
  patchSettings({ iconSourceVersion: ICON_SOURCE_VERSION }, { immediate: true });
}
async function initVault() {
  try {
    const vault = await readVault();
    applyVault(vault);
  } catch (error) {
    applyVault({
      status: "invalid", shortcuts: [], revision: 0, updatedAt: null,
      error: t("toast.vaultReadFailed", { message: error.message }), raw: null
    });
  }
}

function applyVault(vault) {
  state.vault = vault || { status: "invalid", shortcuts: [], error: t("error.vaultUnknown"), raw: null };
  state.shortcuts = Array.isArray(vault?.shortcuts) ? vault.shortcuts : [];
  if (vault?.categories) {
    state.categories = [...vault.categories.names];
  } else if (!state.categoriesMigrated) {
    state.categoriesMigrated = true;
    state.categories = readLegacyCategories() || [];
    state.needsCategoryMigration = state.categories.length > 0;
  }
  renderVaultStatus();
  renderShortcuts();
  if (state.needsCategoryMigration && vaultIsUsable()) migrateLegacyCategories().catch(() => {});
}

/** 首次启动时把旧版 localStorage 里的分类写进保险库，之后不再依赖 localStorage。 */
async function migrateLegacyCategories() {
  if (!state.needsCategoryMigration || !vaultIsUsable()) return;
  state.needsCategoryMigration = false;
  const saved = await saveCategoryOrder([...state.categories]);
  if (saved) {
    clearLegacyCategories();
    return;
  }
  // 写入失败：下次成功读取保险库时再试
  state.categoriesMigrated = false;
  state.needsCategoryMigration = true;
}

function vaultIsUsable() {
  return state.vault.status === "ok" || state.vault.status === "empty";
}

function renderVaultStatus() {
  const vault = state.vault;
  const valid = vaultIsUsable();
  const count = state.shortcuts.length;
  let badge = t("vault.localVault");
  if (vault.status === "loading") badge = t("vault.checking");
  else if (valid) badge = t("vault.signed", { count });
  else if (vault.status === "invalid") badge = t("vault.invalid");

  ui.securityBadge.classList.toggle("is-invalid", vault.status === "invalid");
  ui.securityBadgeText.textContent = badge;
  ui.securityBadge.title = valid
    ? t("vault.localHint")
    : (vault.error || t("error.vaultUnavailable"));

  if (ui.vaultStatus) {
    ui.vaultStatus.textContent = vault.status === "loading"
      ? t("vault.checking")
      : valid ? t("vault.pillSigned", { count }) : t("vault.pillFailed");
    ui.vaultStatus.classList.toggle("is-invalid", !valid);
  }

  ui.vaultBanner.hidden = vault.status !== "invalid";
  if (vault.status === "invalid") {
    ui.vaultBannerText.textContent = vault.error || t("vault.failedText");
  }
  if (ui.dataExport) ui.dataExport.disabled = !valid;
}

async function persistShortcuts(mutator) {
  try {
    const result = await mutateVault(mutator);
    applyVault(result);
    return result;
  } catch (error) {
    if (error.code === "VAULT_INVALID") {
      try { applyVault(await readVault()); } catch { /* 保持当前状态 */ }
    }
    showToast(error.message || t("toast.saveShortcutFailed"));
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* shortcuts: render                                                   */
/* ------------------------------------------------------------------ */

function renderShortcuts() {
  const grid = ui.shortcutsGrid;
  grid.replaceChildren();
  const usable = vaultIsUsable();
  renderCategories();
  const visible = state.shortcuts.filter(item => (item.category || "") === activeCategory);
  const count = visible.length;

  ui.shortcutCount.textContent = usable ? t("count.items", { count }) : t("shortcut.writeDisabled");
  ui.shortcutsEmpty.classList.toggle("is-hidden", !usable || count > 0);

  if (usable) {
    for (const shortcut of visible) {
      grid.append(createShortcutCard(shortcut));
    }
  }

  if (usable) {
    const add = el("button", {
      class: "shortcut-add",
      type: "button",
      "aria-label": t("aria.addShortcut")
    }, el("span", { class: "shortcut-add-inner" },
      svgIcon("plus"),
      el("span", { text: t("action.add") })
    ));
    grid.append(add);
  }
}

function createShortcutCard(shortcut) {
  const card = el("div", {
    class: "shortcut-card",
    role: "listitem",
    draggable: true,
    dataset: { id: shortcut.id, size: shortcut.size || "1x1" }
  });

  const hit = el("button", {
    class: "shortcut-hit",
    type: "button",
    "aria-label": t("aria.openShortcut", { title: shortcut.title }),
    title: shortcut.title
  });

  const host = new URL(shortcut.url).hostname;
  let colorIndex = 0;
  for (const char of host) colorIndex = (colorIndex * 31 + char.charCodeAt(0)) % 6;
  const iconBox = el("span", { class: "shortcut-icon", dataset: { tone: colorIndex } });
  const letter = el("span", { class: "icon-letter", text: firstLetter(shortcut.title) });
  const image = el("img", { alt: "", hidden: true, decoding: "async" });
  iconBox.append(letter, image);
  loadShortcutIcon(shortcut, letter, image);

  hit.append(iconBox, el("span", { class: "shortcut-title", text: shortcut.title }));
  card.append(hit);
  return card;
}

function loadShortcutIcon(shortcut, letter, image) {
  const sources = [];
  if (shortcut.icon) sources.push(shortcut.icon);
  if (state.settings.iconMode === "direct" && shortcut.iconUrl) sources.push(shortcut.iconUrl);
  const unique = [...new Set(sources.filter(Boolean))];
  if (!unique.length) return;

  image.referrerPolicy = "no-referrer";
  let index = 0;
  let settled = false;

  const tryNext = () => {
    if (settled) return;
    if (index >= unique.length) {
      settled = true;
      image.removeAttribute("src");
      image.hidden = true;
      return;
    }
    const source = unique[index++];
    image.onload = () => {
      if (settled) return;
      settled = true;
      image.onload = image.onerror = null;
      const asset = new URL(source, document.baseURI);
      if (asset.origin === "https://files.itab.link") {
        image.parentElement.dataset.itabIcon = asset.pathname;
      }
      // 品牌矢量图标是铺满画布的单色图形，留一点内边距才不会顶到圆角。
      if (/^(api\.iconify\.design|cdn\.simpleicons\.org)$/.test(asset.hostname)) {
        image.parentElement.dataset.glyph = "1";
      }
      // 矢量图可任意缩放；位图按屏幕像素密度限制显示尺寸。
      if (!asset.pathname.toLowerCase().endsWith(".svg") && !source.startsWith("data:image/svg+xml")) {
        const density = Math.max(1, window.devicePixelRatio || 1);
        image.style.maxWidth = `${image.naturalWidth / density}px`;
        image.style.maxHeight = `${image.naturalHeight / density}px`;
      }
      image.hidden = false;
      letter.hidden = true;
    };
    image.onerror = () => { image.onerror = null; tryNext(); };
    image.src = source;
  };
  tryNext();
}

function findShortcut(id) {
  return state.shortcuts.find((shortcut) => shortcut.id === id) || null;
}

function openShortcut(shortcut) {
  try {
    const url = normalizeUrl(shortcut.url);
    openInNewTab(url.href);
  } catch (error) {
    showToast(error.message || t("error.cannotOpen"));
  }
}

function handleShortcutGridClick(event) {
  if (event.target.closest(".shortcut-add")) {
    if (!state.savingShortcut) openShortcutDialog(null);
    return;
  }
  const card = event.target.closest(".shortcut-card");
  if (!card) return;
  const shortcut = findShortcut(card.dataset.id);
  if (!shortcut) return;
  if (event.target.closest(".shortcut-hit")) openShortcut(shortcut);
}

/* ------------------------------------------------------------------ */
/* shortcuts: drag reorder                                             */
/* ------------------------------------------------------------------ */

let dragShortcutId = null;

function clearDropTargets() {
  for (const node of ui.shortcutsGrid.querySelectorAll(".drop-target")) {
    node.classList.remove("drop-target");
  }
}

function handleDragStart(event) {
  const card = event.target.closest(".shortcut-card");
  if (!card) return;
  dragShortcutId = card.dataset.id;
  card.classList.add("dragging");
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-nami-shortcut", dragShortcutId);
    event.dataTransfer.setData("text/plain", dragShortcutId);
  }
}

function handleDragEnd() {
  document.querySelector("#category-list .category-drop")?.classList.remove("category-drop");
  dragShortcutId = null;
  for (const node of ui.shortcutsGrid.querySelectorAll(".dragging")) {
    node.classList.remove("dragging");
  }
  clearDropTargets();
}

function handleDragOver(event) {
  if (!dragShortcutId) return;
  const target = event.target.closest(".shortcut-card, .shortcut-add");
  if (!target) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  clearDropTargets();
  if (!target.classList.contains("dragging")) target.classList.add("drop-target");
}

async function handleDrop(event) {
  if (!dragShortcutId) return;
  const target = event.target.closest(".shortcut-card, .shortcut-add");
  if (!target) return;
  event.preventDefault();
  const draggedId = dragShortcutId;
  const toEnd = target.classList.contains("shortcut-add");
  const targetId = toEnd ? null : target.dataset.id;
  handleDragEnd();
  if (!toEnd && (!targetId || targetId === draggedId)) return;

  await persistShortcuts((list) => {
    const dragged = list.find((item) => item.id === draggedId);
    if (!dragged) return list;
    const rest = list.filter((item) => item.id !== draggedId);
    if (toEnd) {
      rest.push(dragged);
      return rest;
    }
    const index = rest.findIndex((item) => item.id === targetId);
    if (index < 0) { rest.push(dragged); return rest; }
    rest.splice(index, 0, dragged);
    return rest;
  });
}

/* ------------------------------------------------------------------ */
/* shortcuts: edit dialog                                              */
/* ------------------------------------------------------------------ */

function openShortcutDialog(shortcut) {
  if (!vaultIsUsable()) {
    showToast(t("error.vaultIntegrity"));
    return;
  }
  state.editingShortcut = shortcut ? { ...shortcut } : null;
  state.pendingIcon = undefined;
  state.savingShortcut = false;
  state.iconProbeToken += 1;
  state.probedIconUrl = undefined;
  state.probedIconFor = "";
  clearTimeout(iconProbeTimer);
  ui.shortcutIconPreview.classList.remove("probing");

  ui.shortcutForm.reset();
  const categories = document.getElementById("shortcut-category");
  categories.replaceChildren(...categoryNames().map(name => new Option(name || homeCategoryLabel, name)));
  categories.value = shortcut ? shortcut.category || "" : activeCategory;
  ui.shortcutError.hidden = true;
  ui.shortcutSave.disabled = false;
  ui.shortcutSave.textContent = shortcut ? t("action.saveChanges") : t("action.save");
  ui.shortcutDialogTitle.textContent = shortcut ? t("dialog.editSite") : t("dialog.addSite");
  ui.shortcutTitle.value = shortcut?.title || "";
  ui.shortcutUrl.value = shortcut?.url || "";
  ui.shortcutUrlPreview.textContent = "";
  ui.shortcutIconFile.value = "";
  setIconPreview(shortcut?.icon || "", firstLetter(shortcut?.title || ""));
  updateEditorUrlPreview();
  refreshEditorIconPreview();

  if (!ui.dialogShortcut.open) ui.dialogShortcut.showModal();
  window.setTimeout(() => {
    if (shortcut) ui.shortcutTitle.focus();
    else ui.shortcutUrl.focus();
  }, 30);
}

function setIconPreview(src, letterText) {
  const image = ui.shortcutIconPreview.querySelector("img");
  const letter = ui.shortcutIconPreview.querySelector(".icon-letter");
  letter.textContent = letterText || "?";
  letter.hidden = false;
  image.onload = image.onerror = null;
  image.hidden = true;
  image.removeAttribute("src");
  if (!src) return;
  image.onload = () => {
    image.hidden = false;
    letter.hidden = true;
  };
  image.onerror = () => {
    image.hidden = true;
    letter.hidden = false;
  };
  image.src = src;
}

function refreshEditorIconPreview() {
  if (state.pendingIcon !== undefined) {
    setIconPreview(state.pendingIcon, firstLetter(ui.shortcutTitle.value));
    return;
  }
  let url = null;
  try { url = normalizeUrl(ui.shortcutUrl.value); } catch { /* 输入尚未完整 */ }
  const original = state.editingShortcut;
  let src = original
    ? (original.icon || (state.settings.iconMode === "direct" ? original.iconUrl : ""))
    : "";
  // 没有自定义/已有图标时，若当前网址已探测到 favicon，则实时预览它
  if (!src && state.settings.iconMode === "direct" && url && state.probedIconUrl
      && state.probedIconFor === url.href) {
    src = state.probedIconUrl;
  }
  const fallback = firstLetter(ui.shortcutTitle.value || (url ? titleFromUrl(url.href) : ""));
  setIconPreview(src, fallback);
}

let iconProbeTimer = 0;

/** 网址变化后防抖调度一次 favicon 探测，用于添加/编辑弹窗的实时图标预览。 */
function scheduleIconProbe() {
  clearTimeout(iconProbeTimer);
  state.iconProbeToken += 1;
  state.probedIconUrl = undefined;
  state.probedIconFor = "";
  let url = null;
  try { url = normalizeUrl(ui.shortcutUrl.value); } catch { url = null; }
  if (!url || state.settings.iconMode !== "direct") {
    refreshEditorIconPreview();
    return;
  }
  const original = state.editingShortcut;
  // 编辑已有项目且网址、图标都没变时，直接沿用旧图标，不必再探测
  if (original && original.url === url.href && (original.icon || original.iconUrl)) {
    refreshEditorIconPreview();
    return;
  }
  const token = state.iconProbeToken;
  ui.shortcutIconPreview.classList.add("probing");
  iconProbeTimer = setTimeout(() => { void runIconProbe(url.href, token); }, 400);
}

async function runIconProbe(pageUrl, token) {
  let current = null;
  try { current = normalizeUrl(ui.shortcutUrl.value); } catch { /* 已被清空 */ }
  // token 已过期：预览动画归新一轮探测管，这里不再碰
  if (token !== state.iconProbeToken || current?.href !== pageUrl) return;
  try {
    const probed = await probeFavicon(pageUrl, { thirdParty: state.settings.iconThirdParty });
    if (token !== state.iconProbeToken) return;
    if (probed) {
      state.probedIconUrl = probed;
      state.probedIconFor = pageUrl;
      if (state.pendingIcon === undefined) {
        setIconPreview(probed, firstLetter(ui.shortcutTitle.value));
      }
    }
  } finally {
    if (token === state.iconProbeToken) {
      ui.shortcutIconPreview.classList.remove("probing");
    }
  }
}

function updateEditorUrlPreview() {
  const raw = ui.shortcutUrl.value.trim();
  if (!raw) { ui.shortcutUrlPreview.textContent = ""; return; }
  const resolved = resolveDirectUrl(raw);
  if (resolved.type === "url") {
    ui.shortcutUrlPreview.textContent = t("preview.willOpen", { host: resolved.url.hostname });
  } else if (resolved.type === "error") {
    ui.shortcutUrlPreview.textContent = t("preview.onlyHttp");
  } else {
    ui.shortcutUrlPreview.textContent = t("preview.looksLikeSearch");
  }
}

async function saveShortcut(event) {
  event.preventDefault();
  if (state.savingShortcut) return;
  ui.shortcutError.hidden = true;

  let url;
  try {
    url = normalizeUrl(ui.shortcutUrl.value);
  } catch (error) {
    showShortcutError(error.message || t("error.badUrl"));
    ui.shortcutUrl.focus();
    return;
  }

  const title = cleanText(ui.shortcutTitle.value, 64) || titleFromUrl(url.href);
  const original = state.editingShortcut;
  const pending = state.pendingIcon;
  const icon = pending !== undefined ? pending : (original?.icon || "");
  const iconCleared = icon === "";
  let iconUrl = original?.iconUrl || "";

  state.savingShortcut = true;
  ui.shortcutSave.disabled = true;
  ui.shortcutUrl.disabled = true;
  ui.shortcutTitle.disabled = true;
  ui.shortcutSave.textContent = t("action.saving");

  try {
    if (state.settings.iconMode !== "direct") {
      if (!original || original.url !== url.href) iconUrl = "";
    } else {
      const needsProbe = !original || original.url !== url.href || iconCleared;
      if (needsProbe) {
        // 输入时已探测过且目标一致就直接复用，避免保存时再探测一次
        const cached = state.probedIconFor === url.href ? state.probedIconUrl : undefined;
        if (cached) {
          iconUrl = cached;
        } else {
          ui.shortcutSave.textContent = t("action.fetchingIcon");
          const probed = await probeFavicon(url.href, { thirdParty: state.settings.iconThirdParty });
          iconUrl = probed || (original?.url === url.href ? original.iconUrl : "");
        }
      }
    }

    const record = {
      id: original?.id || uid(),
      category: document.getElementById("shortcut-category").value,
      title,
      url: url.href,
      icon,
      iconUrl,
      size: SHORTCUT_SIZES.has(original?.size) ? original.size : "1x1",
      createdAt: original?.createdAt || new Date().toISOString()
    };

    const result = await persistShortcuts((list) => {
      if (original) {
        const index = list.findIndex((item) => item.id === original.id);
        if (index < 0) return [...list, record];
        const copy = list.slice();
        copy[index] = record;
        return copy;
      }
      return [...list, record];
    });

    if (result) {
      ui.dialogShortcut.close();
      showToast(original ? t("toast.shortcutUpdated") : t("toast.shortcutAdded"));
    }
  } finally {
    state.savingShortcut = false;
    ui.shortcutSave.disabled = false;
    ui.shortcutSave.textContent = state.editingShortcut ? t("action.saveChanges") : t("action.save");
    ui.shortcutUrl.disabled = false;
    ui.shortcutTitle.disabled = false;
  }
}

function showShortcutError(message) {
  ui.shortcutError.textContent = message;
  ui.shortcutError.hidden = false;
}

async function deleteShortcut(shortcut) {
  if (!vaultIsUsable()) return;
  // 右键菜单/小图标删除均直接生效，不再二次确认
  const result = await persistShortcuts((list) => list.filter((item) => item.id !== shortcut.id));
  if (result) showToast(t("toast.deleted", { title: shortcut.title }));
}

async function handleIconFile(file) {
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showShortcutError(t("error.iconTooLarge"));
    return;
  }
  const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const ext = /\.([a-z0-9]+)$/i.exec(file.name || "")?.[1]?.toLowerCase();
  if (!allowed.includes(file.type) && !["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) {
    showShortcutError(t("error.iconType"));
    return;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(t("error.iconRead")));
      image.src = objectUrl;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error(t("error.iconSize"));
    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("error.iconProcess"));
    const scale = Math.min(size / image.naturalWidth, size / image.naturalHeight);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.drawImage(image, Math.round((size - width) / 2), Math.round((size - height) / 2), width, height);
    const data = sanitizeIconData(canvas.toDataURL("image/png"));
    if (!data) throw new Error(t("error.iconEncode"));
    state.pendingIcon = data;
    setIconPreview(data, firstLetter(ui.shortcutTitle.value));
    ui.shortcutError.hidden = true;
  } catch (error) {
    showShortcutError(error.message || t("error.iconFailed"));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/* ------------------------------------------------------------------ */
/* context menu                                                        */
/* ------------------------------------------------------------------ */

function showContextMenu(event, shortcut) {
  if (!vaultIsUsable()) return;
  event.preventDefault();
  hideCategoryMenu();
  state.contextShortcutId = shortcut.id;
  const dockButton = ui.contextMenu.querySelector("[data-dock-pin]");
  dockButton.disabled = true;
  state.contextDockPinned = false;
  state.contextDockUnavailable = false;
  dockButton.textContent = t("menu.pinDock");
  readPins().then(ids => {
    if (state.contextShortcutId !== shortcut.id) return;
    const pinned = ids.includes(shortcut.id);
    dockButton.dataset.contextAction = pinned ? "unpin" : "pin";
    state.contextDockPinned = pinned;
    dockButton.textContent = pinned ? t("menu.unpinDock") : t("menu.pinDock");
    dockButton.disabled = false;
  }).catch(() => {
    if (state.contextShortcutId !== shortcut.id) return;
    state.contextDockUnavailable = true;
    dockButton.textContent = t("menu.dockUnavailable");
  });
  updateLayoutChips();
  ui.contextMenu.hidden = false;
  const rect = ui.contextMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
  ui.contextMenu.style.left = `${left}px`;
  ui.contextMenu.style.top = `${top}px`;
  ui.contextMenu.querySelector("button")?.focus();
}

function hideContextMenu() {
  ui.contextMenu.hidden = true;
  state.contextShortcutId = null;
}

/** 分类标签（主页不可编辑）右键菜单：改名 / 删除。 */
function showCategoryMenu(event, name, point) {
  if (!name || !vaultIsUsable()) return;
  event.preventDefault?.();
  hideContextMenu();
  state.contextCategoryName = name;
  ui.contextCategoryMenu.hidden = false;
  const rect = ui.contextCategoryMenu.getBoundingClientRect();
  const x = point?.x ?? event.clientX;
  const y = point?.y ?? event.clientY;
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  ui.contextCategoryMenu.style.left = `${left}px`;
  ui.contextCategoryMenu.style.top = `${top}px`;
  ui.contextCategoryMenu.querySelector("button")?.focus();
}

function hideCategoryMenu() {
  if (!ui.contextCategoryMenu) return;
  ui.contextCategoryMenu.hidden = true;
  state.contextCategoryName = null;
}

/** 高亮当前快捷方式对应的占格胶囊。 */
function updateLayoutChips() {
  const shortcut = findShortcut(state.contextShortcutId);
  const current = shortcut && SHORTCUT_SIZES.has(shortcut.size) ? shortcut.size : "1x1";
  for (const chip of ui.contextMenu.querySelectorAll("[data-layout]")) {
    chip.setAttribute("aria-checked", chip.dataset.layout === current ? "true" : "false");
  }
}

async function applyLayoutChoice(value) {
  if (!SHORTCUT_SIZES.has(value)) return;
  const id = state.contextShortcutId;
  hideContextMenu();
  if (!id) return;
  await persistShortcuts((list) => {
    const target = list.find((item) => item.id === id);
    if (!target || (target.size || "medium") === value) return list;
    return list.map((item) => item.id === id ? { ...item, size: value } : item);
  });
}

async function handleContextAction(action) {
  const shortcut = findShortcut(state.contextShortcutId);
  hideContextMenu();
  if (!shortcut) return;
  if (action === "edit") openShortcutDialog(shortcut);
  else if (action === "delete") deleteShortcut(shortcut);
  else if (action === "pin" || action === "unpin") {
    try {
      if (action === "pin") await pinShortcut(shortcut.id);
      else await updateDockPosition(shortcut.id, null, false);
      showToast(action === "pin" ? t("toast.pinned") : t("toast.unpinned"));
    } catch (error) {
      showToast(error.message || t("toast.dockUpdateFailed"));
    }
  }
  else if (action === "copy") {
    try {
      await navigator.clipboard.writeText(shortcut.url);
      showToast(t("toast.linkCopied"));
    } catch {
      showToast(t("toast.copyFailed"));
    }
  }
}

/* ------------------------------------------------------------------ */
/* wallpaper                                                           */
/* ------------------------------------------------------------------ */

function getDisplayableProjects() {
  return state.projects.filter((project) => project.hasVisual);
}

async function initWallpaper() {
  await refreshWallpaper({ initial: true });
}

async function refreshWallpaper({ initial = false } = {}) {
  const token = ++state.scanToken;
  state.scanning = true;
  state.permissionError = false;
  setSourceButtonsBusy(true);
  if (ui.dialogLibrary.open) ui.libraryStatus.textContent = t("library.reading");
  renderSources();

  try {
    const roots = await listWallpaperRoots();
    if (token !== state.scanToken) return;
    state.roots = roots;

    if (!roots.length) {
      state.projects = [];
      state.rootStates = [];
      renderSources();
      updatePermissionChip();
      applyWallpaper({ initial });
      return;
    }

    const result = await scanRoots(roots, { useCache: initial });
    if (token !== state.scanToken) return;
    state.projects = result.projects;
    state.rootStates = result.states;
    renderSources();
    updatePermissionChip();
    applyWallpaper({ initial });
    scheduleRotation();
  } catch (error) {
    if (token === state.scanToken) {
      showToast(t("toast.scanFailed", { message: error.message }));
    }
  } finally {
    if (token === state.scanToken) {
      state.scanning = false;
      setSourceButtonsBusy(false);
      renderSources();
      if (ui.dialogLibrary.open) {
        resetLibraryResources();
        renderLibrary();
      }
    }
  }
}

function setSourceButtonsBusy(busy) {
  if (ui.sourceAdd) ui.sourceAdd.disabled = busy;
  if (ui.sourceRescan) ui.sourceRescan.disabled = busy;
  ui.libraryRefresh.disabled = busy;
}

function updatePermissionChip() {
  const needed = state.permissionError || state.rootStates.some((item) => item.status === "permission");
  ui.permissionButton.classList.toggle("is-hidden", !needed);
}

function applyWallpaper({ initial = false } = {}) {
  if (!state.settings.wallpaperEnabled) {
    clearWallpaper();
    return;
  }

  const displayable = getDisplayableProjects();
  if (!displayable.length) {
    if (state.rootStates.some((item) => item.status === "permission")) {
      clearWallpaper();
    } else if (!state.roots.length) {
      clearWallpaper();
    } else if (state.scanning) {
      clearWallpaper();
    } else {
      clearWallpaper();
    }
    scheduleRotation();
    return;
  }

  const refreshed = !initial && displayable.find(project => project.id === state.current?.id);
  if (refreshed) {
    setWallpaper(refreshed);
    return;
  }

  let target;
  if (state.settings.wallpaperMode === "fixed") {
    target = displayable.find((project) => project.id === state.settings.wallpaperId)
      || displayable.find((project) => project.id === readLastWallpaperId())
      || displayable[0];
    if (target.id !== state.settings.wallpaperId) {
      state.settings.wallpaperId = target.id;
      scheduleSettingsSave();
    }
  } else {
    const lastId = readLastWallpaperId();
    const lastIndex = displayable.findIndex((project) => project.id === lastId);
    target = displayable[(lastIndex + 1) % displayable.length];
  }

  setWallpaper(target);
  scheduleRotation();
}

async function setWallpaper(project) {
  if (!project) return;
  const token = ++state.wallpaperToken;
  state.permissionError = false;
  state.manualPause = false;
  state.pendingVideoRetry = null;

  writeLastWallpaperId(project.id);

  let media;
  try {
    media = await createWallpaperNode(project, { muted: state.settings.mute });
  } catch (error) {
    if (token !== state.wallpaperToken) return;
    if (error instanceof WallpaperAccessError || error.code === "WALLPAPER_ACCESS") {
      state.permissionError = true;
      updatePermissionChip();
      showToast(t("toast.permissionLost"));
      clearWallpaper();
    } else {
      showToast(t("toast.loadWallpaperFailed", { message: error.message }));
      clearWallpaper();
    }
    return;
  }

  if (token !== state.wallpaperToken) {
    media.cleanup();
    return;
  }

  const slide = el("div", { class: "wallpaper-slide", dataset: { kind: media.kind || "fallback" } });
  slide.append(media.node);
  ui.wallpaperRoot.append(slide);
  ui.wallpaperRoot.classList.remove("is-empty");
  document.body.classList.remove("no-wallpaper");
  document.body.classList.add("has-wallpaper");

  const live = { slide, cleanup: media.cleanup };
  state.liveSlides.add(live);
  const previous = state.currentSlide;
  state.current = project;
  state.currentSlide = { slide, media, live };
  // 后台标签页里浏览器会暂缓解码，视频可能超时回退成预览图。等页面可见后再试一次。
  if (project.kind === "video" && !media.video) state.pendingVideoRetry = project.id;

  if (media.video) {
    media.video.muted = state.settings.mute;
    media.video.addEventListener("play", updatePlayPauseIcon);
    media.video.addEventListener("pause", updatePlayPauseIcon);
    media.video.play().catch(() => {
      if (token !== state.wallpaperToken) return;
      // 有声自动播放可能被浏览器拦截；静音重试一次，并让设置与画面保持一致。
      if (!media.video.muted) {
        media.video.muted = true;
        state.settings.mute = true;
        saveSettingsNow();
        updateMuteIcon();
        media.video.play().catch(() => {});
      }
    });
  }

  updateWallpaperControls();

  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (token !== state.wallpaperToken) {
        slide.remove();
        media.cleanup();
        state.liveSlides.delete(live);
        return;
      }
      slide.classList.add("is-active");
      if (previous) {
        previous.slide.classList.remove("is-active");
        previous.slide.classList.add("is-leaving");
        const old = previous.live;
        window.setTimeout(() => {
          old.slide.remove();
          old.cleanup();
          state.liveSlides.delete(old);
        }, 1250);
      }
    });
  });
}

function clearWallpaper() {
  state.wallpaperToken += 1;
  state.current = null;
  state.currentSlide = null;
  state.pendingVideoRetry = null;
  state.manualPause = false;
  for (const live of state.liveSlides) {
    live.slide.remove();
    try { live.cleanup(); } catch { /* ignore */ }
  }
  state.liveSlides.clear();
  ui.wallpaperRoot.replaceChildren();
  ui.wallpaperRoot.classList.add("is-empty");
  document.body.classList.remove("has-wallpaper");
  document.body.classList.add("no-wallpaper");
  updateWallpaperControls();
}

function readLastWallpaperId() {
  try {
    const current = localStorage.getItem(LAST_WALLPAPER_KEY);
    if (current !== null) return current;
    // 旧键迁移到新键
    const legacy = localStorage.getItem(LEGACY_LAST_WALLPAPER_KEY);
    if (legacy !== null) {
      localStorage.setItem(LAST_WALLPAPER_KEY, legacy);
      localStorage.removeItem(LEGACY_LAST_WALLPAPER_KEY);
    }
    return legacy;
  } catch {
    return null;
  }
}

function writeLastWallpaperId(id) {
  try {
    localStorage.setItem(LAST_WALLPAPER_KEY, id);
    localStorage.removeItem(LEGACY_LAST_WALLPAPER_KEY);
  } catch { /* localStorage 不可用时忽略 */ }
}

function stepWallpaper(direction) {
  const displayable = getDisplayableProjects();
  if (displayable.length < 2) return;
  const currentIndex = state.current
    ? displayable.findIndex((project) => project.id === state.current.id)
    : -1;
  const nextIndex = (currentIndex + direction + displayable.length) % displayable.length;
  const project = displayable[nextIndex];
  if (state.settings.wallpaperMode === "fixed") {
    state.settings.wallpaperId = project.id;
    saveSettingsNow();
  }
  setWallpaper(project);
}

function updateWallpaperControls() {
  const displayable = getDisplayableProjects();
  const isVideo = Boolean(state.currentSlide?.media?.video);
  const hasCurrent = Boolean(state.current);
  ui.wallpaperPrev.disabled = !hasCurrent || displayable.length < 2;
  ui.wallpaperNext.disabled = !hasCurrent || displayable.length < 2;
  ui.wallpaperPlayPause.classList.toggle("is-hidden", !isVideo);
  ui.wallpaperMute.classList.toggle("is-hidden", !isVideo);
  if (isVideo) {
    updateMuteIcon();
    updatePlayPauseIcon();
  }
}

function updatePlayPauseIcon() {
  const video = state.currentSlide?.media?.video;
  if (!video) return;
  const use = ui.wallpaperPlayPause.querySelector("use");
  if (use) use.setAttribute("href", video.paused ? "#icon-play" : "#icon-pause");
  ui.wallpaperPlayPause.setAttribute("aria-label", video.paused ? t("aria.playWallpaper") : t("aria.pauseWallpaper"));
  ui.wallpaperPlayPause.title = video.paused ? t("action.play") : t("action.pause");
}

function updateMuteIcon() {
  const muted = state.settings.mute;
  const use = ui.wallpaperMute.querySelector("use");
  if (use) use.setAttribute("href", muted ? "#icon-volume-off" : "#icon-volume");
  ui.wallpaperMute.setAttribute("aria-label", muted ? t("action.unmute") : t("action.mute"));
  ui.wallpaperMute.title = muted ? t("action.unmute") : t("action.mute");
}

function toggleMute() {
  state.settings.mute = !state.settings.mute;
  saveSettingsNow();
  if (ui.settingMute) ui.settingMute.checked = state.settings.mute;
  state.currentSlide?.media?.video && (state.currentSlide.media.video.muted = state.settings.mute);
  updateMuteIcon();
  updateWallpaperControls();
  if (!state.settings.mute && state.currentSlide?.media?.video && !state.manualPause) {
    state.currentSlide.media.video.play().catch(() => {
      showToast(t("toast.autoplayBlocked"));
    });
  }
}

function togglePlayPause() {
  const video = state.currentSlide?.media?.video;
  if (!video) return;
  if (video.paused) {
    state.manualPause = false;
    video.play().catch(() => showToast(t("toast.videoUnavailable")));
  } else {
    state.manualPause = true;
    video.pause();
  }
}

function scheduleRotation() {
  if (state.rotationTimer) {
    window.clearInterval(state.rotationTimer);
    state.rotationTimer = 0;
  }
  if (!state.settings.wallpaperEnabled || state.settings.wallpaperMode !== "interval") return;
  if (getDisplayableProjects().length < 2) return;
  const ms = state.settings.rotationMinutes * 60 * 1000;
  state.rotationTimer = window.setInterval(() => {
    if (document.hidden) return;
    stepWallpaper(1);
  }, ms);
}

/* ------------------------------------------------------------------ */
/* sources                                                             */
/* ------------------------------------------------------------------ */

function renderSources() {
  if (!ui.wallpaperSources) return;
  ui.wallpaperSources.replaceChildren();
  if (!state.roots.length) {
    ui.wallpaperSources.append(el("div", { class: "source-empty", text: t("source.empty") }));
    return;
  }

  for (const root of state.roots) {
    const status = state.rootStates.find((item) => item.rootId === root.id);
    const row = el("div", { class: "source-item", dataset: { rootId: root.id } });
    const icon = el("span", { class: "source-item-icon" });
    icon.append(svgIcon("folder"));
    const copy = el("div", { class: "source-item-copy" });
    copy.append(el("strong", { text: root.name || t("source.defaultName"), title: root.name || "" }));
    let line = t("source.waiting");
    let statusClass = "source-status";
    if (status) {
      if (status.status === "ok") { line = t("source.count", { count: status.count }); statusClass += " is-ok"; }
      else if (status.status === "empty") { line = t("source.noProjectJson"); statusClass += " is-warn"; }
      else if (status.status === "permission") { line = t("source.needPermission"); statusClass += " is-warn"; }
      else { line = status.error || t("source.readFailed"); statusClass += " is-warn"; }
    } else if (state.scanning) {
      line = t("source.scanning");
    }
    copy.append(el("span", { class: statusClass, text: line }));

    const actions = el("div", { class: "source-item-actions" });
    if (status?.status === "permission") {
      actions.append(el("button", {
        class: "text-button", type: "button", text: t("action.authorize"),
        dataset: { sourceAction: "authorize" }
      }));
    }
    const remove = el("button", {
      class: "icon-button small-icon", type: "button",
      "aria-label": t("aria.removeSource", { name: root.name }), title: t("action.remove"),
      dataset: { sourceAction: "remove" }
    });
    remove.append(svgIcon("trash"));
    actions.append(remove);

    row.append(icon, copy, actions);
    if (status?.status !== "ok") row.classList.add("is-warning");
    ui.wallpaperSources.append(row);
  }
}

async function handleSourceAction(event) {
  const button = event.target.closest("[data-source-action]");
  if (!button) return;
  const row = button.closest(".source-item");
  if (!row) return;
  const root = state.roots.find((item) => item.id === row.dataset.rootId);
  if (!root) return;

  if (button.dataset.sourceAction === "authorize") {
    button.disabled = true;
    const result = await requestPermissionForRoot(root.handle);
    if (result === "granted") {
      showToast(t("toast.permissionRestored"));
      await refreshWallpaper({ initial: false });
    } else {
      button.disabled = false;
      showToast(t("toast.noPermission"));
    }
    return;
  }

  if (button.dataset.sourceAction === "remove") {
    const confirmed = await askConfirm({
      title: t("dialog.removeSourceTitle"),
      message: t("dialog.removeSourceMessage"),
      confirmText: t("action.remove"),
      danger: true
    });
    if (!confirmed) return;
    try {
      await removeWallpaperRoot(root.id);
      state.projects = state.projects.filter((project) => project.rootId !== root.id);
      await refreshWallpaper({ initial: false });
      showToast(t("toast.sourceRemoved"));
    } catch (error) {
      showToast(t("toast.removeFailed", { message: error.message }));
    }
  }
}

async function addSource() {
  if (state.pickingSource) return false;
  if (typeof window.showDirectoryPicker !== "function") {
    showToast(t("toast.folderUnsupported"));
    return false;
  }
  state.pickingSource = true;
  try {
    const handle = await pickWallpaperRoot();
    const roots = await listWallpaperRoots();
    for (const root of roots) {
      if (await isSameRoot(handle, root.handle)) {
        showToast(t("toast.alreadyAdded"));
        return false;
      }
    }
    await addWallpaperRoot(handle);
    await refreshWallpaper({ initial: false });
    showToast(t("toast.sourceConnected"));
    return true;
  } catch (error) {
    if (error?.name === "AbortError") return false;
    if (error?.name === "SecurityError") {
      showToast(t("toast.folderDenied"));
    } else {
      showToast(error.message || t("toast.addFolderFailed"));
    }
    return false;
  } finally {
    state.pickingSource = false;
  }
}

async function authorizeFromChip() {
  if (!state.roots.length) {
    openSettings("wallpaper");
    return;
  }
  let granted = false;
  for (const root of state.roots) {
    if (await permissionForRoot(root.handle) === "granted") continue;
    const result = await requestPermissionForRoot(root.handle);
    if (result === "granted") granted = true;
  }
  if (granted) {
    await refreshWallpaper({ initial: false });
    showToast(t("toast.permissionRestoredAll"));
  } else {
    openSettings("wallpaper");
    showToast(t("toast.authorizeEach"));
  }
}

/* ------------------------------------------------------------------ */
/* library                                                             */
/* ------------------------------------------------------------------ */

function openLibrary() {
  if (ui.dialogLibrary.open) return;
  resetLibraryResources();
  state.libraryFilter = "";
  ui.libraryFilterInput.value = "";
  ui.dialogLibrary.showModal();
  renderLibrary();
  window.setTimeout(() => ui.libraryFilterInput.focus({ preventScroll: true }), 40);
}

function resetLibraryResources() {
  for (const url of state.libraryUrls) {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }
  state.libraryUrls.clear();
  state.libraryCache.clear();
}

function libraryTypeLabel(project) {
  if (project.kind === "video") return t("library.typeVideo");
  if (project.type === "scene") return t("library.typeScene");
  if (project.type === "web") return t("library.typeWeb");
  return t("library.typeImage");
}

function renderLibrary() {
  const grid = ui.libraryGrid;
  grid.replaceChildren();
  const displayable = getDisplayableProjects();
  const filter = state.libraryFilter.trim().toLowerCase();

  const filtered = displayable.filter((project) => {
    if (!filter) return true;
    return `${project.title} ${project.type} ${project.tags.join(" ")}`.toLowerCase().includes(filter);
  });

  ui.libraryStatus.textContent = state.scanning
    ? t("library.reading")
    : t("library.summary", { displayable: displayable.length, total: state.projects.length });
  ui.libraryEmpty.classList.toggle("is-hidden", filtered.length > 0);
  ui.libraryEmpty.textContent = displayable.length === 0
    ? (state.scanning ? t("library.emptyReading") : t("library.empty"))
    : t("library.noMatch");
  ui.libraryRandom.disabled = displayable.length === 0;

  for (const project of filtered) {
    const isCurrent = state.current?.id === project.id;
    const card = el("button", {
      class: `library-card${isCurrent ? " is-current" : ""}`,
      type: "button",
      "aria-label": t("aria.preview", { title: project.title }),
      dataset: { projectId: project.id }
    });

    const thumb = el("div", { class: "library-thumb" });
    const letter = el("span", { class: "thumb-letter", text: firstLetter(project.title) });
    const image = el("img", { alt: "", loading: "lazy", decoding: "async" });
    const badge = el("span", { class: "thumb-badge", text: libraryTypeLabel(project) });
    thumb.append(letter, image, badge);
    if (isCurrent) {
      const current = el("span", { class: "thumb-current", title: t("library.current") });
      current.append(svgIcon("check"));
      thumb.append(current);
    }

    const copy = el("div", { class: "library-card-copy" },
      el("strong", { text: project.title, title: project.title }),
      el("span", { text: project.rootName || t("library.rootDefault") })
    );
    card.append(thumb, copy);
    card.addEventListener("click", () => previewLibraryProject(project));
    grid.append(card);
    loadLibraryThumb(project, image, letter);
  }
}

function revealLibraryImage(image, letter, url) {
  image.hidden = false;
  image.onload = () => {
    image.hidden = false;
    letter.hidden = true;
  };
  image.onerror = () => {
    image.hidden = true;
    letter.hidden = false;
    image.removeAttribute("src");
  };
  image.src = url;
}

async function loadLibraryThumb(project, image, letter) {
  if (state.libraryCache.has(project.id)) {
    revealLibraryImage(image, letter, state.libraryCache.get(project.id));
    return;
  }
  if (!project.previewHandle && project.kind !== "image") return;
  try {
    const url = project.previewHandle ? await previewUrlFor(project)
      : URL.createObjectURL(await wallpaperFile(project));
    if (!url) return;
    if (!ui.dialogLibrary.open || !image.isConnected) {
      URL.revokeObjectURL(url);
      return;
    }
    state.libraryCache.set(project.id, url);
    state.libraryUrls.add(url);
    revealLibraryImage(image, letter, url);
  } catch (error) {
    if (error instanceof WallpaperAccessError) {
      state.permissionError = true;
      updatePermissionChip();
    }
  }
}

let previewSession = null;

function clearPreview() {
  previewSession?.media?.cleanup();
  previewSession = null;
  document.getElementById("preview-stage").replaceChildren();
}

async function previewLibraryProject(project) {
  const dialog = document.getElementById("preview-dialog");
  const stage = document.getElementById("preview-stage");
  const info = document.getElementById("preview-info");
  const apply = document.getElementById("preview-apply");
  clearPreview();
  const session = { project, media: null };
  previewSession = session;
  document.getElementById("preview-title").textContent = project.title;
  info.textContent = libraryTypeLabel(project);
  stage.textContent = t("preview.loading");
  apply.disabled = true;
  dialog.showModal();
  try {
    const media = await createWallpaperNode(project, { muted: true, allowPreviewFallback: false });
    if (!dialog.open || previewSession !== session) { media.cleanup(); return; }
    session.media = media;
    if (!media.kind) { stage.textContent = t("preview.unavailable"); return; }
    media.node.removeAttribute("aria-hidden");
    if (media.video) {
      media.video.controls = true;
      media.video.play().catch(() => {});
    } else {
      media.node.alt = project.title;
    }
    stage.replaceChildren(media.node);
    const width = media.video?.videoWidth || media.node.naturalWidth;
    const height = media.video?.videoHeight || media.node.naturalHeight;
    session.infoSize = width && height ? `${width} × ${height}` : "";
    info.textContent = [libraryTypeLabel(project), session.infoSize].filter(Boolean).join(" · ");
    apply.disabled = false;
  } catch (error) {
    if (previewSession === session) stage.textContent = error.message || t("preview.failed");
  }
}

function chooseLibraryProject(project) {
  state.settings.wallpaperMode = "fixed";
  state.settings.wallpaperId = project.id;
  saveSettingsNow();
  ui.dialogLibrary.close();
  setWallpaper(project);
  scheduleRotation();
  showToast(t("toast.fixed", { title: project.title }));
}

function randomLibraryProject() {
  const displayable = getDisplayableProjects();
  if (!displayable.length) { showToast(t("toast.noWallpapers")); return; }
  const pool = displayable.length > 1
    ? displayable.filter((project) => project.id !== state.current?.id)
    : displayable;
  const project = pool[Math.floor(Math.random() * pool.length)];
  previewLibraryProject(project);
}

/* ------------------------------------------------------------------ */
/* settings dialog                                                     */
/* ------------------------------------------------------------------ */

function fillAppVersion() {
  const node = document.getElementById("app-version");
  if (!node) return;
  try { node.textContent = chrome.runtime?.getManifest?.().version || ""; } catch { node.textContent = ""; }
}

function renderCustomEngines() {
  const list = document.getElementById("custom-engine-list");
  if (!list) return;
  const engines = state.settings.customEngines || [];
  list.replaceChildren(...engines.map((engine) => el("div", { class: "custom-engine" },
    el("span", { class: "custom-engine-label", text: engine.label }),
    el("code", { class: "custom-engine-url", text: engine.url }),
    el("button", {
      class: "icon-button small-icon", type: "button",
      "aria-label": t("aria.deleteEngine", { label: engine.label }), title: t("menu.delete"),
      dataset: { removeEngine: engine.id }
    }, svgIcon("trash")))));
  list.hidden = engines.length === 0;
}

function addCustomEngine() {
  const labelInput = document.getElementById("custom-engine-label");
  const urlInput = document.getElementById("custom-engine-url");
  if (!labelInput || !urlInput) return;
  const engine = sanitizeCustomEngine({ label: labelInput.value, url: urlInput.value });
  if (!engine) {
    urlInput.setCustomValidity(t("error.engineFields"));
    urlInput.reportValidity();
    return;
  }
  const engines = sanitizeCustomEngines([...(state.settings.customEngines || []), engine]);
  if (!engines.some((item) => item.id === engine.id)) {
    urlInput.setCustomValidity(t("error.engineDuplicate"));
    urlInput.reportValidity();
    return;
  }
  labelInput.value = "";
  urlInput.value = "";
  urlInput.setCustomValidity("");
  patchSettings({ customEngines: engines }, { immediate: true });
  buildEngineOptions();
  populateSettings();
}

function removeCustomEngine(engineId) {
  const engines = (state.settings.customEngines || []).filter((item) => item.id !== engineId);
  const patch = { customEngines: engines };
  if (state.settings.searchEngine === engineId) patch.searchEngine = DEFAULT_SETTINGS.searchEngine;
  patchSettings(patch, { immediate: true });
  buildEngineOptions();
  populateSettings();
}

/** 新增控件的监听：自定义搜索引擎、第三方图标开关。语言选择由 i18n 模块接管。 */
function bindSettingsExtras() {
  const add = document.getElementById("custom-engine-add");
  const list = document.getElementById("custom-engine-list");
  const urlInput = document.getElementById("custom-engine-url");
  const thirdParty = document.getElementById("setting-icon-third-party");
  if (add) add.addEventListener("click", addCustomEngine);
  if (urlInput) urlInput.addEventListener("input", () => urlInput.setCustomValidity(""));
  if (list) {
    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-engine]");
      if (button) removeCustomEngine(button.dataset.removeEngine);
    });
  }
  if (thirdParty) {
    thirdParty.addEventListener("change", () => {
      // 重新探测：关闭时把已缓存的第三方图标换成网站自身图标
      patchSettings({ iconThirdParty: thirdParty.checked, iconSourceVersion: 0 }, { immediate: true });
      refreshShortcutIconsOnce().catch(() => {});
    });
  }
  const language = document.getElementById("setting-language");
  if (language) {
    language.addEventListener("change", () => {
      const choice = LANGUAGE_CHOICES.includes(language.value) ? language.value : "auto";
      // 先保存设置，再切换语言并重画界面。
      patchSettings({ language: choice }, { immediate: true });
      applyLanguage(choice);
    });
  }
}

/** 切换界面语言：静态文案交给 applyI18n，动态文案重新渲染一遍。 */
function applyLanguage(choice) {
  setLanguage(choice);
  applyI18n(document);
  document.title = t("app.title");
  renderCategories();
  renderShortcuts();
  buildEngineOptions();
  renderEngineList();
  updateEngineLabel();
  renderCustomEngines();
  renderSources();
  renderVaultStatus();
  populateSettings();
  updateDateAndGreeting(true);
  if (ui.dialogLibrary?.open) renderLibrary();
  refreshOpenDialogs();
}

/** 已经打开的对话框里，标题、按钮与状态文案也要跟着换语言。 */
function refreshOpenDialogs() {
  if (ui.dialogShortcut?.open) {
    ui.shortcutDialogTitle.textContent = state.editingShortcut ? t("dialog.editSite") : t("dialog.addSite");
    ui.shortcutSave.textContent = state.savingShortcut
      ? t("action.saving")
      : (state.editingShortcut ? t("action.saveChanges") : t("action.save"));
  }
  if (previewSession?.project) {
    const info = document.getElementById("preview-info");
    if (info) {
      info.textContent = [libraryTypeLabel(previewSession.project), previewSession.infoSize].filter(Boolean).join(" · ");
    }
  }
  if (!ui.contextMenu?.hidden) {
    const dockButton = ui.contextMenu.querySelector("[data-dock-pin]");
    if (dockButton) {
      dockButton.textContent = state.contextDockUnavailable
        ? t("menu.dockUnavailable")
        : (state.contextDockPinned ? t("menu.unpinDock") : t("menu.pinDock"));
    }
  }
}

function populateSettings() {
  const settings = state.settings;
  ui.settingWallpaperEnabled.checked = settings.wallpaperEnabled;
  ui.settingWallpaperMode.value = settings.wallpaperMode;
  ui.settingRotation.value = String(settings.rotationMinutes);
  ui.settingRotation.disabled = settings.wallpaperMode !== "interval";
  ui.settingFit.value = settings.fit;
  ui.settingMute.checked = settings.mute;
  ui.settingBlur.value = String(settings.blur);
  ui.blurValue.textContent = `${settings.blur} px`;
  ui.settingDim.value = String(settings.dim);
  ui.dimValue.textContent = `${settings.dim}%`;
  ui.tintEnabled.checked = settings.tintEnabled;
  ui.tintColor.value = settings.tintColor;
  ui.tintStrength.value = String(settings.tintStrength);
  ui.tintStrengthValue.textContent = `${settings.tintStrength}%`;
  ui.settingIconOpacity.value = String(settings.iconOpacity);
  ui.iconOpacityValue.textContent = `${settings.iconOpacity}%`;
  ui.settingShortcutsPerRow.value = String(settings.shortcutsPerRow);
  ui.shortcutsPerRowValue.textContent = perRowLabel(settings.shortcutsPerRow);
  ui.settingAnimations.checked = settings.animations;
  ui.settingEngine.value = settings.searchEngine;
  ui.settingIconMode.value = settings.iconMode;
  ui.settingNickname.value = settings.nickname;
  const thirdParty = document.getElementById("setting-icon-third-party");
  if (thirdParty) thirdParty.checked = settings.iconThirdParty;
  const language = document.getElementById("setting-language");
  if (language) language.value = settings.language;
  renderCustomEngines();
  renderVaultStatus();
  renderSources();
}

function openSettings(section) {
  populateSettings();
  if (!ui.dialogSettings.open) ui.dialogSettings.showModal();
  const scroll = ui.dialogSettings.querySelector(".settings-scroll");
  if (section === "wallpaper") {
    document.getElementById("prefs-wallpaper").scrollIntoView({ block: "start" });
  } else {
    scroll.scrollTop = 0;
  }
}

/* ------------------------------------------------------------------ */
/* import / export / confirmations                                     */
/* ------------------------------------------------------------------ */

function askConfirm({ title, message, confirmText = t("action.confirm"), cancelText = t("action.cancel"), danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const headingId = `confirm-${uid()}`;
    const dialog = el("dialog", { class: "dialog confirm-dialog", "aria-labelledby": headingId });
    const panel = el("div", { class: "dialog-panel confirm-panel" });
    const header = el("div", { class: "confirm-copy" },
      el("h2", { id: headingId, text: title }),
      el("p", { text: message })
    );
    const actions = el("div", { class: "confirm-actions" });
    const cancel = el("button", { class: "button secondary", type: "button", text: cancelText });
    const confirm = el("button", {
      class: `button ${danger ? "danger-button" : "primary"}`,
      type: "button",
      text: confirmText
    });
    actions.append(cancel, confirm);
    panel.append(header, actions);
    dialog.append(panel);

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
    };

    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => finish(true));
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) finish(false);
    });
    dialog.addEventListener("close", () => {
      if (!settled) { settled = true; resolve(false); }
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

async function readDockState() {
  try {
    const data = await chrome.storage.local.get([DOCK_PINS_KEY, DOCK_WIDTH_KEY]);
    const pins = Array.isArray(data[DOCK_PINS_KEY]) ? data[DOCK_PINS_KEY] : [];
    const width = Number(data[DOCK_WIDTH_KEY]);
    return { pins, width: Number.isFinite(width) ? width : null };
  } catch {
    return { pins: [], width: null };
  }
}

async function writeDockState(dock) {
  const items = {};
  if (dock.pins) items[DOCK_PINS_KEY] = dock.pins.filter((id) => state.shortcuts.some((item) => item.id === id));
  if (Number.isFinite(dock.width)) items[DOCK_WIDTH_KEY] = dock.width;
  if (Object.keys(items).length) await chrome.storage.local.set(items);
}

async function exportBackup() {
  try {
    const vault = await getVaultForExport();
    const dock = await readDockState();
    const payload = buildBackup({
      shortcuts: vault.shortcuts,
      categories: { names: state.categories },
      settings: state.settings,
      dock
    });
    downloadJson(`nami-backup-${new Date().toISOString().slice(0, 10)}.json`, payload);
    showToast(t("toast.exported"));
  } catch (error) {
    showToast(error.message || t("toast.exportFailed"));
  }
}

async function importBackupFile(file) {
  if (!file) return;
  try {
    const backup = parseBackup(await readJsonFile(file));
    const safe = sanitizeShortcutList(backup.shortcuts);
    const parts = [t("backup.shortcuts", { count: safe.length })];
    if (backup.categories) parts.push(t("backup.categories", { count: backup.categories.names.length }));
    if (backup.settings) parts.push(t("backup.settings"));
    if (backup.dock) parts.push(t("backup.dock"));
    const confirmed = await askConfirm({
      title: t("dialog.importTitle"),
      message: t("dialog.importMessage", { parts: parts.join(t("list.separator")) }),
      confirmText: t("action.replaceImport"),
      danger: true
    });
    if (!confirmed) return;
    const result = await replaceVault(safe, {
      resetKey: state.vault.status === "invalid",
      categories: backup.categories ?? { names: state.categories }
    });
    applyVault(result);
    if (backup.settings) {
      state.settings = normalizeSettings({ ...state.settings, ...backup.settings });
      await saveSettingsNow();
      applyAppearance();
      buildEngineOptions();
      populateSettings();
      updateDateAndGreeting(true);
    }
    if (backup.dock) await writeDockState(backup.dock);
    showToast(t("toast.imported", { parts: parts.join(t("list.separator")) }));
  } catch (error) {
    showToast(error.message || t("toast.importFailed"));
  } finally {
    ui.dataImportFile.value = "";
  }
}

async function clearAllShortcuts() {
  const confirmed = await askConfirm({
    title: t("dialog.clearTitle"),
    message: t("dialog.clearMessage"),
    confirmText: t("action.clear"),
    danger: true
  });
  if (!confirmed) return;
  try {
    const result = await clearVault();
    applyVault(result);
    showToast(t("toast.cleared"));
  } catch (error) {
    showToast(t("toast.clearFailed", { message: error.message }));
  }
}

function downloadRawVault() {
  if (!state.vault.raw) {
    showToast(t("toast.noRawData"));
    return;
  }
  downloadJson("xitab-vault-raw.json", state.vault.raw);
}

async function resetVaultFromBanner() {
  const confirmed = await askConfirm({
    title: t("dialog.resetTitle"),
    message: t("dialog.resetMessage"),
    confirmText: t("action.resetVault"),
    danger: true
  });
  if (!confirmed) return;
  try {
    const result = await clearVault();
    applyVault(result);
    showToast(t("toast.vaultReset"));
  } catch (error) {
    showToast(t("toast.resetFailed", { message: error.message }));
  }
}

/* ------------------------------------------------------------------ */
/* welcome                                                             */
/* ------------------------------------------------------------------ */

function maybeShowWelcome() {
  if (state.welcomeShown || state.settings.onboarded || state.roots.length > 0) return;
  state.welcomeShown = true;
  const hints = wallpaperSearchHints();
  ui.welcomePath.textContent = hints.workshop;
  if (!ui.dialogWelcome.open) ui.dialogWelcome.showModal();
  ui.welcomePick.focus();
}

function markOnboarded() {
  if (state.settings.onboarded) return;
  patchSettings({ onboarded: true }, { immediate: true });
}

/* ------------------------------------------------------------------ */
/* bind events                                                         */
/* ------------------------------------------------------------------ */

function bindEvents() {
  ui.searchForm.addEventListener("submit", submitSearch);
  ui.engineButton.addEventListener("click", () => toggleEngineMenu());
  ui.engineMenu.addEventListener("click", (event) => {
    const option = event.target.closest("[data-engine]");
    if (option) selectEngine(option.dataset.engine);
  });

  ui.shortcutsGrid.addEventListener("click", handleShortcutGridClick);
  ui.shortcutsGrid.addEventListener("contextmenu", (event) => {
    const card = event.target.closest(".shortcut-card");
    if (!card) return;
    const shortcut = findShortcut(card.dataset.id);
    if (shortcut) showContextMenu(event, shortcut);
  });
  ui.shortcutsGrid.addEventListener("dragstart", handleDragStart);
  ui.shortcutsGrid.addEventListener("dragend", handleDragEnd);
  ui.shortcutsGrid.addEventListener("dragover", handleDragOver);
  ui.shortcutsGrid.addEventListener("drop", handleDrop);
  ui.shortcutsGrid.addEventListener("dragleave", (event) => {
    const card = event.target.closest(".shortcut-card, .shortcut-add");
    if (card && !card.contains(event.relatedTarget)) card.classList.remove("drop-target");
  });

  ui.shortcutForm.addEventListener("submit", saveShortcut);
  ui.shortcutUrl.addEventListener("input", () => {
    updateEditorUrlPreview();
    scheduleIconProbe();
  });
  ui.shortcutUrl.addEventListener("blur", () => {
    try {
      const url = normalizeUrl(ui.shortcutUrl.value);
      if (!ui.shortcutTitle.value.trim()) {
        ui.shortcutTitle.value = titleFromUrl(url.href);
      }
      refreshEditorIconPreview();
    } catch { /* 输入尚未完整 */ }
  });
  ui.shortcutTitle.addEventListener("input", () => {
    const letter = ui.shortcutIconPreview.querySelector(".icon-letter");
    if (letter && !state.pendingIcon) letter.textContent = firstLetter(ui.shortcutTitle.value);
  });
  ui.shortcutIconFile.addEventListener("change", () => {
    handleIconFile(ui.shortcutIconFile.files?.[0]);
  });
  ui.shortcutIconClear.addEventListener("click", () => {
    state.pendingIcon = "";
    refreshEditorIconPreview();
    ui.shortcutIconFile.value = "";
  });

  for (const button of $$("[data-close-dialog]")) {
    button.addEventListener("click", () => button.closest("dialog")?.close());
  }
  for (const dialog of $$("dialog.dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  ui.dialogShortcut.addEventListener("close", () => {
    state.editingShortcut = null;
    state.pendingIcon = undefined;
    state.savingShortcut = false;
    ui.shortcutSave.disabled = false;
    ui.shortcutUrl.disabled = false;
    ui.shortcutTitle.disabled = false;
    ui.shortcutError.hidden = true;
  });
  ui.dialogSettings.addEventListener("close", () => {
    saveSettingsNow();
  });
  ui.dialogLibrary.addEventListener("close", () => {
    state.libraryOpen = false;
    resetLibraryResources();
  });
  ui.dialogWelcome.addEventListener("close", () => {
    markOnboarded();
    if (window.matchMedia("(pointer: fine)").matches) {
      window.setTimeout(() => ui.searchInput.focus({ preventScroll: true }), 40);
    }
  });

  ui.settingsButton.addEventListener("click", () => openSettings());
  ui.libraryButton.addEventListener("click", openLibrary);
  ui.permissionButton.addEventListener("click", authorizeFromChip);
  ui.wallpaperPrev.addEventListener("click", () => stepWallpaper(-1));
  ui.wallpaperNext.addEventListener("click", () => stepWallpaper(1));
  ui.wallpaperPlayPause.addEventListener("click", togglePlayPause);
  ui.wallpaperMute.addEventListener("click", toggleMute);

  ui.settingWallpaperEnabled.addEventListener("change", () => {
    patchSettings({ wallpaperEnabled: ui.settingWallpaperEnabled.checked }, { immediate: true });
    if (!ui.settingWallpaperEnabled.checked) {
      clearWallpaper();
      scheduleRotation();
    } else if (state.projects.length) {
      applyWallpaper({ initial: false });
      scheduleRotation();
    } else {
      refreshWallpaper({ initial: false });
    }
  });
  ui.settingWallpaperMode.addEventListener("change", () => {
    patchSettings({ wallpaperMode: ui.settingWallpaperMode.value }, { immediate: true });
    ui.settingRotation.disabled = ui.settingWallpaperMode.value !== "interval";
    if (ui.settingWallpaperMode.value === "fixed" && state.current) {
      state.settings.wallpaperId = state.current.id;
      saveSettingsNow();
    }
    scheduleRotation();
  });
  ui.settingRotation.addEventListener("change", () => {
    patchSettings({ rotationMinutes: Number(ui.settingRotation.value) }, { immediate: true });
    scheduleRotation();
  });
  ui.settingFit.addEventListener("change", () => {
    patchSettings({ fit: ui.settingFit.value }, { immediate: true });
  });
  ui.settingMute.addEventListener("change", () => {
    patchSettings({ mute: ui.settingMute.checked }, { immediate: true });
    updateMuteIcon();
    if (state.currentSlide?.media?.video) {
      state.currentSlide.media.video.muted = ui.settingMute.checked;
      if (!ui.settingMute.checked) {
        state.currentSlide.media.video.play().catch(() => {});
      }
    }
  });
  ui.settingBlur.addEventListener("input", () => {
    const value = clamp(ui.settingBlur.value, 0, 20);
    ui.blurValue.textContent = `${value} px`;
    patchSettings({ blur: value });
  });
  ui.settingBlur.addEventListener("change", () => saveSettingsNow());
  ui.settingDim.addEventListener("input", () => {
    const value = clamp(ui.settingDim.value, 0, 70);
    ui.dimValue.textContent = `${value}%`;
    patchSettings({ dim: value });
  });
  ui.settingDim.addEventListener("change", () => saveSettingsNow());
  ui.tintEnabled.addEventListener("change", () => {
    patchSettings({ tintEnabled: ui.tintEnabled.checked }, { immediate: true });
  });
  ui.tintColor.addEventListener("input", () => patchSettings({ tintColor: ui.tintColor.value }));
  ui.tintColor.addEventListener("change", () => saveSettingsNow());
  ui.tintStrength.addEventListener("input", () => {
    const tintStrength = Number(ui.tintStrength.value);
    ui.tintStrengthValue.textContent = `${tintStrength}%`;
    patchSettings({ tintStrength });
  });
  ui.tintStrength.addEventListener("change", () => saveSettingsNow());
  ui.settingIconOpacity.addEventListener("input", () => {
    const value = Math.round(clamp(ui.settingIconOpacity.value, 30, 100));
    ui.iconOpacityValue.textContent = `${value}%`;
    patchSettings({ iconOpacity: value });
  });
  ui.settingIconOpacity.addEventListener("change", () => saveSettingsNow());
  ui.settingShortcutsPerRow.addEventListener("input", () => {
    const value = normalizePerRow(ui.settingShortcutsPerRow.value);
    ui.shortcutsPerRowValue.textContent = perRowLabel(value);
    patchSettings({ shortcutsPerRow: value });
  });
  ui.settingShortcutsPerRow.addEventListener("change", () => saveSettingsNow());
  ui.settingAnimations.addEventListener("change", () => {
    patchSettings({ animations: ui.settingAnimations.checked }, { immediate: true });
  });
  ui.settingEngine.addEventListener("change", () => {
    patchSettings({ searchEngine: ui.settingEngine.value }, { immediate: true });
    renderEngineList();
  });
  ui.settingIconMode.addEventListener("change", () => {
    patchSettings({ iconMode: ui.settingIconMode.value }, { immediate: true });
    renderShortcuts();
  });
  ui.settingNickname.addEventListener("input", () => {
    patchSettings({ nickname: ui.settingNickname.value });
    updateDateAndGreeting(true);
  });

  ui.sourceAdd.addEventListener("click", addSource);
  ui.sourceRescan.addEventListener("click", () => refreshWallpaper({ initial: false }));
  ui.wallpaperSources.addEventListener("click", handleSourceAction);

  ui.dataExport.addEventListener("click", exportBackup);
  ui.dataImport.addEventListener("click", () => ui.dataImportFile.click());
  ui.dataImportFile.addEventListener("change", () => {
    importBackupFile(ui.dataImportFile.files?.[0]);
  });
  ui.dataClear.addEventListener("click", clearAllShortcuts);
  ui.vaultDownload.addEventListener("click", downloadRawVault);
  ui.vaultReset.addEventListener("click", resetVaultFromBanner);

  ui.libraryRefresh.addEventListener("click", () => refreshWallpaper());
  ui.libraryFilterInput.addEventListener("input", () => {
    state.libraryFilter = ui.libraryFilterInput.value;
    renderLibrary();
  });
  const previewDialog = document.getElementById("preview-dialog");
  previewDialog.addEventListener("close", clearPreview);
  document.getElementById("preview-apply").addEventListener("click", () => {
    const project = previewSession?.project;
    if (!project) return;
    previewDialog.close();
    chooseLibraryProject(project);
  });
  ui.libraryRandom.addEventListener("click", randomLibraryProject);

  ui.welcomePick.addEventListener("click", async () => {
    ui.welcomePick.disabled = true;
    const original = ui.welcomePick.textContent;
    ui.welcomePick.textContent = t("action.openingFolder");
    try {
      const added = await addSource();
      if (added) {
        markOnboarded();
        ui.dialogWelcome.close();
      }
    } finally {
      ui.welcomePick.disabled = false;
      ui.welcomePick.textContent = original;
    }
  });
  ui.welcomeSkip.addEventListener("click", () => ui.dialogWelcome.close());

  ui.contextMenu.addEventListener("click", (event) => {
    const layoutChip = event.target.closest("[data-layout]");
    if (layoutChip) {
      applyLayoutChoice(layoutChip.dataset.layout);
      return;
    }
    const action = event.target.closest("[data-context-action]");
    if (action) handleContextAction(action.dataset.contextAction);
  });

  document.addEventListener("pointerdown", (event) => {
    if (state.engineMenuOpen && !event.target.closest(".search-panel")) toggleEngineMenu(false);
    if (!ui.contextMenu.hidden && !event.target.closest(".context-menu")) hideContextMenu();
    if (!ui.contextCategoryMenu.hidden && !event.target.closest(".context-menu")) hideCategoryMenu();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      focusSearch();
      return;
    }
    if (event.key === "Escape") {
      if (state.engineMenuOpen) toggleEngineMenu(false);
      if (!ui.contextMenu.hidden) hideContextMenu();
      if (!ui.contextCategoryMenu.hidden) hideCategoryMenu();
      return;
    }
    const tag = event.target?.tagName;
    const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable;
    if (!editing && event.key === "/" && !$$("dialog[open]").length) {
      event.preventDefault();
      focusSearch();
    }
  });
  window.addEventListener("resize", hideContextMenu);
  window.addEventListener("resize", hideCategoryMenu);
  window.addEventListener("blur", hideContextMenu);
  window.addEventListener("blur", hideCategoryMenu);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      state.currentSlide?.media?.video?.pause();
      return;
    }
    if (!state.currentSlide?.media?.video
      && state.current?.kind === "video"
      && state.pendingVideoRetry === state.current.id) {
      state.pendingVideoRetry = null;
      setWallpaper(state.current);
      return;
    }
    if (!state.manualPause) {
      state.currentSlide?.media?.video?.play().catch(() => {});
    }
  });
}

/* ------------------------------------------------------------------ */
/* toast                                                               */
/* ------------------------------------------------------------------ */

function showToast(message, duration = 3000) {
  if (!ui.toast) return;
  window.clearTimeout(state.toastTimer);
  ui.toast.textContent = message;
  ui.toast.hidden = false;
  window.requestAnimationFrame(() => ui.toast.classList.add("is-visible"));
  state.toastTimer = window.setTimeout(() => {
    ui.toast.classList.remove("is-visible");
    state.toastTimer = window.setTimeout(() => { ui.toast.hidden = true; }, 220);
  }, duration);
}

/* ------------------------------------------------------------------ */
/* start                                                               */
/* ------------------------------------------------------------------ */

init().catch((error) => {
  console.error("Nami 初始化失败", error);
  showToast(t("toast.initFailed", { message: error.message }));
});
