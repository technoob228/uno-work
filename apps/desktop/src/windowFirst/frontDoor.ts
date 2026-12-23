/**
 * The one door to this computer's Uno Work: the shell listens on the port for
 * as long as the app runs ("window first").
 *
 * - The server is up → every new connection goes to it whole, unread: the
 *   browser's own rules (sign-in cookie, CORS, WebSocket) work as if the server
 *   held the port. The shell is not a proxy.
 * - The server is starting, restarting or down → the window's own pages come
 *   from the interface bundle, so the window opens and reloads at any moment.
 *   Requests only the server can answer are told to come back (503); a few GETs
 *   may wait, for a page that does not know how to.
 *
 * The shell never makes a request to the server on a page's behalf. An earlier
 * draft did, through `protocol.handle` + `net.fetch`: the server then saw the
 * owner's cookie on requests from sandboxed frames (tested on Electron 41).
 */
import type { ChildProcess } from "node:child_process";
import * as Net from "node:net";

import type { DesktopSocketMessage } from "@t3tools/shared/desktopSockets";

import { answerPageRequest } from "./pageFiles.ts";

/**
 * Chromium opens at most six connections to one address. Requests that wait
 * must leave room for the page's own files, or the window would wait too.
 */
export const MAX_WAITING_FROM_WINDOW = 3;
const MAX_WAITING_FROM_OTHERS = 32;
const MAX_HEAD_BYTES = 64 * 1024;
const HEAD_TIMEOUT_MS = 10_000;

export interface FrontDoorOptions {
  /** The interface the window is running right now; null when there is none. */
  readonly bundleDir: () => string | null;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
}

interface Waiting {
  readonly socket: Net.Socket;
  readonly head: Buffer;
  readonly fromWindow: boolean;
  readonly release: () => void;
}

type ServerChannel = Pick<ChildProcess, "send" | "connected">;

export interface FrontDoor {
  listen(port: number, host: string): Promise<void>;
  /** The server answers: it gets every connection from here on, waiting ones first. */
  openTo(server: ServerChannel): void;
  /** The server is away but expected back. */
  hold(): void;
  /** The server is not coming back by itself: nothing waits, `reason` is the answer. */
  refuse(reason: string): void;
  /** Lets the port go. */
  close(): Promise<void>;
}

interface RequestHead {
  readonly method: string;
  readonly target: string;
  readonly headers: ReadonlyMap<string, string>;
}

export function parseRequestHead(head: Buffer): RequestHead | null {
  const [requestLine, ...lines] = head.toString("latin1").split("\r\n");
  const match = /^([A-Z]+) (\/\S*) HTTP\/1\.[01]$/.exec(requestLine ?? "");
  if (!match) return null;
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) break;
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return { method: match[1]!, target: match[2]!, headers };
}

function isLoopback(address: string | undefined): boolean {
  return (
    address === "::1" ||
    address?.startsWith("127.") === true ||
    address?.startsWith("::ffff:127.") === true
  );
}

function writeAnswer(
  socket: Net.Socket,
  status: string,
  headers: Readonly<Record<string, string>>,
  body: Buffer,
  headOnly = false,
): void {
  const lines = Object.entries({
    ...headers,
    "Content-Length": String(body.length),
    // One request per connection: the next one must be able to reach the server.
    Connection: "close",
  }).map(([name, value]) => `${name}: ${value}\r\n`);
  const head = Buffer.from(`HTTP/1.1 ${status}\r\n${lines.join("")}\r\n`, "latin1");
  socket.end(headOnly ? head : Buffer.concat([head, body]));
  // Drain what is still coming (a refused upload), or the close would reset the
  // connection and the caller would never read this answer.
  socket.setTimeout(HEAD_TIMEOUT_MS, () => socket.destroy());
  socket.resume();
}

function writeAway(socket: Net.Socket, reason: string | null): void {
  writeAnswer(
    socket,
    "503 Service Unavailable",
    {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Retry-After": "1",
      "x-uno-work-starting": reason === null ? "1" : "0",
    },
    Buffer.from(
      JSON.stringify(
        reason === null ? { starting: true, phase: "server" } : { starting: false, error: reason },
      ),
    ),
  );
}

export function createFrontDoor(options: FrontDoorOptions): FrontDoor {
  let server: ServerChannel | null = null;
  let refusal: string | null = null;
  const waiting = new Set<Waiting>();
  const unanswered = new Set<Net.Socket>();

  const handOver = (socket: Net.Socket, head: Buffer | null): boolean => {
    if (!server?.connected) return false;
    const message: DesktopSocketMessage = {
      type: "uno-work:socket",
      ...(head ? { head: head.toString("base64") } : {}),
    };
    try {
      server.send(message, socket, {}, (error) => {
        if (error) socket.destroy();
      });
      return true;
    } catch (error) {
      options.log?.("[front-door] hand-over failed", { error: String(error) });
      return false;
    }
  };

  const answerHere = async (socket: Net.Socket, bytes: Buffer): Promise<void> => {
    const request = parseRequestHead(bytes);
    if (!request) {
      socket.destroy();
      return;
    }
    const fromWindow = isLoopback(socket.remoteAddress);
    const bundleDir = fromWindow ? options.bundleDir() : null;
    const page =
      bundleDir && !request.headers.has("upgrade")
        ? await answerPageRequest(bundleDir, {
            method: request.method,
            target: request.target,
            destination: request.headers.get("sec-fetch-dest"),
          })
        : null;
    if (socket.destroyed) return;
    if (page) {
      writeAnswer(
        socket,
        page.status === 200 ? "200 OK" : "404 Not Found",
        page.headers,
        page.body,
        request.method === "HEAD",
      );
      return;
    }
    // The server came up while the file was being looked for.
    if (server && handOver(socket, bytes)) return;
    const sameSide = [...waiting].filter((entry) => entry.fromWindow === fromWindow).length;
    const mayWait =
      refusal === null &&
      // Never a POST: it would run late, for a person who has moved on.
      request.method === "GET" &&
      !request.headers.has("upgrade") &&
      sameSide < (fromWindow ? MAX_WAITING_FROM_WINDOW : MAX_WAITING_FROM_OTHERS);
    if (!mayWait) {
      writeAway(socket, refusal);
      return;
    }
    const forget = () => void waiting.delete(entry);
    const entry: Waiting = {
      socket,
      head: bytes,
      fromWindow,
      release: () => {
        forget();
        socket.off("close", forget);
      },
    };
    waiting.add(entry);
    socket.once("close", forget);
    // Keeps reading, so a caller that gives up is noticed and dropped.
    socket.resume();
  };

  const readHead = (socket: Net.Socket) => {
    unanswered.add(socket);
    let bytes = Buffer.alloc(0);
    const done = () => {
      unanswered.delete(socket);
      socket.setTimeout(0);
      socket.off("data", onData);
      socket.off("close", done);
    };
    const onData = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.includes("\r\n\r\n")) {
        socket.pause();
        done();
        void answerHere(socket, bytes).catch(() => socket.destroy());
      } else if (bytes.length > MAX_HEAD_BYTES) {
        socket.destroy();
      }
    };
    socket.on("data", onData);
    socket.once("close", done);
    socket.setTimeout(HEAD_TIMEOUT_MS, () => socket.destroy());
    socket.resume();
  };

  const listener = Net.createServer({ pauseOnConnect: true, allowHalfOpen: true }, (socket) => {
    if (handOver(socket, null)) return;
    socket.on("error", () => socket.destroy());
    // The caller hung up before asking anything, or has nothing more to say.
    socket.once("end", () => {
      if (unanswered.has(socket)) socket.destroy();
      else for (const entry of waiting) if (entry.socket === socket) socket.destroy();
    });
    readHead(socket);
  });

  const releaseWaiting = (act: (entry: Waiting) => void) => {
    for (const entry of waiting) {
      entry.release();
      act(entry);
    }
  };

  return {
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        listener.once("error", reject);
        listener.listen({ port, host }, () => {
          listener.off("error", reject);
          listener.on("error", (error) => {
            options.log?.("[front-door] listener error", { error: String(error) });
          });
          resolve();
        });
      }),
    openTo: (next) => {
      server = next;
      refusal = null;
      releaseWaiting(({ socket, head }) => {
        socket.pause();
        if (!handOver(socket, head)) writeAway(socket, null);
      });
    },
    hold: () => {
      server = null;
      refusal = null;
    },
    refuse: (reason) => {
      server = null;
      refusal = reason;
      releaseWaiting(({ socket }) => writeAway(socket, reason));
    },
    close: () =>
      new Promise((resolve) => {
        server = null;
        releaseWaiting(({ socket }) => socket.destroy());
        for (const socket of unanswered) socket.destroy();
        // The port is free as soon as this returns. The callback would wait for
        // connections the server is still using, which are not ours any more.
        listener.close();
        setImmediate(resolve);
      }),
  };
}
