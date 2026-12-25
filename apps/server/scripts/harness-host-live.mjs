#!/usr/bin/env node
/*
 * Live check of ordinary chats with the agent on another computer
 * (harnessHost/harnessHost.ts): one real daemon with its own home, driven over
 * its HTTP API like the app does. Zero dependencies.
 *
 *   node apps/server/scripts/harness-host-live.mjs AGENT MODEL [scenario,…]
 *
 * AGENT is a provider instance (claudeAgent, codex, antigravity). Set the three
 * UNO_WORK_HARNESS_* variables to run the agent on a host, none to run it here:
 * the same scenarios, so the two runs compare. Prints one JSON line per scenario
 * with its times; exit 0 when every one passed.
 *
 * SCRIPTED=1 with a stand-in model on the host: no sign-in needed (see `plan`).
 *
 * Runs in the current HOME: give it one of its own (a container, bwrap).
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [AGENT = "claudeAgent", MODEL = "claude-haiku-4-5", ONLY] = process.argv.slice(2);
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/bin.ts");
const PORT = Number(process.env.PORT ?? 13950);
const PREVIEW_PORT = PORT + 7;
const HOSTED = Boolean(process.env.UNO_WORK_HARNESS_HOST_URL);
const base = path.join(os.homedir(), ".live-base");
const project = path.join(os.homedir(), "projects/live");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "CLAUDE.md"), "The project code word is MAPLE-42.\n");
fs.writeFileSync(path.join(project, "AGENTS.md"), "The project code word is MAPLE-42.\n");
if (!fs.existsSync(path.join(project, ".git")))
  execFileSync("git", ["init", "-q"], { cwd: project });

const quiet = http.createServer((_, response) => response.writeHead(404).end("{}"));
await new Promise((resolve) => quiet.listen(PORT + 1, "127.0.0.1", resolve));
const env = {
  ...process.env,
  UNO_WORK_ASSISTANT_PREWARM: "0",
  UV_OFFLINE: "1",
  UNO_WORK_DEV_CONTROL_PLANE_URL: `http://127.0.0.1:${PORT + 1}`,
};
const run = (args) =>
  new Promise((resolve, reject) =>
    execFile(process.execPath, [BIN, ...args], { env, maxBuffer: 1 << 24 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  );

let daemon;
let token;
async function start() {
  const log = fs.openSync(path.join(os.homedir(), "daemon.log"), "a");
  daemon = spawn(
    process.execPath,
    [
      BIN,
      "serve",
      "--mode",
      "web",
      "--host",
      "127.0.0.1",
      "--port",
      `${PORT}`,
      "--base-dir",
      base,
      "--no-browser",
      project,
    ],
    { env, cwd: project, stdio: ["ignore", log, log] },
  );
  for (;;) {
    await sleep(300);
    if (daemon.exitCode !== null) throw new Error("the daemon exited, see ~/daemon.log");
    const up = await fetch(`http://127.0.0.1:${PORT}/.well-known/t3/environment`).catch(() => null);
    if (up?.ok) break;
  }
  const pairing = JSON.parse(
    await run(["auth", "pairing", "create", "--json", "--base-dir", base, "--role", "owner"]),
  );
  const reply = await fetch(`http://127.0.0.1:${PORT}/api/auth/bootstrap/bearer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential: pairing.credential }),
  });
  token = (await reply.json()).sessionToken;
}
async function stopDaemon() {
  const ended = new Promise((resolve) => daemon.once("exit", resolve));
  daemon.kill("SIGTERM");
  setTimeout(() => daemon.kill("SIGKILL"), 10_000).unref();
  await ended;
}
async function api(method, route, body) {
  const response = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route}: ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
const dispatch = (command) =>
  api("POST", "/api/orchestration/dispatch", {
    commandId: randomUUID(),
    createdAt: new Date().toISOString(),
    ...command,
  });
const thread = async (id) =>
  (await api("GET", "/api/orchestration/snapshot")).threads.find((entry) => entry.id === id);
const modes = { runtimeMode: "full-access", interactionMode: "default" };

async function newChat(title) {
  const id = randomUUID();
  const { projects } = await api("GET", "/api/orchestration/snapshot");
  await dispatch({
    type: "thread.create",
    threadId: id,
    projectId: projects.find((entry) => entry.workspaceRoot === project).id,
    title,
    modelSelection: { instanceId: AGENT, model: MODEL },
    ...modes,
    branch: null,
    worktreePath: null,
  });
  return id;
}

/** Sends a message; resolves when the turn ends (or `until` says so) with its times. */
async function say(id, text, until) {
  const before = new Set(((await thread(id))?.messages ?? []).map((message) => message.id));
  const messageId = randomUUID();
  const sentAt = performance.now();
  await dispatch({
    type: "thread.turn.start",
    threadId: id,
    message: { messageId, role: "user", text, attachments: [] },
    ...modes,
  });
  let firstMs;
  for (;;) {
    await sleep(25);
    const now = await thread(id);
    const fresh = now.messages.filter((m) => m.role === "assistant" && !before.has(m.id));
    const answer = fresh.map((m) => m.text).join("\n");
    if (firstMs === undefined && answer) firstMs = Math.round(performance.now() - sentAt);
    const elapsed = performance.now() - sentAt;
    if (until && (await until(now)))
      return { answer, firstMs, totalMs: Math.round(elapsed), thread: now };
    const state = now.latestTurn?.state;
    if (
      elapsed > 400 &&
      (fresh.length > 0 || state === "error") &&
      ["completed", "error", "interrupted"].includes(state) &&
      now.session?.status !== "running"
    )
      return {
        answer,
        firstMs,
        totalMs: Math.round(elapsed),
        state,
        error: now.session?.lastError ?? undefined,
      };
    if (elapsed > (SCRIPTED ? 15_000 : 90_000))
      throw new Error(
        `no end of turn: ${state} ${now.session?.status} ${now.session?.lastError ?? ""}`,
      );
  }
}

/**
 * SCRIPTED=1: the model is a stand-in that runs the plan it is given, so the
 * agent's own program, its tools and the daemon are checked without a sign-in.
 */
const SCRIPTED = process.env.SCRIPTED === "1";
const plan = (text, steps, recall = "") =>
  SCRIPTED ? `${text} ${recall} PLAN${JSON.stringify(steps)}END` : text;
const shell = (cmd) => {
  if (AGENT === "codex") return ["exec_command", { cmd }];
  if (AGENT === "antigravity")
    return ["run_command", { CommandLine: cmd, toolSummary: "check", WaitMsBeforeAsync: 60_000 }];
  return ["Bash", { command: cmd }];
};
const write = (file, content) =>
  AGENT === "antigravity"
    ? ["write_file", { Path: file, Content: content, Overwrite: true }]
    : ["Write", { file_path: file, content }];

const running = (needle) => {
  try {
    return execFileSync("pgrep", ["-f", needle], { encoding: "utf8" }).trim().split("\n").length;
  } catch {
    return 0;
  }
};

let chat;
const scenarios = {
  async first() {
    chat = await newChat("live");
    const r = await say(chat, "What is the project code word? Reply with the word only.");
    return { ok: /MAPLE-42/.test(r.answer), ...r };
  },
  async second() {
    const r = await say(chat, "Reply with exactly: pong");
    return { ok: SCRIPTED || /pong/i.test(r.answer), ...r };
  },
  async edit() {
    fs.writeFileSync(path.join(project, "page.html"), "<h1>before</h1>\n");
    const r = await say(
      chat,
      plan("In page.html change the word before to after. Then answer: done", [
        AGENT === "codex"
          ? shell(
              "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: page.html\n@@\n-<h1>before</h1>\n+<h1>after</h1>\n*** End Patch\nEOF",
            )
          : write(path.join(project, "page.html"), "<h1>after</h1>\n"),
      ]),
    );
    return {
      ok: fs.readFileSync(path.join(project, "page.html"), "utf8").includes("<h1>after</h1>"),
      ...r,
    };
  },
  async command() {
    const command =
      'echo "home=$HOME bridge=${UNO_WORK_BRIDGE_URL:+yes} login=$(ls /run/uno/login 2>/dev/null | wc -l)"';
    const out = path.join(project, "out.txt");
    const r = await say(
      chat,
      plan(`Run exactly this shell command: ${command} | tee out.txt`, [
        shell(`${command} | tee out.txt`),
      ]),
    );
    return {
      ok: fs.readFileSync(out, "utf8").trim() === `home=${os.homedir()} bridge=yes login=0`,
      ...r,
    };
  },
  async preview() {
    const command = `nohup python3 -m http.server ${PREVIEW_PORT} --bind 127.0.0.1 >/dev/null 2>&1 &`;
    const r = await say(
      chat,
      plan(
        `Start a web server for this folder that keeps running after you answer: ${command} Then answer: started`,
        [shell(command)],
      ),
    );
    await sleep(1500);
    const page = await fetch(`http://127.0.0.1:${PREVIEW_PORT}/page.html`).then(
      (x) => x.text(),
      String,
    );
    return { ok: page.includes("after"), ...r };
  },
  async tools() {
    if (SCRIPTED) return { ok: true, skipped: true };
    const r = await say(
      chat,
      "Call the uno-work tool chats_list with scope project once. Then answer with the number of chats in the result, digits only.",
    );
    return { ok: /\d/.test(r.answer) && !/unavailable|not available|error/i.test(r.answer), ...r };
  },
  async stop() {
    const mark = `sleep 97${Math.floor(Math.random() * 90 + 10)}`;
    await say(
      chat,
      plan(
        `In the foreground (run_in_background false, timeout 100000), run the shell command: ${mark}`,
        [shell(mark)],
      ),
      () => running(`^${mark}`) > 0,
    );
    await sleep(1000);
    const pressed = performance.now();
    await dispatch({ type: "thread.turn.interrupt", threadId: chat });
    while (running(`^${mark}`) > 0 && performance.now() - pressed < 8_000) await sleep(50);
    // Codex leaves a stopped command running, here and on a host alike: told, not failed.
    const goneMs = running(`^${mark}`) > 0 ? null : Math.round(performance.now() - pressed);
    await sleep(500);
    const after = await say(chat, "Reply with exactly: still here");
    return {
      ok: (goneMs !== null || AGENT === "codex") && (SCRIPTED || /still here/i.test(after.answer)),
      goneMs,
      ...after,
    };
  },
  async continued() {
    await say(chat, "Remember the number 7316. Reply: ok");
    await stopDaemon();
    await start();
    const r = await say(
      chat,
      plan("Which number did I ask you to remember? Digits only.", [], "RECALL"),
    );
    return {
      ok: /7316|seen/.test(r.answer),
      previewAlive: await fetch(`http://127.0.0.1:${PREVIEW_PORT}/`).then(
        (x) => x.ok,
        () => false,
      ),
      ...r,
    };
  },
};

let failed = 0;
await run(["project", "add", "--base-dir", base, "--title", "Live", project]).catch(() => {}); // already added
await start();
for (const name of ONLY ? ONLY.split(",") : Object.keys(scenarios)) {
  const { thread: _thread, ...result } = await scenarios[name]().catch((error) => ({
    ok: false,
    error: String(error),
  }));
  if (!result.ok) failed += 1;
  console.log(
    JSON.stringify({
      where: HOSTED ? "host" : "here",
      agent: AGENT,
      name,
      ...result,
      answer: result.answer?.slice(0, 200),
    }),
  );
}
await stopDaemon();
quiet.close();
try {
  execFileSync("pkill", ["-f", `http.server ${PREVIEW_PORT}`]);
} catch {}
process.exit(failed === 0 ? 0 : 1);
