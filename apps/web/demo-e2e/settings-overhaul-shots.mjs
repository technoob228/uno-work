// Settings overhaul (09.12): shots of every Settings page, with and without
// Dev mode, on the dev server's assistants demo (`?demo=assist`).
//   DEMO_DIST=<build> node demo-e2e/settings-overhaul-shots.mjs <out-dir> [pages.json]
// pages: [{ name, path, dev?: boolean, platform?: "cloud"|"desktop", width? }]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright";

import { dismissBanners, serve } from "./harness.mjs";

const out = process.argv[2] ?? "demo-e2e/shots/settings";
const server = await serve();
const base = server.url.replace(/\/$/, "");
const pages = JSON.parse(readFileSync(process.argv[3] ?? "demo-e2e/settings-pages.json", "utf8"));
mkdirSync(out, { recursive: true });
const log = [];
const browser = await chromium.launch();

async function open(platform, dev, width) {
  const context = await browser.newContext({
    viewport: { width: width ?? 1360, height: 900 },
    deviceScaleFactor: 1.5,
  });
  await context.addInitScript((devOn) => {
    localStorage.setItem("ui_dev_mode", devOn ? "1" : "0");
  }, dev);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => log.push(`  pageerror: ${String(error.message).slice(0, 300)}`));
  const params = new URLSearchParams({
    world: "live",
    platform,
    panel: "closed",
    gmail: "on",
    drive: "off",
    notion: "expired",
    github: "on",
  });
  await page.goto(`${base}/?${params}`);
  await page.waitForFunction(() => Boolean(window.__assistDemo), null, { timeout: 90_000 });
  await page
    .addStyleTag({
      content: "[data-testid=assist-panel-tab],[data-demo-panel]{display:none!important}",
    })
    .catch(() => {});
  await page
    .getByText("Assistants", { exact: true })
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => log.push("  (no Assistants heading)"));
  await dismissBanners(page);
  return { context, page, params };
}

const sessions = new Map();
for (const entry of pages) {
  const platform = entry.platform ?? "cloud";
  const dev = Boolean(entry.dev);
  const key = `${platform}-${dev}-${entry.width ?? 1360}`;
  if (!sessions.has(key)) sessions.set(key, await open(platform, dev, entry.width));
  const { page } = sessions.get(key);
  try {
    await page.evaluate((to) => window.__assistDemo.go(to, {}), entry.path);
    await page.waitForTimeout(entry.wait ?? 1500);
    await dismissBanners(page);
    const landed = new URL(page.url()).pathname;
    await page.screenshot({ path: join(out, `${entry.name}.png`), fullPage: Boolean(entry.full) });
    const nav = await page
      .locator('[data-sidebar="content"]')
      .first()
      .innerText()
      .catch(() => "");
    log.push(`ok   ${entry.name} ${entry.path} -> ${landed}`);
    if (entry.nav) log.push(`     nav: ${nav.replace(/\s+/g, " | ").slice(0, 600)}`);
  } catch (error) {
    log.push(`FAIL ${entry.name}: ${String(error.message).split("\n")[0].slice(0, 200)}`);
  }
}
for (const { context } of sessions.values()) await context.close();
await browser.close();
server.close();
writeFileSync(join(out, "log.txt"), log.join("\n") + "\n");
console.log(log.join("\n"));
