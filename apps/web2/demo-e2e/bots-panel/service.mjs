// The stand's bot service: serves a demo build and answers `/v1/...` for it with
// the made-up bakery (scenarios.mjs). Both builds, before and after, talk to the
// same answers. Nothing here is real and nothing leaves this machine.
//   node demo-e2e/bots-panel/service.mjs <build-dir> [scenario] [port]
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { fullTask, makeState, shortTask } from "./scenarios.mjs";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
const OPEN = new Set(["queued", "running", "waiting_user"]);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** Everything a task says about waiting for the person. */
const ASKING = ["needs_you", "waiting_question", "waiting_options", "question_id", "headline"];
const without = (value, keys) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

/** The words a stand's bot answers with; `script` of a scene can put its own first. */
function plainReply(body, state) {
  const about = body.active_panel;
  if (body.card_id && body.text === "allow_access") return "Thank you, all of it goes on now.";
  if (body.card_id && body.text === "deny_access") return "Fine, I leave that computer alone.";
  if (!about) return "Got it, I'm on it.";
  const task = about.task_id ? state.tasks.find((item) => item.id === about.task_id) : null;
  return `Got it, I'm on it: “${task?.title ?? about.title}”.`;
}

/**
 * `failing`: what doesn't answer, by name: "tasks", "detail", "docs", "files", "send", "all"
 * → a status code, or "down" for no answer at all. "steer" is an answer to a task. `late`:
 * by the same names, how many ms an answer takes.
 */
export async function startStand({
  dir,
  scenario = "main",
  port = 0,
  stepMs = 45,
  bot = null,
  /** Another bot of the same person: `{ id, name, scenario }`, a stand of its own behind this one. */
  second = null,
}) {
  const root = resolve(dir);
  const state = makeState(scenario);
  if (bot) {
    state.bot = { ...state.bot, ...bot };
    const own = (item) => ({ ...item, bot_id: bot.id });
    state.tasks = state.tasks.map(own);
    state.docs = state.docs.map(own);
  }
  /** Every write the page made, with its body: what the bot really gets. */
  const requests = [];
  const failing = {};
  const late = {};
  /** `(body, state) => string | { text, panel_action?, task_ids?, after?() }` for the next messages. */
  const script = [];
  const timers = new Set();
  const later = (ms, run) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const now = () => new Date().toISOString();
  let seq = Math.max(0, ...state.messages.map((message) => message.seq));

  const stand = {
    state,
    requests,
    failing,
    late,
    script,
    later,
    /** Puts a message of the bot (or of the service) into the chat. */
    push(message) {
      seq += 1;
      const full = {
        sender: "bot",
        created_at: now(),
        ...message,
        seq,
        id: message.id ?? `m${seq}`,
      };
      state.messages.push(full);
      return full;
    },
    task: (id) => state.tasks.find((item) => item.id === id),
    setTask(id, patch) {
      state.tasks = state.tasks.map((item) =>
        item.id === id
          ? { ...item, updated_at: now(), ...(typeof patch === "function" ? patch(item) : patch) }
          : item,
      );
    },
    addTask(task) {
      state.tasks = [
        {
          bot_id: state.bot.id,
          mode: "focused",
          role_tier: "coder",
          rules: [],
          summary: "",
          created_at: now(),
          updated_at: now(),
          ...task,
        },
        ...state.tasks,
      ];
    },
    setDoc(id, content, by = "bot") {
      state.docs = state.docs.map((doc) =>
        doc.id === id
          ? { ...doc, content, version: doc.version + 1, updated_by: by, updated_at: now() }
          : doc,
      );
    },
    /** A card was answered, here or there: the chat's own card shows it too. */
    pressed(cardId, value) {
      state.messages = state.messages.map((message) => ({
        ...message,
        ...(message.cards
          ? {
              cards: message.cards.map((card) =>
                card.id === cardId ? { ...card, selected: value } : card,
              ),
            }
          : {}),
      }));
    },
    /** Allowed: everything that stood on this one need goes on by itself. */
    goOn(needId) {
      for (const task of state.tasks) {
        if (task.needs_you?.id !== needId) continue;
        const rest = without(task, ASKING);
        state.tasks = state.tasks.map((item) =>
          item.id === task.id
            ? {
                ...rest,
                status: "running",
                updated_at: now(),
                live_snapshot: {
                  phase: "running",
                  step: 1,
                  current_action: "Opening the folder",
                  updated_at: now(),
                },
                ...(task.runs
                  ? {
                      runs: task.runs.map((run) => ({
                        ...run,
                        status: "running",
                        computer: { id: "101", name: "demo-work", kind: "cloud" },
                      })),
                    }
                  : {}),
              }
            : item,
        );
      }
    },
  };

  const neighbour = second
    ? await startStand({
        dir,
        stepMs,
        scenario: second.scenario ?? "main",
        bot: { id: second.id, name: second.name },
      })
    : null;

  const broken = (name) => failing.all ?? failing[name];

  async function answer(request, response, url, body) {
    const send = (value, status = 200) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(value));
    };
    const { method } = request;
    const path = url.pathname;
    const own = /^\/v1\/bots\/([^/]+)(\/.*)?$/.exec(path);
    if (neighbour && own?.[1] === neighbour.state.bot.id) {
      return neighbour.answer(request, response, url, body);
    }
    const kind = path.startsWith("/v1/artifacts/")
      ? "files"
      : /\/docs(\/|$)/.test(path)
        ? "docs"
        : /\/tasks\/[^/]+$/.test(path)
          ? "detail"
          : /\/(tasks|stream)$/.test(path)
            ? "tasks"
            : path.endsWith("/messages")
              ? "send"
              : path.endsWith("/steer")
                ? "steer"
                : "other";
    const fault = broken(kind);
    if (fault === "down") return request.socket.destroy();
    if (fault === "slow") await wait(60_000);
    else if (fault) return send({ error: { message: `HTTP ${fault}` } }, Number(fault));

    if (method !== "GET") requests.push({ method, path, body, at: Date.now() });
    if (late[kind]) await wait(late[kind]);

    if (path === "/v1/bots" && method === "GET") {
      return send({ bots: [state.bot, ...(neighbour ? [neighbour.state.bot] : [])] });
    }
    if (path === "/v1/inbox") return send({ items: [], waiting_count: 0, unread_count: 0 });
    if (path === "/v1/workspace/ui") return send({ ui: state.ui ?? {} });
    if (path === "/v1/workspace/onboarding-journal") return send({ version: 0, journal: null });
    if (path === "/v1/knowledge/projects")
      return send({ projects: [], total_chunks: 0, updated_at: "" });
    if (path.startsWith("/v1/artifacts/")) {
      const file = state.files[decodeURIComponent(path.split("/").at(-1))];
      if (!file) return send({ error: "not found" }, 404);
      response.writeHead(200, { "content-type": file[0], "cache-control": "no-store" });
      return response.end(file[1]);
    }
    if (!own) return send({ error: "not found" }, 404);
    if (own[1] !== state.bot.id) return send({ error: "BOT_NOT_FOUND" }, 404);
    const rest = own[2] ?? "";
    if (rest === "" && method === "GET") return send({ bot: state.bot });
    if (rest === "" && method === "PATCH") return send({ bot: { ...state.bot, ...body } });
    if (rest === "/stream") {
      return send({
        messages: state.messages,
        active_tasks: state.tasks.filter((task) => OPEN.has(task.status)).map(shortTask),
        bursts: [],
      });
    }
    if (rest === "/tasks" && method === "GET") return send({ tasks: state.tasks.map(shortTask) });
    if (rest === "/bursts") return send({ bursts: [] });
    if (rest === "/memory") return send({ index: [], scopes: {}, diary: [] });
    if (rest === "/schedules") return send({ schedules: state.schedules });
    if (rest === "/docs" && method === "GET") {
      return send({
        docs: state.docs.map((doc) => ({
          ...without(doc, ["content"]),
          excerpt: doc.content.slice(0, 120),
        })),
      });
    }
    if (rest === "/docs" && method === "POST") {
      const doc = {
        ...body,
        id: body.id ?? `doc_${Date.now()}`,
        bot_id: state.bot.id,
        version: 1,
        created_at: now(),
        updated_at: now(),
      };
      state.docs.push(doc);
      return send({ doc });
    }
    const docId = /^\/docs\/([^/]+)$/.exec(rest)?.[1];
    if (docId) {
      const doc = state.docs.find((item) => item.id === decodeURIComponent(docId));
      if (!doc) return send({ error: "DOC_NOT_FOUND" }, 404);
      if (method === "PATCH")
        stand.setDoc(doc.id, body.content ?? doc.content, body.updated_by ?? "user");
      return send({ doc: state.docs.find((item) => item.id === doc.id) });
    }
    const [, taskId, act] = /^\/tasks\/([^/]+)(?:\/(\w+))?$/.exec(rest) ?? [];
    if (taskId) {
      const task = stand.task(decodeURIComponent(taskId));
      if (!task) return send({ error: "TASK_NOT_FOUND" }, 404);
      if (!act) return send({ task: fullTask(state, task) });
      if (act === "trace") return send({ task_id: task.id, entries: state.trace[task.id] ?? [] });
      if (act === "close") {
        stand.setTask(task.id, {
          closed_at: now(),
          ...(OPEN.has(task.status) ? { status: "cancelled" } : {}),
        });
        return send({ ok: true, closed: true });
      }
      const asked = task.needs_you || task.waiting_question;
      if (act === "steer" && asked) {
        const open = without(task, ASKING);
        state.tasks = state.tasks.map((item) =>
          item.id === task.id
            ? {
                ...open,
                status: "running",
                updated_at: now(),
                live_snapshot: {
                  phase: "running",
                  step: 1,
                  current_action: "Working your answer in",
                  updated_at: now(),
                },
              }
            : item,
        );
      } else if (act === "retry" || act === "reject") {
        stand.setTask(task.id, {
          status: "running",
          headline: undefined,
          error: undefined,
          result: undefined,
          closed_at: null,
        });
      }
      return send({ task: stand.task(task.id), ok: true });
    }
    if (rest === "/messages" && method === "POST") {
      seq += 1;
      const user = { seq, id: `m${seq}`, sender: "user", text: body.text, created_at: now() };
      if (!body.card_id) state.messages.push(user);
      const made = script.shift()?.(body, state) ?? plainReply(body, state);
      const { text, after, ...more } = typeof made === "string" ? { text: made } : made;
      const words = text.split(/(?<=\s)/);
      const streams = body.stream === true;
      if (streams) {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
        await wait(stepMs * 8);
        for (const word of words) {
          response.write(`data: ${JSON.stringify({ step: 1, delta: word })}\n\n`);
          await wait(stepMs);
        }
      }
      const reply = stand.push({
        text,
        route: { provider: "anthropic", model: "claude-opus-5-6", role: "voice" },
        ...more,
      });
      if (body.card_id) {
        stand.pressed(body.card_id, body.text);
        if (body.text === "allow_access") stand.goOn(body.card_id);
      }
      after?.();
      const result = {
        reply,
        user_message: user,
        spawned_tasks: [],
        steered_tasks: [],
        memory_updates: [],
      };
      if (!streams) return send(result);
      response.write(`data: ${JSON.stringify({ done: result })}\n\n`);
      return response.end();
    }
    return send({ error: "not found" }, 404);
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://stand");
    if (url.pathname.startsWith("/v1/")) {
      // A dev server on another port of this machine asks too.
      response.setHeader("access-control-allow-origin", request.headers.origin ?? "*");
      response.setHeader("access-control-allow-credentials", "true");
      response.setHeader(
        "access-control-allow-headers",
        "*, authorization, content-type, x-uno-account",
      );
      response.setHeader("access-control-allow-methods", "GET, POST, PATCH, DELETE");
      if (request.method === "OPTIONS") return response.writeHead(204).end();
      let raw = "";
      request.on("data", (chunk) => (raw += chunk));
      request.on("end", () => {
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          // not JSON: an empty body
        }
        answer(request, response, url, body).catch((error) => {
          console.error(error);
          if (!response.headersSent) response.writeHead(500).end("{}");
        });
      });
      return;
    }
    let file = join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(root, "index.html");
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  // `localhost`, not 127.0.0.1: the demo takes the latter for "the desktop app of this
  // computer", which it says isn't there.
  const origin = `http://localhost:${server.address().port}`;
  return Object.assign(stand, {
    origin,
    answer,
    neighbour,
    /**
     * The page of the made-up bot, talking to this stand. `PANEL_APP`: the address of a dev
     * server (`VITE_DEMO=assist vite`), to look at changes without a build.
     */
    page: (route = "/bots/scout") =>
      `${process.env.PANEL_APP ?? origin}/?panel=closed&botsUrl=${encodeURIComponent(origin)}#${route}`,
    async close() {
      await neighbour?.close();
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [, , dir, scenario = "main", port = "5801"] = process.argv;
  const stand = await startStand({ dir, scenario, port: Number(port) });
  console.log(stand.page());
}
