#!/usr/bin/env node
/**
 * Real-window check of the recording bar in the built desktop app (Uno Work
 * 2.0): Pause and Done must answer a REAL mouse click.
 *
 * The bar has a window of its own over every app, as large as the bar, and the
 * system takes every click on it as "drag the window" unless a button opts out
 * (`no-drag`). Clicks sent
 * by Playwright skip that system step and pass even when a person's click is
 * lost, so this script moves the actual pointer: `xdotool` on Linux (X11),
 * CoreGraphics events on macOS. It also takes the opt-out away for one click
 * and expects that click to be lost, or the check would prove nothing.
 *
 * Runs with an isolated home, a stub account and a painted canvas instead of
 * the screen. After `bun run build:desktop`:
 *   xvfb-run --auto-servernum node scripts/recording-bar-electron-e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const mainEntry = join(repoRoot, "apps/desktop/dist-electron/main.cjs");
for (const required of [mainEntry, join(repoRoot, "apps/server/dist/client2/index.html")]) {
  if (!existsSync(required)) {
    throw new Error(`Missing built file: ${required}. Run \`bun run build:desktop\` first.`);
  }
}
const requireFrom = (pkg) => createRequire(join(repoRoot, pkg, "package.json"));
const { _electron } = requireFrom("apps/web")("playwright");
const executablePath = requireFrom("apps/desktop")("electron");

const log = (...parts) => console.log("[recording-bar-e2e]", ...parts);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, read, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await Promise.resolve(read()).catch((error) => `error: ${error.message}`);
    if (last === true) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createNetServer().once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** The account's console with one bot, so its chat (and the Record button) opens. */
async function startConsoleStub() {
  const now = new Date().toISOString();
  const bot = {
    id: "nova",
    name: "Nova",
    emoji: "🌟",
    role: "Test bot",
    projects: [],
    allowed_computers: [],
    connectors: [],
    duties: [],
    routing_rules: [],
    workspace_paths: {},
    model_roles: {},
    telegram: { connected: false },
    engine: "fluid",
    created_at: now,
    updated_at: now,
  };
  const answers = [
    [/\/bots\/v1\/bots$/, { bots: [bot] }],
    [/\/stream(\?|$)/, { messages: [], active_tasks: [] }],
    [/\/tasks$/, { tasks: [] }],
    [/\/docs$/, { docs: [] }],
    [/\/v1\/inbox$/, { items: [], waiting_count: 0 }],
  ];
  const server = createHttpServer((req, res) => {
    const found = answers.find(([path]) => path.test(req.url ?? ""));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(found?.[1] ?? { ok: true, boxes: [], sites: [], chats: [] }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** A signed-in account with 2.0 on; the same files as in uno2-switch-electron-e2e.mjs. */
function seedAccount(userdata) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const account = { token: "e2e-token", email: "e2e@example.com", userId: 999200 };
  const sealed = Buffer.concat([cipher.update(JSON.stringify(account), "utf8"), cipher.final()]);
  writeFileSync(join(userdata, "stage-vault.key"), key, { mode: 0o600 });
  writeFileSync(
    join(userdata, "uno-account.bin"),
    Buffer.concat([Buffer.from("UWSV1", "ascii"), iv, cipher.getAuthTag(), sealed]),
    { mode: 0o600 },
  );
  const now = Date.now();
  writeFileSync(
    join(userdata, "desktop-settings.json"),
    JSON.stringify({
      uno2Enabled: true,
      uno2HasEverBeenEnabled: true,
      uno2FirstEnablePending: false,
      uno2EligibilityGrant: {
        accountId: `user:${account.userId}`,
        verifiedAt: now - 1_000,
        expiresAt: now + 86_400_000,
      },
    }),
  );
}

/** The person's pointer: the click goes through the window system, drag regions included. */
function realClick({ x, y }) {
  if (process.platform === "darwin") {
    const script = `ObjC.import("CoreGraphics");
      const at = $.CGPointMake(${x}, ${y});
      for (const [type, wait] of [[5, 0.15], [1, 0.06], [2, 0.05]]) {
        $.CGEventPost(0, $.CGEventCreateMouseEvent($(), type, at, 0));
        delay(wait);
      }`;
    execFileSync("osascript", ["-l", "JavaScript", "-e", script], { stdio: "pipe" });
    return;
  }
  const at = [String(Math.round(x)), String(Math.round(y))];
  execFileSync("xdotool", ["mousemove", ...at, "sleep", "0.15", "click", "1"], { stdio: "pipe" });
}

const work = mkdtempSync(join(tmpdir(), "recording-bar-e2e-"));
const userdata = join(work, "t3home", "userdata");
mkdirSync(userdata, { recursive: true });
mkdirSync(join(work, "home", "Library", "Application Support"), { recursive: true });
seedAccount(userdata);
const stub = await startConsoleStub();
const port = await freePort();

const env = { ...process.env };
for (const name of ["VITE_DEV_SERVER_URL", "VITE_DEV_SERVER_URL_2", "UNO_WORK_LOCAL_BOTS_URL"]) {
  delete env[name];
}
const app = await _electron.launch({
  executablePath,
  args: [
    mainEntry,
    "--e2e-tag=uno2e2e-recording-bar",
    ...(process.platform === "linux"
      ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
      : []),
  ],
  env: {
    ...env,
    T3CODE_HOME: join(work, "t3home"),
    T3CODE_PORT: String(port),
    UNO_WORK_DESKTOP_FLAVOR: "stage",
    UNO_WORK_STAGE_NO_KEYCHAIN: "1",
    UNO_WORK_TELEMETRY_ENABLED: "0",
    UNO_WORK_ALLOW_UNO2: "1",
    UNO_WORK_DEV_CONSOLE_URL: stub.url,
    ...(process.platform === "darwin"
      ? { HOME: join(work, "home") }
      : { XDG_CONFIG_HOME: join(work, "config"), XDG_CACHE_HOME: join(work, "cache") }),
  },
  timeout: 60_000,
});

const child = app.process();
let page = null;
/** The bar's own window (apps/desktop/src/recordingBarWindow.ts). */
const barWindow = () =>
  app.windows().find((win) => !win.isClosed() && win.url() === "about:blank") ?? null;
const bar = () => (barWindow() ?? page).getByTestId("recording-bar");
const phase = () => bar().getAttribute("data-phase", { timeout: 1_000 });

async function barBounds() {
  const own = barWindow();
  assert.ok(own, "The recording bar has no window of its own");
  const handle = await app.browserWindow(own);
  return handle.evaluate((window) => window.getContentBounds());
}

async function clickOn(testId) {
  const win = await barBounds();
  const box = await barWindow().getByTestId(testId).boundingBox();
  assert.ok(box, `${testId} is not on screen`);
  realClick({ x: win.x + box.x + box.width / 2, y: win.y + box.y + box.height / 2 });
}

/** In-app navigation: a reload would end the recording. */
async function goTo(path) {
  await page.evaluate((to) => (location.hash = to), path);
  await sleep(1_500);
}

async function startRecording() {
  await goTo("/bots/nova");
  await page.getByTestId("record-button").click({ timeout: 20_000 });
  await page.getByTestId("record-start").click();
  await until("the recording to start", async () => (await phase()) === "recording");
  await sleep(1_200);
}

let failed = false;
try {
  await until(
    "the 2.0 window",
    async () => {
      page =
        app
          .windows()
          .find(
            (win) =>
              win.url().startsWith(`http://127.0.0.1:${port}`) && !win.url().includes("/summon"),
          ) ?? null;
      return page !== null && (await page.locator("#root > *").count()) > 0;
    },
    60_000,
  );
  await sleep(2_000);
  await page.evaluate(() => {
    localStorage.setItem(
      "uno:recording-options",
      JSON.stringify({ source: "screen", camera: false, microphone: false }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const paint = canvas.getContext("2d");
    setInterval(() => {
      paint.fillStyle = `hsl(${(Date.now() / 20) % 360} 60% 60%)`;
      paint.fillRect(0, 0, 640, 360);
    }, 100);
    navigator.mediaDevices.getDisplayMedia = async () => canvas.captureStream(10);
  });
  const later = page.getByText("Set up later");
  if (await later.count()) await later.first().click();

  await startRecording();
  // A window larger than the bar is see-through and eats the clicks of the app below.
  const [win, drawn] = [await barBounds(), await bar().boundingBox()];
  assert.ok(
    Math.abs(win.width - drawn.width) <= 2 && Math.abs(win.height - drawn.height) <= 2,
    `The bar's window is ${win.width}x${win.height}, the bar ${drawn.width}x${drawn.height}`,
  );
  log("The window is as large as the bar");
  await clickOn("recording-pause");
  await until("Pause to answer a real click", async () => (await phase()) === "paused", 5_000);
  log("Pause answers a real click");

  // The bug itself: without the opt-out the same click must be lost.
  const style = await barWindow().addStyleTag({
    content:
      '[data-testid="recording-bar"], [data-testid="recording-bar"] * { -webkit-app-region: drag !important; }',
  });
  await sleep(500);
  await clickOn("recording-pause");
  await sleep(1_000);
  assert.equal(await phase(), "paused", "A drag region didn't take the click: this check is blind");
  await style.evaluate((node) => node.remove());
  await sleep(500);
  log("Without no-drag the same click is lost, as it was for people");

  await clickOn("recording-pause");
  await until("Resume to answer a real click", async () => (await phase()) === "recording", 5_000);

  for (const [index, path] of ["/bots/nova", "/", "/settings"].entries()) {
    if (index > 0) await startRecording();
    await goTo(path);
    await clickOn("recording-stop");
    await until(
      `Done to answer a real click over ${path}`,
      async () => (await bar().count()) === 0 || (await phase()) === "finishing",
      5_000,
    );
    await until("the bar to go", async () => (await bar().count()) === 0, 30_000);
    log(`Done answers a real click over ${path}`);
  }
  log("PASS");
} catch (error) {
  failed = true;
  console.error("[recording-bar-e2e] FAIL", error);
  const dir = process.env.UNO2_E2E_LOG_DIR?.trim();
  if (dir && page) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, "recording-bar.png") }).catch(() => undefined);
    writeFileSync(join(dir, "recording-bar.log"), `${page.url()}\n${error.stack}\n`);
  }
} finally {
  await Promise.race([app.close().catch(() => undefined), sleep(8_000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  stub.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
process.exit(failed ? 1 : 0);
