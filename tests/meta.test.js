import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readJson = async (name) => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
const readText = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("版本号以 manifest.json 为准，package.json 与其一致", async () => {
  const manifest = await readJson("manifest.json");
  const pkg = await readJson("package.json");
  assert.equal(pkg.version, manifest.version);
});

test("界面里的版本号由运行时填充，不再写死", async () => {
  const html = await readText("newtab.html");
  assert.match(html, /id="app-version"/);
  assert.doesNotMatch(html, /版本 \d+\.\d+\.\d+/);
});

test("扩展页面不引用远程脚本，权限保持最小", async () => {
  const manifest = await readJson("manifest.json");
  const csp = manifest.content_security_policy.extension_pages;
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.deepEqual([...manifest.permissions].sort(), ["storage", "unlimitedStorage"]);
  assert.deepEqual(manifest.host_permissions, []);
});

test("导出文件名与包名不再使用旧的 xitab 命名", async () => {
  const app = await readText("js/app.js");
  const pkg = await readJson("package.json");
  assert.equal(pkg.name, "nami-new-tab");
  assert.match(app, /nami-backup-/);
  assert.doesNotMatch(app, /xitab-shortcuts-/);
});
