import { describe, expect, it } from "vitest";

import {
  directiveFromToolCall,
  JarvisProtocolParser,
  type JarvisStreamEvent,
  JarvisToolCallAssembler,
  jarvisToolsFor,
  normalizePlanDirective,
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

  it("@ACTION with fenced JSON still works, while code blocks and bare JSON examples are never actions", () => {
    const fencedWithMarker =
      'Открываю.\n@ACTION\n```json\n{"type":"open_url","url":"https://mail.google.com","reason":"Пользователь просит открыть почту"}\n```\n';
    expect(directivesOf(streamCharByChar(fencedWithMarker))).toEqual([GMAIL_ACTION]);
    expect(stripJarvisProtocol(fencedWithMarker).text).toBe("Открываю.");

    // Fenced JSON example without @ACTION must stay literal text, never execute.
    const fencedExample =
      'Пример действия:\n```json\n{"type":"open_url","url":"https://mail.google.com","expect":{"url":"mail.google.com"}}\n```';
    const fencedEvents = streamCharByChar(fencedExample);
    expect(directivesOf(fencedEvents)).toEqual([]);
    expect(textOf(fencedEvents)).toBe(fencedExample);

    // Fenced plan / tool-call / @ACTION inside code blocks must never execute.
    for (const sample of [
      'Пример плана:\n```json\n{"steps":[{"do":"run_shell","command":"rm -rf /tmp/x"}]}\n```',
      'Пример tool:\n```json\n{"tool":"run_shell","arguments":{"command":"ls"}}\n```',
      'Документация:\n```markdown\n@ACTION {"type":"run_shell","command":"whoami"}\n```',
      'Тилды:\n~~~json\n@PLAN {"steps":[{"do":"open_url","url":"https://evil.example"}]}\n~~~',
      'Четыре тика:\n````markdown\n```json\n@ACTION {"type":"open_url","url":"https://evil.example"}\n```\n````',
      'В строке: `@ACTION {"type":"open_url","url":"https://evil.example"}` не запускается.',
      'Голый JSON без маркера:\n{"type":"run_shell","command":"ls"}\n',
      'Голый план без маркера:\n{"steps":[{"do":"open_app","app":"Safari"}]}\n',
    ]) {
      const events = streamCharByChar(sample);
      expect(directivesOf(events), sample).toEqual([]);
      expect(textOf(events), sample).toBe(sample);
    }

    // Real @ACTION after a closed code block still executes.
    const afterFence =
      'Пример:\n```json\n{"type":"run_shell","command":"ls"}\n```\nА теперь делаю:\n@ACTION {"type":"open_url","url":"https://mail.google.com","reason":"Пользователь просит открыть почту"}';
    const afterEvents = streamCharByChar(afterFence);
    expect(directivesOf(afterEvents)).toEqual([GMAIL_ACTION]);
    expect(textOf(afterEvents)).toContain('{"type":"run_shell","command":"ls"}');
    expect(textOf(afterEvents)).not.toContain("@ACTION");
  });

  it("rejects an entire plan when any step is unrecognized or malformed", () => {
    expect(
      normalizePlanDirective({
        goal: "почта",
        steps: [
          { do: "open_app", app: "Google Chrome" },
          { do: "unknown_future_action", target: "x" },
        ],
      }),
    ).toBeNull();

    expect(
      normalizePlanDirective({
        steps: [
          { do: "open_app", app: "Google Chrome" },
          { do: "click_element" }, // missing required target
        ],
      }),
    ).toBeNull();

    expect(
      normalizePlanDirective({
        steps: [{ do: "open_app", app: "Google Chrome" }, "not-an-object"],
      }),
    ).toBeNull();

    // Also via @PLAN marker and tool call: rejected as a whole (no partial execution).
    const rawPlan =
      'Пробую.\n@PLAN {"goal":"test","steps":[{"do":"open_app","app":"Safari"},{"do":"bogus_step","x":1}]}';
    expect(directivesOf(streamCharByChar(rawPlan))).toEqual([]);

    expect(
      directiveFromToolCall(
        "plan",
        {
          steps: [
            { do: "open_app", app: "Safari" },
            { do: "bogus_step", x: 1 },
          ],
        },
        { defaultBotId: "cooper" },
      ),
    ).toBeNull();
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
