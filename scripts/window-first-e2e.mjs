#!/usr/bin/env node
/**
 * "Window first" on the REAL built app: the window opens before the server,
 * and stays through every way the server can fail. Linux needs a display
 * (`xvfb-run -a`). Build first: `bun run build:desktop`.
 *
 *   node scripts/window-first-e2e.mjs [scenario…]
 *
 * Imitations, not the real thing: a slow server is held before its first line,
 * a computer's sleep is SIGSTOP + the `resume` event, an older server is this
 * one with the shell's channel taken away.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  createWorkspace,
  launchApp,
  launchSteps,
  mainPage,
  pickFreePort,
  requireBuild,
  serverPids,
  setServerDelay,
  setServerKind,
  sleep,
  startCloudStub,
  waitFor,
} from "./lib/desktop-e2e.mjs";

const logDir = process.env.WINDOW_FIRST_E2E_LOG_DIR;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const hands = (page) => page.evaluate(() => window.desktopBridge?.hands?.getState() ?? null);
const handsAre = (page, status, timeoutMs = 30_000) =>
  waitFor(`hands ${status}`, async () => (await hands(page))?.status === status, timeoutMs, 50);
const mounted = (page, timeoutMs = 30_000) =>
  waitFor(
    "the interface with the server behind it",
    () => page.evaluate(() => document.documentElement.dataset.unoMounted === "1"),
    timeoutMs,
    50,
  );
const signedIn = (page) =>
  page.evaluate(async () => {
    const response = await fetch("/api/auth/session");
    return response.ok && (await response.json()).authenticated === true;
  });
/** Set in the page, gone after any reload: proves the page is still the same one. */
const markPage = (page) => page.evaluate(() => void (window.__e2eSamePage = true));
const samePage = (page) => page.evaluate(() => window.__e2eSamePage === true);
const oneServer = async (run) => {
  const pids = serverPids(run.pid);
  assert(pids.length === 1, `expected one server, found ${pids.length}`);
  return pids[0];
};

const scenarios = {
  async "opens before the server"({ start, workspace }) {
    const run = await start({ serverDelayMs: 6_000 });
    const page = await mainPage(run);
    await markPage(page);
    assert((await hands(page))?.status === "starting", "the page is not told that it starts");
    const opened = run.since();
    await handsAre(page, "ready");
    await mounted(page);
    const steps = launchSteps(workspace, run.startedAt);
    assert(opened < steps["server listening"], "the window waited for the server");
    assert(await samePage(page), "the page was reloaded on the way");
    assert(await signedIn(page), "not signed in once the server is there");
    return { windowWithPage: opened, serverListening: steps["server listening"] };
  },

  async "server crashes, the window stays"({ start }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    await markPage(page);
    process.kill(await oneServer(run), "SIGKILL");
    await handsAre(page, "restarting", 5_000);
    const second = await run.app.evaluate(async ({ BrowserWindow }) => {
      const response = await fetch(BrowserWindow.getAllWindows()[0].webContents.getURL());
      return { status: response.status, html: (await response.text()).includes("/assets2/") };
    });
    assert(second.status === 200 && second.html, "no page while the server is away");
    await handsAre(page, "ready");
    assert(await samePage(page), "the page was reloaded");
    assert(await signedIn(page), "signed out by the restart");
    await oneServer(run);
  },

  async "reload while the server is away"({ start, workspace }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    setServerDelay(workspace, 4_000);
    process.kill(await oneServer(run), "SIGKILL");
    await handsAre(page, "restarting", 5_000);
    await page.reload({ waitUntil: "domcontentloaded" });
    assert((await hands(page))?.status === "restarting", "the reloaded page is not told");
    await handsAre(page, "ready");
    await mounted(page);
    assert(await signedIn(page), "signed out");
  },

  async "server cannot start, then can"({ start, workspace }) {
    setServerKind(workspace, "broken", true);
    const run = await start();
    const page = await mainPage(run);
    await handsAre(page, "restarting", 15_000);
    await handsAre(page, "down", 45_000);
    const state = await hands(page);
    assert(
      /several times/.test(state.reason ?? ""),
      `no reason a person can read: ${state.reason}`,
    );
    assert(workspace.readSettings().uno2Enabled === true, "2.0 was switched off");
    assert(!run.exited(), "the app quit");
    setServerKind(workspace, "broken", false);
    await page.evaluate(() => window.desktopBridge.hands.retry());
    await handsAre(page, "ready");
    await mounted(page);
    await oneServer(run);
  },

  async "older server keeps the port itself"({ start, workspace }) {
    setServerKind(workspace, "old", true);
    const run = await start();
    const page = await mainPage(run);
    await handsAre(page, "ready");
    await mounted(page, 45_000);
    assert(await signedIn(page), "not signed in");
    await oneServer(run);
  },

  async "short sleep: the server is not touched"({ start }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    const server = await oneServer(run);
    process.kill(server, "SIGSTOP");
    await run.app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
    await sleep(12_000);
    process.kill(server, "SIGCONT");
    await waitFor("an answer", () => signedIn(page));
    await sleep(3_000);
    assert((await oneServer(run)) === server, "a slow server was restarted");
    assert((await hands(page)).status === "ready", "not ready after waking up");
  },

  async "server hangs after sleep: a new one starts"({ start }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    await markPage(page);
    const server = await oneServer(run);
    process.kill(server, "SIGSTOP");
    await run.app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
    await handsAre(page, "restarting", 70_000);
    await handsAre(page, "ready", 30_000);
    assert((await oneServer(run)) !== server, "the hung server is still there");
    assert(await samePage(page), "the page was reloaded");
    assert(await signedIn(page), "signed out");
  },

  async "switched off: the window waits, as before"({ start, workspace }) {
    const run = await start({ serverDelayMs: 3_000, windowFirst: false });
    const page = await mainPage(run);
    const steps = launchSteps(workspace, run.startedAt);
    assert(steps["window created"] >= steps["server listening"], "the window did not wait");
    assert((await page.evaluate(() => "hands" in window.desktopBridge)) === false, "hands leaked");
    await mounted(page);
  },
};

async function play(name, cloud) {
  const workspace = createWorkspace("window-first");
  let run = null;
  const startedAt = Date.now();
  try {
    const details = await scenarios[name]({
      workspace,
      start: async ({ serverDelayMs = 0, windowFirst = true, port } = {}) => {
        const settings = { ...workspace.readSettings(), windowFirst };
        writeFileSync(workspace.settingsPath, JSON.stringify(settings));
        run = await launchApp(workspace, {
          port: port ?? (await pickFreePort()),
          cloudUrl: cloud.url,
          serverDelayMs,
        });
        return run;
      },
    });
    return { name, ok: true, ms: Date.now() - startedAt, details };
  } catch (error) {
    if (logDir) {
      mkdirSync(logDir, { recursive: true });
      const file = join(logDir, `${name.replace(/[^a-z0-9]+/gi, "-")}.log`);
      writeFileSync(
        file,
        `${error?.stack ?? error}\n\n${run?.output() ?? ""}\n\n${workspace.log()}`,
      );
    }
    const tail = run?.output().split("\n").slice(-25).join("\n") ?? "";
    return { name, ok: false, ms: Date.now() - startedAt, error: `${error}\n${tail}` };
  } finally {
    await run?.close();
    workspace.cleanup();
  }
}

requireBuild();
const wanted = process.argv.slice(2);
const names = Object.keys(scenarios).filter(
  (name) => wanted.length === 0 || wanted.some((part) => name.includes(part)),
);
const cloud = await startCloudStub();
const results = [];
// Two at a time: they are mostly waiting, and each has its own home and port.
const queue = [...names];
await Promise.all(
  [0, 1].map(async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const result = await play(name, cloud);
      results.push(result);
      const details = result.details ? ` ${JSON.stringify(result.details)}` : "";
      console.log(`${result.ok ? "ok  " : "FAIL"} ${name} (${result.ms} ms)${details}`);
      if (!result.ok) console.log(result.error);
    }
  }),
);
await cloud.close();
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
