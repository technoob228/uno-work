import { describe, expect, it } from "vitest";

import {
  CONNECTED,
  connectionDot,
  CONNECTION_ATTENTION_MS,
  CONNECTION_GRACE_MS,
  CONNECTION_OFFLINE_MS,
  HANDS_GRACE_MS,
  HANDS_SLOW_MS,
  type ConnectionFacts,
  agoLabel,
  describeConnection,
} from "./connectionStatus";

const NOW = Date.parse("2026-10-05T12:00:00Z");

function facts(overrides: Partial<ConnectionFacts> = {}): ConnectionFacts {
  return {
    link: "down",
    downSince: NOW,
    networkOnline: true,
    economy: null,
    signInNeeded: false,
    now: NOW,
    ...overrides,
  };
}

const downFor = (ms: number) => facts({ downSince: NOW - ms });

describe("describeConnection — said quietly in the computer chip", () => {
  it("says nothing in the chip while connected", () => {
    expect(describeConnection(facts({ link: "connected", downSince: null }))).toEqual(CONNECTED);
    expect(CONNECTED.chip).toBeNull();
    expect(CONNECTED.line).toBe("Connected");
  });

  it("a short drop is not news: the chip stays quiet, the menu tells the truth", () => {
    const status = describeConnection(downFor(CONNECTION_GRACE_MS - 1));
    expect(status.chip).toBeNull();
    expect(status.line).toBe("Reconnecting…");
    expect(status.attention).toBe(false);
  });

  it("an unknown outage start counts as a fresh drop", () => {
    expect(describeConnection(facts({ downSince: null })).chip).toBeNull();
  });

  it("then Reconnecting…, then Offline — retrying with the last sync, both quiet", () => {
    const reconnecting = describeConnection(downFor(CONNECTION_GRACE_MS));
    expect(reconnecting).toMatchObject({
      kind: "reconnecting",
      chip: "Reconnecting…",
      line: "Reconnecting…",
      attention: false,
      action: null,
    });

    const offline = describeConnection(downFor(CONNECTION_OFFLINE_MS + 5_000));
    expect(offline).toMatchObject({
      kind: "offline",
      chip: "Offline — retrying",
      line: "Offline — retrying · synced 1 min ago",
      attention: false,
      action: "retry",
    });
  });

  it("asks for the person only after a long outage: No connection → Retry", () => {
    const lost = describeConnection(downFor(CONNECTION_ATTENTION_MS + 60_000));
    expect(lost).toMatchObject({
      kind: "lost",
      chip: "No connection",
      line: "Can't reach the computer · synced 4 min ago",
      attention: true,
      action: "retry",
    });
  });

  it("no network on the device: Offline, waiting — never an alarm", () => {
    expect(
      describeConnection({ ...downFor(CONNECTION_ATTENTION_MS * 2), networkOnline: false }),
    ).toMatchObject({
      kind: "no-network",
      chip: "Offline",
      line: "Offline — waiting for network · synced 6 min ago",
      attention: false,
    });
    expect(describeConnection({ ...downFor(1_000), networkOnline: false }).chip).toBeNull();
  });

  it("the device lost its network: Offline after the grace, before the socket notices", () => {
    expect(
      describeConnection({
        ...downFor(CONNECTION_GRACE_MS + 1_000),
        link: "connected",
        networkOnline: false,
      }),
    ).toMatchObject({ kind: "no-network", chip: "Offline" });
  });

  it("an economy computer resting while you're away is Asleep, with Wake up in the menu", () => {
    expect(describeConnection(facts({ economy: "sleeping" }))).toMatchObject({
      kind: "asleep",
      chip: "Asleep",
      attention: false,
      action: "wake",
    });
    expect(describeConnection(facts({ economy: "waking" }))).toMatchObject({
      kind: "waking",
      chip: "Waking…",
      action: null,
    });
    // Asleep wins over a connection that is still technically open.
    expect(describeConnection(facts({ link: "connected", economy: "sleeping" })).kind).toBe(
      "asleep",
    );
  });

  it("a session that needs signing in again needs the person at once", () => {
    expect(describeConnection(facts({ link: "connected", signInNeeded: true }))).toMatchObject({
      kind: "sign-in",
      chip: "Sign in",
      attention: true,
      action: "sign-in",
    });
  });

  it("the first connection: quiet, then Connecting…, then No connection", () => {
    expect(describeConnection({ ...downFor(1_000), link: "first" }).chip).toBeNull();
    expect(describeConnection({ ...downFor(CONNECTION_GRACE_MS), link: "first" }).chip).toBe(
      "Connecting…",
    );
    expect(describeConnection({ ...downFor(CONNECTION_ATTENTION_MS), link: "first" }).kind).toBe(
      "lost",
    );
  });
});

describe("describeConnection — Uno Work on the computer is stuck", () => {
  // 11.11, box 395: the computer answered, Uno Work's database there had
  // stopped; the app showed "No connection" for 3 hours.
  it("says so at once, not after the outage grace", () => {
    const status = describeConnection(facts({ serverNotResponding: true }));
    expect(status.kind).toBe("not-responding");
    expect(status.chip).toBe("Not responding");
    expect(status.line).toBe("Online, but Uno Work on it isn't responding");
    expect(status.attention).toBe(true);
    expect(status.action).toBe("retry");
  });

  it("offers Restart on an Uno computer, and asks once more before restarting", () => {
    expect(describeConnection(facts({ serverNotResponding: true, canRestart: true })).action).toBe(
      "restart",
    );
    const confirming = describeConnection(
      facts({ serverNotResponding: true, canRestart: true, confirmingRestart: true }),
    );
    expect(confirming.action).toBe("restart-confirm");
    expect(confirming.line).toBe("Restart Uno Work on it? Chats reconnect in a few seconds.");
  });

  it("a live link, a sign-in or no network on the device win over it", () => {
    expect(
      describeConnection(facts({ link: "connected", downSince: null, serverNotResponding: true })),
    ).toEqual(CONNECTED);
    expect(describeConnection(facts({ serverNotResponding: true, signInNeeded: true })).kind).toBe(
      "sign-in",
    );
    expect(
      describeConnection(facts({ serverNotResponding: true, networkOnline: false })).kind,
    ).toBe("no-network");
  });
});

describe("agoLabel", () => {
  it("reads like a person", () => {
    expect(agoLabel(NOW - 3_000, NOW)).toBe("just now");
    expect(agoLabel(NOW - 40_000, NOW)).toBe("40s ago");
    expect(agoLabel(NOW - 61_000, NOW)).toBe("1 min ago");
    expect(agoLabel(NOW - 2 * 3_600_000, NOW)).toBe("2 h ago");
    expect(agoLabel(NOW - 3 * 86_400_000, NOW)).toBe("3 d ago");
  });
});

describe("connectionDot (Misha 10.11: red only when the computer can't be reached)", () => {
  it("is red only for a computer that can't be reached", () => {
    expect(connectionDot("lost", false)).toContain("bg-destructive");
    const kinds = [
      "connected",
      "connecting",
      "reconnecting",
      "offline",
      "no-network",
      "asleep",
      "waking",
      "sign-in",
    ] as const;
    for (const kind of kinds) {
      expect(connectionDot(kind, true)).not.toContain("destructive");
    }
  });

  it("is amber, not red, when memory or disk is near full", () => {
    expect(connectionDot("connected", true)).toBe("bg-warning");
    expect(connectionDot("connected", false)).toBe("bg-success");
  });
});

describe("the desktop app's own server, started by the app (window first)", () => {
  const hands = (
    status: "starting" | "restarting" | "down",
    waited: number,
    reason: string | null = null,
  ) => facts({ link: "first", downSince: null, hands: { status, since: NOW - waited, reason } });

  it("says that it starts, not that the connection is lost", () => {
    expect(describeConnection(hands("starting", 2_000))).toMatchObject({
      kind: "starting",
      chip: "Starting…",
      attention: false,
      action: null,
    });
    expect(describeConnection(hands("restarting", 2_000)).chip).toBe("Restarting…");
  });

  it("a restart shorter than a second changes nothing on the chip", () => {
    expect(describeConnection(hands("restarting", HANDS_GRACE_MS - 1)).chip).toBeNull();
  });

  it("owns up when it takes long, without asking for anything", () => {
    const slow = describeConnection(hands("starting", HANDS_SLOW_MS));
    expect(slow.line).toBe("Still starting — longer than usual");
    expect(slow.attention).toBe(false);
  });

  it("not running: the reason and one thing to do", () => {
    expect(
      describeConnection(hands("down", 0, "It stopped several times in a row.")),
    ).toMatchObject({
      kind: "not-started",
      chip: "Not running",
      line: "Uno Work isn't running on it. It stopped several times in a row.",
      attention: true,
      action: "start",
    });
    expect(connectionDot("not-started", false)).toBe("bg-warning");
  });
});
