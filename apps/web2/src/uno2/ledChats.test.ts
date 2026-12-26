import { describe, expect, it, vi } from "vitest";

import { PlainWordsError } from "./botErrorText";
import { createFluidBotsClient } from "./fluidBotsClient";
import { chatDecision, chatRequestOf, LedChats, type LedChatTask } from "./ledChats";
import { withLedChats } from "./ledChatsClient";
import { questionOver } from "./questionNumber";

const card = (more: object = {}) => ({
  kind: "choice",
  id: "card_1",
  question: "Запустить команду?\nnpm run deploy:test",
  task_id: "t1",
  options: [
    { label: "Открыть чат и подтвердить", value: "open_thread_for_approval@card_1" },
    { label: "Вернуть чат себе", value: "release_attached_thread@card_1" },
  ],
  meta: {
    kind: "attached_thread_approval",
    task_id: "t1",
    allow: "Разрешить",
    deny: "Не разрешать",
  },
  ...more,
});

const waiting = {
  id: "t1",
  title: "Починить вёрстку",
  status: "waiting_user",
  waiting_reason: "thread_approval",
  question_id: "card_1",
  waiting_options: card().options,
  attached_thread: {
    computer_id: "computer:7",
    box_id: 7,
    thread_id: "thread-1",
    mode: "takeover",
    pending_approval_request_id: "apr-1",
    approval: { request_id: "apr-1", allow: "Разрешить", deny: "Не разрешать" },
  },
} as unknown as LedChatTask;

const BUTTONS = [
  { label: "Разрешить", value: "allow_chat_request@card_1", recommended: true },
  { label: "Не разрешать", value: "deny_chat_request@card_1" },
];

/** The bot service, as far as these tests go. */
function service(task: LedChatTask, more: Readonly<Record<string, unknown>> = {}) {
  const calls: { readonly method: string; readonly path: string; readonly body: unknown }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = url.replace("https://bots.test", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    calls.push({ method, path, body });
    const answer =
      more[`${method} ${path}`] ??
      (path === "/v1/bots/shop/stream"
        ? { messages: [{ seq: 1, id: "m1", sender: "bot", text: "", cards: [card()] }] }
        : path === "/v1/bots/shop/messages"
          ? { reply: null, spawned_tasks: [], steered_tasks: [], memory_updates: [] }
          : path === "/v1/bots/shop/handover-import"
            ? { ok: true, tell: { told: true } }
            : { task });
    return Response.json(answer);
  }) as typeof fetch;
  const base = createFluidBotsClient({ baseUrl: "https://bots.test", apiKey: "k", fetchImpl });
  return { calls, base, posts: () => calls.filter((call) => call.method === "POST") };
}

describe("a request of a chat, in the bot's own chat", () => {
  it("has the chat's two buttons, in the person's language", () => {
    const chats = new LedChats();
    const shown = chats.withButtons({ messages: [{ cards: [card()] }], tasks: [waiting] });
    expect(shown.messages[0]!.cards[0]!.options).toEqual(BUTTONS);
    expect(shown.tasks[0]!.waiting_options).toEqual(BUTTONS);
    expect(chats.leads("t1") && chats.asksPermission("t1")).toBe(true);
    // The list of what waits has no labels of its own.
    const [row] = chats.withButtons([{ id: "task:shop:t1", options: card().options }]);
    expect(row!.options).toEqual(BUTTONS);
  });

  it("a long request comes whole, or has no button that allows it", () => {
    const long = `echo ${"a".repeat(600)} && rm -rf build`;
    const cut = `Запустить команду?\n${long.slice(0, 380)}…`;
    const of = (detail: string) => {
      const request = { request_id: "apr-1", allow: "Разрешить", deny: "Не разрешать", detail };
      return new LedChats().withButtons({
        card: card({ question: cut, meta: { ...card().meta, detail } }),
        task: {
          ...waiting,
          waiting_question: cut,
          attached_thread: { ...waiting.attached_thread, approval: request },
        },
        row: { id: "task:shop:t1", question: cut, options: card().options },
      });
    };
    const whole = of(long);
    expect(whole.card).toMatchObject({
      question: `Запустить команду?\n${long}`,
      options: BUTTONS,
    });
    expect(whole.task).toMatchObject({
      waiting_question: `Запустить команду?\n${long}`,
      waiting_options: BUTTONS,
    });
    expect(whole.row.options).toEqual(card().options);
    // The end is not known here at all, or it belongs to something else.
    for (const detail of [`${long.slice(0, 500)}…`, `${long.slice(0, 500)}...`, "npm test", ""]) {
      const shown = of(detail);
      expect(shown.card.options).toEqual(card().options);
      expect(shown.task.waiting_options).toEqual(card().options);
    }
    // Cut by the chat's computer itself; a short command may end with dots of its own.
    const byComputer = card({ question: `Запустить команду?\n${long.slice(0, 177)}...` });
    expect(new LedChats().withButtons(byComputer).options).toEqual(card().options);
    const dots = card({ question: "Запустить команду?\ngo test ./..." });
    expect(new LedChats().withButtons(dots).options).toEqual(BUTTONS);
  });

  it("answered with a button of the service, it reads as it was", () => {
    const said = card({ selected: "open_thread_for_approval@card_1", closed: true });
    expect(new LedChats().withButtons(said)).toBe(said);
    const allowed = new LedChats().withButtons(card({ selected: "Разрешить" }));
    expect(allowed.options).toEqual(BUTTONS);
  });

  it("a button of another card never allows anything, whatever its value says", () => {
    const trick = {
      id: "card_1",
      task_id: "t1",
      question: "Показать отчёт?",
      options: [{ label: "Показать", value: "allow_chat_request@card_1" }, { label: "Нет" }],
      meta: { kind: "report" },
    };
    expect(new LedChats().withButtons(trick).options).toEqual([
      { label: "Показать" },
      { label: "Нет" },
    ]);
    const plain = { ...trick, options: [{ label: "Да", value: "yes@card_2" }] };
    expect(new LedChats().withButtons(plain)).toBe(plain);
  });

  it("answers that come with the question alone are its buttons in every list", () => {
    const { waiting_options: _none, ...task } = waiting;
    const options = [
      { label: "Да", value: "Да@card_1" },
      { label: "Нет", value: "Нет@card_1" },
    ];
    const asks = { ...task, needs_you: { action: { type: "answer", options } } };
    expect(new LedChats().withButtons(asks)).toMatchObject({ waiting_options: options });
    // Not once it is answered, and never what only a request may bring.
    const answered = { ...asks, status: "running" };
    expect(new LedChats().withButtons(answered)).toBe(answered);
    const trick = [{ label: "Да", value: "allow_chat_request@card_1" }];
    const bad: object = { ...task, needs_you: { action: { type: "answer", options: trick } } };
    const shown = new LedChats().withButtons(bad) as LedChatTask;
    expect(shown.waiting_options).toEqual([{ label: "Да" }]);
  });

  it("only its own press is a decision", () => {
    expect(chatDecision("allow_chat_request@card_1")).toBe("accept");
    expect(chatDecision("deny_chat_request@card_1")).toBe("decline");
    for (const words of ["Разрешить", "allow", "да, разрешаю", "allow_chat_request пожалуйста"]) {
      expect(chatDecision(words)).toBeNull();
    }
  });

  it("is over once the chat asks something else, or is the person's again", () => {
    expect(chatRequestOf(waiting, "card_1")).toEqual({
      requestId: "apr-1",
      threadId: "thread-1",
      computerId: "computer:7",
      boxId: 7,
    });
    expect(chatRequestOf(waiting, "card_0")).toBeNull();
    expect(chatRequestOf(waiting, undefined)).toBeNull();
    expect(chatRequestOf({ ...waiting, status: "running" }, "card_1")).toBeNull();
    const back = { ...waiting.attached_thread!, released_at: "2026-01-01T00:00:00Z" };
    expect(chatRequestOf({ ...waiting, attached_thread: back }, "card_1")).toBeNull();
  });
});

describe("the press", () => {
  const atOnce = async () => undefined;

  it("goes to the chat's computer, and the bot service hears nothing of it", async () => {
    const s = service(waiting);
    const answer = vi.fn(async () => undefined);
    const client = withLedChats(s.base, new LedChats(), answer, atOnce);
    await client.steerTask("shop", "t1", { text: "allow_chat_request@card_1" });
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      { requestId: "apr-1", threadId: "thread-1", computerId: "computer:7", boxId: 7 },
      "accept",
    );
    expect(s.posts()).toEqual([]);
    // The same request in another place on the screen.
    const twice = client.steerTask("shop", "t1", { text: "deny_chat_request@card_1" });
    await expect(twice).rejects.toSatisfy((error) => questionOver(error) !== null);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("is over when the service has heard of it: what the screens read next is so", async () => {
    const { question_id: _over, ...goesOn } = waiting;
    let now: LedChatTask = waiting;
    const base = {
      getTask: vi.fn(async () => ({ task: now, trace: [] })),
    } as unknown as Parameters<typeof withLedChats>[0];
    let moments = 0;
    const pause = async () => {
      moments += 1;
      if (moments === 3) now = { ...goesOn, status: "running" };
    };
    const client = withLedChats(base, new LedChats(), async () => undefined, pause);
    const task = await client.steerTask("shop", "t1", { text: "allow_chat_request@card_1" });
    expect(task.status).toBe("running");
    expect(moments).toBe(3);
  });

  it("can be pressed again when it did not get there", async () => {
    const s = service(waiting);
    const answer = vi
      .fn()
      .mockRejectedValueOnce(new PlainWordsError("Its computer isn’t answering."))
      .mockResolvedValueOnce(undefined);
    const client = withLedChats(s.base, new LedChats(), answer, atOnce);
    const pressed = { text: "deny_chat_request@card_1" };
    await expect(client.steerTask("shop", "t1", pressed)).rejects.toThrow("isn’t answering");
    await client.steerTask("shop", "t1", pressed);
    expect(answer).toHaveBeenLastCalledWith(expect.anything(), "decline");
  });

  it("a request too long for its card says where to answer it, and sends nothing", async () => {
    const s = service(waiting);
    const answer = vi.fn(async () => undefined);
    const client = withLedChats(s.base, new LedChats(), answer, atOnce);
    const pressed = { text: "open_thread_for_approval@card_1" };
    await expect(client.steerTask("shop", "t1", pressed)).rejects.toThrow("under Chats");
    await expect(
      client.sendMessage("shop", { ...pressed, card_id: "card_1" }),
    ).rejects.toThrow("under Chats");
    expect(answer).not.toHaveBeenCalled();
    expect(s.posts()).toEqual([]);
  });

  it("from a place that sends messages: the same press, and still no message", async () => {
    const s = service(waiting);
    const answer = vi.fn(async () => undefined);
    const chats = new LedChats();
    chats.withButtons(card());
    const client = withLedChats(s.base, chats, answer, atOnce);
    const sent = await client.sendMessage("shop", {
      text: "allow_chat_request@card_1",
      card_id: "card_1",
    });
    expect(sent.steered_tasks).toEqual(["t1"]);
    const streamed = client.sendMessageStream("shop", {
      text: "deny_chat_request@card_1",
      card_id: "card_1",
    });
    await expect(streamed).rejects.toSatisfy((error) => questionOver(error) !== null);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(s.posts()).toEqual([]);
    // The very same words typed by hand are words.
    await client.sendMessage("shop", { text: "allow_chat_request@card_1" });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(s.posts()).toHaveLength(1);
  });
});

describe("words on the work of a chat", () => {
  const running = { ...waiting, status: "running", question_id: undefined } as unknown as LedChatTask;
  const knowing = async (s: ReturnType<typeof service>) => {
    await s.base.getTask("shop", "t1");
    s.calls.length = 0;
    return s.base;
  };

  it("go into the chat, not to a second worker", async () => {
    const s = service(running);
    const client = await knowing(s);
    await client.steerTask("shop", "t1", { text: "И в тёмной теме", question_id: "" });
    expect(s.posts()).toEqual([
      {
        method: "POST",
        path: "/v1/bots/shop/handover-import",
        body: { tell: { task_id: "t1", text: "И в тёмной теме", question_id: "" } },
      },
    ]);
    s.calls.length = 0;
    await client.requestEndpoint!("/v1/bots/shop/tasks/t1/retry", { method: "POST", body: "{}" });
    expect(s.posts().map((call) => call.body)).toEqual([{ tell: { task_id: "t1" } }]);
  });

  it("the bot gets them when its service can't pass them on", async () => {
    const s = service(running, { "POST /v1/bots/shop/handover-import": { ok: true } });
    const client = await knowing(s);
    await client.steerTask("shop", "t1", { text: "И в тёмной теме" });
    expect(s.posts().at(-1)).toMatchObject({
      path: "/v1/bots/shop/messages",
      body: { text: "И в тёмной теме" },
    });
  });

  it("meant for a question that is over: nobody gets them, and the person hears so", async () => {
    const s = service(running, {
      "POST /v1/bots/shop/handover-import": { tell: { told: false, over: true } },
    });
    const client = await knowing(s);
    const said = client.steerTask("shop", "t1", { text: "Туда и туда", question_id: "card_4" });
    await expect(said).rejects.toSatisfy((error) => questionOver(error) !== null);
    expect(s.posts()).toHaveLength(1);
  });

  it("allow nothing: the person hears that a card is waiting", async () => {
    const s = service(waiting, {
      "POST /v1/bots/shop/handover-import": { tell: { told: false, waits: "approval" } },
    });
    const client = await knowing(s);
    const said = client.steerTask("shop", "t1", { text: "Разрешаю", question_id: "card_1" });
    await expect(said).rejects.toBeInstanceOf(PlainWordsError);
  });

  it("a button under the chat's question is its words, said to that question", async () => {
    const s = service(running);
    const client = await knowing(s);
    await client.steerTask("shop", "t1", { text: "shop@@card_4" });
    expect(s.posts().map((call) => call.body)).toEqual([
      { tell: { task_id: "t1", text: "shop@", question_id: "card_4" } },
    ]);
    const older = service(running, { "POST /v1/bots/shop/handover-import": { ok: true } });
    await (await knowing(older)).steerTask("shop", "t1", { text: "shop@@card_4" });
    expect(older.posts().at(-1)).toMatchObject({
      path: "/v1/bots/shop/tasks/t1/steer",
      body: { text: "shop@@card_4" },
    });
  });

  it("an answer about the limit goes to the bot, any other button to the chat", async () => {
    const s = service(running);
    const client = await knowing(s);
    const about = ["other_model:wait", "other_model:aisrc_1", "other_model:aisrc_1#child-1"];
    for (const text of about) await client.steerTask("shop", "t1", { text, question_id: "card_5" });
    expect(s.posts().map((call) => [call.path, call.body])).toEqual(
      about.map((text) => ["/v1/bots/shop/tasks/t1/steer", { text, question_id: "card_5" }]),
    );
    s.calls.length = 0;
    const words = ["Wait", "Go on with ChatGPT", "Use the other_model: field", "wait"];
    for (const text of words) await client.steerTask("shop", "t1", { text, question_id: "card_6" });
    expect(s.posts().map((call) => [call.path, call.body])).toEqual(
      words.map((text) => [
        "/v1/bots/shop/handover-import",
        { tell: { task_id: "t1", text, question_id: "card_6" } },
      ]),
    );
  });

  it("a stop, a button about the chat itself and any other task go as before", async () => {
    const s = service(running);
    const client = await knowing(s);
    await client.steerTask("shop", "t1", { text: "", cancel: true });
    await client.steerTask("shop", "t1", { text: "release_attached_thread@card_4" });
    await client.steerTask("shop", "t2", { text: "Короче" });
    expect(s.posts().map((call) => call.path)).toEqual([
      "/v1/bots/shop/tasks/t1/steer",
      "/v1/bots/shop/tasks/t1/steer",
      "/v1/bots/shop/tasks/t2/steer",
    ]);
  });
});
