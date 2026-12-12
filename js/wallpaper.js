/* 本地 Wallpaper Engine 索引与媒体播放。只读用户授权的文件夹。 */

import { readSceneMedia, renderSceneTexture, SCENE_MEDIA_VERSION } from "./scene-media.js";
import { cleanText, el } from "./util.js";
import { permissionForRoot, saveWallpaperIndex } from "./db.js";
import { t, getLocale } from "./i18n.js";

const VIDEO_EXT = new Set(["mp4", "webm", "ogg", "ogv", "m4v", "mov"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"]);
const PREVIEW_FALLBACKS = ["preview.gif", "preview.jpg", "preview.jpeg", "preview.png", "preview.webp"];
const SUPPORTED_PROJECT_TYPES = new Set(["video", "scene", "web", "image"]);
const MAX_PROJECTS = 500;
const MAX_DIRECTORIES = 2000;
const MIN_IMAGE_LONG_EDGE = 640;
const MIN_IMAGE_SHORT_EDGE = 360;
const DIMENSION_TIMEOUT_MS = 3000;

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

function imageDimensionsFromHeader(file) {
  const url = URL.createObjectURL(file);
  return new Promise(resolve => {
    const image = new Image();
    const timer = setTimeout(() => resolve(null), DIMENSION_TIMEOUT_MS);
    const finish = result => {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(result);
    };
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0
      ? { width: image.naturalWidth, height: image.naturalHeight }
      : null);
    image.onerror = () => finish(null);
    image.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

async function imageDimensions(file) {
  // Prefer decoding metadata without a full raster decode. Some extension pages expose
  // createImageBitmap for PNG/JPEG but not every image format supported by <img>.
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const dimensions = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      return dimensions;
    } catch {
      return imageDimensionsFromHeader(file);
    }
  }
  return imageDimensionsFromHeader(file);
}

async function isUsableWallpaperImage(handle) {
  try {
    const file = await handle.getFile();
    const dimensions = await imageDimensions(file);
    // If metadata cannot be decoded, do not silently discard a valid browser-supported format.
    if (!dimensions) return true;
    const longEdge = Math.max(dimensions.width, dimensions.height);
    const shortEdge = Math.min(dimensions.width, dimensions.height);
    return longEdge >= MIN_IMAGE_LONG_EDGE && shortEdge >= MIN_IMAGE_SHORT_EDGE;
  } catch {
    return false;
  }
}

async function filterUsableImages(images) {
  const usable = [];
  for (const image of images) {
    if (await isUsableWallpaperImage(image.handle)) usable.push(image);
  }
  return usable;
}

async function findWebBackground(dir, project) {
  const state = { files: [], count: 0 };
  await walkFiles(dir, [], state);
  const candidates = await filterUsableImages(
    state.files.filter((file) => !isCoverPath(file.path, project.preview))
  );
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

async function findProjectImage(dir, project) {
  const state = { files: [], count: 0 };
  await walkFiles(dir, [], state);
  return (await filterUsableImages(
    state.files.filter((file) => !isCoverPath(file.path, project.preview))
  )).sort((a, b) => b.size - a.size)[0] || null;
}

async function findDirectImages(dir) {
  const images = [];
  let entries;
  try { entries = dir.entries(); }
  catch { return images; }
  for await (const [name, handle] of entries) {
    if (!name || name.startsWith(".") || handle.kind !== "file") continue;
    if (!IMAGE_EXT.has(extOf(name)) || isCoverPath(name, "")) continue;
    try {
      const file = await handle.getFile();
      images.push({ path: name, handle, size: file.size });
    } catch { /* 跳过不可读文件 */ }
  }
  return (await filterUsableImages(images)).sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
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
  // Application wallpapers are intentionally unsupported. Scene support follows 1.1.0.
  if (!SUPPORTED_PROJECT_TYPES.has(type)) return null;

  const mainPath = typeof project.file === "string" ? project.file : "";
  let fileHandle = null;
  if (mainPath && !isCoverPath(mainPath, project.preview)) {
    try { fileHandle = await getFileByPath(dir, mainPath); }
    catch { fileHandle = null; }
  }
  const mainExt = extOf(mainPath || fileHandle?.name);

  let kind = "none";
  if (type === "video" && fileHandle && VIDEO_EXT.has(mainExt)) kind = "video";
  // Match Wallpaper Engine 1.1.x behavior: classify by the actual main-file extension,
  // but do not accept low-resolution UI assets as an Image wallpaper.
  else if (type === "image" && fileHandle && IMAGE_EXT.has(mainExt)
    && await isUsableWallpaperImage(fileHandle)) kind = "image";


  let sceneMedia = null;
  if (type === "scene") {
    try {
      const pkg = await dir.getFileHandle("scene.pkg");
      const file = await pkg.getFile();
      const cached = previous?.sceneMedia;
      const media = cached
        && cached.version === SCENE_MEDIA_VERSION
        && cached.size === file.size
        && cached.modified === file.lastModified
        ? cached : await readSceneMedia(file);
      if (media) {
        kind = media.kind;
        sceneMedia = media;
        fileHandle = pkg;
      }
    } catch { /* 无可提取的场景媒体 */ }
  }

  let selectedImagePath = "";
  if (type === "image" && kind === "image") selectedImagePath = mainPath;
  if (type === "image" && kind === "none") {
    const fallback = await findProjectImage(dir, project);
    if (fallback) {
      fileHandle = fallback.handle;
      selectedImagePath = fallback.path;
      kind = "image";
    }
  }

  if (type === "web") {
    for (const path of ["images/bg.png", "images/background.jpg", "background.jpg", "background.png"]) {
      if (isCoverPath(path, project.preview)) continue;
      try {
        const candidate = await getFileByPath(dir, path);
        if (!candidate || !(await isUsableWallpaperImage(candidate))) continue;
        fileHandle = candidate;
        kind = "image";
        selectedImagePath = path;
        break;
      } catch { /* 尝试下一个本地背景文件 */ }
    }
    if (kind === "none") {
      const fallback = await findWebBackground(dir, project);
      if (fallback) {
        fileHandle = fallback.handle;
        kind = "image";
        selectedImagePath = fallback.path;
      }
    }
  }

  if (kind === "none") return null;
  const previewHandle = await findPreview(dir, project); // 仅供壁纸库列表缩略图使用。
  const projectTitle = cleanText(project.title, 120) || relativeDir.at(-1) || t("wallpaper.untitled");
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
    filePath: selectedImagePath || mainPath,
    previewPath: previewHandle?.name || "",
    previewExt: extOf(previewHandle?.name),
    mainExt,
    ...(sceneMedia ? { sceneMedia } : {}),
    fileHandle,
    previewHandle,
    hasVisual: kind !== "none"
  };
}

function standaloneImageProjects(images, relativeDir, root) {
  return images.map((image) => {
    const filename = image.path;
    const title = cleanText(filename.replace(/\.[^.]+$/, ""), 120) || t("wallpaper.untitledImage");
    const projectKey = [...relativeDir, filename].join("/");
    return {
      id: `${root.id}:${projectKey}`,
      rootId: root.id,
      rootName: root.name,
      projectKey,
      title,
      type: "image",
      kind: "image",
      description: "",
      tags: [],
      contentRating: "",
      filePath: filename,
      previewPath: filename,
      previewExt: extOf(filename),
      mainExt: extOf(filename),
      fileHandle: image.handle,
      previewHandle: image.handle,
      hasVisual: true
    };
  });
}

async function walkDirectory(dir, relativeDir, root, depth, state) {
  if (state.dirs >= MAX_DIRECTORIES || state.projects.length >= MAX_PROJECTS || state.aborted) return;
  state.dirs += 1;

  // 如果当前目录本身就是一个壁纸项目，读取它，不再向下搜索。
  let projectHandle = null;
  try {
    projectHandle = await dir.getFileHandle("project.json");
  } catch (error) {
    if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
      state.aborted = true;
      throw new WallpaperAccessError(t("error.folderPermission"));
    }
  }
  if (projectHandle) {
    const projectFile = await projectHandle.getFile();
    const previous = state.previous.get(relativeDir.join("/") || ".");
    const parsed = await parseProject(dir, projectFile, relativeDir, root, previous);
    if (parsed) state.projects.push(parsed);
    return;
  }

  // 普通图片文件夹没有 project.json。只收录目录直属图片；一旦找到图片，
  // 就把当前目录视为壁纸集合，避免把子目录素材误当成壁纸。
  const directImages = await findDirectImages(dir);
  if (directImages.length) {
    state.projects.push(...standaloneImageProjects(directImages, relativeDir, root));
    return;
  }

  if (depth >= 6) return;

  let entries;
  try { entries = dir.entries(); }
  catch { return; }

  for await (const [name, handle] of entries) {
    if (state.dirs >= MAX_DIRECTORIES || state.projects.length >= MAX_PROJECTS) break;
    if (!name || name.startsWith(".") || name.startsWith("__")) continue;
    if (handle.kind !== "directory") continue;
    if (["shaders", "node_modules", "bin", "dist"].includes(name.toLowerCase())) continue;
    try {
      await walkDirectory(handle, [...relativeDir, name], root, depth + 1, state);
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        state.aborted = true;
        throw new WallpaperAccessError(t("error.folderPermission"));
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
  const previous = root.indexVersion === 7 && Array.isArray(root.projects) ? root.projects : null;
  if (useCache && previous) {
    return { rootId: root.id, name: root.name, status: previous.length ? "ok" : "empty", error: null, projects: previous };
  }
  const state = {
    dirs: 0, projects: [], aborted: false,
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
      error: error?.message || t("error.sourceRead"),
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
  deduped.sort((a, b) => a.title.localeCompare(b.title, getLocale()));
  return { projects: deduped, states };
}

async function sceneWallpaperBlob(project) {
  const file = await project.fileHandle.getFile();
  let media = project.sceneMedia;
  if (!media) return null;
  if (media.version !== SCENE_MEDIA_VERSION || media.size !== file.size || media.modified !== file.lastModified) {
    const refreshed = await readSceneMedia(file);
    if (!refreshed) throw new Error(t("error.wallpaperChanged"));
    media = refreshed;
  }
  // Scene 必须显示合成后的场景画面，而不是 scene.pkg 内的原始纹理切片，更不能以
  // 项目预览图冒充壁纸。尺寸上限只用于控制内存占用，输出仍保持场景画布比例。
  const rendered = await renderSceneTexture(file, media, {
    maxWidth: Math.max(1280, window.screen?.width || 0),
    maxHeight: Math.max(720, window.screen?.height || 0)
  });
  return rendered.blob;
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
      throw new WallpaperAccessError(t("error.previewPermission"));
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
        throw new WallpaperAccessError(t("error.videoPermission"));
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
        throw new WallpaperAccessError(t("error.imagePermission"));
      }
    }
  }

  cleanup();

  // 只有视频编码无法解码时才允许用项目预览图兜底。普通图片、Scene 原图和
  // 预览对话框不能拿封面凑数，否则会掩盖原壁纸读取或合成失败。
  if (allowPreviewFallback && canVideo && project.previewHandle) {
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
          return { node: image, video: null, cleanup, kind: "image", previewFallback: true };
        }
      }
    } catch (error) {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
        throw new WallpaperAccessError(t("error.previewPermission"));
      }
    }
  }

  cleanup();
  return fallbackNode(project, t("wallpaper.loadFailed"));
}

function cleanupVideoSafe(video) {
  try { video.pause(); } catch { /* ignore */ }
  video.removeAttribute("src");
  try { video.load(); } catch { /* ignore */ }
}

export function describeWallpaper(project) {
  if (!project) return "";
  if (project.type === "video" && project.kind === "video") return t("wallpaper.describeVideo");
  if (project.type === "scene") return project.kind === "video" ? t("wallpaper.describeSceneVideo") : t("wallpaper.describeSceneImage");
  if (project.type === "web") return t("wallpaper.describeWeb");
  return t("wallpaper.describeImage");
}

export function wallpaperSearchHints() {
  return {
    workshop: "…\\SteamLibrary\\steamapps\\workshop\\content\\431960",
    local: "…\\steamapps\\common\\Wallpaper Engine\\projects\\myprojects"
  };
}
