#!/usr/bin/env node
/*
 * Live check of "a chat hears how the chats it started ended" (manager/chatPush.ts):
 * two real daemons with their own homes, a stand-in console between them and a
 * scripted ACP agent (no AI, no account). Zero dependencies.
 *
 *   node apps/server/scripts/chat-result-live.mjs            # apps/server
 *   APP=<another copy of apps/server> node apps/server/scripts/chat-result-live.mjs
 *
 * Computer A ("MacBook", an account key) starts chats on computer B
 * ("cloud-b") and on itself; A is stopped and started again in the middle.
 * B is also reached as "cloud-sleepy" (an economy computer: asleep soon after
 * its last use, any request wakes it), "cloud-idle" (the same, with a longer
 * timer: a question is answered there) and "cloud-off" (the person turns it off
 * while its chat works), each through a small gate that counts what it costs.
 * A third one, "c", is restarted under a working chat (ONLY=restarts: just that).
 * Takes about six minutes: a chat at rest is read every three. Exit 0: every scenario passed.
 * SLEEP_WATCH_S=3600 watches the sleeping computer that long at the end.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── The scripted agent ────────────────────────────────────────────────────

/** Its orders, one per line: `work <s> <answer>`, `fail`, `limit`, `chat <json>`, `say <id> <json>`, `read <id>`, `allow` (asks the person), `tell <text>` (at once, then a tool). */
async function runAgent() {
  const send = (message) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const bridge = async (method, route, body) => {
    const response = await fetch(`${process.env.UNO_WORK_BRIDGE_URL}/api/threads${route}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.UNO_WORK_BRIDGE_TOKEN}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    });
    return `${response.status} ${await response.text()}`;
  };
  /** Stop pressed: the running prompt ends as cancelled. */
  const stops = new Map();
  /** Requests to the person that wait for an answer, by id. */
  const asked = new Map();
  const prompt = async (id, params) => {
    const stopped = new Promise((resolve) => stops.set(params.sessionId, resolve));
    const work = async (seconds) => {
      await Promise.race([sleep(seconds * 1000), stopped]);
    };
    let cancelled = false;
    void stopped.then(() => (cancelled = true));
    const text = (params.prompt ?? [])
      .map((block) => (block?.type === "text" ? block.text : ""))
      .join(" ")
      .split("</uno-work-instructions>")
      .pop();
    const out = [];
    let failed = false;
    const update = (body) =>
      send({ method: "session/update", params: { sessionId: params.sessionId, update: body } });
    if (text.includes("[Uno Work — work update for this chat")) out.push("HEARD");
    // Uno Work asks a chat that a restart cut off to go on.
    else if (text.includes("don't repeat finished steps")) out.push("RESULT-WENT-ON");
    else {
      for (const line of text.split("\n")) {
        const [, order, rest = ""] = /^ORDER (\w+) ?(.*)$/.exec(line.trim()) ?? [];
        const [first, ...more] = rest.split(" ");
        if (order === "tell") {
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: rest } });
          update({
            sessionUpdate: "tool_call",
            toolCallId: `tool-${randomUUID()}`,
            title: "npm test",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "npm test" },
          });
        } else if (order === "work") {
          await work(Number(first));
          if (cancelled) return send({ id, result: { stopReason: "cancelled" } });
          out.push(more.join(" "));
        } else if (order === "allow") {
          const requestId = `ask-${randomUUID()}`;
          const answer = new Promise((resolve) => asked.set(requestId, resolve));
          send({
            id: requestId,
            method: "session/request_permission",
            params: {
              sessionId: params.sessionId,
              toolCall: {
                toolCallId: requestId,
                title: "rm -rf build",
                kind: "execute",
                status: "pending",
                rawInput: { command: "rm -rf build" },
              },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          });
          await answer;
        } else if (order === "fail") failed = true;
        else if (order === "limit") out.push("You've hit your limit \u00b7 resets 3pm");
        else if (order === "chat") out.push(await bridge("POST", "", rest));
        else if (order === "say")
          out.push(await bridge("POST", `/${first}/messages`, more.join(" ")));
        else if (order === "read") {
          const target = first === "last" ? /"threadId":"([^"]+)"/.exec(out.join())?.[1] : first;
          out.push(await bridge("GET", `/${target}?waitMs=60000`));
        }
      }
    }
    if (failed) return send({ id, error: { code: -32000, message: "the model refused" } });
    send({
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: out.join("\n") || "ok" },
        },
      },
    });
    send({ id, result: { stopReason: "end_turn" } });
  };
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params = {} } = JSON.parse(line);
    if (method === undefined) asked.get(id)?.();
    else if (method === "initialize") {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false, promptCapabilities: {} },
          authMethods: [],
        },
      });
    } else if (method === "session/new") {
      send({
        id,
        result: {
          sessionId: `fake-${randomUUID()}`,
          models: {
            currentModelId: "fake-1",
            availableModels: [{ modelId: "fake-1", name: "Fake 1" }],
          },
        },
      });
    } else if (method === "session/prompt") void prompt(id, params);
    else if (method === "session/cancel") stops.get(params.sessionId)?.();
    else if (id !== undefined && method !== undefined) send({ id, result: {} });
  }
}

// ── The two computers and the console ─────────────────────────────────────

const APP = path.resolve(process.env.APP ?? path.join(path.dirname(SELF), ".."));
const BIN = path.join(APP, "src/bin.ts");
const PORT = Number(process.env.PORT ?? 13900);
const BOX_B = 902;
const BOX_SLEEPY = 903;
const BOX_OFF = 904;
const BOX_IDLE = 905;
/** The economy computer sleeps this long after its last request. */
const SLEEPS_AFTER_MS = 15_000;
/** ...and the one with a question: longer than the three minutes between two reads. */
const IDLE_AFTER_MS = 215_000;
const SLEEP_WATCH_S = Number(process.env.SLEEP_WATCH_S ?? 45);

const run = (args, env) =>
  new Promise((resolve, reject) =>
    execFile(process.execPath, [BIN, ...args], { env, maxBuffer: 1 << 24 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  );

class Computer {
  constructor(root, name, port, consolePort) {
    this.name = name;
    this.port = port;
    this.dir = path.join(root, name);
    this.state = path.join(this.dir, "base/userdata");
    this.project = path.join(this.dir, "home/projects/shop");
    for (const folder of [this.project, this.state, path.join(this.dir, "harnesses")]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    const stub = path.join(this.dir, "bin");
    fs.mkdirSync(stub);
    fs.writeFileSync(path.join(stub, "hermes"), "#!/bin/sh\necho 'Hermes Agent v0.0.0'\n", {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(this.dir, "harnesses/fake.json"),
      JSON.stringify({
        name: "Fake",
        command: process.execPath,
        args: [SELF, "--agent"],
        models: [{ id: "fake-1", name: "Fake 1" }],
      }),
    );
    fs.writeFileSync(
      path.join(this.state, "settings.json"),
      JSON.stringify({ uno: { apiKey: `test-key-${name}` } }),
    );
    this.env = {
      PATH: `${stub}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: path.join(this.dir, "home"),
      UNO_WORK_HARNESSES_DIR: path.join(this.dir, "harnesses"),
      UNO_WORK_ASSISTANT_PREWARM: "0",
      UNO_WORK_DEV_CONTROL_PLANE_URL: `http://127.0.0.1:${consolePort}`,
    };
    this.base = ["--base-dir", path.join(this.dir, "base")];
  }
  async addProject() {
    await run(["project", "add", ...this.base, "--title", "Shop", this.project], this.env);
  }
  async start(mode = "web") {
    const log = fs.openSync(path.join(this.dir, "daemon.log"), "a");
    this.process = spawn(
      process.execPath,
      [
        BIN,
        "serve",
        "--mode",
        mode,
        "--host",
        "127.0.0.1",
        "--port",
        `${this.port}`,
        ...this.base,
        "--no-browser",
        this.project,
      ],
      { env: this.env, cwd: this.project, stdio: ["ignore", log, log] },
    );
    for (let tries = 0; tries < 90; tries += 1) {
      await sleep(1000);
      const up = await fetch(`http://127.0.0.1:${this.port}/.well-known/t3/environment`).catch(
        () => null,
      );
      if (up?.ok) break;
      if (this.process.exitCode !== null) throw new Error(`${this.name} exited`);
    }
    const reply = await fetch(`http://127.0.0.1:${this.port}/api/auth/bootstrap/bearer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: await this.pairing() }),
    });
    this.token = (await reply.json()).sessionToken;
  }
  async pairing() {
    const args = ["auth", "pairing", "create", "--json", ...this.base, "--role", "owner"];
    // The command opens the daemon's own database: busy for a moment, it fails.
    for (let left = 4; ; left -= 1) {
      const out = await run(args, this.env).catch((error) => {
        if (left === 0) throw error;
        return null;
      });
      if (out !== null) return JSON.parse(out).credential;
      await sleep(1000);
    }
  }
  async stop(signal = "SIGTERM") {
    const ended = new Promise((resolve) => this.process.once("exit", resolve));
    this.process.kill(signal);
    const hard = setTimeout(() => this.process.kill("SIGKILL"), 15_000);
    await ended;
    clearTimeout(hard);
  }
  async api(method, route, body) {
    const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${route}: ${response.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  }
  async threads() {
    return (await this.api("GET", "/api/orchestration/snapshot")).threads;
  }
  async thread(id) {
    return (await this.threads()).find((thread) => thread.id === id);
  }
  /** The person's message; a new chat when `threadId` is null. */
  async say(threadId, text, title = "chat", runtimeMode = "full-access") {
    const createdAt = new Date().toISOString();
    const modes = { runtimeMode, interactionMode: "default" };
    const id = threadId ?? randomUUID();
    if (threadId === null) {
      const { projects } = await this.api("GET", "/api/orchestration/snapshot");
      const project = projects.find((entry) => entry.workspaceRoot === this.project);
      await this.api("POST", "/api/orchestration/dispatch", {
        type: "thread.create",
        commandId: randomUUID(),
        threadId: id,
        projectId: project.id,
        title,
        modelSelection: { instanceId: "harness-fake", model: "fake-1" },
        ...modes,
        branch: null,
        worktreePath: null,
        createdAt,
      });
    }
    await this.api("POST", "/api/orchestration/dispatch", {
      type: "thread.turn.start",
      commandId: randomUUID(),
      threadId: id,
      message: { messageId: randomUUID(), role: "user", text, attachments: [] },
      ...modes,
      createdAt,
    });
    return id;
  }
}

/**
 * Computer B behind a gate of its own, counted. As on Uno: a request wakes it
 * when it sleeps; the console's pairing is use of the computer, a request to
 * its own address while it is up is not (`touch`: the person or a turn is).
 * Turned off, its address answers 404, and only the console starts it.
 */
class Gate {
  constructor(computer, port, sleepsAfterMs) {
    Object.assign(this, { computer, port, sleepsAfterMs, usedAt: Date.now() });
    this.off = false;
    this.requests = 0;
    this.wakes = 0;
    /** What was asked, for a failed check. */
    this.log = [];
    this.server = http.createServer(async (request, response) => {
      // Both computers are this machine: the app scan of the daemons (GET / on
      // every local port) meets the gate too. Not a way another computer is reached.
      if (request.url === "/") return response.writeHead(404).end();
      if (!this.asked(`${request.method} ${request.url}`, false)) {
        return response.writeHead(404).end("no such address");
      }
      const body = [];
      for await (const chunk of request) body.push(chunk);
      const { host: _host, connection: _connection, ...headers } = request.headers;
      const answer = await fetch(`http://127.0.0.1:${computer.port}${request.url}`, {
        method: request.method,
        headers,
        ...(body.length > 0 ? { body: Buffer.concat(body) } : {}),
      });
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(Buffer.from(await answer.arrayBuffer()));
    });
  }
  get status() {
    if (this.off) return "stopped";
    const idle = Date.now() - this.usedAt;
    return this.sleepsAfterMs !== null && idle > this.sleepsAfterMs ? "sleeping" : "running";
  }
  asked(what, isUse) {
    this.requests += 1;
    this.log.push(`${new Date().toISOString().slice(11, 19)} ${this.status} ${what}`);
    if (this.off && !isUse) return false;
    const slept = this.status !== "running";
    if (slept) this.wakes += 1;
    this.off = false;
    if (slept || isUse) this.touch();
    return true;
  }
  touch() {
    this.usedAt = Date.now();
  }
  listen() {
    return new Promise((resolve) => this.server.listen(this.port, "127.0.0.1", resolve));
  }
}

const startConsole = (port, computerB, gates) => {
  const calls = { session: 0, total: 0 };
  const server = http.createServer(async (request, response) => {
    calls.total += 1;
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/auth/me") return send(200, { id: 1, username: "live-check" });
    if (request.url === "/api/v1/boxes") {
      return send(200, {
        boxes: [
          { id: BOX_B, name: "cloud-b", status: "running" },
          ...Object.entries(gates).map(([id, gate]) => ({
            id: Number(id),
            name: gate.name,
            status: gate.status,
            economy: { enabled: true, last_active_at: new Date(gate.usedAt).toISOString() },
          })),
        ],
      });
    }
    const gated = /^\/api\/v1\/boxes\/(\d+)\/work\/session$/.exec(request.url)?.[1];
    if (gates[gated] !== undefined && request.method === "POST") {
      gates[gated].asked("console: work/session", true);
      const url = `http://127.0.0.1:${gates[gated].port}/pair#token=${await computerB.pairing()}`;
      return send(200, { url, hostname: gates[gated].name, expires_at: null });
    }
    if (request.url === `/api/v1/boxes/${BOX_B}/work/session` && request.method === "POST") {
      calls.session += 1;
      const url = `http://127.0.0.1:${computerB.port}/pair#token=${await computerB.pairing()}`;
      return send(200, { url, hostname: "cloud-b", expires_at: null });
    }
    return send(404, { error: "not in this stand-in" });
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve({ server, calls })),
  );
};

// ── The scenarios ─────────────────────────────────────────────────────────

const updatesOf = (thread) =>
  (thread?.messages ?? []).filter((message) =>
    message.text.startsWith("[Uno Work — work update for this chat"),
  );
const startedIdOf = (thread) =>
  /"threadId":"([^"]+)"/.exec(
    (thread?.messages ?? [])
      .map((message) => (message.role === "assistant" ? message.text : ""))
      .join("\n"),
  )?.[1];

const until = async (what, seconds, check) => {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`timed out: ${what}`);
};

/**
 * A chat that its own computer's restart cuts off in the middle, after it has
 * already written something: after an update or restart of the desktop app it
 * goes on by itself, after a crash it doesn't.
 */
async function restarts(c, check) {
  await c.addProject();
  await c.start("desktop");
  await sleep(6000);
  const cutOff = async (title, byApp) => {
    const text = `ORDER tell Let me look at the files first.\nORDER work 600 never`;
    const starter = await c.say(
      null,
      `ORDER chat ${JSON.stringify({ text, title, provider: "harness-fake" })}`,
      `starter of ${title}`,
    );
    await until("the chat to be cut off says something", 40, async () =>
      (await c.threads()).some(
        (thread) =>
          thread.title === title &&
          thread.messages.some((message) => message.text.startsWith("Let me look")),
      ),
    );
    await sleep(3000);
    if (byApp) {
      // As the desktop does before it restarts or updates (desktopRestartIntent.ts).
      const note = path.join(c.state, "desktop-restart-intent.json");
      fs.writeFileSync(note, JSON.stringify({ at: new Date().toISOString() }));
    }
    await c.stop("SIGKILL");
    await c.start("desktop");
    return starter;
  };
  const heardBy = async (id, seconds) => {
    const update = async () => updatesOf(await c.thread(id));
    await until("told after the restart", seconds, async () => (await update()).length > 0);
    await sleep(20_000);
    return update();
  };
  const cut = await heardBy(await cutOff("Cut", true), 90);
  check(
    "cut off by a restart, went on by itself: told once, with its real result",
    cut.length === 1 && cut[0].text.includes("RESULT-WENT-ON") && /— finished/.test(cut[0].text),
    cut.map((update) => update.text.split("\n").at(4)).join(" | "),
  );
  const crashed = await heardBy(await cutOff("Crashed", false), 400);
  check(
    "cut off by a crash: told once, as failed",
    crashed.length === 1 && /— failed/.test(crashed[0].text),
    crashed.map((update) => update.text.split("\n").at(4)).join(" | "),
  );
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-result-live-"));
  const a = new Computer(root, "a", PORT, PORT + 2);
  const b = new Computer(root, "b", PORT + 1, PORT + 2);
  const c = new Computer(root, "c", PORT + 6, PORT + 2);
  const sleepy = Object.assign(new Gate(b, PORT + 3, SLEEPS_AFTER_MS), { name: "cloud-sleepy" });
  const turnedOff = Object.assign(new Gate(b, PORT + 4, null), { name: "cloud-off" });
  const idle = Object.assign(new Gate(b, PORT + 5, IDLE_AFTER_MS), { name: "cloud-idle" });
  await Promise.all([sleepy.listen(), turnedOff.listen(), idle.listen()]);
  const { server, calls } = await startConsole(PORT + 2, b, {
    [BOX_IDLE]: idle,
    [BOX_SLEEPY]: sleepy,
    [BOX_OFF]: turnedOff,
  });
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  };
  const order = (body) => `ORDER chat ${JSON.stringify({ computerId: "cloud-b", ...body })}`;
  const restarting = restarts(c, check).catch((error) => check("restarts", false, String(error)));
  try {
    if (process.env.ONLY === "restarts") return;
    await Promise.all([a.addProject(), b.addProject()]);
    await Promise.all([a.start(), b.start()]);
    // The file harness is polled.
    await sleep(6000);

    const provider = { provider: "harness-fake" };
    const done = await a.say(
      null,
      order({ text: "ORDER work 5 RESULT-ONE", title: "One", ...provider }),
      "done",
    );
    const failed = await a.say(
      null,
      order({ text: "ORDER fail", title: "Bad", ...provider }),
      "failed",
    );
    const waited = await a.say(
      null,
      `${order({ text: "ORDER work 6 RESULT-READ", title: "Read", ...provider })}\nORDER read last`,
      "waited",
    );
    const local = await a.say(
      null,
      `ORDER chat ${JSON.stringify({ text: "ORDER work 4 RESULT-LOCAL", title: "Here", ...provider })}`,
      "local",
    );
    // Stopped by the person while its chat works.
    const halted = await a.say(
      null,
      `${order({ text: "ORDER work 8 RESULT-HALTED", title: "Halted", ...provider })}\nORDER work 90 never`,
      "halted",
    );
    const limited = await a.say(
      null,
      order({ text: "ORDER limit", title: "Limit", ...provider }),
      "limited",
    );
    // A cloud chat with five chats of its own: each one that ends wakes it.
    const own = [6, 14, 22, 30, 38].map(
      (seconds) =>
        `ORDER chat ${JSON.stringify({ text: `ORDER work ${seconds} own-${seconds}`, title: `Own ${seconds}`, ...provider })}`,
    );
    const busy = await a.say(
      null,
      order({ text: own.join("\n"), title: "Busy", ...provider }),
      "busy",
    );
    const childOf = (id) =>
      until("the chat started", 30, async () => startedIdOf(await a.thread(id)));
    const updates = async (id) => updatesOf(await a.thread(id));
    const hears = (id, count, seconds) =>
      until(`update ${count}`, seconds, async () => {
        const found = await updates(id);
        return found.length >= count ? found : null;
      });

    // Its turn still runs, so its answer isn't in the chat yet: found by the title there.
    const haltedChild = await until(
      "the chat to be stopped started",
      30,
      async () => (await b.threads()).find((thread) => thread.title === "Halted")?.id,
    );
    await sleep(1000);
    await a.api("POST", "/api/orchestration/dispatch", {
      type: "thread.turn.interrupt",
      commandId: randomUUID(),
      threadId: halted,
      turnId: (await a.thread(halted)).session?.activeTurnId ?? undefined,
      createdAt: new Date().toISOString(),
    });

    const first = await hears(done, 1, 40);
    check(
      "cloud chat finished: the starter woke with its answer",
      first[0].text.includes("RESULT-ONE"),
    );
    await until("the starter's own turn", 15, async () =>
      (await a.thread(done)).messages.some((m) => m.role === "assistant" && m.text === "HEARD"),
    );
    check("...and took a turn of its own on it", true);
    const here = await hears(local, 1, 40);
    check("a chat on this computer: the same", here[0].text.includes("RESULT-LOCAL"));

    // Write into the cloud chat again.
    const child = await childOf(done);
    await a.say(done, `ORDER say ${child} ${JSON.stringify({ text: "ORDER work 3 RESULT-TWO" })}`);
    const second = await hears(done, 2, 60);
    check(
      "chat_message into the cloud chat: delivered, its result came",
      second[1].text.includes("RESULT-TWO"),
    );

    // Two that wait for the person's Allow: answered while this computer is
    // up, and while it is away. The first one's computer has a longer timer.
    const asking = (computerId, answer) =>
      `ORDER chat ${JSON.stringify({ computerId, text: `ORDER allow\nORDER work 5 ${answer}`, title: answer, ...provider })}`;
    const [question, questionAway] = await Promise.all([
      a.say(null, asking("cloud-idle", "RESULT-ALLOWED"), "question", "approval-required"),
      a.say(null, asking("cloud-b", "RESULT-ALLOWED-AWAY"), "question away", "approval-required"),
    ]);
    /** The person presses Allow in that chat on computer B. */
    const allow = async (id) => {
      const thread = await b.thread(id);
      const request = thread.activities.findLast((entry) => entry.kind === "approval.requested");
      await b.api("POST", "/api/orchestration/dispatch", {
        type: "thread.approval.respond",
        commandId: randomUUID(),
        threadId: id,
        requestId: request.payload.requestId,
        decision: "accept",
        createdAt: new Date().toISOString(),
      });
    };
    // A lead: the chat "boss" started it, and the person never writes there.
    const boss = await a.say(
      null,
      `ORDER chat ${JSON.stringify({
        text: [
          order({ text: "ORDER work 1 LED-ONE", title: "Led one", ...provider }),
          order({ text: "ORDER work 100 LED-31", title: "Led 31", ...provider }),
        ].join("\n"),
        title: "Lead",
        ...provider,
      })}`,
      "boss",
    );
    const lead = await childOf(boss);
    await hears(lead, 1, 60);
    const asks = await hears(question, 1, 120);
    const askedAway = await hears(questionAway, 1, 120);
    check(
      "a cloud chat that waits for Allow: told after a minute",
      [asks, askedAway].every(([first]) => first.text.includes("needs the person")),
    );
    // A question already told; the person answers some time later.
    const questionChild = await childOf(question);
    const awayChild = await childOf(questionAway);
    await allow(questionChild);
    idle.touch();
    const answeredAt = Date.now();
    const wakesBefore = idle.wakes;

    // Three long ones, then this computer goes away while they finish.
    const long = await a.say(
      null,
      order({ text: "ORDER work 8 RESULT-AWAY", title: "Away", ...provider }),
      "restart",
    );
    const before = await a.say(
      null,
      order({ text: "ORDER work 60 RESULT-OLD", title: "Old", ...provider }),
      "before",
    );
    const known = await a.say(
      null,
      order({ text: "ORDER work 1 RESULT-KNOWN", title: "Known", ...provider }),
      "known",
    );
    const slept = await a.say(
      null,
      order({
        text: "ORDER work 4 x\nORDER fail",
        title: "Slept",
        ...provider,
        computerId: "cloud-sleepy",
      }),
      "slept",
    );
    const off = await a.say(
      null,
      order({
        text: "ORDER work 4 RESULT-OFF",
        title: "Off",
        ...provider,
        computerId: "cloud-off",
      }),
      "off",
    );
    await Promise.all([slept, off].map(childOf));
    turnedOff.off = true;
    const requestsWhenOff = turnedOff.requests;
    const away3 = await Promise.all([long, before, known].map(childOf));
    const [, beforeChild, knownChild] = away3;
    // Its result is there, and the person came back to the chat since.
    await until("the known one ends", 15, async () =>
      (await b.thread(knownChild)).messages.some((message) => message.text === "RESULT-KNOWN"),
    );
    await sleep(1000);
    // On a slow machine it may have been told already, before the stop.
    const knownTold = (await updates(known)).length;
    await a.stop();
    // As the version before this one left them: in the ledger, watched by nobody.
    const pushFile = path.join(a.state, "assistants/push-state.json");
    const push = JSON.parse(fs.readFileSync(pushFile, "utf8"));
    push.watches = push.watches.filter(
      (watch) => ![beforeChild, knownChild].includes(watch.threadId),
    );
    push.outbox = push.outbox.filter((notice) => notice.threadId !== knownChild);
    // The lead has woken 30 times by itself since its boss wrote.
    push.hold.selfTurns[lead].count = 30;
    fs.writeFileSync(pushFile, JSON.stringify(push));
    await allow(awayChild);
    const ledgerFile = path.join(a.state, "assistants/remote-chats-out.json");
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
    for (const id of [beforeChild, knownChild]) {
      ledger[id] = { ...ledger[id], state: "running", checkedAt: null };
    }
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
    await until("the cloud chats end", 40, async () => {
      const texts = (await b.threads())
        .filter((thread) => away3.includes(thread.id))
        .flatMap((thread) => thread.messages.map((message) => message.text));
      const seen = new Set(texts);
      return ["RESULT-AWAY", "RESULT-KNOWN"].every((text) => seen.has(text));
    });
    await until("the economy computer falls asleep", 30, async () => sleepy.status === "sleeping");
    const sleepyBefore = { requests: sleepy.requests, wakes: sleepy.wakes };
    const knownBefore = JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[knownChild];
    await a.start();
    const away = await hears(long, 1, 40);
    check(
      "finished while this computer was off: told after the start",
      away[0].text.includes("RESULT-AWAY"),
    );
    const sleptNews = await hears(slept, 1, 60);
    const sleptAt = Date.now();
    check("a sleeping computer: its outcome is told", /failed/.test(sleptNews[0].text));
    const old = await hears(before, 1, 90);
    check("started before the update, still working: told", old[0].text.includes("RESULT-OLD"));

    const allowedAway = await hears(questionAway, 2, 60);
    check(
      "answered and finished while this computer was off: told after the start",
      allowedAway[1].text.includes("RESULT-ALLOWED-AWAY"),
    );
    const called = await until("the person is called into the lead", 120, async () => {
      const thread = await a.thread(lead);
      return thread.personCalledAt ? thread : null;
    });
    check(
      "a lead over 30 turns of its own: held, and the person is called",
      updatesOf(called).length === 1 && /Write here/.test(called.personCallReason ?? ""),
      called.personCallReason,
    );
    await a.say(boss, `ORDER say ${lead} ${JSON.stringify({ text: "ORDER work 0 go on" })}`);
    const led = await hears(lead, 2, 40);
    check(
      "...the chat that started it wrote: the 31st outcome is told",
      led[1].text.includes("LED-31"),
    );

    const bad = await hears(failed, 1, 60);
    check(
      "a failed cloud chat: told",
      /failed|did not start/.test(bad[0].text),
      bad[0].text.split("\n")[4],
    );

    const limit = await hears(limited, 1, 60);
    const watches = JSON.parse(fs.readFileSync(pushFile, "utf8")).watches;
    const limitChild = await childOf(limited);
    check(
      "a cloud chat at its plan's limit: not called finished, and still waited for",
      limit[0].text.includes("plan is at the limit") &&
        !limit[0].text.includes("finished") &&
        watches.some((watch) => watch.threadId === limitChild),
    );

    const selfWoken = await hears(busy, 2, 90);
    const busyWakes = updatesOf(await b.thread(await childOf(busy))).length;
    check(
      "a cloud chat woken by its own chats: told once, and once more at its end",
      busyWakes >= 4 && selfWoken[0].text.includes("still runs there"),
      `it was woken ${busyWakes} times`,
    );

    const haltedDone = (await b.thread(haltedChild)).messages.some(
      (message) => message.text === "RESULT-HALTED",
    );
    check(
      "Stop: its chat has finished, and it was not started again",
      haltedDone && (await updates(halted)).length === 0,
    );
    await a.say(halted, "ORDER work 0 go on");
    const lifted = await hears(halted, 1, 30);
    check("...the person wrote: now it is told", lifted[0].text.includes("RESULT-HALTED"));

    // The person keeps writing in the finished cloud chat: not this chat's news.
    await b.say(child, "ORDER work 1 PERSON");
    await sleep(Math.max(25_000, SLEEP_WATCH_S * 1000 - (Date.now() - sleptAt)));
    const cost = {
      requests: sleepy.requests - sleepyBefore.requests,
      wakes: sleepy.wakes - sleepyBefore.wakes,
    };
    // One read: pairing (one request to the console, one to the computer) and the status.
    check(
      `the sleeping computer: woken once in ${Math.round((Date.now() - sleptAt) / 1000)} s`,
      cost.wakes === 1 && cost.requests <= 3 && sleepy.status === "sleeping",
      `${JSON.stringify(cost)} ${sleepy.log.slice(sleepyBefore.requests).join("; ")}`,
    );
    check(
      "the computer turned off: not started, asked at most once more by an old list",
      turnedOff.off &&
        turnedOff.requests <= requestsWhenOff + 1 &&
        (await updates(off)).length === 0,
      turnedOff.log.slice(requestsWhenOff).join("; "),
    );
    const allowed = await hears(question, 2, 240);
    const tookS = Math.round((Date.now() - answeredAt) / 1000);
    check(
      "answered there, finished: told before its computer fell asleep, which nothing woke",
      allowed[1].text.includes("RESULT-ALLOWED") && idle.wakes === wakesBefore && tookS < 215,
      `${tookS} s after the answer, ${idle.status}`,
    );
    await until(
      "that computer falls asleep in spite of the reads",
      240,
      async () => idle.status === "sleeping",
    );
    check("...and it does fall asleep", idle.wakes === wakesBefore);
    turnedOff.off = false;
    const on = await hears(off, 1, 240);
    check("...turned on again: told", on[0].text.includes("RESULT-OFF"));
    const counts = Object.fromEntries(
      await Promise.all(
        Object.entries({
          done,
          failed,
          waited,
          local,
          long,
          before,
          known,
          halted,
          limited,
          busy,
          slept,
          off,
          question,
          questionAway,
          lead,
        }).map(async ([name, id]) => [name, (await updates(id)).length]),
      ),
    );
    check("read with chat_status inside the turn: not told again", counts.waited === 0);
    check(
      "nothing told twice, the person's own turns there not told",
      counts.done === 2 &&
        counts.failed === 1 &&
        counts.local === 1 &&
        counts.long === 1 &&
        counts.before === 1 &&
        counts.halted === 1 &&
        counts.limited === 1 &&
        counts.busy === 2 &&
        counts.slept === 1 &&
        counts.off === 1 &&
        counts.question === 2 &&
        counts.questionAway === 2 &&
        counts.lead === 2,
      JSON.stringify(counts),
    );
    const knownAfter = JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[knownChild];
    check(
      "started before the update and over by the first look: not told",
      counts.known === knownTold && knownBefore.checkedAt === null && knownAfter.checkedAt !== null,
    );
    console.log(`      requests to the console in all: ${calls.total}`);
    const readBack = (await a.thread(waited)).messages.at(-1).text;
    check("...and it did read the result", readBack.includes("RESULT-READ"));
  } catch (error) {
    check("run", false, `${error.stack} ${error.cause ?? ""}`);
  } finally {
    await restarting;
    for (const computer of [a, b, c])
      if (computer.process?.exitCode === null) await computer.stop();
    for (const open of [server, sleepy.server, turnedOff.server, idle.server]) open.close();
    if (results.every(Boolean)) fs.rmSync(root, { recursive: true, force: true });
    else console.log(`logs: ${root}`);
    process.exit(results.every(Boolean) ? 0 : 1);
  }
}

if (process.argv[2] === "--agent") await runAgent();
else await main();
