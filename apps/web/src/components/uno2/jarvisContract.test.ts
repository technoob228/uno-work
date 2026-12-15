import { describe, expect, it } from "vitest";

import {
  buildJarvisWorkspaceContext,
  describeComputerAction,
  mergeBotAndSessionTurns,
  requiresActionConfirmation,
  resolveDelegatedBot,
} from "./jarvisContract";
import type { BotProfile } from "../../uno2/types";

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
});
