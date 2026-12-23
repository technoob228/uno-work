/**
 * Small harness for tests that drive the REAL built Electron app
 * (`apps/desktop/dist-electron/main.cjs`) through Playwright, always with a
 * temporary T3CODE_HOME and Chromium profile. Nothing here touches the data of
 * the person whose computer runs it.
 *
 * `uno2-switch-electron-e2e.mjs` is older and keeps its own copy of these
 * helpers; new scripts import this file.
 */
import { execFile, execFileSync } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const desktopMainEntry = join(repoRoot, "apps/desktop/dist-electron/main.cjs");

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function requireBuild() {
  for (const file of [
    desktopMainEntry,
    join(repoRoot, "apps/server/dist/bin.mjs"),
    join(repoRoot, "apps/server/dist/client/index.html"),
    join(repoRoot, "apps/server/dist/client2/index.html"),
  ]) {
    if (!existsSync(file)) throw new Error(`Missing ${file}. Run \`bun run build:desktop\` first.`);
  }
}

function electronLauncher() {
  for (const [pkgJson, name] of [
    ["apps/web/package.json", "playwright"],
    ["apps/server/package.json", "playwright-core"],
  ]) {
    try {
      const found = createRequire(join(repoRoot, pkgJson))(name);
      if (found?._electron) return found._electron;
    } catch {
      // next workspace package
    }
  }
  throw new Error("Playwright `_electron` is not installed (apps/web or apps/server).");
}

export function pickFreePort() {
  return new Promise((done, fail) => {
    const probe = createNetServer();
    probe.on("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

function processRows() {
  return execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }] : [];
    });
}

export function descendants(rootPid) {
  const rows = processRows();
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const row of rows) {
      if (row.ppid !== parent || found.includes(row)) continue;
      found.push(row);
      queue.push(row.pid);
    }
  }
  return found;
}

/** The app's own server process(es), never another copy on this computer. */
export function serverPids(rootPid) {
  return descendants(rootPid)
    .filter((row) => row.args.includes("apps/server/dist/bin.mjs"))
    .map((row) => row.pid);
}

function killTree(rootPid, signal) {
  for (const pid of [...descendants(rootPid).map((row) => row.pid), rootPid]) {
    try {
      process.kill(pid, signal);
    } catch {
      // gone
    }
  }
}

export async function waitFor(what, probe, timeoutMs = 20_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms: ${what}${last ? ` (${last})` : ""}`);
    }
    await sleep(intervalMs);
  }
}

/**
 * Answers the cloud calls the app makes at launch, so no test reaches a real
 * server. With `bot` it also has one, as most people do: `heard` is what it was told.
 */
export async function startCloudStub({ bot } = {}) {
  const heard = [];
  const talk = [];
  const now = new Date().toISOString();
  const profile = bot && {
    id: bot,
    name: bot,
    emoji: "🐻",
    role: "assistant",
    projects: [],
    allowed_computers: ["*"],
    model_roles: { voice: "voice", worker: "coder", distill: "distill" },
    engine: "fluid",
    onboarding: { status: "completed" },
    created_at: now,
    updated_at: now,
  };
  const botAnswer = (req, said) => {
    const path = req.url.split("?")[0].replace("/api/v1/work/bots", "");
    if (path === "/health") return { ok: true };
    if (path === "/v1/bots") return { bots: [profile] };
    if (path === `/v1/bots/${bot}`) return { bot: profile };
    if (path === `/v1/bots/${bot}/stream`) return { messages: talk, active_tasks: [] };
    if (path === `/v1/bots/${bot}/messages` && req.method === "POST") {
      heard.push(said.text);
      const say = (sender, text) => {
        const seq = talk.length + 1;
        const message = { seq, id: `m${seq}`, sender, text, created_at: new Date().toISOString() };
        talk.push(message);
        return message;
      };
      return {
        user_message: say("user", said.text),
        reply: say("bot", "Heard."),
        spawned_tasks: [],
        steered_tasks: [],
        memory_updates: [],
      };
    }
    return { ok: true, tasks: [], messages: [] };
  };
  const server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const forBots = req.url.startsWith("/api/v1/work/bots");
      const missing = !bot && req.url === "/api/v1/work/bots/health";
      res.writeHead(missing ? 404 : 200, { "Content-Type": "application/json" });
      if (missing) return res.end(JSON.stringify({ error: "not_found" }));
      if (forBots && bot) return res.end(JSON.stringify(botAnswer(req, JSON.parse(body || "{}"))));
      res.end(JSON.stringify({ ok: true, boxes: [], sites: [] }));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    heard,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** A signed-in person with Uno Work 2.0 switched on, in a throwaway home. */
export function createWorkspace(label, settings = {}) {
  const root = mkdtempSync(join(tmpdir(), `uno-window-e2e-${label}-`));
  const home = join(root, "home");
  const stateDir = join(home, "userdata");
  for (const dir of [stateDir, join(root, "config"), join(root, "cache")]) {
    mkdirSync(dir, { recursive: true });
  }
  // Mirrors apps/desktop/src/stageLocalVault.ts (no OS keychain in tests).
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    cipher.update(
      JSON.stringify({ token: `e2e-${randomUUID()}`, email: "e2e@example.com", userId: 999100 }),
      "utf8",
    ),
    cipher.final(),
  ]);
  writeFileSync(join(stateDir, "stage-vault.key"), key, { mode: 0o600 });
  writeFileSync(
    join(stateDir, "uno-account.bin"),
    Buffer.concat([Buffer.from("UWSV1", "ascii"), iv, cipher.getAuthTag(), body]),
    { mode: 0o600 },
  );
  const now = Date.now();
  const settingsPath = join(stateDir, "desktop-settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      uno2Enabled: true,
      uno2HasEverBeenEnabled: true,
      uno2FirstEnablePending: false,
      uno2EligibilityGrant: {
        accountId: "user:999100",
        verifiedAt: now - 1_000,
        expiresAt: now + 24 * 60 * 60 * 1000,
      },
      ...settings,
    }),
  );
  return {
    root,
    home,
    stateDir,
    settingsPath,
    readSettings: () => JSON.parse(readFileSync(settingsPath, "utf8")),
    log: () => {
      const file = join(stateDir, "logs", "desktop-main.log");
      return existsSync(file) ? readFileSync(file, "utf8") : "";
    },
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }),
  };
}

/**
 * Loaded by Node before the app's own code, in the main process and in its
 * server: notes when each step happened, and can hold the server back.
 * The product code knows nothing about it.
 */
function launchHook(workspace) {
  return `const fs = require("node:fs");
const note = (step) => fs.appendFileSync(${JSON.stringify(join(workspace.root, "steps.log"))}, Date.now() + " " + step + "\\n");
if (process.env.ELECTRON_RUN_AS_NODE === "1") {
  if ((process.argv[1] ?? "").endsWith("bin.mjs")) {
    note("server process started");
    const flag = (name) => fs.existsSync(${JSON.stringify(workspace.root)} + "/server-" + name);
    if (flag("broken")) { console.error("e2e: this server cannot start"); process.exit(1); }
    // A server from before "window first": knows nothing about the shell's channel.
    if (flag("old")) process.send = undefined;
    let ms = 0;
    try { ms = Number(fs.readFileSync(${JSON.stringify(join(workspace.root, "server-delay"))}, "utf8")) || 0; } catch {}
    if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const write = process.stdout.write.bind(process.stdout);
    let told = false;
    process.stdout.write = (chunk, ...rest) => {
      if (!told && String(chunk).includes("Listening on http://")) { told = true; note("server listening"); }
      return write(chunk, ...rest);
    };
  }
} else if (process.type === "browser") {
  note("shell process started");
  // Playwright drops NODE_OPTIONS from the launch, so the server gets it here.
  process.env.NODE_OPTIONS = "--require=" + __filename;
  const { app } = require("electron");
  app.once("ready", () => note("shell ready"));
  // Playwright hands over the output only once the app has started: what was said before is here.
  for (const level of ["info", "warn", "error"]) {
    const say = console[level];
    console[level] = (...words) => {
      fs.appendFileSync(${JSON.stringify(join(workspace.root, "shell.log"))}, Date.now() + " " + require("node:util").format(...words) + "\\n");
      say(...words);
    };
  }
  // A page whose view nobody holds is collected some day. Here: at once.
  if (process.env.UNO_E2E_COLLECT_GARBAGE === "1") {
    require("node:v8").setFlagsFromString("--expose-gc");
    const collect = require("node:vm").runInNewContext("gc");
    app.on("web-contents-created", () => setTimeout(collect, 1));
  }
  app.on("browser-window-created", () => note("window created"));
  // How a quit went, for the log of a run that did not end: which step was the last one.
  const { BrowserWindow } = require("electron");
  const trail = (step) => fs.appendFileSync(${JSON.stringify(join(workspace.root, "quit.log"))}, Date.now() + " " + step + "\\n");
  const windows = () => BrowserWindow.getAllWindows().map((win) => win.id + " " + win.webContents.getURL()).join(", ");
  let asked = false;
  app.on("before-quit", () => {
    trail("before-quit; windows: " + windows());
    if (asked) return;
    asked = true;
    app.on("browser-window-created", (_event, win) => trail("window " + win.id + " created while quitting"));
    setInterval(() => trail("still here; windows: " + windows()), 2000).unref();
  });
  app.on("browser-window-created", (_event, win) => win.on("closed", () => asked && trail("a window closed")));
  for (const step of ["window-all-closed", "will-quit", "quit"]) app.on(step, () => trail(step));
  // A system error box stops the whole app until someone clicks it: nobody will here.
  const { dialog } = require("electron");
  dialog.showErrorBox = (title, content) => note("ERROR BOX " + (title + ": " + content).split("\\n").join(" | "));
}
`;
}

/** Steps noted by the hook, in ms since the launch; the first time each happened. */
export function launchSteps(workspace, startedAt) {
  const file = join(workspace.root, "steps.log");
  const steps = {};
  if (!existsSync(file)) return steps;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^(\d+) (.+)$/);
    if (!match || Number(match[1]) < startedAt) continue;
    steps[match[2]] ??= Number(match[1]) - startedAt;
  }
  return steps;
}

/** What the shell said in every launch, from its first moment. */
export function shellLog(workspace) {
  const file = join(workspace.root, "shell.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/** Every step of every quit, for a log. */
export function quitTrail(workspace) {
  const file = join(workspace.root, "quit.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/** Messages of the system error boxes the app wanted to show. */
export function errorBoxes(workspace) {
  return Object.keys(launchSteps(workspace, 0)).filter((step) => step.startsWith("ERROR BOX"));
}

const openApps = new Set();
process.on("exit", () => {
  for (const pid of openApps) killTree(pid, "SIGKILL");
});

/** The main thread of a process that should be gone by now (macOS only: `sample` is there). */
async function whatItDoes(pid) {
  if (process.platform !== "darwin") return "";
  const { stdout } = await promisify(execFile)("sample", [String(pid), "1"]).catch((error) => ({
    stdout: String(error),
  }));
  return stdout.split("\n").slice(0, 90).join("\n");
}

/**
 * `serverDelayMs` holds the server process before its first line runs: an
 * IMITATION of a big database on a slow laptop, not a measurement of one.
 */
export async function launchApp(
  workspace,
  { port, cloudUrl, env: extraEnv = {}, args = [], serverDelayMs = 0 },
) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(VITE_|UNO_|T3CODE_)/.test(name)) delete env[name];
  }
  const hook = join(workspace.root, "launch-hook.cjs");
  writeFileSync(hook, launchHook(workspace));
  setServerDelay(workspace, serverDelayMs);
  Object.assign(env, {
    // On macOS the window's profile lives under the home folder, whatever XDG says.
    HOME: workspace.root,
    USERPROFILE: workspace.root,
    T3CODE_HOME: workspace.home,
    ...(port ? { T3CODE_PORT: String(port) } : {}),
    UNO_WORK_DESKTOP_FLAVOR: "stage",
    UNO_WORK_STAGE_NO_KEYCHAIN: "1",
    UNO_WORK_TELEMETRY_ENABLED: "0",
    UNO_WORK_ALLOW_UNO2: "1",
    UNO_WORK_DEV_CONSOLE_URL: cloudUrl,
    XDG_CONFIG_HOME: join(workspace.root, "config"),
    XDG_CACHE_HOME: join(workspace.root, "cache"),
    ELECTRON_ENABLE_LOGGING: "1",
    ...extraEnv,
  });
  const executablePath = createRequire(join(repoRoot, "apps/desktop/package.json"))("electron");
  const startedAt = Date.now();
  const app = await electronLauncher().launch({
    executablePath,
    env,
    timeout: 60_000,
    args: [
      "-r",
      hook,
      desktopMainEntry,
      ...(process.platform === "linux"
        ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
        : []),
      ...args,
    ],
  });
  const child = app.process();
  const pid = child.pid;
  openApps.add(pid);
  const lines = [];
  let closed = null;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk) => {
      const at = Date.now() - startedAt;
      for (const line of String(chunk).split("\n")) if (line.trim()) lines.push({ at, line });
    });
  }
  return {
    app,
    pid,
    startedAt,
    lines,
    since: () => Date.now() - startedAt,
    output: () => lines.map((entry) => `${entry.at} ${entry.line}`).join("\n"),
    exited: () => child.exitCode !== null || child.signalCode !== null,
    closed: () => closed,
    /**
     * Quits like a person does; `forced` when it had to be killed after all.
     * From a timer of the app's own: Playwright's `close()` runs `app.quit()` in
     * the middle of whatever the app is doing. Right after a start the process
     * then outlived its own `quit` event (17 of 18 on Linux, with and without
     * "window first"; from a timer 0 of 18).
     */
    async close() {
      const askedAt = Date.now();
      const gone = new Promise((done) => child.once("exit", () => done(true)));
      await app.evaluate(({ app: shell }) => void setTimeout(() => shell.quit())).catch(() => null);
      const quit =
        child.exitCode !== null ||
        child.signalCode !== null ||
        (await Promise.race([gone, sleep(5_000).then(() => false)])) ||
        (await Promise.race([
          whatItDoes(pid).then((stack) => {
            lines.push({ at: Date.now() - startedAt, line: `[e2e] still quitting:\n${stack}` });
            return gone;
          }),
          gone,
          sleep(10_000).then(() => false),
        ]));
      lines.push({
        at: Date.now() - startedAt,
        line: `[e2e] ${quit ? "quit" : "KILLED: did not quit"} after ${Date.now() - askedAt} ms`,
      });
      // On macOS a cold computer keeps Electron for up to 25 s and more after its own
      // `quit`, windows closed: 3 of 16 without "window first" and without Playwright
      // (GitHub, 23.12.2026). The app has done its part by then; `lingered` tells.
      const steps = quitTrail(workspace).match(/ (will-quit|quit|before-quit)(?=;|$)/gm);
      const lingered = !quit && process.platform === "darwin" && steps?.at(-1) === " quit";
      closed = { ms: Date.now() - askedAt, forced: !quit && !lingered, lingered };
      killTree(pid, "SIGKILL");
      openApps.delete(pid);
    },
    crash() {
      killTree(pid, "SIGKILL");
      openApps.delete(pid);
    },
  };
}

/** How the next server process behaves: "broken" exits at once, "old" cannot take sockets. */
export function setServerKind(workspace, kind, on) {
  const file = join(workspace.root, `server-${kind}`);
  if (on) writeFileSync(file, "");
  else rmSync(file, { force: true });
}

export function setServerDelay(workspace, ms) {
  writeFileSync(join(workspace.root, "server-delay"), String(ms));
}

/** The main window's page (never the Quick Bar). */
export async function mainPage(run, timeoutMs = 60_000) {
  return waitFor(
    "the main window",
    () =>
      run.app.windows().find(
        (page) =>
          !page.isClosed() &&
          page.url().startsWith("http") &&
          !page.url().includes("/summon") &&
          // Not the hidden page that carries drafts to another port.
          new URL(page.url()).pathname === "/",
      ),
    timeoutMs,
    25,
  );
}
