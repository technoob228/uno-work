import { describe, expect, it } from "vitest";

import {
  AUDIO_FALLBACK_JARVIS_MODEL,
  buildJarvisSystemPrompt,
  cleanTranscriptText,
  DEFAULT_JARVIS_MODEL,
  JarvisDirectiveStreamParser,
  type JarvisStreamEvent,
  streamJarvisGateway,
} from "./jarvisStream.ts";

describe("JarvisDirectiveStreamParser", () => {
  it("streams @ANSWER prose incrementally with zero buffering after header", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("@ANS"),
      ...parser.push("WER\nСемнадцать "),
      ...parser.push("на четыре — 68."),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "directive", directive: { kind: "answer" } },
      { type: "delta", text: "Семнадцать " },
      { type: "delta", text: "на четыре — 68." },
    ]);
  });

  it("extracts @TRANSCRIPT and @DELEGATE for named bot orchestration", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "uno",
      expectTranscript: true,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("@TRANSCRIPT 00:00 Скажи Куперу проверить деплой 00:02\n"),
      ...parser.push(
        '@DELEGATE {"botId":"cooper","task":"Проверить деплой","screenSummary":"Terminal open"}\nПередал Куперу — уже смотрит.',
      ),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "transcript", text: "Скажи Куперу проверить деплой" },
      {
        type: "directive",
        directive: {
          kind: "delegate",
          botId: "cooper",
          task: "Проверить деплой",
          screenSummary: "Terminal open",
        },
      },
      { type: "delta", text: "Передал Куперу — уже смотрит." },
    ]);
  });

  it("parses @ACTION directives with confirmation flags", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push(
        '@ACTION {"type":"click_element","target":"Send","app":"Telegram","confirm":true,"reason":"Sends message"}\nНажму кнопку Send — подтвердить?',
      ),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      {
        type: "directive",
        directive: {
          kind: "action",
          action: {
            type: "click_element",
            target: "Send",
            app: "Telegram",
            confirm: true,
            reason: "Sends message",
          },
        },
      },
      { type: "delta", text: "Нажму кнопку Send — подтвердить?" },
    ]);
  });

  it("parses Section 3.2 @PLAN directives with mixed safe and irreversible steps", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push(
        '@PLAN {"plan_id":"p1","app":"Mail","steps":[{"do":"focus_app","app":"Mail"},{"do":"press","target":{"role":"button","name":"Reply"}},{"do":"type","text":"Ок"},{"do":"press","target":{"role":"button","name":"Send"},"risk":"irreversible"}]}\nОтвечу на письмо и спрошу перед отправкой.',
      ),
      ...parser.flush(),
    ];
    expect(events[0]).toEqual({
      type: "directive",
      directive: {
        kind: "plan",
        plan: {
          planId: "p1",
          app: "Mail",
          steps: [
            { type: "focus_window", app: "Mail" },
            { type: "click_element", target: "Reply", role: "button", app: "Mail" },
            { type: "type_text", text: "Ок", app: "Mail" },
            { type: "click_element", target: "Send", role: "button", app: "Mail", confirm: true },
          ],
        },
      },
    });
    expect(events[1]).toEqual({
      type: "delta",
      text: "Отвечу на письмо и спрошу перед отправкой.",
    });
  });

  it("merges multi-line voice transcript before @ANSWER without leaking into delta", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: true,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("00:00 what is 9 times 6\n00:02 reply with just the number\n\n@ANSWER\n54"),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "transcript", text: "what is 9 times 6 reply with just the number" },
      { type: "directive", directive: { kind: "answer" } },
      { type: "delta", text: "54" },
    ]);
  });

  it("handles voice responses where @TRANSCRIPT is on its own line before the text", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: true,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("@TRANSCRIPT\nWhat is 9 times 6?\n@ANSWER\n54"),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "transcript", text: "What is 9 times 6?" },
      { type: "directive", directive: { kind: "answer" } },
      { type: "delta", text: "54" },
    ]);
  });

  it("handles voice responses where line 1 omits @TRANSCRIPT before @ANSWER", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: true,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("What is 9 times 6?\n@ANSWER\n54"),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "transcript", text: "What is 9 times 6?" },
      { type: "directive", directive: { kind: "answer" } },
      { type: "delta", text: "54" },
    ]);
  });

  it("falls back immediately to @ANSWER if model omits directive prefix", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push("Привет"),
      ...parser.push(", всё чисто!"),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { type: "directive", directive: { kind: "answer" } },
      { type: "delta", text: "Привет" },
      { type: "delta", text: ", всё чисто!" },
    ]);
  });
});

describe("buildJarvisSystemPrompt", () => {
  it("injects bots, active tasks, needsYou, frontmost Mac app, and orchestrator state", () => {
    const prompt = buildJarvisSystemPrompt(
      {
        activeBotId: "cooper",
        activeBotName: "Cooper",
        frontmostApp: "Safari",
        frontmostWindowTitle: "PR #42",
        canControlMac: true,
        bots: [
          { id: "cooper", name: "Cooper", runningCount: 1, waitingCount: 0 },
          { id: "uno", name: "Uno", runningCount: 0, waitingCount: 1 },
        ],
        activeTasks: [{ botId: "cooper", botName: "Cooper", title: "Deploy staging", status: "running" }],
        needsYou: [{ botId: "uno", botName: "Uno", title: "Approve DNS", status: "waiting" }],
        orchestratorState: "Microthread #7 paused on DNS check",
      },
      { hasAudio: true, hasImage: false },
    );
    expect(prompt).toContain("@TRANSCRIPT");
    expect(prompt).toContain("@ACTION");
    expect(prompt).toContain("Safari (PR #42)");
    expect(prompt).toContain("Deploy staging");
    expect(prompt).toContain("Approve DNS");
    expect(prompt).toContain("Microthread #7 paused on DNS check");
    expect(prompt).toContain("https://mail.google.com");
  });
});

describe("Jarvis @CARD & two-stage STT", () => {
  it("parses @CARD choice and report lines right after @ANSWER", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const events: JarvisStreamEvent[] = [
      ...parser.push(
        '@ANSWER\n@CARD {"kind":"choice","id":"c1","question":"Какую почту открыть?","options":[{"label":"Gmail","recommended":true},{"label":"Яндекс Почта"}]}\nВыбери почту ниже.',
      ),
      ...parser.flush(),
    ];
    expect(events[0]).toEqual({ type: "directive", directive: { kind: "answer" } });
    expect(events[1]).toEqual({
      type: "card",
      card: {
        kind: "choice",
        id: "c1",
        question: "Какую почту открыть?",
        options: [{ label: "Gmail", recommended: true }, { label: "Яндекс Почта" }],
      },
    });
    expect(events[2]).toEqual({ type: "delta", text: "Выбери почту ниже." });
  });

  it("extracts @CARD emitted inline after prose without leaking JSON even when streamed char-by-char", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const payload =
      '@ANSWER\nПиши на test@gmail.com или выбери вариант: @CARD {"kind":"choice","id":"c2","question":"Что дальше?","options":[{"label":"Один"},{"label":"Два"}]}\nГотово.';
    const events: JarvisStreamEvent[] = [];
    for (const ch of payload) {
      events.push(...parser.push(ch));
    }
    events.push(...parser.flush());

    const cards = events.filter((e) => e.type === "card");
    const prose = events
      .filter((e): e is Extract<JarvisStreamEvent, { type: "delta" }> => e.type === "delta")
      .map((e) => e.text)
      .join("");

    expect(cards).toHaveLength(1);
    expect(cards[0]).toEqual({
      type: "card",
      card: {
        kind: "choice",
        id: "c2",
        question: "Что дальше?",
        options: [{ label: "Один" }, { label: "Два" }],
      },
    });
    expect(prose).toContain("test@gmail.com");
    expect(prose).toContain("Готово.");
    expect(prose).not.toContain("@CARD");
    expect(prose).not.toContain('"kind"');
  });

  it("uses two-stage Whisper STT before streaming text to DEFAULT_JARVIS_MODEL", async () => {
    const seenUrls: string[] = [];
    const seenModels: string[] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.endsWith("/audio/transcriptions")) {
        return new Response(JSON.stringify({ text: "Открой почту в браузере" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      seenModels.push(parsedBody.model ?? "");
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: '@PLAN {"goal":"Open mail","done":true,"steps":[{"do":"open_url","url":"https://mail.google.com"}]}\nОткрываю Gmail.' } }] })}`,
        "data: [DONE]",
      ].join("\n\n") + "\n\n";
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const events: JarvisStreamEvent[] = [];
    const dec = new TextDecoder();
    for await (const chunk of streamJarvisGateway({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test-key",
      payload: {
        audioBase64: Buffer.from("fake-wav").toString("base64"),
        audioMimeType: "audio/wav",
        context: { activeBotId: "cooper", canControlMac: true },
      },
      fetchImpl: mockFetch,
    })) {
      const line = dec.decode(chunk).trim();
      if (line.startsWith("data:")) {
        events.push(JSON.parse(line.slice(5).trim()) as JarvisStreamEvent);
      }
    }

    expect(seenUrls[0]).toContain("/audio/transcriptions");
    expect(seenUrls[1]).toContain("/chat/completions");
    expect(seenModels[0]).toBe(DEFAULT_JARVIS_MODEL);
    expect(events[0]?.type).toBe("transcript");
    if (events[0]?.type === "transcript") {
      expect(events[0].text).toBe("Открой почту в браузере");
      expect(typeof events[0].sttMs).toBe("number");
    }
    const done = events.find((e) => e.type === "done");
    expect(done?.type).toBe("done");
    if (done?.type === "done") {
      expect(typeof done.sttMs).toBe("number");
    }
  });

  it("falls back to direct multimodal audio when /audio/transcriptions fails", async () => {
    const seenModels: string[] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/audio/transcriptions")) {
        return new Response("upstream down", { status: 502 });
      }
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      seenModels.push(parsedBody.model ?? "");
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "@TRANSCRIPT Привет\n@ANSWER\nПривет!" } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const events: JarvisStreamEvent[] = [];
    const dec = new TextDecoder();
    for await (const chunk of streamJarvisGateway({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test-key",
      payload: {
        audioBase64: Buffer.from("fake-wav").toString("base64"),
        audioMimeType: "audio/wav",
        context: { activeBotId: "cooper" },
      },
      fetchImpl: mockFetch,
    })) {
      const line = dec.decode(chunk).trim();
      if (line.startsWith("data:")) {
        events.push(JSON.parse(line.slice(5).trim()) as JarvisStreamEvent);
      }
    }

    expect(seenModels[0]).toBe(AUDIO_FALLBACK_JARVIS_MODEL);
    expect(AUDIO_FALLBACK_JARVIS_MODEL).toBe("google/gemini-3.1-flash");
    expect(events.some((e) => e.type === "transcript" && e.text === "Привет")).toBe(true);
    expect(events.some((e) => e.type === "delta" && e.text === "Привет!")).toBe(true);
  });

  it("preserves spoken clock times like 10:30 while stripping bracketed and 00:xx audio timestamps", () => {
    expect(cleanTranscriptText("Поставь встречу на 10:30")).toBe("Поставь встречу на 10:30");
    expect(cleanTranscriptText("[00:00] Поставь встречу на 10:30 и 14:00 [00:04]")).toBe(
      "Поставь встречу на 10:30 и 14:00",
    );
    expect(cleanTranscriptText("00:00 Скажи Куперу проверить деплой 00:02")).toBe(
      "Скажи Куперу проверить деплой",
    );
    expect(cleanTranscriptText("Разбуди меня в 00:30")).toBe("Разбуди меня в 00:30");
  });

  it("parses multi-hand parallel directives (@PLAN with highlight_element + run_shell AND @DELEGATE + @OPEN_WORK + @VISUAL)", () => {
    const parser = new JarvisDirectiveStreamParser({
      defaultBotId: "cooper",
      expectTranscript: false,
    });
    const streamText = [
      '@PLAN {"plan_id":"p4","done":true,"steps":[{"do":"highlight_element","app":"Safari","target":"Settings","label":"Настройки здесь","durationMs":9000},{"do":"run_shell","command":"git status -s"}]}',
      '@DELEGATE {"botId":"cooper","task":"Review the failing CI workflow"}',
      '@OPEN_WORK {"botId":"cooper","focus":"panel","reason":"Show live diagram"}',
      '@VISUAL {"id":"v1","kind":"diagram","title":"4-hand router","html":"<svg><rect width=\\"10\\" height=\\"10\\"/></svg>","openWork":true}',
      "Подсветил настройки, проверил локальный git и отдал CI Куперу.",
    ].join("\n");

    const events = [...parser.push(streamText), ...parser.flush()];
    const directives = events
      .filter((e): e is Extract<JarvisStreamEvent, { type: "directive" }> => e.type === "directive")
      .map((e) => e.directive);
    const prose = events
      .filter((e): e is Extract<JarvisStreamEvent, { type: "delta" }> => e.type === "delta")
      .map((e) => e.text)
      .join("");

    expect(directives).toHaveLength(4);
    expect(directives[0]).toEqual({
      kind: "plan",
      plan: {
        planId: "p4",
        done: true,
        steps: [
          {
            type: "highlight_element",
            app: "Safari",
            target: "Settings",
            label: "Настройки здесь",
            durationMs: 9000,
          },
          {
            type: "run_shell",
            command: "git status -s",
          },
        ],
      },
    });
    expect(directives[1]).toEqual({
      kind: "delegate",
      botId: "cooper",
      task: "Review the failing CI workflow",
    });
    expect(directives[2]).toEqual({
      kind: "open_work",
      botId: "cooper",
      focus: "panel",
      reason: "Show live diagram",
    });
    expect(directives[3]).toEqual({
      kind: "visual",
      id: "v1",
      visualKind: "diagram",
      title: "4-hand router",
      html: '<svg><rect width="10" height="10"/></svg>',
      openWork: true,
      botId: "cooper",
    });
    expect(prose).toBe("Подсветил настройки, проверил локальный git и отдал CI Куперу.");
  });

  it("prompt teaches 4-hand parallel routing, run_shell, highlight_element, @OPEN_WORK, @VISUAL without forbidding shell", () => {
    const prompt = buildJarvisSystemPrompt(
      { activeBotId: "cooper", activeBotName: "Cooper", canControlMac: true },
      { hasAudio: false, hasImage: false },
    );
    expect(prompt).toContain("run_shell");
    expect(prompt).toContain("highlight_element");
    expect(prompt).toContain("@OPEN_WORK");
    expect(prompt).toContain("@VISUAL");
    expect(prompt).not.toContain("NEVER target Terminal/shell");
  });
});
