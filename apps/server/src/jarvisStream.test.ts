import type { JarvisStreamEvent } from "@t3tools/shared/jarvisProtocol";
import { describe, expect, it } from "vitest";

import {
  buildJarvisSystemPrompt,
  DEFAULT_JARVIS_MODEL,
  type JarvisStreamRequestPayload,
  LIVE_JARVIS_MODEL,
  PLANNER_JARVIS_MODEL,
  streamJarvisGateway,
} from "./jarvisStream.ts";

function sse(chunks: readonly unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function contentChunk(text: string) {
  return { choices: [{ delta: { content: text } }] };
}

function toolChunk(index: number, name: string | null, args: string) {
  return {
    choices: [
      {
        delta: {
          tool_calls: [{ index, function: { ...(name ? { name } : {}), arguments: args } }],
        },
      },
    ],
  };
}

async function run(
  payload: JarvisStreamRequestPayload,
  fetchImpl: typeof fetch,
): Promise<JarvisStreamEvent[]> {
  const decoder = new TextDecoder();
  const events: JarvisStreamEvent[] = [];
  for await (const bytes of streamJarvisGateway({
    baseUrl: "https://gateway.test/v1",
    apiKey: "k",
    payload,
    fetchImpl,
  })) {
    for (const line of decoder.decode(bytes).split("\n")) {
      if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)) as JarvisStreamEvent);
    }
  }
  return events;
}

const CONTEXT = {
  activeBotId: "cooper",
  activeBotName: "Cooper",
  canControlMac: true,
  accessibilityGranted: true,
  screenGranted: true,
  frontmostApp: "Google Chrome",
  frontmostWindowTitle: "New Tab",
  bots: [{ id: "cooper", name: "Cooper" }],
  actionJournal: ["✓ Opened mail.google.com — window: Gmail"],
};

describe("streamJarvisGateway", () => {
  it("route turn: native tool calls become directives, the phrase streams as text", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sse([
        contentChunk("Открываю "),
        contentChunk("почту…"),
        toolChunk(0, "open_url", '{"url":"https://mail.google.com",'),
        toolChunk(0, null, '"expect":{"url":"mail.google.com"}}'),
      ]);
    }) as unknown as typeof fetch;

    const events = await run({ text: "зайди на мою почту", context: CONTEXT }, fetchImpl);
    expect(requests[0]?.["model"]).toBe(DEFAULT_JARVIS_MODEL);
    // The router must not spend its budget thinking (it then returned no tool call at all).
    expect(requests[0]?.["reasoning"]).toEqual({ enabled: false });
    const toolNames = ((requests[0]?.["tools"] ?? []) as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    expect(toolNames).toContain("converse");
    expect(toolNames).toContain("open_url");
    expect(toolNames).not.toContain("finish");

    const text = events.flatMap((e) => (e.type === "delta" ? [e.text] : [])).join("");
    expect(text).toBe("Открываю почту…");
    expect(events.filter((e) => e.type === "directive")).toEqual([
      {
        type: "directive",
        directive: {
          kind: "action",
          action: { type: "open_url", url: "https://mail.google.com" },
          expect: { url: "mail.google.com" },
        },
      },
    ]);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("old-format @ACTION after a phrase still executes and never reaches the text", async () => {
    const fetchImpl = (async () =>
      sse([
        contentChunk("Открою Gmail сейчас: @ACT"),
        contentChunk('ION {"type":"open_url","url":"https://mail.google.com","reason":"почта"}'),
      ])) as unknown as typeof fetch;
    const events = await run({ text: "открой почту", context: CONTEXT }, fetchImpl);
    const text = events.flatMap((e) => (e.type === "delta" ? [e.text] : [])).join("");
    expect(text).not.toContain("@ACTION");
    expect(text).not.toContain("{");
    expect(events.some((e) => e.type === "directive" && e.directive.kind === "action")).toBe(true);
  });

  it("plan turn uses the Flash planner with the full step tools and the goal journal", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sse([
        toolChunk(
          0,
          "finish",
          '{"summary":"Открыл Gmail — просит войти.","needs_human":"sign_in"}',
        ),
      ]);
    }) as unknown as typeof fetch;
    const events = await run(
      {
        mode: "plan",
        context: CONTEXT,
        continuation: {
          goal: "зайди на мою почту",
          round: 2,
          executedSteps: [
            { summary: "Opened mail.google.com", ok: true, observed: "Google Chrome — Sign in" },
          ],
        },
      },
      fetchImpl,
    );
    const req = requests[0]!;
    expect(req["model"]).toBe(PLANNER_JARVIS_MODEL);
    expect(req["reasoning"]).toBeUndefined();
    const names = (req["tools"] as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    expect(names).toEqual(expect.arrayContaining(["click", "type_text", "finish", "look_again"]));
    expect(names).not.toContain("converse");
    const userMsg = (req["messages"] as Array<{ role: string; content: unknown }>).at(-1)!;
    expect(String(userMsg.content)).toContain("GOAL (the person's words): зайди на мою почту");
    expect(String(userMsg.content)).toContain("screen now: Google Chrome — Sign in");
    expect(events).toContainEqual({
      type: "directive",
      directive: { kind: "finish", summary: "Открыл Gmail — просит войти.", needsHuman: "sign_in" },
    });
  });

  it("voice: Whisper first; if it fails the person gets 'Couldn't hear', never a chat-model guess", async () => {
    const urls: string[] = [];
    const failing = (async (url: string) => {
      urls.push(url);
      return new Response("nope", { status: 502 });
    }) as unknown as typeof fetch;
    const failed = await run(
      { audioBase64: "AAAA", audioMimeType: "audio/wav", context: CONTEXT },
      failing,
    );
    expect(failed).toEqual([
      { type: "error", message: "Couldn't hear that — retry", code: "stt_failed" },
    ]);
    expect(urls.every((u) => u.endsWith("/audio/transcriptions"))).toBe(true);

    const ok = (async (url: string) =>
      url.endsWith("/audio/transcriptions")
        ? Response.json({ text: "открой почту" })
        : sse([toolChunk(0, "converse", "{}")])) as unknown as typeof fetch;
    const heard = await run(
      { audioBase64: "AAAA", audioMimeType: "audio/wav", language: "ru-RU", context: CONTEXT },
      ok,
    );
    expect(heard[0]).toMatchObject({ type: "transcript", text: "открой почту" });
    expect(heard).toContainEqual({ type: "directive", directive: { kind: "converse" } });
  });

  it("no bots reachable: answers itself, no converse tool", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sse([contentChunk("Боты сейчас недоступны, попробую позже.")]);
    }) as unknown as typeof fetch;
    await run({ text: "привет", context: { ...CONTEXT, bots: [] } }, fetchImpl);
    const names = ((requests[0]?.["tools"] ?? []) as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    expect(names).not.toContain("converse");
    expect(
      String(((requests[0]?.["messages"] ?? []) as Array<{ content: unknown }>)[0]?.content),
    ).toContain("bots are unreachable");
  });
});

describe("live brain (stage 2)", () => {
  it("one Sonnet call with low thinking: rules → memory → Board, history as turns, screen + journal + words last", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sse([
        toolChunk(0, "app_browser_open", '{"url":"https://mail.google.com"}'),
        contentChunk("Открыла почту."),
      ]);
    }) as unknown as typeof fetch;
    const events = await run(
      {
        mode: "live",
        text: "открой браузер и зайди на мою почту",
        context: {
          ...CONTEXT,
          recentTurns: [
            { role: "user", text: "привет" },
            { role: "assistant", text: "Привет!" },
          ],
        },
      },
      fetchImpl,
    );
    const body = requests[0]!;
    expect(requests).toHaveLength(1);
    expect(body["model"]).toBe(LIVE_JARVIS_MODEL);
    expect(body["reasoning"]).toEqual({ effort: "low" });
    expect(body).not.toHaveProperty("temperature");
    const messages = body["messages"] as Array<{ role: string; content: unknown }>;
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    const system = String(messages[0]?.content);
    expect(system.indexOf("Правила:")).toBeLessThan(system.indexOf("Память бота"));
    expect(system.indexOf("Память бота")).toBeLessThan(system.indexOf("Доска (сейчас):"));
    expect(system).toContain("если человек просит сделать — делай сам, форму не показывай");
    const last = String(messages.at(-1)?.content);
    expect(last.indexOf("[Экран]")).toBeLessThan(last.indexOf("[Журнал последних действий]"));
    expect(last).toContain("✓ Opened mail.google.com");
    expect(last.trim().endsWith("открой браузер и зайди на мою почту")).toBe(true);
    const names = ((body["tools"] ?? []) as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(["app_browser_open", "app_nav_open", "form_ask", "start_microthread"]),
    );
    expect(names).not.toContain("converse");
    expect(events.filter((e) => e.type === "directive")).toEqual([
      {
        type: "directive",
        directive: {
          kind: "app_command",
          id: "browser.open",
          args: { url: "https://mail.google.com" },
        },
      },
    ]);
  });

  it("form_ask becomes a choice card with the recommended option first", async () => {
    const fetchImpl = (async () =>
      sse([
        toolChunk(
          0,
          "form_ask",
          '{"question":"Сколько дней пробный период?","options":[{"label":"7 дней"},{"label":"14 дней"}]}',
        ),
      ])) as unknown as typeof fetch;
    const events = await run(
      { mode: "live", text: "семь или четырнадцать?", context: CONTEXT },
      fetchImpl,
    );
    const cards = events.flatMap((e) => (e.type === "card" ? [e.card] : []));
    expect(cards).toHaveLength(1);
    expect(JSON.stringify(cards[0])).toContain("7 дней");
  });

  it("the live model's screen rounds keep low thinking and no temperature", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sse([contentChunk("ok")]);
    }) as unknown as typeof fetch;
    await run(
      {
        mode: "plan",
        model: LIVE_JARVIS_MODEL,
        context: CONTEXT,
        continuation: { goal: "почта", round: 1, executedSteps: [], elapsedMs: 900 },
      },
      fetchImpl,
    );
    expect(requests[0]?.["reasoning"]).toEqual({ effort: "low" });
    expect(requests[0]).not.toHaveProperty("temperature");
    // Thinking shares the budget: the screen round must not be cut to the planner's 700.
    expect(requests[0]?.["max_tokens"]).toBe(1_200);
  });
});

describe("buildJarvisSystemPrompt", () => {
  it("route prompt forks to the bot and teaches shortcuts; it does not answer itself", () => {
    const prompt = buildJarvisSystemPrompt(
      { ...CONTEXT, shortcutHints: "Mail: Yandex Mail (https://mail.yandex.ru)" },
      { mode: "route", hasImage: false },
    );
    expect(prompt).toContain("you do NOT answer questions yourself");
    expect(prompt).toContain("converse");
    expect(prompt).toContain("https://mail.google.com");
    expect(prompt).toContain("Mail: Yandex Mail");
    expect(prompt).toContain("✓ Opened mail.google.com");
  });

  it("plan prompt demands expect, finish with needs_human, and hides secrets in the UI list", () => {
    const prompt = buildJarvisSystemPrompt(
      {
        ...CONTEXT,
        axTree: [
          {
            role: "AXTextField",
            name: "Address and search bar",
            value: "mail.google.com",
            path: "0",
          },
          { role: "AXSecureTextField", name: "Password", value: "hunter2", path: "1" },
          {
            role: "AXStaticText",
            name: "token",
            value: "OPENAI_API_KEY=sk-abcdefghijklmnop1234567890",
            path: "2",
          },
        ],
      },
      { mode: "plan", hasImage: true },
    );
    expect(prompt).toContain("`expect`");
    expect(prompt).toContain('needs_human="sign_in"');
    expect(prompt).not.toContain("hunter2");
    expect(prompt).not.toContain("sk-abcdefghijklmnop1234567890");
  });
});
