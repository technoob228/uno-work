import { describe, expect, it } from "vitest";

import {
  directiveFromToolCall,
  JarvisProtocolParser,
  type JarvisStreamEvent,
  JarvisToolCallAssembler,
  jarvisToolsFor,
  stripJarvisProtocol,
} from "./jarvisProtocol.ts";

function streamCharByChar(text: string): JarvisStreamEvent[] {
  const parser = new JarvisProtocolParser({ defaultBotId: "cooper" });
  const events: JarvisStreamEvent[] = [];
  for (const ch of text) events.push(...parser.push(ch));
  events.push(...parser.flush());
  return events;
}

function textOf(events: readonly JarvisStreamEvent[]): string {
  return events
    .filter((e): e is Extract<JarvisStreamEvent, { type: "delta" }> => e.type === "delta")
    .map((e) => e.text)
    .join("");
}

function directivesOf(events: readonly JarvisStreamEvent[]) {
  return events.flatMap((e) => (e.type === "directive" ? [e.directive] : []));
}

const GMAIL_ACTION = {
  kind: "action",
  action: {
    type: "open_url",
    url: "https://mail.google.com",
    reason: "Пользователь просит открыть почту",
  },
};

describe("tolerant text protocol (old-format output still executes)", () => {
  it("phrase then @ACTION on the same line (Misha's screenshot)", () => {
    const raw =
      'Открою Gmail сейчас: @ACTION {"type":"open_url","url":"https://mail.google.com","reason":"Пользователь просит открыть почту"}';
    const events = streamCharByChar(raw);
    expect(directivesOf(events)).toEqual([GMAIL_ACTION]);
    expect(textOf(events)).not.toContain("@ACTION");
    expect(textOf(events)).not.toContain("{");
    expect(stripJarvisProtocol(raw).text).toBe("Открою Gmail сейчас");
  });

  it("@ACTION with the JSON on the next line", () => {
    const raw =
      'Сейчас открою почту.\n@ACTION\n{"type":"open_url","url":"https://mail.google.com","reason":"Пользователь просит открыть почту"}\nГотово.';
    const events = streamCharByChar(raw);
    expect(directivesOf(events)).toEqual([GMAIL_ACTION]);
    expect(textOf(events).replace(/\s+/g, " ").trim()).toBe("Сейчас открою почту. Готово.");
  });

  it("@ACTION with fenced JSON, and a bare fenced action without a marker", () => {
    const fenced =
      'Открываю.\n@ACTION\n```json\n{"type":"open_url","url":"https://mail.google.com","reason":"Пользователь просит открыть почту"}\n```\n';
    expect(directivesOf(streamCharByChar(fenced))).toEqual([GMAIL_ACTION]);
    expect(stripJarvisProtocol(fenced).text).toBe("Открываю.");

    const bare =
      'Открываю почту.\n```json\n{"type":"open_url","url":"https://mail.google.com","expect":{"url":"mail.google.com"}}\n```';
    const events = streamCharByChar(bare);
    expect(directivesOf(events)).toEqual([
      {
        kind: "action",
        action: { type: "open_url", url: "https://mail.google.com" },
        expect: { url: "mail.google.com" },
      },
    ]);
    expect(textOf(events).trim()).toBe("Открываю почту.");
  });

  it("keeps ordinary code blocks and JSON that is not ours as text", () => {
    const raw = 'Запусти:\n```bash\ngit status\n```\nи пришли {"a":1}.';
    const result = stripJarvisProtocol(raw);
    expect(result.directives).toEqual([]);
    expect(result.text).toContain("```bash\ngit status\n```");
    expect(result.text).toContain('{"a":1}');
  });

  it("parses @PLAN with expects, @DELEGATE, @OPEN_WORK, @VISUAL and @CARD anywhere", () => {
    const raw = [
      'Делаю. @PLAN {"goal":"почта","done":false,"steps":[{"do":"open_app","app":"Google Chrome","expect":{"app":"Chrome"}},{"do":"open_url","url":"https://mail.google.com","expect":"Compose"}]}',
      '@DELEGATE {"botId":"uno","task":"Проверить деплой"}',
      'И ещё @OPEN_WORK {"focus":"panel"} и @VISUAL {"kind":"diagram","title":"Схема","html":"<svg></svg>"}',
      '@CARD {"kind":"choice","question":"Какая почта?","options":["Gmail","Яндекс"]}',
    ].join("\n");
    const events = streamCharByChar(raw);
    const directives = directivesOf(events);
    expect(directives[0]).toEqual({
      kind: "plan",
      goal: "почта",
      done: false,
      steps: [
        { action: { type: "open_app", app: "Google Chrome" }, expect: { app: "Chrome" } },
        {
          action: { type: "open_url", url: "https://mail.google.com" },
          expect: { element: "Compose" },
        },
      ],
    });
    expect(directives[1]).toEqual({ kind: "delegate", botId: "uno", task: "Проверить деплой" });
    expect(directives[2]).toEqual({ kind: "open_work", botId: "cooper", focus: "panel" });
    expect(directives[3]).toMatchObject({ kind: "visual", visualKind: "diagram", title: "Схема" });
    expect(events.some((e) => e.type === "card")).toBe(true);
    const text = textOf(events);
    expect(text).not.toMatch(/@[A-Z]/);
    expect(text).not.toContain("{");
  });

  it("drops a cut-off marker instead of showing half-JSON", () => {
    const events = streamCharByChar('Открою: @ACTION {"type":"open_url","url":"https://ma');
    expect(directivesOf(events)).toEqual([]);
    expect(textOf(events)).toBe("Открою: ");
  });

  it("does not hold back ordinary @mentions and emails", () => {
    expect(stripJarvisProtocol("Напиши на hello@getuno.xyz или @get_uno_support").text).toBe(
      "Напиши на hello@getuno.xyz или @get_uno_support",
    );
  });

  it("cleans old saved replies and action records", () => {
    expect(
      stripJarvisProtocol(
        'Открою Gmail: @ACTION {"type":"open_url","url":"https://mail.google.com"} [Executed on Mac: Opened mail.google.com -> OK]',
      ).text,
    ).toBe("Открою Gmail");
  });
});

describe("native tool calls", () => {
  it("assembles streamed tool-call fragments and converts them to directives", () => {
    const asm = new JarvisToolCallAssembler();
    expect(
      asm.push([{ index: 0, function: { name: "open_", arguments: '{"url":"https://mail.' } }]),
    ).toEqual([]);
    expect(
      asm.push([
        {
          index: 0,
          function: { name: "url", arguments: 'google.com","expect":{"url":"mail.google.com"}}' },
        },
      ]),
    ).toEqual([]);
    const ready = asm.push([{ index: 1, function: { name: "converse", arguments: "{}" } }]);
    expect(ready).toEqual([
      {
        name: "open_url",
        args: '{"url":"https://mail.google.com","expect":{"url":"mail.google.com"}}',
      },
    ]);
    expect(asm.finish()).toEqual([{ name: "converse", args: "{}" }]);

    expect(
      directiveFromToolCall(ready[0]!.name, ready[0]!.args, { defaultBotId: "cooper" }),
    ).toEqual({
      kind: "action",
      action: { type: "open_url", url: "https://mail.google.com" },
      expect: { url: "mail.google.com" },
    });
    expect(directiveFromToolCall("converse", "{}", { defaultBotId: "cooper" })).toEqual({
      kind: "converse",
    });
  });

  it("maps click/run_shell/finish/start_microthread/show_visual tools", () => {
    const d = { defaultBotId: "cooper" };
    expect(directiveFromToolCall("click", { target: "Send", irreversible: true }, d)).toEqual({
      kind: "action",
      action: { type: "click_element", target: "Send", confirm: true },
    });
    expect(
      directiveFromToolCall("run_shell", { command: "git status -s", cwd: "~/uno-project" }, d),
    ).toEqual({
      kind: "action",
      action: { type: "run_shell", command: "git status -s", cwd: "~/uno-project" },
    });
    expect(
      directiveFromToolCall(
        "finish",
        { summary: "Открыл Gmail — просит войти.", needs_human: "sign_in" },
        d,
      ),
    ).toEqual({ kind: "finish", summary: "Открыл Gmail — просит войти.", needsHuman: "sign_in" });
    expect(directiveFromToolCall("start_microthread", { task: "Разобрать логи nl-2" }, d)).toEqual({
      kind: "delegate",
      botId: "cooper",
      task: "Разобрать логи nl-2",
    });
    expect(
      directiveFromToolCall("show_visual", { kind: "image", title: "Кот", prompt: "кот" }, d),
    ).toMatchObject({
      kind: "visual",
      visualKind: "image",
      title: "Кот",
      prompt: "кот",
      botId: "cooper",
    });
    expect(directiveFromToolCall("unknown_tool", {}, d)).toBeNull();
  });

  it("offers only the tools a mode can use", () => {
    const names = (tools: ReturnType<typeof jarvisToolsFor>) => tools.map((t) => t.function.name);
    const route = names(jarvisToolsFor("route", { canControlMac: true, hasBots: true }));
    expect(route).toContain("converse");
    expect(route).toContain("look_again");
    expect(route).not.toContain("click");
    expect(route).not.toContain("finish");
    const plan = names(jarvisToolsFor("plan", { canControlMac: true, hasBots: true }));
    expect(plan).toContain("click");
    expect(plan).toContain("finish");
    expect(plan).not.toContain("converse");
    // The app's own commands (app_*) come on top when routing: jarvisAppCommands.test.ts.
    expect(
      names(jarvisToolsFor("route", { canControlMac: false, hasBots: false })).filter(
        (name) => !name.startsWith("app_"),
      ),
    ).toEqual(["open_in_uno_work", "show_visual"]);
  });
});
