/* 从场景索引定位底层素材，并按 Wallpaper Engine 的规则合成一张静态画面。
   只读取数据，不运行场景脚本、粒子和动画时间线。 */
import { decodeTexBytes, inspectTex, texResultBlob } from "./we-texture.js";

const DECODER = new TextDecoder();
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const CACHE_LIMIT = 12;
const textureCache = new Map();

/** 场景索引结构版本；结构变化时递增，旧的本地缓存会被丢弃并重新扫描。 */
export const SCENE_MEDIA_VERSION = 3;

/**
 * 场景坐标系：正交投影以画布左下角为原点，Y 轴向上。
 * 对象的 origin 是自身中心点，size 是缩放前的宽高，scale/angles 在 origin 处生效。
 */
const SCENE_Y_UP = true;

function readPkgIndex(header) {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const decoder = DECODER;
  let cursor = 0;
  function integer() {
    if (cursor + 4 > header.length) throw new Error("无效的场景索引");
    const value = view.getUint32(cursor, true);
    cursor += 4;
    return value;
  }
  function string() {
    const length = integer();
    if (length > 4096 || cursor + length > header.length) throw new Error("无效的场景索引");
    const value = decoder.decode(header.subarray(cursor, cursor + length));
    cursor += length;
    return value;
  }
  if (!/^PKGV\d{4}$/.test(string())) return null;
  const count = integer();
  if (count > 20000) return null;
  const entries = new Map();
  for (let i = 0; i < count; i++) entries.set(string(), [integer(), integer()]);
  return { headerEnd: cursor, entries };
}

function entryReader(pkg, index) {
  const cached = new Map();
  return (name) => {
    if (cached.has(name)) return cached.get(name);
    const record = index.entries.get(name);
    if (!record) return null;
    const [offset, length] = record;
    const start = index.headerEnd + offset;
    const value = start + length <= pkg.size ? pkg.slice(start, start + length) : null;
    cached.set(name, value);
    return value;
  };
}

async function parseJson(entry, name) {
  const data = entry(name);
  if (!data || data.size > 8 * 1024 * 1024) return null;
  try {
    return JSON.parse((await data.text()).replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/** 属性可能绑定到用户设置或脚本：{ user|script|animation, value }。静态渲染只取 value。 */
function unwrap(value) {
  if (value && typeof value === "object" && !Array.isArray(value) && "value" in value) return value.value;
  return value;
}

function visibleValue(value) {
  const raw = unwrap(value);
  if (raw === undefined) return true;
  if (raw && typeof raw === "object") return raw.value !== false;
  return raw !== false;
}

function numberOf(value, fallback) {
  const raw = unwrap(value);
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function vector(value, fallback = [0, 0, 0]) {
  const raw = unwrap(value);
  if (typeof raw === "number" && Number.isFinite(raw)) return [raw, raw, raw];
  const parts = (Array.isArray(raw) ? raw : String(raw ?? "").trim().split(/\s+/)).map(Number);
  return parts.length >= 2 && parts.every(Number.isFinite) ? parts : fallback;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
}

function resolveTexturePath(name) {
  if (typeof name !== "string" || !name || name.startsWith("_rt_")) return null;
  if (name.endsWith(".tex")) return name;
  return name.startsWith("materials/") ? `${name}.tex` : `materials/${name}.tex`;
}

/**
 * 一个材质可能挂多张纹理（法线、遮罩、高光等），全部叠画会把画面盖花。
 * 这里只取第一个可用通道的第一张纹理，也就是基础颜色。
 */
function pickBaseTexture(material, index) {
  const passes = material.passes || material.material?.passes || [];
  for (const pass of passes) {
    if (!pass || pass.enabled === false) continue;
    for (const name of pass.textures || []) {
      const path = resolveTexturePath(name);
      if (path && index.entries.has(path)) {
        const blending = typeof pass.blending === "string" ? pass.blending.toLowerCase() : "translucent";
        return { path, blending };
      }
    }
  }
  for (const name of material.textures || []) {
    const path = resolveTexturePath(name);
    if (path && index.entries.has(path)) return { path, blending: "translucent" };
  }
  if (material.material && typeof material.material !== "object") {
    const path = resolveTexturePath(material.material);
    if (path && index.entries.has(path)) return { path, blending: "translucent" };
  }
  return null;
}

/** 读取图层上的效果链，只保留静态渲染能还原的那些。 */
function readEffects(object) {
  const effects = [];
  for (const effect of object.effects || []) {
    if (!effect || effect.visible === false || typeof effect.file !== "string") continue;
    const name = effect.file.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2, -1)[0] || "";
    const values = {};
    for (const pass of effect.passes || []) {
      for (const [key, value] of Object.entries(pass?.constantshadervalues || {})) {
        if (!(key in values)) values[key] = unwrap(value);
      }
      // 通道上的 combo（例如 BLENDMODE、INVERT）同样是效果参数。
      for (const [key, value] of Object.entries(pass || {})) {
        if (key === "constantshadervalues" || key === "textures" || key === "material" || key === "id") continue;
        if (typeof value === "object" && value !== null) continue;
        if (!(key in values)) values[key] = unwrap(value);
      }
    }
    effects.push({ name: name.toLowerCase(), values });
  }
  return effects;
}

/** 对象的本地变换：先缩放，再绕 Z 轴旋转，最后平移到 origin。 */
function localMatrix(node) {
  const origin = vector(node.origin);
  const scale = vector(node.scale, [1, 1, 1]);
  const angles = vector(node.angles);
  const rotation = (angles[2] || 0) * Math.PI / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const scaleX = Number.isFinite(scale[0]) ? scale[0] : 1;
  const scaleY = Number.isFinite(scale[1]) ? scale[1] : 1;
  return [cos * scaleX, sin * scaleX, -sin * scaleY, cos * scaleY, origin[0] || 0, origin[1] || 0];
}

const IDENTITY = [1, 0, 0, 1, 0, 0];

/** parent ∘ child：先应用 child，再应用 parent。矩阵格式与 canvas transform 一致。 */
function multiply(parent, child) {
  return [
    parent[0] * child[0] + parent[2] * child[1],
    parent[1] * child[0] + parent[3] * child[1],
    parent[0] * child[2] + parent[2] * child[3],
    parent[1] * child[2] + parent[3] * child[3],
    parent[0] * child[4] + parent[2] * child[5] + parent[4],
    parent[1] * child[4] + parent[3] * child[5] + parent[5]
  ];
}

/**
 * 计算对象的世界变换。父级不在节点表里时按根对象处理；
 * 自身或任意祖先被隐藏时返回 null，调用方跳过该图层。
 */
function worldTransform(id, nodes, cache, stack = new Set()) {
  if (cache.has(id)) return cache.get(id);
  const node = nodes.get(id);
  if (!node) return null;
  if (node.visible === false) {
    cache.set(id, null);
    return null;
  }
  let parentMatrix = IDENTITY;
  let parentAlpha = 1;
  const parentId = node.parent;
  if (parentId !== null && parentId !== undefined && parentId !== "" && parentId !== id
    && nodes.has(parentId) && !stack.has(parentId)) {
    stack.add(id);
    const parent = worldTransform(parentId, nodes, cache, stack);
    stack.delete(id);
    if (!parent) {
      cache.set(id, null);
      return null;
    }
    parentMatrix = parent.matrix;
    parentAlpha = parent.alpha;
  }
  const result = {
    matrix: multiply(parentMatrix, localMatrix(node)),
    alpha: clamp01(node.alpha) * parentAlpha
  };
  cache.set(id, result);
  return result;
}

function buildNodeMap(media, layers) {
  const source = Array.isArray(media.nodes) && media.nodes.length ? media.nodes : layers;
  const nodes = new Map();
  for (const node of source) {
    if (!node || node.id === undefined || node.id === null || nodes.has(node.id)) continue;
    nodes.set(node.id, node);
  }
  return nodes;
}

/** 从 scene.pkg 读取可见图像层、变换节点和画布尺寸，供 Canvas 合成。 */
export async function readSceneMedia(pkg) {
  const header = new Uint8Array(await pkg.slice(0, Math.min(pkg.size, MAX_INDEX_BYTES)).arrayBuffer());
  const index = readPkgIndex(header);
  if (!index) return null;
  const entry = entryReader(pkg, index);
  const scene = await parseJson(entry, "scene.json");
  if (!scene || !Array.isArray(scene.objects)) return null;

  const projection = scene.general?.orthogonalprojection || {};
  const canvasWidth = Math.max(1, Number(projection.width) || 3840);
  const canvasHeight = Math.max(1, Number(projection.height) || 2160);
  const clearColor = vector(scene.general?.clearcolor, [0, 0, 0]);
  const clearEnabled = scene.general?.clearenabled === true;
  const nodes = [];
  const layers = [];

  for (const object of scene.objects) {
    if (!object || object.id === undefined || object.id === null) continue;
    const node = {
      id: object.id,
      parent: object.parent ?? null,
      origin: object.origin || "0 0 0",
      angles: object.angles || "0 0 0",
      scale: object.scale || "1 1 1",
      alpha: numberOf(object.alpha, 1),
      visible: visibleValue(object.visible)
    };
    // 整屏图层有时直接写在原点（三维场景里以画面中心为原点），按画布中心摆放才不会只露出四分之一。
    const declaredSize = vector(object.size, [0, 0]);
    const declaredOrigin = vector(object.origin, [0, 0, 0]);
    const hasParent = object.parent !== undefined && object.parent !== null && object.parent !== "";
    if (object.image && !hasParent && declaredOrigin[0] === 0 && declaredOrigin[1] === 0
      && declaredSize[0] >= canvasWidth * 0.95 && declaredSize[1] >= canvasHeight * 0.95) {
      node.origin = `${canvasWidth / 2} ${canvasHeight / 2} 0`;
    }
    nodes.push(node);
    if (typeof object.particle === "string") continue;
    if (!object.image || !index.entries.has(object.image)) continue;
    const model = await parseJson(entry, object.image);
    if (!model || typeof model.material !== "string") continue;
    const material = await parseJson(entry, model.material);
    if (!material) continue;
    const picked = pickBaseTexture(material, index);
    if (!picked) continue;
    const raw = entry(picked.path);
    if (!raw) continue;
    try {
      const inspected = inspectTex(new Uint8Array(await raw.arrayBuffer()));
      if (!inspected) continue;
      layers.push({
        ...node,
        name: object.name || "",
        size: object.size || "",
        color: object.color || "1 1 1",
        brightness: numberOf(object.brightness, 1),
        colorBlendMode: numberOf(object.colorBlendMode, 0),
        effects: readEffects(object),
        path: picked.path,
        blending: picked.blending,
        kind: inspected.kind,
        mime: inspected.mime || "image/png",
        textureWidth: inspected.width,
        textureHeight: inspected.height,
        width: inspected.width,
        height: inspected.height
      });
    } catch { /* 单张纹理损坏不应丢掉整个场景。 */ }
  }

  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const visibility = new Map();
  let best = null;
  for (const layer of layers) {
    if (!worldTransform(layer.id, nodeMap, visibility)) continue;
    const area = layer.textureWidth * layer.textureHeight;
    if (!best || area > best.area) {
      best = {
        area,
        path: layer.path,
        kind: layer.kind,
        type: layer.mime,
        width: layer.textureWidth,
        height: layer.textureHeight
      };
    }
  }

  if (!best) {
    // 少数旧版场景的材质链无法可靠回溯；退而选择包内最大的可解码纹理。
    for (const name of index.entries.keys()) {
      if (!name.endsWith(".tex")) continue;
      const raw = entry(name);
      if (!raw) continue;
      try {
        const inspected = inspectTex(new Uint8Array(await raw.arrayBuffer()));
        if (!inspected) continue;
        const area = inspected.width * inspected.height;
        if (!best || area > best.area) {
          best = {
            area,
            path: name,
            kind: inspected.kind,
            type: inspected.mime || "image/png",
            width: inspected.width,
            height: inspected.height
          };
        }
      } catch { /* 继续扫描 */ }
    }
  }
  if (!best) return null;
  return {
    ...best,
    version: SCENE_MEDIA_VERSION,
    size: pkg.size,
    modified: pkg.lastModified,
    canvasWidth,
    canvasHeight,
    clearColor,
    clearEnabled,
    layers,
    nodes
  };
}

async function decodeLayerTexture(pkg, layer, maxPixels = 0) {
  const key = `${layer.path}:${pkg.size}:${pkg.lastModified}:${maxPixels}`;
  if (textureCache.has(key)) return textureCache.get(key);
  const promise = (async () => {
    const header = new Uint8Array(await pkg.slice(0, Math.min(pkg.size, MAX_INDEX_BYTES)).arrayBuffer());
    const index = readPkgIndex(header);
    if (!index) return null;
    const entry = entryReader(pkg, index);
    const raw = entry(layer.path);
    if (!raw) return null;
    const decoded = decodeTexBytes(new Uint8Array(await raw.arrayBuffer()), { maxPixels });
    if (decoded.kind !== "rgba" && decoded.kind !== "encoded" && decoded.kind !== "video") return null;
    if (decoded.blob) return decoded.blob;
    if (decoded.kind === "rgba" && maxPixels > 0 && decoded.width * decoded.height > maxPixels) {
      const ratio = Math.sqrt(maxPixels / (decoded.width * decoded.height));
      return texResultBlob(decoded, {
        maxWidth: Math.max(1, Math.round(decoded.width * ratio)),
        maxHeight: Math.max(1, Math.round(decoded.height * ratio))
      });
    }
    return texResultBlob(decoded);
  })();
  textureCache.set(key, promise);
  while (textureCache.size > CACHE_LIMIT) textureCache.delete(textureCache.keys().next().value);
  promise.catch(() => textureCache.delete(key));
  return promise;
}

function makeCanvas(width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return typeof OffscreenCanvas === "function"
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement("canvas"), { width: w, height: h });
}

/** 把纹理 Blob 变成可绘制对象；视频纹理取一帧画面。 */
async function toDrawable(blob, resizeTo = null) {
  if (!blob) return null;
  if (typeof blob.type === "string" && blob.type.startsWith("video/")) return videoFrame(blob);
  let bitmap = null;
  if (resizeTo && resizeTo.width > 0 && resizeTo.height > 0) {
    bitmap = await createImageBitmap(blob, {
      resizeWidth: resizeTo.width,
      resizeHeight: resizeTo.height,
      resizeQuality: "high"
    }).catch(() => null);
  }
  if (!bitmap) bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return null;
  return {
    width: bitmap.width,
    height: bitmap.height,
    source: bitmap,
    close() { try { bitmap.close?.(); } catch { /* ignore */ } }
  };
}

async function videoFrame(blob) {
  if (typeof document !== "object" || typeof document.createElement !== "function") return null;
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  const release = () => {
    try { video.removeAttribute("src"); video.load(); } catch { /* ignore */ }
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("视频纹理加载超时")), 10000);
      const done = (ok, error) => { clearTimeout(timer); ok ? resolve() : reject(error); };
      video.addEventListener("loadeddata", () => done(true), { once: true });
      video.addEventListener("error", () => done(false, new Error("视频纹理无法解码")), { once: true });
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (duration > 0.5) {
      // 开头常常是淡入的黑场，取靠前的一帧更有代表性。
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000);
        video.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
        try { video.currentTime = Math.min(1.5, duration * 0.2); }
        catch { clearTimeout(timer); resolve(); }
      });
    }
    if (!video.videoWidth || !video.videoHeight) { release(); return null; }
    return {
      width: video.videoWidth,
      height: video.videoHeight,
      source: video,
      close: release
    };
  } catch {
    release();
    return null;
  }
}

function smoothstep(edge0, edge1, value) {
  if (!(edge1 > edge0)) return value >= edge1 ? 1 : 0;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/* ---------------------------------------------------------------------------
 * Wallpaper Engine 的图像混合模式。
 * 公式取自 Wallpaper Engine 自带的 assets/shaders/common_blending.h：
 * A 是底图（屏幕或图层原色），B 是混合色，O 是混合强度。
 * ------------------------------------------------------------------------- */
const colorBurn = (base, blend) => (blend === 0 ? blend : Math.max(1 - (1 - base) / blend, 0));
const colorDodge = (base, blend) => (blend === 1 ? blend : Math.min(base / (1 - blend), 1));
const linearBurn = (base, blend) => Math.max(base + blend - 1, 0);
const linearDodge = (base, blend) => Math.min(base + blend, 1);
const overlayChannel = (base, blend) => (base < 0.5 ? 2 * base * blend : 1 - 2 * (1 - base) * (1 - blend));
const softLightChannel = (base, blend) => (blend < 0.5
  ? 2 * base * blend + base * base * (1 - 2 * blend)
  : Math.sqrt(base) * (2 * blend - 1) + 2 * base * (1 - blend));
const vividLightChannel = (base, blend) => (blend < 0.5 ? colorBurn(base, 2 * blend) : colorDodge(base, 2 * (blend - 0.5)));
const pinLightChannel = (base, blend) => (blend < 0.5 ? Math.min(base, 2 * blend) : Math.max(base, 2 * (blend - 0.5)));
const hardMixChannel = (base, blend) => (vividLightChannel(base, blend) < 0.5 ? 0 : 1);
const reflectChannel = (base, blend) => (blend === 1 ? blend : Math.min(base * base / (1 - blend), 1));

function rgbToHsl(r, g, b, out) {
  const fmin = Math.min(r, g, b);
  const fmax = Math.max(r, g, b);
  const delta = fmax - fmin;
  const l = (fmax + fmin) / 2;
  let h = 0;
  let s = 0;
  if (delta !== 0) {
    s = l < 0.5 ? delta / (fmax + fmin) : delta / (2 - fmax - fmin);
    const deltaR = (((fmax - r) / 6) + (delta / 2)) / delta;
    const deltaG = (((fmax - g) / 6) + (delta / 2)) / delta;
    const deltaB = (((fmax - b) / 6) + (delta / 2)) / delta;
    if (r === fmax) h = deltaB - deltaG;
    else if (g === fmax) h = (1 / 3) + deltaR - deltaB;
    else h = (2 / 3) + deltaG - deltaR;
    if (h < 0) h += 1;
    else if (h > 1) h -= 1;
  }
  out[0] = h;
  out[1] = s;
  out[2] = l;
}

function hueToRgb(f1, f2, hue) {
  if (hue < 0) hue += 1;
  else if (hue > 1) hue -= 1;
  if (6 * hue < 1) return f1 + (f2 - f1) * 6 * hue;
  if (2 * hue < 1) return f2;
  if (3 * hue < 2) return f1 + (f2 - f1) * ((2 / 3) - hue) * 6;
  return f1;
}

function hslToRgb(h, s, l, out) {
  if (s === 0) {
    out[0] = out[1] = out[2] = l;
    return;
  }
  const f2 = l < 0.5 ? l * (1 + s) : (l + s) - (s * l);
  const f1 = 2 * l - f2;
  out[0] = hueToRgb(f1, f2, h + (1 / 3));
  out[1] = hueToRgb(f1, f2, h);
  out[2] = hueToRgb(f1, f2, h - (1 / 3));
}

const hslA = [0, 0, 0];
const hslB = [0, 0, 0];
const hslOut = [0, 0, 0];

function mixChannel(a, b, o) {
  return a + (b - a) * o;
}

/** 与 ApplyBlending 一致：把 B 以 O 的强度混合到 A 上，结果写入 out。 */
function applyBlending(mode, a0, a1, a2, b0, b1, b2, o, out) {
  switch (mode) {
    case 1: // Darken
      out[0] = mixChannel(a0, Math.min(a0, b0), o);
      out[1] = mixChannel(a1, Math.min(a1, b1), o);
      out[2] = mixChannel(a2, Math.min(a2, b2), o);
      return;
    case 2: // Multiply
      out[0] = mixChannel(a0, a0 * b0, o);
      out[1] = mixChannel(a1, a1 * b1, o);
      out[2] = mixChannel(a2, a2 * b2, o);
      return;
    case 3: // ColorBurn
      out[0] = mixChannel(a0, colorBurn(a0, b0), o);
      out[1] = mixChannel(a1, colorBurn(a1, b1), o);
      out[2] = mixChannel(a2, colorBurn(a2, b2), o);
      return;
    case 4: // Substract
    case 20:
      out[0] = mixChannel(a0, linearBurn(a0, b0), o);
      out[1] = mixChannel(a1, linearBurn(a1, b1), o);
      out[2] = mixChannel(a2, linearBurn(a2, b2), o);
      return;
    case 5: // Darken（不带强度）
      out[0] = Math.min(a0, b0);
      out[1] = Math.min(a1, b1);
      out[2] = Math.min(a2, b2);
      return;
    case 6: // Lighten
      out[0] = mixChannel(a0, Math.max(a0, b0), o);
      out[1] = mixChannel(a1, Math.max(a1, b1), o);
      out[2] = mixChannel(a2, Math.max(a2, b2), o);
      return;
    case 7: // Screen
      out[0] = mixChannel(a0, 1 - (1 - a0) * (1 - b0), o);
      out[1] = mixChannel(a1, 1 - (1 - a1) * (1 - b1), o);
      out[2] = mixChannel(a2, 1 - (1 - a2) * (1 - b2), o);
      return;
    case 8: // ColorDodge
      out[0] = mixChannel(a0, colorDodge(a0, b0), o);
      out[1] = mixChannel(a1, colorDodge(a1, b1), o);
      out[2] = mixChannel(a2, colorDodge(a2, b2), o);
      return;
    case 9: // Add
      out[0] = mixChannel(a0, linearDodge(a0, b0), o);
      out[1] = mixChannel(a1, linearDodge(a1, b1), o);
      out[2] = mixChannel(a2, linearDodge(a2, b2), o);
      return;
    case 10: // Lighten（不带强度）
      out[0] = Math.max(a0, b0);
      out[1] = Math.max(a1, b1);
      out[2] = Math.max(a2, b2);
      return;
    case 11: // Overlay
      out[0] = mixChannel(a0, overlayChannel(a0, b0), o);
      out[1] = mixChannel(a1, overlayChannel(a1, b1), o);
      out[2] = mixChannel(a2, overlayChannel(a2, b2), o);
      return;
    case 12: // SoftLight
      out[0] = mixChannel(a0, softLightChannel(a0, b0), o);
      out[1] = mixChannel(a1, softLightChannel(a1, b1), o);
      out[2] = mixChannel(a2, softLightChannel(a2, b2), o);
      return;
    case 13: // HardLight
      out[0] = mixChannel(a0, overlayChannel(b0, a0), o);
      out[1] = mixChannel(a1, overlayChannel(b1, a1), o);
      out[2] = mixChannel(a2, overlayChannel(b2, a2), o);
      return;
    case 14: // VividLight
      out[0] = mixChannel(a0, vividLightChannel(a0, b0), o);
      out[1] = mixChannel(a1, vividLightChannel(a1, b1), o);
      out[2] = mixChannel(a2, vividLightChannel(a2, b2), o);
      return;
    case 15: // LinearLight
      out[0] = mixChannel(a0, b0 < 0.5 ? linearBurn(a0, 2 * b0) : linearDodge(a0, 2 * (b0 - 0.5)), o);
      out[1] = mixChannel(a1, b1 < 0.5 ? linearBurn(a1, 2 * b1) : linearDodge(a1, 2 * (b1 - 0.5)), o);
      out[2] = mixChannel(a2, b2 < 0.5 ? linearBurn(a2, 2 * b2) : linearDodge(a2, 2 * (b2 - 0.5)), o);
      return;
    case 16: // PinLight
      out[0] = mixChannel(a0, pinLightChannel(a0, b0), o);
      out[1] = mixChannel(a1, pinLightChannel(a1, b1), o);
      out[2] = mixChannel(a2, pinLightChannel(a2, b2), o);
      return;
    case 17: // HardMix
      out[0] = mixChannel(a0, hardMixChannel(a0, b0), o);
      out[1] = mixChannel(a1, hardMixChannel(a1, b1), o);
      out[2] = mixChannel(a2, hardMixChannel(a2, b2), o);
      return;
    case 18: // Difference
      out[0] = mixChannel(a0, Math.abs(a0 - b0), o);
      out[1] = mixChannel(a1, Math.abs(a1 - b1), o);
      out[2] = mixChannel(a2, Math.abs(a2 - b2), o);
      return;
    case 19: // Exclusion
      out[0] = mixChannel(a0, a0 + b0 - 2 * a0 * b0, o);
      out[1] = mixChannel(a1, a1 + b1 - 2 * a1 * b1, o);
      out[2] = mixChannel(a2, a2 + b2 - 2 * a2 * b2, o);
      return;
    case 21: // Reflect
      out[0] = mixChannel(a0, reflectChannel(a0, b0), o);
      out[1] = mixChannel(a1, reflectChannel(a1, b1), o);
      out[2] = mixChannel(a2, reflectChannel(a2, b2), o);
      return;
    case 22: // Glow
      out[0] = mixChannel(a0, reflectChannel(b0, a0), o);
      out[1] = mixChannel(a1, reflectChannel(b1, a1), o);
      out[2] = mixChannel(a2, reflectChannel(b2, a2), o);
      return;
    case 23: // Phoenix
      out[0] = mixChannel(a0, Math.min(a0, b0) - Math.max(a0, b0) + 1, o);
      out[1] = mixChannel(a1, Math.min(a1, b1) - Math.max(a1, b1) + 1, o);
      out[2] = mixChannel(a2, Math.min(a2, b2) - Math.max(a2, b2) + 1, o);
      return;
    case 24: // Average
      out[0] = mixChannel(a0, (a0 + b0) / 2, o);
      out[1] = mixChannel(a1, (a1 + b1) / 2, o);
      out[2] = mixChannel(a2, (a2 + b2) / 2, o);
      return;
    case 25: // Negation
      out[0] = mixChannel(a0, 1 - Math.abs(1 - a0 - b0), o);
      out[1] = mixChannel(a1, 1 - Math.abs(1 - a1 - b1), o);
      out[2] = mixChannel(a2, 1 - Math.abs(1 - a2 - b2), o);
      return;
    case 26: // Hue
    case 27: // Saturation
    case 28: // Color
    case 29: { // Luminosity
      rgbToHsl(a0, a1, a2, hslA);
      rgbToHsl(b0, b1, b2, hslB);
      const h = mode === 26 || mode === 28 ? hslB[0] : hslA[0];
      const s = mode === 27 || mode === 28 ? hslB[1] : hslA[1];
      const l = mode === 29 ? hslB[2] : hslA[2];
      hslToRgb(h, s, l, hslOut);
      out[0] = mixChannel(a0, hslOut[0], o);
      out[1] = mixChannel(a1, hslOut[1], o);
      out[2] = mixChannel(a2, hslOut[2], o);
      return;
    }
    case 30: { // Tint
      const peak = Math.max(a0, a1, a2);
      out[0] = mixChannel(a0, peak * b0, o);
      out[1] = mixChannel(a1, peak * b1, o);
      out[2] = mixChannel(a2, peak * b2, o);
      return;
    }
    case 31: // 线性相加，不截断
      out[0] = a0 + b0 * o;
      out[1] = a1 + b1 * o;
      out[2] = a2 + b2 * o;
      return;
    case 32:
      out[0] = mixChannel(a0, a0 + a0 * b0, o);
      out[1] = mixChannel(a1, a1 + a1 * b1, o);
      out[2] = mixChannel(a2, a2 + a2 * b2, o);
      return;
    default: // Normal
      out[0] = mixChannel(a0, b0, o);
      out[1] = mixChannel(a1, b1, o);
      out[2] = mixChannel(a2, b2, o);
  }
}

const toByte = value => Math.max(0, Math.min(255, Math.round(value * 255)));
const blended = [0, 0, 0];

/**
 * 抠色：与 Wallpaper Engine 的 effects/colorkey 着色器一致。
 * delta 是 RGB 三通道差值的绝对值之和，容差之外按 fuzziness 平滑过渡。
 */
function applyColorKey(context, width, height, values) {
  const key = vector(values.color, [1, 1, 1]);
  const tolerance = numberOf(values.tolerance, 0.1);
  const fuzziness = numberOf(values.fuzziness, 0);
  const keyedAlpha = clamp01(numberOf(values.alpha, 0));
  const invert = numberOf(values.INVERT, 0) === 1;
  const flatten = numberOf(values.FLATTEN, 0) === 1;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const kr = key[0] * 255;
  const kg = key[1] * 255;
  const kb = key[2] * 255;
  const edge0 = 0.001 * 255;
  const edge1 = (0.002 + fuzziness) * 255;
  const shift = tolerance * 255;
  for (let i = 0; i < data.length; i += 4) {
    const delta = Math.abs(data[i] - kr) + Math.abs(data[i + 1] - kg) + Math.abs(data[i + 2] - kb);
    let keep = smoothstep(edge0, edge1, delta - shift);
    if (invert) keep = 1 - keep;
    data[i + 3] = Math.round(data[i + 3] * (keyedAlpha + (1 - keyedAlpha) * keep));
    if (flatten) {
      const alpha = data[i + 3] / 255;
      data[i] = Math.round(data[i] * alpha);
      data[i + 1] = Math.round(data[i + 1] * alpha);
      data[i + 2] = Math.round(data[i + 2] * alpha);
    }
  }
  context.putImageData(image, 0, 0);
}

/** 逐像素缩放 alpha。 */
function scaleAlpha(context, width, height, factor) {
  if (factor >= 0.999) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * factor);
  context.putImageData(image, 0, 0);
}

/** 逐像素调整 RGB（亮度、色调），alpha 保持不变。 */
function scaleColor(context, width, height, [r, g, b]) {
  if (Math.abs(r - 1) < 0.001 && Math.abs(g - 1) < 0.001 && Math.abs(b - 1) < 0.001) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.min(255, Math.round(data[i] * r));
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * g));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * b));
  }
  context.putImageData(image, 0, 0);
}

/** 着色：与 effects/tint 着色器一致，用混合模式把颜色混进图层自身。 */
function applyTint(context, width, height, values) {
  const mode = numberOf(values.BLENDMODE, 30);
  const color = vector(values.color, [1, 0, 0]);
  const strength = clamp01(numberOf(values.alpha, 1));
  if (strength <= 0) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    applyBlending(
      mode,
      data[i] / 255, data[i + 1] / 255, data[i + 2] / 255,
      color[0], color[1], color[2], strength, blended
    );
    data[i] = toByte(blended[0]);
    data[i + 1] = toByte(blended[1]);
    data[i + 2] = toByte(blended[2]);
    if (mode === 0) data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function blurCanvas(canvas, sigma) {
  if (!(sigma > 0.3)) return canvas;
  const target = makeCanvas(canvas.width, canvas.height);
  const context = target.getContext("2d", { alpha: true });
  try {
    context.filter = `blur(${sigma.toFixed(2)}px)`;
    context.drawImage(canvas, 0, 0);
    return target;
  } catch {
    return canvas;
  }
}

/**
 * 按 Wallpaper Engine 的顺序把图层效果应用到图层画布上。
 * resolutionScale 是画布像素与场景像素的比例，用来换算模糊半径。
 */
function applyEffects(canvas, effects, resolutionScale = 1) {
  let current = canvas;
  for (const effect of effects || []) {
    const context = current.getContext("2d", { alpha: true });
    const { width, height } = current;
    switch (effect.name) {
      case "colorkey":
        applyColorKey(context, width, height, effect.values);
        break;
      case "opacity":
        scaleAlpha(context, width, height, clamp01(numberOf(effect.values.alpha, 1)));
        break;
      case "tint":
        applyTint(context, width, height, effect.values);
        break;
      case "blur":
      case "blurprecise": {
        // WE 先降到 1/4 分辨率再跑 13 抽头高斯，等效 sigma ≈ 9.2 × scale 个场景像素。
        const scale = vector(effect.values.scale, [1, 1]);
        const sigma = 9.2 * Math.max(scale[0], scale[1]) * resolutionScale;
        const blurred = blurCanvas(current, sigma);
        if (blurred !== current) current = blurred;
        break;
      }
      default:
        // 动画类效果（水波、摇曳、脉冲、光束等）在静态画面里不参与合成。
        break;
    }
  }
  return current;
}

/**
 * 把带混合模式的图层写回场景画布：结果颜色由 ApplyBlending 决定，
 * 透明度保持底图不变，与 Wallpaper Engine 的图层着色器一致。
 */
function blendLayerIntoScene(sceneContext, overlayContext, bounds, mode) {
  const { x, y, width, height } = bounds;
  if (width <= 0 || height <= 0) return;
  const scene = sceneContext.getImageData(x, y, width, height);
  const layer = overlayContext.getImageData(x, y, width, height);
  const s = scene.data;
  const l = layer.data;
  for (let i = 0; i < s.length; i += 4) {
    const opacity = l[i + 3] / 255;
    if (opacity <= 0) continue;
    applyBlending(
      mode,
      s[i] / 255, s[i + 1] / 255, s[i + 2] / 255,
      l[i] / 255, l[i + 1] / 255, l[i + 2] / 255,
      opacity, blended
    );
    s[i] = toByte(blended[0]);
    s[i + 1] = toByte(blended[1]);
    s[i + 2] = toByte(blended[2]);
  }
  sceneContext.putImageData(scene, x, y);
}
/** 读取并解码指定的场景纹理；短时缓存避免切页时重复解码。 */
export async function extractSceneTexture(pkg, media, { maxWidth = 0, maxHeight = 0 } = {}) {
  const key = `${media.path}:${media.size}:${media.modified}:${maxWidth}x${maxHeight}`;
  if (textureCache.has(key)) return textureCache.get(key);
  const promise = (async () => {
    const header = new Uint8Array(await pkg.slice(0, Math.min(pkg.size, MAX_INDEX_BYTES)).arrayBuffer());
    const index = readPkgIndex(header);
    if (!index) throw new Error("无法读取场景索引");
    const entry = entryReader(pkg, index);
    const raw = entry(media.path);
    if (!raw) throw new Error("场景纹理已不存在");
    const decoded = decodeTexBytes(new Uint8Array(await raw.arrayBuffer()));
    if (decoded.kind === "unsupported" || decoded.kind === "dds") throw new Error("该场景纹理格式暂不支持");
    return { ...decoded, blob: await texResultBlob(decoded, { maxWidth, maxHeight }) };
  })();
  textureCache.set(key, promise);
  while (textureCache.size > CACHE_LIMIT) textureCache.delete(textureCache.keys().next().value);
  promise.catch(() => textureCache.delete(key));
  return promise;
}

/** 图层在输出画布上的包围盒，混合模式只需要处理这一块。 */
function layerBounds(world, objectWidth, objectHeight, scaleX, scaleY, outputWidth, outputHeight) {
  const [a, b, c, d, e, f] = world.matrix;
  const hw = objectWidth / 2;
  const hh = objectHeight / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = e + a * hw * sx + c * hh * sy;
    const y = f + b * hw * sx + d * hh * sy;
    const px = x * scaleX;
    const py = SCENE_Y_UP ? outputHeight - y * scaleY : y * scaleY;
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  const x0 = Math.max(0, Math.floor(minX) - 1);
  const y0 = Math.max(0, Math.floor(minY) - 1);
  const x1 = Math.min(outputWidth, Math.ceil(maxX) + 1);
  const y1 = Math.min(outputHeight, Math.ceil(maxY) + 1);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export async function renderSceneTexture(pkg, media, { maxWidth = 0, maxHeight = 0 } = {}) {
  const layers = (media.layers || []).filter(layer => layer && layer.path);
  if (!layers.length) return extractSceneTexture(pkg, media, { maxWidth, maxHeight });
  const width = Math.max(1, Math.round(media.canvasWidth || media.width));
  const height = Math.max(1, Math.round(media.canvasHeight || media.height));
  const scale = maxWidth > 0 && maxHeight > 0 ? Math.min(maxWidth / width, maxHeight / height) : 1;
  const outputWidth = scale > 0 && scale < 1 ? Math.max(1, Math.round(width * scale)) : width;
  const outputHeight = scale > 0 && scale < 1 ? Math.max(1, Math.round(height * scale)) : height;
  const canvas = makeCanvas(outputWidth, outputHeight);
  const context = canvas.getContext("2d", { alpha: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  // Wallpaper Engine 的帧缓冲始终不透明：开启时用 clearcolor 清屏，否则是黑色。
  // 混合模式图层的结果透明度取自底图，所以必须先铺底，否则首层带混合模式时会整层消失。
  const clear = media.clearEnabled ? vector(media.clearColor, [0, 0, 0]) : [0, 0, 0];
  context.fillStyle = `rgb(${toByte(clear[0])}, ${toByte(clear[1])}, ${toByte(clear[2])})`;
  context.fillRect(0, 0, outputWidth, outputHeight);
  const scaleX = outputWidth / width;
  const scaleY = outputHeight / height;
  const resolutionScale = outputWidth / width;
  const nodes = buildNodeMap(media, layers);
  const transformCache = new Map();
  let rendered = 0;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const world = worldTransform(layer.id, nodes, transformCache);
    if (!world) continue;
    const size = vector(layer.size, [layer.width, layer.height]);
    const objectWidth = size[0] > 0 ? size[0] : layer.width;
    const objectHeight = size[1] > 0 ? size[1] : layer.height;
    const [a, b, c, d] = world.matrix;
    const drawnWidth = (Math.abs(a) + Math.abs(c)) * objectWidth * scaleX;
    const drawnHeight = (Math.abs(b) + Math.abs(d)) * objectHeight * scaleY;
    const drawnPixels = Math.max(1, drawnWidth * drawnHeight);
    const texturePixels = Math.max(1, (layer.width || 1) * (layer.height || 1));
    const budget = Math.round(Math.min(texturePixels, Math.max(drawnPixels * 1.5, 65536)) / 65536) * 65536;
    const asset = await decodeLayerTexture(pkg, layer, budget).catch(() => null);
    if (!asset) continue;
    const resizeTo = budget < texturePixels * 0.6
      ? {
        width: Math.max(1, Math.round(layer.width * Math.sqrt(budget / texturePixels))),
        height: Math.max(1, Math.round(layer.height * Math.sqrt(budget / texturePixels)))
      }
      : null;
    const image = await toDrawable(asset, resizeTo);
    if (!image) continue;

    // 图层画布：按最终落在屏幕上的尺寸准备，效果都在这个尺寸上计算。
    const layerWidth = Math.max(1, Math.min(4096, Math.round(drawnWidth || image.width)));
    const layerHeight = Math.max(1, Math.min(4096, Math.round(drawnHeight || image.height)));
    let layerCanvas = makeCanvas(layerWidth, layerHeight);
    const layerContext = layerCanvas.getContext("2d", { alpha: true });
    layerContext.imageSmoothingEnabled = true;
    layerContext.imageSmoothingQuality = "high";
    layerContext.drawImage(image.source, 0, 0, layerWidth, layerHeight);
    image.close?.();
    layerCanvas = applyEffects(layerCanvas, layer.effects, resolutionScale);
    const tint = vector(layer.color, [1, 1, 1]);
    const brightness = Math.max(0, numberOf(layer.brightness, 1));
    scaleColor(
      layerCanvas.getContext("2d", { alpha: true }),
      layerCanvas.width,
      layerCanvas.height,
      [tint[0] * brightness, tint[1] * brightness, tint[2] * brightness]
    );

    const blendMode = Math.round(numberOf(layer.colorBlendMode, 0));
    const applyTransform = target => {
      target.setTransform(scaleX, 0, 0, SCENE_Y_UP ? -scaleY : scaleY, 0, SCENE_Y_UP ? outputHeight : 0);
      target.transform(a, b, c, d, world.matrix[4], world.matrix[5]);
      if (SCENE_Y_UP) target.scale(1, -1);
      target.globalAlpha = clamp01(world.alpha);
    };

    if (blendMode === 0) {
      // 普通图层：材质的 blending 决定叠加方式。
      context.save();
      applyTransform(context);
      context.globalCompositeOperation = layer.blending === "additive" ? "lighter" : "source-over";
      context.drawImage(layerCanvas, -objectWidth / 2, -objectHeight / 2, objectWidth, objectHeight);
      context.restore();
    } else {
      // 混合模式图层：先画到同样大小的临时画布，再按 ApplyBlending 逐像素写回。
      const overlay = makeCanvas(outputWidth, outputHeight);
      const overlayContext = overlay.getContext("2d", { alpha: true });
      overlayContext.imageSmoothingEnabled = true;
      overlayContext.imageSmoothingQuality = "high";
      applyTransform(overlayContext);
      overlayContext.drawImage(layerCanvas, -objectWidth / 2, -objectHeight / 2, objectWidth, objectHeight);
      const bounds = layerBounds(world, objectWidth, objectHeight, scaleX, scaleY, outputWidth, outputHeight);
      blendLayerIntoScene(context, overlayContext, bounds, blendMode);
    }
    rendered++;
  }

  if (!rendered) return extractSceneTexture(pkg, media, { maxWidth, maxHeight });
  const blob = typeof OffscreenCanvas === "function"
    ? await canvas.convertToBlob({ type: "image/png" })
    : await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法生成场景图像")), "image/png"));
  return { kind: "rgba", width: outputWidth, height: outputHeight, blob };
}