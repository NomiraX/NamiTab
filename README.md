# NamiTab

English · [简体中文](README.zh-CN.md)

NamiTab is a local-first Chrome and Edge new-tab extension that brings local Wallpaper Engine media, pinned websites, and search together on one page. The extension is named **Nami** and offers Simplified Chinese and English interfaces. It follows the browser language unless you pick one in the settings.

> **Version 1.3:** Adds an English interface, a full local backup (shortcuts, categories, settings, and Dock pins), custom search engines, a third-party icon switch, and glass-style dialogs. Categories now live in the signed vault and 2×2 shortcut sizes are preserved. Wallpaper reading is unchanged from 1.2.1.

## Features

- **Video wallpapers** — plays MP4, WebM, OGG, OGV, M4V, and MOV when the browser supports the codec. The project preview is used when video decoding fails.
- **Image wallpapers** — displays PNG, JPEG, GIF, WebP, AVIF, and BMP files from Image projects or ordinary image folders. Normal images are not filtered merely for being static. To remove UI icons, atlas fragments, and thumbnails, supported images must have a long edge of at least **640 px** and a short edge of at least **360 px**.
- **Web wallpapers** — uses a local background image shipped with the project. Web scripts, remote assets, and live DOM animation are not executed.
- **Read-only local scanning** — reads approved Wallpaper Engine Workshop or local-project directories without uploading wallpaper files.
- **Stable local index** — stores folder handles and a versioned wallpaper index in IndexedDB. Index version 7, introduced in 1.2.1, is unchanged in 1.3, so existing installations keep their cached index.
- **Wallpaper modes** — keep one wallpaper, change on each new tab, or rotate on a timer. Fit, brightness, blur, tint, and video mute are configurable.
- **Shortcut vault** — shortcuts, categories, and settings stay locally in browser storage and use an HMAC-SHA256 integrity check. Vaults written before categories and sizes existed still verify.
- **Bilingual interface** — Simplified Chinese and English. The interface follows the browser language and can be switched in 设置 → 主页外观 → 界面语言.
- **Full backup** — export shortcuts, categories, settings, and Dock pins as one JSON file, and import it back after a confirmation step. Wallpaper source folders are not exported.
- **Custom search engines** — add up to eight engines and use `%s` in the URL as the keyword placeholder.
- **Icon privacy** — shortcut icons are requested from the site itself. Third-party icon services (Iconify, Simple Icons, Google, DuckDuckGo) receive only the domain and can be turned off in the settings.
- **Glass dialogs** — settings, the wallpaper library, and every other dialog share one translucent blurred panel.
- **Dock for regular pages** — a slim top handle reveals your pinned shortcuts on permitted websites.

## Supported wallpaper sources

| Source | Version 1.3 behavior |
| --- | --- |
| `video` project | Reads and plays the declared main video file; falls back to the project preview when needed. |
| `image` project | Reads the declared image file when it meets the resolution rule. If it is missing or too small, selects the largest non-preview image in the project that meets the rule. |
| `web` project | Reads a local background image. Common background paths are checked first, followed by a local scan for a suitable image. |
| Plain image folder | A directory without `project.json` can contribute its directly contained, non-preview images that meet the resolution rule. Each accepted image appears as a separate wallpaper. |
| `scene` | Uses the 1.1.0 Scene reader plus a local compositor. Visible Scene layers are composed at the Scene canvas aspect ratio. If no layers can be composed, a representative texture from `scene.pkg` is used as a real fallback. Scene scripts, particles, and animation are not executed. |
| `application` | **Not read.** The entire project is skipped during scanning. |

Preview, thumbnail, and cover files are only used for library-card thumbnails. They are never used as preview-dialog content or promoted to standalone wallpapers.

## Install

### Load an unpacked build

1. Keep this repository folder in a permanent location.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select this folder. It must contain `manifest.json` directly.
5. Open a new tab. Move the pointer to the left edge and open the settings dialog (**设置** in Chinese, **Settings** in English) to configure local wallpapers.

Chrome 120 or newer is required.

If Chrome displays a footer with “Nami” and “Customize Chrome,” right-click the empty footer area and choose **Hide footer on New Tab page**.

### Update an existing installation

Replace the files in the loaded extension folder, then click **Reload** on the Nami card in `chrome://extensions` or `edge://extensions`. New-tab pages must be reloaded before the new version takes effect.

## Use local wallpapers

1. Open **设置 → 本地壁纸 → 添加文件夹**.
2. Choose either:
   - the Wallpaper Engine Workshop folder, usually `steamapps/workshop/content/431960`;
   - the local projects folder, usually `steamapps/common/Wallpaper Engine/projects/myprojects`;
   - or any folder containing the images you want to use.
3. Grant read access when the browser asks.
4. Open the wallpaper library and select a Video, Scene, Image, or Web wallpaper.

After adding wallpapers or changing `project.json`, use **刷新** or **重新扫描**. Application projects intentionally do not appear in the library.

## Wallpaper behavior and limitations

- Video codec support depends on Chrome or Edge. Only when the main video cannot be decoded may NamiTab show the project preview as the main-page fallback.
- Image and Web wallpapers are displayed as static images. GIF animation is played according to browser image support.
- Web scripts, Canvas animation, remote assets, and CSS-driven live scenes do not run inside the extension.
- Scene rendering composes visible layers from `scene.pkg` at the original Scene canvas aspect ratio. If composition is unavailable, a representative Scene texture is used; `preview.*` is never substituted for the wallpaper. Interactive effects and animation are not executed.
- NamiTab does not launch Application projects.
- Wallpaper files are read only after the user grants access through the browser file-system picker.
- Folder handles and the wallpaper index remain local in IndexedDB.
- NamiTab has no remote host permissions and does not upload wallpaper content.

## Shortcuts and Dock

- Create and reorder shortcuts and categories. Categories are stored in the signed vault with the shortcuts and are exported with them.
- Right-click a shortcut to pin it to the Dock.
- Hover the handle at the top of a permitted webpage to reveal the Dock.
- Right-click a Dock icon to remove it or open the site in a private window.
- Choose local icon cache mode if you do not want live website icon requests, or turn off third-party icon services so only the site itself is asked.

## Development

Run the syntax checks and the unit tests:

```powershell
npm run check
npm test
```

The extension uses plain JavaScript, HTML, and CSS and requires no build step. Load the repository root as an unpacked extension. Browser-level wallpaper scanning test pages are kept in `docs/`, which is not tracked in the repository.

## Troubleshooting

### A wallpaper is missing

1. Confirm that the source folder is authorized and its status is not **需要重新授权**.
2. For a Wallpaper Engine project, confirm that its type is `video`, `image`, `scene`, or `web`; `application` is intentionally skipped.
3. For an Image project, make sure the declared file exists or the folder contains a non-preview image of at least 640×360 pixels (long edge × short edge).
4. For a plain image folder, make sure the image is directly inside that folder, is not named like a preview, thumbnail, or cover, and meets the 640×360 minimum.
5. Click **刷新** or **重新扫描**.
6. For Video wallpapers, confirm that the browser supports the codec.

### The Dock does not appear

Allow NamiTab access to the current website, then reload the page. Fullscreen playback intentionally hides the Dock.

## Acknowledgements

Icon and third-party acknowledgements are in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
