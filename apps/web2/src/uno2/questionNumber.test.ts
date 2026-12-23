import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountHttpError } from "../account/unoAccount";
import { showSystemNotification } from "../inbox/systemNotifications";
import { botErrorText } from "./botErrorText";
import { createFluidBotsClient } from "./fluidBotsClient";
import { answerLabel, answersInWords, questionOver } from "./questionNumber";

const options = [
  { label: "Yes", value: "yes@card_1" },
  { label: "Not yes", value: "not yes@card_1" },
  { label: "Later", value: "yes@card_12" },
];

describe("an answer in words", () => {
  it("is the label of its button, wherever the service put the value", () => {
    const said = answersInWords({
      options,
      text: "yes@card_1",
      summary: "Resumed: not yes@card_1",
      other: "yes@card_12, then yes@card_1",
      gone: "Resumed: maybe@card_7",
    });
    expect(said).toEqual({
      options,
      text: "Yes",
      summary: "Resumed: Not yes",
      other: "Later, then Yes",
      gone: "Resumed: maybe",
    });
  });

  it("leaves alone what has no number, and what goes back to the service", () => {
    const data = {
      text: "Write to me@card_shop.example and to @card_games today",
      cards: [{ id: "card_1", selected: "yes@card_1", options }],
    };
    expect(answersInWords(data)).toBe(data);
    expect(answersInWords(null)).toBe(null);
  });

  it("finds the button whichever time its question was shown", () => {
    expect(answerLabel(options, "yes@card_9")).toBe("Yes");
    expect(answerLabel(options, "Later")).toBe("Later");
    expect(answerLabel(options, "own words@card_1")).toBe("own words");
  });
});

describe("the reply to a sent message", () => {
  it("comes in words too, streamed or not", async () => {
    const reply = {
      user_message: { id: "m1", seq: 1, sender: "user", text: "send@card_1" },
      reply: null,
    };
    const answering = (type: string, body: string) =>
      createFluidBotsClient({
        baseUrl: "https://bots.test",
        fallbackToDemo: false,
        fetchImpl: async () => new Response(body, { headers: { "Content-Type": type } }),
      });
    const plain = answering("application/json", JSON.stringify(reply));
    const streamed = answering("text/event-stream", `data: ${JSON.stringify({ done: reply })}\n\n`);
    const input = { text: "send@card_1", card_id: "card_1" };
    expect((await plain.sendMessage("cooper", input)).user_message?.text).toBe("send");
    expect((await plain.sendMessageStream("cooper", input)).user_message?.text).toBe("send");
    expect((await streamed.sendMessageStream("cooper", input)).user_message?.text).toBe("send");
  });
});

describe("a question that is over", () => {
  const message = "Пока ты отвечал, задача задала новый вопрос. Ответь на него в чате.";
  const body = {
    error: "QUESTION_CHANGED",
    message,
    detail: message,
    task: { goal: "x".repeat(300) },
  };

  it("is told in the service's words, by the account's client too", () => {
    expect(botErrorText(new Error(`HTTP 409: ${JSON.stringify(body)}`))).toBe(message);
    // The Mac app keeps the first 200 characters of a refusal in its message.
    const cut = new AccountHttpError(409, `409: ${JSON.stringify(body).slice(0, 200)}`, body);
    expect(botErrorText(cut)).toBe(message);
    expect(questionOver(cut)).toBe(message);
  });

  it("is not any other refusal", () => {
    expect(questionOver(new Error('HTTP 409: {"error":"VERSION_CONFLICT","version":3}'))).toBe(
      null,
    );
    expect(questionOver(new Error('HTTP 500: {"error":"QUESTION_CLOSED"}'))).toBe(null);
    expect(questionOver(new Error("Can't reach bot service"))).toBe(null);
    expect(
      questionOver(
        new Error(
          'HTTP 409: {"error":"TASK_ALREADY_CLOSED","message":"Task \\"t1\\" is already done"}',
        ),
      ),
    ).toBe("This task is already finished.");
  });
});

describe("a notification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("doesn't show the number either", () => {
    const shown: unknown[] = [];
    class FakeNotification {
      static permission = "granted";
      constructor(title: string, init: { readonly body?: string }) {
        shown.push([title, init.body]);
      }
      addEventListener() {}
    }
    const storage = { getItem: () => "all", setItem: () => undefined, removeItem: () => undefined };
    vi.stubGlobal("document", { visibilityState: "hidden", hasFocus: () => false });
    vi.stubGlobal("Notification", FakeNotification);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { Notification: FakeNotification, localStorage: storage });
    showSystemNotification({
      tag: "t",
      kind: "agent.question",
      title: "Letter to the clients",
      body: "Resumed: send@card_1",
      viewingItsChat: false,
      onClick: () => undefined,
    });
    expect(shown).toEqual([["Letter to the clients", "Resumed: send"]]);
  });
});
