import test from "node:test";
import assert from "node:assert/strict";
import {
  remoteFaviconCandidates, isThirdPartyIconUrl, buildSearchUrl, searchUrl,
  sanitizeCustomEngine, sanitizeCustomEngines, sanitizeShortcut
} from "../js/util.js";

test("关闭第三方图标服务后只请求站点自身", () => {
  const all = remoteFaviconCandidates("https://github.com/");
  const own = remoteFaviconCandidates("https://github.com/", { thirdParty: false });
  assert.ok(all.some((url) => url.includes("api.iconify.design")));
  assert.ok(own.length > 0);
  assert.ok(own.every((url) => new URL(url).hostname === "github.com"));
  assert.ok(own.some((url) => url.endsWith("/favicon.ico")));
});

test("http 页面不探测远程图标", () => {
  assert.deepEqual(remoteFaviconCandidates("http://example.com/"), []);
});

test("第三方图标判断不会误伤站点自身", () => {
  assert.equal(isThirdPartyIconUrl("https://api.iconify.design/logos/github.svg", "https://github.com/"), true);
  assert.equal(isThirdPartyIconUrl("https://www.google.com/favicon.ico", "https://www.google.com/"), false);
  assert.equal(isThirdPartyIconUrl("https://github.com/favicon.ico", "https://github.com/"), false);
  assert.equal(isThirdPartyIconUrl("not a url", "https://github.com/"), false);
});

test("搜索地址模板支持 %s 与直接追加", () => {
  assert.equal(buildSearchUrl({ url: "https://x.test/s?q=" }, "a b"), "https://x.test/s?q=a%20b");
  assert.equal(buildSearchUrl({ url: "https://x.test/s?q=%s&hl=zh" }, "a b"), "https://x.test/s?q=a%20b&hl=zh");
  assert.equal(searchUrl("bing", "nami"), "https://www.bing.com/search?q=nami");
  assert.equal(searchUrl("不存在的引擎", "nami"), "https://www.bing.com/search?q=nami");
});

test("自定义搜索引擎会被校验", () => {
  const engine = sanitizeCustomEngine({ label: "  示例  ", url: "example.com/s?q=" });
  assert.equal(engine.label, "示例");
  assert.equal(engine.url, "https://example.com/s?q=");
  assert.match(engine.id, /^custom-[a-z0-9]{4,24}$/);
  assert.equal(sanitizeCustomEngine({ label: "x", url: "javascript:alert(1)" }), null);
  assert.equal(sanitizeCustomEngine({ label: "", url: "https://x.test/" }), null);
  assert.equal(sanitizeCustomEngine({ label: "x", url: "https://user:pw@x.test/" }), null);
  assert.equal(sanitizeCustomEngine(null), null);
  assert.equal(sanitizeCustomEngine({ label: "x", url: "https://x.test/s?q=%s" }).url, "https://x.test/s?q=%s");
});

test("自定义引擎列表去重并限制数量", () => {
  const list = sanitizeCustomEngines([
    { id: "custom-aaaa1", label: "A", url: "https://a.test/?q=" },
    { id: "custom-aaaa1", label: "A", url: "https://a.test/?q=" },
    { label: "B", url: "https://b.test/?q=" },
    ...Array.from({ length: 12 }, (_, i) => ({ label: `E${i}`, url: `https://e${i}.test/?q=` }))
  ]);
  assert.equal(list.length, 8);
  assert.equal(new Set(list.map((engine) => engine.id)).size, 8);
  assert.equal(list.filter((engine) => engine.label === "A").length, 1);
});

test("快捷方式校验：尺寸与分类", () => {
  const shortcut = sanitizeShortcut({ url: "example.com", title: "x", size: "large", category: " 开发 " });
  assert.equal(shortcut.url, "https://example.com/");
  assert.equal(shortcut.size, "2x2");
  assert.equal(shortcut.category, "开发");
  assert.throws(() => sanitizeShortcut({ url: "javascript:alert(1)" }));
});
