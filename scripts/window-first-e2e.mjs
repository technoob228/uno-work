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
 * one with the shell's channel taken away. The "network" scenarios are real but
 * need their own network namespace (Linux; see .github/workflows/window-first.yml).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  createWorkspace,
  launchApp,
  errorBoxes,
  launchSteps,
  mainPage,
  pickFreePort,
  quitTrail,
  requireBuild,
  serverPids,
  setServerDelay,
  setServerKind,
  shellLog,
  sleep,
  startCloudStub,
  waitFor,
} from "./lib/desktop-e2e.mjs";

const logDir = process.env.WINDOW_FIRST_E2E_LOG_DIR;
/** Inside an own network namespace (see the workflow): a real network to take away. */
const ownNetwork = process.env.WINDOW_FIRST_E2E_OWN_NETWORK === "1";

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

const visible = (page, testId) =>
  page.evaluate((id) => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    return element !== null && element.getClientRects().length > 0;
  }, testId);
const sees = (page, testId, timeoutMs = 15_000) =>
  waitFor(`${testId} on screen`, () => visible(page, testId), timeoutMs, 50);
const text = (page, testId) =>
  page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.innerText ?? "", testId);
/** What the server has really written down, read past the interface. */
function stored(workspace, query) {
  const database = new DatabaseSync(join(workspace.stateDir, "state.sqlite"), { readOnly: true });
  try {
    return database.prepare(query).all();
  } finally {
    database.close();
  }
}
const storedMessages = (workspace) =>
  stored(workspace, "SELECT thread_id, text FROM projection_thread_messages WHERE role = 'user'");
const storedFolders = (workspace) =>
  stored(
    workspace,
    "SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL ORDER BY workspace_root",
  ).map((project) => project.workspace_root);

const send = async (page, words) => {
  await sees(page, "home-composer", 30_000);
  await page.fill('[data-testid="home-composer"]', words);
  await page.click('button[aria-label="Start"]');
};
const sent = (workspace, words) =>
  storedMessages(workspace).filter((message) => message.text === words);
/** The desktop app keeps its address after the `#`. */
const goTo = (page, path) => page.evaluate((to) => void (window.location.hash = to), path);

const windowShown = (run) =>
  run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));
const setNetwork = (up) =>
  execFileSync("ip", ["link", "set", "uno-e2e", up ? "up" : "down"], { stdio: "inherit" });

/** What a person leaves in the window: a note in localStorage, a set-aside message (⌘S) with a file. */
const keep = (page, note) =>
  page.evaluate(async (words) => {
    localStorage.setItem("uno:e2e:note", words);
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("uno-work-stash", 1);
      request.addEventListener("upgradeneeded", () =>
        request.result.createObjectStore("stash", { keyPath: "id" }),
      );
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("stash", "readwrite");
      transaction.objectStore("stash").put({
        id: "e2e",
        createdAt: new Date(0).toISOString(),
        text: words,
        quotes: [],
        // Nothing the app stores today, but the way over must not turn dates into words.
        savedAt: new Date(0),
        files: [
          new File([new Uint8Array([0, 255, 10, 13]), words], "photo.png", { type: "image/png" }),
        ],
      });
      transaction.addEventListener("complete", resolve);
      transaction.addEventListener("error", () => reject(transaction.error));
    });
    db.close();
  }, note);
const kept = (page) =>
  page.evaluate(async () => {
    const note = localStorage.getItem("uno:e2e:note");
    const names = (await indexedDB.databases()).map((database) => database.name);
    if (!names.includes("uno-work-stash")) return { note, message: null };
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("uno-work-stash");
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
    const entry = await new Promise((resolve, reject) => {
      const request = db.transaction("stash").objectStore("stash").get("e2e");
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
    db.close();
    if (!entry) return { note, message: null };
    const file = entry.files[0];
    const bytes = new Uint8Array(await file.arrayBuffer());
    return {
      note,
      message: entry.text,
      date: entry.savedAt instanceof Date,
      file: `${file.name} ${file.type} ${bytes.slice(0, 4).join(",")} ${new TextDecoder().decode(bytes.slice(4))}`,
    };
  });
function assertKept(found, words) {
  const expected = {
    note: words,
    message: words,
    date: true,
    file: `photo.png image/png 0,255,10,13 ${words}`,
  };
  assert(
    JSON.stringify(found) === JSON.stringify(expected),
    `lost on the way: ${JSON.stringify(found)}`,
  );
}

const scenarios = {
  async "first start: says that it starts"({ start, shot }) {
    const run = await start({ serverDelayMs: 8_000 });
    const page = await mainPage(run);
    await sees(page, "window-first-starting");
    await waitFor("words about the start", async () =>
      /Starting/.test(await text(page, "window-first-starting")),
    );
    assert(await windowShown(run), "the window is not shown to the person");
    assert((await hands(page)).status === "starting", "the server was there already");
    await shot(page, "first-start");
    await mounted(page);
    assert(!(await visible(page, "window-first-starting")), "still says that it starts");
    await sees(page, "home-composer");
    await shot(page, "first-start-ready");
  },

  async "later start: the app at once, the server after"({ start, shot }) {
    const port = await pickFreePort();
    const first = await start({ port });
    await mounted(await mainPage(first));
    await first.close();
    assert(!first.closed().forced, "the app did not quit");

    const run = await start({ port, serverDelayMs: 10_000 });
    const page = await mainPage(run);
    await markPage(page);
    await sees(page, "home-composer");
    const usable = run.since();
    await page.fill('[data-testid="home-composer"]', "typed before the server");
    assert((await hands(page)).status === "starting", "the server was there already");
    assert(await windowShown(run), "the window is not shown to the person");
    await waitFor("Starting… in the computer chip", async () =>
      /Starting/.test(await page.evaluate(() => document.body.innerText)),
    );
    // Home stops waiting for its lists after 1.5 s: it must not call them empty.
    await sleep(2_500);
    assert((await hands(page)).status === "starting", "the server was there already");
    const early = await page.evaluate(
      () =>
        document.body.innerText.match(
          /No chats yet|Nothing waits for you|Nothing in progress/,
        )?.[0],
    );
    assert(!early, `said before the server could know: ${early}`);
    await shot(page, "later-start");
    assert(
      await page.evaluate(() => document.documentElement.dataset.unoMounted !== "1"),
      "called confirmed before the server answered",
    );
    await mounted(page);
    await waitFor("the chip says nothing again", async () =>
      page.evaluate(() => !/Starting…/.test(document.body.innerText)),
    );
    assert(await samePage(page), "the page was reloaded on the way");
    const typed = await page.inputValue('[data-testid="home-composer"]');
    assert(typed === "typed before the server", `the text is gone: ${JSON.stringify(typed)}`);
    assert(await signedIn(page), "not signed in");
    await shot(page, "later-start-ready");
    return { usable, quit: first.closed().ms };
  },

  async "with a bot, as most people have: written and sent before the server"({ start, shot }) {
    const cloud = await startCloudStub({ bot: "Cooper" });
    try {
      const port = await pickFreePort();
      const first = await start({ port, cloud });
      await mounted(await mainPage(first));
      await first.close();

      const run = await start({ port, cloud, serverDelayMs: 12_000 });
      const page = await mainPage(run);
      const box = page
        .locator(
          '[data-testid="home-universal-composer"] [data-testid="composer-editor"], [data-testid="home-universal-composer"] textarea',
        )
        .first();
      await box.waitFor({ state: "visible", timeout: 10_000 });
      const usable = run.since();
      await box.click();
      await page.keyboard.type("to the bot, before the server");
      assert((await hands(page)).status === "starting", "the server was there already");
      await shot(page, "bot-typed-before-the-server");
      await page.keyboard.press("Enter");
      await waitFor("the bot was told", async () => cloud.heard.length > 0, 8_000);
      const early = (await hands(page)).status === "starting";
      await shot(page, "bot-sent-before-the-server");
      await handsAre(page, "ready");
      await waitFor("the reply on screen", async () =>
        (await page.evaluate(() => document.body.innerText)).includes("Heard."),
      );
      await sleep(4_000);
      await shot(page, "bot-sent-after");
      assert(
        JSON.stringify(cloud.heard) === JSON.stringify(["to the bot, before the server"]),
        `the bot was told ${JSON.stringify(cloud.heard)}`,
      );
      return { usable, toldBeforeTheServer: early };
    } finally {
      await cloud.close();
    }
  },

  async "sent before the server: one chat, one message, one folder"({ start, workspace, shot }) {
    const port = await pickFreePort();
    const first = await start({ port });
    const page1 = await mainPage(first);
    await mounted(page1);
    await send(page1, "the usual way");
    await waitFor(
      "the first message stored",
      async () => sent(workspace, "the usual way").length > 0,
    );
    await first.close();
    const folders = storedFolders(workspace);

    const run = await start({ port, serverDelayMs: 15_000 });
    const page = await mainPage(run);
    await send(page, "before the server");
    assert((await hands(page)).status === "starting", "the server was there already");
    await shot(page, "sent-before-the-server");
    // An empty box here would take a second message, and one of the two would be lost.
    await goTo(page, "/settings/general");
    await waitFor("Settings open", async () => !(await visible(page, "home-composer")));
    await goTo(page, "/");
    await sees(page, "sends-when-ready");
    const waiting = await page.inputValue('[data-testid="home-composer"]');
    assert(waiting === "before the server", `Home shows ${JSON.stringify(waiting)}`);
    assert(await page.isDisabled('button[aria-label="Start"]'), "Start can be pressed again");
    assert((await hands(page)).status === "starting", "the server was there already");
    await shot(page, "sent-before-the-server-back-home");
    await handsAre(page, "ready");
    await waitFor(
      "the message stored",
      async () => sent(workspace, "before the server").length > 0,
    );
    // Time enough for a second try of the same message to show up.
    await sleep(8_000);
    await shot(page, "sent-before-the-server-after");
    assert(
      sent(workspace, "before the server").length === 1,
      "the message was sent more than once",
    );
    assert(
      JSON.stringify(storedFolders(workspace)) === JSON.stringify(folders),
      `folders before: ${JSON.stringify(folders)}, after: ${JSON.stringify(storedFolders(workspace))}`,
    );
  },

  async "a new chat's message waits for the server, however long"({ start, workspace, shot }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    await send(page, "makes the folder");
    await waitFor(
      "the first message stored",
      async () => sent(workspace, "makes the folder").length > 0,
    );
    // On its way to being stored the first message passes through a draft of its own.
    await waitFor("the chat open", async () => /#\/(?!draft\/)[^/]+\/[^/]+/.test(page.url()));
    await waitFor("an empty chat", async () => {
      if (page.url().includes("/draft/")) return true;
      await page.keyboard.press("ControlOrMeta+Shift+N");
      await sleep(500);
      return page.url().includes("/draft/");
    });
    await sees(page, "composer-editor");
    setServerKind(workspace, "broken", true);
    process.kill(await oneServer(run), "SIGKILL");
    await handsAre(page, "restarting", 5_000);
    await page.click('[data-testid="composer-editor"]');
    await page.keyboard.type("sent while it was away");
    await page.keyboard.press("Enter");
    await sees(page, "sends-when-ready");
    await shot(page, "new-chat-sent-while-away");
    await handsAre(page, "down", 45_000);
    // Longer than a request from Home is kept when nothing explains the wait.
    await sleep(20_000);
    setServerKind(workspace, "broken", false);
    await page.click('[data-testid="hands-down-notice"] button:has-text("Try again")');
    await handsAre(page, "ready");
    await waitFor(
      "the message stored",
      async () => sent(workspace, "sent while it was away").length > 0,
    );
    await sleep(3_000);
    assert(sent(workspace, "sent while it was away").length === 1, "sent more than once");
    await shot(page, "new-chat-sent-after");
  },

  async "later start, but it is another computer now"({ start, workspace }) {
    const port = await pickFreePort();
    const first = await start({ port });
    const page = await mainPage(first);
    await mounted(page);
    const remembered = (target) =>
      target.evaluate(
        () => JSON.parse(localStorage.getItem("uno:window-first:computer") ?? "{}").environmentId,
      );
    const before = await remembered(page);
    assert(before, "nothing remembered after the first start");
    await first.close();
    rmSync(join(workspace.stateDir, "environment-id"));

    const run = await start({ port, serverDelayMs: 5_000 });
    const second = await mainPage(run);
    await sees(second, "home-composer");
    await second.fill('[data-testid="home-composer"]', "typed before the page starts over");
    await markPage(second);
    await waitFor("the page starts over", async () => !(await samePage(second)), 30_000);
    await mounted(second);
    await sees(second, "home-composer");
    const typed = await second.inputValue('[data-testid="home-composer"]');
    assert(typed === "typed before the page starts over", `the text is gone: ${typed}`);
    const after = await remembered(second);
    assert(after && after !== before, "still remembers the computer that is gone");
  },

  async "open app: the server is gone for good, then back"({ start, workspace, shot }) {
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    await sees(page, "home-composer");
    await markPage(page);
    setServerKind(workspace, "broken", true);
    process.kill(await oneServer(run), "SIGKILL");
    await handsAre(page, "restarting", 5_000);
    await sees(page, "hands-down-notice", 45_000);
    assert(/several times/.test(await text(page, "hands-down-notice")), "the reason is not said");
    await shot(page, "server-gone");
    await page.fill('[data-testid="home-composer"]', "typed while it was away");
    await goTo(page, "/settings/general");
    await waitFor("Settings open", async () => !(await visible(page, "home-composer")));
    await sees(page, "hands-down-notice");
    await shot(page, "server-gone-settings");
    await goTo(page, "/");
    await sees(page, "home-composer");
    setServerKind(workspace, "broken", false);
    await page.click('[data-testid="hands-down-notice"] button:has-text("Try again")');
    await handsAre(page, "ready");
    await waitFor("the notice is gone", async () => !(await visible(page, "hands-down-notice")));
    assert(await samePage(page), "the page was reloaded");
    const typed = await page.inputValue('[data-testid="home-composer"]');
    assert(typed === "typed while it was away", `the text is gone: ${JSON.stringify(typed)}`);
    assert(await signedIn(page), "signed out");
  },

  async "the port is taken: drafts come along, there and back"({ start }) {
    const first = await start({ port: 0 });
    const page1 = await mainPage(first);
    await mounted(page1);
    await keep(page1, "written at the usual address");
    const usual = new URL(page1.url());
    await first.close();

    // Another program lives there now. It must not hear a word from us.
    const heard = [];
    const stranger = createServer((request, response) => {
      // The server looks for apps on this computer; it says who it is and brings nothing of ours.
      if (/\(app discovery\)/.test(request.headers["user-agent"] ?? "")) return response.end();
      heard.push(request.url);
      response.end("<title>somebody else</title>");
    });
    await new Promise((done) => stranger.listen(Number(usual.port), "127.0.0.1", done));
    try {
      const second = await start({ port: 0 });
      const page2 = await mainPage(second);
      await mounted(page2);
      assert(new URL(page2.url()).port !== usual.port, "the port was not taken");
      assertKept(await kept(page2), "written at the usual address");
      await keep(page2, "written at the other address");
      await second.close();
    } finally {
      stranger.closeAllConnections();
      await new Promise((done) => stranger.close(done));
    }
    assert(heard.length === 0, `the other program was asked for ${heard.join(", ")}`);

    const third = await start({ port: 0 });
    const page3 = await mainPage(third);
    await mounted(page3);
    assert(new URL(page3.url()).port === usual.port, "not back at the usual address");
    assertKept(await kept(page3), "written at the other address");
    assert(await signedIn(page3), "not signed in");
  },

  async "network: starts without any, keeps working when it comes and goes"({ start, shot }) {
    if (!ownNetwork) return "skipped: needs its own network namespace";
    setNetwork(false);
    const run = await start();
    const page = await mainPage(run);
    await mounted(page);
    await markPage(page);
    const online = () => page.evaluate(() => navigator.onLine);
    assert((await online()) === false, "the network was there");
    const server = await oneServer(run);
    await sees(page, "home-composer");
    await shot(page, "no-network");
    for (const up of [true, false, true]) {
      setNetwork(up);
      await waitFor(`online: ${up}`, async () => (await online()) === up);
      await sleep(2_000);
      assert(await signedIn(page), "the computer's own server is not reached");
      assert((await hands(page)).status === "ready", "the network changed the server's state");
    }
    assert((await oneServer(run)) === server, "the server was restarted");
    assert(await samePage(page), "the page was reloaded");
  },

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
      const pages = BrowserWindow.getAllWindows().map((window) => window.webContents.getURL());
      const response = await fetch(
        pages.find((url) => url.startsWith("http") && !url.includes("/summon")),
      );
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

  async "server cannot start, then can"({ start, workspace, shot }) {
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
    await waitFor("a way out", async () =>
      /Try again/.test(await text(page, "window-first-starting")),
    );
    await shot(page, "cannot-start");
    setServerKind(workspace, "broken", false);
    await page.click('[data-testid="window-first-starting"] button:has-text("Try again")');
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
  const runs = [];
  const startedAt = Date.now();
  try {
    const details = await scenarios[name]({
      workspace,
      shot: async (page, file) => {
        if (!logDir) return;
        mkdirSync(logDir, { recursive: true });
        await page.screenshot({ path: join(logDir, `${file}.png`) });
      },
      start: async ({ serverDelayMs = 0, windowFirst = true, port, cloud: own } = {}) => {
        const settings = { ...workspace.readSettings(), windowFirst };
        writeFileSync(workspace.settingsPath, JSON.stringify(settings));
        run = await launchApp(workspace, {
          port: port ?? (await pickFreePort()),
          cloudUrl: (own ?? cloud).url,
          serverDelayMs,
          env: { UNO_E2E_COLLECT_GARBAGE: "1" },
        });
        runs.push(run);
        return run;
      },
    });
    const boxes = errorBoxes(workspace);
    assert(boxes.length === 0, "the app showed an error box");
    for (const page of run?.app.windows() ?? []) {
      const words = await page.evaluate(() => document.body.innerText).catch(() => "");
      assert(!words.includes("Something went wrong"), `the interface broke: ${words}`);
    }
    if (run && !run.exited()) await run.close();
    assert(!runs.some((each) => each.closed()?.forced), "the app did not quit");
    const quits = runs.map((each) => {
      const closed = each.closed();
      return closed?.lingered ? `over ${closed.ms}` : (closed?.ms ?? null);
    });
    const slow = runs.map((each) => each.output().split("[e2e] still quitting:")[1]).find(Boolean);
    if (slow) console.log(`${name}: quits slowly\n${slow}`);
    return { name, ok: true, ms: Date.now() - startedAt, details, quits };
  } catch (error) {
    const boxes = errorBoxes(workspace);
    if (boxes.length > 0) error.message += `\n${boxes.join("\n")}`;
    if (logDir) {
      mkdirSync(logDir, { recursive: true });
      const base = name.replace(/[^a-z0-9]+/gi, "-");
      for (const [index, page] of (run?.app.windows() ?? []).entries()) {
        const path = join(logDir, `${base}-window${index + 1}.png`);
        await page.screenshot({ path, timeout: 5_000 }).catch(() => undefined);
      }
      const file = join(logDir, `${base}.log`);
      writeFileSync(
        file,
        [
          error?.stack ?? error,
          ...runs.map((each, index) => `--- start ${index + 1}\n${each.output()}`),
          `--- quits\n${quitTrail(workspace)}`,
          `--- what the shell said\n${shellLog(workspace)}`,
          workspace.log(),
        ].join("\n\n"),
      );
    }
    const tail = run?.output().split("\n").slice(-25).join("\n") ?? "";
    return { name, ok: false, ms: Date.now() - startedAt, error: `${error}\n${tail}` };
  } finally {
    if (run && !run.exited()) await run.close();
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
      const details =
        (result.details ? ` ${JSON.stringify(result.details)}` : "") +
        (result.quits ? ` quits: ${result.quits.join(", ")} ms` : "");
      console.log(`${result.ok ? "ok  " : "FAIL"} ${name} (${result.ms} ms)${details}`);
      if (!result.ok) console.log(result.error);
    }
  }),
);
await cloud.close();
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
