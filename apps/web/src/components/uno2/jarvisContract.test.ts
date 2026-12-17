import { describe, expect, it } from "vitest";

import {
  buildJarvisWorkspaceContext,
  buildSharedBoardOrchestratorSummary,
  describeComputerAction,
  isReadOnlyShellCommand,
  mergeBotAndSessionTurns,
  requiresActionConfirmation,
  resolveDelegatedBot,
} from "./jarvisContract";
import { extractActionDirective } from "./SummonActions";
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
        { role: "assistant", text: "Открываю Gmail. [Executed on Mac: Open https://mail.google.com -> OK]" },
      ],
    );
    expect(merged).toHaveLength(4);
    expect(merged[0]).toEqual({ role: "user", text: "Проверь деплой" });
    expect(merged[3]?.text).toContain("https://mail.google.com");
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
  it("allows strictly read-only inspection commands and safe pipelines without confirmation", () => {
    const safeCommands = [
      "ls -la",
      "pwd",
      "git status",
      "git diff --stat",
      "git log -n 5 --oneline",
      "git -C ~/uno-project status && git branch --show-current",
      "rg 'SummonBar' apps/web/src",
      "ps aux | grep node",
      "lsof -i :3000",
      "which bun",
      "node -v",
      "bun --version",
      "curl -sI https://uno.place",
      "cat README.md | head -n 20",
      "find apps/web -name '*.ts'",
    ];

    for (const cmd of safeCommands) {
      expect(isReadOnlyShellCommand(cmd), `expected safe: ${cmd}`).toBe(true);
      expect(requiresActionConfirmation({ type: "run_shell", command: cmd })).toBe(false);
    }

    expect(
      requiresActionConfirmation({ type: "highlight_element", target: "Submit", label: "Click here" }),
    ).toBe(false);
    expect(requiresActionConfirmation({ type: "clear_annotations" })).toBe(false);
    expect(
      requiresActionConfirmation({ type: "highlight_element", target: "Submit", confirm: true }),
    ).toBe(true);
  });

  it("requires confirmation for mutating, destructive, injection, or secret-reading shell commands", () => {
    const dangerousCommands = [
      "rm -rf /tmp/foo",
      "sudo ls",
      "git push origin main",
      "git commit -m 'wip'",
      "git reset --hard HEAD~1",
      "git branch -D old-branch",
      "git -c core.pager='touch /tmp/pwn' log",
      "curl -X POST https://example.com -d 'hello'",
      "curl -o out.html https://example.com",
      "ls; rm -rf /tmp/x",
      "echo $(whoami)",
      "echo `id`",
      "ls > /tmp/out.txt",
      "ls &",
      "cat .env",
      "cat ~/.ssh/id_rsa",
      "bun install lodash",
      "kill -9 1234",
      "find . -delete",
      "find . -exec rm {} +",
      "sort -o file.txt file.txt",
      "env",
      "printenv",
      "osascript -e 'beep'",
      "open https://example.com",
      "awk 'BEGIN { system(\"id\") }'",
    ];

    for (const cmd of dangerousCommands) {
      expect(isReadOnlyShellCommand(cmd), `expected confirmation: ${cmd}`).toBe(false);
      expect(requiresActionConfirmation({ type: "run_shell", command: cmd })).toBe(true);
    }

    expect(
      requiresActionConfirmation({ type: "run_shell", command: "ls -la", confirm: true }),
    ).toBe(true);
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
  it("extracts local action/plan steps alongside @DELEGATE and @VISUAL directives", () => {
    const combined = extractActionDirective([
      {
        kind: "plan",
        plan: {
          planId: "p1",
          goal: "Highlight button and check git",
          done: false,
          steps: [
            { type: "highlight_element", target: "Deploy", label: "Deploy" },
            { type: "run_shell", command: "git status" },
          ],
        },
      },
      { kind: "delegate", botId: "cooper", task: "Check production logs" },
      { kind: "visual", id: "v1", visualKind: "diagram", title: "Flow", html: "<svg></svg>" },
    ]);

    expect(combined.kind).toBe("plan");
    if (combined.kind === "plan") {
      expect(combined.plan.steps).toHaveLength(2);
      expect(combined.plan.done).toBe(false);
      expect(combined.plan.goal).toBe("Highlight button and check git");
    }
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
