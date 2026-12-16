import { describe, expect, it } from "@effect/vitest";
import type { UnoTranscribeStreamEvent } from "@t3tools/contracts";
import { Effect, Stream } from "effect";

import { stripTranscriptionHallucinations } from "./unoTranscription.ts";
import {
  assembleStreamTranscript,
  buildUnoTranscriptionStreamUrl,
  runUnoTranscriptionStream,
  sendUnoAudioChunk,
  stopUnoAudioStream,
  type TranscriptionWebSocketLike,
} from "./unoTranscriptionStream.ts";

class FakeWebSocket implements TranscriptionWebSocketLike {
  readyState = 1;
  readonly sent: Array<string | Uint8Array> = [];
  closed = false;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { readonly code?: number; readonly reason?: string }) => void,
  ): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as (event: unknown) => void);
    this.listeners.set(type, list);
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe("stripTranscriptionHallucinations", () => {
  it("strips DimaTorzok standalone and trailing without cutting real bug reports", () => {
    expect(stripTranscriptionHallucinations("Субтитры сделал DimaTorzok")).toBe("");
    expect(stripTranscriptionHallucinations("Проверь деплой. Субтитры создавал DimaTorzok")).toBe(
      "Проверь деплой.",
    );
    expect(stripTranscriptionHallucinations("Продолжение следует...")).toBe("");
    expect(
      stripTranscriptionHallucinations(
        "Пофикси баг про субтитры сделал Дима Торжок в нашей диктовке",
      ),
    ).toBe("Пофикси баг про субтитры сделал Дима Торжок в нашей диктовке");
  });
});

describe("buildUnoTranscriptionStreamUrl", () => {
  it("builds wss stream URL with sample_rate and optional language", () => {
    const ruUrl = buildUnoTranscriptionStreamUrl({
      baseUrl: "https://api.getuno.xyz/v1",
      sampleRate: 16000,
      language: "ru",
    });
    expect(ruUrl).toBe(
      "wss://api.getuno.xyz/v1/audio/transcriptions/stream?sample_rate=16000&language=ru",
    );

    const autoUrl = buildUnoTranscriptionStreamUrl({
      baseUrl: "https://api.getuno.xyz/v1",
      sampleRate: 16000,
      language: "auto",
    });
    expect(autoUrl).toBe("wss://api.getuno.xyz/v1/audio/transcriptions/stream?sample_rate=16000");
  });
});

describe("assembleStreamTranscript", () => {
  it("joins committed segments and trailing partial while stripping hallucinations", () => {
    expect(
      assembleStreamTranscript(["Привет мир.", "Субтитры сделал DimaTorzok"], "как дела"),
    ).toBe("Привет мир. как дела");
  });
});

describe("runUnoTranscriptionStream", () => {
  it("buffers pre-ready audio, streams partials, and finalizes on commit", async () => {
    const fakeWs = new FakeWebSocket();
    let seenHeaders: Readonly<Record<string, string>> = {};
    const events: UnoTranscribeStreamEvent[] = [];

    const stream = runUnoTranscriptionStream({
      apiKey: "uno-secret-key",
      input: { sessionId: "sess-live-1", sampleRate: 16000, language: "ru" },
      wsFactory: (_url, headers) => {
        seenHeaders = headers;
        return fakeWs;
      },
    });

    const runPromise = Effect.runPromise(
      Stream.runForEach(stream, (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    await Effect.runPromise(
      sendUnoAudioChunk({
        sessionId: "sess-live-1",
        audioBase64: Buffer.from([1, 2, 3, 4]).toString("base64"),
      }),
    );
    expect(fakeWs.sent).toHaveLength(0);

    fakeWs.emit("message", {
      data: JSON.stringify({ type: "ready", model: "elevenlabs/scribe-v3-live" }),
    });
    expect(fakeWs.sent).toHaveLength(1);
    expect(fakeWs.sent[0]).toBeInstanceOf(Uint8Array);
    expect(seenHeaders.Authorization).toBe("Bearer uno-secret-key");

    fakeWs.emit("message", { data: JSON.stringify({ type: "partial", text: "привет" }) });
    fakeWs.emit("message", {
      data: JSON.stringify({
        type: "committed",
        text: "Привет, проверь диктовку. Субтитры сделал DimaTorzok",
      }),
    });

    await Effect.runPromise(stopUnoAudioStream({ sessionId: "sess-live-1" }));
    expect(fakeWs.sent[fakeWs.sent.length - 1]).toBe(JSON.stringify({ type: "commit" }));

    fakeWs.emit("message", { data: JSON.stringify({ type: "done" }) });
    await runPromise;

    expect(events.map((e) => e.type)).toEqual(["ready", "partial", "committed", "done"]);
    const done = events[3];
    if (done?.type === "done") {
      expect(done.text).toBe("Привет, проверь диктовку.");
      expect(done.model).toBe("elevenlabs/scribe-v3-live");
    }
  });

  it("signals batch fallback if gateway closes before ready", async () => {
    const fakeWs = new FakeWebSocket();
    const events: UnoTranscribeStreamEvent[] = [];

    const stream = runUnoTranscriptionStream({
      apiKey: "uno-secret-key",
      input: { sessionId: "sess-fallback-1", sampleRate: 16000 },
      wsFactory: () => fakeWs,
    });

    const runPromise = Effect.runPromise(
      Stream.runForEach(stream, (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    fakeWs.emit("close", { code: 1006, reason: "429" });
    await runPromise;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      reason: "gateway",
      fallbackToBatch: true,
    });
  });
});
