# NamiTab

[English](README.md) · 简体中文

NamiTab 把本地 Wallpaper Engine 壁纸、网站快捷方式和搜索放在 Chrome 或 Edge 的新标签页中。普通网页顶部的细横条可以唤出 Dock，里面只显示你亲手固定的快捷方式。安装后显示名称为 **Nami**，界面语言为简体中文。

## 安装

1. 到 [v1.0.0 发布页](https://github.com/NomiraX/NamiTab/releases/tag/v1.0.0) 下载 **NamiTab-1.0.0.zip**。
2. 将压缩包解压到一个长期保留的文件夹，打开后应直接看到 `manifest.json`。
3. 使用桌面版 Chrome 或 Edge 120 及以上版本，打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择刚才的文件夹。
4. 新开一个标签页，将鼠标移到页面左边缘，侧栏会浮出，底部有「设置」入口。

如果 Chrome 底部出现写有「Nami」和「自定义 Chrome」的白条，右键白条空白处，选择隐藏新标签页页脚即可。[Chrome 官方说明](https://support.google.com/chrome/answer/11032183)

## 使用本地壁纸

在「设置 → 本地壁纸 → 添加文件夹」选择创意工坊目录（`steamapps/workshop/content/431960`）或本地项目目录（`projects/myprojects`），按提示授权读取。下载新壁纸后，到壁纸库点击「刷新」。

支持固定一张、每次打开新标签页时切换或定时轮换。可以播放兼容的本地视频，也可以从支持的项目中提取背景原图或视频。仅有封面的项目会跳过。完整场景特效和网页壁纸脚本仍需 Wallpaper Engine 运行。

## 快捷方式与 Dock

- 在新标签页创建快捷方式和分类，拖动可调整顺序，也可把快捷方式移入分类。
- 把快捷方式拖到顶部横条上，等 Dock 展开后松手即可固定。在其他网页靠近横条即可唤出 Dock。左右拖动图标可排序，右键可从 Dock 移除或在无痕窗口打开。
- 鼠标离开后 Dock 收起，全屏播放时隐藏。「设置 → 搜索与 Dock」可以调节横条长度。普通网页需要允许扩展访问该网站，本地文件页面另需在浏览器中开启文件网址访问权限。
- 设置页还提供默认搜索引擎、自定义滤镜、壁纸压暗与虚化、快捷方式透明度和 JSON 导入导出。

## 本地数据

快捷方式保存在浏览器本机存储中，使用 HMAC-SHA256 校验完整性。壁纸文件夹的访问句柄保存在本机。获取网站图标时可能会访问对应网站，可选择仅使用本地缓存。

## 开发

将仓库根目录作为解压扩展加载即可。运行代码使用原生 JavaScript、HTML 与 CSS，无需构建。执行 `npm run check` 可运行项目语法检查。图标署名见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。
