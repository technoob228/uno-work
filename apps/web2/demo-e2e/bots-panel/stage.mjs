// Shared by the pictures, the recordings and the checks of the bot's panel: one
// browser, a stand per scene, a page that is already past the first setup.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright";

import { PREVIEW_HTML, PREVIEW_SITE, PULL_REQUEST, PULL_REQUEST_HTML } from "./scenarios.mjs";
import { startStand } from "./service.mjs";

export const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export const launch = () =>
  chromium.launch({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--force-color-profile=srgb",
    ],
  });

/** Runs `jobs` (name → async function), `width` at a time; returns the ones that failed. */
export async function together(jobs, width = 4) {
  const queue = Object.entries(jobs);
  const failed = [];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      const started = Date.now();
      try {
        await run();
        console.log("ok  ", name, `${((Date.now() - started) / 1000).toFixed(1)}s`);
      } catch (error) {
        failed.push(name);
        console.log(
          "FAIL",
          name,
          "-",
          String(error?.message ?? error)
            .split("\n")
            .slice(0, 6)
            .join(" | "),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return failed;
}

/**
 * A scene of its own: a stand with its scenario and a page at the bot. `video`: the folder a
 * recording goes to (`finish()` returns its path). `pointer`: draws the mouse, so a recording
 * shows what was pressed.
 */
export async function openScene(
  browser,
  {
    dir,
    scenario = "main",
    route = "/bots/scout",
    width = 1440,
    height = 900,
    scale = 2,
    theme = "light",
    video = null,
    pointer = Boolean(video),
    before = null,
    ready = true,
    clean = true,
  },
) {
  const stand = await startStand({ dir, scenario });
  before?.(stand);
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: video ? 1 : scale,
    colorScheme: theme,
    ...(video ? { recordVideo: { dir: video, size: { width, height } } } : {}),
  });
  // The made-up site and pull request have made-up addresses: they are answered here.
  await context.route(PREVIEW_SITE, (request) =>
    request.fulfill({ contentType: "text/html", body: PREVIEW_HTML }),
  );
  await context.route(PULL_REQUEST, (request) =>
    request.fulfill({ contentType: "text/html", body: PULL_REQUEST_HTML }),
  );
  await context.addInitScript(
    ([mode, dot]) => {
      try {
        localStorage.setItem("t3code:theme", mode);
      } catch {
        // a sandboxed page has no storage
      }
      if (window.top !== window) return;
      addEventListener("DOMContentLoaded", () => {
        // The demo's own "what to look at" card isn't part of the product.
        const style = document.createElement("style");
        style.textContent = '[data-testid^="demo-panel"]{display:none!important}';
        document.head.append(style);
        if (!dot) return;
        const spot = document.createElement("div");
        spot.style.cssText =
          "position:fixed;z-index:2147483647;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(20,20,20,.28);border:1.5px solid rgba(255,255,255,.9);box-shadow:0 0 0 1px rgba(0,0,0,.25);pointer-events:none;transition:transform .12s,background .12s;transform:translate(-40px,-40px)";
        document.documentElement.append(spot);
        let at = [-40, -40];
        const draw = (size = 1) =>
          (spot.style.transform = `translate(${at[0]}px,${at[1]}px) scale(${size})`);
        addEventListener("mousemove", (e) => ((at = [e.clientX, e.clientY]), draw()), true);
        addEventListener(
          "mousedown",
          () => ((spot.style.background = "rgba(20,20,20,.5)"), draw(0.7)),
          true,
        );
        addEventListener(
          "mouseup",
          () => ((spot.style.background = "rgba(20,20,20,.28)"), draw()),
          true,
        );
      });
    },
    [theme, pointer],
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.setDefaultNavigationTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const openedAt = Date.now();
  await page.goto(stand.page());
  if (ready) {
    // The first setup covers the page once.
    const leave = page.getByRole("button", { name: /^(Close|Set up later)$/ }).first();
    await Promise.race([
      leave.waitFor({ timeout: 25_000 }).catch(() => undefined),
      page
        .getByRole("textbox")
        .first()
        .waitFor({ timeout: 25_000 })
        .catch(() => undefined),
    ]);
    if (await leave.isVisible().catch(() => false)) await leave.click().catch(() => undefined);
    await page.evaluate((to) => void (location.hash = `#${to}`), route);
    await page.getByTestId("fluid-bot-view").getByText("Scout", { exact: true }).first().waitFor();
    await page.getByTestId("bot-stream").waitFor();
    if (clean) await dropSampleTab(page);
  }
  return {
    stand,
    context,
    page,
    errors,
    /** How much of the recording is only the page loading. */
    lead: () => (Date.now() - openedAt) / 1000,
    async finish() {
      const path = video ? await page.video().path() : null;
      await context.close();
      await stand.close();
      return path;
    },
  };
}

/** The demo starts with an app of its own pinned in every chat: the bot's panel starts empty. */
async function dropSampleTab(page) {
  const toggle = page.getByTestId("toggle-bot-panel");
  await toggle.click();
  const tab = page
    .locator('[data-preview-tab="app:demo-pult"], [data-preview-tab^="app:"]')
    .first();
  if (
    await tab.waitFor({ timeout: 3_000 }).then(
      () => true,
      () => false,
    )
  ) {
    // Its cross shows under the pointer unless the tab is on top.
    await tab.hover();
    await tab.getByRole("button", { name: /^Close/ }).click();
  }
  await toggle.click();
  await page.mouse.move(700, 450);
}

/** The mouse goes there the way a hand does, then presses. */
export async function press(page, target, { rest = 350 } = {}) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to press");
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 40), { steps: 18 });
  await pause(rest);
  await target.click();
}

/** A recording as mp4: cut from `from` seconds, in the size it was taken. */
export function toMp4(webm, mp4, { from = 0, length = null } = {}) {
  mkdirSync(dirname(mp4), { recursive: true });
  const args = [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    String(from),
    "-i",
    webm,
    ...(length ? ["-t", String(length)] : []),
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    mp4,
  ];
  return new Promise((done, fail) => {
    const run = spawn(FFMPEG, args, { stdio: ["ignore", "inherit", "inherit"] });
    run.on("error", fail);
    run.on("exit", (code) =>
      code === 0 ? (rmSync(webm, { force: true }), done(mp4)) : fail(new Error(`ffmpeg ${code}`)),
    );
  });
}

export const shot = (page, dir, name) => page.screenshot({ path: join(dir, `${name}.png`) });
