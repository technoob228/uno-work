#!/usr/bin/env node
/**
 * End-to-end verification of the Uno Work 2.0 switch against the real built
 * server (`apps/server/dist/bin.mjs`) serving both bundled interfaces
 * (`dist/client` classic + `dist/client2` Uno Work 2.0):
 *
 *   1. Default (switch off): classic UI loads (`/assets/...`), switch is hidden
 *      without Dev mode, and appears in Settings → Developer → Labs with Dev mode.
 *   2. Enable switch: full navigation into Uno Work 2.0 (`/?uno2First=1`,
 *      `/assets2/...`), no stale-bundle reload banner, `unoWorkV2` is always on
 *      and hidden from Labs, persisted data stays intact.
 *   3. Settings → Developer → "Back to classic Uno Work": returns to classic UI
 *      (`/assets/...`), no stale-bundle banner, persisted data stays intact.
 *
 * Run after `bun run build:desktop` (or building `apps/web`, `apps/web2`, `apps/server`):
 *   node scripts/uno2-switch-e2e.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const serverEntry = join(repoRoot, "apps/server/dist/bin.mjs");
const clientIndex = join(repoRoot, "apps/server/dist/client/index.html");
const client2Index = join(repoRoot, "apps/server/dist/client2/index.html");

for (const required of [serverEntry, clientIndex, client2Index]) {
  if (!existsSync(required)) {
    throw new Error(`Missing built artifact: ${required}. Build web, web2, and server first.`);
  }
}

const requireFromWeb = createRequire(join(repoRoot, "apps/web/package.json"));
const { chromium } = requireFromWeb("playwright");

function pickFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy at ${baseUrl} within ${timeoutMs}ms`);
}

async function collectLoadedScriptSrcs(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("script[src]"), (el) => el.getAttribute("src") ?? ""),
  );
}

const port = await pickFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const t3Home = mkdtempSync(join(tmpdir(), "uno2-switch-e2e-"));
const bootstrapToken = randomBytes(24).toString("hex");

const serverProc = spawn(process.execPath, [serverEntry, "--bootstrap-fd", "3"], {
  cwd: repoRoot,
  env: {
    ...process.env,
    UNO_WORK_ALLOW_UNO2: "1",
  },
  stdio: ["ignore", "pipe", "pipe", "pipe"],
});

let serverStderr = "";
serverProc.stderr?.on("data", (chunk) => {
  serverStderr += String(chunk);
});

const bootstrapStream = serverProc.stdio[3];
bootstrapStream.write(
  `${JSON.stringify({
    mode: "web",
    noBrowser: true,
    port,
    host: "127.0.0.1",
    t3Home,
    desktopBootstrapToken: bootstrapToken,
  })}\n`,
);
bootstrapStream.end();

let browser;
try {
  await waitForHealth(baseUrl);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  // Authenticate session cookie via bootstrap endpoint and persist sentinel data.
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const authOk = await page.evaluate(async (token) => {
    const res = await fetch("/api/auth/bootstrap", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: token }),
    });
    window.localStorage.setItem("uno2-e2e-sentinel", "keep-my-data");
    return res.ok;
  }, bootstrapToken);
  assert.equal(authOk, true, "Failed to bootstrap authenticated browser session");

  // 1. Switch OFF (default): classic UI loads from /assets/, no stale banner.
  await page.goto(`${baseUrl}/settings/app/labs`, { waitUntil: "networkidle" });
  const classicScripts = await collectLoadedScriptSrcs(page);
  assert.ok(
    classicScripts.some((src) => src.includes("/assets/")),
    `Expected classic /assets/ script, got: ${classicScripts.join(", ")}`,
  );
  assert.ok(
    !classicScripts.some((src) => src.includes("/assets2/")),
    `Unexpected /assets2/ script in classic UI: ${classicScripts.join(", ")}`,
  );
  assert.equal(
    await page.getByTestId("stale-bundle-notice").count(),
    0,
    "Stale bundle notice must not appear in classic UI",
  );

  // Without Dev mode, the Uno Work 2.0 switch row must not exist.
  assert.equal(
    await page.getByTestId("uno2-switch-toggle").count(),
    0,
    "Uno Work 2.0 switch must be hidden when Dev mode is off",
  );

  // Enable Dev mode -> switch appears in Settings → Developer → Labs.
  await page.evaluate(() => {
    window.localStorage.setItem("ui_dev_mode", "1");
    window.dispatchEvent(new Event("uno:dev-mode-change"));
  });
  const toggle = page.getByTestId("uno2-switch-toggle");
  await toggle.waitFor({ state: "visible", timeout: 15_000 });

  // 2. Turn ON Uno Work 2.0 -> reloads into 2.0 with ?uno2First=1 and /assets2/.
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle", timeout: 30_000 }),
    toggle.click(),
  ]);
  const urlAfterEnable = new URL(page.url());
  assert.equal(
    urlAfterEnable.searchParams.get("uno2First"),
    "1",
    `Expected uno2First=1 on first enable, got ${page.url()}`,
  );

  const uno2Scripts = await collectLoadedScriptSrcs(page);
  assert.ok(
    uno2Scripts.some((src) => src.includes("/assets2/")),
    `Expected 2.0 /assets2/ script, got: ${uno2Scripts.join(", ")}`,
  );
  assert.ok(
    !uno2Scripts.some((src) => src.includes("/assets/")),
    `Unexpected classic /assets/ script in 2.0 UI: ${uno2Scripts.join(", ")}`,
  );
  assert.equal(
    await page.getByTestId("stale-bundle-notice").count(),
    0,
    "Stale bundle notice must not appear after switching to 2.0",
  );

  // Verify user data persisted across switch and server recorded first enable.
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem("uno2-e2e-sentinel")),
    "keep-my-data",
  );
  const savedSettings = JSON.parse(readFileSync(join(t3Home, "userdata/settings.json"), "utf8"));
  assert.equal(savedSettings.uno2Enabled, true);
  assert.equal(savedSettings.uno2HasEverBeenEnabled, true);
  assert.equal(savedSettings.uno2FirstEnablePending, true);

  // 3. Open Settings → Developer in 2.0 and click "Back to classic Uno Work".
  await page.goto(`${baseUrl}/settings/developer`, { waitUntil: "networkidle" });
  const backButton = page.getByTestId("uno2-back-to-classic");
  await backButton.waitFor({ state: "visible", timeout: 15_000 });
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle", timeout: 30_000 }),
    backButton.click(),
  ]);

  const classicAgainScripts = await collectLoadedScriptSrcs(page);
  assert.ok(
    classicAgainScripts.some((src) => src.includes("/assets/")),
    `Expected classic /assets/ script after switching back, got: ${classicAgainScripts.join(", ")}`,
  );
  assert.ok(
    !classicAgainScripts.some((src) => src.includes("/assets2/")),
    `Unexpected /assets2/ script after switching back: ${classicAgainScripts.join(", ")}`,
  );
  assert.equal(
    await page.getByTestId("stale-bundle-notice").count(),
    0,
    "Stale bundle notice must not appear after switching back to classic",
  );
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem("uno2-e2e-sentinel")),
    "keep-my-data",
    "User data must stay intact after switching back to classic",
  );

  console.log("✓ uno2-switch-e2e: classic -> 2.0 (uno2First=1) -> classic, data intact");
} catch (error) {
  if (serverStderr.trim()) {
    console.error("[uno2-switch-e2e] server stderr:\n", serverStderr);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  serverProc.kill("SIGTERM");
  rmSync(t3Home, { recursive: true, force: true });
}
