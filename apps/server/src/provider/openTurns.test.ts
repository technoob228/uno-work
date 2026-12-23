import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type ProviderRuntimeEvent,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { makeOpenTurns } from "./openTurns.ts";

const chat = ThreadId.make("chat");
const turn = (id: string) => TurnId.make(id);

let count = 0;
const event = (
  type: ProviderRuntimeEvent["type"],
  payload: unknown,
  extra: { readonly turnId?: string; readonly instance?: string; readonly chat?: string } = {},
): ProviderRuntimeEvent =>
  ({
    eventId: EventId.make(`event-${(count += 1)}`),
    provider: ProviderDriverKind.make("codex"),
    threadId: extra.chat === undefined ? chat : ThreadId.make(extra.chat),
    createdAt: "2026-12-23T00:00:00.000Z",
    ...(extra.turnId === undefined ? {} : { turnId: turn(extra.turnId) }),
    ...(extra.instance === undefined
      ? {}
      : { providerInstanceId: ProviderInstanceId.make(extra.instance) }),
    type,
    payload,
  }) as unknown as ProviderRuntimeEvent;

const started = (turnId: string, instance?: string) =>
  event("turn.started", {}, { turnId, ...(instance ? { instance } : {}) });
const completed = (turnId: string | undefined, state = "completed") =>
  event("turn.completed", { state }, turnId === undefined ? {} : { turnId });
const exited = (exitKind: "graceful" | "error", reason?: string, instance?: string) =>
  event(
    "session.exited",
    { exitKind, ...(reason ? { reason } : {}) },
    instance ? { instance } : {},
  );

/** What readers see, in short. */
const told = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
  events.map((entry) =>
    entry.type === "turn.completed"
      ? `${entry.turnId}:${entry.payload.state}${
          entry.payload.errorMessage === undefined ? "" : `:${entry.payload.errorMessage}`
        }`
      : entry.type,
  );

describe("openTurns", () => {
  it("passes an ordinary turn on as it is", () => {
    const turns = makeOpenTurns();
    expect(told(turns.pass(started("a")))).toEqual(["turn.started"]);
    expect(turns.isOpen(chat, turn("a"))).toBe(true);
    expect(told(turns.pass(completed("a")))).toEqual(["a:completed"]);
    expect(turns.isOpen(chat, turn("a"))).toBe(false);
    expect(told(turns.pass(exited("graceful")))).toEqual(["session.exited"]);
  });

  it("ends the turn a dead agent left open, before its exit and with the reason", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    const events = turns.pass(exited("error", "Codex App Server exited with code 137."));
    expect(told(events)).toEqual([
      "a:failed:Codex App Server exited with code 137.",
      "session.exited",
    ]);
    expect(events[0]?.eventId).not.toBe(events[1]?.eventId);
    expect(turns.of(chat)).toEqual([]);
  });

  it("a session closed on purpose interrupts its turn, it does not fail it", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    expect(told(turns.pass(exited("graceful")))).toEqual(["a:interrupted", "session.exited"]);
  });

  it("tells one end only when the agent reports the same turn later", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    turns.pass(exited("error"));
    expect(told(turns.pass(completed("a", "cancelled")))).toEqual([]);
  });

  it("turns an aborted turn into an ended one", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    expect(told(turns.pass(event("turn.aborted", { reason: "Stop" }, { turnId: "a" })))).toEqual([
      "turn.aborted",
      "a:interrupted",
    ]);
    // Said again, or about a turn nobody opened: only the event itself.
    expect(told(turns.pass(event("turn.aborted", { reason: "Stop" }, { turnId: "a" })))).toEqual([
      "turn.aborted",
    ]);
  });

  it("leaves alone the turn of the agent the chat moved to", () => {
    const turns = makeOpenTurns();
    turns.pass(started("old", "claude"));
    turns.pass(started("new", "codex"));
    expect(told(turns.pass(exited("graceful", undefined, "claude")))).toEqual([
      "old:interrupted",
      "session.exited",
    ]);
    expect(turns.of(chat)).toEqual([turn("new")]);
  });

  it("keeps chats apart", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    turns.pass(event("session.exited", { exitKind: "error" }, { chat: "another" }));
    expect(turns.isOpen(chat, turn("a"))).toBe(true);
  });

  it("an end without a turn id closes whatever was open", () => {
    const turns = makeOpenTurns();
    turns.pass(started("a"));
    expect(told(turns.pass(completed(undefined)))).toEqual(["undefined:completed"]);
    expect(told(turns.pass(exited("error")))).toEqual(["session.exited"]);
  });
});
