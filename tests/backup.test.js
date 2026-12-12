import test from "node:test";
import assert from "node:assert/strict";
import { buildBackup, parseBackup, BACKUP_APP, BACKUP_VERSION } from "../js/backup.js";
import { sampleShortcut } from "./helpers.js";

test("完整备份包含快捷方式、分类、设置与 Dock", () => {
  const payload = buildBackup({
    shortcuts: [sampleShortcut({ size: "2x2" })],
    categories: { names: ["开发"] },
    settings: { dim: 30 },
    dock: { pins: ["nami0001aaaa"], width: 200 },
    exportedAt: "2026-01-01T00:00:00.000Z"
  });
  assert.equal(payload.app, BACKUP_APP);
  assert.equal(payload.version, BACKUP_VERSION);
  assert.equal(payload.shortcuts[0].size, "2x2");
  assert.deepEqual(payload.categories, { names: ["开发"] });
  assert.deepEqual(payload.settings, { dim: 30 });
  assert.deepEqual(payload.dock, { pins: ["nami0001aaaa"], width: 200 });

  const parsed = parseBackup(JSON.parse(JSON.stringify(payload)));
  assert.equal(parsed.legacy, false);
  assert.deepEqual(parsed.categories, { names: ["开发"] });
  assert.deepEqual(parsed.settings, { dim: 30 });
  assert.deepEqual(parsed.dock, { pins: ["nami0001aaaa"], width: 200 });
});

test("旧版导出文件（xitab / 只有快捷方式）仍可导入", () => {
  const parsed = parseBackup({
    app: "xitab", version: 1, exportedAt: "2025-01-01T00:00:00.000Z", shortcuts: [sampleShortcut()]
  });
  assert.equal(parsed.legacy, true);
  assert.equal(parsed.shortcuts.length, 1);
  assert.equal(parsed.categories, null);
  assert.equal(parsed.settings, null);
  assert.equal(parsed.dock, null);
  assert.equal(parseBackup([sampleShortcut()]).legacy, true);
});

test("无效备份会被拒绝", () => {
  assert.throws(() => parseBackup(null));
  assert.throws(() => parseBackup({ app: "nami", version: 2 }));
  assert.throws(() => parseBackup({ app: "other-app", version: 2, shortcuts: [] }));
});

test("备份里的 Dock 与分类字段会被清洗", () => {
  const parsed = parseBackup({
    app: "nami", version: 2, shortcuts: [],
    categories: { names: ["开发", "开发", "", 3] },
    dock: { pins: ["nami0001aaaa", "nami0001aaaa", "bad id", 7], width: 9999 }
  });
  assert.deepEqual(parsed.categories, { names: ["开发"] });
  assert.deepEqual(parsed.dock, { pins: ["nami0001aaaa"], width: 480 });
});
