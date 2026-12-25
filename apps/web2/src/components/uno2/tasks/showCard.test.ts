import { describe, expect, it, vi } from "vitest";

import type { BotMessage } from "../../../uno2/types";

vi.mock("../../ui/toast", () => ({ toastManager: { add: () => "toast" } }));

const { messageWithCard } = await import("./showCard");

type Row = Pick<BotMessage, "id" | "cards">;
const row = (id: string, ...cards: Record<string, unknown>[]): Row =>
  ({ id, cards: cards.map((card) => ({ kind: "access", ...card })) }) as unknown as Row;

describe("messageWithCard: where in the chat the card is", () => {
  it("the last message with it: shown again, a card moves down", () => {
    const chat = [row("m1", { id: "access-1" }), row("m2"), row("m3", { id: "access-1" })];
    expect(messageWithCard(chat, "access-1")).toBe("m3");
  });

  it("a question shown again is known by its number", () => {
    const again = row("m2", { kind: "choice", id: "card_9", question_id: "card_1" });
    expect(messageWithCard([row("m1", { id: "other" }), again], "card_1")).toBe("m2");
  });

  it("nowhere, when the chat doesn't have it", () => {
    expect(messageWithCard([], "access-1")).toBeNull();
    expect(
      messageWithCard([{ id: "m1" } as Row, row("m2", { id: "other" })], "access-1"),
    ).toBeNull();
  });
});
