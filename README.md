# NamiTab

English · [简体中文](README.zh-CN.md)

NamiTab brings your local Wallpaper Engine collection, website shortcuts and search into a Chrome or Edge new tab. A slim handle at the top of ordinary webpages opens a Dock containing just the shortcuts you pin. The extension appears as **Nami** in the browser and currently uses a Simplified Chinese interface.

## Install

1. Download **NamiTab-1.1.0.zip** from the [v1.1.0 release](https://github.com/NomiraX/NamiTab/releases/tag/v1.1.0).
2. Extract it to a folder you can keep. The folder should contain `manifest.json` directly.
3. In desktop Chrome or Edge (120+), open `chrome://extensions` or `edge://extensions`. Enable **Developer mode**, click **Load unpacked**, and select that folder.
4. Open a new tab. Move the pointer to the left edge to reveal the sidebar and open Settings (**设置**).

Chrome may show a footer with “Nami” and “Customize Chrome.” Right-click an empty part of that footer and choose **Hide footer on New Tab page**. [Chrome Help](https://support.google.com/chrome/answer/11032183)

## Use your wallpapers

In **设置 → 本地壁纸 → 添加文件夹**, choose your Wallpaper Engine Workshop folder (`steamapps/workshop/content/431960`) or your own projects folder (`projects/myprojects`). Grant read access when prompted. New tabs reuse a local index and open the selected media directly. After downloading more wallpapers, open the wallpaper library and click **刷新**.

Choose a fixed wallpaper, switch on each new tab, or rotate on a timer. NamiTab can play compatible local videos and display background images or videos extracted from supported projects. Cover-only projects are skipped. Scene effects and web wallpaper scripts require Wallpaper Engine.

## Shortcuts and Dock

- Create shortcuts and categories on the new tab. Drag to reorder, or move a shortcut into a category.
- Right-click a shortcut to pin or unpin it. You can also drag it onto the top handle, then drop it in the Dock. Hover over the handle to open the Dock on other pages. Drag icons left or right to reorder them. Right-click to remove a pin or open the site in a private window.
- The Dock hides on pointer exit and during fullscreen playback. Set its handle length under **设置 → 搜索与 Dock**. Site access must be allowed on pages where you want it to appear. Local files have a separate browser permission.
- Settings also include search engines, a custom tint, wallpaper brightness and blur, shortcut transparency, and JSON import/export.

## Local data

Shortcuts live in browser-local storage with an HMAC-SHA256 integrity check. Wallpaper folder handles are stored locally. Website icon retrieval may contact the shortcut's site. Choose local icon cache mode to use saved icons.

## Development

Load the repository root as an unpacked extension. The runtime is plain JavaScript, HTML and CSS with no build step. Run `npm run check` for the project's syntax checks. Icon acknowledgements are in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
