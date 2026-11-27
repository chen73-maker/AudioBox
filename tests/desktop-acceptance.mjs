import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { verifyProjectMenu } from "./project-menu.mjs";

const exec = promisify(execFile);
const [exe, fixtures, output, ffmpeg, mode = "portable"] = process.argv.slice(2);
const evidence = resolve(output);
const portable = resolve(evidence, "portable-only");
const saveFolder = resolve(evidence, "保存 测试 # [音频]");
const fileName = "中文 样片 & [音轨] 2026.01.01 - 12.34.56.78.MP4";
const source = resolve(fixtures, fileName);
const silent = resolve(fixtures, "没有音轨.mp4");
await mkdir(evidence, { recursive: true });
let runFrom = resolve(exe);
if (mode === "portable") {
  await mkdir(portable, { recursive: true });
  runFrom = resolve(portable, "AudioBox.exe");
  await copyFile(resolve(exe), runFrom);
}

const listener = createServer();
await new Promise((ready) => listener.listen(0, "127.0.0.1", ready));
const debuggingPort = listener.address().port;
await new Promise((done) => listener.close(done));
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
let app;
let browser;
const endpoint = `http://127.0.0.1:${debuggingPort}`;
const dialogScript = fileURLToPath(new URL("./Native-FileDialog.ps1", import.meta.url));
const dragScript = fileURLToPath(new URL("./Native-FileDrop.ps1", import.meta.url));
const powershell = resolve(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
const psOptions = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];

async function nativeDialog(title, options) {
  const args = [...psOptions, "-File", dialogScript, "-OwnerId", String(app.pid), "-Title", title];
  if (options.cancel) args.push("-Cancel");
  else if (options.accept) args.push("-Accept");
  else args.push("-Path", options.path);
  if (options.expected) args.push("-ExpectedName", options.expected);
  if (options.buttonText) args.push("-ButtonText", options.buttonText);
  if (options.observe) args.push("-Observe");
  try {
    await exec(powershell, args, { timeout: 25_000, windowsHide: true });
  } catch (error) {
    throw new Error(`${title}\n${error.stdout}\n${error.stderr}`, { cause: error });
  }
}

async function inspectAudio(binary, path, format) {
  const result = await exec(binary, ["-hide_banner", "-v", "info", "-xerror", "-i", path, "-map", "0:a:0", "-f", "null", "-"], {
    timeout: 20_000, windowsHide: true,
  });
  const codec = { mp3: "mp3", wav: "pcm_s16le", m4a: "aac" }[format];
  assert.match(result.stderr, new RegExp(`Stream #0:0.*Audio: ${codec}\\b`));
  const match = result.stderr.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  assert.ok(match, "Decoded audio duration missing");
  const duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  assert.ok(Math.abs(duration - 2) < 0.15, `Unexpected ${format} duration ${duration}`);
  const header = (await readFile(path)).subarray(0, 12);
  if (format === "wav") assert.equal(header.subarray(8, 12).toString(), "WAVE");
  if (format === "m4a") assert.equal(header.subarray(4, 8).toString(), "ftyp");
  if (format === "mp3") assert.equal(header.subarray(0, 3).toString(), "ID3");
  return duration;
}

async function launch() {
  app = spawn(runFrom, [], {
    cwd: dirname(runFrom),
    env: {
      ...process.env,
      Path: `${systemRoot}\\System32;${systemRoot}`,
      WEBVIEW2_USER_DATA_FOLDER: resolve(evidence, "webview-profile"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debuggingPort} --no-proxy-server --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"`,
    },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 110; attempt++) {
    if (app.exitCode !== null) throw new Error(`AudioBox exited at launch with code ${app.exitCode}`);
    if (await fetch(endpoint + "/json/version").then((r) => r.ok).catch(() => false)) break;
    if (attempt === 109) throw new Error("WebView2 did not start");
    await setTimeout(200);
  }
  browser = await chromium.connectOverCDP(endpoint);
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((item) => item.url().includes("tauri.localhost")) ?? pages[0];
  assert.ok(page, "No WebView2 page");
  page.on("pageerror", (error) => console.error("WebView2 error", error.message));
  page.on("console", (entry) => {
    if (entry.type() === "error") console.error("WebView2 console", entry.text());
  });
  await page.route(/^https?:\/\//, (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === "ipc.localhost" || host === "tauri.localhost" ? route.continue() : route.abort();
  });
  await page.getByRole("heading", { name: "AudioBox 音匣" }).waitFor({ timeout: 15_000 });
  return page;
}

async function close() {
  await exec(powershell, [...psOptions, "-File", dialogScript, "-OwnerId", String(app.pid), "-Close"],
    { timeout: 10_000, windowsHide: true });
  for (let attempt = 0; app.exitCode === null && attempt < 25; attempt++) await setTimeout(200);
  assert.equal(app.exitCode, 0, "AudioBox did not close normally");
  await browser.close().catch(() => {});
  browser = undefined;
}

async function selectVideo(page, path) {
  await page.locator(".dropzone").click({ noWaitAfter: true });
  await nativeDialog("选择 MP4 文件", { path });
  await page.getByRole("button", { name: basename(path), exact: true }).waitFor();
}

async function dropVideo(page, path) {
  const target = await page.locator(".dropzone").boundingBox();
  const scale = await page.evaluate(() => devicePixelRatio);
  assert.ok(target, "The Windows file drop area is not visible");
  const x = Math.round((target.x + target.width / 2) * scale);
  const y = Math.round((target.y + target.height / 2) * scale);
  const drag = await exec(powershell, [...psOptions, "-STA", "-File", dragScript,
    "-OwnerId", String(app.pid), "-Source", path, "-ClientX", String(x), "-ClientY", String(y)],
  { timeout: 15_000, windowsHide: true });
  console.log(drag.stdout.trim());
  await page.getByRole("button", { name: basename(path), exact: true }).waitFor({ timeout: 10_000 });
  console.log("PASS Windows native CF_HDROP drag selected the real MP4 file");
}

async function convertVideo(page, format) {
  await page.locator(".format").getByText(format.toUpperCase(), { exact: true }).click();
  await page.getByRole("button", { name: "开始转换" }).click();
  const save = page.getByRole("button", { name: "保存音频", exact: true });
  await save.waitFor({ timeout: 45_000 }).catch(async (reason) => {
    throw new Error(`${format}: ${await page.locator(".status").innerText()}\n${reason.message}`);
  });
  await page.getByText("转换完成", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "打开输出文件夹" }).count(), 0);
  return save;
}

async function expectMissing(path) {
  await assert.rejects(stat(path), (error) => error.code === "ENOENT");
}

try {
  let page = await launch();
  await page.screenshot({ path: resolve(evidence, "windows-home.png"), animations: "disabled" });
  await verifyProjectMenu(page, "desktop", resolve(evidence, "windows-project-menu.png"));
  assert.equal(await page.getByRole("radio", { name: "MP3" }).isChecked(), true);

  if (mode === "portable") await dropVideo(page, source);
  else await selectVideo(page, source);

  for (const format of ["mp3", "wav", "m4a"]) {
    const save = await convertVideo(page, format);
    const directory = page.getByLabel("保存目录", { exact: true });
    const name = basename(fileName, ".MP4") + "." + format;
    const destination = resolve(saveFolder, name);
    if (format === "mp3") {
      await expectMissing(saveFolder);
      await directory.fill(saveFolder);
      await save.click({ noWaitAfter: true });
      await nativeDialog("创建保存目录", { cancel: true, buttonText: "取消" });
      await page.getByText("转换完成", { exact: true }).waitFor();
      await expectMissing(saveFolder);
      await save.click({ noWaitAfter: true });
      await nativeDialog("创建保存目录", { accept: true, buttonText: "创建" });
      await nativeDialog("保存音频", { cancel: true });
      await page.getByText("转换完成", { exact: true }).waitFor();
      await expectMissing(destination);
      assert.equal((await stat(saveFolder)).isDirectory(), true);
      console.log(`PASS Windows ${mode} missing-directory creation confirmation and canceled save`);
    } else {
      assert.equal(await directory.inputValue(), saveFolder);
    }
    await save.click({ noWaitAfter: true });
    await nativeDialog("保存音频", { accept: true, expected: name });
    await page.getByText("音频已保存", { exact: true }).waitFor({ timeout: 20_000 });
    assert.ok((await stat(destination)).size > 1_000);
    const duration = await inspectAudio(ffmpeg, destination, format);
    console.log(`PASS Windows ${mode} saved/decode ${format.toUpperCase()} ${duration.toFixed(3)} s`);

    if (format === "mp3") {
      const sentinel = Buffer.from("existing content");
      await writeFile(destination, sentinel);
      await save.click({ noWaitAfter: true });
      await nativeDialog("保存音频", { path: destination });
      await nativeDialog("覆盖音频文件", { cancel: true, buttonText: "取消" });
      assert.deepEqual(await readFile(destination), sentinel);
      await save.click({ noWaitAfter: true });
      await nativeDialog("保存音频", { path: destination });
      await nativeDialog("覆盖音频文件", { accept: true, buttonText: "覆盖" });
      await save.waitFor();
      await inspectAudio(ffmpeg, destination, format);
      console.log(`PASS Windows ${mode} canceled overwrite preserves bytes and confirmed overwrite decodes`);
    }
  }
  await page.screenshot({ path: resolve(evidence, "windows-saved.png"), animations: "disabled" });
  if (mode === "portable") {
    await page.getByRole("button", { name: "打开输出文件夹" }).click();
    await exec(powershell, [...psOptions, "-File", dialogScript, "-OwnerId", String(app.pid), "-ExplorerDirectory", saveFolder],
      { timeout: 15_000, windowsHide: true });
    console.log("PASS Windows opened the actual saved directory in Explorer");
  }

  await selectVideo(page, silent);
  await page.getByRole("button", { name: "开始转换" }).click();
  await page.getByText("该视频没有可提取的音频。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "保存音频" }).count(), 0);
  const corrupt = resolve(evidence, "损坏 MP4.mp4");
  await writeFile(corrupt, "invalid MP4");
  await selectVideo(page, corrupt);
  await page.getByRole("button", { name: "开始转换" }).click();
  await page.getByRole("alert").filter({ hasText: "FFmpeg 退出码" }).waitFor();
  assert.match(await page.getByRole("alert").innerText(), /moov atom|Invalid data/i);
  console.log(`PASS Windows ${mode} actual FFmpeg failure code and stderr, no-audio rejection, native dialogs, OS-only PATH, blocked external WebView requests`);

  if (mode === "portable") {
    await close();
    page = await launch();
    await selectVideo(page, source);
    const save = await convertVideo(page, "mp3");
    const directory = page.getByLabel("保存目录", { exact: true });
    assert.equal(await directory.inputValue(), saveFolder);
    console.log("PASS Windows last successful directory survives process restart");

    if (process.env.AUDIOBOX_TEST_PROTECTED_DIRECTORY) {
      const targetDirectory = resolve(process.env.AUDIOBOX_TEST_PROTECTED_DIRECTORY);
      await directory.fill(targetDirectory);
      await save.click({ noWaitAfter: true });
      const blocked = page.getByRole("alert").filter({ hasText: "受控文件夹访问" });
      await blocked.waitFor({ timeout: 15_000 }).catch(async (reason) => {
        throw new Error(`${await page.locator(".status").innerText()}\n${reason.message}`);
      });
      assert.match(await blocked.innerText(), /系统错误 \d+/);
      console.log("Windows protected-folder GUI:", await blocked.innerText());
      assert.equal(await page.getByRole("button", { name: "打开输出文件夹" }).count(), 0);
      await page.screenshot({ path: resolve(evidence, "windows-write-blocked.png"), animations: "disabled" });
      await directory.fill(saveFolder);
      const retry = resolve(saveFolder, "写入受阻后重试.mp3");
      await save.click({ noWaitAfter: true });
      await nativeDialog("保存音频", { path: retry });
      await page.getByText("音频已保存", { exact: true }).waitFor();
      await inspectAudio(ffmpeg, retry, "mp3");
      console.log("PASS Windows actual protected-folder write failure explains access and retains audio for retry");
    }

    const readonlyFile = resolve(saveFolder, "只读检查.mp3");
    await writeFile(readonlyFile, "read-only sentinel");
    await save.click({ noWaitAfter: true });
    await nativeDialog("保存音频", { path: readonlyFile });
    await nativeDialog("覆盖音频文件", { accept: true, buttonText: "覆盖", observe: true });
    await chmod(readonlyFile, 0o444);
    try {
      await nativeDialog("覆盖音频文件", { accept: true, buttonText: "覆盖" });
      await page.getByRole("alert").filter({ hasText: "同名文件为只读" }).waitFor();
      assert.equal(await readFile(readonlyFile, "utf8"), "read-only sentinel");
    } finally {
      await chmod(readonlyFile, 0o666);
    }
    console.log("PASS Windows read-only overwrite rejected and original preserved");

    await close();
    const movedFolder = resolve(evidence, "临时移动 输出 [音频]");
    await expectMissing(movedFolder);
    assert.equal(await realpath(dirname(movedFolder)), await realpath(evidence));
    assert.equal(dirname(await realpath(saveFolder)), await realpath(evidence));
    await rename(saveFolder, movedFolder);
    try {
      page = await launch();
      await selectVideo(page, source);
      await convertVideo(page, "mp3");
      await page.getByText("上次保存目录已失效，请重新选择目录。", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("保存目录", { exact: true }).inputValue(), "");
      await page.getByRole("button", { name: "浏览", exact: true }).click({ noWaitAfter: true });
      await nativeDialog("选择保存目录", { path: movedFolder });
      await page.waitForFunction((expected) => document.querySelector("#save-directory").value === expected, movedFolder);
      console.log("PASS Windows missing remembered directory prompts for a new native folder selection");
    } finally {
      await rename(movedFolder, saveFolder);
    }
  }
  await close();
} finally {
  await browser?.close().catch(() => {});
  if (app?.exitCode === null) app.kill();
}
