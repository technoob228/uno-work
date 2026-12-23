#!/usr/bin/env node
/*
 * Fault stand for chats: one real daemon in a temp folder with three scripted
 * agents (Claude Code, Codex, an ACP agent; no AI, no account), broken on
 * purpose at every point of a turn. Zero dependencies.
 *
 *   node apps/server/scripts/chat-fault-stand.mjs             # every scenario
 *   ONLY=crash,idle node apps/server/scripts/chat-fault-stand.mjs
 *   ONLY=disk unshare -Urm node …                             # a small disk of its own, no root
 *   APP=<another copy of apps/server> PORT=14900 node …       # an older build
 *
 * What must hold for each message the person sent, whatever broke:
 *   once     the agent got it at most once;
 *   told     it was answered, or the chat shows an error (never just silence);
 *   settled  the chat does not read "working" with no agent behind it.
 * And at the end of each scenario the server owes no message to anybody
 * (turn_start_inbox is empty).
 * Exit 0: every scenario held.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── The scripted agents ───────────────────────────────────────────────────
//
// One line of the message is the order: `DO <id> <what> [arg] [text]`.
//   say <text>          answers at once
//   work <s> <text>     answers in s seconds
//   die                 writes half an answer, the process is gone
//   sayDie <text>       answers, and a second later the process is gone
//   silent              takes the message and never says anything again
//   deaf                the same, and does not hear Stop either
//   ask <text>          asks the person first
//   limit               the plan's limit is used up
//   noise <text>        a line that is not JSON on stdout, then the answer
//   hold <how> <text>   the answer, and a background command that is not over: the
//                       agent stays until it is (waits), and does not listen to
//                       SIGTERM either (stubborn), or leaves the command its
//                       stdout when it goes (leaves)
// `faults.json` next to the journal breaks the start: {"hang": true} etc.

const [, , mode, dir] = process.argv;
const note = (entry) =>
  fs.appendFileSync(
    path.join(dir, "journal.ndjson"),
    `${JSON.stringify({ at: Date.now(), pid: process.pid, agent: mode, ...entry })}\n`,
  );
const faults = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "faults.json"), "utf8"));
  } catch {
    return {};
  }
};
const orderIn = (text) => {
  const found = [...text.matchAll(/^DO (\S+) (\w+) ?(.*)$/gm)].at(-1);
  if (found === undefined) return { id: null, what: "say", rest: "went on" };
  const continued = text.includes("don't repeat finished steps");
  return { id: found[1], what: found[2], rest: found[3], continued };
};
const HOLD_MS = 45_000;
const LIMIT = "You've hit your limit · resets 3pm";

/** The same life of a turn for all three; `io` says it in the agent's own protocol. */
async function live(io, text) {
  const order = orderIn(text);
  note({ got: order.id, what: order.what, text: text.slice(-300) });
  const [arg, ...more] = order.rest.split(" ");
  switch (order.what) {
    case "say":
      return io.answer(order.rest);
    case "work":
      await Promise.race([sleep(Number(arg) * 1000), io.stopped]);
      return io.isStopped() ? io.cancelled() : io.answer(more.join(" "));
    case "die":
      io.partial("Half of the ans");
      await sleep(150);
      return process.exit(1);
    case "sayDie":
      io.answer(order.rest);
      await sleep(1000);
      return process.exit(1);
    case "silent":
      await io.stopped;
      return io.cancelled();
    case "deaf":
      return undefined;
    case "ask":
      return (await io.ask()) ? io.answer(order.rest) : io.answer("not allowed");
    case "limit":
      return io.limit();
    case "hold":
      setTimeout(() => {}, HOLD_MS);
      io.background?.();
      if (arg === "stubborn") process.on("SIGTERM", () => {});
      if (arg === "leaves") {
        spawn("sleep", [`${HOLD_MS / 1000}`], {
          detached: true,
          stdio: ["ignore", "inherit", "inherit"],
        }).unref();
      }
      return io.answer(more.join(" "));
    case "noise":
      process.stdout.write("npm WARN this is not JSON\n");
      return io.answer(order.rest);
    default:
      return io.answer(`unknown order ${order.what}`);
  }
}

const stopper = () => {
  let stop;
  let on = false;
  const stopped = new Promise((resolve) => (stop = resolve));
  return { stopped, isStopped: () => on, stop: () => ((on = true), stop()) };
};
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const lines = () => createInterface({ input: process.stdin });
const startFault = async () => {
  note({ started: true });
  const { hang, refuse } = faults();
  if (refuse) process.exit(3);
  if (hang) await new Promise(() => setInterval(() => {}, 1000));
};

async function acpAgent() {
  const send = (message) => write({ jsonrpc: "2.0", ...message });
  const asked = new Map();
  let current = stopper();
  const prompt = async (id, { sessionId, prompt: blocks }) => {
    const mine = (current = stopper());
    const say = (text) =>
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        },
      });
    await live(
      {
        ...mine,
        partial: say,
        answer: (text) => (say(text), send({ id, result: { stopReason: "end_turn" } })),
        cancelled: () => send({ id, result: { stopReason: "cancelled" } }),
        limit: () => (say(LIMIT), send({ id, result: { stopReason: "end_turn" } })),
        ask: () => {
          const requestId = 7_000_000 + asked.size;
          send({
            id: requestId,
            method: "session/request_permission",
            params: {
              sessionId,
              toolCall: { toolCallId: `t${requestId}`, title: "rm -rf build", kind: "execute" },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          });
          return new Promise((resolve) => asked.set(requestId, resolve));
        },
      },
      blocks.map((block) => block.text ?? "").join("\n"),
    );
  };
  for await (const line of lines()) {
    const { id, method, params = {}, result } = JSON.parse(line);
    if (method === undefined) asked.get(id)?.(result?.outcome?.optionId === "allow");
    else if (method === "initialize") {
      await startFault();
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, promptCapabilities: {} },
          authMethods: [],
        },
      });
    } else if (method === "session/new" || method === "session/load") {
      send({ id, result: { sessionId: params.sessionId ?? `acp-${randomUUID()}` } });
    } else if (method === "session/prompt") void prompt(id, params);
    else if (method === "session/cancel") current.stop();
    else if (id !== undefined) send({ id, result: {} });
  }
}

async function claudeAgent(args) {
  if (args.includes("--version")) return console.log("2.1.354 (Claude Code)");
  if (!args.includes("--input-format")) return console.log("{}");
  const valueOf = (flag) => args[args.indexOf(flag) + 1];
  const sessionId = args.includes("--resume")
    ? valueOf("--resume")
    : args.includes("--session-id")
      ? valueOf("--session-id")
      : randomUUID();
  const asked = new Map();
  let current = stopper();
  let told = false;
  const base = () => ({ session_id: sessionId, uuid: randomUUID() });
  const say = (text) =>
    write({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-6",
        content: [{ type: "text", text }],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      ...base(),
    });
  const result = (more) =>
    write({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      result: "",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: { input_tokens: 1, output_tokens: 1 },
      modelUsage: {},
      permission_denials: [],
      ...base(),
      ...more,
    });
  const turn = async (text) => {
    const mine = (current = stopper());
    if (!told) {
      told = true;
      write({
        type: "system",
        subtype: "init",
        cwd: process.cwd(),
        tools: [],
        mcp_servers: [],
        model: "claude-opus-5-6",
        permissionMode: "default",
        slash_commands: [],
        apiKeySource: "none",
        claude_code_version: "2.1.354",
        output_style: "default",
        ...base(),
      });
    }
    await live(
      {
        ...mine,
        partial: say,
        // Only Claude tells of what runs in the background.
        background: () =>
          write({
            type: "system",
            subtype: "task_started",
            task_id: `task-${randomUUID()}`,
            tool_use_id: `toolu_${randomUUID()}`,
            description: "a long command",
            task_type: "local_bash",
            is_backgrounded: true,
            ...base(),
          }),
        answer: (answer) => (say(answer), result({ result: answer })),
        cancelled: () =>
          result({ subtype: "error_during_execution", is_error: true, errors: ["interrupted"] }),
        limit: () => (say(LIMIT), result({ result: LIMIT, is_error: true })),
        ask: () => {
          const requestId = randomUUID();
          write({
            type: "control_request",
            request_id: requestId,
            request: {
              subtype: "can_use_tool",
              tool_name: "Bash",
              input: { command: "rm -rf build" },
              tool_use_id: `toolu_${randomUUID()}`,
            },
          });
          return new Promise((resolve) => asked.set(requestId, resolve));
        },
      },
      text,
    );
  };
  for await (const line of lines()) {
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      const { subtype } = message.request;
      if (subtype === "initialize") await startFault();
      if (subtype === "interrupt") current.stop();
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response:
            subtype === "initialize"
              ? { commands: [], output_style: "default", available_output_styles: [], models: [] }
              : {},
        },
      });
    } else if (message.type === "control_response") {
      asked.get(message.response.request_id)?.(message.response.response?.behavior === "allow");
    } else if (message.type === "user") {
      const { content } = message.message;
      void turn(
        typeof content === "string" ? content : content.map((c) => c.text ?? "").join("\n"),
      );
    }
  }
}

async function codexAgent(args) {
  if (args.includes("--version")) return console.log("codex-cli 0.160.0");
  if (!args.includes("app-server")) return console.log("Logged in using ChatGPT");
  const asked = new Map();
  let current = stopper();
  const threadId = `codex-${randomUUID()}`;
  const turnOf = (id, status, error = null) => ({ id, items: [], status, error });
  // What came while the turn runs: the real one takes it into that turn.
  let joined = null;
  const turn = async (thread, turnId, text) => {
    const mine = (current = stopper());
    joined = [];
    const itemId = `item-${randomUUID()}`;
    const item = (phase, value) =>
      write({
        method: `item/${phase}`,
        params: {
          threadId: thread,
          turnId,
          startedAtMs: Date.now(),
          completedAtMs: Date.now(),
          item: { type: "agentMessage", id: itemId, text: value },
        },
      });
    const say = (value) => {
      item("started", "");
      write({
        method: "item/agentMessage/delta",
        params: { threadId: thread, turnId, itemId, delta: value },
      });
      item("completed", value);
    };
    const end = (status, error) => {
      joined = null;
      write({
        method: "turn/completed",
        params: { threadId: thread, turn: turnOf(turnId, status, error) },
      });
    };
    write({
      method: "turn/started",
      params: { threadId: thread, turn: turnOf(turnId, "inProgress") },
    });
    const io = {
      ...mine,
      partial: say,
      answer: (value) => {
        say(value);
        return joined.length > 0 ? live(io, joined.shift()) : end("completed");
      },
      cancelled: () => end("interrupted"),
      limit: () => end("failed", { message: LIMIT, codexErrorInfo: "usageLimitExceeded" }),
      ask: () => {
        const id = 7_000_000 + asked.size;
        write({
          id,
          method: "item/commandExecution/requestApproval",
          params: {
            threadId: thread,
            turnId,
            itemId: `cmd-${id}`,
            startedAtMs: Date.now(),
            command: "rm -rf build",
            cwd: process.cwd(),
          },
        });
        return new Promise((resolve) => asked.set(id, resolve));
      },
    };
    await live(io, text);
  };
  for await (const line of lines()) {
    const { id, method, params = {}, result } = JSON.parse(line);
    if (method === undefined) asked.get(id)?.((result?.decision ?? "").startsWith("accept"));
    else if (method === "initialize") {
      await startFault();
      write({
        id,
        result: {
          userAgent: "codex/0.160.0",
          codexHome: dir,
          platformFamily: "unix",
          platformOs: "linux",
        },
      });
    } else if (method === "thread/start" || method === "thread/resume") {
      write({
        id,
        result: {
          cwd: process.cwd(),
          model: "gpt-5.5",
          thread: { id: params.threadId ?? threadId, turns: [] },
        },
      });
    } else if (method === "turn/start") {
      const turnId = `turn-${randomUUID()}`;
      write({ id, result: { turn: turnOf(turnId, "inProgress") } });
      const text = params.input.map((part) => part.text ?? "").join("\n");
      // As 0.140 does: the answer names a turn that never starts.
      if (joined !== null) joined.push(text);
      else void turn(params.threadId, turnId, text);
    } else if (method === "turn/interrupt") {
      current.stop();
      write({ id, result: {} });
    } else if (id !== undefined) {
      write({ id, error: { code: -32601, message: "not in this stand-in" } });
    }
  }
}

// ── The daemon ────────────────────────────────────────────────────────────

const APP = path.resolve(process.env.APP ?? path.join(path.dirname(SELF), ".."));
const BIN = path.join(APP, "src/bin.ts");
const PORT = Number(process.env.PORT ?? 14_300);
/** Everything a chat may be on: its instance and model. */
export const AGENTS = {
  claude: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
  codex: { instanceId: "codex", model: "gpt-5.5" },
  acp: { instanceId: "harness-fake", model: "fake-1" },
};
const NAMES = (process.env.AGENTS ?? "claude,codex,acp").split(",");

const run = (args, env) =>
  new Promise((resolve, reject) =>
    execFile(process.execPath, [BIN, ...args], { env, maxBuffer: 1 << 24 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  );

export class Computer {
  constructor(root, name, port) {
    Object.assign(this, { name, port, dir: path.join(root, name) });
    this.state = path.join(this.dir, "base/userdata");
    this.project = path.join(this.dir, "home/projects/shop");
    const bin = path.join(this.dir, "bin");
    if (name === "disk") {
      const base = path.join(this.dir, "base");
      fs.mkdirSync(base, { recursive: true });
      execFileSync("mount", ["-t", "tmpfs", "-o", "size=60m", "tmpfs", base]);
    }
    for (const folder of [this.project, this.state, bin, path.join(this.dir, "harnesses")]) {
      fs.mkdirSync(folder, { recursive: true });
    }
    for (const kind of ["claude", "codex"]) {
      const call = [process.execPath, SELF, `--${kind}`, this.dir].map((part) => `'${part}'`);
      fs.writeFileSync(path.join(bin, kind), `#!/bin/sh\nexec ${call.join(" ")} "$@"\n`, {
        mode: 0o755,
      });
    }
    fs.writeFileSync(path.join(bin, "hermes"), "#!/bin/sh\necho 'Hermes Agent v0.0.0'\n", {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(this.dir, "harnesses/fake.json"),
      JSON.stringify({
        name: "Fake",
        command: process.execPath,
        args: [SELF, "--acp", this.dir],
        models: [{ id: "fake-1", name: "Fake 1" }],
      }),
    );
    fs.writeFileSync(
      path.join(this.state, "settings.json"),
      JSON.stringify({
        providers: {
          claudeAgent: { binaryPath: path.join(bin, "claude") },
          codex: { binaryPath: path.join(bin, "codex"), homePath: path.join(this.dir, "codex") },
        },
      }),
    );
    fs.mkdirSync(path.join(this.dir, "codex"), { recursive: true });
    this.env = {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: path.join(this.dir, "home"),
      UNO_WORK_HARNESSES_DIR: path.join(this.dir, "harnesses"),
      UNO_WORK_ASSISTANT_PREWARM: "0",
      // As on a computer that updates itself: a clean stop is remembered.
      UNO_WORK_UPDATE_REQUEST: path.join(this.dir, "update/request"),
      UNO_WORK_UPDATE_STATUS: path.join(this.dir, "update/status.json"),
      UNO_WORK_UPDATE_BASE_URL: "http://127.0.0.1:9",
      // Nothing listens there: the stand never leaves this machine.
      UNO_WORK_DEV_CONTROL_PLANE_URL: "http://127.0.0.1:9",
      ...(process.env.STAND_ENV ? JSON.parse(process.env.STAND_ENV) : {}),
    };
    this.base = ["--base-dir", path.join(this.dir, "base")];
  }
  async addProject() {
    await run(["project", "add", ...this.base, "--title", "Shop", this.project], this.env);
  }
  faults(value) {
    fs.writeFileSync(path.join(this.dir, "faults.json"), JSON.stringify(value));
  }
  journal() {
    const file = path.join(this.dir, "journal.ndjson");
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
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
      { env: this.env, cwd: this.project, stdio: ["ignore", log, log], detached: true },
    );
    fs.closeSync(log);
    const startedAt = Date.now();
    for (;;) {
      await sleep(200);
      const up = await fetch(`http://127.0.0.1:${this.port}/.well-known/t3/environment`).catch(
        () => null,
      );
      if (up?.ok) break;
      if (this.process.exitCode !== null) throw new Error(`${this.name} exited`);
      if (Date.now() - startedAt > 90_000) throw new Error(`${this.name} did not start`);
    }
    if (this.token !== undefined) return;
    const reply = await fetch(`http://127.0.0.1:${this.port}/api/auth/bootstrap/bearer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: await this.pairing() }),
    });
    this.token = (await reply.json()).sessionToken;
  }
  async pairing() {
    const args = ["auth", "pairing", "create", "--json", ...this.base, "--role", "owner"];
    for (let left = 4; ; left -= 1) {
      const out = await run(args, this.env).catch((error) => {
        if (left === 0) throw error;
        return null;
      });
      if (out !== null) return JSON.parse(out).credential;
      await sleep(1000);
    }
  }
  /** SIGKILL takes the agents with it, as a power cut or systemd does. */
  async stop(signal = "SIGTERM") {
    if (this.process === undefined || this.process.exitCode !== null) return;
    const ended = new Promise((resolve) => this.process.once("exit", resolve));
    if (signal === "SIGKILL") process.kill(-this.process.pid, signal);
    else this.process.kill(signal);
    const hard = setTimeout(() => process.kill(-this.process.pid, "SIGKILL"), 20_000);
    await ended;
    clearTimeout(hard);
    if (signal === "SIGKILL") this.killAgents();
  }
  /** Codex and ACP agents live in process groups of their own and outlive a killed server. */
  killAgents() {
    for (const pid of new Set(this.journal().map((entry) => entry.pid))) {
      try {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(this.dir)) {
          process.kill(pid, "SIGKILL");
        }
      } catch {
        // Gone already.
      }
    }
  }
  /** Messages taken with no outcome yet; null: a build that does not keep count. */
  owed() {
    const db = new DatabaseSync(path.join(this.state, "state.sqlite"), { readOnly: true });
    try {
      return db.prepare("SELECT thread_id, message_id FROM turn_start_inbox").all();
    } catch {
      return null;
    } finally {
      db.close();
    }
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
  dispatch(command) {
    return this.api("POST", "/api/orchestration/dispatch", {
      commandId: randomUUID(),
      createdAt: new Date().toISOString(),
      ...command,
    });
  }
  async snapshot() {
    return this.api("GET", "/api/orchestration/snapshot");
  }
  async create(agent, title, runtimeMode = "full-access") {
    this.projectId ??= (await this.snapshot()).projects.find(
      (entry) => entry.workspaceRoot === this.project,
    ).id;
    const threadId = randomUUID();
    await this.dispatch({
      type: "thread.create",
      threadId,
      projectId: this.projectId,
      title,
      modelSelection: AGENTS[agent],
      runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    return threadId;
  }
  /** The person's message; its id in the journal is what comes back. */
  async say(threadId, order, runtimeMode = "full-access") {
    const id = `m${randomUUID().slice(0, 8)}`;
    await this.dispatch({
      type: "thread.turn.start",
      threadId,
      message: {
        messageId: randomUUID(),
        role: "user",
        text: `DO ${id} ${order}`,
        attachments: [],
      },
      runtimeMode,
      interactionMode: "default",
    });
    return id;
  }
}

// ── What became of a message ──────────────────────────────────────────────

const TROUBLE = (thread) =>
  thread.session?.status === "error" ||
  Boolean(thread.session?.lastError) ||
  thread.activities.some((activity) => activity.tone === "error");
const isBusy = (thread) =>
  ["starting", "running"].includes(thread.session?.status) || thread.session?.activeTurnId != null;

const look = async (computer, sent) => {
  const { threads } = await computer.snapshot();
  const journal = computer.journal();
  return sent.map(({ threadId, id, answer }) => {
    const thread = threads.find((entry) => entry.id === threadId);
    const got = journal.filter((entry) => entry.got === id);
    return {
      id,
      got: got.length,
      continued: got.filter((entry) => entry.continued).length,
      answered: thread.messages.some((m) => m.role === "assistant" && m.text.includes(answer)),
      trouble: TROUBLE(thread),
      retried: thread.messages.some((m) => m.text.includes("(automatic retry")),
      wentOn: thread.messages.some((m) => m.role === "assistant" && m.text.includes("went on")),
      busy: isBusy(thread),
      status: thread.session?.status ?? "none",
      error: thread.session?.lastError ?? null,
      turn: thread.latestTurn?.state ?? "none",
    };
  });
};
/** The person is not left guessing: an answer, an error, or the turn goes on by itself. */
const told = (entry) => entry.answered || entry.trouble || entry.retried;
const show = (entries) =>
  Object.entries(
    Object.groupBy(
      entries,
      (e) =>
        `got ${e.got}${e.continued ? `+cont ${e.continued}` : ""} answered=${e.answered}${e.wentOn ? " went on" : ""} error=${e.trouble}${e.retried ? " retried" : ""} session=${e.status} turn=${e.turn}`,
    ),
  )
    .map(([what, all]) => `${all.length}× ${what}`)
    .join("; ");
/** Until every message is settled, or the time is up; the last look decides. */
const settle = async (computer, sent, seconds, done = (entry) => told(entry) && !entry.busy) => {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const entries = await look(computer, sent);
    if (entries.every(done) || Date.now() > deadline) return entries;
    await sleep(500);
  }
};

// ── Scenarios ─────────────────────────────────────────────────────────────

const scenarios = {
  /** Nothing is broken: the stand itself works. */
  async plain(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `plain ${agent}`);
      for (const n of [1, 2]) {
        const id = await c.say(threadId, `say ANSWER-${n}`);
        const [entry] = await settle(c, [{ threadId, id, answer: `ANSWER-${n}` }], 20);
        check(
          `${agent}: message ${n} is answered`,
          entry.answered && !entry.busy && entry.got === 1,
          show([entry]),
        );
      }
    }
  },

  /** The server's disk is full for a while: a turn ends, a message comes, an agent starts. */
  async disk(c, check) {
    const ballast = path.join(c.dir, "base/ballast");
    const fill = () => {
      const file = fs.openSync(ballast, "a");
      for (const size of [1 << 20, 1 << 12, 1]) {
        try {
          for (;;) fs.writeSync(file, Buffer.alloc(size));
        } catch {
          // Full.
        }
      }
      fs.closeSync(file);
    };
    for (const agent of NAMES) {
      const chats = [];
      for (const [name, order, answer] of [
        ["its turn ended meanwhile", "work 2 DONE-1", "DONE-1"],
        ["its turn goes on after", "work 9 DONE-2", "DONE-2"],
      ]) {
        const threadId = await c.create(agent, `disk ${agent} ${name}`);
        chats.push({ name, threadId, id: await c.say(threadId, order), answer });
      }
      const idle = await c.create(agent, `disk ${agent} idle`);
      await sleep(1200);
      fill();
      const sent = await c.say(idle, "say DONE-3").catch(() => null);
      if (sent !== null) {
        chats.push({ name: "sent meanwhile", threadId: idle, id: sent, answer: "DONE-3" });
      }
      await sleep(5000);
      fs.rmSync(ballast);
      for (const chat of chats) {
        const [entry] = await settle(c, [chat], 30);
        check(
          `${agent}: the disk was full, ${chat.name}: told and not hanging`,
          told(entry) && !entry.busy && entry.got <= 1,
          show([entry]),
        );
      }
      for (const threadId of [...chats.slice(0, 2).map((chat) => chat.threadId), idle]) {
        const id = await c.say(threadId, "say AFTER");
        const [entry] = await settle(c, [{ threadId, id, answer: "AFTER" }], 20);
        check(`${agent}: …the next message is answered`, entry.answered, show([entry]));
      }
    }
  },

  /** Another program holds the server's database for longer than a write waits. */
  async locked(c, check) {
    for (const agent of NAMES) {
      const chats = [];
      for (const n of [1, 2, 3]) {
        const threadId = await c.create(agent, `locked ${agent} ${n}`);
        chats.push({
          threadId,
          id: await c.say(threadId, `work ${n} DONE-${n}`),
          answer: `DONE-${n}`,
        });
      }
      await sleep(700);
      const holder = new DatabaseSync(path.join(c.state, "state.sqlite"));
      holder.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      await sleep(9000);
      holder.exec("ROLLBACK");
      holder.close();
      const entries = await settle(c, chats, 40);
      check(
        `${agent}: the database was locked for 9 seconds, every answer is in its chat`,
        entries.every((entry) => entry.answered && !entry.error && !entry.busy && entry.got === 1),
        show(entries),
      );
    }
  },

  /** The daemon is killed with chats at every point of a turn. */
  async crash(c, check) {
    const POINTS = Number(process.env.POINTS ?? 24);
    const GAP_MS = Number(process.env.GAP_MS ?? 40);
    for (const agent of NAMES) {
      const chats = [];
      for (let n = 0; n < POINTS; n += 1) chats.push(await c.create(agent, `crash ${agent} ${n}`));
      // Half of them already talked: their session is "ready", not absent.
      const warm = chats.filter((_, n) => n % 2 === 1);
      await settle(
        c,
        await Promise.all(
          warm.map(async (threadId) => ({
            threadId,
            id: await c.say(threadId, "say BEFORE"),
            answer: "BEFORE",
          })),
        ),
        60,
      );
      const sent = [];
      for (const [n, threadId] of chats.entries()) {
        const id = await c.say(threadId, `work 1 ANSWER-${n}.`);
        sent.push({ threadId, id, answer: `ANSWER-${n}.` });
        await sleep(GAP_MS);
      }
      await c.stop("SIGKILL");
      await c.start();
      const entries = await settle(c, sent, 30);
      const lost = entries.filter((entry) => !told(entry));
      check(
        `${agent}: the server was killed, no message is lost in silence`,
        lost.length === 0,
        show(entries),
      );
      check(
        `${agent}: …none is done twice, no chat hangs`,
        entries.every((entry) => entry.got - entry.continued <= 1 && !entry.busy),
      );
    }
  },

  /**
   * A message comes while the agent is at a long command, and the server goes
   * down, or the agent dies, before the agent got to it. Codex only: its stand-in holds the message
   * back as the real agents do.
   */
  async joined(c, check) {
    if (!NAMES.includes("codex")) return;
    const ends = {
      SIGTERM: "after an update the agent hears what came while it worked",
      SIGKILL: "after a crash the chat says what the agent may have missed",
      agent: "an agent whose process died hears it when it goes on",
    };
    for (const signal of Object.keys(ends)) {
      const threadId = await c.create("codex", `joined ${signal}`);
      await c.say(threadId, "work 6 FIRST");
      await sleep(2000);
      const id = await c.say(threadId, "say SECOND");
      await sleep(1000);
      const before = c.journal().length;
      if (signal !== "agent") await c.stop(signal);
      c.killAgents();
      if (signal !== "agent") await c.start();
      const heard = async () => {
        const { threads } = await c.snapshot();
        const thread = threads.find((entry) => entry.id === threadId);
        return {
          agent: c
            .journal()
            .slice(before)
            .some((entry) => entry.text?.includes(id)),
          chat: thread.activities.some(
            (entry) =>
              entry.kind === "message.not-delivered" && entry.payload?.detail?.includes(id),
          ),
        };
      };
      let now = await heard();
      for (let n = 0; n < 30 && !now.agent && !now.chat; n += 1) {
        await sleep(500);
        now = await heard();
      }
      check(
        `codex: ${ends[signal]}`,
        signal === "SIGKILL" ? now.chat && !now.agent : now.agent && !now.chat,
        JSON.stringify(now),
      );
    }
  },

  /**
   * The chat's agent is replaced (the person changed the mode) while a background
   * command of the old one still runs. A real Claude whose input ended stays
   * until the command is over: 23.12 that held every chat of a computer for 35
   * minutes.
   */
  async replace(c, check) {
    const kinds = {
      waits: "waits for its background command",
      stubborn: "waits and ignores SIGTERM",
      leaves: "leaves a command that holds its output",
    };
    for (const agent of NAMES) {
      const answers = async (threadId, order, answer) => {
        const id = await c.say(threadId, order);
        return (await settle(c, [{ threadId, id, answer }], 20))[0];
      };
      const warm = await c.create(agent, `replace ${agent} warm`);
      await answers(warm, "say BEFORE", "BEFORE");
      const chats = [];
      for (const kind of Object.keys(kinds)) {
        const threadId = await c.create(agent, `replace ${agent} ${kind}`);
        const { id } = await answers(threadId, `hold ${kind} BEFORE`, "BEFORE");
        const { pid } = c.journal().find((entry) => entry.got === id);
        chats.push({ what: `the old agent ${kinds[kind]}`, threadId, pid, answer: "AFTER" });
      }
      for (const chat of chats) {
        await c.dispatch({
          type: "thread.runtime-mode.set",
          threadId: chat.threadId,
          runtimeMode: "approval-required",
        });
        chat.id = await c.say(chat.threadId, "say AFTER", "approval-required");
        chat.sentAt = Date.now();
      }
      for (const [what, threadId] of [
        ["another chat goes on", warm],
        ["a new chat starts", await c.create(agent, `replace ${agent} new`)],
      ]) {
        const id = await c.say(threadId, "say AFTER");
        chats.push({ what, threadId, id, answer: "AFTER", sentAt: Date.now() });
      }
      // What the person sees meanwhile: the longest time without an answer that
      // the chat did not read as busy. Between two steps it may be a blink.
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && chats.some((chat) => chat.took === undefined)) {
        const now = Date.now();
        for (const [n, entry] of (await look(c, chats)).entries()) {
          const chat = chats[n];
          if (chat.took !== undefined) continue;
          if (entry.answered) chat.took = now - chat.sentAt;
          if (entry.answered || entry.busy) chat.quietSince = undefined;
          else chat.quietSince ??= now;
          chat.quiet = Math.max(chat.quiet ?? 0, now - (chat.quietSince ?? now));
        }
        await sleep(100);
      }
      for (const { what, took, quiet, pid } of chats) {
        check(
          `${agent}: ${what}: the message is answered in time`,
          took < (pid === undefined ? 5000 : 15_000),
          `${took ?? "not in 30000"} ms`,
        );
        check(
          `${agent}: …until then the chat reads as busy`,
          quiet < 1000,
          `${quiet} ms at most it did not`,
        );
      }
      // One that ignores SIGTERM is killed 7 s after it was asked to leave.
      const alive = () =>
        chats.filter(({ pid }) => pid !== undefined && fs.existsSync(`/proc/${pid}`)).length;
      for (let n = 0; n < 60 && alive() > 0; n += 1) await sleep(250);
      check(`${agent}: no old agent is left running`, alive() === 0, `${alive()}`);

      // An update stops the server in the middle of it: the message is not lost.
      const threadId = await c.create(agent, `replace ${agent} update`);
      await answers(threadId, "hold stubborn BEFORE", "BEFORE");
      await c.dispatch({
        type: "thread.runtime-mode.set",
        threadId,
        runtimeMode: "approval-required",
      });
      const id = await c.say(threadId, "say AFTER", "approval-required");
      await sleep(700);
      await c.stop("SIGTERM");
      c.killAgents();
      await c.start();
      const [entry] = await settle(
        c,
        [{ threadId, id, answer: "AFTER" }],
        30,
        ({ answered }) => answered,
      );
      check(
        `${agent}: an update in the middle of it: the message is answered, once`,
        entry.answered && entry.got === 1,
        show([entry]),
      );
    }
  },

  /**
   * "I'll tell you when it's done", and then the command is gone with the
   * agent's process. Claude only: its stand-in is the one that tells of
   * background work.
   */
  async background(c, check) {
    const ends = {
      "an update restarts the server": async () => {
        await c.stop("SIGTERM");
        c.killAgents();
        await c.start();
      },
      "the server is killed": async () => {
        await c.stop("SIGKILL");
        await c.start();
      },
      "the agent dies": () => c.killAgents(),
      "the agent is replaced": (threadId) =>
        c.dispatch({
          type: "thread.runtime-mode.set",
          threadId,
          runtimeMode: "approval-required",
        }),
    };
    for (const [what, end] of Object.entries(ends)) {
      const threadId = await c.create("claude", `background ${what}`);
      const chat = async () => (await c.snapshot()).threads.find((entry) => entry.id === threadId);
      const until = async (holds, seconds = 20) => {
        for (let n = 0; n < seconds * 4; n += 1) {
          if (holds(await chat())) return true;
          await sleep(250);
        }
        return false;
      };
      const heard = () =>
        c
          .journal()
          .filter((entry) => entry.text?.includes("left running in the background was stopped"))
          .length;
      const first = await c.say(threadId, "hold waits BEFORE");
      await settle(c, [{ threadId, id: first, answer: "BEFORE" }], 20);
      const marked = await until((thread) => thread.backgroundWork != null, 5);
      const before = heard();
      await end(threadId);
      const asked = what.startsWith("an update");
      check(
        `${what}: ${asked ? "the agent goes on by itself" : "the chat says that its command is gone"}`,
        marked &&
          (await until((thread) =>
            asked
              ? thread.messages.some((m) => m.role === "assistant" && m.text.includes("went on"))
              : thread.activities.some((entry) => entry.kind === "background-work.stopped"),
          )),
        `marked=${marked}`,
      );
      check(
        `${what}: …and no longer reads as working in the background`,
        await until((thread) => thread.backgroundWork == null, 5),
      );
      const runtimeMode = what.endsWith("replaced") ? "approval-required" : undefined;
      await c.say(threadId, "say AFTER", runtimeMode);
      await until((thread) => thread.messages.some((m) => m.text === "AFTER"));
      check(`${what}: …the agent hears of it once`, heard() - before === 1, `${heard() - before}`);
    }
  },

  /** The same, but the restart was asked for (an update): the work goes on by itself. */
  async restart(c, check) {
    const POINTS = Number(process.env.POINTS ?? 24);
    const GAP_MS = Number(process.env.GAP_MS ?? 40);
    for (const agent of NAMES) {
      const chats = [];
      for (let n = 0; n < POINTS; n += 1)
        chats.push(await c.create(agent, `restart ${agent} ${n}`));
      const warm = chats.filter((_, n) => n % 2 === 1);
      await settle(
        c,
        await Promise.all(
          warm.map(async (threadId) => ({
            threadId,
            id: await c.say(threadId, "say BEFORE"),
            answer: "BEFORE",
          })),
        ),
        60,
      );
      const sent = [];
      for (const [n, threadId] of chats.entries()) {
        const id = await c.say(threadId, `work 1 ANSWER-${n}.`);
        sent.push({ threadId, id, answer: `ANSWER-${n}.` });
        await sleep(GAP_MS);
      }
      await c.stop("SIGTERM");
      c.killAgents();
      await c.start();
      // Cut off and told to go on, the agent says "went on".
      const done = (entry) => (entry.answered || entry.wentOn) && !entry.busy;
      const entries = await settle(c, sent, 45, done);
      check(
        `${agent}: an update restarts the server, every message is worked on to the end`,
        entries.every(done),
        show(entries),
      );
      check(
        `${agent}: …each reached the agent once`,
        entries.every((entry) => entry.got === 1),
        show(entries.filter((entry) => entry.got !== 1)),
      );
    }
  },

  /** The agent's process is gone in the middle of a turn, and the person writes again. */
  async die(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `die ${agent}`);
      const first = await c.say(threadId, "die");
      const [entry] = await settle(c, [{ threadId, id: first, answer: "never" }], 20);
      check(
        `${agent}: dies in a turn, an error is shown or it goes on by itself`,
        told(entry) && !entry.busy,
        show([entry]),
      );
      const second = await c.say(threadId, "say AFTER-DEATH");
      const [next] = await settle(
        c,
        [{ threadId, id: second, answer: "AFTER-DEATH" }],
        20,
        (e) => e.answered && !e.busy,
      );
      check(`${agent}: …the next message is answered`, next.answered && !next.busy, show([next]));
    }
  },

  /** The agent's process is gone while the chat rests. */
  async idle(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `idle ${agent}`);
      const first = await c.say(threadId, "sayDie BEFORE-DEATH");
      await settle(c, [{ threadId, id: first, answer: "BEFORE-DEATH" }], 20);
      await sleep(2500);
      const second = await c.say(threadId, "say AFTER-DEATH");
      const [next] = await settle(
        c,
        [{ threadId, id: second, answer: "AFTER-DEATH" }],
        25,
        (e) => e.answered && !e.busy,
      );
      check(
        `${agent}: died at rest, the next message is answered`,
        next.answered && !next.busy && next.got === 1,
        `${show([next])} ${next.error ?? ""}`,
      );
    }
  },

  /** One agent hangs at its start: the other chats go on, and Stop works. */
  async hang(c, check) {
    for (const agent of NAMES) {
      c.faults({ hang: true });
      const stuck = await c.create(agent, `hang ${agent}`);
      const id = await c.say(stuck, "say NEVER");
      await sleep(2000);
      c.faults({});
      const others = [];
      for (const other of NAMES) {
        const threadId = await c.create(other, `beside the hung ${agent}: ${other}`);
        others.push({ threadId, id: await c.say(threadId, "say BESIDE"), answer: "BESIDE" });
      }
      const beside = await settle(c, others, 20);
      check(
        `${agent} hangs at its start: other chats answer`,
        beside.every((entry) => entry.answered),
        show(beside),
      );
      await c.dispatch({ type: "thread.turn.interrupt", threadId: stuck });
      const [entry] = await settle(
        c,
        [{ threadId: stuck, id, answer: "NEVER" }],
        15,
        (e) => !e.busy,
      );
      check(`…Stop frees the hung chat`, !entry.busy, show([entry]));
      const again = await c.say(stuck, "say AFTER-HANG");
      const [next] = await settle(
        c,
        [{ threadId: stuck, id: again, answer: "AFTER-HANG" }],
        20,
        (e) => e.answered && !e.busy,
      );
      check(
        `…and it answers the next message`,
        next.answered,
        `${show([next])} ${next.error ?? ""}`,
      );
    }
  },

  /** An agent that never answers: Stop frees the chat, also when the agent is deaf to it. */
  async stop(c, check) {
    for (const agent of NAMES) {
      for (const what of ["silent", "deaf"]) {
        const threadId = await c.create(agent, `${what} ${agent}`);
        const id = await c.say(threadId, what);
        await sleep(2500);
        const [before] = await look(c, [{ threadId, id, answer: "never" }]);
        await c.dispatch({ type: "thread.turn.interrupt", threadId });
        const [entry] = await settle(c, [{ threadId, id, answer: "never" }], 25, (e) => !e.busy);
        check(`${agent} ${what}: Stop frees the chat`, before.busy && !entry.busy, show([entry]));
        const next = await c.say(threadId, "say AFTER-STOP");
        const [after] = await settle(
          c,
          [{ threadId, id: next, answer: "AFTER-STOP" }],
          25,
          (e) => e.answered && !e.busy,
        );
        check(
          `${agent} ${what}: …the next message is answered`,
          after.answered && !after.busy,
          `${show([after])} ${after.error ?? ""}`,
        );
      }
    }
  },

  /** The agent's process stops running in the middle of a turn, alive (SIGSTOP). */
  async frozen(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `frozen ${agent}`);
      const id = await c.say(threadId, "work 60 NEVER");
      let pid;
      for (let left = 40; pid === undefined && left > 0; left -= 1) {
        await sleep(250);
        pid = c.journal().find((entry) => entry.got === id)?.pid;
      }
      process.kill(pid, "SIGSTOP");
      await sleep(1000);
      await c.dispatch({ type: "thread.turn.interrupt", threadId });
      const [entry] = await settle(c, [{ threadId, id, answer: "NEVER" }], 25, (e) => !e.busy);
      check(`${agent} is frozen: Stop frees the chat`, !entry.busy, show([entry]));
      const next = await c.say(threadId, "say AFTER-FREEZE");
      const [after] = await settle(
        c,
        [{ threadId, id: next, answer: "AFTER-FREEZE" }],
        25,
        (e) => e.answered && !e.busy,
      );
      check(
        `${agent}: …the next message is answered`,
        after.answered && !after.busy && after.got === 1,
        `${show([after])} ${after.error ?? ""}`,
      );
      const gone = () => !fs.existsSync(`/proc/${pid}/cmdline`);
      for (let left = 60; !gone() && left > 0; left -= 1) await sleep(250);
      check(`${agent}: …the frozen process is gone`, gone(), "");
    }
  },

  /** The connection drops before the app hears "taken": it sends the same message again. */
  async resend(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `resend ${agent}`);
      const commandId = randomUUID();
      const messageId = randomUUID();
      const id = `m${randomUUID().slice(0, 8)}`;
      const send = () =>
        c.dispatch({
          type: "thread.turn.start",
          commandId,
          threadId,
          message: { messageId, role: "user", text: `DO ${id} say ONCE`, attachments: [] },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
      await Promise.all([send(), send()]);
      await sleep(300);
      await send();
      await settle(c, [{ threadId, id, answer: "ONCE" }], 25, (e) => e.answered && !e.busy);
      await send();
      await sleep(1500);
      const [entry] = await look(c, [{ threadId, id, answer: "ONCE" }]);
      check(
        `${agent}: sent four times, worked on once`,
        entry.answered && entry.got === 1 && !entry.busy,
        show([entry]),
      );
    }
  },

  /** The person writes again before the answer: both messages reach the agent once. */
  async steer(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `steer ${agent}`);
      const sent = [];
      for (const n of [1, 2, 3]) {
        const id = await c.say(threadId, `work 2 QUICK-${n}.`);
        sent.push({ threadId, id, answer: `QUICK-${n}.` });
        await sleep(60);
      }
      const entries = await settle(c, sent, 30, (e) => e.answered && !e.busy);
      check(
        `${agent}: three quick messages, each is answered once`,
        entries.every((entry) => entry.answered && entry.got === 1 && !entry.busy),
        show(entries),
      );
    }
  },

  /** The plan's limit: the chat says so and does not hang. */
  async limit(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `limit ${agent}`);
      const id = await c.say(threadId, "limit");
      const [entry] = await settle(c, [{ threadId, id, answer: "hit your limit" }], 20);
      check(`${agent}: at the limit, the chat says so`, told(entry) && !entry.busy, show([entry]));
      const next = await c.say(threadId, "say AFTER-LIMIT");
      const [after] = await settle(
        c,
        [{ threadId, id: next, answer: "AFTER-LIMIT" }],
        20,
        (e) => e.answered && !e.busy,
      );
      check(
        `${agent}: …the next message is answered`,
        after.answered && !after.busy,
        show([after]),
      );
    }
  },

  /** A question to the person outlives a restart of the server as an error, not as a dead card. */
  async ask(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `ask ${agent}`, "approval-required");
      const id = await c.say(threadId, "ask ALLOWED", "approval-required");
      const open = async () => {
        const thread = (await c.snapshot()).threads.find((entry) => entry.id === threadId);
        const asked = thread.activities.filter((a) => a.kind === "approval.requested");
        const closed = thread.activities.filter((a) => a.kind === "approval.resolved");
        return asked.length > closed.length ? asked.at(-1).payload.requestId : null;
      };
      let requestId = null;
      for (let tries = 0; tries < 30 && requestId === null; tries += 1) {
        await sleep(500);
        requestId = await open();
      }
      if (requestId === null) {
        check(
          `${agent}: asks the person`,
          false,
          show(await look(c, [{ threadId, id, answer: "ALLOWED" }])),
        );
        continue;
      }
      await c.dispatch({
        type: "thread.approval.respond",
        threadId,
        requestId,
        decision: "accept",
      });
      const [entry] = await settle(c, [{ threadId, id, answer: "ALLOWED" }], 20);
      check(
        `${agent}: the person allows, the turn goes on`,
        entry.answered && !entry.busy,
        show([entry]),
      );
    }
  },

  /** Noise on the agent's stdout. */
  async noise(c, check) {
    for (const agent of NAMES) {
      const threadId = await c.create(agent, `noise ${agent}`);
      const id = await c.say(threadId, "noise THROUGH");
      const [entry] = await settle(c, [{ threadId, id, answer: "THROUGH" }], 20);
      check(
        `${agent}: a line of noise, not silence`,
        told(entry) && !entry.busy,
        `${show([entry])} ${entry.error ?? ""}`,
      );
      const next = await c.say(threadId, "say AFTER-NOISE");
      const [after] = await settle(
        c,
        [{ threadId, id: next, answer: "AFTER-NOISE" }],
        20,
        (e) => e.answered && !e.busy,
      );
      check(
        `${agent}: …the next message is answered`,
        after.answered && !after.busy,
        `${show([after])} ${after.error ?? ""}`,
      );
    }
  },

  /** Fifty chats at once. */
  async many(c, check) {
    const COUNT = Number(process.env.COUNT ?? 50);
    const chats = [];
    for (let n = 0; n < COUNT; n += 1) {
      chats.push(await c.create(NAMES[n % NAMES.length], `many ${n}`));
    }
    const startedAt = Date.now();
    const sent = await Promise.all(
      chats.map(async (threadId, n) => ({
        threadId,
        id: await c.say(threadId, `say MANY-${n}.`),
        answer: `MANY-${n}.`,
      })),
    );
    const entries = await settle(c, sent, 120, (e) => e.answered && !e.busy);
    const got = c.journal().filter((entry) => sent.some(({ id }) => id === entry.got));
    const waits = got.map((entry) => entry.at - startedAt).toSorted((a, b) => a - b);
    check(
      `${COUNT} chats at once: each is answered once`,
      entries.every((entry) => entry.answered && entry.got === 1),
      `${show(entries)}; the agent got the first in ${waits[0]} ms, the middle in ${waits[waits.length >> 1]} ms, the last in ${waits.at(-1)} ms`,
    );
  },
};

async function main() {
  // Not os.tmpdir(): on a Uno Work computer TMPDIR is the live server's own folder.
  const root = fs.mkdtempSync(path.join(process.env.STAND_TMP ?? "/tmp", "chat-fault-"));
  const names =
    process.env.ONLY?.split(",") ?? Object.keys(scenarios).filter((name) => name !== "disk");
  const results = [];
  const computers = [];
  // A stand that is stopped takes its servers with it.
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
      for (const computer of computers) void computer.stop("SIGKILL");
      setTimeout(() => process.exit(1), 1000);
    });
  }
  // Each scenario has a computer of its own: they run side by side.
  await Promise.all(
    names.map(async (name, index) => {
      const computer = new Computer(root, name, PORT + index);
      computers.push(computer);
      const check = (what, ok, detail = "") => {
        results.push(ok);
        console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${what}${detail ? ` — ${detail}` : ""}`);
      };
      try {
        await computer.addProject();
        await computer.start();
        await sleep(4000);
        await scenarios[name](computer, check);
        let owed = computer.owed();
        for (let left = 10; owed?.length && left > 0; left -= 1) {
          await sleep(500);
          owed = computer.owed();
        }
        if (owed !== null) check("the server owes no message", owed.length === 0, `${owed.length}`);
      } catch (error) {
        check("run", false, String(error.stack ?? error));
      } finally {
        await computer.stop("SIGKILL");
        computer.killAgents();
      }
    }),
  );
  const held = results.every(Boolean);
  console.log(`${results.filter(Boolean).length}/${results.length} held`);
  if (names.includes("disk")) execFileSync("umount", ["-l", path.join(root, "disk/base")]);
  if (held && !process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
  else console.log(`logs: ${root}`);
  process.exit(held ? 0 : 1);
}

if (mode === "--acp") await acpAgent();
else if (mode === "--claude") await claudeAgent(process.argv.slice(4));
else if (mode === "--codex") await codexAgent(process.argv.slice(4));
// Imported (big-db-stand.mjs): only the computer.
else if (process.argv[1] === SELF) await main();
