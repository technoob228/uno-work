import type {
  DesktopComputerAction,
  DesktopComputerActionResult,
  DesktopFrontmostAppInfo,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  detectNeedsHuman,
  type PillLoopDeps,
  type PillPlannerReply,
  runPillActionLoop,
  verifyExpect,
} from "./SummonActions";

function win(appName: string, windowTitle: string): DesktopFrontmostAppInfo {
  return { appName, windowTitle, capturedAt: "2026-12-17T00:00:00Z" };
}

const OPEN_GMAIL: DesktopComputerAction = { type: "open_url", url: "https://mail.google.com" };

/** A fake Mac: `screens` is what the window shows after each observation. */
function fakeMac(options: {
  readonly screens: readonly (DesktopFrontmostAppInfo | null)[];
  readonly plans?: readonly PillPlannerReply[];
  readonly confirm?: boolean;
  readonly execute?: (action: DesktopComputerAction) => DesktopComputerActionResult;
}) {
  let screenIdx = 0;
  let planIdx = 0;
  let clock = 0;
  const executed: DesktopComputerAction[] = [];
  const confirmedFlags: boolean[] = [];
  const planCalls: number[] = [];
  const deps: PillLoopDeps = {
    observe: async () => {
      const s = options.screens[Math.min(screenIdx, options.screens.length - 1)] ?? null;
      screenIdx += 1;
      return s;
    },
    execute: async (action, execOptions) => {
      executed.push(action);
      confirmedFlags.push(execOptions?.userConfirmed === true);
      return options.execute?.(action) ?? { ok: true, summary: "ok", durationMs: 5 };
    },
    confirm: async () => options.confirm ?? true,
    plan: async ({ round }) => {
      planCalls.push(round);
      const reply = options.plans?.[planIdx] ?? {
        steps: [],
        lookAgain: false,
        text: "",
        other: [],
        finish: { summary: "Готово." },
      };
      planIdx += 1;
      return reply;
    },
    onSteps: vi.fn(),
    isAborted: () => false,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return { deps, executed, confirmedFlags, planCalls };
}

describe("verifyExpect / detectNeedsHuman", () => {
  it("checks app, window title, address and UI elements against the live window", () => {
    const gmail = win("Google Chrome", "Inbox (3) - misha@gmail.com - Gmail");
    expect(verifyExpect({ url: "mail.google.com" }, gmail)).toBe(true);
    expect(verifyExpect({ app: "Chrome" }, gmail)).toBe(true);
    expect(verifyExpect({ title: "Inbox|Входящие" }, gmail)).toBe(true);
    expect(verifyExpect({ url: "mail.yandex.ru" }, gmail)).toBe(false);
    expect(verifyExpect({ element: "Compose" }, gmail)).toBe(false);
    expect(
      verifyExpect(
        { element: "Compose", url: "mail.google.com" },
        {
          ...gmail,
          axTree: [
            {
              role: "AXTextField",
              name: "Address",
              value: "https://mail.google.com/mail/u/0/",
              path: "0",
            },
            { role: "AXButton", name: "Compose", path: "1" },
          ],
        },
      ),
    ).toBe(true);
    expect(verifyExpect({ url: "mail.google.com" }, null)).toBe(false);
  });

  it("sees a login page or a captcha", () => {
    expect(detectNeedsHuman(win("Google Chrome", "Gmail"))).toBeNull();
    expect(detectNeedsHuman(win("Google Chrome", "Sign in - Google Accounts"))).toBe("sign_in");
    expect(detectNeedsHuman(win("Safari", "Вход — Яндекс ID"))).toBe("sign_in");
    expect(detectNeedsHuman(win("Safari", "Входящие — Яндекс Почта"))).toBeNull();
    expect(detectNeedsHuman(win("Google Chrome", "Just a moment… I'm not a robot"))).toBe(
      "captcha",
    );
  });
});

describe("runPillActionLoop", () => {
  it("'зайди на почту': opens Gmail, checks the window, finishes without a planner round", async () => {
    const mac = fakeMac({
      screens: [
        win("Finder", "Desktop"),
        win("Google Chrome", "New Tab"),
        win("Google Chrome", "Inbox (3) - Gmail"),
      ],
    });
    const result = await runPillActionLoop(
      {
        goal: "зайди на мою почту",
        initialSteps: [{ action: OPEN_GMAIL, expect: { url: "mail.google.com" } }],
        planFirst: false,
      },
      mac.deps,
    );
    expect(mac.executed).toEqual([OPEN_GMAIL]);
    expect(mac.planCalls).toEqual([]);
    expect(result.outcome).toBe("done");
    expect(result.finalLine).toBe("Открыл Gmail.");
    expect(result.steps.map((s) => [s.label, s.state])).toEqual([
      ["Opened mail.google.com", "done"],
    ]);
    expect(result.journal[0]).toContain(
      "✓ Opened mail.google.com — screen: Google Chrome — Inbox (3) - Gmail",
    );
  });

  it("is honest when the page asks to sign in", async () => {
    const mac = fakeMac({
      screens: [win("Finder", ""), win("Google Chrome", "Sign in - Google Accounts")],
    });
    const result = await runPillActionLoop(
      { goal: "зайди на мою почту", initialSteps: [{ action: OPEN_GMAIL }], planFirst: false },
      mac.deps,
    );
    expect(result.outcome).toBe("needs_human");
    expect(result.needsHuman).toBe("sign_in");
    expect(result.finalLine).toBe("Открыл Gmail — просит войти. Войди, и я продолжу.");
  });

  it("a missed expect goes back to the planner as an observation, not 'done'", async () => {
    const mac = fakeMac({
      screens: [
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Finder", ""),
        win("Google Chrome", "Inbox - Gmail"),
      ],
      plans: [
        {
          steps: [
            { action: { type: "open_app", app: "Google Chrome" }, expect: { app: "Chrome" } },
          ],
          lookAgain: true,
          text: "",
          other: [],
        },
        { steps: [], lookAgain: false, text: "", other: [], finish: { summary: "Открыл Gmail." } },
      ],
    });
    const result = await runPillActionLoop(
      { goal: "open my mail", initialSteps: [{ action: OPEN_GMAIL }], planFirst: false },
      mac.deps,
    );
    expect(mac.planCalls).toEqual([1, 2]);
    expect(result.executed[0]).toMatchObject({ ok: false });
    expect(result.executed[0]?.error).toContain("expected page mail.google.com");
    expect(result.outcome).toBe("done");
    expect(result.finalLine).toBe("Открыл Gmail.");
  });

  it("stops after two failures in a row with what the screen shows", async () => {
    const mac = fakeMac({
      screens: [win("Finder", "Desktop")],
      plans: [
        {
          steps: [{ action: { type: "click_element", target: "Compose" } }],
          lookAgain: true,
          text: "",
          other: [],
        },
      ],
      execute: (a) =>
        a.type === "click_element"
          ? { ok: false, reason: "not-found", message: "No “Compose” button" }
          : { ok: true, summary: "ok", durationMs: 1 },
    });
    const result = await runPillActionLoop(
      {
        goal: "write a letter",
        initialSteps: [{ action: { type: "click_element", target: "Compose" } }],
        planFirst: false,
      },
      mac.deps,
    );
    expect(result.outcome).toBe("failed");
    expect(result.finalLine).toBe(
      "Couldn't do it: Clicking “Compose”. On screen now: Finder — Desktop. Tell me how to go on.",
    );
  });

  it("marks only a step the person tapped Run for as user-confirmed (one dialog, not two)", async () => {
    const mac = fakeMac({ screens: [win("Finder", "Desktop")], confirm: true });
    await runPillActionLoop(
      {
        goal: "покажи мой .env",
        initialSteps: [
          { action: { type: "run_shell", command: "pwd" } },
          { action: { type: "run_shell", command: "cat ~/.env" } },
        ],
        planFirst: false,
      },
      mac.deps,
    );
    expect(mac.executed.map((a) => (a.type === "run_shell" ? a.command : a.type))).toEqual([
      "pwd",
      "cat ~/.env",
    ]);
    // pwd ran silently (no tap → no flag); the secret read went out with the tap's flag.
    expect(mac.confirmedFlags).toEqual([false, true]);
  });

  it("does not call a step failed when the window can't be read (Accessibility off)", async () => {
    // macOS without Accessibility: the app name is there, the window title is not.
    const mac = fakeMac({ screens: [win("Telegram", ""), win("Google Chrome", "")] });
    const result = await runPillActionLoop(
      { goal: "go to my mail", initialSteps: [{ action: OPEN_GMAIL }], planFirst: false },
      mac.deps,
    );
    expect(result.outcome).toBe("done");
    expect(result.steps[0]?.state).toBe("done");
    expect(result.finalLine).toContain("allow Accessibility");
    expect(mac.planCalls).toEqual([]);
  });

  it("does not redo a step when the Mac can't say what is in front in time", async () => {
    const mac = fakeMac({ screens: [win("Finder", "Desktop"), null] });
    const result = await runPillActionLoop(
      { goal: "go to my mail", initialSteps: [{ action: OPEN_GMAIL }], planFirst: false },
      mac.deps,
    );
    expect(mac.executed).toEqual([OPEN_GMAIL]);
    expect(mac.planCalls).toEqual([]);
    expect(result.outcome).toBe("done");
    expect(result.finalLine).toBe("Opened Gmail (couldn't check the window in time).");
  });

  it("ends honestly when the planner can't be reached", async () => {
    const mac = fakeMac({ screens: [win("Finder", "Desktop")] });
    const result = await runPillActionLoop(
      { goal: "open example.com and click More information", initialSteps: [], planFirst: true },
      {
        ...mac.deps,
        plan: async () => {
          throw new Error("model not found");
        },
      },
    );
    expect(result.outcome).toBe("failed");
    expect(result.finalLine).toBe("Couldn't look at the screen for the next step — try again.");
  });

  it("waits for one tap before anything irreversible; 'no' stops it", async () => {
    const mac = fakeMac({ screens: [win("Telegram", "Chat")], confirm: false });
    const result = await runPillActionLoop(
      {
        goal: "отправь",
        initialSteps: [{ action: { type: "click_element", target: "Send" } }],
        planFirst: false,
      },
      mac.deps,
    );
    expect(mac.executed).toEqual([]);
    expect(result.outcome).toBe("declined");
    expect(result.finalLine).toBe("Хорошо, не делаю.");
  });

  it("stops at 12 steps", async () => {
    const step = { action: { type: "press_key", key: "j" } as DesktopComputerAction };
    const mac = fakeMac({
      screens: [win("Google Chrome", "Gmail")],
      plans: Array.from({ length: 10 }, () => ({
        steps: [step, step, step],
        lookAgain: true,
        text: "",
        other: [],
      })),
    });
    const result = await runPillActionLoop(
      { goal: "read all mail", initialSteps: [], planFirst: true },
      mac.deps,
    );
    expect(mac.executed).toHaveLength(12);
    expect(result.outcome).toBe("limit");
  });

  it("Esc stops it", async () => {
    const mac = fakeMac({ screens: [win("Finder", "")] });
    const result = await runPillActionLoop(
      { goal: "open mail", initialSteps: [{ action: OPEN_GMAIL }], planFirst: false },
      { ...mac.deps, isAborted: () => true },
    );
    expect(result.outcome).toBe("cancelled");
    expect(mac.executed).toEqual([]);
  });
});
