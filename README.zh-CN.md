# NamiTab

[English](README.md) · 简体中文

NamiTab 是一个本地优先的 Chrome 与 Edge 新标签页扩展，把 Wallpaper Engine 壁纸库、固定网站和搜索整合在同一页。普通网页顶部的细横条可以唤出 Dock，只显示你亲手固定的快捷方式。安装后扩展显示名称为 **Nami**，界面语言为简体中文。

## 功能亮点

- **识别 Wallpaper Engine 项目结构**：支持创意工坊目录和本地项目目录，壁纸内容不会上传。
- **真实纹理解码**：支持 `scene.pkg` 内的 JPEG、PNG、GIF、DXT1、DXT3、DXT5、RGBA、R8、RG88，以及 LZ4 压缩 mipmap。
- **静态场景合成**：按可见图层的位置、父子变换、缩放、旋转、透明度和颜色绘制画面，而不是只显示封面。
- **兼容视频播放**：浏览器支持对应编码时，可直接播放 MP4、WebM、OGG、OGV、M4V 和 MOV。
- **网页壁纸静态回退**：网页脚本无法在扩展中运行，但项目带有可用本地背景图时仍会保留并显示。
- **不再设置任意扫描上限**：移除了 500 个项目、2000 个目录和浅层目录截断。
- **本机快捷方式保险库**：快捷方式只保存在浏览器本地，并使用 HMAC-SHA256 校验完整性。

## 安装

### 使用发布包

1. 到 [Releases](https://github.com/NomiraX/NamiTab/releases) 下载最新的 **NamiTab** 压缩包。
2. 解压到一个长期保留的文件夹，打开后应直接看到 `manifest.json`。
3. 使用桌面版 Chrome 或 Edge 120 及以上版本，打开 `chrome://extensions` 或 `edge://extensions`。
4. 开启「开发者模式」，点击「加载已解压的扩展程序」，选择解压后的文件夹。
5. 新开一个标签页，将鼠标移到页面左边缘，侧栏会浮出，点击「设置」。

如果 Chrome 底部出现写有「Nami」和「自定义 Chrome」的白条，右键白条空白处，选择「隐藏新标签页页脚」即可。详见 [Chrome 官方说明](https://support.google.com/chrome/answer/11032183)。

### 从源码加载

```powershell
git clone https://github.com/NomiraX/NamiTab.git
cd NamiTab
```

项目使用原生 JavaScript、HTML 和 CSS，无需构建。将仓库根目录作为解压扩展加载即可。

## 使用本地壁纸

打开「设置 → 本地壁纸 → 添加文件夹」，选择以下任一目录：

- Wallpaper Engine 创意工坊目录，通常为 `steamapps/workshop/content/431960`；
- 本地项目目录，通常为 `steamapps/common/Wallpaper Engine/projects/myprojects`。

按浏览器提示授予只读访问权限。NamiTab 会在本机保存文件夹句柄和壁纸索引，之后打开新标签页会复用索引。下载新壁纸后，进入壁纸库点击「刷新」或「重新扫描」。

### 壁纸模式

- 固定一张壁纸。
- 每次打开新标签页时自动切换。
- 按设定时间自动轮换。
- 在设置中调整铺满方式、亮度、虚化、颜色滤镜和视频静音。

### 格式支持

| 项目类型 | 可以显示的内容 | 说明 |
| --- | --- | --- |
| Video | 视频文件；编码不支持时回退到项目预览 | 视频编码能力取决于浏览器。 |
| Scene | 解码纹理后合成的静态场景 | 支持 JPEG、PNG、DXT1/3/5、RGBA/R8/RG88 和 LZ4 mipmap。 |
| Web | 项目提供的本地背景图 | 不执行网页脚本和动态 DOM 动画。 |
| Application | 找到可用视觉素材时保留 | 不会启动外部应用程序。 |

只有包含有效 `project.json` 的目录才会被当作壁纸项目。没有 `project.json` 的启动器目录或普通应用目录不属于 Wallpaper Engine 壁纸项目。

### 兼容性边界

NamiTab 不会运行 Wallpaper Engine 引擎。实时 Shader、粒子模拟、音频响应、鼠标脚本、场景动画时间线和交互式网页壁纸脚本仍需由 Wallpaper Engine 运行。NamiTab 会读取本地文件并绘制可用的最佳静态画面，让壁纸在浏览器中仍然保留且可辨认。

## 快捷方式与 Dock

- 在新标签页创建快捷方式和分类。
- 拖动可调整快捷方式顺序，也可把快捷方式移入分类。
- 右键快捷方式可固定到 Dock，或从 Dock 移除。
- 把快捷方式拖到顶部横条上，等 Dock 展开后松手即可固定。
- 在其他网页靠近横条即可唤出 Dock。
- 左右拖动 Dock 图标可排序；右键可移除或在无痕窗口打开。
- 鼠标离开后 Dock 收起，全屏播放时自动隐藏。
- 在「设置 → 搜索与 Dock」中调节横条长度。

普通网页需要允许扩展访问该网站，本地文件页面还需要单独开启文件网址访问权限。

## 本地数据与隐私

- 只有在你通过浏览器文件选择器授权后，NamiTab 才会读取壁纸文件。
- 文件夹句柄和壁纸索引保存在本机 IndexedDB 中。
- 快捷方式和设置保存在浏览器本机存储中。
- 快捷方式使用 HMAC-SHA256 校验完整性。
- NamiTab 没有远程主机权限，不会上传壁纸内容。
- 获取网站图标时可能访问快捷方式对应的网站；可选择仅使用本地图标缓存。

## 常见问题

### 有壁纸没有被识别

1. 确认壁纸目录包含 `project.json`。
2. 在壁纸库点击「刷新」或「重新扫描」。
3. 如果状态显示「需要重新授权」，请重新授权壁纸目录。
4. Scene 项目需要存在可读取的 `scene.pkg`。
5. Video 项目需要浏览器支持对应视频编码；解码失败时会使用项目预览图。

### 看不到粒子、Shader 或实时动画

这是预期行为。浏览器扩展只合成静态纹理画面。Shader、粒子、脚本和音频响应请使用 Wallpaper Engine 运行。

### Dock 没有出现

在浏览器中允许 NamiTab 访问当前网站，然后刷新页面。全屏播放时 Dock 会主动隐藏。

## 开发

运行 JavaScript 语法检查：

```powershell
npm run check
```

检查包含 `js/we-texture.js` 和 `js/scene-media.js`：前者负责 TEX 解码，后者负责场景层解析和合成。开发时直接把仓库根目录作为解压扩展加载。

## 致谢

图标及第三方组件署名见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。