// Shared by the pictures, the films and the checks of the bot's panel: one
// browser, a stand per scene, a page that is already past the first setup.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
 * A scene of its own: a stand with its scenario and a page at the bot. `pointer`: draws the
 * mouse, so a film shows what was pressed.
 */
export async function openScene(
  browser,
  {
    dir,
    scenario = "main",
    second = null,
    route = "/bots/scout",
    width = 1440,
    height = 900,
    scale = 2,
    theme = "light",
    pointer = false,
    before = null,
    ready = true,
    clean = true,
  },
) {
  const stand = await startStand({ dir, scenario, second });
  before?.(stand);
  // The demo's own tab is taken away in a wide window: on a phone its cross has no pointer.
  const phone = clean && ready && width < 700;
  const context = await browser.newContext({
    viewport: { width: phone ? 1280 : width, height },
    deviceScaleFactor: scale,
    colorScheme: theme,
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
    if (phone) {
      await page.setViewportSize({ width, height });
      await pause(500);
    }
  }
  return {
    stand,
    context,
    page,
    errors,
    async finish() {
      await context.close();
      await stand.close();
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

const ffmpeg = (args) =>
  new Promise((done, fail) => {
    const run = spawn(FFMPEG, ["-y", "-loglevel", "error", ...args], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    run.on("error", fail);
    run.on("exit", (code) => (code === 0 ? done() : fail(new Error(`ffmpeg ${code}`))));
  });

/** Plays anywhere; small text stays sharp. */
const H264 = "-c:v libx264 -preset fast -crf 19 -tune animation -movflags +faststart -an".split(
  " ",
);

/**
 * Films the page from now on. Every frame the browser draws is kept as it is, with its time:
 * the recorder that comes with Playwright blurs small text every few seconds.
 */
export async function film(page) {
  const folder = mkdtempSync(join(tmpdir(), "bots-panel-film-"));
  const { width, height } = page.viewportSize();
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const saving = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = join(folder, `${String(frames.length).padStart(5, "0")}.jpg`);
    frames.push({ file, at: metadata.timestamp });
    saving.push(writeFile(file, Buffer.from(data, "base64")));
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  });
  const startedAt = Date.now() / 1000;
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: width * 2,
    maxHeight: height * 2,
    everyNthFrame: 1,
  });
  return {
    seconds: () => Date.now() / 1000 - startedAt,
    /** Ends the film. A frame stays until the next one: nothing moved between them. */
    async cut(mp4, { wide = 1920 } = {}) {
      const end = Date.now() / 1000;
      await cdp.send("Page.stopScreencast").catch(() => undefined);
      await Promise.all(saving);
      if (frames.length === 0) throw new Error("nothing was filmed");
      const list = join(folder, "frames.txt");
      const lines = frames.map(({ file, at }, index) => {
        const until = frames[index + 1]?.at ?? end;
        return `file '${file}'\nduration ${Math.max(0.001, until - at).toFixed(4)}`;
      });
      writeFileSync(list, `${lines.join("\n")}\nfile '${frames.at(-1).file}'\n`);
      mkdirSync(dirname(mp4), { recursive: true });
      const picture = `fps=30,scale=${wide}:-2:flags=lanczos,format=yuv420p`;
      await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-vf", picture, ...H264, mp4]);
      rmSync(folder, { recursive: true, force: true });
      return mp4;
    },
  };
}

export const shot = (page, dir, name) => page.screenshot({ path: join(dir, `${name}.png`) });
