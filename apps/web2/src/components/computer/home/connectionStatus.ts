/**
 * The connection to this computer, said quietly in the computer chip (Home's
 * header and the chat header) instead of popping a toast on every dropped
 * socket. 05.10: a tab left open reconnects whenever the person comes back —
 * "Disconnected from …" / "Reconnected to …" popped every time and taught
 * nothing.
 *
 * The rule, one place for it:
 *   - a drop shorter than {@link CONNECTION_GRACE_MS} is not news: the chip
 *     says nothing (the menu line is always the truth);
 *   - then "Reconnecting…", after a minute "Offline — retrying" (or "Offline"
 *     when the device itself has no network) — still quiet;
 *   - only what needs the person turns the dot amber and offers the one
 *     action: no connection for {@link CONNECTION_ATTENTION_MS} → "Retry",
 *     a session that needs signing in again → "Sign in";
 *   - an economy computer resting while the person is away is "Asleep"
 *     (any click wakes it; the menu also has "Wake up"), then "Waking…";
 *   - the computer answers but Uno Work on it doesn't (its database is stuck,
 *     11.11 box 395): "Not responding" at once — waiting won't fix it —
 *     with "Restart" on an Uno computer, "Retry" elsewhere. Restart (only
 *     Uno Work, the computer keeps running) asks once more ("Restart now");
 *   - the desktop app's own computer, whose server the app itself starts
 *     ("window first"): "Starting…" while it comes up, "Didn't start" with
 *     "Try again" when it gave up.
 *
 * Pure and clock-free (`now` comes in) so the rule is tested without timers.
 */

export const CONNECTION_GRACE_MS = 5_000;
export const CONNECTION_OFFLINE_MS = 60_000;
export const CONNECTION_ATTENTION_MS = 3 * 60_000;
/** A server on its way up: shorter is not news, longer deserves another word. */
export const HANDS_GRACE_MS = 1_000;
export const HANDS_SLOW_MS = 15_000;

export interface ConnectionFacts {
  /**
   * `connected` — live; `first` — still making the first connection;
   * `down` — lost it (or the first one failed).
   */
  readonly link: "connected" | "first" | "down";
  /** When the link went down, or the first attempt began (ms); null when unknown. */
  readonly downSince: number | null;
  /** The device's own network (`navigator.onLine`). */
  readonly networkOnline: boolean;
  /** Economy mode holding the reconnect while the person is away. */
  readonly economy: "sleeping" | "waking" | null;
  /** The saved session on this computer needs the person to sign in again. */
  readonly signInNeeded: boolean;
  /** The computer answers, Uno Work on it doesn't (its health check says so). */
  readonly serverNotResponding?: boolean;
  /** Uno can restart Uno Work on this computer for the person (an Uno computer of the account). */
  readonly canRestart?: boolean;
  /** The app starts this computer's server itself and knows how it is doing; null when up. */
  readonly hands?: {
    readonly status: "starting" | "restarting" | "down";
    readonly since: number;
    readonly reason: string | null;
  } | null;
  /** The person pressed Restart once; the next press restarts. */
  readonly confirmingRestart?: boolean;
  readonly now: number;
}

export type ConnectionKind =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "offline"
  | "no-network"
  | "lost"
  | "asleep"
  | "waking"
  | "sign-in"
  | "not-responding"
  | "starting"
  | "not-started";

export type ConnectionAction =
  | "retry"
  | "wake"
  | "sign-in"
  | "restart"
  | "restart-confirm"
  | "start";

export interface ConnectionStatus {
  readonly kind: ConnectionKind;
  /** Words for the chip; null — say nothing there (it shows On/Asleep as before). */
  readonly chip: string | null;
  /** The one line in the computer menu. */
  readonly line: string;
  /** Needs the person: an amber dot, and the chip speaks even when folded. */
  readonly attention: boolean;
  readonly action: ConnectionAction | null;
}

export const CONNECTED: ConnectionStatus = {
  kind: "connected",
  chip: null,
  line: "Connected",
  attention: false,
  action: null,
};

export const CONNECTION_ACTION_LABEL: Record<ConnectionAction, string> = {
  retry: "Retry",
  wake: "Wake up",
  "sign-in": "Sign in",
  restart: "Restart",
  "restart-confirm": "Restart now",
  start: "Try again",
};

/** "just now", "40s ago", "1 min ago", "2 h ago", "3 d ago". */
export function agoLabel(sinceMs: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - sinceMs) / 1000);
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function describeHands(
  { status, since, reason }: NonNullable<ConnectionFacts["hands"]>,
  now: number,
): ConnectionStatus {
  if (status === "down") {
    return {
      kind: "not-started",
      chip: "Not running",
      line: `Uno Work isn't running on it. ${reason ?? ""}`.trim(),
      attention: true,
      action: "start",
    };
  }
  const waited = Math.max(0, now - since);
  const again = status === "restarting";
  return {
    kind: "starting",
    chip: waited < HANDS_GRACE_MS ? null : again ? "Restarting…" : "Starting…",
    line:
      waited >= HANDS_SLOW_MS
        ? "Still starting — longer than usual"
        : again
          ? "Uno Work on it is restarting…"
          : "Uno Work on it is starting…",
    attention: false,
    action: null,
  };
}

export function describeConnection(facts: ConnectionFacts): ConnectionStatus {
  if (facts.hands) return describeHands(facts.hands, facts.now);
  if (facts.signInNeeded) {
    return {
      kind: "sign-in",
      chip: "Sign in",
      line: "Sign in again to reach the computer",
      attention: true,
      action: "sign-in",
    };
  }
  if (facts.economy === "waking") {
    return {
      kind: "waking",
      chip: "Waking…",
      line: "Waking up — about a second",
      attention: false,
      action: null,
    };
  }
  if (facts.economy === "sleeping") {
    return {
      kind: "asleep",
      chip: "Asleep",
      line: "Asleep while you're away — any click wakes it",
      attention: false,
      action: "wake",
    };
  }
  if (facts.link === "connected" && facts.networkOnline) return CONNECTED;

  if (facts.serverNotResponding && facts.networkOnline) {
    if (facts.canRestart && facts.confirmingRestart) {
      return {
        kind: "not-responding",
        chip: "Not responding",
        line: "Restart Uno Work on it? Chats reconnect in a few seconds.",
        attention: true,
        action: "restart-confirm",
      };
    }
    return {
      kind: "not-responding",
      chip: "Not responding",
      line: "Online, but Uno Work on it isn't responding",
      attention: true,
      action: facts.canRestart ? "restart" : "retry",
    };
  }

  // Unknown start of the outage: count it from now, i.e. a fresh short drop.
  const since = facts.downSince ?? facts.now;
  const downFor = Math.max(0, facts.now - since);
  const quietChip = downFor < CONNECTION_GRACE_MS;

  if (facts.link === "first" && downFor < CONNECTION_ATTENTION_MS) {
    return {
      kind: "connecting",
      chip: quietChip ? null : "Connecting…",
      line: "Connecting…",
      attention: false,
      action: null,
    };
  }

  const synced = downFor >= CONNECTION_OFFLINE_MS ? ` · synced ${agoLabel(since, facts.now)}` : "";
  if (!facts.networkOnline) {
    return {
      kind: "no-network",
      chip: quietChip ? null : "Offline",
      line: `Offline — waiting for network${synced}`,
      attention: false,
      action: null,
    };
  }
  if (downFor >= CONNECTION_ATTENTION_MS) {
    return {
      kind: "lost",
      chip: "No connection",
      line: `Can't reach the computer${synced}`,
      attention: true,
      action: "retry",
    };
  }
  if (downFor >= CONNECTION_OFFLINE_MS) {
    return {
      kind: "offline",
      chip: "Offline — retrying",
      line: `Offline — retrying${synced}`,
      attention: false,
      action: "retry",
    };
  }
  return {
    kind: "reconnecting",
    chip: quietChip ? null : "Reconnecting…",
    line: "Reconnecting…",
    attention: false,
    action: null,
  };
}

/** The dot next to the computer's name, when the connection has something to say. */
export const CONNECTION_DOT: Partial<Record<ConnectionKind, string>> = {
  connecting: "animate-pulse bg-muted-foreground/60",
  reconnecting: "animate-pulse bg-muted-foreground/60",
  offline: "bg-muted-foreground/50",
  "no-network": "bg-muted-foreground/50",
  // Red only when the computer can't be reached (Misha 10.11).
  lost: "bg-destructive",
  "sign-in": "bg-warning",
  "not-responding": "bg-warning",
  asleep: "bg-info",
  waking: "animate-pulse bg-info",
  starting: "animate-pulse bg-muted-foreground/60",
  "not-started": "bg-warning",
};

/**
 * The dot for a computer among several (Misha 10.11): red only when it can't
 * be reached; amber when it works but something is off (`strained`: memory,
 * disk or the processor near the limit; the link coming back; a sign-in).
 */
export function connectionDot(kind: ConnectionKind, strained: boolean): string {
  switch (kind) {
    case "connected":
      return strained ? "bg-warning" : "bg-success";
    case "connecting":
    case "reconnecting":
    case "waking":
    case "starting":
      return "animate-pulse bg-warning";
    case "offline":
    case "sign-in":
    case "not-responding":
    case "not-started":
      return "bg-warning";
    case "no-network":
      return "bg-muted-foreground/50";
    case "asleep":
      return "bg-info";
    case "lost":
      return "bg-destructive";
  }
}
