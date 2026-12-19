#!/usr/bin/env node
/**
 * Real-Electron end-to-end verification of the Uno Work 2.0 desktop switch.
 *
 * Launches the built Electron main process (`apps/desktop/dist-electron/main.cjs`)
 * via Playwright `_electron.launch` in `stage` flavor with an isolated temporary
 * `T3CODE_HOME` and Chromium profile per scenario (never touching user data):
 *
 *   (a) Clean start (switch OFF): main window opens with classic UI (`/assets/`),
 *       release `apps/server` running, `apps/server2` not running, hotkey helper
 *       not spawned, summon window & summon IPC handlers not registered.
 *   (b) Switch ON via real `window.desktopBridge.uno2`: reloads into 2.0 UI
 *       (`/assets2/`, `uno2First=1`), `apps/server2` running, release server stopped.
 *   (c) Switch OFF back to classic: release server + classic UI restored, summon
 *       IPC torn down again, chat created before switching is still intact.
 *   (d) Restart with switch ON: boots directly into 2.0 UI and `apps/server2`.
 *   (e) Cold start with switch ON and broken `apps/server2` (isolated temp copy
 *       of the built app): automatically falls back to classic server + classic UI,
 *       window opens, failure reason is visible in `uno2.getState().lastError`.
 *   (f) Without eligibility (no `UNO_WORK_ALLOW_UNO2`, signed-in stage vault account,
 *       local console stub returning 404 then 500): switch rejected, stays classic.
 *   (g) Active chat work (local fake Gemini ACP provider stub, no real AI):
 *       immediate switch is blocked (`active-chats`), `when: "wait"` enters
 *       `pendingSwitch` waiting state, and finishing the turn completes the switch.
 *
 * Run locally after `bun run build:desktop`:
 *   node scripts/uno2-switch-electron-e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const desktopMainEntry = join(repoRoot, "apps/desktop/dist-electron/main.cjs");
const desktopPreloadEntry = join(repoRoot, "apps/desktop/dist-electron/preload.cjs");
const releaseServerEntry = join(repoRoot, "apps/server/dist/bin.mjs");
const releaseClientIndex = join(repoRoot, "apps/server/dist/client/index.html");
const uno2ServerEntry = join(repoRoot, "apps/server2/dist/bin.mjs");
const uno2ClientIndex = join(repoRoot, "apps/server2/dist/client/index.html");

for (const required of [
  desktopMainEntry,
  desktopPreloadEntry,
  releaseServerEntry,
  releaseClientIndex,
  uno2ServerEntry,
  uno2ClientIndex,
]) {
  if (!existsSync(required)) {
    throw new Error(`Missing built artifact: ${required}. Run \`bun run build:desktop\` first.`);
  }
}

function loadPlaywrightElectron() {
  for (const [pkgJson, modName] of [
    ["apps/web/package.json", "playwright"],
    ["apps/server/package.json", "playwright-core"],
  ]) {
    try {
      const req = createRequire(join(repoRoot, pkgJson));
      const pw = req(modName);
      if (pw?._electron) {
        return pw._electron;
      }
    } catch {
      // Try next workspace package.
    }
  }
  throw new Error(
    "Could not load Playwright `_electron` from apps/web (`playwright`) or apps/server (`playwright-core`).",
  );
}

function resolveElectronExecutable() {
  const req = createRequire(join(repoRoot, "apps/desktop/package.json"));
  const executablePath = req("electron");
  if (typeof executablePath !== "string" || !existsSync(executablePath)) {
    throw new Error(
      `Could not resolve Electron binary from apps/desktop: ${String(executablePath)}`,
    );
  }
  return executablePath;
}

const electronLauncher = loadPlaywrightElectron();
const electronExecutablePath = resolveElectronExecutable();

const GLOBAL_TIMEOUT_MS = 8 * 60_000;
const WINDOW_READY_TIMEOUT_MS = 60_000;
const SWITCH_TIMEOUT_MS = 45_000;

const activeApps = new Set();
const tempDirsToClean = new Set();

async function runAsyncProbe(command, args, { env, timeoutMs = 8_000 }) {
  return await new Promise((resolveProbe) => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const finish = (timedOut) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child.pid) {
        forceKillProcessTree(child.pid);
      }
      resolveProbe({
        timedOut,
        status: child.exitCode,
        signal: child.signalCode,
        stdout,
        stderr,
      });
    };
    child.once("exit", () => finish(false));
    child.once("error", (err) => {
      stderr += `\n[spawn error] ${err instanceof Error ? err.message : String(err)}`;
      finish(false);
    });
    const timer = setTimeout(() => finish(true), timeoutMs);
    timer.unref?.();
  });
}

async function dumpFailureDiagnostics(label, handles, workspace, extra = {}) {
  for (const [index, handle] of handles.entries()) {
    if (!handle) continue;
    const proc = handle.electronApp.process();
    const procs = inspectChildProcesses(handle.pid);
    const windowUrls = handle.electronApp.windows().map((w) => {
      try {
        return w.isClosed() ? "<closed>" : w.url();
      } catch {
        return "<error>";
      }
    });
    let mainEval = null;
    try {
      mainEval = await Promise.race([
        handle.electronApp.evaluate(({ app, BrowserWindow }) => ({
          alive: true,
          ready: app.isReady(),
          windowCount: BrowserWindow.getAllWindows().length,
        })),
        sleep(3_000).then(() => ({ alive: false, reason: "evaluate-timeout-3s" })),
      ]);
    } catch (evalErr) {
      mainEval = {
        alive: false,
        error: evalErr instanceof Error ? evalErr.message : String(evalErr),
      };
    }
    let wchan = "";
    if (process.platform === "linux" && isPidAlive(handle.pid)) {
      try {
        wchan = readFileSync(`/proc/${handle.pid}/wchan`, "utf8").trim();
      } catch {
        // ignore
      }
    }
    console.error(
      `\n[${label}] Launch #${index + 1} state: pid=${handle.pid} exitCode=${proc.exitCode} signal=${proc.signalCode} wchan=${wchan || "n/a"} mainEval=${JSON.stringify(mainEval)} windows=${JSON.stringify(windowUrls)} releaseServers=${procs.releaseServers.length} uno2Servers=${procs.uno2Servers.length} descendants=${procs.descendants.length}`,
    );
    for (const d of procs.descendants) {
      console.error(`  descendant pid=${d.pid} ppid=${d.ppid} args=${d.args.slice(0, 220)}`);
    }
    if (process.platform === "linux") {
      try {
        const xtree = execFileSync("xwininfo", ["-root", "-tree"], {
          encoding: "utf8",
          timeout: 2_000,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (xtree) {
          console.error(`\n[${label}] X11 window tree:\n${xtree.slice(0, 2_000)}`);
        }
      } catch {
        // xwininfo not installed
      }
    }
    const rawConsole = handle.getConsoleLogs().trim();
    if (rawConsole) {
      const tail = rawConsole.length > 4_000 ? rawConsole.slice(-4_000) : rawConsole;
      console.error(`\n[${label}] Electron main console tail (launch #${index + 1}):\n${tail}`);
    }
    const raw = handle.getLogs().trim();
    if (raw) {
      const tail = raw.length > 4_000 ? raw.slice(-4_000) : raw;
      console.error(`\n[${label}] Electron stdio tail (launch #${index + 1}):\n${tail}`);
    }
  }
  const server2MarkerPath = join(workspace.tempRoot, "server2-ran.txt");
  if (existsSync(server2MarkerPath)) {
    console.error(
      `\n[${label}] server2-ran.txt: ${readFileSync(server2MarkerPath, "utf8").trim()}`,
    );
  }
  if (extra.rawProbeMainEntry) {
    // 1) Raw async 6s startup probe on the exact same broken main entry to capture stdout/stderr from byte 0.
    const probePort = await pickFreePort();
    const probeEnv = {
      ...process.env,
      T3CODE_HOME: workspace.t3Home,
      T3CODE_PORT: String(probePort),
      UNO_WORK_DESKTOP_FLAVOR: "stage",
      UNO_WORK_STAGE_NO_KEYCHAIN: "1",
      UNO_WORK_ALLOW_UNO2: "1",
      UNO_WORK_TELEMETRY_ENABLED: "0",
      ELECTRON_ENABLE_LOGGING: "1",
      ...(process.platform === "linux"
        ? { XDG_CONFIG_HOME: workspace.xdgConfigHome, XDG_CACHE_HOME: workspace.xdgCacheHome }
        : {}),
    };
    delete probeEnv.VITE_DEV_SERVER_URL;
    delete probeEnv.VITE_DEV_SERVER_URL_2;
    const probeArgs = [
      extra.rawProbeMainEntry,
      ...(process.platform === "linux"
        ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
        : []),
    ];
    const probeRes = await runAsyncProbe(electronExecutablePath, probeArgs, {
      env: probeEnv,
      timeoutMs: 6_000,
    });
    console.error(
      `\n[${label}] Raw Electron 6s startup probe: timedOut=${probeRes.timedOut} status=${probeRes.status} signal=${probeRes.signal}\n--- stdout ---\n${probeRes.stdout.slice(-3_000)}\n--- stderr ---\n${probeRes.stderr.slice(-3_000)}`,
    );

    // 2) Diagnostic comparison: what if server2 drains fd 3 before exiting with code 1?
    const fd3Server2Entry = join(workspace.tempRoot, "broken-app-root/apps/server2/dist/bin.mjs");
    if (existsSync(fd3Server2Entry)) {
      writeFileSync(
        fd3Server2Entry,
        'import { readFileSync } from "node:fs";\ntry { readFileSync(3, "utf8"); } catch {}\nsetTimeout(() => { console.error("E2E delayed server2 crash after fd3"); process.exit(1); }, 300);\n',
        "utf8",
      );
      const probe2Port = await pickFreePort();
      const probe2Res = await runAsyncProbe(electronExecutablePath, probeArgs, {
        env: { ...probeEnv, T3CODE_PORT: String(probe2Port) },
        timeoutMs: 10_000,
      });
      console.error(
        `\n[${label}] Delayed-after-fd3 probe (10s): timedOut=${probe2Res.timedOut} status=${probe2Res.status} signal=${probe2Res.signal}\n--- stdout ---\n${probe2Res.stdout.slice(-2_000)}\n--- stderr ---\n${probe2Res.stderr.slice(-2_000)}`,
      );
    }
  }
  const settingsPath = join(workspace.t3Home, "userdata", "desktop-settings.json");
  if (existsSync(settingsPath)) {
    try {
      console.error(
        `\n[${label}] desktop-settings.json:\n${readFileSync(settingsPath, "utf8").trim()}`,
      );
    } catch {
      // ignore
    }
  }
  const logsDir = join(workspace.t3Home, "userdata", "logs");
  for (const fileName of ["desktop-main.log", "server-child.log", "desktop.log", "backend.log"]) {
    const filePath = join(logsDir, fileName);
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, "utf8").trim();
      if (content) {
        const tail = content.length > 4_000 ? content.slice(-4_000) : content;
        console.error(`\n[${label}] ${fileName} tail:\n${tail}`);
      }
    } catch {
      // ignore log read failure
    }
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms);
    timer.unref?.();
  });
}

function pickFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function listAllProcesses() {
  if (process.platform === "win32") {
    return [];
  }
  try {
    const output = execFileSync("ps", ["-eo", "pid=,ppid=,args="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const rows = [];
    for (const line of output.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      rows.push({
        pid: Number.parseInt(match[1], 10),
        ppid: Number.parseInt(match[2], 10),
        args: match[3],
      });
    }
    return rows;
  } catch {
    return [];
  }
}

function listDescendantProcesses(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return [];
  }
  const all = listAllProcesses();
  const childrenByPpid = new Map();
  for (const row of all) {
    let list = childrenByPpid.get(row.ppid);
    if (!list) {
      list = [];
      childrenByPpid.set(row.ppid, list);
    }
    list.push(row);
  }
  const descendants = [];
  const queue = [rootPid];
  const seen = new Set([rootPid]);
  while (queue.length > 0) {
    const current = queue.shift();
    const children = childrenByPpid.get(current) ?? [];
    for (const child of children) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      descendants.push(child);
      queue.push(child.pid);
    }
  }
  return descendants;
}

function inspectChildProcesses(electronPid) {
  const descendants = listDescendantProcesses(electronPid);
  const releaseServers = descendants.filter((proc) =>
    proc.args.includes("apps/server/dist/bin.mjs"),
  );
  const uno2Servers = descendants.filter((proc) => proc.args.includes("apps/server2/dist/bin.mjs"));
  const hotkeyHelpers = descendants.filter((proc) => proc.args.includes("uno-hotkey-helper"));
  return { descendants, releaseServers, uno2Servers, hotkeyHelpers };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function forceKillProcessTree(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  const pids = [...listDescendantProcesses(rootPid).map((proc) => proc.pid), rootPid];
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already exited.
    }
  }
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline && pids.some((pid) => isPidAlive(pid))) {
    execFileSync("sleep", ["0.1"]);
  }
  for (const pid of pids) {
    if (!isPidAlive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

async function waitForCondition(description, fn, timeoutMs = 20_000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) {
        return value;
      }
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const detail = lastError
    ? ` (last error: ${lastError instanceof Error ? lastError.message : String(lastError)})`
    : "";
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}${detail}`);
}

function createIsolatedWorkspace(label) {
  const tempRoot = mkdtempSync(join(tmpdir(), `uno2-electron-e2e-${label}-`));
  tempDirsToClean.add(tempRoot);
  const t3Home = join(tempRoot, "t3home");
  const xdgConfigHome = join(tempRoot, "xdg-config");
  const xdgCacheHome = join(tempRoot, "xdg-cache");
  const macHome = join(tempRoot, "home");
  mkdirSync(join(t3Home, "userdata"), { recursive: true });
  mkdirSync(xdgConfigHome, { recursive: true });
  mkdirSync(xdgCacheHome, { recursive: true });
  if (process.platform === "darwin") {
    mkdirSync(join(macHome, "Library", "Application Support"), { recursive: true });
  }
  return {
    tempRoot,
    t3Home,
    xdgConfigHome,
    xdgCacheHome,
    macHome,
    cleanup() {
      tempDirsToClean.delete(tempRoot);
      rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}

async function launchDesktopApp({
  workspace,
  port,
  mainEntry = desktopMainEntry,
  allowUno2 = true,
  extraEnv = {},
}) {
  const env = { ...process.env };
  delete env.VITE_DEV_SERVER_URL;
  delete env.VITE_DEV_SERVER_URL_2;
  delete env.UNO_WORK_ALLOW_UNO2;
  delete env.UNO_WORK_DEV_CONSOLE_URL;
  delete env.UNO_WORK_LOCAL_BOTS_URL;
  delete env.UNO_WORK_STAGE_BOTS_CONFIG_FILE;

  Object.assign(env, {
    T3CODE_HOME: workspace.t3Home,
    T3CODE_PORT: String(port),
    UNO_WORK_DESKTOP_FLAVOR: "stage",
    UNO_WORK_STAGE_NO_KEYCHAIN: "1",
    UNO_WORK_TELEMETRY_ENABLED: "0",
    ELECTRON_ENABLE_LOGGING: "1",
    ...(process.platform === "linux"
      ? {
          XDG_CONFIG_HOME: workspace.xdgConfigHome,
          XDG_CACHE_HOME: workspace.xdgCacheHome,
        }
      : {}),
    ...(process.platform === "darwin" ? { HOME: workspace.macHome } : {}),
    ...(allowUno2 ? { UNO_WORK_ALLOW_UNO2: "1" } : {}),
    ...extraEnv,
  });

  const args = [
    mainEntry,
    ...(process.platform === "linux"
      ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
      : []),
  ];

  const logs = [];
  const consoleLogs = [];
  const electronApp = await electronLauncher.launch({
    executablePath: electronExecutablePath,
    args,
    env,
    timeout: WINDOW_READY_TIMEOUT_MS,
  });
  electronApp.on("console", (msg) => {
    consoleLogs.push(`[console.${msg.type()}] ${msg.text()}\n`);
    if (consoleLogs.length > 400) {
      consoleLogs.shift();
    }
  });
  const childProcess = electronApp.process();
  const pid = childProcess.pid;
  const recordLog = (stream, chunk) => {
    const text = String(chunk);
    logs.push(`[${stream}] ${text}`);
    if (logs.length > 400) {
      logs.shift();
    }
  };
  childProcess.stdout?.on("data", (chunk) => recordLog("stdout", chunk));
  childProcess.stderr?.on("data", (chunk) => recordLog("stderr", chunk));

  const handle = {
    electronApp,
    pid,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    getLogs: () => logs.join(""),
    getConsoleLogs: () => consoleLogs.join(""),
    async close() {
      activeApps.delete(handle);
      try {
        await Promise.race([
          electronApp.close(),
          sleep(8_000).then(() => {
            throw new Error("Timed out closing Electron gracefully");
          }),
        ]);
      } catch {
        // Fall through to process tree force-kill below.
      }
      forceKillProcessTree(pid);
    },
  };
  activeApps.add(handle);
  return handle;
}

async function waitForMainWindowReady(
  handle,
  { expectedBundle, timeoutMs = WINDOW_READY_TIMEOUT_MS },
) {
  const { electronApp, baseUrl } = handle;
  // Wait for the first window to appear at all.
  await electronApp.firstWindow({ timeout: timeoutMs });

  const page = await waitForCondition(
    `main window loaded on ${baseUrl} with ${expectedBundle} bundle and authenticated session`,
    async () => {
      const windows = electronApp.windows();
      for (const win of windows) {
        if (win.isClosed()) continue;
        const url = win.url();
        if (!url.startsWith(baseUrl) || url.includes("#/summon") || url.includes("/summon")) {
          continue;
        }
        try {
          const probe = await win.evaluate(async () => {
            const scripts = Array.from(
              document.querySelectorAll("script[src]"),
              (el) => el.getAttribute("src") ?? "",
            );
            const hasBridge = Boolean(window.desktopBridge?.uno2);
            const rootEl = document.getElementById("root");
            const hasContent =
              Boolean(rootEl && rootEl.childElementCount > 0) ||
              (document.body?.innerText?.trim().length ?? 0) > 0;
            let snapshotStatus = 0;
            try {
              const res = await fetch("/api/orchestration/snapshot", {
                credentials: "same-origin",
              });
              snapshotStatus = res.status;
            } catch {
              snapshotStatus = -1;
            }
            return { scripts, hasBridge, hasContent, snapshotStatus };
          });
          if (!probe.hasBridge || !probe.hasContent || probe.snapshotStatus !== 200) {
            continue;
          }
          const hasClassic = probe.scripts.some((src) => src.includes("/assets/"));
          const hasUno2 = probe.scripts.some((src) => src.includes("/assets2/"));
          if (expectedBundle === "classic" && hasClassic && !hasUno2) {
            return win;
          }
          if (expectedBundle === "uno2" && hasUno2 && !hasClassic) {
            return win;
          }
        } catch {
          // Page may still be navigating or transitioning; retry.
        }
      }
      return null;
    },
    timeoutMs,
    250,
  );

  return page;
}

async function assertBackendProcesses(electronPid, expected) {
  await waitForCondition(
    `backend processes release=${expected.release} uno2=${expected.uno2} hotkey=${expected.hotkey}`,
    () => {
      const procs = inspectChildProcesses(electronPid);
      return (
        procs.releaseServers.length === expected.release &&
        procs.uno2Servers.length === expected.uno2 &&
        (expected.hotkey === undefined || procs.hotkeyHelpers.length === expected.hotkey)
      );
    },
    10_000,
    200,
  );
  const finalProcs = inspectChildProcesses(electronPid);
  assert.equal(
    finalProcs.releaseServers.length,
    expected.release,
    `Expected ${expected.release} release server process(es), found ${finalProcs.releaseServers.length}`,
  );
  assert.equal(
    finalProcs.uno2Servers.length,
    expected.uno2,
    `Expected ${expected.uno2} Uno 2.0 server process(es), found ${finalProcs.uno2Servers.length}`,
  );
  if (expected.hotkey !== undefined) {
    assert.equal(
      finalProcs.hotkeyHelpers.length,
      expected.hotkey,
      `Expected ${expected.hotkey} hotkey helper process(es), found ${finalProcs.hotkeyHelpers.length}`,
    );
  }
}

async function expectSummonHandlersDisabled(page) {
  const result = await page.evaluate(async () => {
    try {
      await window.desktopBridge.summon.getState();
      return { rejected: false, message: null };
    } catch (error) {
      return {
        rejected: true,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });
  assert.equal(
    result.rejected,
    true,
    "Expected `window.desktopBridge.summon.getState()` to reject when Uno 2.0 is OFF",
  );
  assert.match(
    result.message ?? "",
    /No handler registered for 'desktop:summon-get-state'/i,
    `Unexpected error from disabled summon IPC: ${result.message}`,
  );
}

async function triggerBridgeSwitchAndWait(handle, page, targetEnabled) {
  // Note: during a real switch, main.ts navigates the main window to a
  // `data:text/html` transition screen before stopping the old server, so we
  // fire the IPC call without awaiting its promise inside page.evaluate and
  // surface any immediate non-switching response on `window.__e2eSwitchError`.
  await page.evaluate((next) => {
    window.__e2eSwitchFailure = null;
    void window.desktopBridge.uno2
      .requestSwitch(next, { when: "immediate" })
      .then((res) => {
        if (res && res.switched !== true) {
          window.__e2eSwitchFailure = JSON.stringify(res);
        }
      })
      .catch((error) => {
        window.__e2eSwitchFailure = error instanceof Error ? error.message : String(error);
      });
  }, targetEnabled);

  const expectedBundle = targetEnabled ? "uno2" : "classic";
  const nextPage = await waitForCondition(
    `switch to ${expectedBundle} UI (enabled=${targetEnabled})`,
    async () => {
      // Check if the switch immediately failed without navigating.
      try {
        if (!page.isClosed()) {
          const immediateFailure = await page.evaluate(() => window.__e2eSwitchFailure ?? null);
          if (immediateFailure) {
            throw new Error(`Switch request did not succeed: ${immediateFailure}`);
          }
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Switch request did not succeed:")) {
          throw error;
        }
        // Ignore context-destroyed while navigating through transition page.
      }

      for (const win of handle.electronApp.windows()) {
        if (win.isClosed()) continue;
        const url = win.url();
        if (
          !url.startsWith(handle.baseUrl) ||
          url.includes("#/summon") ||
          url.includes("/summon")
        ) {
          continue;
        }
        try {
          const check = await win.evaluate(async () => {
            const scripts = Array.from(
              document.querySelectorAll("script[src]"),
              (el) => el.getAttribute("src") ?? "",
            );
            const enabled = await window.desktopBridge?.uno2?.getEnabled?.();
            const res = await fetch("/api/orchestration/snapshot", {
              credentials: "same-origin",
            });
            return { scripts, enabled, snapshotStatus: res.status };
          });
          if (check.enabled !== targetEnabled || check.snapshotStatus !== 200) {
            continue;
          }
          const hasClassic = check.scripts.some((src) => src.includes("/assets/"));
          const hasUno2 = check.scripts.some((src) => src.includes("/assets2/"));
          if (expectedBundle === "uno2" && hasUno2 && !hasClassic) {
            return win;
          }
          if (expectedBundle === "classic" && hasClassic && !hasUno2) {
            return win;
          }
        } catch {
          // Still reloading.
        }
      }
      return null;
    },
    SWITCH_TIMEOUT_MS,
    250,
  );
  return nextPage;
}

async function dispatchOrchestrationCommand(page, command) {
  const res = await page.evaluate(async (payload) => {
    const response = await fetch("/api/orchestration/dispatch", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // keep raw text
    }
    return { status: response.status, text, json };
  }, command);
  assert.equal(
    res.status,
    200,
    `Orchestration command ${command.type} failed (${res.status}): ${res.text}`,
  );
  return res.json;
}

async function fetchOrchestrationSnapshot(page) {
  const res = await page.evaluate(async () => {
    const response = await fetch("/api/orchestration/snapshot", {
      credentials: "same-origin",
    });
    return { status: response.status, json: response.ok ? await response.json() : null };
  });
  assert.equal(res.status, 200, `GET /api/orchestration/snapshot failed with HTTP ${res.status}`);
  return res.json;
}

function writeStageVaultAccount(t3Home, account) {
  // Mirrors apps/desktop/src/stageLocalVault.ts (UWSV1 AES-256-GCM) so scenario (f)
  // exercises the real signed-in console probe without OS Keychain dependencies.
  const stateDir = join(t3Home, "userdata");
  mkdirSync(stateDir, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(join(stateDir, "stage-vault.key"), key, { mode: 0o600 });
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(account), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from("UWSV1", "ascii"), iv, tag, ciphertext]);
  writeFileSync(join(stateDir, "uno-account.bin"), payload, { mode: 0o600 });
}

function createTempBrokenServer2AppRoot(tempRoot) {
  const appRoot = join(tempRoot, "broken-app-root");
  mkdirSync(join(appRoot, "apps", "desktop"), { recursive: true });
  mkdirSync(join(appRoot, "apps", "server2", "dist"), { recursive: true });

  symlinkSync(join(repoRoot, "package.json"), join(appRoot, "package.json"));
  symlinkSync(join(repoRoot, "node_modules"), join(appRoot, "node_modules"));
  symlinkSync(join(repoRoot, "apps", "server"), join(appRoot, "apps", "server"));
  symlinkSync(join(repoRoot, "apps", "web"), join(appRoot, "apps", "web"));
  if (existsSync(join(repoRoot, "packages"))) {
    symlinkSync(join(repoRoot, "packages"), join(appRoot, "packages"));
  }

  // Copy dist-electron as real files so `__dirname` resolves inside `appRoot`
  // and `resolveAppRoot()` resolves `ROOT_DIR = Path.resolve(__dirname, "../../..")`
  // to `appRoot` rather than dereferencing back to the repo tree.
  cpSync(
    join(repoRoot, "apps/desktop/dist-electron"),
    join(appRoot, "apps/desktop/dist-electron"),
    {
      recursive: true,
    },
  );
  cpSync(join(repoRoot, "apps/desktop/package.json"), join(appRoot, "apps/desktop/package.json"));
  if (existsSync(join(repoRoot, "apps/desktop/node_modules"))) {
    symlinkSync(
      join(repoRoot, "apps/desktop/node_modules"),
      join(appRoot, "apps/desktop/node_modules"),
    );
  }
  if (existsSync(join(repoRoot, "apps/desktop/resources"))) {
    symlinkSync(join(repoRoot, "apps/desktop/resources"), join(appRoot, "apps/desktop/resources"));
  }

  // Keep server2 static dir valid so startup attempts to launch server2, while
  // replacing server2's entry with a stub that immediately crashes on boot.
  symlinkSync(
    join(repoRoot, "apps/server2/dist/client"),
    join(appRoot, "apps/server2/dist/client"),
  );
  const server2MarkerPath = join(tempRoot, "server2-ran.txt");
  writeFileSync(
    join(appRoot, "apps/server2/dist/bin.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(server2MarkerPath)}, \`started pid=\${process.pid} at \${new Date().toISOString()}\\n\`);\nconsole.error("E2E simulated server2 startup failure");\nprocess.exit(1);\n`,
    "utf8",
  );

  return join(appRoot, "apps/desktop/dist-electron/main.cjs");
}

function createFakeGeminiCli(tempRoot) {
  const binDir = join(tempRoot, "fake-bin");
  const geminiHome = join(tempRoot, "gemini-home");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(geminiHome, ".gemini"), { recursive: true });
  writeFileSync(join(geminiHome, ".gemini", "settings.json"), "{}\n", "utf8");

  const agentScriptPath = join(binDir, "fake-gemini-acp.mjs");
  const wrapperPath = join(binDir, "fake-gemini");
  const releaseFile = join(tempRoot, "release-turn.flag");

  // Modeled on apps/server/src/provider/testUtils/fakeGeminiAcpAgent.mjs, with
  // a release-file barrier inside `session/prompt` so the test deterministically
  // observes an in-progress turn without calling any real AI provider.
  writeFileSync(
    agentScriptPath,
    `import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
  process.stdout.write("0.70.0\\n");
  process.exit(0);
}

const send = (msg) => process.stdout.write(\`\${JSON.stringify({ jsonrpc: "2.0", ...msg })}\\n\`);
const update = (sessionId, sessionUpdate) =>
  send({ method: "session/update", params: { sessionId, update: sessionUpdate } });

let currentMode = "default";
let currentModel = "auto";
let cancelled = false;

const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
      mcpCapabilities: { http: false, sse: false },
    },
    authMethods: [{ id: "gemini-api-key", name: "Use Gemini API key" }],
  }),
  "session/new": () => ({
    sessionId: \`fake-gemini-\${Date.now()}\`,
    modes: {
      availableModes: [
        { id: "default", name: "default" },
        { id: "plan", name: "plan" },
      ],
      currentModeId: currentMode,
    },
    models: {
      availableModels: [{ modelId: "auto", name: "Auto" }],
      currentModelId: currentModel,
    },
  }),
  "session/set_mode": ({ modeId }) => {
    currentMode = modeId ?? currentMode;
    return {};
  },
  "session/set_model": ({ modelId }) => {
    currentModel = modelId ?? currentModel;
    return {};
  },
  "session/cancel": () => {
    cancelled = true;
    return {};
  },
  "session/prompt": async ({ sessionId }) => {
    const releasePath = process.env.E2E_RELEASE_TURN_FILE;
    const deadline = Date.now() + 25_000;
    while (!cancelled && Date.now() < deadline) {
      if (releasePath && existsSync(releasePath)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "fake gemini turn completed" },
    });
    return { stopReason: cancelled ? "cancelled" : "end_turn" };
  },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === undefined) return;
  const handler = handlers[msg.method];
  if (msg.id === undefined) {
    if (handler) {
      try {
        await handler(msg.params ?? {});
      } catch {
        // ignore notification errors
      }
    }
    return;
  }
  if (!handler) {
    send({ id: msg.id, error: { code: -32601, message: \`Method not found: \${msg.method}\` } });
    return;
  }
  try {
    send({ id: msg.id, result: await handler(msg.params ?? {}) });
  } catch (error) {
    send({ id: msg.id, error: { code: -32603, message: String(error) } });
  }
});
`,
    "utf8",
  );

  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec "${process.execPath}" "${agentScriptPath}" "$@"\n`,
    "utf8",
  );
  chmodSync(wrapperPath, 0o755);

  return { wrapperPath, geminiHome, releaseFile };
}

async function startConsoleStubServer() {
  let statusCode = 404;
  let responseBody = { error: "not_found" };
  const requests = [];

  const server = createHttpServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization ?? null,
    });
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(responseBody));
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setResponse(nextStatus, nextBody) {
      statusCode = nextStatus;
      responseBody = nextBody;
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

async function scenarioA_CleanStartOff() {
  const workspace = createIsolatedWorkspace("a-clean-off");
  const port = await pickFreePort();
  let handle = null;
  try {
    handle = await launchDesktopApp({ workspace, port, allowUno2: true });
    const page = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    assert.equal(
      await page.evaluate(() => window.desktopBridge.uno2.getEnabled()),
      false,
      "Expected Uno 2.0 switch to be OFF on clean start",
    );
    const state = await page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(state.enabled, false, "Expected state.enabled === false on clean start");

    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });

    const windows = handle.electronApp.windows();
    assert.equal(
      windows.length,
      1,
      `Expected only the main window when Uno 2.0 is OFF, found ${windows.length}: ${windows.map((w) => w.url()).join(", ")}`,
    );
    await expectSummonHandlersDisabled(page);
  } catch (error) {
    await dumpFailureDiagnostics("a-clean-off", [handle], workspace);
    throw error;
  } finally {
    await handle?.close();
    workspace.cleanup();
  }
}

async function scenarioB_EnableViaBridge() {
  const workspace = createIsolatedWorkspace("b-enable");
  const port = await pickFreePort();
  let handle = null;
  try {
    handle = await launchDesktopApp({ workspace, port, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });

    const uno2Page = await triggerBridgeSwitchAndWait(handle, classicPage, true);

    assert.equal(
      new URL(uno2Page.url()).searchParams.get("uno2First"),
      "1",
      `Expected first-enable query param uno2First=1, got URL: ${uno2Page.url()}`,
    );
    assert.equal(
      await uno2Page.evaluate(() => window.desktopBridge.uno2.getEnabled()),
      true,
      "Expected Uno 2.0 switch to be ON after bridge enable",
    );

    await assertBackendProcesses(handle.pid, { release: 0, uno2: 1 });

    // Verify 2.0 summon IPC is now registered (returns a state object).
    const summonState = await uno2Page.evaluate(() => window.desktopBridge.summon.getState());
    assert.equal(
      typeof summonState,
      "object",
      `Expected summon.getState() to succeed in Uno 2.0 mode, got: ${String(summonState)}`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("b-enable", [handle], workspace);
    throw error;
  } finally {
    await handle?.close();
    workspace.cleanup();
  }
}

async function scenarioC_ReturnToClassicPreservesChat() {
  const workspace = createIsolatedWorkspace("c-roundtrip");
  const port = await pickFreePort();
  const projectWorkspace = join(workspace.tempRoot, "project-dir");
  mkdirSync(projectWorkspace, { recursive: true });
  let handle = null;
  try {
    handle = await launchDesktopApp({ workspace, port, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    const idSuffix = randomUUID().slice(0, 8);
    const projectId = `proj-e2e-${idSuffix}`;
    const threadId = `thread-e2e-${idSuffix}`;
    const chatTitle = `Persistent E2E Chat ${idSuffix}`;
    const nowIso = new Date().toISOString();

    await dispatchOrchestrationCommand(classicPage, {
      type: "project.create",
      commandId: `cmd-proj-${idSuffix}`,
      projectId,
      title: "E2E Roundtrip Project",
      workspaceRoot: projectWorkspace,
      createdAt: nowIso,
    });
    await dispatchOrchestrationCommand(classicPage, {
      type: "thread.create",
      commandId: `cmd-thread-${idSuffix}`,
      threadId,
      projectId,
      title: chatTitle,
      modelSelection: { instanceId: "gemini", model: "auto" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: nowIso,
    });

    const beforeSnapshot = await fetchOrchestrationSnapshot(classicPage);
    assert.ok(
      beforeSnapshot.threads?.some((t) => t.id === threadId && t.title === chatTitle),
      `Created thread ${threadId} was not found in snapshot before switching`,
    );

    const uno2Page = await triggerBridgeSwitchAndWait(handle, classicPage, true);
    await assertBackendProcesses(handle.pid, { release: 0, uno2: 1 });
    const uno2Snapshot = await fetchOrchestrationSnapshot(uno2Page);
    assert.ok(
      uno2Snapshot.threads?.some((t) => t.id === threadId && t.title === chatTitle),
      `Thread ${threadId} was missing in snapshot after switching to Uno 2.0`,
    );

    const backToClassicPage = await triggerBridgeSwitchAndWait(handle, uno2Page, false);
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(backToClassicPage);

    const afterSnapshot = await fetchOrchestrationSnapshot(backToClassicPage);
    assert.ok(
      afterSnapshot.threads?.some((t) => t.id === threadId && t.title === chatTitle),
      `Thread ${threadId} (${chatTitle}) was missing after returning to classic mode`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("c-roundtrip", [handle], workspace);
    throw error;
  } finally {
    await handle?.close();
    workspace.cleanup();
  }
}

async function scenarioD_RestartWithSwitchOn() {
  const workspace = createIsolatedWorkspace("d-restart-on");
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;
  try {
    handle1 = await launchDesktopApp({ workspace, port: port1, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle1, { expectedBundle: "classic" });
    await triggerBridgeSwitchAndWait(handle1, classicPage, true);
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });
    await handle1.close();
    handle1 = null;

    const settingsPath = join(workspace.t3Home, "userdata", "desktop-settings.json");
    const persisted = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.equal(
      persisted.uno2Enabled,
      true,
      `Expected persisted uno2Enabled === true before restart, got: ${JSON.stringify(persisted)}`,
    );

    // Second launch on the same T3CODE_HOME must start directly into Uno 2.0.
    handle2 = await launchDesktopApp({ workspace, port: port2, allowUno2: true });
    const uno2Page = await waitForMainWindowReady(handle2, { expectedBundle: "uno2" });
    assert.equal(
      await uno2Page.evaluate(() => window.desktopBridge.uno2.getEnabled()),
      true,
      "Expected Uno 2.0 to remain enabled after restart",
    );
    await assertBackendProcesses(handle2.pid, { release: 0, uno2: 1 });
  } catch (error) {
    await dumpFailureDiagnostics("d-restart-on", [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}

async function scenarioE_ColdStartFallbackOnBrokenServer2() {
  const workspace = createIsolatedWorkspace("e-cold-fallback");
  const port = await pickFreePort();
  let handle = null;
  let brokenMainEntry = null;
  try {
    const settingsPath = join(workspace.t3Home, "userdata", "desktop-settings.json");
    writeFileSync(
      settingsPath,
      `${JSON.stringify(
        {
          uno2Enabled: true,
          uno2HasEverBeenEnabled: true,
          uno2FirstEnablePending: false,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    brokenMainEntry = createTempBrokenServer2AppRoot(workspace.tempRoot);
    handle = await launchDesktopApp({
      workspace,
      port,
      mainEntry: brokenMainEntry,
      allowUno2: true,
    });

    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });

    const state = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(
      state.enabled,
      false,
      `Expected automatic fallback to enabled=false, got state: ${JSON.stringify(state)}`,
    );
    assert.ok(
      typeof state.lastError === "string" && state.lastError.length > 0,
      `Expected non-empty state.lastError after server2 cold-start failure, got: ${JSON.stringify(state)}`,
    );

    const persisted = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.equal(persisted.uno2Enabled, false, "Expected desktop-settings.json uno2Enabled=false");
    assert.ok(
      typeof persisted.uno2LastFailureReason === "string" &&
        persisted.uno2LastFailureReason.length > 0,
      `Expected persisted uno2LastFailureReason in desktop-settings.json, got: ${JSON.stringify(persisted)}`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("e-cold-fallback", [handle], workspace, {
      rawProbeMainEntry: brokenMainEntry,
    });
    throw error;
  } finally {
    await handle?.close();
    workspace.cleanup();
  }
}

async function scenarioF_IneligibleRejected() {
  const workspace = createIsolatedWorkspace("f-ineligible");
  const port = await pickFreePort();
  const consoleStub = await startConsoleStubServer();
  let handle = null;
  try {
    writeStageVaultAccount(workspace.t3Home, {
      token: "e2e-denied-token",
      email: "e2e-denied@example.com",
      userId: 999001,
    });

    handle = await launchDesktopApp({
      workspace,
      port,
      allowUno2: false,
      extraEnv: {
        UNO_WORK_DEV_CONSOLE_URL: consoleStub.url,
      },
    });
    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    // 1. Console answers 404 (explicit denial).
    consoleStub.setResponse(404, { error: "not_found" });
    const eligible404 = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.getEligibility(),
    );
    assert.equal(eligible404, false, "Expected getEligibility() === false on console 404");

    const res404 = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.requestSwitch(true, { when: "immediate" }),
    );
    assert.equal(
      res404.enabled,
      false,
      `Expected enabled=false on 404, got: ${JSON.stringify(res404)}`,
    );
    assert.equal(
      res404.switched,
      false,
      `Expected switched=false on 404, got: ${JSON.stringify(res404)}`,
    );
    assert.equal(
      res404.blockedReason,
      "ineligible",
      `Expected blockedReason="ineligible" on 404, got: ${JSON.stringify(res404)}`,
    );

    // 2. Console answers 500 (server error must also deny).
    consoleStub.setResponse(500, { error: "internal_error" });
    const res500 = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.requestSwitch(true, { when: "immediate" }),
    );
    assert.equal(
      res500.enabled,
      false,
      `Expected enabled=false on 500, got: ${JSON.stringify(res500)}`,
    );
    assert.equal(
      res500.switched,
      false,
      `Expected switched=false on 500, got: ${JSON.stringify(res500)}`,
    );
    assert.equal(
      res500.blockedReason,
      "ineligible",
      `Expected blockedReason="ineligible" on 500, got: ${JSON.stringify(res500)}`,
    );

    assert.ok(
      consoleStub.requests.some((req) => req.url === "/api/v1/work/bots/health"),
      `Expected real eligibility probe to /api/v1/work/bots/health, recorded: ${JSON.stringify(consoleStub.requests)}`,
    );
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });
  } catch (error) {
    await dumpFailureDiagnostics("f-ineligible", [handle], workspace);
    throw error;
  } finally {
    await handle?.close();
    await consoleStub.close();
    workspace.cleanup();
  }
}

async function scenarioG_ActiveWorkWaitsBeforeSwitching() {
  const workspace = createIsolatedWorkspace("g-active-work");
  const port = await pickFreePort();
  const projectWorkspace = join(workspace.tempRoot, "project-dir");
  mkdirSync(projectWorkspace, { recursive: true });
  const fakeGemini = createFakeGeminiCli(workspace.tempRoot);

  // Pre-configure the fake Gemini binary path directly in server settings so
  // `syncShellEnvironment()` PATH changes cannot shadow it.
  writeFileSync(
    join(workspace.t3Home, "userdata", "settings.json"),
    `${JSON.stringify(
      {
        providers: {
          gemini: {
            enabled: true,
            binaryPath: fakeGemini.wrapperPath,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  let handle = null;
  try {
    handle = await launchDesktopApp({
      workspace,
      port,
      allowUno2: true,
      extraEnv: {
        GEMINI_API_KEY: "e2e-fake-gemini-key",
        GEMINI_CLI_HOME: fakeGemini.geminiHome,
        E2E_RELEASE_TURN_FILE: fakeGemini.releaseFile,
      },
    });
    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    const idSuffix = randomUUID().slice(0, 8);
    const projectId = `proj-busy-${idSuffix}`;
    const threadId = `thread-busy-${idSuffix}`;
    const nowIso = new Date().toISOString();

    await dispatchOrchestrationCommand(classicPage, {
      type: "project.create",
      commandId: `cmd-proj-${idSuffix}`,
      projectId,
      title: "E2E Active Work Project",
      workspaceRoot: projectWorkspace,
      createdAt: nowIso,
    });
    await dispatchOrchestrationCommand(classicPage, {
      type: "thread.create",
      commandId: `cmd-thread-${idSuffix}`,
      threadId,
      projectId,
      title: `Active Work Chat ${idSuffix}`,
      modelSelection: { instanceId: "gemini", model: "auto" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: nowIso,
    });
    await dispatchOrchestrationCommand(classicPage, {
      type: "thread.turn.start",
      commandId: `cmd-turn-${idSuffix}`,
      threadId,
      message: {
        messageId: `msg-${idSuffix}`,
        role: "user",
        text: "Hold turn open for active-work switch guard test",
        attachments: [],
      },
      modelSelection: { instanceId: "gemini", model: "auto" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: nowIso,
    });

    // Wait until the server orchestration snapshot reports this thread as working.
    await waitForCondition(
      `thread ${threadId} active session in orchestration snapshot`,
      async () => {
        const snapshot = await fetchOrchestrationSnapshot(classicPage);
        const thread = snapshot.threads?.find((t) => t.id === threadId);
        const session = thread?.session;
        return Boolean(
          session &&
          (session.status === "starting" ||
            session.status === "running" ||
            session.activeTurnId != null),
        );
      },
      25_000,
      250,
    );

    // 1. Immediate switch must be blocked without stopping the release server.
    const immediateRes = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.requestSwitch(true, { when: "immediate" }),
    );
    assert.equal(
      immediateRes.enabled,
      false,
      `Expected immediate switch to stay classic while chat is working: ${JSON.stringify(immediateRes)}`,
    );
    assert.equal(immediateRes.switched, false);
    assert.equal(
      immediateRes.blockedReason,
      "active-chats",
      `Expected blockedReason="active-chats", got: ${JSON.stringify(immediateRes)}`,
    );
    assert.ok(
      (immediateRes.activeChats ?? 0) >= 1,
      `Expected activeChats >= 1, got: ${JSON.stringify(immediateRes)}`,
    );
    assert.equal(immediateRes.waiting, false);
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });

    // 2. Requesting `when: "wait"` must enter the waiting (`pendingSwitch`) state.
    const waitRes = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.requestSwitch(true, { when: "wait" }),
    );
    assert.equal(waitRes.enabled, false);
    assert.equal(waitRes.switched, false);
    assert.equal(waitRes.blockedReason, "active-chats");
    assert.equal(
      waitRes.waiting,
      true,
      `Expected waiting=true for deferred switch, got: ${JSON.stringify(waitRes)}`,
    );

    const waitingState = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(waitingState.enabled, false);
    assert.equal(
      waitingState.pendingSwitch?.targetEnabled,
      true,
      `Expected pendingSwitch.targetEnabled=true, got: ${JSON.stringify(waitingState)}`,
    );
    assert.ok(
      (waitingState.pendingSwitch?.activeChats ?? 0) >= 1,
      `Expected pendingSwitch.activeChats >= 1, got: ${JSON.stringify(waitingState)}`,
    );
    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });

    // 3. Release the fake turn and verify Electron automatically finishes the switch to 2.0.
    writeFileSync(fakeGemini.releaseFile, "release\n", "utf8");

    const uno2Page = await waitForMainWindowReady(handle, {
      expectedBundle: "uno2",
      timeoutMs: SWITCH_TIMEOUT_MS,
    });
    const finalState = await uno2Page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(finalState.enabled, true, "Expected Uno 2.0 enabled after turn completed");
    assert.equal(
      finalState.pendingSwitch,
      undefined,
      `Expected pendingSwitch cleared after switch completed, got: ${JSON.stringify(finalState)}`,
    );
    await assertBackendProcesses(handle.pid, { release: 0, uno2: 1 });
  } catch (error) {
    await dumpFailureDiagnostics("g-active-work", [handle], workspace);
    throw error;
  } finally {
    // Always release the fake agent in case the test failed before step 3.
    try {
      writeFileSync(fakeGemini.releaseFile, "cleanup\n", "utf8");
    } catch {
      // ignore
    }
    await handle?.close();
    workspace.cleanup();
  }
}

// ---------------------------------------------------------------------------
// Runner with global timeout and guaranteed cleanup
// ---------------------------------------------------------------------------

const SCENARIOS = [
  [
    "a",
    "clean start (switch OFF, release server, no server2/hotkey/summon)",
    scenarioA_CleanStartOff,
  ],
  [
    "b",
    "enable via window.desktopBridge.uno2 (server2 up, release server stopped)",
    scenarioB_EnableViaBridge,
  ],
  [
    "c",
    "return to classic mode (pre-switch chat preserved)",
    scenarioC_ReturnToClassicPreservesChat,
  ],
  ["d", "restart with switch ON (boots directly into 2.0)", scenarioD_RestartWithSwitchOn],
  [
    "e",
    "cold start with broken server2 (auto-fallback to classic + lastError)",
    scenarioE_ColdStartFallbackOnBrokenServer2,
  ],
  [
    "f",
    "ineligible account / console error (switch rejected, stays classic)",
    scenarioF_IneligibleRejected,
  ],
  [
    "g",
    "active chat work (blocked -> pendingSwitch wait -> switches on finish)",
    scenarioG_ActiveWorkWaitsBeforeSwitching,
  ],
];

async function cleanupAll() {
  for (const handle of Array.from(activeApps)) {
    await handle.close().catch(() => undefined);
  }
  for (const dir of Array.from(tempDirsToClean)) {
    rmSync(dir, { recursive: true, force: true });
    tempDirsToClean.delete(dir);
  }
}

const globalWatchdog = setTimeout(() => {
  console.error(
    `[uno2-electron-e2e] FATAL: global timeout (${GLOBAL_TIMEOUT_MS}ms) exceeded; killing remaining apps.`,
  );
  for (const handle of Array.from(activeApps)) {
    forceKillProcessTree(handle.pid);
  }
  process.exit(1);
}, GLOBAL_TIMEOUT_MS);
globalWatchdog.unref();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    console.error(`[uno2-electron-e2e] received ${signal}; cleaning up...`);
    for (const handle of Array.from(activeApps)) {
      forceKillProcessTree(handle.pid);
    }
    process.exit(1);
  });
}

const requestedFilter = process.env.UNO2_E2E_ONLY?.trim().toLowerCase();
const selectedScenarios = requestedFilter
  ? SCENARIOS.filter(([id]) => requestedFilter.split(",").includes(id))
  : SCENARIOS;

const results = [];
let failed = 0;

try {
  for (const [id, title, fn] of selectedScenarios) {
    const startedAt = Date.now();
    console.log(`\n[uno2-electron-e2e] (${id}) START: ${title}`);
    try {
      await fn();
      const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(1);
      console.log(`[uno2-electron-e2e] (${id}) PASS (${elapsedS}s): ${title}`);
      results.push({ id, title, status: "PASS", elapsedS });
    } catch (error) {
      failed += 1;
      const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(1);
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`[uno2-electron-e2e] (${id}) FAIL (${elapsedS}s): ${title}\n${message}`);
      results.push({ id, title, status: "FAIL", elapsedS, error: message });
    }
  }
} finally {
  clearTimeout(globalWatchdog);
  await cleanupAll();
}

console.log("\n=== Uno2 Switch Electron E2E Summary ===");
for (const row of results) {
  console.log(`  (${row.id}) ${row.status} [${row.elapsedS}s] ${row.title}`);
}

if (failed > 0) {
  process.exitCode = 1;
}
