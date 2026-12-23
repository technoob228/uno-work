import { afterEach, describe, expect, it, vi } from "vitest";

import {
  appendActionJournal,
  buildJarvisWorkspaceContext,
  buildPillActivePanel,
  buildQuickBarRecordItems,
  buildSharedBoardOrchestratorSummary,
  buildShortcutHints,
  describeComputerAction,
  frontmostUrlFromAxTree,
  isReadOnlyShellCommand,
  mergeBotAndSessionTurns,
  readActionJournal,
  readPersistedJarvisTurns,
  requiresActionConfirmation,
  resolveDelegatedBot,
  writePersistedJarvisTurns,
} from "./jarvisContract";
import { rememberPersonal } from "../../uno2/personalMessage";
import { plannerReplyFromDirectives } from "./SummonActions";
import { summonVisualToPreviewFile } from "./summonVisualStore";
import type { AccountSharedBoard, BotProfile, ConnectedComputer } from "../../uno2/types";

const BOTS: readonly BotProfile[] = [
  { id: "cooper", name: "Cooper", role: "Operations & coding" } as BotProfile,
  { id: "uno", name: "Uno", role: "Personal assistant" } as BotProfile,
  { id: "seersite", name: "Seersite", role: "Research" } as BotProfile,
];

describe("resolveDelegatedBot", () => {
  it("resolves exact ids, English names, and Russian phonetic names", () => {
    expect(resolveDelegatedBot(BOTS, "cooper", "uno")?.id).toBe("cooper");
    expect(resolveDelegatedBot(BOTS, "Купер", "uno")?.id).toBe("cooper");
    expect(resolveDelegatedBot(BOTS, "Уно", "cooper")?.id).toBe("uno");
    expect(resolveDelegatedBot(BOTS, "Сирсайт", "cooper")?.id).toBe("seersite");
    expect(resolveDelegatedBot(BOTS, "unknown", "uno")?.id).toBe("uno");
  });
});

describe("requiresActionConfirmation", () => {
  it("allows safe navigation actions without confirmation", () => {
    expect(requiresActionConfirmation({ type: "open_app", app: "Safari" })).toBe(false);
    expect(requiresActionConfirmation({ type: "focus_window", app: "Notes" })).toBe(false);
    expect(requiresActionConfirmation({ type: "type_text", text: "Привет" })).toBe(false);
    expect(requiresActionConfirmation({ type: "click_element", target: "New Tab" })).toBe(false);
  });

  it("forces confirmation on irreversible actions even if confirm is omitted", () => {
    expect(requiresActionConfirmation({ type: "click_element", target: "Send" })).toBe(true);
    expect(requiresActionConfirmation({ type: "click_element", target: "Удалить" })).toBe(true);
    expect(requiresActionConfirmation({ type: "press_key", key: "return" })).toBe(true);
    expect(
      requiresActionConfirmation({ type: "press_key", key: "q", modifiers: ["command"] }),
    ).toBe(true);
    expect(requiresActionConfirmation({ type: "type_text", text: "ls -la\n" })).toBe(true);
    expect(requiresActionConfirmation({ type: "open_app", app: "Safari", confirm: true })).toBe(
      true,
    );
  });
});

describe("buildJarvisWorkspaceContext", () => {
  it("summarizes all bots, running tasks, needs-you items, and frontmost Mac app", () => {
    const ctx = buildJarvisWorkspaceContext({
      bots: BOTS,
      activeBot: BOTS[0]!,
      tasksByBotId: {
        cooper: [
          {
            id: "t1",
            bot_id: "cooper",
            title: "Build release",
            status: "running",
            summary: "Compiling web bundle",
          } as never,
        ],
      },
      needsYouItems: [
        {
          id: "n1",
          bot_id: "uno",
          bot_name: "Uno",
          task_id: "t2",
          title: "Approve invoice",
          summary: "$49",
        } as never,
      ],
      frontmostApp: {
        appName: "Safari",
        windowTitle: "GitHub",
        capturedAt: "2026-12-15T00:00:00Z",
      },
      canControlMac: true,
      accessibilityGranted: false,
      recentTurns: [{ role: "user", text: "Hi" }],
    });

    expect(ctx.frontmostApp).toBe("Safari");
    expect(ctx.activeTasks).toHaveLength(1);
    expect(ctx.needsYou).toHaveLength(1);
    expect(ctx.bots.find((b) => b.id === "cooper")?.runningCount).toBe(1);
    expect(describeComputerAction({ type: "click_element", target: "Send", app: "Telegram" })).toBe(
      'Click "Send" in Telegram',
    );
  });

  it("merges real bot chat messages with Quick Bar turns and deduplicates repeats", () => {
    const merged = mergeBotAndSessionTurns(
      [
        { id: "m1", seq: 1, sender: "user", text: "Проверь деплой" } as never,
        { id: "m2", seq: 2, sender: "bot", text: "Деплой прошёл чисто." } as never,
      ],
      [
        { role: "user", text: "Проверь деплой" },
        { role: "user", text: "Открой почту" },
        {
          role: "assistant",
          text: "Открываю Gmail. [Executed on Mac: Open https://mail.google.com -> OK]",
        },
      ],
    );
    expect(merged).toHaveLength(4);
    expect(merged[0]).toEqual({ role: "user", text: "Проверь деплой" });
    // Old action records belong to the journal, not to the dialogue.
    expect(merged[3]?.text).toBe("Открываю Gmail.");
  });

  it("isolates per-bot turns and strips internal backend error codes from Quick Bar context", () => {
    const merged = mergeBotAndSessionTurns(
      [
        {
          id: "m1",
          seq: 1,
          sender: "bot",
          text: "Ошибка подключения computer:10 (UNO_API_NOT_CONFIGURED, tsk_abc123).",
        } as never,
      ],
      [
        { role: "user", text: "Чужой контекст Беты", botId: "beta-test" },
        { role: "user", text: "Контекст Альфы", botId: "alpha-test" },
      ],
      "alpha-test",
    );
    expect(merged.some((t) => t.text.includes("Чужой контекст Беты"))).toBe(false);
    expect(merged.some((t) => t.text.includes("Контекст Альфы"))).toBe(true);
    expect(merged[0]?.text).not.toContain("computer:10");
    expect(merged[0]?.text).not.toContain("UNO_API_NOT_CONFIGURED");
    expect(merged[0]?.text).not.toContain("tsk_abc123");
  });

  it("summarizes Shared Board bursts, review tasks, and visible computers into orchestratorState", () => {
    const board: AccountSharedBoard = {
      updated_at: "2026-12-17T00:00:00Z",
      bots_count: 3,
      active_count: 2,
      waiting_review_count: 1,
      tasks: [
        {
          bot_id: "cooper",
          bot_name: "Cooper",
          bot_emoji: "C",
          task_id: "t1",
          title: "Deploy landing page",
          status: "done",
          needs_review: true,
          summary: "Ready on staging",
          updated_at: "2026-12-17T00:00:00Z",
        },
      ],
      bursts: [
        {
          bot_id: "seersite",
          bot_name: "Seersite",
          bot_emoji: "S",
          burst_id: "b1",
          title: "Competitor audit",
          total: 4,
          done: 2,
          failed: 0,
          cancelled: 0,
          running: 2,
          queued: 0,
          waiting_user: 0,
          status: "running",
          updated_at: "2026-12-17T00:00:00Z",
        },
      ],
    };
    const computers: readonly ConnectedComputer[] = [
      {
        id: "mac-1",
        name: "Mikhail MacBook",
        kind: "mac",
        status: "online",
        protocol: "v1",
        serverVersion: "1.0",
        detail: "Laptop",
        capabilities: ["exec"],
        source: "daemon",
      },
      {
        id: "harness-1",
        name: "token-vm",
        kind: "cloud_vm",
        status: "online",
        protocol: "v1",
        serverVersion: "1.0",
        detail: "Service host",
        capabilities: [],
        serviceHost: true,
        source: "daemon",
      },
    ];

    const summary = buildSharedBoardOrchestratorSummary({ board, computers });
    expect(summary).toContain("Shared board: 2 active, 1 waiting review");
    expect(summary).toContain("Competitor audit (2/4 done, 2 running)");
    expect(summary).toContain("[Cooper] Deploy landing page (needs_review)");
    expect(summary).toContain("Mikhail MacBook (mac, online)");
    expect(summary).not.toContain("token-vm");

    const ctx = buildJarvisWorkspaceContext({
      bots: BOTS,
      activeBot: BOTS[0]!,
      tasksByBotId: {},
      needsYouItems: [],
      frontmostApp: null,
      canControlMac: true,
      accessibilityGranted: true,
      recentTurns: [],
      orchestratorState: summary,
    });
    expect(ctx.orchestratorState).toContain("Competitor audit");
  });
});

describe("run_shell & annotation safety guards", () => {
  it("runs read-only project checks silently but asks before reading the home folder or secrets", () => {
    expect(requiresActionConfirmation({ type: "run_shell", command: "git status" })).toBe(false);
    expect(
      requiresActionConfirmation({
        type: "run_shell",
        command: "rg SummonBar apps/web/src",
        cwd: "~/uno-project",
      }),
    ).toBe(false);
    expect(isReadOnlyShellCommand("grep -r KEY ~/uno-project")).toBe(false);
    expect(requiresActionConfirmation({ type: "run_shell", command: "rg API_KEY" })).toBe(true);
    expect(
      requiresActionConfirmation({ type: "run_shell", command: "cat .env", cwd: "~/uno-project" }),
    ).toBe(true);
    expect(
      requiresActionConfirmation({ type: "run_shell", command: "rm -rf /tmp/x", cwd: "~/p" }),
    ).toBe(true);
    expect(
      requiresActionConfirmation({
        type: "highlight_element",
        target: "Submit",
        label: "Click here",
      }),
    ).toBe(false);
    expect(requiresActionConfirmation({ type: "clear_annotations" })).toBe(false);
  });

  it("describes highlight_element, clear_annotations, and run_shell cleanly", () => {
    expect(
      describeComputerAction({
        type: "highlight_element",
        app: "Safari",
        target: "Deploy",
        label: "Deploy button",
      }),
    ).toBe('Highlight "Deploy button" in Safari');
    expect(describeComputerAction({ type: "clear_annotations" })).toBe("Clear screen highlights");
    expect(describeComputerAction({ type: "run_shell", command: "git status" })).toBe(
      "Run `git status`",
    );
  });
});

describe("multi-hand directive extraction & visual preview mapping", () => {
  it("splits a planner turn into steps with expects, finish and other hands", () => {
    const reply = plannerReplyFromDirectives(
      [
        {
          kind: "plan",
          done: false,
          steps: [
            { action: { type: "highlight_element", target: "Deploy", label: "Deploy" } },
            { action: { type: "run_shell", command: "git status" } },
          ],
        },
        {
          kind: "action",
          action: { type: "open_url", url: "https://mail.google.com" },
          expect: { url: "mail.google.com" },
        },
        { kind: "delegate", botId: "cooper", task: "Check production logs" },
        { kind: "visual", id: "v1", visualKind: "diagram", title: "Flow", html: "<svg></svg>" },
      ],
      "",
    );
    expect(reply.steps).toHaveLength(3);
    expect(reply.steps[2]?.expect).toEqual({ url: "mail.google.com" });
    expect(reply.lookAgain).toBe(true);
    expect(reply.other.map((d) => d.kind)).toEqual(["delegate", "visual"]);
    expect(
      plannerReplyFromDirectives(
        [{ kind: "finish", summary: "Готово.", needsHuman: "sign_in" }],
        "",
      ).finish,
    ).toEqual({ summary: "Готово.", needsHuman: "sign_in" });
  });

  it("converts image, pure SVG, and HTML summon visuals into PreviewFile objects", () => {
    expect(
      summonVisualToPreviewFile({
        id: "img1",
        botId: "cooper",
        kind: "image",
        title: "Architecture",
        imageUrl: "data:image/png;base64,AAA",
        createdAt: "2026-12-17T00:00:00Z",
      }),
    ).toEqual({
      id: "summon-visual:img1",
      name: "Architecture",
      kind: "image",
      content: "",
      blobUrl: "data:image/png;base64,AAA",
      openedBy: "agent",
    });

    expect(
      summonVisualToPreviewFile({
        id: "svg1",
        botId: "cooper",
        kind: "diagram",
        title: "Topology",
        html: "<svg viewBox='0 0 100 100'></svg>",
        createdAt: "2026-12-17T00:00:00Z",
      }).kind,
    ).toBe("svg");

    expect(
      summonVisualToPreviewFile({
        id: "html1",
        botId: "cooper",
        kind: "html",
        title: "Summary Card",
        html: "<div>Hello</div>",
        createdAt: "2026-12-17T00:00:00Z",
      }).kind,
    ).toBe("html");
  });
});

describe("same bot: what the pill tells the real bot", () => {
  const frontmost = {
    appName: "Google Chrome",
    windowTitle: "Inbox (3) - misha@gmail.com - Gmail",
    capturedAt: "2026-12-17T00:00:00Z",
    axTree: [
      {
        role: "AXTextField",
        name: "Address and search bar",
        value: "mail.google.com/mail/u/0/#inbox",
        path: "0",
      },
      { role: "AXSecureTextField", name: "Password", value: "hunter2", path: "1" },
    ],
  };

  it("active_panel carries app, window, address, summary and the action journal — never secrets", () => {
    expect(frontmostUrlFromAxTree(frontmost.axTree)).toBe("mail.google.com/mail/u/0/#inbox");
    const panel = buildPillActivePanel({
      frontmost,
      screenSummary: "Inbox with 3 unread; OPENAI_API_KEY=sk-abcdefghijklmnop0123456789 in a draft",
      journal: ["16:02 ✓ Opened mail.google.com — screen: Google Chrome — Gmail"],
    });
    expect(panel?.title).toBe("Google Chrome — Inbox (3) - misha@gmail.com - Gmail");
    expect(panel?.url).toBe("https://mail.google.com/mail/u/0/#inbox");
    expect(panel?.content_excerpt).toContain("Recent quick-bar actions on the Mac:");
    expect(panel?.content_excerpt).toContain("✓ Opened mail.google.com");
    expect(panel?.content_excerpt).not.toContain("sk-abcdefghijklmnop0123456789");
    expect(panel?.content_excerpt).not.toContain("hunter2");
  });

  it("the router context hides password fields and knows where mail lives", () => {
    const ctx = buildJarvisWorkspaceContext({
      bots: BOTS,
      activeBot: BOTS[0]!,
      tasksByBotId: {},
      needsYouItems: [],
      frontmostApp: frontmost,
      canControlMac: true,
      accessibilityGranted: true,
      recentTurns: [],
      actionJournal: ["✓ Opened Gmail"],
      shortcutHints: buildShortcutHints({
        index: [],
        scopes: {
          personal: {
            scope: "personal",
            updated_at: "",
            facts: [
              {
                id: "f1",
                kind: "preference" as never,
                text: "Почта — Яндекс (mail.yandex.ru)",
                updated_at: "",
              },
              {
                id: "f2",
                kind: "preference" as never,
                text: "Любит короткие ответы",
                updated_at: "",
              },
            ],
          },
        },
      }),
    });
    expect(ctx.frontmostUrl).toBe("mail.google.com/mail/u/0/#inbox");
    expect(ctx.axTree?.find((n) => n.role === "AXSecureTextField")?.value).toBeUndefined();
    expect(ctx.shortcutHints).toBe("Почта — Яндекс (mail.yandex.ru)");
    expect(ctx.actionJournal).toEqual(["✓ Opened Gmail"]);
  });

  it("only human words are recorded into the bot's chat", () => {
    expect(
      buildQuickBarRecordItems(
        "cmd-1",
        "открой почту",
        'Открою Gmail сейчас: @ACTION {"type":"open_url","url":"https://mail.google.com"}',
      ),
    ).toEqual([
      { id: "cmd-1-u", sender: "user", text: "открой почту" },
      { id: "cmd-1-b", sender: "bot", text: "Открою Gmail сейчас" },
    ]);
  });
});

describe("personal replies and the quick bar's brain", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gets only the note, and nothing personal is kept or carried between turns", () => {
    const kept = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    vi.stubGlobal("localStorage", localStorage);
    vi.stubGlobal("window", { localStorage });
    const words = "В чате про ремонт решили купить синий кафель до пятницы";
    rememberPersonal(words);
    const said = [
      { role: "assistant" as const, text: `Бот ответил: ${words}` },
      { role: "user" as const, text: "какая погода" },
    ];

    writePersistedJarvisTurns("uno", said);
    expect([...kept.values()].join()).not.toContain("кафель");
    expect(readPersistedJarvisTurns("uno").map((turn) => turn.text)).toEqual(["какая погода"]);

    const merged = mergeBotAndSessionTurns(
      [
        {
          id: "m1",
          seq: 1,
          sender: "bot",
          text: "Личный ответ, текст виден в приложении",
          private: { for: "acc", text: words },
          created_at: "",
        },
      ],
      said,
    );
    expect(merged.map((turn) => turn.text)).toEqual([
      "Личный ответ, текст виден в приложении",
      "какая погода",
    ]);

    appendActionJournal("uno", [`Asked: ${words}`, "Opened Calendar"]);
    const journal = readActionJournal("uno");
    expect(journal.join("\n")).not.toContain("кафель");
    expect(journal.join("\n")).toContain("Personal reply in the chat");
    expect(journal.join("\n")).toContain("Opened Calendar");
    expect(kept.get("uno-work:summon:journal:uno") ?? "").not.toContain("кафель");
  });
});
