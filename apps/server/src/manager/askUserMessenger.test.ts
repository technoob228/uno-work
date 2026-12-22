import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { AssistantTeamShape } from "../assistants/assistantTeam.ts";
import { handleManagerMcpMessage } from "./mcp.ts";
import type { ManagerCaller, ManagerToolServiceShape } from "./Services/ManagerToolService.ts";

const caller = { label: "assistant:assistant-home" } as unknown as ManagerCaller;

const ask = (messenger: "telegram" | "slack" | null) => {
  const cards: unknown[] = [];
  const team = {
    askUser: (_caller: ManagerCaller, args: unknown) =>
      Effect.sync(() => {
        cards.push(args);
        return { asked: true };
      }),
  } as unknown as AssistantTeamShape;
  return Effect.runPromise(
    handleManagerMcpMessage(
      {} as ManagerToolServiceShape,
      caller,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ask_user", arguments: { header: "My job", question: "What do I do?" } },
      },
      { team, messengerOf: () => Effect.succeed(messenger) },
    ),
  ).then((outcome) => ({ cards, text: JSON.stringify(outcome) }));
};

describe("ask_user where the person writes from", () => {
  it("shows the card for a turn from Uno Work", async () => {
    const { cards, text } = await ask(null);
    expect(cards).toHaveLength(1);
    expect(text).toContain("asked");
  });

  it("in Telegram it says to ask there instead of a card nobody sees", async () => {
    const { cards, text } = await ask("telegram");
    expect(cards).toHaveLength(0);
    expect(text).toContain("Telegram");
    expect(text).toContain("show_card");
  });
});
