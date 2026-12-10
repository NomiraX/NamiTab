/* 本地 Wallpaper Engine 索引与媒体播放。只读用户授权的文件夹。 */

import { extractSceneTexture, readSceneMedia, renderSceneTexture } from "./scene-media.js";
import { cleanText, el } from "./util.js";
import { permissionForRoot, saveWallpaperIndex } from "./db.js";

const VIDEO_EXT = new Set(["mp4", "webm", "ogg", "ogv", "m4v", "mov"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"]);
const PREVIEW_FALLBACKS = ["preview.gif", "preview.jpg", "preview.jpeg", "preview.png", "preview.webp"];

export class WallpaperAccessError extends Error {
  constructor(message) {
    super(message);
    this.name = "WallpaperAccessError";
    this.code = "WALLPAPER_ACCESS";
  }
}

function extOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ""));
  return match ? match[1].toLowerCase() : "";
}

function safeSegments(relativePath) {
  if (typeof relativePath !== "string") return null;
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length > 8) return null;
  if (parts.some((part) => part === "." || part === "..")) return null;
  return parts;
}

async function getFileByPath(dir, relativePath) {
  const parts = safeSegments(relativePath);
  if (!parts || !parts.length) return null;
  let current = dir;
  for (let i = 0; i < parts.length - 1; i++) {
    current = await current.getDirectoryHandle(parts[i]);
  }
  return current.getFileHandle(parts[parts.length - 1]);
}

async function walkFiles(dir, relativeDir, state, maxFiles = 5000) {
  let iterator;
  try { iterator = dir.entries(); } catch { return; }
  for await (const [name, handle] of iterator) {
    if (state.count++ >= maxFiles) return;
    if (handle.kind === "directory") {
      if (!name || name.startsWith(".")) continue;
      await walkFiles(handle, [...relativeDir, name], state, maxFiles);
    } else if (handle.kind === "file" && IMAGE_EXT.has(extOf(name))) {
      try {
        const file = await handle.getFile();
        state.files.push({ path: [...relativeDir, name].join("/"), handle, size: file.size });
      } catch { /* 跳过不可读文件 */ }
    }
  }
}

async function findWebBackground(dir, project) {
  const state = { files: [], count: 0 };
  await walkFiles(dir, [], state);
  const blocked = new Set([project.preview, "index.html"].filter(Boolean).map((value) => String(value).replace(/\\/g, "/").toLowerCase()));
  const candidates = state.files.filter((file) => !blocked.has(file.path.toLowerCase()));
  const preferred = ["assets/background.png", "background.png", "background.jpg", "images/background.png"];
  for (const path of preferred) {
    const match = candidates.find((file) => file.path.toLowerCase() === path);
    if (match) return match;
  }
  return candidates
    .filter((file) => /(?:^|\/)(?:background|bg)(?:[-_.][^/]*)?\.(?:png|jpe?g|webp|gif)$/.test(file.path.toLowerCase()))
    .sort((a, b) => b.size - a.size)[0]
    || candidates.sort((a, b) => b.size - a.size)[0]
    || null;
}

async function findPreview(dir, project) {
  const declared = typeof project.preview === "string" ? project.preview : "";
  if (declared) {
    try {
      const handle = await getFileByPath(dir, declared);
      if (handle) return handle;
    } catch { /* 尝试回退文件名 */ }
  }
  for (const name of PREVIEW_FALLBACKS) {
    try { return await dir.getFileHandle(name); } catch { /* 继续 */ }
  }
  return null;
}

function isCoverPath(path, declaredPreview) {
  const normalize = value => typeof value === "string"
    ? value.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()
    : "";
  const candidate = normalize(path);
  const filename = candidate.split("/").pop();
  return candidate === normalize(declaredPreview)
    || /^(?:preview|thumbnail|thumb|cover)(?:[-_. ]\d+(?:x\d+)?)?\.[a-z0-9]+$/.test(filename);
}

async function parseProject(dir, projectFile, relativeDir, root, previous) {
  if (projectFile.size > 512 * 1024) return null;
  let project;
  try {
    const text = (await projectFile.text()).replace(/^\uFEFF/, "");
    project = JSON.parse(text);
  } catch {
    return null;
  }
  if (!project || typeof project !== "object") return null;
  const type = typeof project.type === "string" ? project.type.toLowerCase() : "unknown";
  if (!["video", "scene", "web", "application"].includes(type)) return null;

  const mainPath = typeof project.file === "string" ? project.file : "";
  let fileHandle = null;
  if (mainPath && !isCoverPath(mainPath, project.preview)) {
    try { fileHandle = await getFileByPath(dir, mainPath); }
    catch { fileHandle = null; }
  }
  const mainExt = extOf(mainPath || fileHandle?.name);

  let kind = "none";
  if (type === "video" && fileHandle && VIDEO_EXT.has(mainExt)) kind = "video";
  else if (fileHandle && IMAGE_EXT.has(mainExt)) kind = "image";

  let sceneMedia = null;
  if (type === "scene") {
    try {
      const pkg = await dir.getFileHandle("scene.pkg");
      const file = await pkg.getFile();
      const cached = previous?.sceneMedia;
      const media = cached && cached.version === 2 && cached.size === file.size && cached.modified === file.lastModified
        ? cached : await readSceneMedia(file);
      if (media) {
        kind = media.kind;
        sceneMedia = media;
        fileHandle = pkg;
      }
    } catch { /* 无可提取的场景媒体 */ }
  }

  let webImagePath = "";
  if (type === "web") {
    for (const path of ["images/bg.png", "images/background.jpg", "background.jpg", "background.png"]) {
      if (isCoverPath(path, project.preview)) continue;
      try {
        fileHandle = await getFileByPath(dir, path);
        kind = "image";
        webImagePath = path;
        break;
      } catch { /* 尝试下一个本地背景文件 */ }
    }
    if (kind === "none") {
      const fallback = await findWebBackground(dir, project);
      if (fallback) {
        fileHandle = fallback.handle;
        kind = "image";
        webImagePath = fallback.path;
      }
    }
  }

  if (!sceneMedia && kind === "none") return null;
  const previewHandle = await findPreview(dir, project); // 仅供壁纸库列表缩略图使用。
  const projectTitle = cleanText(project.title, 120) || relativeDir.at(-1) || "未命名壁纸";
  const tags = Array.isArray(project.tags)
    ? project.tags.filter((tag) => typeof tag === "string").map((tag) => cleanText(tag, 24)).filter(Boolean).slice(0, 8)
    : [];
  const relKey = relativeDir.length ? relativeDir.join("/") : ".";
  const id = `${root.id}:${relKey}`;

  return {
    id,
    rootId: root.id,
    rootName: root.name,
    projectKey: relKey,
    title: projectTitle,
    type,
    kind,
    description: cleanText(project.description, 280),
    tags,
    contentRating: cleanText(project.contentrating, 32),
    filePath: webImagePath || mainPath,
    previewPath: previewHandle?.name || "",
    previewExt: extOf(previewHandle?.name),
    mainExt,
    renderPath: sceneMedia?.path || "",
    sceneMedia,
    fileHandle,
    previewHandle,
    hasVisual: kind !== "none"
  };
}

async function walkDirectory(dir, relativeDir, root, depth, state) {
  if (state.aborted) return;

  // 如果当前目录本身就是一个壁纸项目，读取它，不再向下搜索。
  try {
    const projectHandle = await dir.getFileHandle("project.json");
    const projectFile = await projectHandle.getFile();
    const previous = state.previous.get(relativeDir.join("/") || ".");
    const parsed = await parseProject(dir, projectFile, relativeDir, root, previous);
    if (parsed) state.projects.push(parsed);
    return;
  } catch { /* 没有 project.json，继续遍历子目录 */ }

  let entries;
  try { entries = dir.entries(); }
  catch { return; }

  for await (const [name, handle] of entries) {
    if (!name || name.startsWith(".") || name.startsWith("__")) continue;
    if (handle.kind !== "directory") continue;
    if (["shaders", "node_modules", "bin", "dist"].includes(name.toLowerCase())) continue;
    try {
      await walkDirectory(handle, [...relativeDir, name], root, depth + 1, state);
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        state.aborted = true;
        throw new WallpaperAccessError("读取壁纸文件夹的权限已失效。");
      }
      // 单个子目录损坏不应让整次扫描失败。
    }
  }
}

export async function scanRoot(root, useCache = false) {
  const scanStarted = performance.timeOrigin + performance.now();
  const permission = await permissionForRoot(root.handle);
  if (permission !== "granted") {
    return {
      rootId: root.id, name: root.name, status: "permission", error: null, projects: []
    };
  }
  const previous = root.indexVersion === 2 && Array.isArray(root.projects) ? root.projects : null;
  if (useCache && previous) {
    return { rootId: root.id, name: root.name, status: previous.length ? "ok" : "empty", error: null, projects: previous };
  }
  const state = {
    projects: [], aborted: false,
    previous: new Map((previous || []).map(project => [project.projectKey, project]))
  };
  try {
    await walkDirectory(root.handle, [], root, 0, state);
    // Index storage is optional; quota failures must not prevent wallpaper playback.
    await saveWallpaperIndex(root.id, state.projects, scanStarted).catch(() => {});
    return {
      rootId: root.id, name: root.name,
      status: state.projects.length ? "ok" : "empty",
      error: null,
      projects: state.projects
    };
  } catch (error) {
    return {
      rootId: root.id, name: root.name,
      status: "error",
      error: error?.message || "读取壁纸来源失败。",
      projects: state.projects
    };
  }
}

/** 依次扫描所有授权来源，返回去重后的壁纸与每个来源的状态。 */
export async function scanRoots(roots, { onRoot, useCache = false } = {}) {
  const all = [];
  const states = [];
  for (const root of roots) {
    const result = await scanRoot(root, useCache);
    states.push({
      rootId: result.rootId,
      name: result.name,
      status: result.status,
      error: result.error,
      count: result.projects.length
    });
    all.push(...result.projects);
    if (typeof onRoot === "function") onRoot(result, states.length, roots.length);
  }
  const seen = new Set();
  const deduped = [];
  for (const project of all) {
    if (seen.has(project.id)) continue;
    seen.add(project.id);
    deduped.push(project);
  }
  deduped.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  return { projects: deduped, states };
}

async function sceneWallpaperBlob(project) {
  const file = await project.fileHandle.getFile();
  let media = project.sceneMedia;
  if (!media) return null;
  if (media.size !== file.size || media.modified !== file.lastModified) {
    const refreshed = await readSceneMedia(file);
    if (!refreshed) throw new Error("壁纸已变更，请刷新壁纸库。");
    media = refreshed;
  }
  if (!media.path) return null;
  const extracted = await renderSceneTexture(file, media, {
    maxWidth: Math.max(1280, window.screen?.width || 0),
    maxHeight: Math.max(720, window.screen?.height || 0)
  });
  return extracted.blob;
}

export async function wallpaperFile(project) {
  if (project.sceneMedia) return sceneWallpaperBlob(project);
  return project.fileHandle.getFile();
}

async function getPreviewObjectUrl(project) {
  if (!project.previewHandle) return "";
  try {
    const file = await project.previewHandle.getFile();
    return URL.createObjectURL(file);
  } catch (error) {
    if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
      throw new WallpaperAccessError("读取壁纸预览的权限已失效。");
    }
    return "";
  }
}

/** 取预览 URL，调用方负责 revoke。 */
export async function previewUrlFor(project) {
  return getPreviewObjectUrl(project);
}

async function waitForVideo(video, timeout = 5000) {
  if (video.readyState >= 2) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", onError);
      resolve(ok);
    };
    const onReady = () => finish(true);
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(false), timeout);
    video.addEventListener("loadeddata", onReady, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

async function waitForImage(image, timeout = 5000) {
  if (image.complete && image.naturalWidth > 0) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeout);
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
  });
}

function fallbackNode(project, message = "") {
  const node = el("div", { class: "wallpaper-fallback", role: "img", "aria-label": project.title });
  const glow = el("div", { class: "wallpaper-fallback-glow" });
  const content = el("div", { class: "wallpaper-fallback-content" },
    el("span", { class: "wallpaper-fallback-mark", text: "汐" }),
    el("strong", { text: project.title }),
    message ? el("span", { class: "wallpaper-fallback-note", text: message }) : null
  );
  node.append(glow, content);
  return { node, video: null, cleanup() {} };
}

/**
 * 为指定壁纸创建媒体节点。返回前会等待首帧/图片加载；失败时显示占位提示。
 * 调用方负责把 node 插入页面，并在 cleanup() 时停止视频、回收 blob URL。
 */
export async function createWallpaperNode(project, { muted = true, allowPreviewFallback = true } = {}) {
  if (!project) return fallbackNode({ title: "Nami" });
  const canVideo = project.kind === "video" && project.fileHandle;
  const canImage = project.kind === "image" && project.fileHandle;
  const urls = [];

  const cleanup = () => {
    for (const url of urls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
  };

  if (canVideo) {
    let videoUrl = "";
    try {
      const file = await wallpaperFile(project);
      videoUrl = URL.createObjectURL(file);
      urls.push(videoUrl);
      const video = el("video", {
        class: "wallpaper-media wallpaper-video",
        muted,
        loop: true,
        playsInline: true,
        autoplay: true,
        preload: "auto",
        "aria-hidden": "true"
      });
      video.src = videoUrl;
      const ready = await waitForVideo(video);
      if (ready) {
        const cleanupVideo = () => {
          try { video.pause(); } catch { /* ignore */ }
          video.removeAttribute("src");
          try { video.load(); } catch { /* ignore */ }
        };
        return {
          node: video,
          video,
          cleanup: () => { cleanupVideo(); cleanup(); },
          kind: "video"
        };
      }
      cleanupVideoSafe(video);
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        throw new WallpaperAccessError("读取视频壁纸的权限已失效。");
      }
    }
  }

  if (canImage) {
    try {
      const file = await wallpaperFile(project);
      const imageUrl = URL.createObjectURL(file);
      urls.push(imageUrl);
      const image = el("img", {
        class: "wallpaper-media wallpaper-image",
        alt: "",
        "aria-hidden": "true",
        decoding: "async"
      });
      image.src = imageUrl;
      const ready = await waitForImage(image);
      if (ready) {
        return {
          node: image,
          video: null,
          cleanup,
          kind: "image"
        };
      }
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        throw new WallpaperAccessError("读取图片壁纸的权限已失效。");
      }
    }
  }

  cleanup();

  // 浏览器不支持某些视频编码（例如部分 HEVC/AV1）时，仍用项目预览图兜底。
  if (allowPreviewFallback && project.previewHandle) {
    try {
      const previewUrl = await getPreviewObjectUrl(project);
      if (previewUrl) {
        urls.push(previewUrl);
        const image = el("img", {
          class: "wallpaper-media wallpaper-image",
          alt: "",
          "aria-hidden": "true",
          decoding: "async"
        });
        image.src = previewUrl;
        const ready = await waitForImage(image);
        if (ready) {
          return { node: image, video: null, cleanup, kind: "image" };
        }
      }
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        throw new WallpaperAccessError("读取壁纸预览的权限已失效。");
      }
    }
  }

  cleanup();
  return fallbackNode(project, "未能加载壁纸原文件");
}

function cleanupVideoSafe(video) {
  try { video.pause(); } catch { /* ignore */ }
  video.removeAttribute("src");
  try { video.load(); } catch { /* ignore */ }
}

export function describeWallpaper(project) {
  if (!project) return "";
  if (project.type === "video" && project.kind === "video") return "视频壁纸";
  if (project.type === "scene") return project.kind === "video" ? "场景背景视频" : "场景背景原图";
  if (project.type === "web") return "网页背景原图";
  return "图片壁纸";
}

export function wallpaperSearchHints() {
  return {
    workshop: "…\\SteamLibrary\\steamapps\\workshop\\content\\431960",
    local: "…\\steamapps\\common\\Wallpaper Engine\\projects\\myprojects"
  };
}