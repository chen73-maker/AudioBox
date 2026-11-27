# AudioBox

![AudioBox icon](docs/images/icon.png)

AudioBox is a free, lightweight and open-source MP4 audio extractor for Windows and the web. It takes the first audio stream and saves it as MP3, PCM WAV or AAC M4A. Conversion runs on your device.

[简体中文](README.md) · [Download for Windows](https://github.com/chen73-maker/AudioBox/releases/latest) · [Report an issue](https://github.com/chen73-maker/AudioBox/issues) · [Sponsor the project](SPONSOR.md)

![AudioBox running on Windows with the GitHub menu expanded](docs/images/audiobox-windows.png)

## Use AudioBox

1. Download the portable ZIP, extract it and run `AudioBox.exe`.
2. Drop one MP4 onto the window or pick it from the file dialog. Choose MP3, WAV or M4A and start conversion.
3. Pick an output folder and save the audio. After saving you can open the output folder from AudioBox.

The portable app requires Windows 10/11 x64 with Microsoft Edge WebView2 Runtime. The optional installer contains the offline WebView2 installer. Both packages include the FFmpeg engine and support offline audio conversion.

## Build from source

Install Node.js 22.13+ and pnpm 11.25.0. Windows also requires PowerShell 7.2+, Rust 1.96.0, the MSVC x64 C++ tools and the Windows SDK.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm dev
pnpm build:web
```

Vite writes the static site to `web/dist/`. Serve it over HTTP or HTTPS. The site loads FFmpeg.wasm in a Web Worker. The web app accepts up to 512 MiB of input and limits estimated WAV output to 384 MiB.

```powershell
pwsh -File scripts/Build.ps1 -Channel windows -BuildId local-win
```

Run in a Windows x64 VS developer terminal. The build puts the EXE and installer in `builds/temporary/local-win/`. The first build verifies and compiles FFmpeg and LAME and downloads the Tauri bundling components. Desktop acceptance needs an interactive desktop and preserves existing installations.

## Architecture and license

- `shared/` contains the React and TypeScript UI and project links. Vite builds the front end.
- `web/` runs conversion in the browser using FFmpeg.wasm.
- `desktop/` runs a separate FFmpeg executable through Tauri 2. AudioBox decodes the result to verify it before saving.
- AudioBox source code uses the [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for FFmpeg, LAME, WebView2 and other dependencies. Each Windows release includes an adjacent corresponding-source download.

See the [changelog](CHANGELOG.md), [contribution guide](CONTRIBUTING.md) and [sponsorship page](SPONSOR.md).
