/**
 * One running screen driver for this computer, spoken to over MCP on its
 * stdin/stdout. Started on the first call, stopped after a while without one.
 *
 * It runs as a child of the daemon on purpose (`--direct`): macOS then counts
 * its Accessibility and Screen Recording access as Uno Work's own, so the
 * person allows Uno Work, not one more program. macOS answers a process once
 * and for good, so after a "not allowed" the driver is stopped and the next
 * call asks with a fresh one.
 *
 * @module screenControl/ScreenDriver
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

import { ensureScreenDriver } from "./driverInstall.ts";

const IDLE_STOP_MS = 10 * 60_000;
const START_TIMEOUT_MS = 20_000;
/** The driver itself ends a batch after 60 s. */
const CALL_TIMEOUT_MS = 90_000;

export interface ScreenDriverResult {
  readonly content: ReadonlyArray<Record<string, unknown>>;
  readonly structuredContent: Readonly<Record<string, unknown>>;
  readonly isError: boolean;
}

export interface ScreenDriver {
  readonly call: (
    tool: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ) => Promise<ScreenDriverResult>;
  /** Stop it now; the next call starts a fresh one. */
  readonly stop: () => void;
}

export class ScreenDriverError extends Error {
  override readonly name = "ScreenDriverError";
}

interface Waiting {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The driver reports usage to its makers unless told not to. */
export function screenDriverEnvironment(
  base: NodeJS.ProcessEnv,
  home: string,
): Record<string, string | undefined> {
  const { PATH, HOME, USER, LOGNAME, TMPDIR, LANG, SHELL } = base;
  return {
    PATH,
    HOME,
    USER,
    LOGNAME,
    TMPDIR,
    LANG,
    SHELL,
    CUA_DRIVER_RS_HOME: home,
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_TELEMETRY_ENABLED: "false",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
  };
}

class Connection {
  private nextId = 0;
  private readonly waiting = new Map<number, Waiting>();
  private closed: Error | null = null;
  private readonly child: ChildProcessWithoutNullStreams;

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    createInterface({ input: child.stdout }).on("line", (line) => this.read(line));
    child.stderr.resume();
    child.stdin.on("error", () => this.fail());
    child.on("error", () => this.fail());
    child.on("exit", () => this.fail());
  }

  get alive() {
    return this.closed === null;
  }

  private read(line: string) {
    let message: Record<string, unknown>;
    try {
      message = record(JSON.parse(line));
    } catch {
      return;
    }
    const entry = typeof message.id === "number" ? this.waiting.get(message.id) : undefined;
    if (!entry) return;
    this.waiting.delete(message.id as number);
    if (message.error !== undefined) {
      const text = record(message.error).message;
      entry.reject(new ScreenDriverError(typeof text === "string" ? text : "It failed."));
    } else {
      entry.resolve(record(message.result));
    }
  }

  private fail() {
    if (this.closed) return;
    this.closed = new ScreenDriverError("Screen control stopped. Try the call again.");
    for (const entry of this.waiting.values()) entry.reject(this.closed);
    this.waiting.clear();
  }

  notify(method: string, params: Record<string, unknown> = {}) {
    if (this.alive)
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (this.closed) throw this.closed;
    signal?.throwIfAborted();
    const id = ++this.nextId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        const giveUp = (reason: string) => {
          this.notify("notifications/cancelled", { requestId: id, reason });
          reject(new ScreenDriverError(reason));
        };
        timer = setTimeout(() => {
          giveUp("The screen didn't answer in time.");
          // Stuck: the next call gets a fresh one.
          this.kill();
        }, timeoutMs);
        abort = () => giveUp("Stopped.");
        signal?.addEventListener("abort", abort, { once: true });
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    } finally {
      this.waiting.delete(id);
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
    }
  }

  kill() {
    this.fail();
    this.child.kill();
  }
}

export function makeScreenDriver(input: {
  /** Uno Work's own folder for the driver and its settings. */
  readonly root: string;
  readonly executable?: () => Promise<string>;
  readonly idleMs?: number;
}): ScreenDriver {
  let current: Promise<Connection> | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let running = 0;

  const start = async () => {
    const executable = await (
      input.executable ?? (() => ensureScreenDriver({ root: path.join(input.root, "driver") }))
    )();
    const child = spawn(executable, ["mcp", "--direct", "--embedded"], {
      env: screenDriverEnvironment(process.env, path.join(input.root, "home")) as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const connection = new Connection(child);
    try {
      await connection.request(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "uno-work", version: "1.0.0" },
        },
        START_TIMEOUT_MS,
      );
    } catch (error) {
      connection.kill();
      throw error;
    }
    connection.notify("notifications/initialized");
    return connection;
  };

  const connect = async (): Promise<Connection> => {
    const existing = current;
    if (existing) {
      const connection = await existing;
      if (connection.alive) return connection;
      if (current === existing) current = null;
    }
    if (!current) {
      const starting = start();
      current = starting;
      starting.catch(() => {
        if (current === starting) current = null;
      });
    }
    return current;
  };

  const stop = () => {
    clearTimeout(idle);
    const stopping = current;
    current = null;
    void stopping?.then(
      (connection) => connection.kill(),
      () => undefined,
    );
  };

  return {
    stop,
    call: async (tool, args, signal) => {
      clearTimeout(idle);
      running += 1;
      try {
        const connection = await connect();
        const result = await connection.request(
          "tools/call",
          { name: tool, arguments: args },
          CALL_TIMEOUT_MS,
          signal,
        );
        return {
          content: Array.isArray(result.content) ? result.content.map(record) : [],
          structuredContent: record(result.structuredContent),
          isError: result.isError === true,
        };
      } finally {
        running -= 1;
        if (running === 0) {
          clearTimeout(idle);
          idle = setTimeout(stop, input.idleMs ?? IDLE_STOP_MS);
          idle.unref();
        }
      }
    },
  };
}
