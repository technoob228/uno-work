import { fork, type ChildProcess } from "node:child_process";
import * as FS from "node:fs";
import * as Http from "node:http";
import * as Net from "node:net";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";

import { isDesktopSocketsOpenMessage } from "@t3tools/shared/desktopSockets";
import { afterEach, describe, expect, it } from "vitest";

import {
  createFrontDoor,
  type FrontDoor,
  MAX_WAITING_FROM_WINDOW,
  parseRequestHead,
} from "./frontDoor.ts";

const fixture = fileURLToPath(new URL("./fixtures/handedServer.mjs", import.meta.url));
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function bundle(): string {
  const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-front-door-"));
  cleanups.push(() => FS.rmSync(dir, { recursive: true, force: true }));
  FS.mkdirSync(Path.join(dir, "assets2"));
  FS.writeFileSync(Path.join(dir, "index.html"), "<title>app</title>");
  FS.writeFileSync(Path.join(dir, "assets2/index-abc12345.js"), "console.log(1)");
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = Net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as Net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function openDoor(
  options: { headTimeoutMs?: number } = {},
): Promise<{ door: FrontDoor; port: number; url: string }> {
  const dir = bundle();
  const door = createFrontDoor({ bundleDir: () => dir, ...options });
  const port = await freePort();
  await door.listen(port, "127.0.0.1");
  cleanups.push(() => door.close());
  return { door, port, url: `http://127.0.0.1:${port}` };
}

async function startServer(port: number): Promise<ChildProcess> {
  const child = fork(fixture, [String(port)], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
  cleanups.push(() => child.kill("SIGKILL"));
  await new Promise<void>((resolve, reject) => {
    child.once("exit", () => reject(new Error("the test server exited")));
    child.on("message", (message) => {
      if (isDesktopSocketsOpenMessage(message)) resolve();
    });
  });
  return child;
}

const died = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });

const facts = async (url: string, init?: RequestInit) =>
  (await (await fetch(url, init)).json()) as Record<string, unknown>;

function firstFrame(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.addEventListener("message", (event) => {
      resolve(String(event.data));
      socket.close();
    });
    socket.addEventListener("error", () => reject(new Error("refused")));
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A connection that sends nothing by itself → everything that came back on it. */
async function connect(port: number) {
  const socket = Net.connect(port, "127.0.0.1");
  cleanups.push(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  let received = "";
  socket.on("data", (chunk) => (received += String(chunk)));
  socket.on("error", () => {});
  const closed = new Promise<string>((resolve) => socket.once("close", () => resolve(received)));
  return { socket, closed };
}

describe("front door", () => {
  it("shows the app before there is a server", async () => {
    const { url } = await openDoor();
    const page = await fetch(`${url}/settings/ai`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<title>app</title>");
    const script = await fetch(`${url}/assets2/index-abc12345.js`);
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${url}/assets2/gone-abc12345.js`)).status).toBe(404);
  });

  it("never runs a POST late: it is told to come back at once", async () => {
    const { door, port, url } = await openDoor();
    const answer = await fetch(`${url}/api/run`, { method: "POST", body: "x".repeat(300_000) });
    expect(answer.status).toBe(503);
    expect(answer.headers.get("retry-after")).toBe("1");
    door.openTo(await startServer(port));
    expect(await facts(`${url}/api/run`, { method: "POST", body: "again" })).toMatchObject({
      method: "POST",
      bytes: 5,
    });
  });

  it("lets a few reads wait, keeps the door free for the app's files, and hands the reads over", async () => {
    const { door, port, url } = await openDoor();
    const answers = Array.from({ length: MAX_WAITING_FROM_WINDOW + 2 }, () =>
      fetch(`${url}/api/state`, { headers: { cookie: "t3_session=mine" } }),
    );
    const refused = await Promise.race(answers);
    expect(refused.status).toBe(503);
    expect((await fetch(url)).status).toBe(200);
    const server = await startServer(port);
    door.openTo(server);
    const settled = await Promise.all(answers);
    const served = settled.filter((answer) => answer.status === 200);
    expect(served).toHaveLength(MAX_WAITING_FROM_WINDOW);
    expect(await served[0]!.json()).toMatchObject({
      pid: server.pid,
      cookie: "t3_session=mine",
      peer: "127.0.0.1",
    });
  });

  it("what a hung server never took goes to the next one, or gets an honest answer", async () => {
    const { door, port, url } = await openDoor();
    const hung = await startServer(port);
    door.openTo(hung);
    expect(await facts(`${url}/api/state`)).toMatchObject({ pid: hung.pid });
    hung.kill("SIGSTOP");
    const asked = Array.from({ length: MAX_WAITING_FROM_WINDOW }, () => facts(`${url}/api/state`));
    const posted = fetch(`${url}/api/run`, { method: "POST", body: "x".repeat(100_000) });
    await pause(200);
    await died(hung);
    door.hold();
    expect((await posted).status).toBe(503);
    const next = await startServer(port);
    door.openTo(next);
    for (const answer of await Promise.all(asked)) expect(answer).toMatchObject({ pid: next.pid });

    next.kill("SIGSTOP");
    const late = fetch(`${url}/api/state`);
    await pause(200);
    await died(next);
    door.refuse("It stopped.");
    expect((await late).status).toBe(503);
  });

  it("a request on a connection from before the server loses nothing on the way", async () => {
    const { door, port } = await openDoor();
    const early = await connect(port);
    await pause(100);
    door.openTo(await startServer(port));
    const body = "x".repeat(400_000);
    early.socket.write(
      `POST /api/run HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
    );
    expect(await early.closed).toContain(`"bytes":${body.length}`);
  });

  it("a caller that never finishes asking is let go, however slowly it goes on", async () => {
    const { port } = await openDoor({ headTimeoutMs: 400 });
    const slow = await connect(port);
    const drip = setInterval(() => slow.socket.write("G"), 100);
    const outcome = await Promise.race([slow.closed, pause(2_000).then(() => "still there")]);
    clearInterval(drip);
    expect(outcome).toBe("");
  });

  it("drops a waiting read whose caller gave up", async () => {
    const { door, port, url } = await openDoor();
    await expect(fetch(`${url}/api/state`, { signal: AbortSignal.timeout(150) })).rejects.toThrow();
    // The place in the queue is free again: all the allowed reads still fit.
    const answers = Array.from({ length: MAX_WAITING_FROM_WINDOW }, () =>
      fetch(`${url}/api/state`),
    );
    door.openTo(await startServer(port));
    expect((await Promise.all(answers)).map((answer) => answer.status)).toEqual(
      answers.map(() => 200),
    );
  });

  it("gives the running server everything: uploads, downloads, streams, WebSocket", async () => {
    const { door, port, url } = await openDoor();
    const server = await startServer(port);
    door.openTo(server);
    expect(await facts(`${url}/api/up`, { method: "POST", body: "x".repeat(5_000_000) })).toEqual(
      expect.objectContaining({ bytes: 5_000_000, pid: server.pid }),
    );
    expect((await (await fetch(`${url}/api/big`)).arrayBuffer()).byteLength).toBe(20_000_000);
    expect(await (await fetch(`${url}/api/slow`)).text()).toBe("first,last");
    expect(await firstFrame(port)).toBe(`hello from ${server.pid}`);
    const many = await Promise.all(Array.from({ length: 200 }, () => facts(`${url}/api/state`)));
    expect(many.every((entry) => entry.pid === server.pid)).toBe(true);
  });

  it("keeps the port and the window's pages while the server is dead, then uses the next one", async () => {
    const { door, port, url } = await openDoor();
    const first = await startServer(port);
    door.openTo(first);
    expect(await facts(`${url}/api/state`)).toMatchObject({ pid: first.pid });
    await died(first);
    door.hold();
    expect(await (await fetch(url)).text()).toBe("<title>app</title>");
    await expect(firstFrame(port)).rejects.toThrow("refused");
    // Nobody else can take the address and pretend to be this computer.
    const stranger = Net.createServer();
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      stranger.once("error", resolve);
      stranger.listen(port, "127.0.0.1");
    });
    expect(error.code).toBe("EADDRINUSE");
    const second = await startServer(port);
    door.openTo(second);
    expect(await facts(`${url}/api/state`)).toMatchObject({ pid: second.pid });
    expect(await firstFrame(port)).toBe(`hello from ${second.pid}`);
  });

  it("serves the page even before anyone noticed that the server died", async () => {
    const { door, port, url } = await openDoor();
    const server = await startServer(port);
    door.openTo(server);
    await died(server);
    expect((await fetch(url)).status).toBe(200);
  });

  it("says why when the server is not coming back", async () => {
    const { door, url } = await openDoor();
    const early = fetch(`${url}/api/state`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    door.refuse("It stopped four times in a row.");
    for (const answer of [await early, await fetch(`${url}/api/state`)]) {
      expect(answer.status).toBe(503);
      expect(await answer.json()).toEqual({
        starting: false,
        error: "It stopped four times in a row.",
      });
    }
    expect((await fetch(url)).status).toBe(200);
  });

  it("lets a stopping server finish the answer it has begun", async () => {
    const { door, port, url } = await openDoor();
    const server = await startServer(port);
    door.openTo(server);
    const exited = new Promise((resolve) => server.once("exit", resolve));
    const text = await new Promise<string>((resolve, reject) => {
      Http.get(`${url}/api/slow`, { agent: false }, (response) => {
        let body = "";
        response.on("data", (chunk) => {
          if (body === "") server.kill("SIGTERM");
          body += String(chunk);
        });
        response.on("end", () => resolve(body));
        response.on("error", reject);
      });
    });
    expect(text).toBe("first,last");
    expect(await exited).toBe(0);
  });

  it("lets the port go at once when it is closed, even with connections in use", async () => {
    const { door, port, url } = await openDoor();
    door.openTo(await startServer(port));
    await facts(`${url}/api/state`);
    await door.close();
    const next = Net.createServer();
    await new Promise<void>((resolve, reject) => {
      next.once("error", reject);
      next.listen(port, "127.0.0.1", resolve);
    });
    next.close();
  });

  it("drops a caller that does not speak HTTP", async () => {
    const { port } = await openDoor();
    const socket = Net.connect(port, "127.0.0.1");
    socket.write("hello\r\n\r\n");
    await new Promise((resolve) => socket.once("close", resolve));
  });
});

describe("parseRequestHead", () => {
  it("reads the line and the headers", () => {
    const head = parseRequestHead(
      Buffer.from("GET /a?b=1 HTTP/1.1\r\nHost: x\r\nSec-Fetch-Dest: document\r\n\r\n"),
    );
    expect(head).toMatchObject({ method: "GET", target: "/a?b=1" });
    expect(head?.headers.get("sec-fetch-dest")).toBe("document");
  });

  it("refuses a full address, so the port can't be used as an open proxy", () => {
    expect(parseRequestHead(Buffer.from("GET http://other/ HTTP/1.1\r\n\r\n"))).toBeNull();
    expect(parseRequestHead(Buffer.from("CONNECT other:443 HTTP/1.1\r\n\r\n"))).toBeNull();
  });
});
