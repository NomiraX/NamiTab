# NamiTab

English · [简体中文](README.zh-CN.md)

NamiTab is a local-first new tab for desktop Chrome and Edge. It brings your Wallpaper Engine collection, pinned websites, and search together on one page. A slim handle at the top of ordinary webpages opens a Dock containing only the shortcuts you choose to pin. The extension appears as **Nami** in the browser and uses a Simplified Chinese interface.

## Highlights

- **Wallpaper Engine-aware scanning** — reads Workshop folders and local project folders without uploading files anywhere.
- **Real texture decoding** — supports JPEG, PNG, GIF, DXT1, DXT3, DXT5, RGBA, R8, RG88, and LZ4-compressed mipmaps inside `scene.pkg`.
- **Static scene compositing** — visible Scene layers are rendered with their position, parent transforms, scale, rotation, opacity, and tint instead of showing only a cover image.
- **Compatible video playback** — MP4, WebM, OGG, OGV, M4V, and MOV are played when the browser supports their codecs.
- **Web wallpaper fallback** — projects with a usable local background image remain visible even when their live webpage cannot be executed in the extension.
- **No arbitrary scan limits** — there is no 500-project, 2000-directory, or shallow-depth cutoff.
- **Local shortcut vault** — shortcuts are stored only in the browser and protected by an HMAC-SHA256 integrity check.

## Install

### From a release

1. Download the latest **NamiTab** archive from [Releases](https://github.com/NomiraX/NamiTab/releases).
2. Extract it to a folder you intend to keep. The folder must contain `manifest.json` directly.
3. In desktop Chrome or Edge 120+, open `chrome://extensions` or `edge://extensions`.
4. Enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
5. Open a new tab. Move the pointer to the left edge to reveal the sidebar and open **设置**.

If Chrome shows a footer containing “Nami” and “Customize Chrome,” right-click the empty part of the footer and select **Hide footer on New Tab page**. See the [Chrome help page](https://support.google.com/chrome/answer/11032183).

### From source

Clone the repository and load the repository root directly:

```powershell
git clone https://github.com/NomiraX/NamiTab.git
cd NamiTab
```

The runtime is plain JavaScript, HTML, and CSS. No build step is required.

## Use local wallpapers

Open **设置 → 本地壁纸 → 添加文件夹** and choose either:

- the Wallpaper Engine Workshop folder, usually `steamapps/workshop/content/431960`;
- a local projects folder, usually `steamapps/common/Wallpaper Engine/projects/myprojects`.

Grant read access when the browser asks. NamiTab stores the folder handle locally and reuses a local index on later visits. After downloading new wallpapers, open the wallpaper library and click **刷新** or **重新扫描**.

### Wallpaper modes

- Fix one wallpaper in the library.
- Rotate automatically each time a new tab opens.
- Rotate on a timer.
- Adjust fit, brightness, blur, tint, and video mute behavior in Settings.

### Format support

| Project type | What NamiTab can display | Notes |
| --- | --- | --- |
| Video | The video file, plus the project preview if the codec is unavailable | Codec support depends on the browser. |
| Scene | Decoded textures composited into a static scene | JPEG, PNG, DXT1/3/5, raw RGBA/R8/RG88, and LZ4 mipmaps are supported. |
| Web | A local background image supplied by the project | Live page scripts and DOM animation are not executed. |
| Application | Kept only when a usable visual asset is found | External applications are not launched. |

A directory is treated as a wallpaper project only when it contains a valid `project.json`. Folders without one, such as launcher files or unrelated application folders, are not wallpaper projects.

### Compatibility boundary

NamiTab does not run Wallpaper Engine itself. Live shaders, particle simulation, audio-reactive effects, cursor scripts, animated scene timelines, and interactive web wallpaper scripts still require Wallpaper Engine. NamiTab renders the best static composition available from the local files so the wallpaper remains present and recognizable in the browser.

## Shortcuts and Dock

- Create shortcuts and categories on the new tab.
- Drag to reorder shortcuts or move them into a category.
- Right-click a shortcut to pin or unpin it.
- Drag a shortcut onto the top handle and drop it in the Dock.
- Hover over the handle on another webpage to open the Dock.
- Drag Dock icons left or right to reorder them.
- Right-click a Dock icon to remove it or open the site in a private window.
- The Dock hides when the pointer leaves and during fullscreen playback.
- Adjust the handle length under **设置 → 搜索与 Dock**.

Website access must be allowed on pages where the Dock should appear. Local file pages have a separate browser permission.

## Local data and privacy

- Wallpaper files are read only after you grant access through the browser file-system picker.
- Folder handles and the wallpaper index stay in IndexedDB on this device.
- Shortcuts and settings stay in local browser storage.
- Shortcut integrity is checked with HMAC-SHA256.
- NamiTab has no remote host permissions and does not upload wallpaper contents.
- Website icon lookup may contact the shortcut site. Choose local icon cache mode to avoid live icon requests.

## Troubleshooting

### A wallpaper is missing

1. Confirm that the wallpaper directory contains `project.json`.
2. Click **刷新** or **重新扫描** in the wallpaper library.
3. Re-authorize the wallpaper folder if the status shows **需要重新授权**.
4. For Scene projects, check that `scene.pkg` exists and is readable.
5. For video projects, confirm that the browser supports the video codec. The preview image is used when decoding fails.

### The live animation or shader is absent

This is expected. Only the static texture composition is rendered in the browser. Launch Wallpaper Engine for shaders, particles, scripts, and audio-reactive behavior.

### The Dock does not appear

Allow NamiTab access to the website in the browser, then reload the page. Fullscreen playback intentionally hides the Dock.

## Development

Run the JavaScript syntax checks:

```powershell
npm run check
```

The check includes `js/we-texture.js` and `js/scene-media.js`, which contain the TEX decoder and Scene compositor. Load the repository root as an unpacked extension while developing.

## Acknowledgements

Icon and third-party acknowledgements are in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).