/**
 * The desktop shell owns the port; this server takes the connections it was
 * handed instead of binding the port itself ("window first", the protocol is in
 * `@t3tools/shared/desktopSockets`).
 *
 * Everything above — the router, WebSockets, sign-in, the peer's address — sees
 * an ordinary connection: it is the same socket the shell accepted, not a proxy.
 */
import type * as Http from "node:http";
import type * as Net from "node:net";

import {
  type DesktopSocketsOpenMessage,
  type DesktopSocketTakenMessage,
  isDesktopSocketMessage,
} from "@t3tools/shared/desktopSockets";

type Channel = Pick<NodeJS.Process, "on" | "send" | "channel">;

/**
 * Makes `listen()` of this server start taking handed connections, and
 * `close()` stop it. Without a channel to the shell the server is left as it
 * was: it binds the port, as ever.
 */
export function takeSocketsFromDesktop(
  server: Http.Server,
  address: { readonly host: string | undefined; readonly port: number },
  channel: Channel = process,
): void {
  if (typeof channel.send !== "function") return;

  let open = false;
  const sockets = new Set<Net.Socket>();
  let whenDrained: Array<() => void> = [];
  const settleClose = () => {
    if (open || sockets.size > 0) return;
    const waiting = whenDrained;
    whenDrained = [];
    for (const done of waiting) done();
  };

  const onMessage = (message: unknown, handle?: unknown) => {
    if (!isDesktopSocketMessage(message)) return;
    const socket = handle as Net.Socket | undefined;
    if (!open) {
      // Not taken: the shell still has it and gives it to the next server.
      socket?.destroy();
      return;
    }
    const taken: DesktopSocketTakenMessage = { type: "uno-work:socket-taken", id: message.id };
    channel.send?.(taken);
    // The browser may have hung up while the message was on its way.
    if (!socket) return;
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      settleClose();
    });
    // http.Server's own sockets are half-open; keep a handed one the same.
    socket.allowHalfOpen = true;
    server.emit("connection", socket);
    // Not `unshift`: put back into the stream, these bytes could come after the
    // ones that are read from the network next (a long upload then breaks).
    if (message.head) socket.emit("data", Buffer.from(message.head, "base64"));
  };

  const closeServer = server.close.bind(server);
  Object.defineProperty(server, "listening", { configurable: true, get: () => open });
  server.address = () => ({
    address: address.host ?? "0.0.0.0",
    family: "IPv4",
    port: address.port,
  });
  server.listen = ((...args: ReadonlyArray<unknown>) => {
    const onListening = args.find((arg) => typeof arg === "function") as (() => void) | undefined;
    if (onListening) server.once("listening", onListening);
    open = true;
    channel.on("message", onMessage);
    queueMicrotask(() => {
      server.emit("listening");
      const opened: DesktopSocketsOpenMessage = { type: "uno-work:sockets-open" };
      channel.send?.(opened);
    });
    return server;
  }) as Http.Server["listen"];
  server.close = (done?: (error?: Error) => void) => {
    if (open) {
      open = false;
      // Keep listening: a connection may be on its way, and this process would
      // hold on to it. But don't stay alive for that.
      channel.channel?.unref();
      // Idle keep-alive connections end here; running ones end by themselves.
      closeServer();
    }
    if (done) whenDrained.push(() => done());
    settleClose();
    return server;
  };
}
