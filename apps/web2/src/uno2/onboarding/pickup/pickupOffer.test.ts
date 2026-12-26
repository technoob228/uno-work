import { ASSISTANT_PROJECT_ID } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import type { SidebarThreadSummary } from "../../../types";
import type { HandoverInventoryThread } from "../handoverTypes";
import {
  type ChatRhythms,
  type OfferAway,
  offersPickup,
  putPickupOfferAway,
  readOfferAway,
} from "./pickupOffer";
import { aliveAs } from "./pickupPlan";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const HOUR = 3_600_000;
const daysAgo = (days: number) => new Date(NOW - days * 24 * HOUR).toISOString();

const chat = (days: number, more: Partial<SidebarThreadSummary> = {}): SidebarThreadSummary =>
  ({
    id: "c",
    environmentId: "env",
    projectId: "p",
    title: "Chat",
    interactionMode: "default",
    session: null,
    createdAt: daysAgo(Math.max(days, 1)),
    updatedAt: daysAgo(days),
    archivedAt: null,
    pinnedAt: null,
    latestTurn: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...more,
  }) as SidebarThreadSummary;
const session = (status: string, lastError: string | null = null) => ({
  session: { status, orchestrationStatus: status, lastError } as unknown as NonNullable<
    SidebarThreadSummary["session"]
  >,
});
const asks = { hasPendingApprovals: true };
const failed = session("error", "boom");

const offers = (
  chats: readonly SidebarThreadSummary[],
  away: OfferAway | null = null,
  now = NOW,
  tellTree: ReadonlySet<string> = new Set(),
  rhythms?: ReadonlyMap<string, ChatRhythms>,
): boolean => offersPickup({ chats, answering: new Set(["env"]), tellTree, rhythms, away, now });

describe("the line that offers open chats to the bots", () => {
  it("shows while something waits, goes on or has just broken off", () => {
    expect(offers([chat(1, asks)])).toBe(true);
    expect(offers([chat(0, session("running"))])).toBe(true);
    expect(offers([chat(1, failed)])).toBe(true);
    expect(offers([chat(5, failed)])).toBe(false);
    expect(offers([chat(1)])).toBe(false);
    expect(offers([chat(30, asks)])).toBe(false);
  });

  it("not for what the screen would leave alone", () => {
    const interrupted = { state: "interrupted" } as SidebarThreadSummary["latestTurn"];
    const led = { threadId: "bot:shop", kind: "bot", botId: "shop", handedAt: daysAgo(1) };
    const left: Partial<SidebarThreadSummary>[] = [
      { ...asks, startedBy: "agent" },
      { ...asks, projectId: ASSISTANT_PROJECT_ID },
      { ...asks, agentsClosedAt: daysAgo(1) },
      { ...asks, archivedAt: daysAgo(1) },
      { ...asks, handler: led as unknown as SidebarThreadSummary["handler"] },
      // A plan is approved by the person alone; what they stopped stays stopped.
      { hasActionableProposedPlan: true },
      { ...failed, latestTurn: interrupted },
      // The turn is over, something small still runs behind it: the screen sees a finished chat.
      { ...session("ready"), backgroundWork: { count: 1 } as never },
      // Its computer is asleep: the screen can't take it now.
      { ...asks, environmentId: "asleep" as never },
      // Begun a minute ago: it is in the person's hands.
      { ...session("running"), createdAt: new Date(NOW - 60_000).toISOString() },
    ];
    for (const one of left) expect(offers([chat(1, one)]), JSON.stringify(one)).toBe(false);
    // Another chat with a bot doesn't take the offer away from the rest.
    expect(offers([chat(1, left[4]), chat(1, asks)])).toBe(true);
  });

  it("for a chat whose agents still work, where its computer tells the screen so", () => {
    const tells = new Set(["env"]);
    const lead = { ...session("ready"), childWork: { working: 2, latestStartedAt: daysAgo(1) } };
    const behind = { ...session("ready"), backgroundWork: { count: 1 } as never };
    expect(offers([chat(9, lead)], null, NOW, tells)).toBe(true);
    expect(offers([chat(0.5, behind)], null, NOW, tells)).toBe(true);
    expect(offers([chat(2, behind)], null, NOW, tells)).toBe(false);
    for (const one of [lead, behind]) expect(offers([chat(0.5, one)])).toBe(false);
    for (const left of [
      { startedBy: "agent" as const },
      { archivedAt: daysAgo(1) },
      { hasActionableProposedPlan: true },
    ]) {
      expect(offers([chat(1, { ...lead, ...left })], null, NOW, tells)).toBe(false);
    }
  });

  it("what its computer says of a chat over days counts: passes do, a try that fell does not", () => {
    const tells = new Set(["env"]);
    const says = (passes: readonly string[], barely: readonly string[] = []) =>
      new Map([["env", { passes: new Set(passes), barely: new Set(barely) }]]);
    const line = (more: Partial<SidebarThreadSummary>, rhythms?: ReadonlyMap<string, ChatRhythms>) =>
      offers([chat(1, more)], null, NOW, tells, rhythms);
    expect(line({}, says(["c"]))).toBe(true);
    expect(line({}, says([]))).toBe(false);
    expect(line({ startedBy: "agent" }, says(["c"]))).toBe(false);
    expect(line(failed, says([]))).toBe(true);
    expect(line(failed, says([], ["c"]))).toBe(false);
    expect(line(failed)).toBe(false);
    expect(line(asks)).toBe(true);
  });

  it("where it stands, the screen has something to hand over", () => {
    const states = [{}, session("running"), session("ready"), failed];
    for (const days of [0.1, 2, 5, 20])
      for (const state of states)
        for (const approval of [false, true])
          for (const input of [false, true])
            for (const plan of [false, true])
              for (const closed of [null, daysAgo(1)])
                for (const stoppedByPerson of [false, true]) {
                  const line = offers([
                    chat(days, {
                      ...state,
                      hasPendingApprovals: approval,
                      hasPendingUserInput: input,
                      hasActionableProposedPlan: plan,
                      agentsClosedAt: closed,
                      latestTurn: (stoppedByPerson
                        ? { state: "interrupted" }
                        : null) as SidebarThreadSummary["latestTurn"],
                    }),
                  ]);
                  if (!line) continue;
                  const status =
                    approval || input
                      ? "waiting"
                      : state === states[1]
                        ? "running"
                        : state === failed
                          ? "error"
                          : "idle";
                  const said = {
                    status,
                    pending_approval_count: Number(approval),
                    pending_user_input_count: Number(input),
                    has_actionable_plan: plan,
                    archived: false,
                    agents_closed: closed !== null,
                    last_active_at: daysAgo(days),
                    ...(status === "error" && !stoppedByPerson ? { stopped: "error" } : {}),
                  } as unknown as HandoverInventoryThread;
                  expect(aliveAs(said, NOW, true), JSON.stringify(said)).toHaveProperty("reason");
                }
  });
});

describe("put away", () => {
  beforeEach(() => globalThis.localStorage?.clear());

  it("comes back with new work, not with the old", () => {
    const seen = { at: NOW, until: NOW };
    const later = NOW + 5 * HOUR;
    const iso = (at: number) => new Date(at).toISOString();
    expect(offers([chat(1, asks)], seen, later)).toBe(false);
    const at = iso(NOW + HOUR);
    const fresh = { ...asks, createdAt: at, updatedAt: at, latestPersonMessageAt: at };
    expect(offers([chat(1, asks), chat(1, fresh)], seen, later)).toBe(true);
    // The person went on with an old one by hand.
    expect(offers([chat(1, { ...asks, latestPersonMessageAt: iso(NOW + HOUR) })], seen, later)).toBe(true);
    // Begun from another computer by a chat a bot may lead already: not theirs to be asked about.
    expect(offers([chat(1, { ...fresh, latestPersonMessageAt: null })], seen, later)).toBe(false);
    // After a "no" also a new one waits for its week.
    const no = { at: NOW, until: NOW + 7 * 24 * HOUR };
    expect(offers([chat(1, fresh)], no, later)).toBe(false);
    expect(offers([chat(1, fresh)], no, NOW + 8 * 24 * HOUR)).toBe(true);
  });

  it("is remembered; a no isn't shortened by a look at the screen; the old word counts from now", () => {
    const kept = new Map<string, string>();
    const store = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
      clear: () => kept.clear(),
    };
    const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const hadWindow = "window" in globalThis;
    Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
    if (!hadWindow) Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
    try {
      expect(readOfferAway(NOW)).toBeNull();
      putPickupOfferAway("no", NOW);
      putPickupOfferAway("seen", NOW + HOUR);
      expect(readOfferAway(NOW)).toEqual({ at: NOW + HOUR, until: NOW + 7 * 24 * HOUR });
      expect(readOfferAway(NOW)).toBe(readOfferAway(NOW));
      kept.clear();
      kept.set("uno2.pickup.offer.v1", "1");
      expect(readOfferAway(NOW)).toEqual({ at: NOW, until: NOW });
      expect(readOfferAway(NOW + HOUR)).toEqual({ at: NOW, until: NOW });
      kept.set("uno2.pickup.offer.v2", "broken");
      expect(readOfferAway(NOW)).toBeNull();
    } finally {
      if (was) Object.defineProperty(globalThis, "localStorage", was);
      else Reflect.deleteProperty(globalThis, "localStorage");
      if (!hadWindow) Reflect.deleteProperty(globalThis, "window");
    }
  });
});
