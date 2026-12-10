/* 从场景索引定位底层素材。只读取数据，不运行场景脚本。 */
import { decodeTexBytes, inspectTex, texResultBlob } from "./we-texture.js";

const DECODER = new TextDecoder();
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const CACHE_LIMIT = 12;
const textureCache = new Map();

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

function visibleValue(value) {
  if (value === undefined) return true;
  if (value && typeof value === "object") return value.value !== false;
  return value !== false;
}

function textureCandidates(entry, index) {
  const candidates = [];
  const seen = new Set();
  function add(name) {
    if (typeof name !== "string" || !name || name.startsWith("_rt_") || seen.has(name)) return;
    seen.add(name);
    const path = name.endsWith(".tex") ? name
      : name.startsWith("materials/") ? name + ".tex"
      : "materials/" + name + ".tex";
    if (!index.entries.has(path)) return;
    candidates.push(path);
  }
  const passes = entry.passes || entry.material?.passes || [];
  for (const pass of passes) {
    if (pass && pass.enabled === false) continue;
    for (const name of pass?.textures || []) add(name);
  }
  for (const name of entry.textures || []) add(name);
  if (!candidates.length && entry.material && typeof entry.material !== "object") add(entry.material);
  return candidates;
}

/** 从 scene.pkg 读取可见图像层和画布尺寸，供 Canvas 合成。 */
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
  const layers = [];
  let best = null;

  for (const object of scene.objects) {
    if (!object || !visibleValue(object.visible) || !object.image || !index.entries.has(object.image)) continue;
    if (typeof object.particle === "string") continue;
    const model = await parseJson(entry, object.image);
    if (!model || typeof model.material !== "string") continue;
    const material = await parseJson(entry, model.material);
    if (!material) continue;
    for (const texPath of textureCandidates(material, index)) {
      const raw = entry(texPath);
      if (!raw) continue;
      try {
        const inspected = inspectTex(new Uint8Array(await raw.arrayBuffer()));
        if (!inspected) continue;
        const layer = {
          id: object.id,
          parent: object.parent,
          name: object.name || "",
          origin: object.origin || "0 0 0",
          size: object.size || "",
          angles: object.angles || "0 0 0",
          scale: object.scale || "1 1 1",
          alpha: object.alpha === undefined ? 1 : Number(object.alpha),
          color: object.color || "1 1 1",
          path: texPath,
          textureWidth: inspected.width,
          textureHeight: inspected.height,
          width: inspected.width,
          height: inspected.height
        };
        layers.push(layer);
        const area = inspected.width * inspected.height;
        if (!best || area > best.area) {
          best = {
            area,
            path: texPath,
            kind: inspected.kind,
            type: inspected.mime || "image/png",
            width: inspected.width,
            height: inspected.height
          };
        }
      } catch { /* 单张纹理损坏不应丢掉整个场景。 */ }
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
    version: 2,
    size: pkg.size,
    modified: pkg.lastModified,
    canvasWidth,
    canvasHeight,
    layers
  };
}

async function decodeLayerTexture(pkg, layer) {
  const key = `${layer.path}:${pkg.size}:${pkg.lastModified}`;
  if (textureCache.has(key)) return textureCache.get(key);
  const promise = (async () => {
    const header = new Uint8Array(await pkg.slice(0, Math.min(pkg.size, MAX_INDEX_BYTES)).arrayBuffer());
    const index = readPkgIndex(header);
    if (!index) return null;
    const entry = entryReader(pkg, index);
    const raw = entry(layer.path);
    if (!raw) return null;
    const decoded = decodeTexBytes(new Uint8Array(await raw.arrayBuffer()));
    if (decoded.kind !== "rgba" && decoded.kind !== "encoded") return null;
    return decoded.blob ||= await texResultBlob(decoded);
  })();
  textureCache.set(key, promise);
  while (textureCache.size > CACHE_LIMIT) textureCache.delete(textureCache.keys().next().value);
  promise.catch(() => textureCache.delete(key));
  return promise;
}

function vector(value, fallback = [0, 0, 0]) {
  const parts = String(value || "").trim().split(/\s+/).map(Number);
  return parts.length >= 2 && parts.every(Number.isFinite) ? parts : fallback;
}

function placement(layer, byId, cache = new Map()) {
  if (cache.has(layer.id)) return cache.get(layer.id);
  const origin = vector(layer.origin);
  const scale = vector(layer.scale, [1, 1, 1]);
  const angles = vector(layer.angles);
  const parent = layer.parent ? byId.get(layer.parent) : null;
  const parentPlacement = parent ? placement(parent, byId, cache) : null;
  const x = (parentPlacement?.x || 0) + origin[0] * (parentPlacement?.scaleX || 1);
  const y = (parentPlacement?.y || 0) - origin[1] * (parentPlacement?.scaleY || 1);
  const result = {
    x, y,
    scaleX: scale[0] * (parentPlacement?.scaleX || 1),
    scaleY: scale[1] * (parentPlacement?.scaleY || 1),
    rotation: (angles[2] || 0) + (parentPlacement?.rotation || 0),
    alpha: layer.alpha * (parentPlacement?.alpha ?? 1)
  };
  cache.set(layer.id, result);
  return result;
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

export async function renderSceneTexture(pkg, media, { maxWidth = 0, maxHeight = 0 } = {}) {
  const layers = (media.layers || []).filter(layer => layer && layer.path);
  if (!layers.length) return extractSceneTexture(pkg, media, { maxWidth, maxHeight });
  const width = Math.max(1, Math.round(media.canvasWidth || media.width));
  const height = Math.max(1, Math.round(media.canvasHeight || media.height));
  const scale = maxWidth > 0 && maxHeight > 0 ? Math.min(maxWidth / width, maxHeight / height) : 1;
  const outputWidth = scale > 0 && scale < 1 ? Math.max(1, Math.round(width * scale)) : width;
  const outputHeight = scale > 0 && scale < 1 ? Math.max(1, Math.round(height * scale)) : height;
  const canvas = typeof OffscreenCanvas === "function"
    ? new OffscreenCanvas(outputWidth, outputHeight)
    : Object.assign(document.createElement("canvas"), { width: outputWidth, height: outputHeight });
  const context = canvas.getContext("2d", { alpha: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.scale(outputWidth / width, outputHeight / height);
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const placementCache = new Map();
  let rendered = 0;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const asset = await decodeLayerTexture(pkg, layer).catch(() => null);
    if (!asset) continue;
    const image = await createImageBitmap(asset).catch(() => null);
    if (!image) continue;
    const p = placement(layer, byId, placementCache);
    const size = vector(layer.size, [layer.width, layer.height]);
    const objectWidth = size[0] || layer.width;
    const objectHeight = size[1] || layer.height;
    context.save();
    context.translate(p.x, height - p.y);
    context.rotate(-(p.rotation || 0) * Math.PI / 180);
    context.scale(p.scaleX, -p.scaleY);
    context.globalAlpha = Math.max(0, Math.min(1, p.alpha));
    const color = vector(layer.color, [1, 1, 1]);
    const tinted = color.some(channel => Math.abs(channel - 1) > 0.001);
    if (tinted) {
      const tintCanvas = typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(image.width || layer.width, image.height || layer.height)
        : Object.assign(document.createElement("canvas"), { width: image.width || layer.width, height: image.height || layer.height });
      const tintContext = tintCanvas.getContext("2d", { alpha: true });
      tintContext.drawImage(image, 0, 0);
      tintContext.globalCompositeOperation = "multiply";
      tintContext.fillStyle = `rgb(${Math.round(color[0] * 255)}, ${Math.round(color[1] * 255)}, ${Math.round(color[2] * 255)})`;
      tintContext.fillRect(0, 0, tintCanvas.width, tintCanvas.height);
      tintContext.globalCompositeOperation = "destination-in";
      tintContext.drawImage(image, 0, 0);
      context.drawImage(tintCanvas, -objectWidth / 2, -objectHeight / 2, objectWidth, objectHeight);
    } else {
      context.drawImage(image, -objectWidth / 2, -objectHeight / 2, objectWidth, objectHeight);
    }
    context.restore();
    image.close?.();
    rendered++;
  }
  if (!rendered) return extractSceneTexture(pkg, media, { maxWidth, maxHeight });
  const blob = typeof OffscreenCanvas === "function"
    ? await canvas.convertToBlob({ type: "image/png" })
    : await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法生成场景图像")), "image/png"));
  return { kind: "rgba", width: outputWidth, height: outputHeight, blob };
}
