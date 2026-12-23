#!/usr/bin/env node
/*
 * How a server lives with a big database: thousands of chats, one very long.
 * A real daemon in a temp folder, scripted agents, no account.
 *
 *   node apps/server/scripts/big-db-stand.mjs
 *   CHATS=2500 TURNS=8 STEPS=12 LONG_TURNS=300 PORT=14700 node …
 *   DB=/tmp/big ONLY_MEASURE=1 APP=<another copy of apps/server> node …   # the same data
 *
 * ONLY_START=1: no further than the list (LISTS=30: that many times, to profile).
 * IDLE=0: without the half a minute of doing nothing.
 *
 * Reported: start to the first answer, start to the chat list, the list and the
 * long chat (time, size, processor), sending a message, stop; how long the
 * server stood still for everybody meanwhile; what it burns doing nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

import { Computer } from "./chat-fault-stand.mjs";

const number = (name, fallback) => Number(process.env[name] ?? fallback);
const CHATS = number("CHATS", 2500);
const TURNS = number("TURNS", 8);
const STEPS = number("STEPS", 12);
const LONG_TURNS = number("LONG_TURNS", 300);
const PORT = number("PORT", 14_700);
const ROOT = process.env.DB ?? path.join(process.env.STAND_TMP ?? "/tmp", "big-db-stand");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LONG = "00000000-0000-4000-8000-000000001096";
const WORDS = "the server reads every chat it has when a person opens the list of them all";
const text = (length) => `${WORDS} `.repeat(Math.ceil(length / WORDS.length)).slice(0, length);

/** Rows as the server itself writes them, many times over. */
function fill(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
  const template = {};
  const one = (table) => {
    template[table] ??= db.prepare(`SELECT * FROM ${table} ORDER BY rowid DESC LIMIT 1`).get();
    return template[table];
  };
  const inserts = {};
  const insert = (table, change) => {
    const row = { ...one(table), ...change };
    delete row.row_id;
    const names = Object.keys(row);
    inserts[table] ??= db.prepare(
      `INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
    );
    inserts[table].run(...Object.values(row));
  };
  for (const table of [
    "projection_projects",
    "projection_threads",
    "projection_thread_messages",
    "projection_thread_activities",
    "projection_thread_sessions",
    "projection_turns",
    "provider_session_runtime",
    "orchestration_events",
  ]) {
    one(table);
  }
  let sequence = template.orchestration_events.sequence;
  const event = (threadId, version, type, at, payload) =>
    insert("orchestration_events", {
      sequence: (sequence += 1),
      event_id: randomUUID(),
      aggregate_kind: "thread",
      stream_id: threadId,
      stream_version: version,
      event_type: type,
      occurred_at: at,
      command_id: `fill:${sequence}`,
      correlation_id: `fill:${sequence}`,
      payload_json: JSON.stringify(payload),
    });
  const projects = [template.projection_projects.project_id];
  db.exec("BEGIN");
  for (let i = 1; i < 20; i += 1) {
    projects.push(randomUUID());
    insert("projection_projects", {
      project_id: projects[i],
      title: `Project ${i}`,
      workspace_root: `${template.projection_projects.workspace_root}-${i}`,
    });
  }
  const now = Date.now();
  for (let chat = 0; chat <= CHATS; chat += 1) {
    const threadId = chat === 0 ? LONG : randomUUID();
    const turns = chat === 0 ? LONG_TURNS : 1 + (chat % (TURNS * 2 - 1));
    let clock = now - (chat + 1) * 600_000 - turns * 60_000;
    const at = () => new Date((clock += 500)).toISOString();
    const createdAt = at();
    let version = 0;
    let turnId = null;
    for (let turn = 0; turn < turns; turn += 1) {
      turnId = `turn-${randomUUID()}`;
      const asked = at();
      const say = (role, length) => {
        const messageId = randomUUID();
        const createdAt = at();
        const body = text(length);
        insert("projection_thread_messages", {
          message_id: messageId,
          thread_id: threadId,
          turn_id: role === "user" ? null : turnId,
          role,
          text: body,
          created_at: createdAt,
          updated_at: createdAt,
        });
        event(threadId, (version += 1), "thread.message-sent", createdAt, {
          threadId,
          messageId,
          role,
          text: body,
          turnId: role === "user" ? null : turnId,
          streaming: false,
          createdAt,
          updatedAt: createdAt,
        });
        return messageId;
      };
      const question = say("user", 160);
      for (let step = 0; step < STEPS; step += 1) {
        const done = step % 2 === 1;
        const id = randomUUID();
        const createdAt = at();
        const payload = {
          itemType: "command_execution",
          ...(done ? { status: "completed" } : {}),
          detail: `Bash: ${text(80)}`,
          data: done
            ? { toolName: "Bash", input: { command: text(80) }, result: { content: text(700) } }
            : { toolName: "Bash", input: { command: text(80) } },
        };
        const kind = done ? "tool.completed" : "tool.started";
        insert("projection_thread_activities", {
          activity_id: id,
          thread_id: threadId,
          turn_id: turnId,
          tone: "tool",
          kind,
          summary: "Ran command",
          payload_json: JSON.stringify(payload),
          created_at: createdAt,
        });
        event(threadId, (version += 1), "thread.activity-appended", createdAt, {
          threadId,
          activity: { id, tone: "tool", kind, summary: "Ran command", payload, turnId, createdAt },
        });
      }
      const answer = say("assistant", 1200);
      insert("projection_turns", {
        thread_id: threadId,
        turn_id: turnId,
        pending_message_id: question,
        assistant_message_id: answer,
        requested_at: asked,
        started_at: asked,
        completed_at: at(),
      });
    }
    const last = at();
    insert("projection_threads", {
      thread_id: threadId,
      project_id: projects[chat % projects.length],
      title: chat === 0 ? "The long chat" : `Chat ${chat}`,
      latest_turn_id: turnId,
      created_at: createdAt,
      updated_at: last,
      latest_user_message_at: last,
      latest_person_message_at: last,
    });
    insert("projection_thread_sessions", {
      thread_id: threadId,
      status: chat % 3 === 0 ? "stopped" : "ready",
      updated_at: last,
    });
    insert("provider_session_runtime", { thread_id: threadId, last_seen_at: last });
  }
  db.prepare("UPDATE projection_state SET last_applied_sequence = ?").run(sequence);
  db.exec("COMMIT");
  db.exec("PRAGMA journal_mode = WAL;");
  const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  console.log(
    `data: ${count("projection_threads")} chats, ${count("projection_thread_messages")} messages, ` +
      `${count("projection_thread_activities")} steps, ${count("orchestration_events")} events, ` +
      `${Math.round(fs.statSync(file).size / 1e6)} MB`,
  );
  db.close();
}

/** One subscription over a socket of its own: the first item, as a window that opens. */
async function subscribe(computer, tag, payload) {
  const { token } = await computer.api("POST", "/api/auth/ws-token");
  const startedAt = performance.now();
  const socket = new WebSocket(`ws://127.0.0.1:${computer.port}/ws?wsToken=${token}`);
  return new Promise((resolve, reject) => {
    const slow = setTimeout(() => reject(new Error(`${tag}: no answer in 60 s`)), 60_000);
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] })),
    );
    socket.addEventListener("error", () => reject(new Error(`${tag}: socket error`)));
    socket.addEventListener("message", ({ data }) => {
      const raw = String(data);
      if (!raw.includes('"Chunk"')) {
        if (raw.includes('"Exit"')) reject(new Error(raw.slice(0, 500)));
        return;
      }
      clearTimeout(slow);
      const ms = performance.now() - startedAt;
      socket.close();
      resolve({ ms, bytes: raw.length });
    });
  });
}

/** While `work` runs, somebody else asks something small all the time: their longest wait. */
async function besides(computer, work) {
  const { pid } = computer.process;
  const cpu = cpuMs(pid);
  const over = new AbortController();
  let worst = 0;
  const other = (async () => {
    while (!over.signal.aborted) {
      const asked = performance.now();
      await fetch(`http://127.0.0.1:${computer.port}/.well-known/t3/environment`).then((r) =>
        r.text(),
      );
      worst = Math.max(worst, performance.now() - asked);
      await sleep(5);
    }
  })();
  const result = await work();
  over.abort();
  await other;
  return { ...result, worst, cpu: cpuMs(pid) - cpu };
}

const cpuMs = (pid) => {
  const fields = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
  return (Number(fields[11]) + Number(fields[12])) * 10;
};
const memoryMb = (pid) =>
  Math.round(
    Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024,
  );
const ms = (value) => `${Math.round(value)} ms`;
const several = async (name, times, work) => {
  const all = [];
  for (let i = 0; i < times; i += 1) all.push(await work());
  const middle = all.toSorted((a, b) => a.ms - b.ms)[Math.floor(times / 2)];
  console.log(
    `${name}: ${ms(middle.ms)} (first ${ms(all[0].ms)})` +
      (middle.cpu === undefined ? "" : `, ${ms(middle.cpu)} of work`) +
      (middle.bytes === undefined ? "" : `, ${(middle.bytes / 1e6).toFixed(2)} MB`) +
      (middle.worst === undefined ? "" : `, others waited up to ${ms(middle.worst)}`),
  );
};

async function main() {
  const computer = new Computer(ROOT, "big", PORT);
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => void computer.stop("SIGKILL").then(() => process.exit(1)));
  }
  try {
    if (!process.env.ONLY_MEASURE) {
      await computer.addProject();
      await computer.start();
      const threadId = await computer.create("claude", "Template");
      await computer.say(threadId, "say hello");
      await sleep(5000);
      await computer.stop();
      fill(path.join(computer.state, "state.sqlite"));
      computer.token = undefined;
    }
    let startedAt = performance.now();
    await computer.start();
    const { pid } = computer.process;
    console.log(
      `start, first answer: ${ms(performance.now() - startedAt)}, ${ms(cpuMs(pid))} of work`,
    );
    const list = () => subscribe(computer, "orchestration.subscribeShell", {});
    const first = await list();
    console.log(`start, the list is there: ${ms(performance.now() - startedAt)} (${ms(first.ms)})`);
    if (process.env.ONLY_START) {
      for (let left = number("LISTS", 0); left > 0; left -= 1) await list();
      return;
    }
    if (process.env.IDLE !== "0") {
      await sleep(15_000);
      const before = cpuMs(pid);
      await sleep(20_000);
      console.log(
        `doing nothing: ${((cpuMs(pid) - before) / 200).toFixed(1)} % of a core, ${memoryMb(pid)} MB`,
      );
    }
    await several("the list", 9, () => besides(computer, list));
    await several("the long chat", 9, () =>
      besides(computer, () =>
        subscribe(computer, "orchestration.subscribeThread", { threadId: LONG }),
      ),
    );
    await several("a message is accepted", 5, async () => {
      const asked = performance.now();
      await computer.say(LONG, "say hello");
      const took = performance.now() - asked;
      await sleep(1500);
      return { ms: took };
    });
    startedAt = performance.now();
    await computer.stop();
    console.log(`stop: ${ms(performance.now() - startedAt)}`);
  } finally {
    await computer.stop(process.env.ONLY_START ? "SIGTERM" : "SIGKILL");
    computer.killAgents();
  }
}

await main();
process.exit(0);
