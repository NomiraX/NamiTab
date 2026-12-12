import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import {
  MESSAGES, LANGUAGE_CHOICES, t, hasMessage,
  resolveLanguage, setLanguage, getLanguage, getLocale
} from "../js/i18n.js";

const readText = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
const own = (table, key) => Object.prototype.hasOwnProperty.call(table, key);

test("语言选项只有 auto / zh / en", () => {
  assert.deepEqual([...LANGUAGE_CHOICES], ["auto", "zh", "en"]);
});

test("中英文案表的键完全一致，且没有空值", () => {
  const zhKeys = Object.keys(MESSAGES.zh).sort();
  const enKeys = Object.keys(MESSAGES.en).sort();
  assert.ok(zhKeys.length > 0);
  assert.deepEqual(zhKeys, enKeys);
  for (const key of zhKeys) {
    assert.equal(typeof MESSAGES.zh[key], "string", `zh 文案类型不对：${key}`);
    assert.equal(typeof MESSAGES.en[key], "string", `en 文案类型不对：${key}`);
    assert.ok(MESSAGES.zh[key].trim().length > 0, `zh 文案为空：${key}`);
    assert.ok(MESSAGES.en[key].trim().length > 0, `en 文案为空：${key}`);
  }
});

test("t() 在当前语言缺键时回退中文，都没有时返回键本身", () => {
  setLanguage("zh", { navigatorLanguage: "zh-CN" });
  assert.equal(t("app.title"), MESSAGES.zh["app.title"]);
  assert.equal(t("没有这个键"), "没有这个键");
  setLanguage("en", { navigatorLanguage: "en-US" });
  assert.equal(t("app.title"), MESSAGES.en["app.title"]);
  assert.equal(t("没有这个键"), "没有这个键");
  setLanguage("zh", { navigatorLanguage: "zh-CN" });
});

test("t() 会替换 {name} 占位符，缺失参数替换成空串", () => {
  assert.equal(t("aria.openShortcut", { title: "GitHub" }), "打开 GitHub");
  assert.equal(t("count.items", { count: 3 }), "3 个");
  assert.ok(!t("aria.openShortcut").includes("{title}"));
  assert.ok(!t("count.items").includes("{count}"));
});

test("resolveLanguage 处理 auto / zh / en 与非法值", () => {
  assert.equal(resolveLanguage("zh", "en-US"), "zh");
  assert.equal(resolveLanguage("en", "zh-CN"), "en");
  assert.equal(resolveLanguage("auto", "zh-CN"), "zh");
  assert.equal(resolveLanguage("auto", "ZH-Hans-CN"), "zh");
  assert.equal(resolveLanguage("auto", "en-US"), "en");
  assert.equal(resolveLanguage("auto", ""), "en");
  assert.equal(resolveLanguage("auto", undefined), "en");
  // 非法值按 auto 处理
  assert.equal(resolveLanguage("fr", "zh-CN"), "zh");
  assert.equal(resolveLanguage("fr", "en-US"), "en");
  assert.equal(resolveLanguage(undefined, "zh-CN"), "zh");
});

test("setLanguage 会切换当前语言与区域设置", () => {
  assert.equal(setLanguage("en", { navigatorLanguage: "zh-CN" }), "en");
  assert.equal(getLanguage(), "en");
  assert.equal(getLocale(), "en");
  assert.equal(setLanguage("auto", { navigatorLanguage: "zh-CN" }), "zh");
  assert.equal(getLanguage(), "zh");
  assert.equal(getLocale(), "zh-CN");
  assert.equal(setLanguage("zh", { navigatorLanguage: "en-US" }), "zh");
});

test("hasMessage 只认文案表里真实存在的键", () => {
  assert.equal(hasMessage("app.title"), true);
  assert.equal(hasMessage("没有这个键"), false);
  assert.equal(hasMessage(""), false);
  assert.equal(hasMessage(null), false);
});

test("newtab.html 里用到的键在两套文案里都存在", async () => {
  const html = await readText("newtab.html");
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n(?:-placeholder|-aria-label|-title)?="([^"]+)"/g)) {
    keys.add(match[1]);
  }
  assert.ok(keys.size > 0, "newtab.html 里没有找到 data-i18n 标记");
  for (const key of keys) {
    assert.ok(hasMessage(key), `文案表里没有这个键：${key}`);
    assert.ok(own(MESSAGES.zh, key), `zh 文案里没有：${key}`);
    assert.ok(own(MESSAGES.en, key), `en 文案里没有：${key}`);
  }
});

test("js 目录里 t() 用到的键在两套文案里都存在", async () => {
  const names = await readdir(new URL("../js/", import.meta.url));
  const files = names.filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 0);
  const keys = new Set();
  for (const name of files) {
    const source = await readText(`js/${name}`);
    for (const match of source.matchAll(/(?<![\w$.])t\(\s*"([^"]+)"/g)) {
      keys.add(match[1]);
    }
  }
  assert.ok(keys.size > 0, "js 目录里没有找到 t() 调用");
  for (const key of keys) {
    assert.ok(own(MESSAGES.zh, key), `zh 文案里没有：${key}`);
    assert.ok(own(MESSAGES.en, key), `en 文案里没有：${key}`);
  }
});
