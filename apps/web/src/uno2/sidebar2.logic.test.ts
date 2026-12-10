import { describe, expect, it } from "vitest";

import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  isManualWorkbenchThreadPath,
  resolveWorkbenchExpanded,
  summarizeAISourcesForSidebar,
  summarizeComputersForSidebar,
  UNO2_TOP_ENTITIES,
} from "./sidebar2.logic";
import type { AISource, BotProfile, BotTask, ConnectedComputer } from "./types";

function makeBot(id: string, name: string, role = "Role", projects: string[] = []): BotProfile {
  return {
    id,
    name,
    emoji: "🤖",
    role,
    projects,
    allowed_computers: ["*"],
    model_roles: { voice: "voice", worker: "coder", distill: "distill" },
    engine: "fluid",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  };
}

function makeTask(id: string, botId: string, status: BotTask["status"]): BotTask {
  return {
    id,
    bot_id: botId,
    title: id,
    mode: "focused",
    status,
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  };
}

describe("sidebar2.logic", () => {
  it("exposes exactly 4 top-level entities with Bots raised to #1", () => {
    expect(UNO2_TOP_ENTITIES.map((entity) => entity.id)).toEqual([
      "bots",
      "apps",
      "ai-sources",
      "computers",
    ]);
    expect(UNO2_TOP_ENTITIES.map((entity) => entity.label)).toEqual([
      "Bots",
      "Apps",
      "AI",
      "Computers",
    ]);
  });

  it("orders Jarvis first, then waiting_user bots, then active tasks, and filters by query", () => {
    const bots = [
      makeBot("ops", "Ops", "Серверы", ["infra"]),
      makeBot("cloud", "Uno Cloud", "Пул часов", ["fishcode"]),
      makeBot("jarvis", "Джарвис", "Координатор", ["uno-2.0"]),
      makeBot("cut", "Uno Cut", "Видеомонтаж", ["uno-cut"]),
    ];

    const summary = buildSidebarBotsSummary({
      bots,
      tasksByBotId: {
        jarvis: [makeTask("t1", "jarvis", "running"), makeTask("t2", "jarvis", "done")],
        cloud: [makeTask("t3", "cloud", "waiting_user")],
        ops: [makeTask("t4", "ops", "running"), makeTask("t5", "ops", "queued")],
        cut: [],
      },
    });

    expect(summary.items.map((item) => item.bot.id)).toEqual(["jarvis", "cloud", "ops", "cut"]);
    expect(summary.totalActiveTasks).toBe(4);
    expect(summary.totalWaitingUser).toBe(1);

    const filtered = buildSidebarBotsSummary({
      bots,
      tasksByBotId: {},
      query: "видео",
    });
    expect(filtered.items.map((item) => item.bot.id)).toEqual(["cut"]);
  });

  it("summarizes AI Sources ready and cooldown counts", () => {
    const now = Date.parse("2026-12-10T14:00:00Z");
    const sources: AISource[] = [
      {
        id: "s1",
        label: "Gemini",
        provider: "gemini",
        kind: "api_key",
        account_tag: "personal",
        priority: 10,
        enabled: true,
        roles: ["voice"],
        default_model: "gemini-3-flash",
        base_url: "",
        harness_host_box_id: null,
        status: "ready",
        cooldown_until: null,
        last_error: "",
        created_at: "",
        updated_at: "",
      },
      {
        id: "s2",
        label: "Claude",
        provider: "anthropic",
        kind: "harness_host",
        account_tag: "work",
        priority: 10,
        enabled: true,
        roles: ["coder"],
        default_model: "claude-sonnet-4.5",
        base_url: "",
        harness_host_box_id: 101,
        status: "cooldown",
        cooldown_until: "2026-12-10T14:10:00Z",
        last_error: "429",
        created_at: "",
        updated_at: "",
      },
    ];

    const summary = summarizeAISourcesForSidebar(sources, now);
    expect(summary).toMatchObject({
      total: 2,
      ready: 1,
      cooldown: 1,
      label: "1 ready, 1 cooling down",
    });
  });

  it("sorts computers online → idle → offline and flags only protocol incompatibilities", () => {
    const computers: ConnectedComputer[] = [
      {
        id: "old-vps",
        name: "Old VPS",
        kind: "vps",
        status: "offline",
        protocol: "hand_protocol_v0",
        serverVersion: "0.0.100",
        detail: "",
        capabilities: [],
        source: "thin-connect",
      },
      {
        id: "idle-vps",
        name: "Idle VPS",
        kind: "vps",
        status: "idle",
        protocol: "hand_protocol_v1",
        serverVersion: "0.0.198",
        detail: "",
        capabilities: [],
        source: "thin-connect",
      },
      {
        id: "mac",
        name: "MacBook Pro",
        kind: "mac",
        status: "online",
        protocol: "hand_protocol_v1",
        serverVersion: "uno-connect 1.0.0",
        detail: "",
        capabilities: [],
        source: "thin-connect",
      },
    ];

    const summary = summarizeComputersForSidebar(computers);
    expect(summary.ordered.map((c) => c.id)).toEqual(["mac", "idle-vps", "old-vps"]);
    expect(summary.online).toBe(1);
    expect(summary.idle).toBe(1);
    expect(summary.offline).toBe(1);
    expect(summary.incompatibleCount).toBe(1);
  });

  it("maps routes to active entity and collapses Workbench except on manual thread routes", () => {
    expect(activeUno2EntityForPath("/bots")).toBe("bots");
    expect(activeUno2EntityForPath("/bots/jarvis")).toBe("bots");
    expect(activeUno2EntityForPath("/apps")).toBe("apps");
    expect(activeUno2EntityForPath("/ai-sources")).toBe("ai-sources");
    expect(activeUno2EntityForPath("/computers")).toBe("computers");
    expect(activeUno2EntityForPath("/env-1/thread-99")).toBeNull();

    expect(isManualWorkbenchThreadPath("/bots/jarvis")).toBe(false);
    expect(isManualWorkbenchThreadPath("/env-1/thread-99")).toBe(true);
    expect(isManualWorkbenchThreadPath("/draft/abc")).toBe(true);

    expect(resolveWorkbenchExpanded({ userChoice: null, pathname: "/bots/jarvis" })).toBe(false);
    expect(resolveWorkbenchExpanded({ userChoice: null, pathname: "/env-1/thread-99" })).toBe(true);
    expect(resolveWorkbenchExpanded({ userChoice: true, pathname: "/bots/jarvis" })).toBe(true);
    expect(resolveWorkbenchExpanded({ userChoice: false, pathname: "/env-1/thread-99" })).toBe(
      false,
    );
  });
});
