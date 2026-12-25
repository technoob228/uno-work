/**
 * A pretend bot service for one chat window. It speaks the same HTTP as the
 * real one (`uno2/fluidBotsClient.ts`), streams its answers word by word and
 * keeps everything in memory, so a reload finds the chat as it was. The answers
 * are written in advance (`scenes.mjs`): no model works here.
 *
 *   node demo-e2e/bots-chat/service.mjs [port]
 *
 * Open the app with `?demo=assist&botsUrl=http://localhost:<port>&botsKey=demo`.
 * For a script: `POST /__reset`, `POST /__do {bot, tasks?, messages?, interim?,
 * replies?}` (`replies`: what it answers next), `GET /__sent` (what the app has
 * sent), `POST /__down {down}`.
 */
import http from "node:http";

import { breadPicture } from "./pages.mjs";
import { SCENES } from "./scenes.mjs";

const port = Number(process.argv[2] ?? 5795);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let bots = new Map();
let sent = [];
let down = false;

function reset() {
  bots = new Map(
    Object.entries(SCENES).map(([id, scene]) => [id, { replies: [], interim: null, ...scene() }]),
  );
  sent = [];
  down = false;
}
reset();

const append = (bot, message) => {
  const seq = (bot.messages.at(-1)?.seq ?? 0) + 1;
  const row = {
    seq,
    id: `${bot.profile.id}-m${seq}`,
    created_at: new Date().toISOString(),
    ...message,
  };
  bot.messages.push(row);
  return row;
};
const putTask = (bot, patch) => {
  const now = new Date().toISOString();
  const index = bot.tasks.findIndex((task) => task.id === patch.id);
  if (index < 0) bot.tasks.push({ created_at: now, updated_at: now, ...patch });
  else bot.tasks[index] = { ...bot.tasks[index], updated_at: now, ...patch };
};
const active = (bot) =>
  bot.tasks.filter((task) => ["queued", "running", "waiting_user"].includes(task.status));

/** Files are asked for with credentials, and then the page has to be named, not `*`. */
const cors = (request) => ({
  "access-control-allow-origin": request.headers.origin ?? "*",
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": request.headers["access-control-request-headers"] ?? "*",
  "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
});

/**
 * A press on a card, kept as the real service keeps it: the first answer stays,
 * and the chat gets the words of the button. Returns those words.
 */
function press(bot, value, isIt) {
  let label = null;
  for (const card of bot.messages.flatMap((message) => message.cards ?? []).filter(isIt)) {
    label ??=
      card.options?.find((option) => (option.value ?? option.label) === value)?.label ?? null;
    card.selected ??= value;
  }
  return label;
}

/** One scripted answer: thinking, what it looks at, words, then the finished message. */
async function answer(bot, body, put) {
  const pressed = body.card_id
    ? press(bot, String(body.text ?? ""), (card) => card.id === body.card_id)
    : null;
  const asked = append(bot, {
    sender: "user",
    text: pressed ?? String(body.text ?? ""),
    ...(body.card_id ? { card_id: body.card_id } : {}),
    ...(body.sent_id ? { sent_id: body.sent_id } : {}),
  });
  // One permission for many: everything that waited for it goes on by itself.
  if (body.text === "allow_access") {
    for (const task of bot.tasks.filter((item) => item.needs_you?.id === body.card_id)) {
      putTask(bot, { id: task.id, status: "running", needs_you: undefined, headline: undefined });
    }
  }
  const reply = bot.replies.shift() ?? { think: 700, text: "Понял.", speed: 22 };
  await wait(reply.think ?? 0);
  if (reply.interim) {
    const { ms, ...interim } = reply.interim;
    put({ interim: { ...interim, step: 1, at: new Date().toISOString() } });
    await wait(ms);
  }
  for (const word of reply.text.match(/\s*\S+/g) ?? []) {
    put({ step: 2, delta: word });
    await wait(reply.speed ?? 0);
  }
  for (const task of reply.start ?? [])
    putTask(bot, { ...task, updated_at: new Date().toISOString() });
  const said = append(bot, {
    sender: "bot",
    text: reply.text,
    route: { provider: "anthropic", model: "claude-opus-5-6" },
    ...(reply.cards ? { cards: reply.cards } : {}),
    ...(reply.blocks ? { blocks: reply.blocks } : {}),
    ...(reply.start ? { task_ids: reply.start.map((task) => task.id) } : {}),
  });
  put({
    done: {
      reply: said,
      user_message: asked,
      mode: "reply",
      spawned_tasks: reply.start ?? [],
      steered_tasks: [],
      memory_updates: [],
    },
  });
}

const read = async (request) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  return raw ? JSON.parse(raw) : {};
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${port}`);
  const send = (status, body, type = "application/json") => {
    response.writeHead(status, { ...cors(request), "content-type": type });
    response.end(type === "application/json" ? JSON.stringify(body) : body);
  };
  if (request.method === "OPTIONS") return send(204, {});
  const path = url.pathname;
  const post = request.method === "POST";
  try {
    if (path === "/__reset") return (reset(), send(200, { ok: true }));
    if (path === "/__sent") return send(200, sent);
    if (path === "/__down")
      return ((down = Boolean((await read(request)).down)), send(200, { down }));
    if (path === "/__do") {
      const order = await read(request);
      const bot = bots.get(order.bot);
      for (const task of order.tasks ?? [])
        putTask(bot, {
          bot_id: order.bot,
          mode: "focused",
          role_tier: "coder",
          rules: [],
          summary: "",
          ...task,
        });
      for (const message of order.messages ?? []) append(bot, message);
      for (const patch of order.patch ?? []) {
        const found = bot.messages.find((message) => message.id === patch.id);
        if (found) Object.assign(found, patch);
      }
      if ("interim" in order) bot.interim = order.interim;
      if (order.replies) bot.replies = order.replies;
      return send(200, { ok: true });
    }
    if (down) return request.socket.destroy();
    // Somebody else's account: any key but the one of the demo.
    if ((request.headers["x-bot-api-key"] ?? "demo") !== "demo")
      return send(401, { error: "UNAUTHORIZED" });

    if (path === "/v1/bots")
      return send(200, { bots: [...bots.values()].map((bot) => bot.profile) });
    if (path === "/v1/inbox") return send(200, { items: [], waiting_count: 0, unread_count: 0 });
    if (path === "/v1/board") {
      return send(200, {
        updated_at: new Date().toISOString(),
        bots_count: bots.size,
        active_count: 0,
        waiting_review_count: 0,
        tasks: [],
        bursts: [],
      });
    }
    if (path === "/v1/workspace/onboarding-journal")
      return send(200, { version: 0, journal: null });

    if (path.startsWith("/v1/artifacts/")) {
      const name = /covers\/(\w+)\.svg$|photos\/(\w+)\.svg$/.exec(path);
      if (!name) return send(404, { error: "NOT_FOUND" });
      return send(200, breadPicture(name[1] ?? name[2]), "image/svg+xml");
    }

    const [, id, rest = ""] = /^\/v1\/bots\/([^/]+)\/?(.*)$/.exec(path) ?? [];
    const bot = bots.get(decodeURIComponent(id ?? ""));
    if (!bot) return send(404, { error: "NOT_FOUND" });
    if (!rest) return send(200, { bot: bot.profile });
    if (rest === "stream") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const before = Number(url.searchParams.get("before") ?? Number.POSITIVE_INFINITY);
      return send(200, {
        messages: bot.messages.filter((message) => message.seq < before).slice(-limit),
        active_tasks: active(bot),
        ...(bot.interim ? { live_interim: bot.interim } : {}),
      });
    }
    if (rest === "messages" && post) {
      const body = await read(request);
      sent.push({ bot: bot.profile.id, ...body });
      if (!body.stream) {
        let done = null;
        await answer(bot, body, (event) => (done = event.done ?? done));
        return send(200, done);
      }
      response.writeHead(200, { ...cors(request), "content-type": "text/event-stream" });
      await answer(bot, body, (event) => response.write(`data: ${JSON.stringify(event)}\n\n`));
      return response.end();
    }
    if (rest === "tasks") return send(200, { tasks: bot.tasks });
    const [, taskId, what] = /^tasks\/([^/]+)\/?(\w*)$/.exec(rest) ?? [];
    if (taskId) {
      const found = bot.tasks.find((task) => task.id === decodeURIComponent(taskId));
      if (!found) return send(404, { error: "NOT_FOUND" });
      if (what === "trace") return send(200, { task_id: found.id, entries: [] });
      if (what === "steer" && post) {
        const body = await read(request);
        sent.push({ bot: bot.profile.id, task: found.id, ...body });
        append(bot, {
          sender: "user",
          text: press(bot, body.text, (card) => card.task_id === found.id) ?? body.text,
        });
        putTask(bot, { id: found.id, status: "running" });
      }
      return send(200, { task: bot.tasks.find((task) => task.id === found.id) });
    }
    const empty = {
      docs: { docs: [] },
      schedules: { schedules: [] },
      bursts: { bursts: [] },
      memory: { index: [], scopes: {} },
    };
    if (rest in empty) return send(200, empty[rest]);
    return send(404, { error: "NOT_FOUND" });
  } catch (error) {
    console.error(path, error);
    if (!response.headersSent) send(500, { error: "PRETEND_FAILED" });
    else response.end();
  }
});
server.listen(port, "127.0.0.1", () => console.log(`pretend bots on http://localhost:${port}`));
