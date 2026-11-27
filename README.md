# AudioBox 音匣

![AudioBox 图标](docs/images/icon.png)

AudioBox 在本机从 MP4 提取第一条音轨，可保存为 MP3、PCM WAV 或 AAC M4A。Windows 版和网页版共用深色界面，视频、音频及文件名都留在设备上。

[English](README_EN.md) · [下载 Windows 版](https://github.com/chen73-maker/AudioBox/releases/latest) · [提交问题与建议](https://github.com/chen73-maker/AudioBox/issues) · [赞助开发者](SPONSOR.md)

![AudioBox Windows 实际运行截图，右上角开源菜单已展开](docs/images/audiobox-windows.png)

## 使用 Windows 版

1. 下载便携版 ZIP，解压后双击 `AudioBox.exe`。需要 Windows 10/11 x64 和 Microsoft Edge WebView2 Runtime。
2. 将一个 MP4 拖入窗口，或点击选择文件。选择 MP3、WAV 或 M4A，点击「开始转换」。
3. 转换完成后选择保存目录，点击「保存音频」。成功后可以直接打开输出文件夹。

如系统尚未安装 WebView2，使用同一发行版本的 `AudioBox-Setup-x64.exe`，其中包含 WebView2 离线安装组件。两种发行包均内置转换引擎，可离线转换。

右上角的「GitHub · 开源项目」在系统默认浏览器打开源码、赞助说明、问题反馈及最新下载。

## 从源码构建

准备 Node.js 22.13+ 和 pnpm 11.25.0。Windows 版还需 PowerShell 7.2+、Rust 1.96.0 及 MSVC C++ x64 工具和 Windows SDK。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm dev
pnpm build:web
```

`pnpm dev` 启动本地网页，`pnpm build:web` 生成 `web/dist/`。通过 HTTP 或 HTTPS 提供静态目录。网页首次转换从站点加载 FFmpeg.wasm，视频上限为 512 MiB，预计超过 384 MiB 的 WAV 会给出提示。

```powershell
pwsh -File scripts/Build.ps1 -Channel windows -BuildId local-win
```

在 Windows x64 的 VS 开发者终端运行。生成 `builds/temporary/local-win/AudioBox.exe` 和 `AudioBox-Setup-x64.exe`，并运行桌面验收。构建脚本校验 FFmpeg、LAME、编译工具的 SHA-256，再编译转换引擎。Tauri 首次打包会取得 NSIS 与 Microsoft WebView2 组件。桌面验收需要交互式 Windows 桌面，且会保留现有安装。

## 技术架构与协议

- `shared/` 包含 React + TypeScript 界面和开源入口。Vite 构建网页及桌面界面。
- `web/` 在浏览器 Worker 中调用 FFmpeg.wasm，转换完成后直接下载。
- `desktop/` 通过 Tauri 2 调用单独运行的 Windows FFmpeg，验证生成的音频后再保存。
- AudioBox 源码使用 [MIT 许可证](LICENSE)。FFmpeg、LAME、WebView2 等组件各自使用其原有许可证，详见 [第三方声明](THIRD_PARTY_NOTICES.md)。Windows 对应源码与发行包一起提供。

更新记录见 [CHANGELOG.md](CHANGELOG.md)。开发与报告问题的方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。自愿赞助的资金用途见 [SPONSOR.md](SPONSOR.md)。
