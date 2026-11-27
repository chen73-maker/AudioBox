# 第三方依赖及许可证

本项目的 MIT 许可证覆盖 AudioBox 自有源码。下列依赖及素材沿用各自的原许可证。

| 组件 | 运行位置 | 许可证及来源 |
| --- | --- | --- |
| FFmpeg 9.1 | Windows | LGPL-2.1-or-later。以单独的 `ffmpeg.exe` 运行，使用 [FFmpeg n9.1 源码](https://github.com/FFmpeg/FFmpeg/tree/n9.1)。 |
| LAME 3.100 | Windows FFmpeg | GNU Library General Public License。使用 [LAME 源码](https://lame.sourceforge.io/)。 |
| MinGW-w64 / GCC 运行库 | Windows FFmpeg | MinGW-w64 运行库许可及 GCC Runtime Library Exception。随发行提供相关声明。 |
| React 和 React DOM | Windows、网页 | MIT。见 [React](https://github.com/facebook/react)。 |
| Tauri 2 和 Dialog 插件 | Windows | MIT 或 Apache-2.0。见 [Tauri](https://github.com/tauri-apps/tauri) 和 [Tauri Plugins](https://github.com/tauri-apps/plugins-workspace)。 |
| Microsoft Edge WebView2 Runtime | Windows | Microsoft 的 [WebView2 运行时下载及条款](https://developer.microsoft.com/microsoft-edge/webview2/)。离线运行时由 Microsoft 提供，随 NSIS 安装包分发。 |
| GitHub 图标 | Windows、网页 | [Primer Octicons](https://github.com/primer/octicons/blob/main/LICENSE) 的 `mark-github-16`。保留原许可声明，GitHub 标识归其权利人所有。 |
| `@ffmpeg/core` 0.12.10 / `@ffmpeg/ffmpeg` 0.12.15 | 网页 | 浏览器核心 GPL-2.0-or-later，JS 包装器 MIT。见 [网页版详细声明](web/public/licenses/FFmpeg-Web.txt)。 |

Windows 发行的 `AudioBox-FFmpeg-Windows-Source.zip` 包含该引擎的对应源码、许可证及重建脚本。与程序同页下载。构建参数与源码校验见 [Windows FFmpeg 说明](licenses/FFmpeg-Windows.txt)。

Windows 包内的 `licenses/dependencies/INDEX.txt` 列出其余依赖的锁定版本、许可证和对应源码下载地址，包括适用 [MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/) 的 Rust 依赖。

网页静态构建包含独立的 WebAssembly 转换程序。部署该二进制时应同时保留网页版的许可声明及对应源码获取方式。GitHub 仓库通过依赖锁文件从包管理器获取该组件。
