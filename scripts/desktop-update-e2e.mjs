#!/usr/bin/env node
/**
 * The desktop update on a real Mac: the packaged app, the real electron-updater
 * and the real Squirrel.Mac, from a local feed. What unit tests can't show is
 * what "Restart" leaves in /Applications after a newer version took the place
 * of a downloaded one, or didn't manage to.
 *
 * Runs only on a throwaway machine: it replaces /Applications/Uno Work.app and
 * clears the updater's caches. scripts/desktop-update-e2e.sh packs the versions
 * and starts this.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as FS from "node:fs";
import * as Http from "node:http";
import { createRequire } from "node:module";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true") {
  throw new Error("This replaces the installed app: it runs only on a GitHub macOS machine.");
}

const repoRoot = Path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const { _electron } = createRequire(Path.join(repoRoot, "apps/web/package.json"))("playwright");
const builds = Path.resolve(process.argv[2]);
const port = Number(process.argv[3] ?? 38_900);
const only = process.env.E2E_ONLY?.trim();

const INSTALLED = "0.0.900";
const READY = "0.0.901";
const NEWER = "0.0.902";
const appPath = "/Applications/Uno Work.app";
const executable = Path.join(appPath, "Contents/MacOS/Uno Work");
const caches = Path.join(OS.homedir(), "Library/Caches");

const run = (file, ...args) => execFileSync(file, args, { encoding: "utf8" }).trim();
const quietly = (file, ...args) => {
  try {
    return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(250);
  }
  throw new Error(`Waited ${timeoutMs} ms for: ${what}`);
}

// ---- the feed ----

const release = (version) => {
  const file = Path.join(builds, `${version}.zip`);
  const bytes = FS.readFileSync(file);
  return {
    version,
    file,
    size: bytes.length,
    sha512: createHash("sha512").update(bytes).digest("base64"),
  };
};
const releases = { [READY]: release(READY), [NEWER]: release(NEWER) };
/** `whole`, or 40 % of the file and then: `breaks` (connection lost) or `stalls` (silence). */
const feed = { version: READY, mode: "whole", downloads: [] };

const server = Http.createServer((request, response) => {
  const url = request.url ?? "";
  const current = releases[feed.version];
  if (url.includes("latest-mac.yml")) {
    response.end(
      [
        `version: ${current.version}`,
        "files:",
        "  - url: Uno-Work.zip",
        `    sha512: ${current.sha512}`,
        `    size: ${current.size}`,
        "path: Uno-Work.zip",
        `sha512: ${current.sha512}`,
        `releaseDate: '2026-12-25T00:00:00.000Z'`,
        "",
      ].join("\n"),
    );
    return;
  }
  if (!url.startsWith("/Uno-Work.zip") || url.includes("blockmap")) {
    response.writeHead(404).end();
    return;
  }
  feed.downloads.push(`${feed.version} ${feed.mode}`);
  response.writeHead(200, { "content-length": current.size });
  if (feed.mode === "whole") {
    FS.createReadStream(current.file).pipe(response);
    return;
  }
  const { mode } = feed;
  const part = FS.createReadStream(current.file, { end: Math.floor(current.size * 0.4) });
  part.pipe(response, { end: false });
  part.on("end", () => {
    if (mode === "breaks") setTimeout(() => response.destroy(), 500);
  });
});
await new Promise((resolve) => server.listen(port, "localhost", resolve));

// ---- the app ----

const pidsOfApp = () =>
  run("ps", "-axo", "pid=,args=")
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null && match[2].includes(`${appPath}/`))
    .map((match) => ({ pid: Number(match[1]), args: match[2] }));

async function killApp() {
  for (const { pid } of pidsOfApp()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  await until("the app to be gone", () => pidsOfApp().length === 0, 20_000);
}

const installedVersion = () =>
  quietly(
    "/usr/libexec/PlistBuddy",
    "-c",
    "Print :CFBundleShortVersionString",
    Path.join(appPath, "Contents/Info.plist"),
  ).trim();

const updaterCache = () => {
  const yml = FS.readFileSync(Path.join(appPath, "Contents/Resources/app-update.yml"), "utf8");
  assert.ok(yml.includes(`localhost:${port}`), `the app looks at another feed:\n${yml}`);
  return Path.join(caches, /updaterCacheDirName: (\S+)/.exec(yml)[1]);
};

async function freshInstall() {
  await killApp();
  quietly("pkill", "-9", "-f", "ShipIt");
  FS.rmSync(appPath, { recursive: true, force: true });
  run("ditto", "-x", "-k", Path.join(builds, `${INSTALLED}.zip`), "/Applications");
  assert.equal(installedVersion(), INSTALLED);
  FS.rmSync(updaterCache(), { recursive: true, force: true });
  FS.rmSync(Path.join(caches, "com.unotools.work.ShipIt"), { recursive: true, force: true });
  Object.assign(feed, { version: READY, mode: "whole", downloads: [] });
}

let home;
const { NODE_OPTIONS: _options, GH_TOKEN: _token, ...env } = process.env;
async function open() {
  const app = await _electron.launch({
    executablePath: executable,
    env: { ...env, T3CODE_HOME: home },
    timeout: 60_000,
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  await until("the app's bridge", () =>
    page.evaluate(() => Boolean(globalThis.desktopBridge?.getUpdateState)).catch(() => false),
  );
  await page.evaluate(() => {
    globalThis.seenUpdateStates = [];
    globalThis.desktopBridge.onUpdateState((state) => globalThis.seenUpdateStates.push(state));
  });
  return { app, page };
}

const stateOf = ({ page }) => page.evaluate(() => globalThis.desktopBridge.getUpdateState());

/** The person presses "Check" until this very feed was asked. */
const check = ({ page }) =>
  until("a check for updates", () =>
    page.evaluate(async () => (await globalThis.desktopBridge.checkForUpdate()).checked),
  );

async function getReady(opened) {
  await check(opened);
  assert.equal((await stateOf(opened)).availableVersion, READY);
  await opened.page.evaluate(() => globalThis.desktopBridge.downloadUpdate());
  const state = await stateOf(opened);
  assert.equal(state.status, "downloaded");
  assert.equal(state.downloadedVersion, READY);
  await opened.page.evaluate(() => (globalThis.seenUpdateStates.length = 0));
}

/** The restart button must not go away or change its mind while a newer one is fetched. */
async function assertStayedReady(opened) {
  const seen = await opened.page.evaluate(() => globalThis.seenUpdateStates);
  for (const state of [...seen, await stateOf(opened)]) {
    assert.equal(state.status, "downloaded", JSON.stringify(state));
    assert.notEqual(state.errorContext, "download", JSON.stringify(state));
  }
}

const readyIs = (opened, version) =>
  until(`${version} to be ready`, async () => {
    await assertStayedReady(opened);
    return (await stateOf(opened)).downloadedVersion === version;
  });

const downloadStarted = (what) =>
  until(`the download "${what}"`, () => feed.downloads.includes(what));

const logOf = (folder) => Path.join(folder, "userdata/logs/desktop-main.log");
const appLog = () => (FS.existsSync(logOf(home)) ? FS.readFileSync(logOf(home), "utf8") : "");

/** Presses "Restart" and says which version came up by itself afterwards. */
async function restart(opened) {
  const old = opened.app.process().pid;
  const started = Date.now();
  await opened.page.evaluate(() => void globalThis.desktopBridge.installUpdate()).catch(() => {});
  await until("the old app to quit", () => !pidsOfApp().some(({ pid }) => pid === old));
  const quitAfter = Date.now() - started;
  await until("the new app with its server", () =>
    pidsOfApp().some(({ args }) => args.includes("apps/server/dist/bin.mjs")),
  );
  run("codesign", "--verify", "--deep", "--strict", appPath);
  const version = installedVersion();
  console.log(`    quit after ${quitAfter} ms, came back as ${version}`);
  return version;
}

// ---- what a person may live through ----

const scenarios = {
  "a newer version replaced the ready one": async () => {
    const opened = await open();
    await getReady(opened);
    feed.version = NEWER;
    await check(opened);
    await readyIs(opened, NEWER);
    assert.equal(await restart(opened), NEWER);
  },

  "nothing newer: the ready one stays and is not fetched again": async () => {
    const opened = await open();
    await getReady(opened);
    await check(opened);
    await sleep(2_000);
    await assertStayedReady(opened);
    assert.deepEqual(feed.downloads, [`${READY} whole`]);
    assert.equal(await restart(opened), READY);
  },

  "the connection broke in the middle of the newer one": async () => {
    const opened = await open();
    await getReady(opened);
    Object.assign(feed, { version: NEWER, mode: "breaks" });
    await check(opened);
    await until("the download to fail", () => appLog().includes(`${NEWER} was not downloaded`));
    await assertStayedReady(opened);
    assert.equal(await restart(opened), READY);
  },

  "the newer one got through on the second try": async () => {
    const opened = await open();
    await getReady(opened);
    Object.assign(feed, { version: NEWER, mode: "breaks" });
    await check(opened);
    await until("the download to fail", () => appLog().includes(`${NEWER} was not downloaded`));
    feed.mode = "whole";
    await check(opened);
    await readyIs(opened, NEWER);
    assert.equal(await restart(opened), NEWER);
  },

  "a restart in the middle of the newer one": async () => {
    const opened = await open();
    await getReady(opened);
    Object.assign(feed, { version: NEWER, mode: "stalls" });
    await check(opened);
    await downloadStarted(`${NEWER} stalls`);
    await sleep(2_000);
    await assertStayedReady(opened);
    assert.equal(await restart(opened), READY);
  },

  "Squirrel had already prepared the older one": async () => {
    const opened = await open();
    await getReady(opened);
    // What a restart that got half-way leaves behind.
    await opened.app.evaluate(
      ({ autoUpdater }) =>
        new Promise((resolve, reject) => {
          autoUpdater.once("update-downloaded", () => resolve());
          autoUpdater.once("error", reject);
          autoUpdater.checkForUpdates();
        }),
    );
    feed.version = NEWER;
    await check(opened);
    await readyIs(opened, NEWER);
    assert.equal(await restart(opened), NEWER);
  },

  "the disk is full": async () => {
    const image = Path.join(home, "small.dmg");
    const cache = updaterCache();
    const { size } = releases[READY];
    // The ready one, the updater's own copy of it and a third of the newer.
    const megabytes = Math.ceil((size * 2.33) / 1024 / 1024) + 12;
    FS.mkdirSync(cache, { recursive: true });
    run("hdiutil", "create", "-size", `${megabytes}m`, "-fs", "HFS+", "-volname", "e2e", image);
    run("hdiutil", "attach", image, "-mountpoint", cache, "-nobrowse", "-owners", "off");
    try {
      const opened = await open();
      await getReady(opened);
      feed.version = NEWER;
      await check(opened);
      await until("the download to fail", () => appLog().includes(`${NEWER} was not downloaded`));
      assert.match(appLog(), /was not downloaded[^]*ENOSPC/);
      await assertStayedReady(opened);
      assert.equal(await restart(opened), READY);
    } finally {
      await killApp();
      quietly("hdiutil", "detach", cache, "-force");
    }
  },

  "killed in the middle of the newer one": async () => {
    const killed = await open();
    await getReady(killed);
    Object.assign(feed, { version: NEWER, mode: "stalls" });
    await check(killed);
    await downloadStarted(`${NEWER} stalls`);
    await sleep(2_000);
    await killApp();
    // The ready one is still whole: it isn't fetched again.
    Object.assign(feed, { version: READY, mode: "whole", downloads: [] });
    const opened = await open();
    await getReady(opened);
    assert.deepEqual(feed.downloads, []);
    feed.version = NEWER;
    await check(opened);
    await readyIs(opened, NEWER);
    assert.equal(await restart(opened), NEWER);
  },

  "quit without a restart after the newer one came": async () => {
    const first = await open();
    await getReady(first);
    feed.version = NEWER;
    await check(first);
    await readyIs(first, NEWER);
    await first.app.close();
    await killApp();
    assert.equal(installedVersion(), INSTALLED);
    feed.downloads = [];
    const opened = await open();
    await check(opened);
    await opened.page.evaluate(() => globalThis.desktopBridge.downloadUpdate());
    assert.equal((await stateOf(opened)).downloadedVersion, NEWER);
    assert.deepEqual(feed.downloads, []);
    assert.equal(await restart(opened), NEWER);
  },
};

const failed = [];
for (const [name, scenario] of Object.entries(scenarios)) {
  if (only && !name.includes(only)) continue;
  const started = Date.now();
  console.log(`\n• ${name}`);
  home = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-update-e2e-"));
  try {
    await freshInstall();
    await scenario();
    console.log(`  ok, ${Math.round((Date.now() - started) / 1000)} s`);
  } catch (error) {
    failed.push(name);
    console.log(`  FAILED: ${error?.stack ?? error}`);
    console.log(`  downloads: ${JSON.stringify(feed.downloads)}, installed: ${installedVersion()}`);
    const tail = (file) =>
      FS.existsSync(file) ? FS.readFileSync(file, "utf8").split("\n").slice(-60).join("\n") : "-";
    console.log(`  --- app\n${tail(logOf(home))}`);
    const shipIt = Path.join(caches, "com.unotools.work.ShipIt");
    console.log(`  --- ShipIt\n${tail(Path.join(shipIt, "ShipIt_stderr.log"))}`);
  }
}
await killApp();
server.closeAllConnections();
server.close();
console.log(failed.length === 0 ? "\nAll passed." : `\nFailed: ${failed.join("; ")}`);
process.exit(failed.length === 0 ? 0 : 1);
