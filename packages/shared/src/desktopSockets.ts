/**
 * How the desktop shell and its server share one port ("window first").
 *
 * The shell owns the port for as long as the app runs, so the window has an
 * address before the server is up and keeps it while the server restarts. Once
 * the server is up, the shell gives it every new connection whole (the same way
 * Node's own `cluster` does); the browser never sees the difference, and the
 * shell never reads or rewrites a request to the server.
 */

/** Shell → server: here is a connection. The socket travels with the message. */
export interface DesktopSocketMessage {
  readonly type: "uno-work:socket";
  readonly id: number;
  /** Bytes the shell had to read while the server was away, base64. */
  readonly head?: string;
}

/**
 * Server → shell: this connection is mine now. Until then the shell keeps it
 * too, so one that a hung or stopping server never took goes to the next server.
 */
export interface DesktopSocketTakenMessage {
  readonly type: "uno-work:socket-taken";
  readonly id: number;
}

/** Server → shell: I take connections from you instead of the port. */
export interface DesktopSocketsOpenMessage {
  readonly type: "uno-work:sockets-open";
}

const typeOf = (message: unknown): unknown =>
  typeof message === "object" && message !== null ? (message as { type?: unknown }).type : null;

export function isDesktopSocketMessage(message: unknown): message is DesktopSocketMessage {
  return typeOf(message) === "uno-work:socket";
}

export function isDesktopSocketTakenMessage(
  message: unknown,
): message is DesktopSocketTakenMessage {
  return typeOf(message) === "uno-work:socket-taken";
}

export function isDesktopSocketsOpenMessage(
  message: unknown,
): message is DesktopSocketsOpenMessage {
  return typeOf(message) === "uno-work:sockets-open";
}
