import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const links = JSON.parse(await readFile(new URL("../shared/project-links.json", import.meta.url), "utf8"));
const labels = ["查看源代码", "赞助开发者", "Star 支持项目", "提交问题与建议", "下载最新版本"];

export async function verifyProjectMenu(page, kind, capture) {
  const trigger = page.getByRole("button", { name: "GitHub · 开源项目" });
  const nav = page.getByRole("navigation", { name: "开源项目" });
  const items = nav.getByRole(kind === "web" ? "link" : "button").filter({ hasNotText: "GitHub · 开源项目" });
  const role = kind === "web" ? "link" : "button";
  assert.equal(await trigger.getAttribute("title"), "查看源代码、赞助、点星或参与项目开发");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.equal(await nav.getByRole(role, { name: labels[0] }).count(), 0);
  await trigger.click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.deepEqual((await items.allTextContents()).map((item) => item.trim()), labels);
  if (kind === "web") {
    const expected = [links.source, links.sponsor, links.source, links.issues, links.releases];
    const entries = await items.all();
    for (const [index, entry] of entries.entries()) {
      assert.equal(await entry.getAttribute("href"), expected[index]);
      assert.equal(await entry.getAttribute("target"), "_blank");
      assert.match(await entry.getAttribute("rel"), /\bnoopener\b/);
    }
  }
  await page.locator(".project-fold").evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
  const menu = await page.locator(".project-links").boundingBox();
  const card = await page.getByRole("region", { name: "音频转换" }).boundingBox();
  assert.ok(menu && card && menu.y + menu.height <= card.y, "Project menu overlaps converter");
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  if (width >= 680 && height >= 625) {
    const start = await page.getByRole("button", { name: "开始转换" }).boundingBox();
    assert.ok(start && start.y + start.height <= height, "Open menu displaced the conversion button outside the window");
  }
  if (capture) await page.screenshot({ path: capture, animations: "disabled" });
  await page.keyboard.press("Tab");
  await page.getByRole(role, { name: labels[0] }).evaluate((node) => {
    if (document.activeElement !== node) throw new Error("Keyboard focus did not enter the project menu");
  });
  await page.keyboard.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.equal(await trigger.evaluate((node) => document.activeElement === node), true);
  await trigger.click();
  await page.getByRole("heading", { name: "AudioBox 音匣" }).click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  console.log(`PASS ${kind} project menu entries, keyboard, outside click, and converter clearance`);
}
