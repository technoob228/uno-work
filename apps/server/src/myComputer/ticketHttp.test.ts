import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { helperRootsFor, rootsHere, wholeText } from "./botLook.ts";
import {
  computerRow,
  startFakeConsole,
  waitFor,
  type FakeConsole,
  type Frame,
} from "./fakeConsole.testkit.ts";
import { MyComputerService, myComputerShape, type MyComputerShape } from "./MyComputerService.ts";
import { createMyComputerCore } from "./myComputerCore.ts";
import {
  COMPUTER_TICKET_PATH,
  computerTicketRoute,
  knockerOf,
  makeDoor,
  parseJob,
} from "./ticketHttp.ts";

const HOME = "/Users/someone";
const CHATS = `${HOME}/.claude/projects`;
const SESSION = "11111111-2222-4333-8444-555555555555";
const CHAT = `${CHATS}/-demo/${SESSION}.jsonl`;
const token = () => randomBytes(32).toString("base64url");

const line = (row: Frame) => JSON.stringify({ sessionId: SESSION, cwd: "/work/demo", ...row });
const chatFile = [
  line({
    type: "user",
    uuid: "u1",
    parentUuid: null,
    timestamp: "2026-12-22T08:00:00.000Z",
    message: { role: "user", content: "Почини форму заявки" },
  }),
  line({
    type: "assistant",
    uuid: "a1",
    parentUuid: "u1",
    timestamp: "2026-12-22T08:01:00.000Z",
    message: {
      id: "m1",
      role: "assistant",
      content: [
        { type: "text", text: "Починил, проверь." },
        { type: "tool_use", id: "t", name: "Bash", input: { command: "echo tool-input" } },
      ],
    },
  }),
  line({
    type: "user",
    uuid: "u2",
    parentUuid: "a1",
    timestamp: "2026-12-22T08:02:00.000Z",
    message: { role: "user", content: [{ type: "tool_result", content: "tool-output" }] },
  }),
].join("\n");

let fake: FakeConsole;
let stateDir: string;
let shape: MyComputerShape;
let machineToken: string;
let port: number;
let scope: Scope.Closeable;
let looks: Array<Frame>;
/** Files on the pretend computer; the helper itself is tested in its own repo. */
let files: Record<string, string>;
let hang: boolean;
/** What a command said there. */
let ran: Frame;
/** Knocks come from this computer; false: take them for the console's. */
let stranger: boolean;
/** Where a path really leads there; null: a helper that doesn't tell. */
let realOf: (path: string) => string | null;

const inner = (frame: Frame): Frame =>
  frame["v"] === 2 ? (JSON.parse(String(frame["p"])) as Frame) : frame;

beforeEach(async () => {
  fake = await startFakeConsole();
  fake.listing = {
    status: 200,
    body: {
      enabled: true,
      computers: [computerRow({ id: 7, signedFrames: true, trustsThisBox: true })],
    },
  };
  files = { [CHAT]: chatFile };
  looks = [];
  hang = false;
  ran = { code: 0, stdout: "", stderr: "" };
  stranger = false;
  realOf = (name) => name;
  fake.helper = (raw, reply) => {
    const frame = inner(raw);
    if (frame["op"] === "info") return reply({ type: "result", os: "darwin", home: HOME });
    if (frame["op"] === "kill") {
      looks.push(frame);
      return;
    }
    if (frame["op"] !== "look") return reply({ type: "error", code: "unknown_op", message: "x" });
    looks.push({ ...frame, signed: raw["v"] === 2 });
    if (hang) return;
    const real = realOf(String(frame["path"]));
    const place = real === null ? {} : { real, home: HOME };
    if (frame["act"] === "run") return reply({ type: "result", ...place, ...ran });
    if (frame["act"] === "list") {
      const base = String(frame["path"]);
      return reply({
        type: "result",
        ...place,
        truncated: false,
        closed: 2,
        entries: Object.entries(files)
          .filter(([name]) => name.startsWith(`${base}/`))
          .map(([name, text]) => ({
            name: name.slice(base.length + 1),
            type: "file",
            size: Buffer.byteLength(text),
            mtime: "2026-12-22T08:02:00Z",
          })),
      });
    }
    const text = files[String(frame["path"])];
    if (text === undefined) return reply({ type: "error", code: "not_found", message: "none" });
    const data = Buffer.from(text);
    const from = Number(frame["offset"] ?? 0);
    const piece = data.subarray(from, from + Number(frame["length"]));
    reply({
      type: "result",
      ...place,
      data: piece.toString("base64"),
      size: data.length,
      eof: from + piece.length >= data.length,
    });
  };
  stateDir = mkdtempSync(path.join(os.tmpdir(), "computer-ticket-"));
  machineToken = fake.token;
  shape = myComputerShape(
    createMyComputerCore({
      token: async () => machineToken,
      boxId: async () => 42,
      baseUrl: () => fake.baseUrl,
      stateDir,
    }),
  );
  scope = await Effect.runPromise(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      HttpRouter.serve(
        computerTicketRoute((request) => (stranger ? knockerOf(request) : "console")),
        {
          disableLogger: true,
          disableListenLog: true,
        },
      ).pipe(
        Layer.provide(Layer.succeed(MyComputerService, shape)),
        Layer.provideMerge(
          NodeHttpServer.layer(() => http.createServer(), { port: 0, host: "127.0.0.1" }),
        ),
      ),
      scope,
    ),
  );
  const { address } = Context.get(context, HttpServer.HttpServer);
  port = (address as { port: number }).port;
});

afterEach(async () => {
  shape.core.closeAll();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await fake.close();
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

const jobFor = (overrides: Frame = {}): string => {
  const ticket = token();
  fake.jobs.set(ticket, {
    receipt: token(),
    computerId: "7",
    botId: "helper",
    act: "chats",
    path: "~/.claude/projects",
    folders: ["~/.claude/projects"],
    offset: 0,
    limit: 0,
    since: 0,
    answerWithinMs: 5_000,
    ...overrides,
  });
  return ticket;
};

const knock = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(`http://127.0.0.1:${port}${COMPUTER_TICKET_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

const ticketCalls = () => fake.requests.filter((request) => request.path.includes("/ticket/"));

describe("a bot reads chats by ticket", () => {
  it("knock, job, signed look, answer to the console; the caller sees nothing", async () => {
    const response = await knock({ ticket: jobFor() });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(ticketCalls().every((call) => call.authorization === `Bearer ${fake.token}`)).toBe(true);
    expect(looks.every((look) => look["signed"] === true)).toBe(true);
    expect(looks[0]!["roots"]).toEqual([CHATS]);
    expect(fake.done[0]).toMatchObject({
      result: {
        chats: [
          {
            // As the bot asked, so it can open the chat: the console has no idea of the home folder.
            path: CHAT.replace(HOME, "~"),
            title: "Почини форму заявки",
            project: "/work/demo",
            lastAnswer: "Починил, проверь.",
          },
        ],
      },
    });
    const activity = await shape.core.activity("7");
    expect(JSON.stringify(activity)).toContain("Bot helper");
  });

  it("one chat: the words of both, no tool calls or their output, secrets masked", async () => {
    const key = `sk-ant-api03-${"a1B2".repeat(12)}`;
    files[CHAT] = `${chatFile}\n${line({
      type: "user",
      uuid: "u3",
      parentUuid: "a1",
      timestamp: "2026-12-22T09:00:00.000Z",
      message: { role: "user", content: `вот ключ ${key}` },
    })}`;
    expect((await knock({ ticket: jobFor({ act: "chat", path: CHAT }) })).status).toBe(204);
    const text = JSON.stringify(fake.done[0]);
    expect(text).toContain("Починил, проверь.");
    expect(text).toContain("вот ключ");
    expect(text).not.toContain(key);
    expect(text).not.toContain("tool-output");
    expect(text).not.toContain("tool-input");
  });

  it("a very long chat keeps its end and says the start is cut", async () => {
    const rows = Array.from({ length: 400 }, (_, index) =>
      line({
        type: "user",
        uuid: `n${index}`,
        parentUuid: index === 0 ? null : `n${index - 1}`,
        timestamp: "2026-12-22T09:00:00.000Z",
        message: { role: "user", content: `${index}: ${"слово ".repeat(200)}` },
      }),
    );
    files[CHAT] = rows.join("\n");
    await knock({ ticket: jobFor({ act: "chat", path: CHAT }) });
    const result = fake.done[0]!["result"] as {
      messages: Array<{ text: string }>;
      earlierCut: boolean;
    };
    expect(result.earlierCut).toBe(true);
    expect(result.messages.at(-1)!.text.startsWith("399:")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(80 * 1024);
  });
});

describe("a stranger knocks", () => {
  const nothingHappened = () => {
    expect(looks).toEqual([]);
    expect(fake.done).toEqual([]);
  };

  it("a made-up ticket: 404, nothing reaches the computer", async () => {
    expect((await knock({ ticket: token() })).status).toBe(404);
    nothingHappened();
  });

  it("a ticket works once", async () => {
    const ticket = jobFor();
    expect((await knock({ ticket })).status).toBe(204);
    expect((await knock({ ticket })).status).toBe(404);
    expect(fake.done).toHaveLength(1);
  });

  it("a job in the body is not read", async () => {
    const body = {
      ticket: token(),
      computerId: "7",
      act: "read",
      path: "~/Documents/diary.txt",
      folders: ["~"],
      approved: true,
    };
    expect((await knock(body)).status).toBe(404);
    nothingHappened();
    await knock({ ...body, ticket: jobFor() });
    expect(looks.every((look) => String(look["path"]).startsWith(CHATS))).toBe(true);
  });

  it("a web page: refused before the console is asked, even with a real ticket", async () => {
    const ticket = jobFor();
    for (const headers of [
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: `http://127.0.0.1:${port}` },
      { "sec-fetch-site": "cross-site" },
    ]) {
      expect((await knock({ ticket }, headers as Record<string, string>)).status).toBe(404);
    }
    expect(ticketCalls()).toEqual([]);
    nothingHappened();
  });

  it("junk never reaches the console", async () => {
    for (const body of [
      null,
      [],
      {},
      { ticket: 5 },
      { ticket: "../take" },
      { ticket: `${token()}\n` },
    ]) {
      expect((await knock(body)).status).toBe(404);
    }
    expect((await knock({ ticket: jobFor(), pad: "x".repeat(2_000) })).status).toBe(404);
    expect(ticketCalls()).toEqual([]);
  });

  it("a laptop without a machine token: 404 and no request at all", async () => {
    machineToken = "";
    expect((await knock({ ticket: jobFor() })).status).toBe(404);
    expect(fake.requests).toEqual([]);
  });

  it("a token the console doesn't know: 404", async () => {
    machineToken = "someone-else";
    expect((await knock({ ticket: jobFor() })).status).toBe(404);
    nothingHappened();
  });

  const from = (remoteAddress: string, headers: Record<string, string> = {}) =>
    knockerOf({ headers, source: { socket: { remoteAddress } } }, new Set(["10.0.0.7"]));
  const consoleKnock = () => from("10.0.0.1", { "x-forwarded-for": "10.0.0.9" });
  /** How many get in one after another, each leaving at once. */
  const letIn = (door: ReturnType<typeof makeDoor>, who: string) => {
    let count = 0;
    for (let leave = door.enter(who); leave !== null && count < 1_000; leave = door.enter(who)) {
      leave();
      count += 1;
    }
    return count;
  };

  it("the door lets in a few at a time", () => {
    let now = 0;
    const door = makeDoor(() => now);
    const inside = Array.from({ length: 9 }, () => door.enter(consoleKnock()));
    expect(inside.filter((leave) => leave !== null)).toHaveLength(8);
    for (const leave of inside) leave?.();
    expect(letIn(door, consoleKnock())).toBe(112);
    now = 61_000;
    expect(door.enter(consoleKnock())).not.toBeNull();
  });

  it("a program on this computer or a stranger from the internet doesn't use up the console's knocks", () => {
    const door = makeDoor(() => 0);
    const strangers = [
      from("127.0.0.1"),
      from("::1"),
      from("::ffff:127.0.0.5", { "x-forwarded-for": "10.0.0.9" }),
      from("10.0.0.1", { "x-forwarded-for": "203.0.113.5, 10.0.0.9" }),
      from("10.0.0.1", { "x-forwarded-host": "box.example" }),
      from("10.0.0.1", { "x-real-ip": "203.0.113.5" }),
      from("10.0.0.7", { "x-forwarded-for": "10.0.0.9" }),
      from("10.0.0.1"),
      ...Array.from({ length: 500 }, (_, index) => from(`fd00::${index.toString(16)}`)),
    ];
    let knocks = 0;
    for (const who of strangers) {
      expect(who).not.toBe(consoleKnock());
      knocks += letIn(door, who);
      door.enter(who);
    }
    // Together they don't load the console either.
    expect(knocks).toBeLessThanOrEqual(120);
    expect(letIn(door, consoleKnock())).toBe(120);
  });

  it("confirmed console and loopback addresses stay available alongside many other addresses", () => {
    const door = makeDoor(() => 1_000);
    const consoleAddr = "10.0.99.99";
    door.confirm(consoleAddr);
    for (let i = 1; i <= 40; i += 1) {
      const leave = door.enter(`10.0.1.${i}`);
      expect(leave).not.toBeNull();
      leave!();
    }
    for (let i = 0; i < 20; i += 1) {
      const leave = door.enter("strangers");
      expect(leave).not.toBeNull();
      leave!();
    }
    const consoleLeave = door.enter(consoleAddr);
    expect(consoleLeave).not.toBeNull();
    consoleLeave!();
    const loopbackLeave = door.enter("127.0.0.1");
    expect(loopbackLeave).not.toBeNull();
    loopbackLeave!();
    const freshConsoleLeave = door.enter("10.0.88.88");
    expect(freshConsoleLeave).not.toBeNull();
    freshConsoleLeave!();
  });

  it("a local program that knocks without a break: the console still gets through", async () => {
    stranger = true;
    const statuses = await Promise.all(
      Array.from({ length: 60 }, async () => (await knock({ ticket: token() })).status),
    );
    expect(statuses).toContain(429);
    expect(fake.requests.filter((r) => r.path.endsWith("/ticket/take")).length).toBeLessThan(40);
    stranger = false;
    expect((await knock({ ticket: jobFor() })).status).toBe(204);
  });
});

describe("this computer's own settings", () => {
  const outcome = async (overrides: Frame) => {
    await knock({ ticket: jobFor(overrides) });
    return fake.done.at(-1)!;
  };

  it("a folder outside the job's console folders stays closed, while ~ narrows to the first-level folder and refuses bare ~ or root files", async () => {
    for (const job of [
      { act: "read", path: "~/Documents/diary.txt", folders: ["~/projects"] },
      { act: "read", path: "/etc/hosts", folders: ["/"] },
      { act: "read", path: "/etc/hosts", folders: ["~"] },
      { act: "read", path: "~/../other/diary.txt", folders: ["~"] },
    ]) {
      expect(await outcome(job)).toMatchObject({ code: "folder_closed_here" });
    }
    // Whole-home ~ via look: bare ~ and files directly in ~ ask for a folder name.
    for (const job of [
      { act: "list", path: "~", folders: ["~"] },
      { act: "read", path: "~/notes.txt", folders: ["~"] },
      { act: "run", path: "~", folders: ["~"], command: "ls" },
    ]) {
      expect(await outcome(job)).toMatchObject({ code: "name_a_folder" });
    }
    expect(looks).toEqual([]);

    // Whole-home ~ narrows helper root to first-level folder (never whole home).
    files[`${HOME}/Downloads/a/b.txt`] = "hello";
    expect(
      await outcome({ act: "read", path: "~/Downloads/a/b.txt", folders: ["~"] }),
    ).toMatchObject({ result: { text: "hello" } });
    expect(looks.at(-1)?.["roots"]).toEqual([`${HOME}/Downloads`]);

    // Symlink outside home or into closed places is still refused by checkedLook.
    realOf = () => "/etc/hosts";
    expect(
      await outcome({ act: "read", path: "~/Downloads/a/b.txt", folders: ["~"] }),
    ).toMatchObject({ code: "folder_closed_here" });
    realOf = () => `${HOME}/.ssh/id_rsa`;
    expect(
      await outcome({ act: "read", path: "~/Downloads/a/b.txt", folders: ["~"] }),
    ).toMatchObject({ code: "always_closed" });
    realOf = (name) => name;

    // Local allowedFolders does not restrict bots anymore.
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: [],
    });
    expect(
      await outcome({ act: "read", path: "~/Downloads/a/b.txt", folders: ["~"] }),
    ).toMatchObject({ result: { text: "hello" } });
  });

  it("keys stay closed in an allowed folder", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/.ssh", "~/projects"],
    });
    expect(await outcome({ act: "read", path: "~/.ssh/id", folders: ["~/.ssh"] })).toMatchObject({
      code: "always_closed",
    });
    expect(
      await outcome({ act: "read", path: "~/projects/a/.env", folders: ["~/projects"] }),
    ).toMatchObject({ code: "always_closed" });
    expect(looks).toEqual([]);
  });

  it("keys, certificates and private folders are closed by the shared list", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/projects", "~/Library", "~/.uno"],
    });
    const folders = ["~/projects", "~/Library", "~/.uno"];
    for (const path of [
      "~/projects/a/.envrc",
      "~/projects/a/.env-local",
      "~/projects/a/server.pem",
      "~/projects/a/deploy_rsa",
      "~/projects/a/.pgpass",
      "~/Library/Containers/com.docker.docker/x",
      "~/.uno/app-keys/x",
    ]) {
      expect([path, await outcome({ act: "read", path, folders })]).toMatchObject([
        path,
        { code: "always_closed" },
      ]);
    }
    expect(looks).toEqual([]);
  });

  it("a harmless name that leads to a closed place gives nothing", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/projects"],
    });
    const place = `${HOME}/projects/a`;
    files[`${place}/notes.txt`] = "hidden-text";
    const read = { act: "read", path: `${place}/notes.txt`, folders: ["~/projects"] };
    expect(await outcome(read)).toMatchObject({ result: { text: "hidden-text" } });
    for (const [real, code] of [
      [`${place}/.env`, "always_closed"],
      [`${place}/settings.json`, "always_closed"],
      [`${HOME}/Documents/notes.txt`, "folder_closed_here"],
      [null, "helper_update_needed"],
    ] as const) {
      realOf = () => real;
      const answer = await outcome(read);
      expect(answer).toMatchObject({ code });
      expect(JSON.stringify(answer)).not.toContain("hidden-text");
    }
  });

  it("closed names don't show in a list, wherever the list really is", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/projects"],
    });
    for (const name of [
      "link/notes.md",
      "link/settings.json",
      "link/tls.key",
      "link/README.md",
      "link/.x",
    ]) {
      files[`${HOME}/projects/${name}`] = "x";
    }
    realOf = () => `${HOME}/projects/real`;
    const answer = await outcome({
      act: "list",
      path: "~/projects/link",
      folders: ["~/projects"],
    });
    const { entries } = answer["result"] as { entries: Array<{ name: string }> };
    expect(entries.map((entry) => entry.name)).toEqual(["notes.md", "README.md"]);
    expect(answer["result"]).toMatchObject({ notShown: 5 });
  });

  it("only documents, source code and chats of Claude are read, each by its own action", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~"],
    });
    const folders = ["~"];
    for (const [act, name] of [
      ["read", "~/.claude/CLAUDE.md"],
      ["read", "~/projects/a/config.json"],
      ["read", "~/projects/a/unknown.kind"],
      ["read", "~/projects/a/Пароли.md"],
      ["read", CHAT],
      ["list", CHATS],
      ["chats", "~/projects/a"],
      ["chats", "~/.claude"],
      ["chat", "~/projects/a/README.md"],
    ] as const) {
      expect([act, name, await outcome({ act, path: name, folders })]).toMatchObject([
        act,
        name,
        { code: "always_closed" },
      ]);
    }
    expect(looks).toEqual([]);
    files[`${HOME}/projects/a/main.ts`] = "code";
    expect(await outcome({ act: "read", path: "~/projects/a/main.ts", folders })).toMatchObject({
      result: { text: "code" },
    });
    expect(looks.at(-1)).not.toHaveProperty("chats");
    expect(await outcome({ act: "chat", path: CHAT, folders })).toHaveProperty("result");
    expect(looks.at(-1)).toMatchObject({ chats: true });
  });

  it("redacts whole text before paging small read slices and refuses files over 2 MB", async () => {
    await shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/projects"],
    });
    const content = [
      "ANTHROPIC_API_KEY=sk-ant-api03-AAAABBBBCCCCDDDDEEEE111122223333",
      "password=MySuperSecretPass99!",
      "привет мир",
    ].join("\n");
    files[`${HOME}/projects/a/notes.md`] = content;

    let combined = "";
    let offset = 0;
    let eof = false;
    while (!eof) {
      const answer = await outcome({
        act: "read",
        path: "~/projects/a/notes.md",
        folders: ["~/projects"],
        offset,
        limit: 12,
      });
      const result = answer["result"] as { text: string; nextOffset: number; eof: boolean };
      expect(result).toBeDefined();
      combined += result.text;
      offset = result.nextOffset;
      eof = result.eof;
    }
    expect(combined).toContain("[redacted]");
    expect(combined).toContain("привет мир");
    expect(combined).not.toContain("sk-ant-api03");
    expect(combined).not.toContain("MySuperSecretPass99!");

    files[`${HOME}/projects/a/huge.txt`] = "a".repeat(2 * 1024 * 1024 + 10);
    const big = await outcome({
      act: "read",
      path: "~/projects/a/huge.txt",
      folders: ["~/projects"],
      offset: 0,
      limit: 1024,
    });
    expect(big).toMatchObject({ code: "too_big" });
    expect(String(big["message"]).toLowerCase()).toContain("too big");
  });

  it("“Stop all agents” stops bots too; being idle doesn't", async () => {
    await shape.trust.pause("idle");
    expect(await outcome({})).toHaveProperty("result");
    looks.length = 0;
    await shape.trust.pause("stopped");
    expect(await outcome({})).toMatchObject({ code: "stopped_by_owner" });
    expect(looks).toEqual([]);
  });

  it("an old helper gets no unsigned request", async () => {
    fake.listing = { status: 200, body: { enabled: true, computers: [computerRow({ id: 7 })] } };
    expect(await outcome({})).toMatchObject({ code: "helper_update_needed" });
    expect(looks).toEqual([]);
  });

  it("the console hangs up: the reading stops on the computer", async () => {
    hang = true;
    const controller = new AbortController();
    const waiting = knock({ ticket: jobFor() }, {}, controller.signal).catch(() => null);
    await waitFor(() => looks.length === 1, "the look");
    controller.abort();
    await waiting;
    await waitFor(() => looks.some((frame) => frame["op"] === "kill"), "the kill");
    expect(fake.done).toEqual([]);
    expect(shape.core.running()).toBe(0);
  });

  it("“Stop all agents” during a reading: stopped, and the console hears it", async () => {
    hang = true;
    const waiting = knock({ ticket: jobFor() });
    await waitFor(() => looks.length === 1, "the look");
    shape.core.abortAll();
    await waiting;
    expect(fake.done[0]).toMatchObject({ code: "cancelled" });
  });

  it("the helper's refusal comes back with its code", async () => {
    delete files[CHAT];
    expect(await outcome({ act: "chat", path: CHAT })).toMatchObject({
      code: "not_found",
    });
  });
});

describe("a bot runs a command by ticket", () => {
  const JOB = {
    act: "run",
    path: "~/projects/a",
    folders: ["~/projects"],
    command: "git status",
    timeoutS: 20,
  };
  const open = async () =>
    shape.trust.setSettings({
      ...(await shape.trust.settings()),
      allowedFolders: ["~/projects"],
    });

  it("goes signed, with the folders and the time, and comes back without keys", async () => {
    await open();
    const key = `sk-ant-api03-${"a1B2".repeat(12)}`;
    ran = {
      code: 1,
      stdout: `clean ${key}`,
      stderr: "x".repeat(20_000),
      timedOut: false,
      stopped: "disk",
    };
    const command = `git status # ${key}`;
    expect((await knock({ ticket: jobFor({ ...JOB, command }) })).status).toBe(204);
    expect(looks).toEqual([
      expect.objectContaining({
        signed: true,
        act: "run",
        cmd: command,
        path: `${HOME}/projects/a`,
        roots: [`${HOME}/projects`],
        timeoutMs: 20_000,
      }),
    ]);
    const { result } = fake.done[0]! as { result: Record<string, unknown> };
    expect(result).toMatchObject({
      exitCode: 1,
      timedOut: false,
      truncated: true,
      stopped: "disk",
    });
    expect(String(result["stdout"])).toMatch(/^clean /);
    expect(JSON.stringify(fake.done)).not.toContain(key);
    const activity = JSON.stringify(await shape.core.activity("7"));
    expect(activity).toContain("Ran a command in ~/projects/a: git status");
    expect(activity).not.toContain(key);
  });

  it("a folder that is not open here, a closed one or one that is a link outside: refused", async () => {
    await open();
    for (const path of ["~/Documents", "~/projects/../Documents", "~/projects/.ssh"]) {
      await knock({ ticket: jobFor({ ...JOB, path }) });
    }
    expect(looks).toEqual([]);
    realOf = () => `${HOME}/Documents`;
    await knock({ ticket: jobFor(JOB) });
    expect(fake.done).toHaveLength(4);
    expect(fake.done.every((answer) => typeof answer["code"] === "string")).toBe(true);
  });

  it("no command, a long one or a long time is no job", async () => {
    await open();
    for (const bad of [
      { command: undefined },
      { command: "  " },
      { command: "a\0b" },
      { command: "a".repeat(8_001) },
      { timeoutS: 41 },
      { timeoutS: -1 },
    ]) {
      expect((await knock({ ticket: jobFor({ ...JOB, ...bad }) })).status).toBe(404);
    }
    expect(looks).toEqual([]);
  });
});

describe("the pieces", () => {
  it("rootsHere: only what both sides allow", () => {
    expect(rootsHere(["~/.claude/projects"], ["~/.claude"], HOME, true)).toEqual([CHATS]);
    expect(rootsHere(["~"], ["~/.claude"], HOME, true)).toEqual([`${HOME}/.claude`]);
    expect(rootsHere(["~/Documents"], ["~/Doc"], HOME, true)).toEqual([]);
    expect(rootsHere(["~other/x", "relative"], ["/"], HOME, true)).toEqual([]);
    expect(
      rootsHere(
        ["/Users/Андреи\u0306/projects"],
        ["/Users/Андрей/projects"],
        "/Users/Андрей",
        true,
      ),
    ).toEqual(["/Users/Андрей/projects"]);
  });

  it("helperRootsFor checks other matching roots before returning null for whole-home", () => {
    // Whole-home alone for a root-level file returns null (name_a_folder).
    expect(helperRootsFor([HOME], `${HOME}/notes.txt`, "read", HOME, true)).toBeNull();
    expect(helperRootsFor([HOME], HOME, "list", HOME, true)).toBeNull();
    // Another matching root alongside whole-home is still returned instead of returning null early.
    expect(helperRootsFor([HOME, "/Users"], `${HOME}/notes.txt`, "read", HOME, true)).toEqual([
      "/Users",
    ]);
    expect(helperRootsFor([HOME, `${HOME}/Downloads`], `${HOME}/Downloads/a.pdf`, "read", HOME, true)).toEqual([
      `${HOME}/Downloads`,
    ]);
  });

  it("wholeText: no half characters, no binary", () => {
    const data = Buffer.from("при");
    expect(wholeText(data.subarray(0, 5), 0, false)).toEqual({ text: "пр", skipped: 0, used: 4 });
    expect(wholeText(data.subarray(1), 1, true)).toEqual({ text: "ри", skipped: 1, used: 5 });
    expect(wholeText(Buffer.from([1, 0, 2]), 0, true)).toBeNull();
    expect(wholeText(Buffer.from([0xff, 0xfe, 0x41]), 0, true)).toBeNull();
  });

  it("parseJob: a job with a wrong field is no job", () => {
    const job = {
      receipt: token(),
      computerId: "7",
      botId: "b",
      act: "read",
      path: "~/x",
      folders: [],
    };
    expect(parseJob(job)).not.toBeNull();
    for (const bad of [
      { act: "exec" },
      { computerId: 7 },
      { computerId: "7/exec" },
      { path: "" },
      { path: "a\0b" },
      { folders: "~" },
      { folders: Array.from({ length: 101 }, (_, i) => `~/f${i}`) },
      { folders: [`~/${"a".repeat(1000)}`] },
      { offset: -1 },
      { receipt: "x" },
    ]) {
      expect(parseJob({ ...job, ...bad })).toBeNull();
    }
    expect(
      parseJob({ ...job, folders: Array.from({ length: 100 }, (_, i) => `~/f${i}`) }),
    ).not.toBeNull();
  });
});
