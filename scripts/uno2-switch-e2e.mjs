#!/usr/bin/env node
/**
 * End-to-end verification of the Uno Work 2.0 desktop switch against the
 * real built single server (`apps/server/dist/bin.mjs`), which bundles both
 * UIs (`dist/client` classic, `dist/client2` Uno Work 2.0) and serves
 * whichever one its bootstrap `uiVariant` picks — the server process itself
 * never changes, sharing one `t3Home` directory and SQLite state:
 *
 *   1. Web without desktopBridge: classic UI loads (`/assets/...`), switch row
 *      is absent even with Dev mode enabled.
 *   2. Desktop with switch OFF: classic UI loads (`/assets/...`), switch is
 *      hidden without Dev mode, appears in Settings → Developer → Labs with Dev mode.
 *   3. Save preference and explicitly restart: restarts the same server with
 *      `uiVariant: "uno2"` on the same port + t3Home, navigates into 2.0
 *      (`/?uno2First=1`, `/assets2/...`), no stale-bundle notice, persisted
 *      data stays intact.
 *   4. Settings → Developer → "Back to classic Uno Work": restarts the same
 *      server with `uiVariant: "classic"`, navigates back to classic
 *      (`/assets/...`), no stale-bundle notice, persisted data stays intact.
 *
 * Run after `bun run build:desktop`:
 *   node scripts/uno2-switch-e2e.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
    throw new Error(`Missing built artifact: ${required}. Run \`bun run build:desktop\` first.`);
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

let serverProc = null;
let serverStderr = "";

async function stopServer() {
  const proc = serverProc;
  serverProc = null;
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolveExit();
    }, 3_000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
    proc.kill("SIGTERM");
  });
}

async function startServer(useUno2) {
  await stopServer();
  serverStderr = "";
  const proc = spawn(process.execPath, [serverEntry, "--bootstrap-fd", "3"], {
    cwd: repoRoot,
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  serverProc = proc;
  proc.stderr?.on("data", (chunk) => {
    serverStderr += String(chunk);
  });
  const bootstrapStream = proc.stdio[3];
  bootstrapStream.write(
    `${JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      port,
      host: "127.0.0.1",
      t3Home,
      desktopBootstrapToken: bootstrapToken,
      uiVariant: useUno2 ? "uno2" : "classic",
    })}\n`,
  );
  bootstrapStream.end();
  await waitForHealth(baseUrl);
}

let browser;
try {
  await startServer(false);
  browser = await chromium.launch({ headless: true });

  // 1. Pure web (no desktopBridge): Uno 2.0 switch row must not appear even with Dev mode ON.
  {
    const webContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const webPage = await webContext.newPage();
    await webPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await webPage.evaluate(async (token) => {
      await fetch("/api/auth/bootstrap", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: token }),
      });
      window.localStorage.setItem("ui_dev_mode", "1");
    }, bootstrapToken);
    await webPage.goto(`${baseUrl}/settings/app/labs`, { waitUntil: "networkidle" });
    assert.equal(
      await webPage.getByTestId("uno2-switch-toggle").count(),
      0,
      "Uno Work 2.0 switch must not appear in web without desktopBridge",
    );
    await webContext.close();
  }

  // 2. Desktop mode with bridge: classic -> 2.0 -> classic, same server process.
  // Fresh restart: step 1 already consumed `bootstrapToken` (one-time use),
  // and a restart re-seeds it unconsumed for this step's own session.
  await startServer(false);
  let uno2Enabled = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  let running = false;
  const state = () => ({
    enabled: uno2Enabled,
    restartRequired: uno2Enabled !== running,
    lastError: null,
  });
  await page.exposeFunction("__e2eUno2GetEligibility", () => true);
  await page.exposeFunction("__e2eUno2GetState", state);
  await page.exposeFunction("__e2eUno2SetEnabled", (next) => {
    uno2Enabled = next;
    return state();
  });
  await page.exposeFunction("__e2eUno2Restart", async () => {
    running = uno2Enabled;
    await startServer(running);
    setTimeout(() => {
      void page.goto(`${baseUrl}/${running ? "?uno2First=1" : ""}`, {
        waitUntil: "domcontentloaded",
      });
    }, 50);
  });

  await page.addInitScript(() => {
    window.desktopBridge = {
      ...window.desktopBridge,
      uno2: {
        restart: () => window.__e2eUno2Restart(),
        getEligibility: () => window.__e2eUno2GetEligibility(),
        getState: () => window.__e2eUno2GetState(),
        setEnabled: (next) => window.__e2eUno2SetEnabled(next),
        acknowledgeFirstEnable: async () => undefined,
      },
    };
  });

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
  assert.equal(await page.getByTestId("stale-bundle-notice").count(), 0);
  assert.equal(await page.getByTestId("uno2-switch-toggle").count(), 0);

  await page.evaluate(() => {
    window.localStorage.setItem("ui_dev_mode", "1");
    window.dispatchEvent(new Event("uno:dev-mode-change"));
  });
  const toggle = page.getByTestId("uno2-switch-toggle");
  await toggle.waitFor({ state: "visible", timeout: 15_000 });

  // 3. Turn ON Uno Work 2.0 -> restarts the same server with uiVariant: "uno2", loads /assets2/.
  await toggle.click();
  await page.getByTestId("uno2-restart").waitFor({ state: "visible" });
  assert.equal(running, false);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle", timeout: 30_000 }),
    page.getByTestId("uno2-restart").click(),
  ]);
  assert.equal(new URL(page.url()).searchParams.get("uno2First"), "1");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const uno2Scripts = await collectLoadedScriptSrcs(page);
  assert.ok(
    uno2Scripts.some((src) => src.includes("/assets2/")),
    `Expected 2.0 /assets2/ script, got: ${uno2Scripts.join(", ")}`,
  );
  assert.ok(
    !uno2Scripts.some((src) => src.includes("/assets/")),
    `Unexpected classic /assets/ script in 2.0 UI: ${uno2Scripts.join(", ")}`,
  );
  assert.equal(await page.getByTestId("stale-bundle-notice").count(), 0);
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem("uno2-e2e-sentinel")),
    "keep-my-data",
  );

  // 4. Open Settings → Developer in 2.0 and click "Back to classic Uno Work".
  await page.goto(`${baseUrl}/settings/developer`, { waitUntil: "networkidle" });
  const backButton = page.getByTestId("uno2-back-to-classic");
  await backButton.waitFor({ state: "visible", timeout: 15_000 });
  await backButton.click();
  await page.getByTestId("uno2-restart").waitFor({ state: "visible" });
  assert.equal(running, true);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle", timeout: 30_000 }),
    page.getByTestId("uno2-restart").click(),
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
  assert.equal(await page.getByTestId("stale-bundle-notice").count(), 0);
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem("uno2-e2e-sentinel")),
    "keep-my-data",
  );

  console.log(
    "✓ uno2-switch-e2e: classic -> 2.0 (uno2First=1) -> classic, same server, data intact",
  );
} catch (error) {
  if (serverStderr.trim()) {
    console.error("[uno2-switch-e2e] server stderr:\n", serverStderr);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  await stopServer();
  rmSync(t3Home, { recursive: true, force: true });
}
