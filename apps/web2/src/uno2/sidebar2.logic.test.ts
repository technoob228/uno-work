import { describe, expect, it } from "vitest";

import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  isManualWorkbenchThreadPath,
  isUno2ThreadsChat,
  resolveChatListExtras,
  resolveDefaultBotId,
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
  it("lists the daily places Home, Apps and Files in sidebar order", () => {
    expect(UNO2_TOP_ENTITIES.map((entity) => entity.id)).toEqual(["home", "apps", "files"]);
    expect(UNO2_TOP_ENTITIES.map((entity) => entity.label)).toEqual(["Home", "Apps", "Files"]);
    expect(UNO2_TOP_ENTITIES.map((entity) => entity.to)).toEqual(["/", "/apps", "/files"]);
  });

  it("orders Cooper, then Uno, then waiting bots, then busy bots, then by name; filters by query", () => {
    const bots = [
      makeBot("ops", "Ops", "Серверы", ["infra"]),
      makeBot("seersite", "Seersite", "Seersite project lead", ["seersite"]),
      makeBot("uno", "Uno", "Личный ассистент", []),
      makeBot("cooper", "Cooper", "Координатор", ["uno-project"]),
      makeBot("alpha", "Alpha", "Видеомонтаж", []),
    ];

    const summary = buildSidebarBotsSummary({
      bots,
      tasksByBotId: {
        cooper: [makeTask("t1", "cooper", "running"), makeTask("t2", "cooper", "done")],
        seersite: [makeTask("t3", "seersite", "waiting_user")],
        ops: [makeTask("t4", "ops", "running"), makeTask("t5", "ops", "queued")],
        uno: [],
      },
    });

    expect(summary.items.map((item) => item.bot.id)).toEqual([
      "cooper",
      "uno",
      "seersite",
      "ops",
      "alpha",
    ]);
    expect(summary.items.find((item) => item.bot.id === "seersite")?.waitingUserCount).toBe(1);
    expect(summary.totalActiveTasks).toBe(4);
    expect(summary.totalWaitingUser).toBe(1);

    const filtered = buildSidebarBotsSummary({ bots, tasksByBotId: {}, query: "видео" });
    expect(filtered.items.map((item) => item.bot.id)).toEqual(["alpha"]);
  });

  it("opens the last bot you talked to, else Cooper, else Uno, else the first", () => {
    const cooper = makeBot("cooper", "Cooper");
    const uno = makeBot("uno", "Uno");
    const seersite = makeBot("seersite", "Seersite");
    expect(resolveDefaultBotId([cooper, uno, seersite], "seersite")).toBe("seersite");
    expect(resolveDefaultBotId([cooper, uno, seersite], "deleted-bot")).toBe("cooper");
    expect(resolveDefaultBotId([uno, seersite], null)).toBe("uno");
    expect(resolveDefaultBotId([seersite], "cooper")).toBe("seersite");
    expect(resolveDefaultBotId([], "cooper")).toBeNull();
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
    expect(activeUno2EntityForPath("/bots/cooper")).toBe("bots");
    expect(activeUno2EntityForPath("/bots/cooper/settings")).toBe("bots");
    expect(activeUno2EntityForPath("/")).toBe("home");
    expect(activeUno2EntityForPath("/computer")).toBe("home");
    expect(activeUno2EntityForPath("/computer/apps")).toBe("home");
    expect(activeUno2EntityForPath("/files")).toBe("files");
    expect(activeUno2EntityForPath("/drive")).toBe("files");
    expect(activeUno2EntityForPath("/office/doc")).toBe("files");
    expect(activeUno2EntityForPath("/apps")).toBe("apps");
    expect(activeUno2EntityForPath("/sites")).toBe("apps");
    expect(activeUno2EntityForPath("/inbox")).toBeNull();
    expect(activeUno2EntityForPath("/ai-sources")).toBeNull();
    expect(activeUno2EntityForPath("/computers")).toBeNull();
    expect(activeUno2EntityForPath("/env-1/thread-99")).toBeNull();

    expect(isManualWorkbenchThreadPath("/bots/cooper")).toBe(false);
    expect(isManualWorkbenchThreadPath("/inbox")).toBe(false);
    expect(isManualWorkbenchThreadPath("/env-1/thread-99")).toBe(true);
    expect(isManualWorkbenchThreadPath("/draft/abc")).toBe(true);

    expect(resolveWorkbenchExpanded({ userChoice: null, pathname: "/bots/jarvis" })).toBe(false);
    expect(resolveWorkbenchExpanded({ userChoice: null, pathname: "/env-1/thread-99" })).toBe(true);
    expect(resolveWorkbenchExpanded({ userChoice: true, pathname: "/bots/jarvis" })).toBe(true);
    expect(resolveWorkbenchExpanded({ userChoice: false, pathname: "/env-1/thread-99" })).toBe(
      false,
    );
    // Bots clicked from a thread, or no bots at all: the list stays in sight.
    const onBots = { userChoice: null, pathname: "/bots" } as const;
    expect(resolveWorkbenchExpanded({ ...onBots, threadWasOpen: true })).toBe(true);
    expect(resolveWorkbenchExpanded({ ...onBots, noBots: true })).toBe(true);
    expect(resolveWorkbenchExpanded({ ...onBots, userChoice: false, noBots: true })).toBe(false);
    // The Developer layout keeps it open until bots lead the chats; the person can still open it.
    expect(resolveWorkbenchExpanded({ ...onBots, openByLayout: true })).toBe(true);
    const led = { ...onBots, openByLayout: true, ledByBots: true };
    expect(resolveWorkbenchExpanded(led)).toBe(false);
    expect(resolveWorkbenchExpanded({ ...led, userChoice: true })).toBe(true);
  });
});

describe("Threads drawer (2.0) carries threads only", () => {
  it("drops the assistants, the Uno row, pinned items and Uno AI chats in 2.0", () => {
    for (const assistantChatsInSidebar of [true, false]) {
      expect(resolveChatListExtras({ unoWorkV2: true, assistantChatsInSidebar })).toEqual({
        assistants: null,
        pinnedItems: false,
        unoAiChats: false,
      });
    }
  });

  it("keeps the v1 list as it was", () => {
    expect(
      resolveChatListExtras({ unoWorkV2: false, assistantChatsInSidebar: true }).assistants,
    ).toBe("team");
    expect(resolveChatListExtras({ unoWorkV2: false, assistantChatsInSidebar: false })).toEqual({
      assistants: "uno-row",
      pinnedItems: true,
      unoAiChats: true,
    });
  });

  it("never lists a chat from an assistant's folder", () => {
    expect(isUno2ThreadsChat({ projectId: "assistant-uno" })).toBe(false);
    expect(isUno2ThreadsChat({ projectId: "assistant-cooper-1" })).toBe(false);
    expect(isUno2ThreadsChat({ projectId: "proj-website" })).toBe(true);
  });
});
