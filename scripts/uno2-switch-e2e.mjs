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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
// The browser step has its own computer: Dev mode is kept on the computer, and
// turned on there it would be on for the new person of the desktop step too.
const webT3Home = mkdtempSync(join(tmpdir(), "uno2-switch-e2e-web-"));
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

/**
 * The server's own home. On start it makes the assistant's folder there, and
 * where the assistant's engine is missing it installs it with `uv` from the
 * internet: hundreds of megabytes that outlive the test. This `uv` refuses.
 */
function isolatedEnv(home) {
  const homeDir = join(home, "home");
  const binDir = join(homeDir, ".local", "bin");
  mkdirSync(binDir, { recursive: true });
  const uv = join(binDir, "uv");
  writeFileSync(uv, '#!/bin/sh\n[ "$1" = "--version" ] && echo "uv 0.9.0" && exit 0\nexit 1\n');
  chmodSync(uv, 0o755);
  return { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` };
}

async function startServer(useUno2, home = t3Home) {
  await stopServer();
  serverStderr = "";
  const proc = spawn(process.execPath, [serverEntry, "--bootstrap-fd", "3"], {
    cwd: repoRoot,
    env: isolatedEnv(home),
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
      t3Home: home,
      desktopBootstrapToken: bootstrapToken,
      uiVariant: useUno2 ? "uno2" : "classic",
    })}\n`,
  );
  bootstrapStream.end();
  await waitForHealth(baseUrl);
}

/**
 * What the page itself reported. A page that dies on start looks like "the
 * switch is not there": without these lines the log blames the switch.
 */
const pageErrors = [];
function watchPage(watched) {
  watched.on("pageerror", (error) => pageErrors.push(error.stack ?? String(error)));
  watched.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
}

/** Where every open page stands and what it says, for the log of a failed run. */
async function describePages() {
  const lines = [];
  for (const context of browser?.contexts() ?? []) {
    for (const open of context.pages()) {
      const text = await open
        .evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 600))
        .catch((error) => `(no answer: ${String(error)})`);
      lines.push(`${open.url()}: ${text || "(blank)"}`);
    }
  }
  return lines.join("\n");
}

/** Signs the page in and marks the browser storage, which every restart must keep. */
async function signIn(target) {
  const ok = await target.evaluate(async (token) => {
    const res = await fetch("/api/auth/bootstrap", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: token }),
    });
    window.localStorage.setItem("uno2-e2e-sentinel", "keep-my-data");
    return res.ok;
  }, bootstrapToken);
  assert.equal(ok, true, "Failed to bootstrap authenticated browser session");
}

/** Labs is really open: only then does "no switch here" mean anything. */
async function waitForLabs(target) {
  await target.getByText("Feature flags").first().waitFor({ state: "visible", timeout: 15_000 });
}

/** Runs in the page: everything the desktop app always offers, with quiet answers. */
function installDesktopBridge() {
  const nothing = async () => undefined;
  const subscribe = () => () => undefined;
  const updateState = {
    enabled: false,
    status: "idle",
    channel: "latest",
    currentVersion: "0.0.0-e2e",
    hostArch: "x64",
    appArch: "x64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
  const exposureState = {
    mode: "local-only",
    endpointUrl: null,
    advertisedHost: null,
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  };
  window.desktopBridge = {
    getAppBranding: () => null,
    getLocalEnvironmentBootstrap: () => null,
    getClientSettings: () => window.__e2eGetClientSettings(),
    setClientSettings: (settings) => window.__e2eSetClientSettings(settings),
    getSavedEnvironmentRegistry: async () => [],
    setSavedEnvironmentRegistry: nothing,
    getSavedEnvironmentSecret: async () => null,
    setSavedEnvironmentSecret: async () => true,
    removeSavedEnvironmentSecret: nothing,
    discoverSshHosts: async () => [],
    onSshPasswordPrompt: subscribe,
    resolveSshPasswordPrompt: nothing,
    onSshTunnelState: subscribe,
    getServerExposureState: async () => exposureState,
    setServerExposureMode: async () => exposureState,
    setTailscaleServeEnabled: async () => exposureState,
    getAdvertisedEndpoints: async () => [],
    pickFolder: async () => null,
    confirm: async () => true,
    setTheme: nothing,
    showContextMenu: async () => null,
    openExternal: async () => true,
    focusWindow: nothing,
    onMenuAction: subscribe,
    getWindowFullscreenState: () => false,
    onWindowFullscreenChange: subscribe,
    getUpdateState: async () => updateState,
    setUpdateChannel: async () => updateState,
    checkForUpdate: async () => ({ checked: false, state: updateState }),
    downloadUpdate: async () => ({ accepted: false, completed: false, state: updateState }),
    installUpdate: async () => ({ accepted: false, completed: false, state: updateState }),
    onUpdateState: subscribe,
    getUnoCodeInstallState: async () => ({ status: "idle" }),
    retryUnoCodeInstall: nothing,
    onUnoCodeInstallState: subscribe,
    listBrowserCredentials: async () => [],
    saveBrowserCredential: async () => null,
    deleteBrowserCredential: nothing,
    revealBrowserCredentialPassword: async () => null,
    clearBrowserData: nothing,
    onBrowserOpenUrlRequest: subscribe,
    onPromptLink: subscribe,
    uno2: {
      restart: () => window.__e2eUno2Restart(),
      getEligibility: () => window.__e2eUno2GetEligibility(),
      getState: () => window.__e2eUno2GetState(),
      setEnabled: (next) => window.__e2eUno2SetEnabled(next),
      acknowledgeFirstEnable: nothing,
    },
  };
}

let browser;
try {
  await startServer(false, webT3Home);
  browser = await chromium.launch({ headless: true });

  // 1. Pure web (no desktopBridge): Uno 2.0 switch row must not appear even with Dev mode ON.
  {
    const webContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const webPage = await webContext.newPage();
    watchPage(webPage);
    await webPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await signIn(webPage);
    // Somebody past the first setup, with Dev mode on.
    await webPage.evaluate(() => {
      window.localStorage.setItem(
        "t3code:client-settings:v1",
        JSON.stringify({ onboardingCompleted: true }),
      );
      window.localStorage.setItem("ui_dev_mode", "1");
    });
    await webPage.goto(`${baseUrl}/settings/app/labs`, { waitUntil: "networkidle" });
    await waitForLabs(webPage);
    assert.equal(
      await webPage.getByTestId("uno2-switch-toggle").count(),
      0,
      "Uno Work 2.0 switch must not appear in web without desktopBridge",
    );
    await webContext.close();
  }

  // 2. Desktop mode with bridge: classic -> 2.0 -> classic, same server process.
  await startServer(false);
  let uno2Enabled = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  watchPage(page);

  let running = false;
  const state = () => ({
    enabled: uno2Enabled,
    restartRequired: uno2Enabled !== running,
    lastError: null,
  });
  // The desktop app keeps these in a file: they outlive reloads and restarts.
  let clientSettings = null;
  await page.exposeFunction("__e2eGetClientSettings", () => clientSettings);
  await page.exposeFunction("__e2eSetClientSettings", (next) => {
    clientSettings = next;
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

  await page.addInitScript(installDesktopBridge);

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await signIn(page);
  // Signed in after the page had looked, it stays on the pairing screen.
  await page.reload({ waitUntil: "domcontentloaded" });

  // A new person: the desktop app opens its first setup before anything else,
  // and its pages live after the "#".
  await page.getByRole("button", { name: "Skip setup" }).click({ timeout: 30_000 });
  await page.waitForFunction(() => window.location.hash !== "#/onboarding");
  assert.equal(clientSettings?.onboardingCompleted, true, "Skip setup must be remembered");
  // The window opens again on Labs: leaving the setup goes on moving the page
  // to the first chat for a moment, and that took a quick visit to Settings away.
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/#/settings/app/labs`);
  await waitForLabs(page);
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

  await page.getByRole("switch", { name: "Dev mode", exact: true }).click();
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
  await page.goto(`${baseUrl}/#/settings/developer`, { waitUntil: "networkidle" });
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
  console.error("[uno2-switch-e2e] on screen:\n", await describePages());
  if (pageErrors.length > 0) {
    console.error("[uno2-switch-e2e] errors in the page:\n", pageErrors.join("\n"));
  }
  if (serverStderr.trim()) {
    console.error("[uno2-switch-e2e] server stderr:\n", serverStderr);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  await stopServer();
  rmSync(t3Home, { recursive: true, force: true });
  rmSync(webT3Home, { recursive: true, force: true });
}
