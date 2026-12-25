import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOT_PUT_CLEANUP_MARKER, BOT_PUT_COMMIT_MARKER } from "./botHandsFiles.ts";
import {
  BOT_HANDS_FILE_PATH,
  BOT_HANDS_PATH,
  botHandsRoute,
  calledHere,
  parseBotAsked,
} from "./botHandsHttp.ts";
import { botPassesOf } from "./botPass.ts";
import { MAX_DATA_CHUNK_BYTES } from "./channel.ts";
import {
  answerTrustCheck,
  base64,
  computerRow,
  isTrustCheck,
  startFakeConsole,
  waitFor,
  type FakeConsole,
  type Frame,
} from "./fakeConsole.testkit.ts";
import { createMyComputerCore, MAX_FILE_BYTES } from "./myComputerCore.ts";
import { MyComputerService, myComputerShape, type MyComputerShape } from "./MyComputerService.ts";

let fake: FakeConsole;
let stateDir: string;
let fakeHome: string;
let shape: MyComputerShape;
let port: number;
let scope: Scope.Closeable;
let execs: Array<Frame>;
let hangExec: boolean;
let finishHang: (() => void) | null;

const inner = (frame: Frame): Frame =>
  frame["v"] === 2 ? (JSON.parse(String(frame["p"])) as Frame) : frame;

beforeEach(async () => {
  fake = await startFakeConsole();
  stateDir = mkdtempSync(path.join(os.tmpdir(), "bot-hands-http-state-"));
  fakeHome = realpathSync(mkdtempSync(path.join(os.tmpdir(), "bot-hands-http-home-")));
  mkdirSync(path.join(fakeHome, "projects"), { recursive: true });
  execs = [];
  hangExec = false;
  finishHang = null;

  fake.listing = {
    status: 200,
    body: {
      enabled: true,
      computers: [
        computerRow({
          id: 7,
          name: "Work Mac",
          os: "darwin",
          signedFrames: true,
          trustsThisBox: true,
          botExecEnabled: true,
          botAllowedFolders: ["~/projects"],
        }),
      ],
    },
  };

  fake.helper = (raw, reply) => {
    const frame = inner(raw);
    if (frame["op"] === "read" && String(frame["path"]).endsWith("chat-requests/state.json")) {
      if (fake.macState === null) {
        return reply({
          type: "error",
          code: "not_found",
          message: `No such file or folder: ${String(frame["path"])}`,
        });
      }
      const data = Buffer.from(fake.macState, "utf8");
      const offset = Number(frame["offset"] ?? 0);
      return reply({
        type: "result",
        data: data.subarray(offset).toString("base64"),
        eof: true,
      });
    }
    if (frame["op"] === "info") return reply({ type: "result", os: "darwin", home: fakeHome });
    if (frame["op"] === "stat") {
      const target = String(frame["path"]);
      try {
        const st = statSync(target);
        const kind = st.isFile() ? "file" : st.isDirectory() ? "dir" : "other";
        return reply({ type: "result", exists: true, kind, size: st.size });
      } catch {
        return reply({ type: "result", exists: false, kind: null, size: 0 });
      }
    }
    if (frame["op"] === "read") {
      const target = String(frame["path"]);
      const offset = Number(frame["offset"] ?? 0);
      const length = Number(frame["length"] ?? MAX_DATA_CHUNK_BYTES);
      try {
        const all = readFileSync(target);
        const slice = all.subarray(offset, offset + length);
        return reply({
          type: "result",
          data: slice.toString("base64"),
          eof: offset + slice.length >= all.length,
        });
      } catch (err) {
        return reply({ type: "error", code: "not_found", message: String(err) });
      }
    }
    if (frame["op"] === "write") {
      const target = String(frame["path"]);
      const chunk = Buffer.from(String(frame["data"] ?? ""), "base64");
      if (frame["mkdirs"] === true) mkdirSync(path.dirname(target), { recursive: true });
      if (frame["append"] === true) {
        writeFileSync(target, Buffer.concat([readFileSync(target), chunk]));
      } else {
        writeFileSync(target, chunk);
      }
      return reply({ type: "result" });
    }
    if (frame["op"] === "kill") {
      execs.push(frame);
      return;
    }
    if (frame["op"] === "exec") {
      if (isTrustCheck(frame)) {
        answerTrustCheck(frame, reply, fakeHome);
        return;
      }
      if (
        typeof frame["cmd"] === "string" &&
        (frame["cmd"].includes(BOT_PUT_COMMIT_MARKER) ||
          frame["cmd"].includes(BOT_PUT_CLEANUP_MARKER))
      ) {
        const res = spawnSync("/bin/sh", ["-c", frame["cmd"]], {
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: fakeHome },
        });
        reply({ type: "started" });
        if (res.stdout?.length) {
          reply({ type: "out", stream: 1, data: res.stdout.toString("base64") });
        }
        reply({ type: "exit", code: res.status ?? 1 });
        return;
      }
      execs.push(frame);
      reply({ type: "started" });
      if (hangExec) {
        finishHang = () => {
          reply({ type: "out", stream: 1, data: base64("done-later\n") });
          reply({ type: "exit", code: 0 });
        };
        return;
      }
      reply({ type: "out", stream: 1, data: base64("hello\n") });
      reply({ type: "exit", code: 0 });
      return;
    }
    reply({ type: "error", code: "unknown_op", message: "x" });
  };

  shape = myComputerShape(
    createMyComputerCore({
      token: async () => fake.token,
      boxId: async () => 42,
      baseUrl: () => fake.baseUrl,
      stateDir,
    }),
  );
  await shape.trust.setSettings({
    ...(await shape.trust.settings()),
    allowedFolders: ["~/projects"],
  });

  scope = await Effect.runPromise(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      HttpRouter.serve(botHandsRoute(calledHere, 250, { accessCheckMs: 25 }), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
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
  await rm(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}${BOT_HANDS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const issuePass = (botId = "bot-a") =>
  botPassesOf(shape.core).make({
    botId,
    botName: botId,
    computerId: "7",
    folders: ["~/projects"],
  });

describe("calledHere and parseBotAsked", () => {
  const req = (
    remoteAddress: string | undefined,
    headers: Record<string, string | undefined> = {},
  ) => ({
    headers: { host: "127.0.0.1:3773", ...headers },
    source: remoteAddress === undefined ? {} : { socket: { remoteAddress } },
  });

  it("accepts only direct loopback requests with loopback Host and no proxy or browser headers", () => {
    expect(calledHere(req("127.0.0.1"))).toBe(true);
    expect(calledHere(req("127.0.0.1", { host: "localhost:3773" }))).toBe(true);
    expect(calledHere(req("::1", { host: "[::1]:3773" }))).toBe(true);
    expect(calledHere(req("::ffff:127.0.0.1", { host: "127.0.0.1" }))).toBe(true);

    // Non-loopback or missing socket
    for (const remote of [
      undefined,
      "",
      "10.0.0.1",
      "203.0.113.5",
      "192.168.1.2",
      "::ffff:10.0.0.1",
    ]) {
      expect(calledHere(req(remote)), String(remote)).toBe(false);
    }

    // Non-loopback or missing Host header
    for (const host of [
      undefined,
      "",
      "evil.example:3773",
      "sub.localhost:3773",
      "box.uno4.work",
      "demo-box.app.uno4.dev",
      "machine.tailnet.ts.net",
      "127.0.0.1.evil.example:3773",
      "10.0.0.1:3773",
    ]) {
      expect(calledHere(req("127.0.0.1", { host })), String(host)).toBe(false);
    }

    // Proxy and browser headers
    for (const header of [
      "origin",
      "referer",
      "cookie",
      "sec-fetch-site",
      "sec-fetch-dest",
      "sec-fetch-user",
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-forwarded-port",
      "x-real-ip",
      "forwarded",
      "via",
      "cf-connecting-ip",
      "cf-ray",
      "true-client-ip",
      "x-uno-port-preview",
      "tailscale-user-login",
    ]) {
      expect(calledHere(req("127.0.0.1", { [header]: "1.2.3.4" })), header).toBe(false);
    }
  });

  it("validates command, cwd, timeoutS, wait and stop and rejects conflicting fields", () => {
    expect(parseBotAsked({ command: "git status" })).toEqual({
      kind: "run",
      command: "git status",
    });
    expect(parseBotAsked({ wait: "AbCdEf123456" })).toEqual({ kind: "wait", id: "AbCdEf123456" });
    expect(parseBotAsked({ stop: "AbCdEf123456" })).toEqual({ kind: "stop", id: "AbCdEf123456" });
    for (const bad of [
      {},
      { command: "   " },
      { command: "a\0b" },
      { command: "x".repeat(20_001) },
      { command: "ls", cwd: "" },
      { command: "ls", cwd: "a\0b" },
      { command: "ls", timeoutS: 0 },
      { command: "ls", timeoutS: 1801 },
      { wait: "../bad" },
      { stop: "short" },
      { wait: "AbCdEf123456", stop: "AbCdEf123456" },
      { command: "ls", wait: "AbCdEf123456" },
      { command: "ls", stop: "AbCdEf123456" },
    ]) {
      expect(parseBotAsked(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("botHandsRoute HTTP", () => {
  it("runs a command for a valid pass and returns its output", async () => {
    const { pass } = await issuePass();
    const res = await post({ pass, command: "echo hello" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "done", exitCode: 0, output: "hello\n" });
  });

  it("returns 404 when proxy or browser headers are present, even with a valid pass", async () => {
    const { pass } = await issuePass();
    for (const headers of [
      { origin: "https://evil.example" },
      { "sec-fetch-site": "cross-site" },
      { "x-forwarded-for": "203.0.113.5" },
      { "x-forwarded-host": "box.uno4.dev" },
      { "x-forwarded-proto": "https" },
      { "x-real-ip": "203.0.113.5" },
      { forwarded: "for=203.0.113.5" },
      { via: "1.1 proxy" },
    ]) {
      const res = await post({ pass, command: "echo hi" }, headers);
      expect(res.status, JSON.stringify(headers)).toBe(404);
    }
    expect(execs).toEqual([]);
  });

  it("returns 403 for forged, missing, or malformed pass and 400/413 for bad inputs", async () => {
    for (const badPass of [undefined, "", "forged", `unomac_${"a".repeat(43)}`]) {
      const res = await post({ pass: badPass, command: "echo hi" });
      expect(res.status, String(badPass)).toBe(403);
    }
    const { pass } = await issuePass();
    expect((await post({ pass, command: "" })).status).toBe(400);
    expect((await post({ pass, command: "x".repeat(20_001) })).status).toBe(400);
    expect((await post({ pass, command: "x".repeat(132_000) })).status).toBe(413);
    expect(execs).toEqual([]);
  });

  it("supports waiting and stopping a long command, and isolates another bot's pass (404)", async () => {
    hangExec = true;
    const { pass: passA } = await issuePass("bot-a");
    const { pass: passB } = await issuePass("bot-b");

    const started = await post({ pass: passA, command: "sleep 60" });
    expect(started.status).toBe(200);
    const first = (await started.json()) as { state: string; id: string };
    expect(first.state).toBe("waiting");
    await waitFor(() => finishHang !== null, "command started");

    // Another bot's pass cannot peek at or stop Bot A's command
    expect((await post({ pass: passB, wait: first.id })).status).toBe(404);
    expect((await post({ pass: passB, stop: first.id })).status).toBe(404);

    // Waiting with Bot A's pass gets the final output
    const waiting = post({ pass: passA, wait: first.id });
    setTimeout(() => finishHang?.(), 10);
    const doneRes = await waiting;
    expect(doneRes.status).toBe(200);
    expect(await doneRes.json()).toMatchObject({
      state: "done",
      exitCode: 0,
      output: "done-later\n",
    });

    // Stopping a hanging command works with Bot A's pass
    finishHang = null;
    const second = (await (await post({ pass: passA, command: "sleep 60" })).json()) as {
      state: string;
      id: string;
    };
    expect(second.state).toBe("waiting");
    await waitFor(() => finishHang !== null, "second command started");
    const stopRes = await post({ pass: passA, stop: second.id });
    expect(stopRes.status).toBe(200);
    expect(await stopRes.json()).toEqual({ state: "stopped" });
    await waitFor(() => execs.some((f) => f["op"] === "kill"), "helper kill");
  });

  it("rejects non-loopback Host, non-JSON content-type, chunked transfer, and malformed JSON bodies", async () => {
    const { pass } = await issuePass();
    const rawPost = (
      rawBody: string,
      headers: Record<string, string>,
    ): Promise<{ status: number; text: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            path: BOT_HANDS_PATH,
            method: "POST",
            headers,
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
          },
        );
        req.on("error", reject);
        req.write(rawBody);
        req.end();
      });

    const payload = JSON.stringify({ pass, command: "echo hi" });

    // Non-loopback Host header
    const badHost = await rawPost(payload, {
      host: "evil.example:3773",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(payload)),
    });
    expect(badHost.status).toBe(404);

    // Non-JSON content-type
    const plainType = await rawPost(payload, {
      host: `127.0.0.1:${port}`,
      "content-type": "text/plain",
      "content-length": String(Buffer.byteLength(payload)),
    });
    expect(plainType.status).toBe(415);

    // Browser localhost headers (Referer / Cookie / Sec-Fetch-Dest)
    for (const extra of [
      { referer: `http://127.0.0.1:${port}/` },
      { cookie: "uno_session=abc" },
      { "sec-fetch-dest": "empty" },
      { "x-uno-port-preview": "3000" },
      { "tailscale-user-login": "user@example.com" },
    ]) {
      const res = await rawPost(payload, {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload)),
        ...extra,
      });
      expect(res.status, JSON.stringify(extra)).toBe(404);
    }

    // Chunked body without content-length
    const chunked = await rawPost(payload, {
      host: `127.0.0.1:${port}`,
      "content-type": "application/json",
      "transfer-encoding": "chunked",
    });
    expect(chunked.status).toBe(413);

    // Malformed and non-object JSON bodies
    for (const rawBody of ["{broken", "null", "[]", '"hello"', "42"]) {
      const res = await rawPost(rawBody, {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(rawBody)),
      });
      expect(res.status, rawBody).toBe(400);
    }

    expect(execs).toEqual([]);
  });

  it("streams binary files on GET/PUT /bot/file, enforces headers, pass, size limit, and overwrite", async () => {
    const { pass } = await issuePass();
    const binary = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]),
      randomBytes(250_000),
    ]);
    const remoteFile = path.join(fakeHome, "projects", "картинка тест.png");
    writeFileSync(remoteFile, binary);

    // Proxy / browser headers rejected with 404 even with valid Bearer pass
    const proxied = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/картинка тест.png")}`,
      {
        headers: { authorization: `Bearer ${pass}`, "x-forwarded-for": "1.2.3.4" },
      },
    );
    expect(proxied.status).toBe(404);

    // Invalid pass rejected with 403
    const badPass = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/картинка тест.png")}`,
      {
        headers: { authorization: `Bearer unomac_${"z".repeat(43)}` },
      },
    );
    expect(badPass.status).toBe(403);

    // Valid GET returns exact bytes
    const got = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/картинка тест.png")}`,
      {
        headers: { authorization: `Bearer ${pass}` },
      },
    );
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    const gotBytes = Buffer.from(await got.arrayBuffer());
    expect(gotBytes.equals(binary)).toBe(true);

    // Valid PUT uploads exact bytes
    const putRes = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/копия тест.png")}&force=0`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${pass}`,
          "content-type": "application/octet-stream",
        },
        body: binary,
      },
    );
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({
      state: "done",
      path: "~/projects/копия тест.png",
      bytes: binary.length,
    });
    expect(readFileSync(path.join(fakeHome, "projects", "копия тест.png")).equals(binary)).toBe(
      true,
    );

    // Second PUT without force -> 409; with force=1 -> 200
    const dup = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/копия тест.png")}&force=0`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${pass}`,
          "content-type": "application/octet-stream",
        },
        body: Buffer.from("v2"),
      },
    );
    expect(dup.status).toBe(409);

    const forced = await fetch(
      `http://127.0.0.1:${port}${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/копия тест.png")}&force=1`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${pass}`,
          "content-type": "application/octet-stream",
        },
        body: Buffer.alloc(0),
      },
    );
    expect(forced.status).toBe(200);
    expect(readFileSync(path.join(fakeHome, "projects", "копия тест.png")).length).toBe(0);

    // Declared Content-Length over MAX_FILE_BYTES -> 413 without reading body
    const overLimit = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: `${BOT_HANDS_FILE_PATH}?path=${encodeURIComponent("~/projects/too-big.bin")}`,
          method: "PUT",
          headers: {
            host: `127.0.0.1:${port}`,
            connection: "close",
            authorization: `Bearer ${pass}`,
            "content-type": "application/octet-stream",
            "content-length": String(MAX_FILE_BYTES + 1),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", () => undefined);
      req.end();
      setTimeout(() => reject(new Error("timeout")), 3_000).unref();
    });
    expect(overLimit).toBe(413);
  });
});
