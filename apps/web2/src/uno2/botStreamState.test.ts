import { afterEach, describe, expect, it } from "vitest";

import { rememberPersonal } from "./personalMessage";
import {
  activePolledLiveReply,
  AWAITING_REPLY_TIMEOUT_MS,
  clearAllAwaitingRepliesForTests,
  clearBotAwaitingReply,
  dedupeChoiceCardText,
  getBotAwaitingReply,
  LIVE_REPLY_STALE_MS,
  markBotAwaitingReply,
  mergeMessagePages,
  mergeStreamWithOptimistic,
  parseUserMessageAttachments,
  patchBotStreamCache,
  preservedStreamedLeadIn,
  readBotDraft,
  writeBotDraft,
} from "./botStreamState";
import type { BotChoiceCard, BotMessage, BotStreamResponse } from "./types";

const msg = (
  patch: Partial<BotMessage> & Pick<BotMessage, "id" | "seq" | "sender">,
): BotMessage => ({
  text: "",
  created_at: "2026-12-14T00:00:00Z",
  ...patch,
});

describe("botStreamState", () => {
  afterEach(() => {
    clearAllAwaitingRepliesForTests();
  });

  it("appends optimistic user messages and deduplicates 1-to-1 when the server message lands", () => {
    const server: BotMessage[] = [
      msg({ id: "m1", seq: 1, sender: "bot", text: "Hi" }),
      msg({ id: "m2", seq: 2, sender: "user", text: "Ping" }),
    ];
    const pending = [
      { id: "opt_1", text: "Ping", created_at: "2026-12-14T00:01:00Z", baselineMaxSeq: 2 },
      { id: "opt_2", text: "Ping", created_at: "2026-12-14T00:01:02Z", baselineMaxSeq: 2 },
    ];

    // Before server delivers either follow-up, both optimistic bubbles stay visible.
    const before = mergeStreamWithOptimistic(server, pending);
    expect(before.unresolved).toHaveLength(2);
    expect(before.messages.map((m) => m.id)).toEqual(["m1", "m2", "opt_1", "opt_2"]);

    // Once the first "Ping" lands on server (seq 3), only the second optimistic bubble remains.
    const afterOne = mergeStreamWithOptimistic(
      [...server, msg({ id: "m3", seq: 3, sender: "user", text: "Ping" })],
      pending,
    );
    expect(afterOne.unresolved.map((u) => u.id)).toEqual(["opt_2"]);
    expect(afterOne.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "opt_2"]);

    // Once both land, zero optimistic items remain.
    const afterBoth = mergeStreamWithOptimistic(
      [
        ...server,
        msg({ id: "m3", seq: 3, sender: "user", text: "Ping" }),
        msg({ id: "m4", seq: 4, sender: "user", text: "Ping" }),
      ],
      pending,
    );
    expect(afterBoth.unresolved).toHaveLength(0);
    expect(afterBoth.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("patches botStream cache immediately for both reply: BotMessage and reply: null (queued)", () => {
    const initial: BotStreamResponse = {
      messages: [
        msg({
          id: "m1",
          seq: 1,
          sender: "bot",
          text: "Pick one",
          cards: [
            {
              kind: "choice",
              id: "c1",
              question: "Pick one",
              options: [{ label: "A" }, { label: "B" }],
            },
          ],
        }),
      ],
      active_tasks: [],
    };

    const queuedPatched = patchBotStreamCache(initial, {
      userMessage: msg({ id: "m2", seq: 2, sender: "user", text: "A" }),
      reply: null,
      answeredCardId: "c1",
      answeredText: "A",
    });

    expect(queuedPatched?.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    const card = queuedPatched?.messages[0]?.cards?.[0];
    expect(card && card.kind === "choice" ? card.selected : null).toBe("A");

    // Clears stale live_interim once the final reply lands and merges bursts.
    const withInterim: BotStreamResponse = {
      messages: [msg({ id: "m1", seq: 1, sender: "user", text: "Check" })],
      active_tasks: [],
      live_interim: {
        text: "Проверяю (~15–25 сек)",
        eta: "~15–25 сек",
        tools: ["web_search"],
        step: 1,
        at: "2026-12-16T10:00:02Z",
      },
    };
    const settled = patchBotStreamCache(withInterim, {
      reply: msg({
        id: "m2",
        seq: 2,
        sender: "bot",
        text: "Готово",
        interim: true,
        eta: "~1–3 мин",
      }),
      bursts: [
        {
          id: "burst_1",
          bot_id: "scout",
          title: "Аудит сайтов",
          task_ids: ["t1", "t2"],
          total: 2,
          done: 0,
          failed: 0,
          cancelled: 0,
          status: "running",
          created_at: "2026-12-16T10:00:00Z",
          updated_at: "2026-12-16T10:00:02Z",
        },
      ],
    });
    expect(settled?.live_interim).toBeUndefined();
    expect(settled?.bursts?.map((b) => b.id)).toEqual(["burst_1"]);
  });

  it("merges paginated earlier pages cleanly in seq order without duplicates", () => {
    const older = [
      msg({ id: "m1", seq: 1, sender: "user", text: "First" }),
      msg({ id: "m2", seq: 2, sender: "bot", text: "Old copy" }),
    ];
    const live = [
      msg({ id: "m2", seq: 2, sender: "bot", text: "Updated copy" }),
      msg({ id: "m3", seq: 3, sender: "user", text: "Latest" }),
    ];
    const merged = mergeMessagePages(older, live);
    expect(merged.map((m) => `${m.seq}:${m.text}`)).toEqual([
      "1:First",
      "2:Updated copy",
      "3:Latest",
    ]);
  });

  it("tracks awaiting queued replies with a 120s timeout and clears cleanly", () => {
    const t0 = 1_700_000_000_000;
    markBotAwaitingReply("scout", { baselineBotSeq: 5, nowMs: t0 });
    expect(getBotAwaitingReply("scout", t0 + 1_000)?.baselineBotSeq).toBe(5);
    expect(getBotAwaitingReply("scout", t0 + AWAITING_REPLY_TIMEOUT_MS + 1)).toBeNull();

    markBotAwaitingReply("scout", { baselineBotSeq: 8, nowMs: t0 });
    clearBotAwaitingReply("scout");
    expect(getBotAwaitingReply("scout", t0 + 100)).toBeNull();
  });

  it("deduplicates choice card question against message.text (exact, [Title] prefix, or trailing)", () => {
    const choice: BotChoiceCard = {
      kind: "choice",
      id: "c1",
      question: "How should we roll out?",
      options: [{ label: "Canary" }, { label: "All" }],
    };

    expect(dedupeChoiceCardText("How should we roll out?", [choice])).toBe("");
    expect(dedupeChoiceCardText("[Rollout] How should we roll out?", [choice])).toBe("");
    expect(dedupeChoiceCardText("Checks are green.\n\nHow should we roll out?", [choice])).toBe(
      "Checks are green.",
    );
    expect(dedupeChoiceCardText("Unrelated note", [choice])).toBe("Unrelated note");
  });

  it("preserves streamed lead-in text when the final reply contains only a choice card, without ever duplicating revised text", () => {
    const choice: BotChoiceCard = {
      kind: "choice",
      id: "c1",
      question: "Turn on Morning weather?",
      options: [{ label: "Confirm", recommended: true }, { label: "Cancel" }],
    };

    // Final reply has empty text + card: keep the prose already shown to the user.
    expect(
      preservedStreamedLeadIn(
        { text: "", cards: [choice] },
        { kind: "streamed", text: "I will check the forecast every morning at 9:00." },
      ),
    ).toBe("I will check the forecast every morning at 9:00.");

    // Final reply only repeats the card question (which dedupes to empty): keep streamed lead-in, stripping any trailing question.
    expect(
      preservedStreamedLeadIn(
        { text: "Turn on Morning weather?", cards: [choice] },
        {
          kind: "streamed",
          text: "I will check the forecast every morning at 9:00.\n\nTurn on Morning weather?",
        },
      ),
    ).toBe("I will check the forecast every morning at 9:00.");

    // Final reply has its own revised text above the card: never keep streamed copy (no double text).
    expect(
      preservedStreamedLeadIn(
        { text: "Updated summary before the card.", cards: [choice] },
        { kind: "streamed", text: "Earlier draft before the card." },
      ),
    ).toBeNull();

    // Streamed text was just the card question itself: never duplicate it above the card.
    expect(
      preservedStreamedLeadIn(
        { text: "", cards: [choice] },
        { kind: "streamed", text: "Turn on Morning weather?" },
      ),
    ).toBeNull();

    // Interim status line was never shown as chat prose: never promote it above the card.
    expect(
      preservedStreamedLeadIn(
        { text: "", cards: [choice] },
        { kind: "interim", text: "Checking weather tool..." },
      ),
    ).toBeNull();

    // No choice card: nothing to preserve.
    expect(
      preservedStreamedLeadIn(
        { text: "", cards: [] },
        { kind: "streamed", text: "Some text" },
      ),
    ).toBeNull();
  });

  it("extracts fenced file attachments from user messages into compact attachment metadata", () => {
    const composed =
      "Please review\n\n**plan.md**\n```md\n# Plan\nStep 1\n```\n\n**Dockerfile**\n```\nFROM node:22\n```";
    const parsed = parseUserMessageAttachments(composed);
    expect(parsed.text).toBe("Please review");
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments[0]).toMatchObject({ name: "plan.md", lang: "md", lines: 2 });
    expect(parsed.attachments[1]).toMatchObject({ name: "Dockerfile", lang: "", lines: 1 });

    // Ordinary message with a normal code snippet stays untouched.
    const plain = "Here is a snippet:\n```ts\nconst x = 1;\n```";
    expect(parseUserMessageAttachments(plain)).toEqual({ text: plain, attachments: [] });
  });

  it("keeps drafts per botId through a restart", () => {
    const storage = new Map<string, string>();
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => void storage.set(key, value),
          removeItem: (key: string) => void storage.delete(key),
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      writeBotDraft("scout", "Check DNS");
      writeBotDraft("uno", "Schedule digest");
      expect(readBotDraft("scout")).toBe("Check DNS");
      expect(readBotDraft("uno")).toBe("Schedule digest");
      writeBotDraft("scout", "");
      expect(readBotDraft("scout")).toBe("");
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("validates polled live_reply freshness (90s TTL) and clears it when final reply lands", () => {
    const now = Date.parse("2026-12-26T12:00:00.000Z");
    const fresh = {
      text: "Готово, проверил все 3 сервиса.",
      updated_at: new Date(now - 5_000).toISOString(),
      run_id: "live_1",
      task_id: "tsk_1",
    };
    const exactBoundary = {
      ...fresh,
      updated_at: new Date(now - LIVE_REPLY_STALE_MS).toISOString(),
    };
    const stale = {
      ...fresh,
      updated_at: new Date(now - LIVE_REPLY_STALE_MS - 1).toISOString(),
    };

    expect(activePolledLiveReply(fresh, now)).toEqual(fresh);
    expect(activePolledLiveReply(exactBoundary, now)).toEqual(exactBoundary);
    expect(activePolledLiveReply(stale, now)).toBeNull();
    expect(activePolledLiveReply({ ...fresh, text: "   " }, now)).toBeNull();
    expect(activePolledLiveReply(undefined, now)).toBeNull();

    // patchBotStreamCache keeps live_reply on queued user send and clears it on final reply.
    const withLive: BotStreamResponse = {
      messages: [msg({ id: "m1", seq: 1, sender: "user", text: "Проверь" })],
      active_tasks: [],
      live_reply: fresh,
    };
    const stillStreaming = patchBotStreamCache(withLive, {
      userMessage: msg({ id: "m2", seq: 2, sender: "user", text: "Ок" }),
      reply: null,
    });
    expect(stillStreaming?.live_reply).toEqual(fresh);

    const settled = patchBotStreamCache(withLive, {
      reply: msg({ id: "m3", seq: 3, sender: "bot", text: "Готово, проверил все 3 сервиса." }),
    });
    expect(settled?.live_reply).toBeUndefined();
    expect(settled?.messages.map((m) => m.id)).toEqual(["m1", "m3"]);
  });

  it("keeps personal drafts in sessionStorage only while ordinary drafts stay in localStorage", () => {
    const local = new Map<string, string>();
    const session = new Map<string, string>();
    const makeStore = (map: Map<string, string>) => ({
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    });
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: makeStore(local),
        sessionStorage: makeStore(session),
        location: { search: "" },
      },
      configurable: true,
      writable: true,
    });
    try {
      const secret = "Договорились купить синий кафель до пятницы код A1b2C3d4E5f6";
      rememberPersonal(secret);

      writeBotDraft("scout", "Обычный черновик");
      expect(local.get("uno2:bot-draft:scout")).toBe("Обычный черновик");
      expect(session.get("uno2:bot-draft:scout")).toBeUndefined();
      expect(readBotDraft("scout")).toBe("Обычный черновик");

      writeBotDraft("scout", secret);
      expect(local.get("uno2:bot-draft:scout")).toBeUndefined();
      expect(session.get("uno2:bot-draft:scout")).toBe(secret);
      expect(readBotDraft("scout")).toBe(secret);

      writeBotDraft("scout", "Другой обычный текст");
      expect(local.get("uno2:bot-draft:scout")).toBe("Другой обычный текст");
      expect(session.get("uno2:bot-draft:scout")).toBeUndefined();

      writeBotDraft("scout", "Сбойная личная строка", { personal: true });
      expect(local.get("uno2:bot-draft:scout")).toBeUndefined();
      expect(session.get("uno2:bot-draft:scout")).toBe("Сбойная личная строка");
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });
});
