#!/usr/bin/env node
/**
 * Real-Electron end-to-end verification of the restart-only Uno Work 2.0
 * desktop switch (`apps/desktop/dist-electron/main.cjs`).
 *
 * Launches the built Electron app via Playwright `_electron.launch` in `stage`
 * flavor with an isolated temporary `T3CODE_HOME` and Chromium profile per
 * scenario (never touching user data):
 *
 *   (a)  Clean start (switch OFF): classic UI (`/assets/`), release `apps/server`
 *        running, `apps/server2` and `uno-hotkey-helper` not running, Quick Bar
 *        (`summon`) window & IPC handlers not registered.
 *   (b)  Enable via real `window.desktopBridge.uno2`: `setEnabled(true)` returns
 *        `restartRequired: true`, current launch stays classic; after restart
 *        (`uno2.restart()` / relaunch) boots into 2.0 UI (`/assets2/`,
 *        `uno2First=1`), `apps/server2` running, release server not running.
 *   (c)  Return to classic: `setEnabled(false)` -> restart -> classic mode with
 *        summon IPC removed and chat created before enabling still intact.
 *   (d1) Server 2.0 fails to start (crashes AFTER draining bootstrap fd 3):
 *        restarts into classic mode, window opens, switch OFF, `lastError`
 *        persisted, subsequent launch does not loop.
 *   (d2) Server 2.0 fails to start (crashes BEFORE reading bootstrap fd 3):
 *        same recovery expectations as (d1).
 *   (e)  Ineligible account (console stub returns 404, 500, and 200 HTML):
 *        `getEligibility() === false`, `setEnabled(true)` rejected, stays classic.
 *   (f)  Eligibility revoked while 2.0 is running: 404 and 502 keep 2.0 running;
 *        403 JSON shows revocation dialog and restarts into classic mode.
 *   (g)  Clean quit 5 s after 2.0 first render (inside the 15 s stability window):
 *        startup marker cleared, next launch stays in 2.0.
 *   (h)  Force-kill (`SIGKILL`) 5 s after 2.0 first render: startup marker left
 *        behind, next launch falls back to classic mode with `lastError`.
 *
 * Run locally after `bun run build:desktop`:
 *   node scripts/uno2-switch-electron-e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createBrokenServer2PackagedCopy,
  createTempBrokenServer2AppRoot,
  detectPackagedFlavor,
  parsePackagedExecutableArg,
  resolvePackagedAppLayout,
  runPackagedReleaseSmokeScenario,
  verifyPackagedAppContents,
} from "./lib/uno2-packaged-e2e.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const rawPackagedExecutable = parsePackagedExecutableArg(process.argv);
const packagedLayout = rawPackagedExecutable
  ? resolvePackagedAppLayout(rawPackagedExecutable)
  : null;
const isPackagedMode = packagedLayout !== null;
const packagedFlavor = packagedLayout ? detectPackagedFlavor(packagedLayout) : null;

const desktopMainEntry = join(repoRoot, "apps/desktop/dist-electron/main.cjs");
const desktopPreloadEntry = join(repoRoot, "apps/desktop/dist-electron/preload.cjs");
const macosHotkeyHelperBinary = join(
  repoRoot,
  "apps/desktop/dist-electron/native/uno-hotkey-helper",
);
const releaseServerEntry = join(repoRoot, "apps/server/dist/bin.mjs");
const releaseClientIndex = join(repoRoot, "apps/server/dist/client/index.html");
const uno2ServerEntry = join(repoRoot, "apps/server2/dist/bin.mjs");
const uno2ClientIndex = join(repoRoot, "apps/server2/dist/client/index.html");

if (!isPackagedMode) {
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
  if (process.platform === "darwin" && process.env.UNO_REQUIRE_HOTKEY_HELPER === "1") {
    if (!existsSync(macosHotkeyHelperBinary)) {
      throw new Error(
        `Missing macOS hotkey helper binary: ${macosHotkeyHelperBinary}. Run \`UNO_REQUIRE_HOTKEY_HELPER=1 bun run build:desktop\` first.`,
      );
    }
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
const electronExecutablePath = packagedLayout
  ? packagedLayout.executablePath
  : resolveElectronExecutable();

const GLOBAL_TIMEOUT_MS = 10 * 60_000;
const WINDOW_READY_TIMEOUT_MS = 60_000;
const PROCESS_EXIT_TIMEOUT_MS = 25_000;
const RELAUNCH_DETECT_TIMEOUT_MS = process.platform === "win32" ? 30_000 : 18_000;
const BACKEND_PROCESS_TIMEOUT_MS = process.platform === "win32" ? 20_000 : 12_000;
const STABILITY_WAIT_MS = 5_000;
const UNO2_GRANT_TTL_MS = 24 * 60 * 60 * 1000;
const syncSleepView = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(syncSleepView, 0, 0, ms);
}

const logDir = process.env.UNO2_E2E_LOG_DIR?.trim() || null;
if (logDir) {
  mkdirSync(logDir, { recursive: true });
}

const activeApps = new Set();
const activeRelaunchedPids = new Set();
const tempDirsToClean = new Set();
const relaunchRecords = [];
let defaultConsoleStub = null;

function sleep(ms) {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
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
    try {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 16 * 1024 * 1024,
        },
      ).trim();
      if (!output) return [];
      const parsed = JSON.parse(output);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      return items
        .filter((item) => item && typeof item.ProcessId === "number")
        .map((item) => ({
          pid: item.ProcessId,
          ppid: typeof item.ParentProcessId === "number" ? item.ParentProcessId : 0,
          args: typeof item.CommandLine === "string" ? item.CommandLine : "",
        }));
    } catch {
      return [];
    }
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
  const normalizeArgs = (args) => args.replaceAll("\\", "/");
  const releaseServers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("apps/server/dist/bin.mjs"),
  );
  const uno2Servers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("apps/server2/dist/bin.mjs"),
  );
  const hotkeyHelpers = descendants.filter((proc) =>
    normalizeArgs(proc.args).includes("uno-hotkey-helper"),
  );
  const renderers = descendants.filter((proc) => proc.args.includes("--type=renderer"));
  return { descendants, releaseServers, uno2Servers, hotkeyHelpers, renderers };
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
  if (process.platform === "win32") {
    const descendants = listDescendantProcesses(rootPid).map((proc) => proc.pid);
    try {
      execFileSync("taskkill", ["/PID", String(rootPid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // Already exited.
    }
    for (const pid of descendants) {
      if (!isPidAlive(pid)) continue;
      try {
        execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // Already exited.
      }
    }
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && [rootPid, ...descendants].some((pid) => isPidAlive(pid))) {
      sleepSync(100);
    }
    return;
  }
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
    sleepSync(100);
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

/**
 * Sends SIGKILL immediately (never SIGTERM) to the main Electron process and
 * every descendant so clean shutdown handlers (`will-quit`, `SIGTERM`) cannot
 * run — reproducing a crash or forced termination.
 */
function hardKillProcessTree(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  if (process.platform === "win32") {
    forceKillProcessTree(rootPid);
    return;
  }
  const pids = [rootPid, ...listDescendantProcesses(rootPid).map((proc) => proc.pid)];
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline && pids.some((pid) => isPidAlive(pid))) {
    sleepSync(50);
  }
}

/**
 * Cleanly stops an Electron main process via SIGTERM (or WM_CLOSE on Windows)
 * so `main.ts`'s shutdown handler clears `uno2-starting` and stops its backend
 * child, escalating to `forceKillProcessTree` only if it fails to exit in time.
 */
async function gracefulStopRelaunchedProcess(rootPid) {
  activeRelaunchedPids.delete(rootPid);
  if (!isPidAlive(rootPid)) return;
  if (process.platform === "win32") {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && isPidAlive(rootPid)) {
      try {
        execFileSync("taskkill", ["/PID", String(rootPid)], { stdio: "ignore" });
      } catch {
        // Window may not be ready yet or process already exited.
      }
      await sleep(400);
    }
    const childDeadline = Date.now() + 2_000;
    while (Date.now() < childDeadline && listDescendantProcesses(rootPid).length > 0) {
      await sleep(200);
    }
    if (isPidAlive(rootPid) || listDescendantProcesses(rootPid).length > 0) {
      console.warn(
        `[uno2-electron-e2e] gracefulStopRelaunchedProcess: pid=${rootPid} did not exit cleanly on WM_CLOSE; escalating to forceKillProcessTree`,
      );
      forceKillProcessTree(rootPid);
    }
    return;
  }
  try {
    process.kill(rootPid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && isPidAlive(rootPid)) {
    await sleep(150);
  }
  if (isPidAlive(rootPid) || listDescendantProcesses(rootPid).length > 0) {
    forceKillProcessTree(rootPid);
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
  const winAppData = join(tempRoot, "appdata-roaming");
  const winLocalAppData = join(tempRoot, "appdata-local");
  mkdirSync(join(t3Home, "userdata"), { recursive: true });
  mkdirSync(xdgConfigHome, { recursive: true });
  mkdirSync(xdgCacheHome, { recursive: true });
  if (process.platform === "darwin") {
    mkdirSync(join(macHome, "Library", "Application Support"), { recursive: true });
  }
  if (process.platform === "win32") {
    mkdirSync(winAppData, { recursive: true });
    mkdirSync(winLocalAppData, { recursive: true });
  }
  return {
    tempRoot,
    t3Home,
    xdgConfigHome,
    xdgCacheHome,
    macHome,
    winAppData,
    winLocalAppData,
    settingsPath: join(t3Home, "userdata", "desktop-settings.json"),
    markerPath: join(t3Home, "userdata", "uno2-starting"),
    cleanup() {
      tempDirsToClean.delete(tempRoot);
      try {
        rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      } catch (error) {
        console.warn(
          `[uno2-electron-e2e] warning: could not fully remove temp dir ${tempRoot}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
}

function writeStageVaultAccount(t3Home, account) {
  // Mirrors apps/desktop/src/stageLocalVault.ts (UWSV1 AES-256-GCM) so E2E
  // exercises signed-in eligibility & account binding without OS Keychain UI.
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

function seedSignedInAccount(workspace, { userId = 999100, email = "e2e@example.com" } = {}) {
  const token = `e2e-token-${userId}-${randomUUID().slice(0, 8)}`;
  writeStageVaultAccount(workspace.t3Home, { token, email, userId });
  return { userId, accountId: `user:${userId}`, email, token };
}

function seedEnabledUno2Settings(workspace, accountId, { firstEnablePending = false } = {}) {
  const now = Date.now();
  writeFileSync(
    workspace.settingsPath,
    `${JSON.stringify(
      {
        uno2Enabled: true,
        uno2HasEverBeenEnabled: true,
        uno2FirstEnablePending: firstEnablePending,
        uno2EligibilityGrant: {
          accountId,
          verifiedAt: now - 1_000,
          expiresAt: now + UNO2_GRANT_TTL_MS,
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function readDesktopSettings(workspace) {
  if (!existsSync(workspace.settingsPath)) return null;
  try {
    return JSON.parse(readFileSync(workspace.settingsPath, "utf8"));
  } catch {
    return null;
  }
}

async function dumpFailureDiagnostics(label, handles, workspace, extraNotes = []) {
  const lines = [];
  const push = (text) => {
    lines.push(text);
    console.error(text);
  };

  for (const note of extraNotes) {
    push(`[${label}] ${note}`);
  }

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
    if (proc.exitCode === null && proc.signalCode === null && isPidAlive(handle.pid)) {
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
    } else {
      mainEval = { alive: false, exited: true };
    }
    push(
      `\n[${label}] Launch #${index + 1} state: pid=${handle.pid} exitCode=${proc.exitCode} signal=${proc.signalCode} tag=${handle.tag} port=${handle.port} mainEval=${JSON.stringify(mainEval)} windows=${JSON.stringify(windowUrls)} releaseServers=${procs.releaseServers.length} uno2Servers=${procs.uno2Servers.length} hotkeyHelpers=${procs.hotkeyHelpers.length} descendants=${procs.descendants.length}`,
    );
    for (const d of procs.descendants) {
      push(`  descendant pid=${d.pid} ppid=${d.ppid} args=${d.args.slice(0, 220)}`);
    }
    const rawConsole = handle.getConsoleLogs().trim();
    if (rawConsole) {
      const tail = rawConsole.length > 6_000 ? rawConsole.slice(-6_000) : rawConsole;
      push(`\n[${label}] Electron main console tail (launch #${index + 1}):\n${tail}`);
    }
    const raw = handle.getLogs().trim();
    if (raw) {
      const tail = raw.length > 6_000 ? raw.slice(-6_000) : raw;
      push(`\n[${label}] Electron stdio tail (launch #${index + 1}):\n${tail}`);
    }
  }

  push(`[${label}] uno2-starting exists: ${existsSync(workspace.markerPath)}`);
  if (existsSync(workspace.settingsPath)) {
    try {
      push(
        `\n[${label}] desktop-settings.json:\n${readFileSync(workspace.settingsPath, "utf8").trim()}`,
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
        const tail = content.length > 6_000 ? content.slice(-6_000) : content;
        push(`\n[${label}] ${fileName} tail:\n${tail}`);
      }
    } catch {
      // ignore
    }
  }

  if (logDir) {
    try {
      const safeName = label.replace(/[^a-zA-Z0-9._-]+/g, "_");
      writeFileSync(join(logDir, `${safeName}-failure.log`), `${lines.join("\n")}\n`, "utf8");
    } catch {
      // ignore artifact log write error
    }
  }
}

async function launchDesktopApp({
  workspace,
  port,
  mainEntry = desktopMainEntry,
  executablePath = electronExecutablePath,
  flavor = isPackagedMode ? packagedFlavor : "stage",
  allowUno2 = flavor === "stage",
  extraEnv = {},
  extraArgs = [],
}) {
  const env = { ...process.env };
  delete env.VITE_DEV_SERVER_URL;
  delete env.VITE_DEV_SERVER_URL_2;
  delete env.UNO_WORK_DESKTOP_FLAVOR;
  delete env.UNO_WORK_STAGE_NO_KEYCHAIN;
  delete env.UNO_WORK_ALLOW_UNO2;
  delete env.UNO_WORK_DEV_CONSOLE_URL;
  delete env.UNO_WORK_LOCAL_BOTS_URL;
  delete env.UNO_WORK_STAGE_BOTS_CONFIG_FILE;

  Object.assign(env, {
    T3CODE_HOME: workspace.t3Home,
    T3CODE_PORT: String(port),
    UNO_WORK_TELEMETRY_ENABLED: "0",
    ELECTRON_ENABLE_LOGGING: "1",
    ...(flavor === "stage"
      ? {
          ...(!isPackagedMode ? { UNO_WORK_DESKTOP_FLAVOR: "stage" } : {}),
          UNO_WORK_STAGE_NO_KEYCHAIN: "1",
          ...(allowUno2 ? { UNO_WORK_ALLOW_UNO2: "1" } : {}),
        }
      : {}),
    ...(defaultConsoleStub ? { UNO_WORK_DEV_CONSOLE_URL: defaultConsoleStub.url } : {}),
    ...(process.platform === "linux"
      ? {
          XDG_CONFIG_HOME: workspace.xdgConfigHome,
          XDG_CACHE_HOME: workspace.xdgCacheHome,
        }
      : {}),
    ...(process.platform === "darwin" ? { HOME: workspace.macHome } : {}),
    ...(process.platform === "win32"
      ? {
          APPDATA: workspace.winAppData,
          LOCALAPPDATA: workspace.winLocalAppData,
        }
      : {}),
    ...extraEnv,
  });

  const tag = `uno2e2e-${randomUUID().slice(0, 12)}`;
  const args = [
    ...(!isPackagedMode ? [mainEntry] : []),
    `--e2e-tag=${tag}`,
    ...(process.platform === "linux"
      ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
      : []),
    ...extraArgs,
  ];

  const logs = [];
  const consoleLogs = [];
  const electronApp = await electronLauncher.launch({
    executablePath,
    args,
    env,
    timeout: WINDOW_READY_TIMEOUT_MS,
  });
  electronApp.on("console", (msg) => {
    consoleLogs.push(`[console.${msg.type()}] ${msg.text()}\n`);
    if (consoleLogs.length > 600) {
      consoleLogs.shift();
    }
  });
  const childProcess = electronApp.process();
  const pid = childProcess.pid;
  const recordLog = (stream, chunk) => {
    const text = String(chunk);
    logs.push(`[${stream}] ${text}`);
    if (logs.length > 600) {
      logs.shift();
    }
  };
  childProcess.stdout?.on("data", (chunk) => recordLog("stdout", chunk));
  childProcess.stderr?.on("data", (chunk) => recordLog("stderr", chunk));

  let mainArgv = null;
  try {
    mainArgv = await Promise.race([
      electronApp.evaluate(() => process.argv),
      sleep(10_000).then(() => null),
    ]);
  } catch {
    mainArgv = null;
  }

  const handle = {
    electronApp,
    pid,
    port,
    tag,
    mainArgv,
    baseUrl: `http://127.0.0.1:${port}`,
    getLogs: () => logs.join(""),
    getConsoleLogs: () => consoleLogs.join(""),
    async close() {
      activeApps.delete(handle);
      if (childProcess.exitCode === null && childProcess.signalCode === null && isPidAlive(pid)) {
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
      }
      forceKillProcessTree(pid);
    },
    async closeWithoutTerm() {
      activeApps.delete(handle);
      hardKillProcessTree(pid);
    },
  };
  activeApps.add(handle);
  return handle;
}

async function waitForProcessExit(handle, timeoutMs = PROCESS_EXIT_TIMEOUT_MS) {
  const proc = handle.electronApp.process();
  await waitForCondition(
    `Electron process pid=${handle.pid} exit`,
    () => proc.exitCode !== null || proc.signalCode !== null || !isPidAlive(handle.pid),
    timeoutMs,
    150,
  );
  activeApps.delete(handle);
  return { exitCode: proc.exitCode, signalCode: proc.signalCode };
}

async function waitForMainWindowReady(
  handle,
  { expectedBundle, timeoutMs = WINDOW_READY_TIMEOUT_MS },
) {
  const { electronApp, baseUrl } = handle;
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
    BACKEND_PROCESS_TIMEOUT_MS,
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
  return finalProcs;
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

function findRelaunchedElectronProcess(oldPid, tag, port) {
  const portFlag = `--uno2-port=${port}`;
  const tagFlag = `--e2e-tag=${tag}`;
  const all = listAllProcesses();
  return (
    all.find(
      (proc) =>
        proc.pid !== oldPid &&
        !proc.args.includes("--type=") &&
        (proc.args.includes(portFlag) || proc.args.includes(tagFlag)),
    ) ?? null
  );
}

async function probeHttpBundle(port, expectedBundle) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const hasClassic = html.includes("/assets/");
    const hasUno2 = html.includes("/assets2/");
    if (expectedBundle === "uno2" && hasUno2 && !hasClassic) {
      return { status: res.status, bundle: "uno2" };
    }
    if (expectedBundle === "classic" && hasClassic && !hasUno2) {
      return { status: res.status, bundle: "classic" };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Waits for `handle` to exit after a real `restartForMode(...)`, observes
 * whether Electron's `app.relaunch` actually brings up a live relaunched
 * process with the expected backend and HTML bundle, verifies its args & child
 * processes, and then stops it cleanly if `stopAfterVerify` is true so the
 * caller can attach Playwright to verify renderer/bridge state.
 */
async function observeRealRelaunch({
  scenarioId,
  handle,
  expectedBundle,
  expectSafeArg,
  stopAfterVerify = true,
}) {
  const exit = await waitForProcessExit(handle, PROCESS_EXIT_TIMEOUT_MS);
  assert.equal(
    exit.exitCode,
    0,
    `Expected clean exit (code 0) during mode restart, got code=${exit.exitCode} signal=${exit.signalCode}`,
  );

  let relaunchedProc = null;
  let httpResult = null;
  let childProcs = null;
  let fallbackReason = null;

  const deadline = Date.now() + RELAUNCH_DETECT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const candidate = findRelaunchedElectronProcess(handle.pid, handle.tag, handle.port);
    if (candidate) {
      relaunchedProc = candidate;
      activeRelaunchedPids.add(candidate.pid);
      const httpProbe = await probeHttpBundle(handle.port, expectedBundle);
      const children = inspectChildProcesses(candidate.pid);
      const expectedRelease = expectedBundle === "classic" ? 1 : 0;
      const expectedUno2 = expectedBundle === "uno2" ? 1 : 0;
      if (
        httpProbe &&
        children.releaseServers.length === expectedRelease &&
        children.uno2Servers.length === expectedUno2 &&
        (expectedBundle === "uno2" || children.hotkeyHelpers.length === 0)
      ) {
        httpResult = httpProbe;
        childProcs = children;
        break;
      }
    }
    await sleep(250);
  }

  let verified = false;
  if (relaunchedProc && httpResult && childProcs) {
    const hasPortArg = relaunchedProc.args.includes(`--uno2-port=${handle.port}`);
    const hasSafeArg = relaunchedProc.args.includes("--uno2-safe");
    assert.equal(
      hasPortArg,
      true,
      `Expected relaunched Electron process to include --uno2-port=${handle.port}, args: ${relaunchedProc.args}`,
    );
    if (expectSafeArg !== undefined) {
      assert.equal(
        hasSafeArg,
        expectSafeArg,
        `Expected relaunched Electron process --uno2-safe=${expectSafeArg}, args: ${relaunchedProc.args}`,
      );
    }
    verified = true;
    const record = {
      scenarioId,
      mode: "real-relaunch",
      pid: relaunchedProc.pid,
      port: handle.port,
      expectedBundle,
      hasPortArg,
      hasSafeArg,
      rendererCount: childProcs.renderers.length,
      releaseServers: childProcs.releaseServers.length,
      uno2Servers: childProcs.uno2Servers.length,
      hotkeyHelpers: childProcs.hotkeyHelpers.length,
    };
    relaunchRecords.push(record);
    console.log(`[uno2-electron-e2e] (${scenarioId}) real app.relaunch VERIFIED:`, record);
    if (stopAfterVerify) {
      await gracefulStopRelaunchedProcess(relaunchedProc.pid);
    }
  } else {
    if (relaunchedProc) {
      fallbackReason = `relaunched pid=${relaunchedProc.pid} did not reach ready ${expectedBundle} HTTP+backend within ${RELAUNCH_DETECT_TIMEOUT_MS}ms (alive=${isPidAlive(relaunchedProc.pid)})`;
      await gracefulStopRelaunchedProcess(relaunchedProc.pid);
    } else {
      fallbackReason = `no relaunched Electron process observed within ${RELAUNCH_DETECT_TIMEOUT_MS}ms under Playwright (launch1 argv=${JSON.stringify(handle.mainArgv?.slice(0, 6) ?? null)})`;
    }
    const record = {
      scenarioId,
      mode: "fallback-reopen",
      expectedBundle,
      reason: fallbackReason,
    };
    relaunchRecords.push(record);
    console.log(
      `[uno2-electron-e2e] (${scenarioId}) real app.relaunch not active under Playwright -> falling back to fresh launch on same T3CODE_HOME: ${fallbackReason}`,
    );
  }

  return { verified, relaunchedPid: relaunchedProc?.pid ?? null, fallbackReason };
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

async function startConsoleStubServer({
  defaultBotsStatus = 404,
  defaultBotsBody = JSON.stringify({ error: "not_found" }),
  defaultBotsContentType = "application/json",
} = {}) {
  let statusCode = defaultBotsStatus;
  let contentType = defaultBotsContentType;
  let responseBody = defaultBotsBody;
  const requests = [];

  const server = createHttpServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization ?? null,
    });
    if (req.url === "/api/v1/work/bots/health") {
      res.writeHead(statusCode, { "Content-Type": contentType });
      res.end(responseBody);
      return;
    }
    // Keep non-bots console routes (e.g. /auth/me, /api/v1/boxes) returning
    // 200 JSON so background UI polls never trigger 401 token wipe or leak
    // traffic to production console.uno.place.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, boxes: [], sites: [], chats: [] }));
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
    setJsonResponse(nextStatus, nextJson) {
      statusCode = nextStatus;
      contentType = "application/json";
      responseBody = JSON.stringify(nextJson);
    },
    setRawResponse(nextStatus, nextBody, nextContentType) {
      statusCode = nextStatus;
      contentType = nextContentType;
      responseBody = nextBody;
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

// ---------------------------------------------------------------------------
// Scenarios (a - h, matching Russian а - з)
// ---------------------------------------------------------------------------

async function scenarioA_CleanStartOff() {
  const workspace = createIsolatedWorkspace("a-clean-off");
  const port = await pickFreePort();
  let handle = null;
  try {
    handle = await launchDesktopApp({ workspace, port, allowUno2: true });
    const page = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    const state = await page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.deepEqual(
      state,
      { enabled: false, restartRequired: false, lastError: null },
      `Expected clean classic state, got: ${JSON.stringify(state)}`,
    );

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

async function scenarioB_EnableAndRestart() {
  const workspace = createIsolatedWorkspace("b-enable-restart");
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  seedSignedInAccount(workspace, { userId: 999010 });
  let handle1 = null;
  let handle2 = null;
  try {
    handle1 = await launchDesktopApp({ workspace, port: port1, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle1, { expectedBundle: "classic" });
    await assertBackendProcesses(handle1.pid, { release: 1, uno2: 0, hotkey: 0 });

    // Enabling writes choice and requests restart without changing current run.
    const nextState = await classicPage.evaluate(() => window.desktopBridge.uno2.setEnabled(true));
    assert.deepEqual(
      nextState,
      { enabled: true, restartRequired: true, lastError: null },
      `Expected restartRequired=true after setEnabled(true), got: ${JSON.stringify(nextState)}`,
    );

    const stillClassicState = await classicPage.evaluate(() =>
      window.desktopBridge.uno2.getState(),
    );
    assert.equal(stillClassicState.enabled, true);
    assert.equal(stillClassicState.restartRequired, true);
    await assertBackendProcesses(handle1.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(classicPage);

    // Trigger real bridge restart.
    await classicPage.evaluate(() => {
      void window.desktopBridge.uno2.restart();
    });
    await observeRealRelaunch({
      scenarioId: "b",
      handle: handle1,
      expectedBundle: "uno2",
      expectSafeArg: false,
      stopAfterVerify: true,
    });
    handle1 = null;

    // Verify full renderer + bridge state in 2.0 on the same T3CODE_HOME.
    handle2 = await launchDesktopApp({ workspace, port: port2, allowUno2: true });
    const uno2Page = await waitForMainWindowReady(handle2, { expectedBundle: "uno2" });

    assert.equal(
      new URL(uno2Page.url()).searchParams.get("uno2First"),
      "1",
      `Expected first-enable query param uno2First=1, got URL: ${uno2Page.url()}`,
    );
    const uno2State = await uno2Page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.deepEqual(
      uno2State,
      { enabled: true, restartRequired: false, lastError: null },
      `Expected active Uno 2.0 state after restart, got: ${JSON.stringify(uno2State)}`,
    );

    const procs = await assertBackendProcesses(handle2.pid, { release: 0, uno2: 1 });
    console.log(
      `[uno2-electron-e2e] (b) Uno 2.0 active processes: uno2=${procs.uno2Servers.length} release=${procs.releaseServers.length} hotkey=${procs.hotkeyHelpers.length}`,
    );

    const summonState = await uno2Page.evaluate(() => window.desktopBridge.summon.getState());
    assert.equal(
      typeof summonState,
      "object",
      `Expected summon.getState() to succeed in Uno 2.0 mode, got: ${String(summonState)}`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("b-enable-restart", [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}

async function scenarioC_ReturnToClassicPreservesChat() {
  const workspace = createIsolatedWorkspace("c-roundtrip");
  const projectWorkspace = join(workspace.tempRoot, "project-dir");
  mkdirSync(projectWorkspace, { recursive: true });
  seedSignedInAccount(workspace, { userId: 999020 });
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  const port3 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;
  let handle3 = null;
  try {
    // 1. Classic start -> create project + chat -> enable 2.0 -> restart.
    handle1 = await launchDesktopApp({ workspace, port: port1, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle1, { expectedBundle: "classic" });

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
      `Created thread ${threadId} was not found in snapshot before enabling 2.0`,
    );

    const enabledRes = await classicPage.evaluate(() => window.desktopBridge.uno2.setEnabled(true));
    assert.equal(enabledRes.enabled, true);
    assert.equal(enabledRes.restartRequired, true);
    await classicPage.evaluate(() => {
      void window.desktopBridge.uno2.restart();
    });
    await observeRealRelaunch({
      scenarioId: "c-to-uno2",
      handle: handle1,
      expectedBundle: "uno2",
      expectSafeArg: false,
      stopAfterVerify: true,
    });
    handle1 = null;

    // 2. Verify Uno 2.0 sees the chat -> disable 2.0 -> stays 2.0 until restart -> restart.
    handle2 = await launchDesktopApp({ workspace, port: port2, allowUno2: true });
    const uno2Page = await waitForMainWindowReady(handle2, { expectedBundle: "uno2" });
    await assertBackendProcesses(handle2.pid, { release: 0, uno2: 1 });

    const uno2Snapshot = await fetchOrchestrationSnapshot(uno2Page);
    assert.ok(
      uno2Snapshot.threads?.some((t) => t.id === threadId && t.title === chatTitle),
      `Thread ${threadId} was missing in snapshot while in Uno 2.0`,
    );

    const disabledRes = await uno2Page.evaluate(() => window.desktopBridge.uno2.setEnabled(false));
    assert.deepEqual(
      disabledRes,
      { enabled: false, restartRequired: true, lastError: null },
      `Expected restartRequired=true after setEnabled(false), got: ${JSON.stringify(disabledRes)}`,
    );
    await assertBackendProcesses(handle2.pid, { release: 0, uno2: 1 });

    await uno2Page.evaluate(() => {
      void window.desktopBridge.uno2.restart();
    });
    await observeRealRelaunch({
      scenarioId: "c-to-classic",
      handle: handle2,
      expectedBundle: "classic",
      expectSafeArg: false,
      stopAfterVerify: true,
    });
    handle2 = null;

    // 3. Back in classic -> verify servers, summon IPC removed, chat preserved.
    handle3 = await launchDesktopApp({ workspace, port: port3, allowUno2: true });
    const backClassicPage = await waitForMainWindowReady(handle3, { expectedBundle: "classic" });
    await assertBackendProcesses(handle3.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(backClassicPage);

    const finalState = await backClassicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.deepEqual(finalState, { enabled: false, restartRequired: false, lastError: null });

    const afterSnapshot = await fetchOrchestrationSnapshot(backClassicPage);
    assert.ok(
      afterSnapshot.threads?.some((t) => t.id === threadId && t.title === chatTitle),
      `Thread ${threadId} (${chatTitle}) was missing after returning to classic mode`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("c-roundtrip", [handle1, handle2, handle3], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    await handle3?.close();
    workspace.cleanup();
  }
}

async function runBrokenServer2RecoveryScenario({ scenarioId, drainFd3 }) {
  const workspace = createIsolatedWorkspace(scenarioId);
  const { accountId } = seedSignedInAccount(workspace, { userId: drainFd3 ? 999031 : 999032 });
  seedEnabledUno2Settings(workspace, accountId);

  const brokenLaunchOverride = isPackagedMode
    ? {
        executablePath: createBrokenServer2PackagedCopy({
          tempRoot: workspace.tempRoot,
          layout: packagedLayout,
          drainFd3,
        }),
      }
    : { mainEntry: createTempBrokenServer2AppRoot(repoRoot, workspace.tempRoot, { drainFd3 }) };
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;
  try {
    handle1 = await launchDesktopApp({
      workspace,
      port: port1,
      ...brokenLaunchOverride,
      allowUno2: true,
    });

    // Broken server2 must trigger failUno2Launch -> disableUno2 -> restartForMode(true)
    // (exiting Launch #1 cleanly with code 0 and relaunching with --uno2-safe).
    await observeRealRelaunch({
      scenarioId,
      handle: handle1,
      expectedBundle: "classic",
      expectSafeArg: true,
      stopAfterVerify: true,
    });
    handle1 = null;

    // Verify settings reset & startup marker removed before subsequent launch.
    const persisted = readDesktopSettings(workspace);
    assert.equal(
      persisted?.uno2Enabled,
      false,
      `Expected uno2Enabled=false after server2 crash, got: ${JSON.stringify(persisted)}`,
    );
    assert.ok(
      typeof persisted?.uno2LastFailureReason === "string" &&
        persisted.uno2LastFailureReason.length > 0,
      `Expected non-empty uno2LastFailureReason after server2 crash, got: ${JSON.stringify(persisted)}`,
    );
    assert.equal(
      existsSync(workspace.markerPath),
      false,
      "Expected userdata/uno2-starting marker to be cleared after failed launch reset",
    );

    // Subsequent launch with the SAME broken build & T3CODE_HOME (and NO --uno2-safe)
    // must open cleanly in classic mode with lastError and MUST NOT loop.
    handle2 = await launchDesktopApp({
      workspace,
      port: port2,
      ...brokenLaunchOverride,
      allowUno2: true,
    });
    const classicPage = await waitForMainWindowReady(handle2, { expectedBundle: "classic" });
    await assertBackendProcesses(handle2.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(classicPage);

    const state = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(
      state.enabled,
      false,
      `Expected enabled=false on recovery launch, got: ${JSON.stringify(state)}`,
    );
    assert.equal(state.restartRequired, false);
    assert.ok(
      typeof state.lastError === "string" && state.lastError.length > 0,
      `Expected non-empty state.lastError after recovery, got: ${JSON.stringify(state)}`,
    );

    // Stay up for 3 s and verify no crash/restart loop occurs.
    const pidBefore = handle2.pid;
    await sleep(3_000);
    assert.equal(
      isPidAlive(pidBefore),
      true,
      "Expected recovered classic app to stay running without looping",
    );
    assert.equal(handle2.electronApp.process().exitCode, null);
    await assertBackendProcesses(handle2.pid, { release: 1, uno2: 0, hotkey: 0 });
  } catch (error) {
    await dumpFailureDiagnostics(scenarioId, [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}

async function scenarioD1_BrokenServer2AfterFd3() {
  await runBrokenServer2RecoveryScenario({ scenarioId: "d1-broken-after-fd3", drainFd3: true });
}

async function scenarioD2_BrokenServer2BeforeFd3() {
  await runBrokenServer2RecoveryScenario({ scenarioId: "d2-broken-before-fd3", drainFd3: false });
}

async function scenarioE_IneligibleRejected() {
  const workspace = createIsolatedWorkspace("e-ineligible");
  const port = await pickFreePort();
  const consoleStub = await startConsoleStubServer();
  seedSignedInAccount(workspace, { userId: 999040, email: "e2e-denied@example.com" });
  let handle = null;
  try {
    handle = await launchDesktopApp({
      workspace,
      port,
      allowUno2: false,
      extraEnv: { UNO_WORK_DEV_CONSOLE_URL: consoleStub.url },
    });
    const classicPage = await waitForMainWindowReady(handle, { expectedBundle: "classic" });

    const cases = [
      {
        label: "404 JSON",
        setup: () => consoleStub.setJsonResponse(404, { error: "not_found" }),
      },
      {
        label: "500 JSON",
        setup: () => consoleStub.setJsonResponse(500, { error: "internal_error" }),
      },
      {
        label: "200 HTML",
        setup: () =>
          consoleStub.setRawResponse(
            200,
            "<!doctype html><html><body>Sign in</body></html>",
            "text/html; charset=utf-8",
          ),
      },
    ];

    for (const testCase of cases) {
      const beforeCount = consoleStub.requests.length;
      testCase.setup();

      const eligible = await classicPage.evaluate(() => window.desktopBridge.uno2.getEligibility());
      assert.equal(
        eligible,
        false,
        `Expected getEligibility() === false on console ${testCase.label}`,
      );

      const attempt = await classicPage.evaluate(async () => {
        try {
          const state = await window.desktopBridge.uno2.setEnabled(true);
          return { rejected: false, state };
        } catch (error) {
          return {
            rejected: true,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      });
      assert.equal(
        attempt.rejected,
        true,
        `Expected setEnabled(true) to reject on console ${testCase.label}, got: ${JSON.stringify(attempt)}`,
      );

      const state = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
      assert.equal(
        state.enabled,
        false,
        `Expected enabled=false after rejected ${testCase.label}, got: ${JSON.stringify(state)}`,
      );
      assert.equal(state.restartRequired, false);

      const newReqs = consoleStub.requests
        .slice(beforeCount)
        .filter((req) => req.url === "/api/v1/work/bots/health");
      assert.ok(
        newReqs.length >= 2,
        `Expected real /api/v1/work/bots/health probes for ${testCase.label}, recorded: ${JSON.stringify(newReqs)}`,
      );
    }

    await assertBackendProcesses(handle.pid, { release: 1, uno2: 0, hotkey: 0 });
  } catch (error) {
    await dumpFailureDiagnostics("e-ineligible", [handle], workspace);
    throw error;
  } finally {
    await handle?.close();
    await consoleStub.close();
    workspace.cleanup();
  }
}

async function scenarioF_RevocationWhileRunning() {
  const workspace = createIsolatedWorkspace("f-revocation");
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  const consoleStub = await startConsoleStubServer();
  const { accountId } = seedSignedInAccount(workspace, {
    userId: 999050,
    email: "e2e-revoke@example.com",
  });
  seedEnabledUno2Settings(workspace, accountId);

  const dialogLogPath = join(workspace.tempRoot, "recorded-dialogs.json");
  let handle1 = null;
  let handle2 = null;
  try {
    // Allow startup `verify()` to succeed so Uno 2.0 is running cleanly.
    consoleStub.setJsonResponse(200, { ok: true, service: "bots" });

    handle1 = await launchDesktopApp({
      workspace,
      port: port1,
      allowUno2: false,
      extraEnv: { UNO_WORK_DEV_CONSOLE_URL: consoleStub.url },
    });
    const uno2Page = await waitForMainWindowReady(handle1, { expectedBundle: "uno2" });
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });

    await waitForCondition(
      "startup console verify() probe",
      () => consoleStub.requests.some((req) => req.url === "/api/v1/work/bots/health"),
      10_000,
      150,
    );

    // Intercept native OS `dialog.showMessageBox` so headless CI can observe the
    // exact revocation dialog and click OK programmatically instead of hanging.
    await handle1.electronApp.evaluate(({ dialog }, outPath) => {
      const recorded = [];
      globalThis.__e2eDialogs = recorded;
      dialog.showMessageBox = async (...dialogArgs) => {
        const opts = dialogArgs.length >= 2 ? dialogArgs[1] : dialogArgs[0];
        const entry = {
          type: opts?.type ?? null,
          message: opts?.message ?? null,
          buttons: opts?.buttons ?? null,
        };
        recorded.push(entry);
        console.info(`[E2E_DIALOG] ${JSON.stringify(entry)}`);
        try {
          const fsMod = process.getBuiltinModule?.("node:fs");
          fsMod?.writeFileSync(outPath, JSON.stringify(recorded, null, 2), "utf8");
        } catch {
          // console log fallback is also inspected
        }
        await new Promise((r) => setTimeout(r, 150));
        return { response: 0, checkboxChecked: false };
      };
    }, dialogLogPath);

    // 1. Transient 404 -> Uno 2.0 MUST continue running (no dialog, no restart).
    consoleStub.setJsonResponse(404, { error: "not_found" });
    const eligible404 = await uno2Page.evaluate(() => window.desktopBridge.uno2.getEligibility());
    assert.equal(eligible404, false, "Expected getEligibility() === false on 404");
    await sleep(1_500);
    assert.equal(handle1.electronApp.process().exitCode, null, "404 must not quit Uno 2.0");
    const dialogsAfter404 = await handle1.electronApp.evaluate(
      () => globalThis.__e2eDialogs?.length ?? 0,
    );
    assert.equal(dialogsAfter404, 0, "404 must not show revocation dialog");
    const stateAfter404 = await uno2Page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(stateAfter404.enabled, true, "404 must keep uno2Enabled=true");
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });
    const summonAfter404 = await uno2Page.evaluate(() => window.desktopBridge.summon.getState());
    assert.equal(typeof summonAfter404, "object");

    // 2. Transient 502 -> Uno 2.0 MUST continue running (no dialog, no restart).
    consoleStub.setRawResponse(502, "<html>502 Bad Gateway</html>", "text/html");
    const eligible502 = await uno2Page.evaluate(() => window.desktopBridge.uno2.getEligibility());
    assert.equal(eligible502, false, "Expected getEligibility() === false on 502");
    await sleep(1_500);
    assert.equal(handle1.electronApp.process().exitCode, null, "502 must not quit Uno 2.0");
    const dialogsAfter502 = await handle1.electronApp.evaluate(
      () => globalThis.__e2eDialogs?.length ?? 0,
    );
    assert.equal(dialogsAfter502, 0, "502 must not show revocation dialog");
    const stateAfter502 = await uno2Page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(stateAfter502.enabled, true, "502 must keep uno2Enabled=true");
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });
    const summonAfter502 = await uno2Page.evaluate(() => window.desktopBridge.summon.getState());
    assert.equal(typeof summonAfter502, "object");

    // 3. Explicit 403 JSON -> dialog shown + safe restart into classic mode.
    consoleStub.setJsonResponse(403, { error: "forbidden" });
    await uno2Page.evaluate(() => {
      void window.desktopBridge.uno2.getEligibility().catch(() => undefined);
    });

    await observeRealRelaunch({
      scenarioId: "f-revoked-403",
      handle: handle1,
      expectedBundle: "classic",
      expectSafeArg: true,
      stopAfterVerify: true,
    });

    // Verify dialog was shown before restart.
    let dialogs = [];
    if (existsSync(dialogLogPath)) {
      dialogs = JSON.parse(readFileSync(dialogLogPath, "utf8"));
    } else {
      const combined = `${handle1.getConsoleLogs()}\n${handle1.getLogs()}`;
      for (const line of combined.split("\n")) {
        const idx = line.indexOf("[E2E_DIALOG] ");
        if (idx >= 0) {
          dialogs.push(JSON.parse(line.slice(idx + "[E2E_DIALOG] ".length)));
        }
      }
    }
    handle1 = null;

    assert.equal(
      dialogs.length,
      1,
      `Expected exactly 1 revocation dialog on 403 JSON, recorded: ${JSON.stringify(dialogs)}`,
    );
    assert.match(
      dialogs[0]?.message ?? "",
      /not available.*classic mode/i,
      `Unexpected revocation dialog message: ${JSON.stringify(dialogs[0])}`,
    );

    const persisted = readDesktopSettings(workspace);
    assert.equal(persisted?.uno2Enabled, false, "Expected uno2Enabled=false after 403 revocation");
    assert.equal(
      persisted?.uno2EligibilityGrant,
      undefined,
      "Expected eligibility grant cleared after 403 revocation",
    );

    // Open in classic mode and verify state + disabled summon handlers.
    handle2 = await launchDesktopApp({
      workspace,
      port: port2,
      allowUno2: false,
      extraEnv: { UNO_WORK_DEV_CONSOLE_URL: consoleStub.url },
    });
    const classicPage = await waitForMainWindowReady(handle2, { expectedBundle: "classic" });
    await assertBackendProcesses(handle2.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(classicPage);

    const classicState = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(classicState.enabled, false);
    assert.equal(classicState.restartRequired, false);
    assert.match(
      classicState.lastError ?? "",
      /not available/i,
      `Expected revocation reason in state.lastError, got: ${JSON.stringify(classicState)}`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("f-revocation", [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    await consoleStub.close();
    workspace.cleanup();
  }
}

async function scenarioG_CleanQuitAfter5sStaysUno2() {
  const workspace = createIsolatedWorkspace("g-clean-quit-5s");
  const { accountId } = seedSignedInAccount(workspace, { userId: 999060 });
  seedEnabledUno2Settings(workspace, accountId);
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;
  try {
    handle1 = await launchDesktopApp({ workspace, port: port1, allowUno2: true });
    await waitForMainWindowReady(handle1, { expectedBundle: "uno2" });
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });

    assert.equal(
      existsSync(workspace.markerPath),
      true,
      "Expected userdata/uno2-starting to exist immediately after first render (15s stability window)",
    );

    await sleep(STABILITY_WAIT_MS);

    assert.equal(
      existsSync(workspace.markerPath),
      true,
      "Expected userdata/uno2-starting to still exist at 5s after first render before normal quit",
    );

    // Normal quit (`app.quit()`), not SIGKILL.
    await handle1.electronApp.evaluate(({ app }) => {
      setTimeout(() => app.quit(), 0);
    });
    const exit = await waitForProcessExit(handle1, PROCESS_EXIT_TIMEOUT_MS);
    assert.equal(
      exit.exitCode,
      0,
      `Expected normal quit exitCode=0, got code=${exit.exitCode} signal=${exit.signalCode}`,
    );
    handle1 = null;

    assert.equal(
      existsSync(workspace.markerPath),
      false,
      "Expected clean quit to remove userdata/uno2-starting",
    );
    const persisted = readDesktopSettings(workspace);
    assert.equal(persisted?.uno2Enabled, true, "Expected uno2Enabled=true preserved on clean quit");

    // Next launch must boot into Uno 2.0 (not treated as a crash).
    handle2 = await launchDesktopApp({ workspace, port: port2, allowUno2: true });
    const uno2Page = await waitForMainWindowReady(handle2, { expectedBundle: "uno2" });
    await assertBackendProcesses(handle2.pid, { release: 0, uno2: 1 });

    const state = await uno2Page.evaluate(() => window.desktopBridge.uno2.getState());
    assert.deepEqual(
      state,
      { enabled: true, restartRequired: false, lastError: null },
      `Expected clean Uno 2.0 state after normal quit, got: ${JSON.stringify(state)}`,
    );
  } catch (error) {
    await dumpFailureDiagnostics("g-clean-quit-5s", [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}

async function scenarioH_ForceKillAfter5sFallsBackToClassic() {
  const workspace = createIsolatedWorkspace("h-force-kill-5s");
  const { accountId } = seedSignedInAccount(workspace, { userId: 999070 });
  seedEnabledUno2Settings(workspace, accountId);
  const port1 = await pickFreePort();
  const port2 = await pickFreePort();
  let handle1 = null;
  let handle2 = null;
  try {
    handle1 = await launchDesktopApp({ workspace, port: port1, allowUno2: true });
    await waitForMainWindowReady(handle1, { expectedBundle: "uno2" });
    await assertBackendProcesses(handle1.pid, { release: 0, uno2: 1 });

    await sleep(STABILITY_WAIT_MS);

    assert.equal(
      existsSync(workspace.markerPath),
      true,
      "Expected userdata/uno2-starting to still exist 5s after first render before SIGKILL",
    );

    // Hard kill (`SIGKILL` immediately, skipping `SIGTERM` and `will-quit`).
    await handle1.closeWithoutTerm();
    handle1 = null;

    assert.equal(
      existsSync(workspace.markerPath),
      true,
      "Expected userdata/uno2-starting to remain on disk after SIGKILL",
    );

    // Next launch must detect unfinished startup marker and boot in classic mode with reason.
    handle2 = await launchDesktopApp({ workspace, port: port2, allowUno2: true });
    const classicPage = await waitForMainWindowReady(handle2, { expectedBundle: "classic" });
    await assertBackendProcesses(handle2.pid, { release: 1, uno2: 0, hotkey: 0 });
    await expectSummonHandlersDisabled(classicPage);

    const state = await classicPage.evaluate(() => window.desktopBridge.uno2.getState());
    assert.equal(
      state.enabled,
      false,
      `Expected fallback to enabled=false after SIGKILL, got: ${JSON.stringify(state)}`,
    );
    assert.equal(state.restartRequired, false);
    assert.ok(
      typeof state.lastError === "string" && state.lastError.length > 0,
      `Expected non-empty state.lastError after SIGKILL fallback, got: ${JSON.stringify(state)}`,
    );
    assert.match(
      state.lastError,
      /did not finish/i,
      `Expected unfinished-launch reason in state.lastError, got: ${state.lastError}`,
    );

    assert.equal(
      existsSync(workspace.markerPath),
      false,
      "Expected fallback startup to clear userdata/uno2-starting",
    );
    const persisted = readDesktopSettings(workspace);
    assert.equal(persisted?.uno2Enabled, false);
    assert.ok(
      typeof persisted?.uno2LastFailureReason === "string" &&
        persisted.uno2LastFailureReason.length > 0,
    );
  } catch (error) {
    await dumpFailureDiagnostics("h-force-kill-5s", [handle1, handle2], workspace);
    throw error;
  } finally {
    await handle1?.close();
    await handle2?.close();
    workspace.cleanup();
  }
}

// ---------------------------------------------------------------------------
// Runner with global timeout and guaranteed cleanup
// ---------------------------------------------------------------------------

const SCENARIOS = [
  ...(isPackagedMode
    ? [
        [
          "p-release",
          "packaged release smoke (asar audit, clean start, /api/health, clean quit, repeat start)",
          () =>
            runPackagedReleaseSmokeScenario({
              packagedLayout,
              logDir,
              createIsolatedWorkspace,
              pickFreePort,
              launchDesktopApp,
              waitForMainWindowReady,
              assertBackendProcesses,
              expectSummonHandlersDisabled,
              waitForProcessExit,
              waitForCondition,
              isPidAlive,
              dumpFailureDiagnostics,
              processExitTimeoutMs: PROCESS_EXIT_TIMEOUT_MS,
            }),
        ],
      ]
    : []),
  [
    "a",
    "clean start (switch OFF, release server, no server2/hotkey/summon)",
    scenarioA_CleanStartOff,
  ],
  [
    "b",
    "enable via window.desktopBridge.uno2 (restartRequired -> restart -> 2.0 active)",
    scenarioB_EnableAndRestart,
  ],
  [
    "c",
    "return to classic mode via restart (pre-switch chat preserved)",
    scenarioC_ReturnToClassicPreservesChat,
  ],
  [
    "d1",
    "broken server2 (crash AFTER reading fd 3 -> restart to classic, no loop)",
    scenarioD1_BrokenServer2AfterFd3,
  ],
  [
    "d2",
    "broken server2 (crash BEFORE reading fd 3 -> restart to classic, no loop)",
    scenarioD2_BrokenServer2BeforeFd3,
  ],
  [
    "e",
    "ineligible account (console 404, 500, 200 HTML -> rejected, stays classic)",
    scenarioE_IneligibleRejected,
  ],
  [
    "f",
    "revocation while 2.0 running (404/502 keep 2.0; 403 JSON -> dialog + classic)",
    scenarioF_RevocationWhileRunning,
  ],
  [
    "g",
    "clean quit 5s after 2.0 first render -> next launch stays in 2.0",
    scenarioG_CleanQuitAfter5sStaysUno2,
  ],
  [
    "h",
    "force-kill (SIGKILL) 5s after 2.0 first render -> next launch falls back to classic + reason",
    scenarioH_ForceKillAfter5sFallsBackToClassic,
  ],
];

async function cleanupAll() {
  for (const handle of Array.from(activeApps)) {
    await handle.close().catch(() => undefined);
  }
  for (const pid of Array.from(activeRelaunchedPids)) {
    forceKillProcessTree(pid);
    activeRelaunchedPids.delete(pid);
  }
  if (defaultConsoleStub) {
    await defaultConsoleStub.close().catch(() => undefined);
    defaultConsoleStub = null;
  }
  for (const dir of Array.from(tempDirsToClean)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch {
      // ignore lingering temp dir lock on exit
    }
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
  for (const pid of Array.from(activeRelaunchedPids)) {
    forceKillProcessTree(pid);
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
    for (const pid of Array.from(activeRelaunchedPids)) {
      forceKillProcessTree(pid);
    }
    process.exit(1);
  });
}

const requestedFilter = process.env.UNO2_E2E_ONLY?.trim().toLowerCase();
const selectedScenarios = requestedFilter
  ? SCENARIOS.filter(([id]) => requestedFilter.split(",").includes(id))
  : SCENARIOS.filter(([id]) => id !== "p-release");

if (isPackagedMode && packagedFlavor === "stage") {
  const stageAudit = verifyPackagedAppContents(packagedLayout, { expectedFlavor: "stage" });
  console.log("[uno2-electron-e2e] packaged stage audit PASSED:", JSON.stringify(stageAudit));
  if (logDir) {
    writeFileSync(
      join(logDir, "packaged-stage-audit.json"),
      `${JSON.stringify(stageAudit, null, 2)}\n`,
      "utf8",
    );
  }
}

const results = [];
let failed = 0;

try {
  defaultConsoleStub = await startConsoleStubServer({
    defaultBotsStatus: 200,
    defaultBotsBody: JSON.stringify({ ok: true, service: "bots" }),
  });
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

console.log(`\n=== Uno2 Switch Electron E2E Summary (${process.platform}/${process.arch}) ===`);
for (const row of results) {
  console.log(`  (${row.id}) ${row.status} [${row.elapsedS}s] ${row.title}`);
}
if (relaunchRecords.length > 0) {
  console.log("\n=== Relaunch Verification Summary ===");
  for (const rec of relaunchRecords) {
    console.log(`  ${JSON.stringify(rec)}`);
  }
}

if (logDir) {
  try {
    writeFileSync(
      join(logDir, "summary.json"),
      `${JSON.stringify(
        {
          platform: process.platform,
          arch: process.arch,
          failed,
          results,
          relaunchRecords,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  } catch {
    // ignore
  }
}

if (failed > 0) {
  process.exitCode = 1;
}
