import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  addBotMemoryFact,
  deleteBotMemoryFact,
  distillBotMemoryTurn,
  extractMemoryFactsFromTurn,
  formatBotMemoryLayer,
  readBotMemory,
  readLegacyMemoryMd,
} from "./botMemoryStore.ts";
import {
  botMicrothreadEnabled,
  buildBotMicrothreadPrompt,
  prepareBotMicrothreadTurn,
  shouldStartFreshBotMicrothread,
} from "./botMicrothread.ts";

let stateDir: string;
let workspaceDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), "bot-memory-state-"));
  workspaceDir = mkdtempSync(path.join(os.tmpdir(), "bot-memory-ws-"));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(workspaceDir, { recursive: true, force: true });
});

describe("botMemoryStore", () => {
  it("extracts preferences and decisions while ignoring questions and duplicates", async () => {
    const facts = extractMemoryFactsFromTurn({
      userText: [
        "Запомни: всегда присылать сводку отчётов на русском в 3 пункта.",
        "Как дела сегодня?",
        "Decision: use Antigravity as the default voice model for accounting tasks.",
      ].join("\n"),
      sourceMessageId: "msg-1",
      nowIso: "2026-12-10T22:00:00.000Z",
    });
    expect(facts).toHaveLength(2);
    expect(facts[0]?.kind).toBe("preference");
    expect(facts[1]?.kind).toBe("decision");

    const first = await distillBotMemoryTurn({
      stateDir,
      projectId: "assistant-home",
      messageId: "msg-1",
      userText: "Запомни: всегда присылать сводку отчётов на русском в 3 пункта.",
    });
    expect(first).toHaveLength(1);

    // Same message id is idempotent; near-duplicate phrasing is deduplicated.
    const repeatSameId = await distillBotMemoryTurn({
      stateDir,
      projectId: "assistant-home",
      messageId: "msg-1",
      userText: "Запомни: всегда присылать сводку отчётов на русском в 3 пункта.",
    });
    expect(repeatSameId).toHaveLength(0);

    const nearDup = await distillBotMemoryTurn({
      stateDir,
      projectId: "assistant-home",
      messageId: "msg-2",
      userText: "Запомни: всегда присылать сводку отчётов на русском в 3 пункта!",
    });
    expect(nearDup).toHaveLength(0);

    const added = await addBotMemoryFact({
      stateDir,
      projectId: "assistant-home",
      kind: "fact",
      text: "Client tax reports live in ~/Documents/Taxes.",
    });
    const stored = await readBotMemory(stateDir, "assistant-home");
    expect(stored.facts).toHaveLength(2);

    expect(await deleteBotMemoryFact(stateDir, "assistant-home", added.id)).toBe(true);
    expect((await readBotMemory(stateDir, "assistant-home")).facts).toHaveLength(1);
  });

  it("remembers what the owner said, never what other people in a group did", async () => {
    const turn = (messageId: string, text: string, outsideText: boolean) =>
      prepareBotMicrothreadTurn({
        stateDir,
        botProjectId: "assistant-group",
        shellThreads: [],
        streamMessages: [
          { id: messageId, role: "user", text },
          { id: `${messageId}-now`, role: "user", text: "and now?" },
        ],
        currentMessageId: `${messageId}-now`,
        currentMessageText: "and now?",
        outsideText,
      });
    await turn("m1", "Rule: always send the weekly report to Dima.", true);
    expect((await readBotMemory(stateDir, "assistant-group")).facts).toEqual([]);
    await turn("m2", "Rule: always send the weekly report to Anna.", false);
    expect((await readBotMemory(stateDir, "assistant-group")).facts).toHaveLength(1);
  });

  it("merges legacy MEMORY.md without losing existing assistant memory", async () => {
    writeFileSync(path.join(workspaceDir, "MEMORY.md"), "# Memory\n- Weekly digest on Fridays.\n");
    const legacy = await readLegacyMemoryMd(workspaceDir);
    const layer = formatBotMemoryLayer([], legacy);
    expect(layer).toContain("Weekly digest on Fridays.");
  });
});

describe("botMicrothread", () => {
  it("reuses a freshly prewarmed session once, then starts a fresh microthread on every next turn", () => {
    expect(botMicrothreadEnabled({})).toBe(true);
    expect(botMicrothreadEnabled({ UNO_WORK_BOT_MICROTHREAD: "0" })).toBe(false);

    expect(
      shouldStartFreshBotMicrothread({
        isBotConversation: true,
        hasActiveSession: true,
        priorAssistantReplyCount: 0,
      }),
    ).toBe(false);

    expect(
      shouldStartFreshBotMicrothread({
        isBotConversation: true,
        hasActiveSession: true,
        priorAssistantReplyCount: 1,
      }),
    ).toBe(true);

    expect(
      shouldStartFreshBotMicrothread({
        isBotConversation: true,
        hasActiveSession: true,
        hasTurnInFlight: true,
        priorAssistantReplyCount: 1,
      }),
    ).toBe(false);

    expect(
      shouldStartFreshBotMicrothread({
        isBotConversation: false,
        hasActiveSession: true,
        priorAssistantReplyCount: 5,
      }),
    ).toBe(false);
  });

  it("assembles a 3-layer cache-ordered prompt with static prefix, memory, task board, and recent tail", () => {
    const prompt = buildBotMicrothreadPrompt({
      botName: "Uno",
      soulMd: "Calm personal assistant.",
      duties: ["Daily briefings"],
      memoryFacts: [
        {
          id: "m1",
          kind: "preference",
          text: "Always answer in Russian.",
          updatedAt: "2026-12-10T22:00:00.000Z",
        },
      ],
      activeTasks: [
        {
          id: "t-42",
          title: "Reconcile Q4 invoices",
          status: "working",
          projectId: "proj-1",
          updatedAt: "2026-12-10T22:01:00.000Z",
        },
      ],
      recentMessages: [
        { id: "m-old", role: "user", text: "Start invoice check" },
        { id: "m-reply", role: "assistant", text: "Started task Reconcile Q4 invoices." },
        { id: "m-now", role: "user", text: "How is it going?" },
      ],
      currentMessageId: "m-now",
      currentMessageText: "How is it going?",
    });

    const idxVoice = prompt.indexOf("<bot_microthread_voice>");
    const idxMemory = prompt.indexOf("<bot_memory>");
    const idxContext = prompt.indexOf("<bot_context>");
    const idxCurrent = prompt.lastIndexOf("How is it going?");
    expect(idxVoice).toBeGreaterThanOrEqual(0);
    expect(idxMemory).toBeGreaterThan(idxVoice);
    expect(idxContext).toBeGreaterThan(idxMemory);
    expect(idxCurrent).toBeGreaterThan(idxContext);
    expect(prompt).toContain("Always answer in Russian.");
    expect(prompt).toContain("[working] Reconcile Q4 invoices (thread: t-42)");
    // Layer 1 memory must not embed volatile timestamps that break prompt caching.
    expect(prompt.slice(idxMemory, idxContext)).not.toContain("2026-12-10T22:00:00.000Z");
  });
});
