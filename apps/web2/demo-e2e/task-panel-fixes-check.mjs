// Clicks through what the Quick Bar looks at, when the camera goes off, and what
// the Tasks panel keeps in Later, on the built demo with a stub of the desktop app.
//   demo-e2e/build-demo.sh /tmp/demo && python3 -m http.server 5791 -d /tmp/demo &
//   node demo-e2e/task-panel-fixes-check.mjs <out-dir> [base-url]   (ONLY=3 runs the "3." checks)
import { strict as assert } from "node:assert";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const out = process.argv[2] ?? "demo-e2e/shots/task-panel-fixes";
const base = process.argv[3] ?? "http://localhost:5791";
mkdirSync(out, { recursive: true });
let failed = 0;

const browser = await chromium.launch({
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});

/** The desktop app as the bar knows it; `window.stand` is what this script looks at. */
function stubDesktop({ refuseMic }) {
  const listeners = new Set();
  const stand = { shots: 0, listening: null, cameras: [], emit: (e) => listeners.forEach((l) => l(e)) };
  const summon = {
    getState: async () => ({
      shortcuts: { toggleShortcut: "ctrl+space", screenShortcut: "ctrl+shift+space", botShortcuts: {} },
      permissions: { microphone: "unknown", screen: "granted", accessibility: "unknown" },
    }),
    captureScreen: async () => {
      stand.shots += 1;
      return { ok: true, imageBase64: "iVBORw0KGgo=", mimeType: "image/png", sourceTitle: "Mail" };
    },
    setListening: async (on) => void (stand.listening = on),
    onEvent: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  };
  const known = (t, key) => key in t || typeof key !== "string";
  const any = {
    get: (t, key) =>
      known(t, key) ? t[key] : /^on[A-Z]/.test(key) ? () => () => {} : async () => undefined,
  };
  window.stand = stand;
  if (location.hash.startsWith("#/summon")) {
    window.desktopBridge = new Proxy({ summon: new Proxy(summon, any), unoAccount: undefined }, any);
  }
  const media = navigator.mediaDevices;
  const real = media.getUserMedia.bind(media);
  media.getUserMedia = async (want) => {
    if (want.audio && refuseMic) throw new DOMException("Permission denied", "NotAllowedError");
    const stream = await real(want);
    if (want.video) stand.cameras.push(stream);
    return stream;
  };
}

async function openPage(route, { sees = null, refuseMic = false, today = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  if (today) {
    await context.clock.install({ time: new Date(today) });
    // One sample request loses its task: words from the day before that nobody started.
    await context.route("**/*.js", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/task_ids:\[[`"']task_seer_vault[`"']\]/g, "task_ids:[]");
      await route.fulfill({ response, body });
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => console.log("pageerror:", error.message));
  await page.addInitScript(stubDesktop, { refuseMic });
  await page.goto(`${base}/#${route}`);
  // The demo starts from an empty storage: the old switch is set once it is up.
  if (sees !== null) {
    await page.locator("textarea").first().waitFor();
    await page.evaluate((v) => localStorage.setItem("uno-work:summon:sees-screen", v), sees);
  }
  return page;
}
const key = (page, event) =>
  page.evaluate((e) => window.stand.emit({ botId: null, triggeredAtMs: Date.now(), ...e }), event);
const shots = (page) => page.evaluate(() => window.stand.shots);
const camerasOn = (page) =>
  page.evaluate(
    () => window.stand.cameras.filter((s) => s.getTracks().some((t) => t.readyState === "live")).length,
  );
async function until(what, read, ms = 8_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await read()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`waited for ${what}`);
}
async function check(name, run) {
  if (process.env.ONLY && !name.startsWith(process.env.ONLY)) return;
  try {
    await run();
    console.log("ok  ", name);
  } catch (error) {
    failed += 1;
    console.log("FAIL", name, "—", String(error?.message ?? error).split("\n").slice(0, 4).join(" "));
  }
}
/** Leaves the first setup, whichever of its two forms the demo shows. */
const setupClose = /^(Close|Set up later)$/;
const bar = (page) => page.locator("textarea").first();
async function say(page, words) {
  await bar(page).click();
  await bar(page).fill(words);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
}

await check("1. first key: «это / вот / тут / here» take no picture, «на экране» does", async () => {
  const page = await openPage("/summon");
  await bar(page).waitFor();
  await say(page, "Почини это вот тут, look here please");
  assert.equal(await shots(page), 0);
  await page.screenshot({ path: join(out, "1-words.png") });
  await page.reload();
  await bar(page).waitFor();
  await say(page, "Что у меня на экране?");
  assert.equal(await shots(page), 1);
  await page.context().close();
});

await check("1. the old 'Sees your screen' = off is respected", async () => {
  const page = await openPage("/summon", { sees: "0" });
  await bar(page).waitFor();
  await say(page, "Что у меня на экране?");
  assert.equal(await shots(page), 0);
  await page.context().close();
});

await check("3. camera: click on, click off", async () => {
  const page = await openPage("/summon");
  await page.getByTestId("summon-capture-screen").click();
  await until("the camera", async () => (await camerasOn(page)) === 1);
  await page.getByTestId("summon-camera").waitFor();
  await page.screenshot({ path: join(out, "3-camera-on.png") });
  await page.getByTestId("summon-capture-screen").click();
  await until("the camera off", async () => (await camerasOn(page)) === 0);
  await page.context().close();
});

await check("3. camera goes off when the microphone is refused", async () => {
  const page = await openPage("/summon", { refuseMic: true });
  await bar(page).waitFor();
  await key(page, { type: "open", mode: "voice", withScreen: true });
  await until("a camera", () => page.evaluate(() => window.stand.cameras.length === 1));
  await until("the camera off", async () => (await camerasOn(page)) === 0);
  assert.equal(await page.evaluate(() => window.stand.listening), false);
  await page.screenshot({ path: join(out, "3-mic-refused.png") });
  await page.context().close();
});

await check("3. camera goes off when nothing was heard", async () => {
  const page = await openPage("/summon");
  await bar(page).waitFor();
  await key(page, { type: "open", mode: "voice", withScreen: true });
  await until("the camera", async () => (await camerasOn(page)) === 1);
  await until("listening", () => page.evaluate(() => window.stand.listening === true));
  await key(page, { type: "ptt-release" });
  await until("the camera off", async () => (await camerasOn(page)) === 0, 15_000);
  await page.context().close();
});

await check("3. camera goes off when the key is pressed again before the microphone", async () => {
  const page = await openPage("/summon");
  await bar(page).waitFor();
  await page.evaluate(() => {
    const at = { botId: null, triggeredAtMs: Date.now() };
    window.stand.emit({ type: "open", mode: "voice", withScreen: true, ...at });
    window.stand.emit({ type: "ptt-release" });
  });
  await until("a camera", () => page.evaluate(() => window.stand.cameras.length === 1));
  await until("the camera off", async () => (await camerasOn(page)) === 0);
  await page.context().close();
});

await check("5. Later: nothing from the day before the update, new words are kept", async () => {
  // The sample request is from 10 December: a day later it is within "the last 3 days".
  const page = await openPage("/bots/seersite", { today: "2026-12-11T09:00:00Z" });
  // The demo opens the first setup over everything once.
  await page.getByText(setupClose).click();
  await page.waitForTimeout(500);
  await page.evaluate(() => (location.hash = "#/bots/seersite"));
  const composer = page.getByTestId("bot-composer").locator("textarea");
  await composer.waitFor();
  const openTasks = async () => {
    await page.getByTestId("bot-review-pill").click();
    await page.getByTestId("task-list").waitFor();
    await page.waitForTimeout(500);
  };
  await page.waitForTimeout(1_500);
  await openTasks();
  await page.screenshot({ path: join(out, "5-before.png") });
  assert.equal(await page.locator("[data-testid^=later-row-]").count(), 0, "old words in Later");
  await composer.fill("The record button sits better next to the microphone");
  await composer.press("Enter");
  const row = page.locator("[data-testid^=later-row-]");
  await row.first().waitFor({ timeout: 8_000 });
  assert.equal(await row.count(), 1);
  await row.first().click();
  await page.getByText("Start now").waitFor();
  await page.screenshot({ path: join(out, "5-new-words.png") });
  await page.context().close();
});

await check("5. words the Quick Bar dealt with don't wait in Later", async () => {
  const page = await openPage("/summon");
  await bar(page).waitFor();
  await bar(page).click();
  await page.keyboard.press("Tab"); // the next bot: Cooper's last words were a question of its own
  await page.waitForTimeout(300);
  await say(page, "Please archive every newsletter from this month");
  await page.evaluate(() => (location.hash = "#/bots/uno"));
  await page.waitForTimeout(1_000);
  const close = page.getByText(setupClose);
  if (await close.isVisible()) {
    await close.click();
    await page.waitForTimeout(500);
    await page.evaluate(() => (location.hash = "#/bots/uno"));
  }
  await page.screenshot({ path: join(out, "5-quick-bar.png") });
  await page.getByText("archive every newsletter").first().waitFor();
  await page.waitForTimeout(1_000);
  await page.getByTestId("bot-review-pill").click();
  await page.getByTestId("task-list").waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, "5-quick-bar.png") });
  assert.equal(await page.locator("[data-testid^=later-row-]").count(), 0);
  await page.context().close();
});

await browser.close();
process.exitCode = failed > 0 ? 1 : 0;
