import type { PlanLimitsAccount, PlanLimitsHarness } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { chatPlanLimitsFrom } from "./composerPlanLimits.logic";

const harness = (
  instanceId: string,
  driver: string,
  windows: PlanLimitsHarness["windows"],
  extra: Partial<PlanLimitsHarness> = {},
): PlanLimitsHarness => ({
  instanceId,
  driver,
  name: extra.name ?? instanceId,
  windows,
  ...extra,
});

const account = (
  id: string,
  provider: PlanLimitsAccount["provider"],
  usedPercent: number,
  instanceId?: string,
) =>
  ({
    id,
    provider,
    ...(instanceId ? { instanceId } : {}),
    windows: [{ id: "five_hour", kind: "session", label: "5h", usedPercent }],
  }) as unknown as PlanLimitsAccount;

const NOW = Date.parse("2026-10-30T10:00:00.000Z");

describe("chatPlanLimitsFrom", () => {
  it("shows the room of the chat's own plan, first", () => {
    const limits = chatPlanLimitsFrom({
      accounts: [account("chatgpt:a", "chatgpt", 10), account("claude:a", "claude", 62)],
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
      now: NOW,
    });
    expect(limits.roomPercent).toBe(38);
    expect(limits.accounts.map((entry) => entry.id)).toEqual(["claude:a", "chatgpt:a"]);
  });

  it("follows a second account", () => {
    const limits = chatPlanLimitsFrom({
      accounts: [account("claude:a", "claude", 62), account("claude:b", "claude", 5, "claude_2")],
      driver: "claudeAgent",
      instanceId: "claude_2",
      model: "claude-opus-5-5",
      now: NOW,
    });
    expect(limits.account?.id).toBe("claude:b");
    expect(limits.roomPercent).toBe(95);
  });

  it("counts a model's own limit only for that model, and names it", () => {
    const plan = {
      id: "claude:a",
      provider: "claude",
      windows: [
        { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 89 },
        { id: "seven_day_fable", kind: "weekly", label: "F", usedPercent: 100, scope: "Fable" },
      ],
    } as unknown as PlanLimitsAccount;
    const on = (model: string) =>
      chatPlanLimitsFrom({
        accounts: [plan],
        driver: "claudeAgent",
        instanceId: "claudeAgent",
        model,
        now: NOW,
      });
    expect(on("claude-opus-5-5")).toMatchObject({ roomPercent: 11, roomScope: null });
    expect(on("claude-fable-5-1")).toMatchObject({ roomPercent: 0, roomScope: "Fable" });
  });

  it("shows nothing for a chat without a plan", () => {
    for (const driver of ["uno", "opencode"]) {
      const limits = chatPlanLimitsFrom({
        accounts: [account("claude:a", "claude", 62)],
        driver,
        instanceId: driver,
        model: null,
        now: NOW,
      });
      expect(limits.account).toBeNull();
      expect(limits.accounts).toEqual([]);
    }
  });

  it("shows nothing before the numbers arrive", () => {
    const limits = chatPlanLimitsFrom({
      accounts: null,
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
      now: NOW,
    });
    expect(limits.account).toBeNull();
  });

  it("tracks Antigravity plan limits in chat and scopes Gemini vs Claude/GPT buckets by model", () => {
    const agy = harness("antigravity", "antigravity", [
      { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 12 },
      { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 5 },
      {
        id: "3p-weekly",
        kind: "weekly",
        label: "Claude and GPT models · Weekly",
        usedPercent: 40,
      },
      { id: "3p-5h", kind: "session", label: "Claude and GPT models · 5-hour", usedPercent: 10 },
    ]);

    const onGemini = chatPlanLimitsFrom({
      accounts: [account("claude:a", "claude", 11)],
      harnesses: [agy],
      driver: "antigravity",
      instanceId: "antigravity",
      model: "gemini-4-neon",
      now: NOW,
    });
    expect(onGemini.account).toBeNull();
    expect(onGemini.harness?.instanceId).toBe("antigravity");
    expect(onGemini.roomPercent).toBe(88);
    expect(onGemini.roomScope).toBeNull();
    expect(onGemini.accounts.map((entry) => entry.id)).toEqual(["claude:a"]);
    expect(onGemini.harnesses.map((entry) => entry.instanceId)).toEqual(["antigravity"]);

    const onClaudeInAgy = chatPlanLimitsFrom({
      accounts: [account("claude:a", "claude", 11)],
      harnesses: [agy],
      driver: "antigravity",
      instanceId: "antigravity",
      model: "claude-opus-5-5",
      now: NOW,
    });
    expect(onClaudeInAgy.roomPercent).toBe(60);
  });

  it("follows a second Antigravity connection by instanceId and hides unavailable harnesses", () => {
    const mainAgy = harness("antigravity", "antigravity", [
      { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 80 },
    ]);
    const secondAgy = harness("antigravity_2", "antigravity", [
      { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 15 },
    ]);
    const apiKeyAgy = harness("antigravity_key", "antigravity", [], { unavailable: "apiKey" });

    const second = chatPlanLimitsFrom({
      accounts: [],
      harnesses: [mainAgy, secondAgy, apiKeyAgy],
      driver: "antigravity",
      instanceId: "antigravity_2",
      model: "gemini-4-neon",
      now: NOW,
    });
    expect(second.harness?.instanceId).toBe("antigravity_2");
    expect(second.roomPercent).toBe(85);
    expect(second.harnesses.map((entry) => entry.instanceId)).toEqual([
      "antigravity_2",
      "antigravity",
      "antigravity_key",
    ]);

    const key = chatPlanLimitsFrom({
      accounts: [],
      harnesses: [mainAgy, apiKeyAgy],
      driver: "antigravity",
      instanceId: "antigravity_key",
      model: "gemini-4-neon",
      now: NOW,
    });
    expect(key.harness).toBeNull();
  });
});
