import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import * as Http from "node:http";
import * as Net from "node:net";

import { describe, expect, it, vi } from "vitest";

import {
  guardUpgradeSockets,
  installNetworkErrorGuard,
  networkErrorCode,
} from "./networkErrorGuard.ts";

const errno = (code: string, syscall?: string, message = `${syscall ?? "socket"} ${code}`) =>
  Object.assign(new Error(message), { code, ...(syscall ? { syscall } : {}) });

describe("networkErrorCode", () => {
  it.each([
    ["ECONNRESET", "read"],
    ["EPIPE", "write"],
    ["ETIMEDOUT", "connect"],
    ["ECONNREFUSED", "connect"],
    ["ENOTFOUND", "getaddrinfo"],
    ["EAI_AGAIN", "getaddrinfo"],
    ["ENOTFOUND", "queryA"],
    ["ECONNRESET", undefined], // Node's "socket hang up"
  ])("%s on %s is network", (code, syscall) => {
    expect(networkErrorCode(errno(code, syscall))).toBe(code);
  });

  it("does not take bugs or other system errors for network", () => {
    expect(networkErrorCode(new TypeError("Cannot read properties of null"))).toBeNull();
    expect(networkErrorCode(errno("ENOENT", "open"))).toBeNull();
    expect(networkErrorCode(errno("ETIMEDOUT", "spawnSync /bin/sh"))).toBeNull();
    expect(networkErrorCode({ code: "ECONNRESET" })).toBeNull();
    expect(networkErrorCode("ECONNRESET")).toBeNull();
  });

  it("looks one level into the cause only when asked (fetch failures)", () => {
    const fetchFailed = new TypeError("fetch failed", { cause: errno("ECONNRESET", "read") });
    expect(networkErrorCode(fetchFailed)).toBeNull();
    expect(networkErrorCode(fetchFailed, { withCause: true })).toBe("ECONNRESET");
    const bug = new TypeError("fetch failed", { cause: new RangeError("bad") });
    expect(networkErrorCode(bug, { withCause: true })).toBeNull();
  });
});

describe("installNetworkErrorGuard", () => {
  it("logs network errors and keeps going; rethrows everything else", () => {
    const target = new EventEmitter();
    const log = vi.fn();
    const uninstall = installNetworkErrorGuard({
      process: target as unknown as NodeJS.Process,
      log,
    });

    target.emit("uncaughtException", errno("ECONNRESET", "read", "read ECONNRESET"));
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]![0]).toContain("ECONNRESET on read: read ECONNRESET");

    target.emit(
      "unhandledRejection",
      new TypeError("fetch failed", { cause: errno("EAI_AGAIN", "getaddrinfo") }),
    );
    expect(log).toHaveBeenCalledTimes(2);

    const bug = new TypeError("Cannot read properties of undefined");
    expect(() => target.emit("uncaughtException", bug)).toThrow(bug);
    const rejected = new Error("boom");
    expect(() => target.emit("unhandledRejection", rejected)).toThrow(rejected);

    uninstall();
    expect(target.listenerCount("uncaughtException")).toBe(0);
    expect(target.listenerCount("unhandledRejection")).toBe(0);
  });

  // A real process: the same unhandled socket reset that killed the daemon on
  // 21.12 is survived; a real bug still ends the process.
  const runChild = (scenario: "reset" | "bug") => {
    const guardUrl = new URL("./networkErrorGuard.ts", import.meta.url);
    const script = `
      import * as Http from "node:http";
      import * as Net from "node:net";
      import { installNetworkErrorGuard } from ${JSON.stringify(guardUrl.href)};
      installNetworkErrorGuard();
      if (process.argv[1] === "bug") setTimeout(() => { null.boom(); }, 10);
      else {
        // Like the daemon before the fix: an upgrade socket without an 'error' listener.
        const server = Http.createServer();
        server.on("upgrade", () => {});
        server.listen(0, "127.0.0.1", () => {
          const client = Net.connect(server.address().port, "127.0.0.1", () => {
            client.write("GET /ws HTTP/1.1\\r\\nHost: x\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n");
            setTimeout(() => client.resetAndDestroy(), 100);
            setTimeout(() => { console.log("still alive"); process.exit(0); }, 400);
          });
        });
      }
    `;
    return spawnSync(process.execPath, ["--input-type=module", "-e", script, scenario], {
      encoding: "utf8",
      timeout: 15_000,
    });
  };

  it("a socket reset with nobody listening does not end the process", () => {
    const result = runChild("reset");
    expect(result.stderr).toContain("[network-guard]");
    expect(result.stderr).toContain("ECONNRESET");
    expect(result.stdout).toContain("still alive");
    expect(result.status).toBe(0);
  });

  it("a programming error still crashes", () => {
    const result = runChild("bug");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("TypeError");
    expect(result.stderr).not.toContain("[network-guard]");
  });
});

describe("guardUpgradeSockets", () => {
  const upgradeThenReset = async (
    onUpgrade: (socket: Net.Socket) => void,
  ): Promise<{ readonly closed: boolean; readonly listeners: number }> => {
    const server = Http.createServer();
    guardUpgradeSockets(server);
    let serverSocket: Net.Socket | undefined;
    const closed = new Promise<boolean>((resolve) => {
      server.on("upgrade", (_request: Http.IncomingMessage, socket: Net.Socket) => {
        serverSocket = socket;
        socket.once("close", () => resolve(true));
        onUpgrade(socket);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as Net.AddressInfo;
    const client = Net.connect(port, "127.0.0.1");
    client.on("error", () => undefined);
    client.write(
      "GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    // The reset lands while the app still "checks the sign-in" (no listener of its own).
    await vi.waitFor(() => expect(serverSocket).toBeDefined());
    const listeners = serverSocket!.listenerCount("error");
    client.resetAndDestroy();
    const result = await closed;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return { closed: result, listeners };
  };

  // Without the guard each of these throws "read ECONNRESET" out of the event
  // loop, and Vitest fails the run with an unhandled error.
  it("a reset before the app takes the socket only closes it", async () => {
    const result = await upgradeThenReset(() => undefined);
    expect(result.listeners).toBe(1);
    expect(result.closed).toBe(true);
  });

  it("a reset after a plain answer on the upgrade socket (401) only closes it", async () => {
    const result = await upgradeThenReset((socket) => {
      socket.write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      socket.end();
    });
    expect(result.closed).toBe(true);
  });
});
