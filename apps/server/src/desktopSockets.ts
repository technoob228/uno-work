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
    // The browser may have hung up while the message was on its way.
    const socket = handle as Net.Socket | undefined;
    if (!socket) return;
    if (!open) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      settleClose();
    });
    // http.Server's own sockets are half-open; keep a handed one the same.
    socket.allowHalfOpen = true;
    if (message.head) socket.unshift(Buffer.from(message.head, "base64"));
    server.emit("connection", socket);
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
      // Keep listening: a connection may be on its way, and one that nobody
      // takes would hang in the browser. But don't stay alive for it.
      channel.channel?.unref();
      // Idle keep-alive connections end here; running ones end by themselves.
      closeServer();
    }
    if (done) whenDrained.push(() => done());
    settleClose();
    return server;
  };
}
