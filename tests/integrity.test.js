import test from "node:test";
import assert from "node:assert/strict";
import { installChromeStorage, signLegacyEnvelope, sampleShortcut, loadIntegrity } from "./helpers.js";

test("空保险库返回 empty", async () => {
  const { readVault } = await loadIntegrity();
  installChromeStorage();
  const vault = await readVault();
  assert.equal(vault.status, "empty");
  assert.deepEqual(vault.shortcuts, []);
  assert.equal(vault.categories, null);
});

test("2x2 图标尺寸写入后仍然保留", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  await mutateVault((items) => [...items, sampleShortcut({ size: "2x2" })]);
  const vault = await readVault();
  assert.equal(vault.status, "ok");
  assert.equal(vault.shortcuts[0].size, "2x2");
  assert.equal(store.get("shortcutVault").shortcuts[0].size, "2x2");
});

test("旧版保险库（没有 size 与 categories）仍能通过校验", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  const { envelope, keyRecord } = await signLegacyEnvelope({ shortcuts: [sampleShortcut()] });
  store.set("shortcutVault", envelope);
  store.set("vaultHmacKey", keyRecord);
  const vault = await readVault();
  assert.equal(vault.status, "ok");
  assert.equal(vault.shortcuts.length, 1);
  assert.equal(vault.shortcuts[0].size, "1x1");
  assert.equal(vault.categories, null);

  await mutateVault((items) => [...items, sampleShortcut({ id: "nami0002bbbb", size: "2x2" })]);
  const again = await readVault();
  assert.equal(again.status, "ok");
  assert.equal(again.shortcuts.find((s) => s.id === "nami0002bbbb").size, "2x2");
});

test("篡改 size 会被签名拦下", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  await mutateVault((items) => [...items, sampleShortcut({ size: "1x1" })]);
  assert.equal((await readVault()).status, "ok");
  const raw = structuredClone(store.get("shortcutVault"));
  raw.shortcuts[0].size = "2x2";
  store.set("shortcutVault", raw);
  assert.equal((await readVault()).status, "invalid");
});

test("篡改分类会被签名拦下", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  await mutateVault((items) => ({ shortcuts: [...items, sampleShortcut()], categories: { names: ["开发"] } }));
  assert.equal((await readVault()).status, "ok");
  const raw = structuredClone(store.get("shortcutVault"));
  raw.categories.names.push("被改");
  store.set("shortcutVault", raw);
  assert.equal((await readVault()).status, "invalid");
});

test("分类随写入保留，并可单独修改", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  await mutateVault((items) => ({ shortcuts: items, categories: { names: ["开发", "影音"] } }));
  assert.deepEqual((await readVault()).categories, { names: ["开发", "影音"] });

  await mutateVault((items) => [...items, sampleShortcut()]);
  assert.deepEqual((await readVault()).categories, { names: ["开发", "影音"] });

  await mutateVault((items) => ({ shortcuts: items, categories: { names: ["影音"] } }));
  const vault = await readVault();
  assert.deepEqual(vault.categories, { names: ["影音"] });
  assert.equal(vault.shortcuts.length, 1);

  await mutateVault((items) => ({ shortcuts: items, categories: { names: [] } }));
  assert.equal((await readVault()).categories, null);
  assert.equal(store.get("shortcutVault").categories, undefined);
});

test("清空快捷方式保留分类，导入可带分类", async () => {
  const { readVault, mutateVault, replaceVault, clearVault } = await loadIntegrity();
  installChromeStorage();
  await mutateVault((items) => ({ shortcuts: [...items, sampleShortcut()], categories: { names: ["开发"] } }));
  const cleared = await clearVault();
  assert.equal(cleared.shortcuts.length, 0);
  assert.deepEqual(cleared.categories, { names: ["开发"] });
  assert.deepEqual((await readVault()).categories, { names: ["开发"] });

  const replaced = await replaceVault([sampleShortcut({ id: "nami0009zzzz" })], { categories: { names: ["阅读"] } });
  assert.deepEqual(replaced.categories, { names: ["阅读"] });

  const kept = await replaceVault([sampleShortcut({ id: "nami0010yyyy" })]);
  assert.deepEqual(kept.categories, { names: ["阅读"] });
});

test("保险库损坏时拒绝写入", async () => {
  const { readVault, mutateVault } = await loadIntegrity();
  const { store } = installChromeStorage();
  store.set("shortcutVault", {
    format: 1, revision: 1, updatedAt: "2026-01-01T00:00:00.000Z", shortcuts: [], signature: "x".repeat(40)
  });
  store.set("vaultHmacKey", { version: 1, value: "AAAA", createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal((await readVault()).status, "invalid");
  await assert.rejects(() => mutateVault((items) => items), (error) => error.code === "VAULT_INVALID");
});

test("导出数据包含 size 与分类", async () => {
  const { mutateVault, getVaultForExport } = await loadIntegrity();
  installChromeStorage();
  await mutateVault((items) => ({
    shortcuts: [...items, sampleShortcut({ size: "2x2", category: "开发" })],
    categories: { names: ["开发"] }
  }));
  const exported = await getVaultForExport();
  assert.equal(exported.shortcuts[0].size, "2x2");
  assert.deepEqual(exported.categories, { names: ["开发"] });
});
