import { describe, expect, it } from "vitest";

import {
  appendLiveReply,
  BotReplyStreamError,
  type BotReplyStreamEvent,
  createSseParser,
  readBotReplyStream,
} from "./botReplyStream";

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

const done = {
  reply: { seq: 2, id: "m2", sender: "bot", text: "Hello", created_at: "2026-12-15T10:00:00Z" },
  spawned_tasks: [],
  steered_tasks: [],
  memory_updates: [],
};

function bodyOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function parseAll(chunks: readonly string[]): BotReplyStreamEvent[] {
  const events: BotReplyStreamEvent[] = [];
  const parser = createSseParser((event) => events.push(event));
  for (const chunk of chunks) parser.feed(chunk);
  parser.end();
  return events;
}

describe("bot reply stream", () => {
  it("joins an event cut mid-line and mid-JSON across chunks", () => {
    const whole = sse({ step: 1, delta: "Hel" }) + sse({ step: 1, delta: "lo" });
    const cuts = [3, 9, 17, 25, whole.length - 1];
    const chunks: string[] = [];
    let at = 0;
    for (const cut of cuts) {
      chunks.push(whole.slice(at, cut));
      at = cut;
    }
    chunks.push(whole.slice(at));
    expect(parseAll(chunks)).toEqual([
      { kind: "delta", step: 1, delta: "Hel" },
      { kind: "delta", step: 1, delta: "lo" },
    ]);
  });

  it("reads many events from one chunk, CRLF and a CR cut from its LF", () => {
    const chunk = `data: {"step":1,"delta":"a"}\r\n\r\ndata: {"step":1,"delta":"b"}\r`;
    expect(parseAll([chunk, "\n\r\n", sse({ done })])).toEqual([
      { kind: "delta", step: 1, delta: "a" },
      { kind: "delta", step: 1, delta: "b" },
      { kind: "done", result: done },
    ]);
  });

  it("skips comments and unknown shapes; keeps unicode split between bytes", async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(`: ping\n\n${sse({ step: 1, delta: "Привет" })}${sse({ done })}`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split inside a two-byte Cyrillic letter.
        controller.enqueue(bytes.slice(0, 34));
        controller.enqueue(bytes.slice(34));
        controller.close();
      },
    });
    const words: string[] = [];
    const result = await readBotReplyStream(body, (_step, delta) => words.push(delta));
    expect(words).toEqual(["Привет"]);
    expect(result.reply?.text).toBe("Hello");
  });

  it("returns the done payload after the words", async () => {
    const words: string[] = [];
    const result = await readBotReplyStream(
      bodyOf([sse({ step: 1, delta: "Hel" }), sse({ step: 1, delta: "lo" }) + sse({ done })]),
      (_step, delta) => words.push(delta),
    );
    expect(words.join("")).toBe("Hello");
    expect(result).toEqual(done);
  });

  it("throws the bot's error in the middle, ignoring what follows", async () => {
    const words: string[] = [];
    const reading = readBotReplyStream(
      bodyOf([
        sse({ step: 1, delta: "Hel" }),
        sse({ error: "VOICE_FAILED", message: "Plan limit until 14:20" }) +
          sse({ step: 1, delta: "lo" }),
        sse({ done }),
      ]),
      (_step, delta) => words.push(delta),
    );
    await expect(reading).rejects.toBeInstanceOf(BotReplyStreamError);
    await expect(reading).rejects.toThrow("Plan limit until 14:20");
    expect(words).toEqual(["Hel"]);
  });

  it("a stream cut before done is an error, not an empty reply", async () => {
    await expect(
      readBotReplyStream(
        bodyOf([sse({ step: 1, delta: "Hel" }), 'data: {"step":1,"del']),
        () => {},
      ),
    ).rejects.toThrow(/cut off/);
  });

  it("parses interim SSE events and fires onInterim while keeping full backwards compatibility", async () => {
    const interimPayload = {
      text: "Проверяю цены в вебе (~15–25 сек).",
      eta: "~15–25 сек",
      tools: ["web_search"],
      step: 1,
      at: "2026-12-16T10:00:02Z",
    };
    const interims: unknown[] = [];
    const deltas: Array<{ step: number; delta: string }> = [];
    const result = await readBotReplyStream(
      bodyOf([
        sse({ interim: interimPayload }),
        sse({ step: 1, delta: interimPayload.text }),
        sse({ step: 2, delta: "Готово: " }),
        sse({ step: 2, delta: "$49/мес." }) + sse({ done }),
      ]),
      (step, delta) => deltas.push({ step, delta }),
      (interim) => interims.push(interim),
    );
    expect(interims).toEqual([interimPayload]);
    expect(deltas).toEqual([
      { step: 1, delta: interimPayload.text },
      { step: 2, delta: "Готово: " },
      { step: 2, delta: "$49/мес." },
    ]);
    expect(result).toEqual(done);

    // Malformed / empty interim payloads are silently ignored.
    expect(parseAll([sse({ interim: { text: "   " } }), sse({ interim: "bad" })])).toEqual([]);
  });

  it("shows the latest step's words only", () => {
    let live = { step: 0, text: "" };
    live = appendLiveReply(live, 1, "Let me look");
    live = appendLiveReply(live, 2, "Here");
    live = appendLiveReply(live, 2, " it is");
    live = appendLiveReply(live, 1, " late");
    expect(live).toEqual({ step: 2, text: "Here it is" });
  });

  it("keeps step 1 streamed words when step 2 emits only whitespace before a card lands", () => {
    let live = { step: 0, text: "" };
    live = appendLiveReply(live, 1, "I can send the weather every day at 9:00.");
    live = appendLiveReply(live, 2, "  \n ");
    expect(live).toEqual({ step: 1, text: "I can send the weather every day at 9:00." });
    live = appendLiveReply(live, 2, "Updated reply");
    expect(live).toEqual({ step: 2, text: "Updated reply" });
  });
});
