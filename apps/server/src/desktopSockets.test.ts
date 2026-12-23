import { EventEmitter, once } from "node:events";
import * as Http from "node:http";

import { describe, expect, it, vi } from "vitest";

import { takeSocketsFromDesktop } from "./desktopSockets.ts";

/**
 * The switch itself. That a handed connection works like any other — uploads,
 * downloads, WebSocket, a stopping server — is tested with this same code in a
 * real second process: apps/desktop/src/windowFirst/frontDoor.test.ts.
 */
type Channel = Pick<NodeJS.Process, "on" | "send" | "channel">;

function setup() {
  const channel = Object.assign(new EventEmitter(), {
    send: vi.fn(() => true),
    channel: { unref: vi.fn() },
  });
  const server = Http.createServer();
  const connections = vi.fn();
  server.removeAllListeners("connection");
  server.on("connection", connections);
  takeSocketsFromDesktop(server, { host: "127.0.0.1", port: 3773 }, channel as unknown as Channel);
  const hand = (head?: string) => {
    const socket = Object.assign(new EventEmitter(), {
      allowHalfOpen: false,
      destroy: vi.fn(),
    });
    channel.emit("message", { type: "uno-work:socket", id: 7, ...(head ? { head } : {}) }, socket);
    return socket;
  };
  return { channel, server, connections, hand };
}

describe("a server that takes its connections from the desktop shell", () => {
  it("tells the shell once it listens, and never binds the port itself", async () => {
    const { channel, server } = setup();
    const bind = vi.spyOn(Http.Server.prototype, "listen");
    expect(server.listening).toBe(false);
    server.listen(3773, "127.0.0.1");
    await once(server, "listening");
    expect(server.listening).toBe(true);
    expect(server.address()).toMatchObject({ address: "127.0.0.1", port: 3773 });
    expect(channel.send).toHaveBeenCalledWith({ type: "uno-work:sockets-open" });
    expect(bind).not.toHaveBeenCalled();
    bind.mockRestore();
  });

  it("gives the server what the shell had to read, before anything else on the connection", () => {
    const { server, connections, hand } = setup();
    const read = vi.fn();
    connections.mockImplementation((socket: EventEmitter) => socket.on("data", read));
    server.listen();
    hand(Buffer.from("GET / HTTP/1.1\r\n").toString("base64"));
    expect(read.mock.calls).toEqual([[Buffer.from("GET / HTTP/1.1\r\n")]]);
  });

  it("says what it took; a connection that comes while it closes is not taken", () => {
    const { channel, server, connections, hand } = setup();
    const taken = { type: "uno-work:socket-taken", id: 7 };
    server.listen();
    expect(hand().destroy).not.toHaveBeenCalled();
    expect(channel.send).toHaveBeenLastCalledWith(taken);
    server.close();
    channel.send.mockClear();
    expect(hand().destroy).toHaveBeenCalledTimes(1);
    expect(channel.send).not.toHaveBeenCalled();
    expect(connections).toHaveBeenCalledTimes(1);
    // Listening on must not keep a finished process alive.
    expect(channel.channel.unref).toHaveBeenCalled();
  });

  it("is closed only when the last connection has ended", () => {
    const { server, hand } = setup();
    const closed = vi.fn();
    server.listen();
    const [first, second] = [hand(), hand()];
    server.close(closed);
    first.emit("close");
    expect(closed).not.toHaveBeenCalled();
    second.emit("close");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("ignores other messages, and a connection whose browser has hung up", () => {
    const { channel, server, connections } = setup();
    server.listen();
    channel.emit("message", { type: "something else" }, new EventEmitter());
    channel.emit("message", { type: "uno-work:socket" }, undefined);
    channel.emit("message", null);
    expect(connections).not.toHaveBeenCalled();
  });

  it("without a channel to a shell the server is left as it was", () => {
    const server = Http.createServer();
    const before = { listen: server.listen, close: server.close, address: server.address };
    takeSocketsFromDesktop(server, { host: "127.0.0.1", port: 3773 }, {
      on: () => process,
    } as unknown as Channel);
    expect(server.listen).toBe(before.listen);
    expect(server.close).toBe(before.close);
    expect(server.address).toBe(before.address);
  });
});
