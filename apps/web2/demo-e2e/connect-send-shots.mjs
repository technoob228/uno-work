// Walk of the 22.12 asks on the demo build of Work 2.0: what's connected shows
// by itself, AI plans on start, sending (slow and failing bot service), the
// quiet line, the task list in the right panel. Run it on the base branch's
// build for "before". Tolerant: a step that isn't there is logged.
//   DEMO_DIST=<build> node demo-e2e/connect-send-shots.mjs <out-dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { composer, dismissBanners, launch, openMainChat, serve } from "./harness.mjs";

const out = process.argv[2] ?? "demo-e2e/shots/connect-send";
mkdirSync(out, { recursive: true });
const numbers = {};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const at = (minute) => new Date(Date.UTC(2026, 11, 22, 9, minute)).toISOString();

// ── A bot service on the wire: slow to answer, failing on request ───────────
const PARAGRAPH =
  "The release is built and checked on both systems. Two things are left: the notes for the site and a last look at the update screen. I start with the notes.";
const bot = {
  id: "cooper",
  name: "Cooper",
  emoji: "🛠️",
  role: "Release helper",
  projects: ["shop"],
  allowed_computers: [],
  model_roles: {},
  engine: "fluid",
  onboarding: { status: "completed" },
  created_at: at(0),
  updated_at: at(0),
};
const task = (id, status, title) => ({
  id,
  bot_id: "cooper",
  title,
  wish: title,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "The computer stopped answering before the check was over",
  created_at: at(1),
  updated_at: at(2),
});
const tasks = [
  task("t1", "failed", "After the sign-in the plan does not show in the limits or anywhere else"),
  task("t2", "running", "Check that the notes on the site match what is really in the release"),
];
const seen = new Set();
const service = { fail: false, delay: 4_000, posts: [], messages: [] };
const posts = (start) => service.posts.filter((text) => text.startsWith(start)).length;
let seq = 0;
const say = (sender, text) => {
  seq += 1;
  const message = { seq, id: `m${seq}`, sender, text, created_at: new Date().toISOString() };
  service.messages.push(message);
  return message;
};
for (let index = 0; index < 8; index += 1) {
  say("user", `How is part ${index + 1} going?`);
  say("bot", PARAGRAPH);
}
const api = createServer(async (request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  const reply = (status, body) => {
    response.writeHead(status, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
      "content-type": "application/json",
    });
    response.end(status === 204 ? undefined : JSON.stringify(body));
  };
  if (process.env.WALK_DEBUG && !seen.has(path)) console.log(request.method, path);
  seen.add(path);
  if (request.method === "OPTIONS") return reply(204);
  if (path === "/v1/bots") return reply(200, { bots: [bot] });
  if (path.endsWith("/stream"))
    return reply(200, { messages: service.messages, active_tasks: tasks });
  if (path.endsWith("/messages") && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { text } = JSON.parse(body);
    service.posts.push(text);
    if (service.fail) return reply(503, { error: "busy" });
    await wait(service.delay);
    const mine = say("user", text);
    return reply(200, {
      reply: say("bot", "On it."),
      user_message: mine,
      spawned_tasks: [],
      steered_tasks: [],
      memory_updates: [],
    });
  }
  if (path.endsWith("/tasks") && path !== "/v1/tasks") return reply(200, { tasks });
  if (path === "/v1/inbox") return reply(200, { items: [] });
  return reply(404, { error: "not here" });
});
await new Promise((done) => api.listen(0, "127.0.0.1", done));
const botsUrl = `http://127.0.0.1:${api.address().port}`;

const server = await serve();
const browser = await launch();
async function open({ query = "", hash = "", width = 1280, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => console.log("pageerror", String(error.message).slice(0, 200)));
  if (before) await page.addInitScript(before);
  await page.goto(`${server.url}?world=live&speed=3&panel=closed${query}${hash}`);
  await page.waitForFunction(() => Boolean(window.__assistDemo), null, { timeout: 30_000 });
  return page;
}
/** The demo's person gets a neutral name, the demo's own buttons step aside. */
async function shot(page, name) {
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.data.replace(/misha@[\w.]+/gi, "me@example.com").replace(/\bMisha\b/g, "Alex");
      if (text !== node.data) node.data = text;
      if (node.data === "MI") node.data = "AL";
      if (node.data.includes("Что смотреть")) node.parentElement.closest("button").hidden = true;
    }
  });
  await page.screenshot({ path: join(out, `${name}.png`) });
}
async function step(page, name, fn) {
  try {
    const value = await fn();
    if (value !== undefined) numbers[name] = value;
    console.log("ok  ", name, value === undefined ? "" : JSON.stringify(value));
  } catch (error) {
    console.log("FAIL", name, String(error.message).split("\n")[0].slice(0, 200));
    await shot(page, `fail-${name.replace(/\W+/g, "-")}`).catch(() => undefined);
  }
}
/** Milliseconds until `check` is true in the page; null = not within `limit`. */
async function until(check, limit = 6_000) {
  const from = Date.now();
  while (Date.now() - from < limit) {
    if (await check()) return Date.now() - from;
    await wait(15);
  }
  return null;
}
const bots = `&botsUrl=${encodeURIComponent(botsUrl)}&botsKey=demo`;

async function botChat() {
  const page = await open({ query: bots });
  await wait(1_500); // the setup opens once by itself; leave it for the chat
  await page.evaluate(() => (location.hash = "#/bots/cooper"));
  const input = page.getByTestId("bot-message-input");
  await input.waitFor().catch(async (error) => {
    await shot(page, "fail-bot-chat");
    console.log(page.url(), (await page.locator("body").innerText()).slice(0, 500));
    throw error;
  });
  await page.getByText(PARAGRAPH).last().waitFor();
  await dismissBanners(page);
  await wait(800);
  await shot(page, "03-bot-before-sending");
  await step(page, "bot: Enter twice, slow answer", async () => {
    await input.fill("Send me the notes when they are ready");
    await input.press("Enter");
    await input.press("Enter");
    const cleared = await until(async () => (await input.inputValue()) === "");
    const inFeed = await until(() =>
      page.getByTestId("bot-stream").getByText("Send me the notes").first().isVisible(),
    );
    await wait(1_500);
    await shot(page, "03-bot-just-sent");
    await wait(4_000);
    return {
      clearedMs: cleared,
      inFeedMs: inFeed,
      posts: posts("Send me the notes"),
    };
  });
  await step(page, "bot: service is down", async () => {
    service.fail = true;
    await input.fill("One more thing: add the prices");
    await input.press("Enter");
    await wait(2_500);
    await shot(page, "03-bot-not-sent");
    const state = {
      inBox: await input.inputValue(),
      inFeed: await page.getByTestId("bot-stream").getByText("One more thing").count(),
      posts: posts("One more thing"),
    };
    service.fail = false;
    service.delay = 300;
    if (await page.getByTestId("send-again").isVisible()) {
      await page.getByTestId("send-again").click();
      await wait(1_500);
      await shot(page, "03-bot-sent-again");
      state.copiesAfterSendAgain = await page
        .getByTestId("bot-stream")
        .getByText("One more thing")
        .count();
    }
    return state;
  });
  await step(page, "task list by the box", async () => {
    // The conversation keeps its place while the list is open.
    const top = () => page.getByText(PARAGRAPH).last().evaluate((n) => n.getBoundingClientRect().top);
    const before = await top();
    const shelf = page.getByTestId("bot-active-tasks-shelf").getByRole("button").first();
    await shelf.click();
    await wait(400);
    await shot(page, "04-task-list-open");
    const moved = Math.round((await top()) - before);
    await page.getByTestId("bot-active-tasks-shelf").getByRole("button").first().click();
    return { conversationMovesBy: moved };
  });
  await step(page, "tasks in the right panel", async () => {
    await page.getByRole("button", { name: /panel/i }).last().click();
    await wait(600);
    // The panel opens on its last tab; "+" is the start page with the tasks.
    if (!(await page.getByTestId("bot-panel-tasks-section").isVisible()))
      await page.getByRole("button", { name: "Open in the panel" }).last().click();
    const section = page.getByTestId("bot-panel-tasks-section");
    await section.waitFor();
    await wait(500);
    await section.scrollIntoViewIfNeeded();
    await shot(page, "05-panel-tasks");
    return section.evaluate((node) => {
      let box = node.parentElement;
      while (box && getComputedStyle(box).overflowY !== "auto") box = box.parentElement;
      return { wide: box?.scrollWidth, panel: box?.clientWidth };
    });
  });
  await page.context().close();
}

async function regularChat() {
  const page = await open();
  await wait(1_500);
  await dismissBanners(page);
  await step(page, "chat: Enter twice", async () => {
    await openMainChat(page);
    await wait(1_500);
    const box = composer(page);
    await box.click();
    await box.fill("Put the new prices on the page");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const cleared = await until(
      async () => !(await box.innerText()).includes("Put the new prices"),
    );
    const inFeed = await until(() =>
      page.getByText("Put the new prices on the page").first().isVisible(),
    );
    await shot(page, "03-chat-just-sent");
    await wait(2_000);
    return {
      clearedMs: cleared,
      inFeedMs: inFeed,
      copies: await page.getByText("Put the new prices on the page", { exact: true }).count(),
    };
  });
  await page.context().close();
}

/** The account answers late, the computers at once. */
async function aiOnStart() {
  const page = await open({
    query: "&plans=full",
    before: () => {
      const real = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const url = String(args[0]?.url ?? args[0]);
        if (/\/ai\/sources(\?|$)/.test(url) && !window.__accountUp) {
          await new Promise((done) => {
            const tick = setInterval(() => window.__accountUp && (clearInterval(tick), done()), 50);
          });
        }
        return real(...args);
      };
    },
  });
  await step(page, "AI settings while the account is silent", async () => {
    await page.evaluate(() => (location.hash = "#/settings/ai"));
    await wait(2_500);
    await dismissBanners(page);
    await shot(page, "02-ai-account-silent");
    await page.evaluate(() => (window.__accountUp = true));
    await wait(1_500);
    await shot(page, "02-ai-account-answered");
  });
  await page.context().close();
}

/** Written on Home to a bot that takes its time to answer. */
async function fromHome() {
  const page = await open({ query: bots });
  await wait(1_500);
  await page.evaluate(() => (location.hash = "#/"));
  await step(page, "home: Enter twice, slow answer", async () => {
    const input = page.locator("main textarea, textarea").first();
    await input.waitFor();
    await dismissBanners(page);
    service.delay = 4_000;
    await input.fill("Is the site ready to publish?");
    await input.press("Enter");
    await input.press("Enter").catch(() => undefined);
    const inChat = await until(() =>
      page.getByTestId("bot-stream").getByText("Is the site ready").first().isVisible(),
    );
    await wait(300);
    await shot(page, "03-home-just-sent");
    await wait(5_000);
    return { inChatMs: inChat, posts: posts("Is the site ready") };
  });
  await page.context().close();
}

/** The second Google account, signed in through the system browser after 12 seconds. */
async function connectors() {
  const page = await open({
    before: () => {
      const grant = (id, account) => ({
        id,
        provider: "gmail",
        name: "Gmail & Calendar",
        available: true,
        connected: true,
        account,
        connected_at: `2026-12-22T09:0${id}:00Z`,
      });
      window.__grants = [grant(1, "me@example.com")];
      window.__signInWork = () => window.__grants.push(grant(2, "work@example.com"));
      window.open = () => null;
      const json = (body) =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      const real = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const url = String(args[0]?.url ?? args[0]);
        if (/connectors\/gmail\/start/.test(url)) return json({ authorizeUrl: "about:blank" });
        if (/work\/connectors(\?|$)/.test(url)) return json({ connectors: window.__grants });
        return real(...args);
      };
    },
  });
  await step(page, "setup: second Google account", async () => {
    await page.evaluate(() => (location.hash = "#/onboarding?rerun=1"));
    await page.getByTestId("canon-onboarding").waitFor();
    await dismissBanners(page);
    for (let index = 0; index < 2; index += 1) {
      await page.getByRole("button", { name: "Continue" }).last().click();
      await wait(400);
    }
    await page.getByText("me@example.com").first().waitFor();
    await page.getByTestId("canon-connector-add-gmail").click();
    await wait(12_000);
    await shot(page, "01-account-signing-in");
    await page.evaluate(() => window.__signInWork());
    const appears = await until(() => page.getByText("work@example.com").first().isVisible());
    await shot(page, "01-account-signed-in");
    return { appearsMs: appears };
  });
  await page.context().close();
}

// One bot service for both, so one after the other.
async function botsWalk() {
  await botChat();
  await fromHome();
}

const walks = { connectors, bots: botsWalk, chat: regularChat, ai: aiOnStart };
const chosen = process.argv[3]?.split(",") ?? Object.keys(walks);
await Promise.all(
  chosen.map((name) =>
    walks[name]().catch((error) => console.log("FAIL", name, String(error.message).slice(0, 200))),
  ),
);
writeFileSync(join(out, "numbers.json"), `${JSON.stringify(numbers, null, 2)}\n`);
await browser.close();
server.close();
api.close();
