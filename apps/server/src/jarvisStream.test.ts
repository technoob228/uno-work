import { describe, expect, it } from "vitest";

import {
  buildJarvisSystemPrompt,
  JarvisDirectiveStreamParser,
  type JarvisStreamEvent,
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
  });
});
