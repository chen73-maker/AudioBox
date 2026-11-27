import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { verifyProjectMenu } from "./project-menu.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const site = resolve(process.argv[2] ?? "web/dist");
const evidence = resolve(process.argv[3] ?? "builds/web-test");
const media = resolve(evidence, "media");
const inputName = "中文 样片 & [音轨].MP4";
const silentName = "没有音轨.mp4";

const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".ico": "image/x-icon", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".m4a": "audio/mp4",
};

await mkdir(media, { recursive: true });
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const mounts = [
      ["/fixture/worker/", resolve(root, "node_modules/@ffmpeg/ffmpeg/dist/esm")],
      ["/fixture/core/", resolve(root, "node_modules/@ffmpeg/core/dist/esm")],
      ["/media/", media],
      ["/audiobox/", site],
    ];
    const [prefix, folder] = mounts.find(([prefix]) => path.startsWith(prefix)) ?? [];
    const filename = folder && resolve(folder, path.slice(prefix.length) || "index.html");
    if (!filename || isAbsolute(relative(folder, filename)) || relative(folder, filename).startsWith("..")) {
      response.writeHead(404).end();
      return;
    }
    const metadata = await stat(filename);
    if (!metadata.isFile()) throw new Error("Expected a file");
    response.writeHead(200, { "Content-Type": mime[extname(filename)] ?? "application/octet-stream", "Content-Length": metadata.size });
    createReadStream(filename).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.AUDIOBOX_TEST_BROWSER || "chrome",
    args: ["--no-proxy-server", "--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1120, height: 800 } });
  page.on("pageerror", (error) => console.error("Browser error", error.message));
  await page.goto(`${origin}/audiobox/`);
  const fixtures = await page.evaluate(async () => {
    const { FFmpeg } = await import("/fixture/worker/index.js");
    const ffmpeg = new FFmpeg();
    ffmpeg.on("log", ({ message }) => { window.lastFixtureLog = message; });
    try {
      await ffmpeg.load({
        coreURL: new URL("/fixture/core/ffmpeg-core.js", location.href).href,
        wasmURL: new URL("/fixture/core/ffmpeg-core.wasm", location.href).href,
      });
      const video = ["-f", "lavfi", "-i", "testsrc2=size=160x96:rate=12:duration=2"];
      const audio = ["-f", "lavfi", "-i", "sine=frequency=523:sample_rate=44100:duration=2"];
      const encoding = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
      if (await ffmpeg.exec([...video, ...audio, ...encoding, "-c:a", "aac", "-movflags", "+faststart", "/tone.mp4"]) !== 0) {
        throw new Error(window.lastFixtureLog || "Could not generate MP4 fixture");
      }
      if (await ffmpeg.exec([...video, ...encoding, "-an", "/silent.mp4"]) !== 0) {
        throw new Error(window.lastFixtureLog || "Could not generate silent fixture");
      }
      return {
        audio: Array.from(await ffmpeg.readFile("/tone.mp4")),
        silent: Array.from(await ffmpeg.readFile("/silent.mp4")),
      };
    } finally {
      ffmpeg.terminate();
    }
  });
  await writeFile(resolve(media, inputName), Buffer.from(fixtures.audio));
  await writeFile(resolve(media, silentName), Buffer.from(fixtures.silent));

  await page.reload();
  await page.getByRole("heading", { name: "AudioBox 音匣" }).waitFor();
  await page.screenshot({ path: resolve(evidence, "web-home.png"), animations: "disabled" });
  await verifyProjectMenu(page, "web", resolve(evidence, "web-project-menu.png"));
  assert.equal(await page.getByRole("radio", { name: "MP3" }).isChecked(), true);
  assert.equal(await page.getByRole("button", { name: "开始转换" }).isDisabled(), true);
  const requests = [];
  page.on("request", (request) => requests.push({ method: request.method(), url: request.url() }));
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "拖入 MP4 文件或点击选择" }).click();
  await (await chooserPromise).setFiles(resolve(media, inputName));
  const names = [];

  for (const format of ["mp3", "wav", "m4a"]) {
    await page.getByRole("button", { name: inputName, exact: true }).waitFor();
    await page.locator(".format").getByText(format.toUpperCase(), { exact: true }).click();
    assert.equal(await page.getByRole("radio", { name: format.toUpperCase() }).isChecked(), true);
    await page.getByRole("button", { name: "开始转换" }).click();
    await page.getByRole("button", { name: "下载音频" }).waitFor({ timeout: 35_000 }).catch(async (reason) => {
      throw new Error(`${format}: ${await page.locator(".status").innerText()}\n${reason.message}`);
    });
    assert.equal(await page.getByText("转换完成", { exact: true }).isVisible(), true);
    const downloadWait = page.waitForEvent("download");
    await page.getByRole("button", { name: "下载音频" }).click();
    const download = await downloadWait;
    const name = basename(inputName, ".MP4") + "." + format;
    assert.equal(download.suggestedFilename(), name);
    const file = resolve(media, name);
    await download.saveAs(file);
    assert.ok((await stat(file)).size > 1_000);
    assert.equal(await download.failure(), null);
    names.push(name);
  }
  await page.screenshot({ path: resolve(evidence, "web-done.png"), animations: "disabled" });
  assert.ok(requests.some((request) => request.url.endsWith(".wasm")), "Conversion must load WebAssembly");
  assert.ok(requests.every(({ method, url }) => method === "GET" && url.startsWith(origin + "/audiobox/")),
    "Conversion requested data outside the static site or sent file data");

  const silent = await page.evaluateHandle(({ name, bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(bytes)], name, { type: "video/mp4" }));
    return data;
  }, { name: silentName, bytes: fixtures.silent });
  await page.locator(".dropzone").dispatchEvent("drop", { dataTransfer: silent });
  await silent.dispose();
  await page.getByRole("button", { name: silentName, exact: true }).waitFor();
  await page.getByRole("button", { name: "开始转换" }).click();
  await page.getByText("该视频没有可提取的音频。", { exact: true }).waitFor({ timeout: 35_000 });
  assert.equal(await page.getByRole("button", { name: "下载音频" }).count(), 0);
  console.log("PASS web file chooser, file drop, Chinese filename, three downloads, no-audio error, same-origin static requests");

  await page.locator("input[type=file]").setInputFiles({
    name: "损坏.mp4", mimeType: "video/mp4", buffer: Buffer.from("invalid mp4"),
  });
  await page.getByRole("button", { name: "开始转换" }).click();
  await page.getByText("无法解析 MP4 文件，文件可能已损坏或格式不正确。").waitFor();
  assert.equal(await page.getByRole("button", { name: "下载音频" }).count(), 0);
  console.log("PASS web corrupt MP4 rejected");

  for (const name of names) {
    const playback = await page.evaluate(async (url) => {
      const audio = new Audio(url);
      await audio.play();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Audio did not finish playing")), 6_000);
        audio.addEventListener("ended", () => { clearTimeout(timer); resolve(); }, { once: true });
        audio.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Audio playback error")); }, { once: true });
      });
      return { duration: audio.duration, currentTime: audio.currentTime };
    }, `${origin}/media/${encodeURIComponent(name)}`);
    assert.ok(Math.abs(playback.duration - 2) < 0.15, `Unexpected audio duration for ${name}`);
    assert.ok(playback.currentTime > 1.9, `Playback did not finish for ${name}`);
    console.log(`PASS web playback ${name} ${playback.duration.toFixed(3)} s`);
  }

  await page.setViewportSize({ width: 375, height: 700 });
  await page.reload();
  await page.getByRole("heading", { name: "AudioBox 音匣" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: resolve(evidence, "web-mobile.png"), animations: "disabled" });
  console.log(`PASS web responsive layout and Chromium ${browser.version()}`);
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
