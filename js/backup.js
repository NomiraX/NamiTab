/* Nami · 备份文件的组装与解析。纯函数，不接触 DOM 与 chrome API，方便单元测试。 */

import { t } from "./i18n.js";

export const BACKUP_APP = "nami";
export const BACKUP_VERSION = 2;
/** 旧版导出的 app 标识，导入时仍然接受。 */
const LEGACY_APP = "xitab";
const MAX_DOCK_PINS = 200;
const MAX_CATEGORIES = 200;
const SHORTCUT_ID = /^[a-zA-Z0-9-]{8,64}$/;

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function buildBackup({ shortcuts, categories = null, settings = null, dock = null, exportedAt = new Date().toISOString() }) {
  const payload = { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt, shortcuts };
  if (categories) payload.categories = { names: [...categories.names] };
  if (settings) payload.settings = { ...settings };
  if (dock) payload.dock = { pins: [...dock.pins], width: dock.width };
  return payload;
}

/**
 * 解析备份文件，返回 { app, version, legacy, shortcuts, categories, settings, dock }。
 * shortcuts 仍需调用方用 sanitizeShortcutList 校验；没有的字段为 null，表示"保持现状"。
 */
export function parseBackup(data) {
  if (Array.isArray(data)) {
    return { app: LEGACY_APP, version: 1, legacy: true, shortcuts: data, categories: null, settings: null, dock: null };
  }
  if (!isPlainObject(data)) throw new Error(t("error.invalidBackup"));
  if (data.app !== undefined && data.app !== BACKUP_APP && data.app !== LEGACY_APP) {
    throw new Error(t("error.notNamiBackup"));
  }
  if (!Array.isArray(data.shortcuts)) throw new Error(t("error.noShortcuts"));

  const version = Number.isFinite(Number(data.version)) ? Number(data.version) : 1;
  const result = {
    app: data.app ?? LEGACY_APP,
    version,
    legacy: version < BACKUP_VERSION,
    shortcuts: data.shortcuts,
    categories: null,
    settings: null,
    dock: null
  };

  if (isPlainObject(data.categories) && Array.isArray(data.categories.names)) {
    const names = [...new Set(data.categories.names.filter((name) => typeof name === "string" && name))];
    result.categories = { names: names.slice(0, MAX_CATEGORIES) };
  }
  if (isPlainObject(data.settings)) result.settings = data.settings;
  if (isPlainObject(data.dock)) {
    const pins = Array.isArray(data.dock.pins)
      ? [...new Set(data.dock.pins.filter((id) => typeof id === "string" && SHORTCUT_ID.test(id)))]
      : [];
    const width = Number(data.dock.width);
    result.dock = {
      pins: pins.slice(0, MAX_DOCK_PINS),
      width: Number.isFinite(width) ? Math.min(480, Math.max(64, Math.round(width))) : null
    };
  }
  return result;
}
