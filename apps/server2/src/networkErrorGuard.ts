/**
 * A dropped connection must not take Uno Work 2.0 down (21.12.2026).
 *
 * The Mac woke from sleep, a connection that had died while it slept reported
 * `read ECONNRESET` as an 'error' event on a socket nobody listened to, and
 * Node turned that into an uncaught exception: the whole daemon exited and the
 * desktop fell back to the classic server.
 *
 * - {@link guardUpgradeSockets}: the hole we know. Node hands a WebSocket
 *   upgrade's socket to the 'upgrade' listeners with its own error handler
 *   removed, and `@effect/platform-node` adds one only once the `ws` handshake
 *   starts — after the (async) sign-in check, and never for an upgrade answered
 *   with a plain status (401 for an old token, 503 while starting). A reset in
 *   that window (the desktop window, a phone on the LAN or the Uno cloud
 *   reconnecting after sleep) killed the process.
 * - {@link installNetworkErrorGuard}: the last resort for any other socket. A
 *   network-class error (the peer or the network went away) is logged and the
 *   daemon keeps running; anything else still crashes the process, so real
 *   bugs are not hidden.
 */
import type * as Http from "node:http";
import type { Duplex } from "node:stream";

/** The other side or the network went away; nothing in our code is wrong. */
const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
]);

/** Socket and name-lookup calls. `spawnSync … ETIMEDOUT` and the like are not network. */
const NETWORK_SYSCALLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "writev",
  "connect",
  "shutdown",
  "getaddrinfo",
  "getnameinfo",
]);

function ownNetworkCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const { code, syscall } = error as NodeJS.ErrnoException;
  if (typeof code !== "string" || !NETWORK_ERROR_CODES.has(code)) return null;
  // No syscall: Node's own "socket hang up" (ECONNRESET) and similar.
  if (syscall === undefined) return code;
  return NETWORK_SYSCALLS.has(syscall) || syscall.startsWith("query") ? code : null;
}

/**
 * The network code of `error`, or null when it is anything else (a bug).
 * `withCause`: also one level of `cause` — `fetch` rejects with
 * `TypeError("fetch failed", { cause: ECONNRESET })`.
 */
export function networkErrorCode(
  error: unknown,
  options: { readonly withCause?: boolean } = {},
): string | null {
  const own = ownNetworkCode(error);
  if (own !== null || !options.withCause || !(error instanceof Error)) return own;
  return ownNetworkCode(error.cause);
}

function describeNetworkError(error: Error, code: string): string {
  const { syscall } = error as NodeJS.ErrnoException;
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${code}${syscall ? ` on ${syscall}` : ""}: ${error.message}${cause}`;
}

type ProcessEvents = Pick<NodeJS.Process, "on" | "off">;

export interface NetworkErrorGuardOptions {
  /** The process to guard (tests pass a stand-in). */
  readonly process?: ProcessEvents;
  readonly log?: (message: string) => void;
}

/**
 * Keeps the daemon alive through network-class errors nobody handled; every
 * other uncaught exception or unhandled rejection still ends the process (it
 * is rethrown from the handler: Node prints it and exits, with code 7).
 * Returns the uninstaller.
 */
export function installNetworkErrorGuard(options: NetworkErrorGuardOptions = {}): () => void {
  const target = options.process ?? process;
  const log =
    options.log ??
    ((message: string) => {
      console.warn(message);
    });

  const onException = (error: unknown) => {
    const code = networkErrorCode(error);
    if (code === null) throw error;
    log(
      `[network-guard] a connection dropped with nobody listening; kept running — ${describeNetworkError(error as Error, code)}`,
    );
  };
  const onRejection = (reason: unknown) => {
    const code = networkErrorCode(reason, { withCause: true });
    // Not network: the crash Node gives an unhandled rejection by default.
    if (code === null) throw reason;
    log(
      `[network-guard] a network request failed with nobody handling it; kept running — ${describeNetworkError(reason as Error, code)}`,
    );
  };

  target.on("uncaughtException", onException);
  target.on("unhandledRejection", onRejection);
  return () => {
    target.off("uncaughtException", onException);
    target.off("unhandledRejection", onRejection);
  };
}

/**
 * Every upgrade socket of `server` gets an 'error' listener before anyone else
 * sees it. Whoever takes the socket over (`ws`, the port preview relay) adds
 * its own; this one only makes sure an early reset closes the socket instead
 * of throwing. Install before the app's 'upgrade' listeners.
 */
export function guardUpgradeSockets(server: Pick<Http.Server, "prependListener">): void {
  server.prependListener("upgrade", (_request: Http.IncomingMessage, socket: Duplex) => {
    socket.on("error", () => {
      socket.destroy();
    });
  });
}
