#!/usr/bin/env node
/*
 * Live check of "a chat hears how the chats it started ended" (manager/chatPush.ts):
 * two real daemons with their own homes, a stand-in console between them and a
 * scripted ACP agent (no AI, no account). Zero dependencies.
 *
 *   node apps/server/scripts/chat-result-live.mjs            # apps/server
 *   APP=apps/server2 node apps/server/scripts/chat-result-live.mjs
 *
 * Computer A ("MacBook", an account key) starts chats on computer B
 * ("cloud-b") and on itself; A is stopped and started again in the middle.
 * Takes about two minutes. Exit 0: every scenario passed.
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

/** Its orders, one per line: `work <s> <answer>`, `fail`, `chat <json>`, `say <id> <json>`, `read <id>`. */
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
  const prompt = async (id, params) => {
    const text = (params.prompt ?? [])
      .map((block) => (block?.type === "text" ? block.text : ""))
      .join(" ")
      .split("</uno-work-instructions>")
      .pop();
    const out = [];
    let failed = false;
    if (text.includes("[Uno Work — work update for this chat")) out.push("HEARD");
    else {
      for (const line of text.split("\n")) {
        const [, order, rest = ""] = /^ORDER (\w+) ?(.*)$/.exec(line.trim()) ?? [];
        const [first, ...more] = rest.split(" ");
        if (order === "work") {
          await sleep(Number(first) * 1000);
          out.push(more.join(" "));
        } else if (order === "fail") failed = true;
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
    if (method === "initialize") {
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
    else if (id !== undefined && method !== undefined) send({ id, result: {} });
  }
}

// ── The two computers and the console ─────────────────────────────────────

const APP = path.resolve(process.env.APP ?? path.join(path.dirname(SELF), ".."));
const BIN = path.join(APP, "src/bin.ts");
const PORT = Number(process.env.PORT ?? 13900);
const BOX_B = 902;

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
  async start() {
    const log = fs.openSync(path.join(this.dir, "daemon.log"), "a");
    this.process = spawn(
      process.execPath,
      [
        BIN,
        "serve",
        "--mode",
        "web",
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
    const out = await run(
      ["auth", "pairing", "create", "--json", ...this.base, "--role", "owner"],
      this.env,
    );
    return JSON.parse(out).credential;
  }
  async stop() {
    const ended = new Promise((resolve) => this.process.once("exit", resolve));
    this.process.kill("SIGTERM");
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
  async say(threadId, text, title = "chat") {
    const createdAt = new Date().toISOString();
    const modes = { runtimeMode: "full-access", interactionMode: "default" };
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

const startConsole = (port, computerB) => {
  const calls = { session: 0 };
  const server = http.createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/auth/me") return send(200, { id: 1, username: "live-check" });
    if (request.url === "/api/v1/boxes") {
      return send(200, { boxes: [{ id: BOX_B, name: "cloud-b", status: "running" }] });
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

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-result-live-"));
  const a = new Computer(root, "a", PORT, PORT + 2);
  const b = new Computer(root, "b", PORT + 1, PORT + 2);
  const { server } = await startConsole(PORT + 2, b);
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  };
  const order = (body) => `ORDER chat ${JSON.stringify({ computerId: "cloud-b", ...body })}`;
  try {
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
    const childOf = (id) =>
      until("the chat started", 30, async () => startedIdOf(await a.thread(id)));
    const updates = async (id) => updatesOf(await a.thread(id));
    const hears = (id, count, seconds) =>
      until(`update ${count}`, seconds, async () => {
        const found = await updates(id);
        return found.length >= count ? found : null;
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

    // Three long ones, then this computer goes away while they finish.
    const long = await a.say(
      null,
      order({ text: "ORDER work 8 RESULT-AWAY", title: "Away", ...provider }),
      "restart",
    );
    const before = await a.say(
      null,
      order({ text: "ORDER work 8 RESULT-OLD", title: "Old", ...provider }),
      "before",
    );
    const known = await a.say(
      null,
      order({ text: "ORDER work 1 RESULT-KNOWN", title: "Known", ...provider }),
      "known",
    );
    const away3 = await Promise.all([long, before, known].map(childOf));
    const [, beforeChild, knownChild] = away3;
    // Its result is there, and the person came back to the chat since.
    await until("the known one ends", 15, async () =>
      (await b.thread(knownChild)).messages.some((message) => message.text === "RESULT-KNOWN"),
    );
    await sleep(1000);
    await a.say(known, "ORDER work 0 back");
    await sleep(1500);
    await a.stop();
    // As the version before this one left them: in the ledger, watched by nobody.
    const pushFile = path.join(a.state, "assistants/push-state.json");
    const push = JSON.parse(fs.readFileSync(pushFile, "utf8"));
    push.watches = push.watches.filter(
      (watch) => ![beforeChild, knownChild].includes(watch.threadId),
    );
    fs.writeFileSync(pushFile, JSON.stringify(push));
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
      return ["RESULT-AWAY", "RESULT-OLD", "RESULT-KNOWN"].every((text) => seen.has(text));
    });
    const knownBefore = JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[knownChild];
    await a.start();
    const away = await hears(long, 1, 40);
    check(
      "finished while this computer was off: told after the start",
      away[0].text.includes("RESULT-AWAY"),
    );
    const old = await hears(before, 1, 40);
    check("started before the update: picked up", old[0].text.includes("RESULT-OLD"));

    const bad = await hears(failed, 1, 120);
    check(
      "a failed cloud chat: told",
      /failed|did not start/.test(bad[0].text),
      bad[0].text.split("\n")[4],
    );

    // The person keeps writing in the finished cloud chat: not this chat's news.
    await b.say(child, "ORDER work 1 PERSON");
    await sleep(25_000);
    const counts = Object.fromEntries(
      await Promise.all(
        Object.entries({ done, failed, waited, local, long, before, known }).map(
          async ([name, id]) => [name, (await updates(id)).length],
        ),
      ),
    );
    check("read with chat_status inside the turn: not told again", counts.waited === 0);
    check(
      "nothing told twice, the person's own turns there not told",
      counts.done === 2 &&
        counts.failed === 1 &&
        counts.local === 1 &&
        counts.long === 1 &&
        counts.before === 1,
      JSON.stringify(counts),
    );
    const knownAfter = JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[knownChild];
    check(
      "started before the update and known since: looked at, not told",
      counts.known === 0 && knownBefore.checkedAt === null && knownAfter.checkedAt !== null,
    );
    const readBack = (await a.thread(waited)).messages.at(-1).text;
    check("...and it did read the result", readBack.includes("RESULT-READ"));
  } catch (error) {
    check("run", false, String(error));
  } finally {
    for (const computer of [a, b]) if (computer.process?.exitCode === null) await computer.stop();
    server.close();
    if (results.every(Boolean)) fs.rmSync(root, { recursive: true, force: true });
    else console.log(`logs: ${root}`);
  }
  process.exit(results.every(Boolean) ? 0 : 1);
}

if (process.argv[2] === "--agent") await runAgent();
else await main();
