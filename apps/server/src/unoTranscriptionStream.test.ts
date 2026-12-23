import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { describe, expect, it, vi } from "@effect/vitest";
import type { UnoTranscribeStreamEvent } from "@t3tools/contracts";
import { Effect, Stream } from "effect";

import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";
import { stripTranscriptionHallucinations } from "./unoTranscription.ts";
import {
  assembleStreamTranscript,
  buildOpenRouterTranscriptionStreamUrl,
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

  it("a credit is a capitalised name and nothing after it; real speech stays (review 18.12)", () => {
    expect(stripTranscriptionHallucinations("Корректор А. Егорова")).toBe("");
    expect(stripTranscriptionHallucinations("Цены растут. Редактор субтитров А. Синицына")).toBe(
      "Цены растут.",
    );
    expect(stripTranscriptionHallucinations("Subtitles by Amara Community")).toBe("");
    for (const speech of [
      "Корректор нашёл три ошибки в договоре. Исправь их.",
      "Корректор нашёл ошибку.",
      "Subtitles by default are off in the player.",
      "Редактор субтитров тормозит, посмотри почему.",
    ]) {
      expect(stripTranscriptionHallucinations(speech)).toBe(speech);
    }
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

describe("buildOpenRouterTranscriptionStreamUrl", () => {
  it("builds wss OpenRouter realtime URL for elevenlabs/scribe-v3-live", () => {
    const url = buildOpenRouterTranscriptionStreamUrl({
      baseUrl: "https://openrouter.ai/api/v1",
      sampleRate: 16000,
      language: "ru-RU",
    });
    const parsed = new URL(url);
    expect(parsed.protocol).toBe("wss:");
    expect(parsed.host).toBe("openrouter.ai");
    expect(parsed.pathname).toBe("/api/alpha/realtime");
    expect(parsed.searchParams.get("model")).toBe("elevenlabs/scribe-v3-live");
    expect(parsed.searchParams.get("audio_format")).toBe("pcm_16000");
    expect(parsed.searchParams.get("commit_strategy")).toBe("vad");
    expect(parsed.searchParams.get("filter_background_audio")).toBe("true");
    expect(parsed.searchParams.get("language_code")).toBe("ru");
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
  it("buffers pre-ready audio, streams partials, and finalizes on commit (Uno Gateway)", async () => {
    const fakeWs = new FakeWebSocket();
    let seenHeaders: Readonly<Record<string, string>> = {};
    let resolveConnected!: () => void;
    const connected = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    const events: UnoTranscribeStreamEvent[] = [];

    const stream = runUnoTranscriptionStream({
      apiKey: "uno-secret-key",
      input: { sessionId: "sess-live-1", sampleRate: 16000, language: "ru" },
      wsFactory: (_url, headers) => {
        seenHeaders = headers;
        resolveConnected();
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
    await connected;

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

  // Used to end as an empty "done": the person's words were lost as "Didn't hear anything".
  // A draft alone used to be sent as the whole phrase: "Look at the..." and nothing after it.
  it.each([
    "no answer after the commit",
    "no answer after the commit, a draft is on screen",
    "the connection drops after the commit",
  ])(
    "without the final words, hands the recording over to be heard whole: %s",
    async (what) => {
      vi.useFakeTimers();
      try {
        const fakeWs = new FakeWebSocket();
        const sessionId = `sess-late-${what.length}`;
        const events: UnoTranscribeStreamEvent[] = [];
        const run = Effect.runPromise(
          Stream.runForEach(
            runUnoTranscriptionStream({
              apiKey: "uno-secret-key",
              input: { sessionId, sampleRate: 16000 },
              wsFactory: () => fakeWs,
            }),
            (event) => Effect.sync(() => void events.push(event)),
          ),
        );
        await vi.advanceTimersByTimeAsync(10);
        fakeWs.emit("message", { data: JSON.stringify({ type: "ready", model: "live" }) });
        if (what.endsWith("a draft is on screen")) {
          fakeWs.emit("message", { data: JSON.stringify({ type: "partial", text: "Look at the" }) });
        }
        await Effect.runPromise(stopUnoAudioStream({ sessionId }));
        if (what.startsWith("no answer")) await vi.advanceTimersByTimeAsync(4_000);
        else fakeWs.emit("close", {});
        await vi.advanceTimersByTimeAsync(10);
        await run;
        expect(events.at(-1)).toMatchObject({ type: "error", fallbackToBatch: true });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("speaks OpenRouter Realtime Scribe v3 Live protocol when isOpenRouter is true", async () => {
    const fakeWs = new FakeWebSocket();
    let seenUrl = "";
    let seenHeaders: Readonly<Record<string, string>> = {};
    let resolveConnected!: () => void;
    const connected = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    const events: UnoTranscribeStreamEvent[] = [];

    const stream = runUnoTranscriptionStream({
      apiKey: "sk-or-test-key",
      baseUrl: "https://openrouter.ai/api/v1",
      isOpenRouter: true,
      input: { sessionId: "sess-or-1", sampleRate: 16000 },
      wsFactory: (url, headers) => {
        seenUrl = url;
        seenHeaders = headers;
        resolveConnected();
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
    await connected;

    expect(seenUrl).toContain("wss://openrouter.ai/api/alpha/realtime");
    expect(seenUrl).toContain("model=elevenlabs%2Fscribe-v3-live");
    expect(seenHeaders.Authorization).toBe("Bearer sk-or-test-key");

    await Effect.runPromise(
      sendUnoAudioChunk({
        sessionId: "sess-or-1",
        audioBase64: Buffer.from([10, 20, 30, 40]).toString("base64"),
      }),
    );
    expect(fakeWs.sent).toHaveLength(0);

    fakeWs.emit("message", { data: JSON.stringify({ message_type: "session_started" }) });
    expect(fakeWs.sent).toHaveLength(1);
    const firstChunk = JSON.parse(String(fakeWs.sent[0])) as Record<string, unknown>;
    expect(firstChunk).toEqual({
      message_type: "input_audio_chunk",
      audio_base_64: Buffer.from([10, 20, 30, 40]).toString("base64"),
      sample_rate: 16000,
      commit: false,
    });

    fakeWs.emit("message", { data: JSON.stringify({ message_type: "openrouter.keepalive" }) });
    fakeWs.emit("message", {
      data: JSON.stringify({ message_type: "partial_transcript", text: "поставь встречу" }),
    });

    await Effect.runPromise(stopUnoAudioStream({ sessionId: "sess-or-1" }));
    const commitMsg = JSON.parse(String(fakeWs.sent[fakeWs.sent.length - 1])) as Record<
      string,
      unknown
    >;
    expect(commitMsg).toEqual({
      message_type: "input_audio_chunk",
      audio_base_64: "",
      sample_rate: 16000,
      commit: true,
    });

    // The provider says the final phrase twice: plain, then with word times.
    for (const message_type of ["committed_transcript", "committed_transcript_with_timestamps"]) {
      fakeWs.emit("message", {
        data: JSON.stringify({ message_type, text: "Поставь встречу на 10:30" }),
      });
    }
    await runPromise;

    expect(events.map((e) => e.type)).toEqual(["ready", "partial", "committed", "done"]);
    const done = events[3];
    if (done?.type === "done") {
      expect(done.text).toBe("Поставь встречу на 10:30");
      expect(done.model).toBe("elevenlabs/scribe-v3-live");
    }
  });

  it("signals batch fallback if gateway closes before ready", async () => {
    const fakeWs = new FakeWebSocket();
    let resolveConnected!: () => void;
    const connected = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    const events: UnoTranscribeStreamEvent[] = [];

    const stream = runUnoTranscriptionStream({
      apiKey: "uno-secret-key",
      input: { sessionId: "sess-fallback-1", sampleRate: 16000 },
      wsFactory: () => {
        resolveConnected();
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
    await connected;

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

describe("resolveUnoGatewayCredentials", () => {
  it("never takes the person's own OPENROUTER_API_KEY", () => {
    const names = [
      "OPENROUTER_API_KEY",
      "UNO_WORK_STAGE_GATEWAY_CONFIG_FILE",
      "UNO_GATEWAY_API_KEY",
    ] as const;
    const before = names.map((name) => process.env[name]);
    try {
      for (const name of names) delete process.env[name];
      process.env["OPENROUTER_API_KEY"] = "sk-or-theirs";
      expect(resolveUnoGatewayCredentials("")).toBeNull();
    } finally {
      names.forEach((name, index) => {
        const value = before[index];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
    }
  });

  it("resolves OpenRouter stage gateway config file when settings.uno.apiKey is empty", () => {
    const tmpFile = Path.join(OS.tmpdir(), `uno-stage-gw-${Date.now()}.json`);
    const prevEnv = process.env["UNO_WORK_STAGE_GATEWAY_CONFIG_FILE"];
    try {
      FS.writeFileSync(
        tmpFile,
        JSON.stringify({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-stage-test" }),
        "utf8",
      );
      process.env["UNO_WORK_STAGE_GATEWAY_CONFIG_FILE"] = tmpFile;
      const creds = resolveUnoGatewayCredentials("");
      expect(creds).toEqual({
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-stage-test",
        isOpenRouter: true,
      });
    } finally {
      if (prevEnv === undefined) {
        delete process.env["UNO_WORK_STAGE_GATEWAY_CONFIG_FILE"];
      } else {
        process.env["UNO_WORK_STAGE_GATEWAY_CONFIG_FILE"] = prevEnv;
      }
      FS.rmSync(tmpFile, { force: true });
    }
  });
});
