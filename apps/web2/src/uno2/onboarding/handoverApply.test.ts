import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import type { BotThreadHandler } from "../../agentsAccess";
import {
  type FluidBotsClient,
  OnboardingJournalVersionConflictError,
} from "../fluidBotsClient";
import type {
  BotProfile,
  BotTask,
  CreateBotInput,
  CreateBotTaskInput,
  HandoverImportInput,
  OnboardingApplyJournal,
} from "../types";
import {
  applyHandoverPlan,
  buildInitialHandoverSelections,
  formatHandoverApplyError,
  HandoverApplyReadError,
  handoverBotIdempotencyKey,
  resolveEffectiveDealMode,
} from "./handoverApply";
import type {
  HandoverDeal,
  HandoverInventoryResponse,
  HandoverPlan,
} from "./handoverTypes";
import type { OnboardingJournalStore } from "./onboardingJournal";

function makeBotProfile(overrides: Partial<BotProfile> & { readonly id: string; readonly name: string }): BotProfile {
  return {
    emoji: "🤖",
    role: "Assistant",
    projects: [],
    allowed_computers: ["ephemeral"],
    model_roles: { voice: "voice", worker: "coder", distill: "distill" },
    engine: "fluid",
    created_at: "2026-12-18T10:00:00Z",
    updated_at: "2026-12-18T10:00:00Z",
    ...overrides,
  };
}

function makeMemoryJournalStore(initial?: {
  version?: number;
  journal?: OnboardingApplyJournal | null;
}): OnboardingJournalStore & { readonly saves: Array<{ version: number; journal: OnboardingApplyJournal }> } {
  let version = initial?.version ?? 0;
  let journal: OnboardingApplyJournal | null = initial?.journal ?? null;
  const saves: Array<{ version: number; journal: OnboardingApplyJournal }> = [];
  return {
    saves,
    async load() {
      return { version, journal };
    },
    async save(next, expectedVersion) {
      if (expectedVersion !== version) {
        throw new OnboardingJournalVersionConflictError(version, journal);
      }
      version += 1;
      journal = next;
      saves.push({ version, journal: next });
      return { version, journal };
    },
  };
}

function makePlan(): HandoverPlan {
  const deals: HandoverDeal[] = [
    {
      deal_id: "thread:env-395:t-takeover",
      source_kind: "uno_thread",
      computer_id: "computer:395",
      environment_id: "env-395",
      computer_name: "uno-work",
      box_id: 395,
      thread_id: "t-takeover",
      project_canonical_id: "fishcode",
      project_name: "fishcode",
      title: "Fix Stripe webhook retries",
      goal: "Add idempotent retries for Stripe webhooks",
      state: "active",
      last_result: "Tests passing locally",
      turn_count: 6,
      compacted: false,
      agents_closed: false,
      recommended_mode: "takeover",
      recommended_reason: "Active thread with fresh context",
      assigned_bot_key: "proj:fishcode",
    },
    {
      deal_id: "thread:env-395:t-drain",
      source_kind: "uno_thread",
      computer_id: "computer:395",
      environment_id: "env-395",
      computer_name: "uno-work",
      box_id: 395,
      thread_id: "t-drain",
      project_canonical_id: "fishcode",
      project_name: "fishcode",
      title: "Long refactor thread",
      goal: "Finish final CI run",
      state: "bloated",
      last_result: "Running final step",
      turn_count: 48,
      compacted: true,
      agents_closed: false,
      recommended_mode: "drain_and_close",
      recommended_reason: "Long thread finishing last step",
      assigned_bot_key: "proj:fishcode",
    },
    {
      deal_id: "thread:env-mac:t-restart",
      source_kind: "uno_thread",
      computer_id: "computer:mac-1",
      environment_id: "env-mac",
      computer_name: "Mac",
      thread_id: "t-restart",
      project_canonical_id: "uno-site",
      project_name: "uno-site",
      title: "Landing page copy",
      goal: "Rewrite pricing hero",
      state: "idle_unfinished",
      last_result: "Draft v1 ready, needs fresh pass",
      turn_count: 55,
      compacted: true,
      agents_closed: false,
      recommended_mode: "restart_fresh",
      recommended_reason: "Bloated context; better to restart fresh",
      assigned_bot_key: "main",
    },
    {
      deal_id: "thread:env-395:t-ignore",
      source_kind: "uno_thread",
      computer_id: "computer:395",
      environment_id: "env-395",
      computer_name: "uno-work",
      box_id: 395,
      thread_id: "t-ignore",
      project_canonical_id: "fishcode",
      project_name: "fishcode",
      title: "Old finished chat",
      goal: "Already merged",
      state: "done",
      last_result: "Merged",
      turn_count: 4,
      compacted: false,
      agents_closed: false,
      recommended_mode: "ignore",
      recommended_reason: "Completed cleanly",
      assigned_bot_key: "proj:fishcode",
    },
    {
      deal_id: "thread:env-395:t-closed",
      source_kind: "uno_thread",
      computer_id: "computer:395",
      environment_id: "env-395",
      computer_name: "uno-work",
      box_id: 395,
      thread_id: "t-closed",
      project_canonical_id: "fishcode",
      project_name: "fishcode",
      title: "Private personal notes",
      goal: "Owner only",
      state: "waiting_human",
      last_result: "Waiting",
      turn_count: 2,
      compacted: false,
      agents_closed: true,
      recommended_mode: "ignore",
      recommended_reason: "Closed to agents by owner",
      assigned_bot_key: "main",
    },
  ];

  return {
    schema_version: 1,
    generated_at: "2026-12-19T20:00:00Z",
    fallback_used: false,
    model_used: "uno/deep",
    summary: {
      total_deals: deals.length,
      to_handover: 3,
      to_ignore: 2,
      waiting_human: 1,
      active: 1,
      projects_count: 2,
      offline_computers: [],
      skipped_history_count: 14,
    },
    projects: [
      {
        canonical_id: "fishcode",
        name: "fishcode",
        locations: [
          {
            computer_id: "computer:395",
            environment_id: "env-395",
            computer_name: "uno-work",
            path: "/home/unowork/projects/fishcode",
          },
        ],
        auto_sync_eligible: true,
      },
    ],
    deals,
    bots: [
      {
        bot_key: "main",
        existing_bot_id: "bot-main-existing",
        is_existing: true,
        is_main: true,
        name: "Uno",
        role_summary: "Главный координатор",
        projects: ["uno-site"],
        workspace_paths: {},
        allowed_computers: ["computer:395"],
        default_hand: "computer:395",
        deal_ids: ["thread:env-mac:t-restart", "thread:env-395:t-closed"],
        active_count: 0,
        waiting_count: 1,
        recent_memory_count: 2,
        top_highlights: ["Landing page copy"],
        inherit_assistant_memory: true,
        migrate_automation_ids: ["auto-1"],
      },
      {
        bot_key: "proj:fishcode",
        is_existing: false,
        is_main: false,
        name: "Backend Bot",
        role_summary: "Ведёт fishcode",
        projects: ["fishcode", "*"],
        workspace_paths: { fishcode: "/home/unowork/projects/fishcode" },
        allowed_computers: ["*", "computer:395"],
        default_hand: "computer:395",
        deal_ids: [
          "thread:env-395:t-takeover",
          "thread:env-395:t-drain",
          "thread:env-395:t-ignore",
        ],
        active_count: 2,
        waiting_count: 0,
        recent_memory_count: 1,
        top_highlights: ["Fix Stripe webhook retries", "Long refactor thread"],
      },
    ],
  };
}

function makeInventoryWithAssistant(): HandoverInventoryResponse {
  return {
    schema_version: 1,
    collected_at: "2026-12-19T20:00:00Z",
    computer: {
      environment_id: "env-395",
      computer_id: "computer:395",
      box_id: 395,
      name: "uno-work",
      platform: "linux",
    },
    projects: [],
    threads: [],
    assistant: {
      present: true,
      notes_excerpt: "Remember to keep deploy reports concise.",
      facts: ["Prefers direct bullet summaries"],
      linked_projects: ["fishcode"],
    },
    automations: [
      {
        id: "auto-1",
        title: "Morning digest",
        schedule: "0 9 * * *",
        prompt_excerpt: "Summarize open PRs",
        enabled: true,
      },
    ],
    apps: [],
    audit: {
      total_threads: 5,
      active_or_waiting: 3,
      recent_idle: 2,
      deep_parsed: 5,
      titles_only: 0,
      skipped_archived: 10,
      skipped_agents_closed: 1,
      skipped_old_or_empty: 4,
      secrets_redacted_count: 0,
      cli_sessions_count: 0,
      duration_ms: 100,
    },
  };
}

describe("applyHandoverPlan (X4)", () => {
  it("preserves existing bots, creates new bots atomically with idempotency_key, routes takeover/drain/restart/ignore & locks agents_closed", async () => {
    const plan = makePlan();
    const selections = buildInitialHandoverSelections(plan);

    // Attempt to override an agents_closed deal to takeover — MUST stay locked to ignore!
    const maliciousSelections = {
      ...selections,
      bots: {
        ...selections.bots,
        main: { name: "Hacked Name" }, // existing bot MUST NOT be renamed/overwritten
        "proj:fishcode": { name: "Payments & Backend" }, // new bot CAN be renamed
      },
      deals: {
        ...selections.deals,
        "thread:env-395:t-closed": {
          included: true,
          mode: "takeover" as const,
          botKey: "main",
        },
      },
    };

    expect(
      resolveEffectiveDealMode(plan.deals[4]!, maliciousSelections.deals["thread:env-395:t-closed"]),
    ).toBe("ignore");

    const existingMainBot = makeBotProfile({
      id: "bot-main-existing",
      name: "Uno",
      instruction: "Original user instructions",
      allowed_secrets: { fishcode: ["STRIPE_KEY"] },
    });

    const createdBots: CreateBotInput[] = [];
    const updatedBots: Array<{ botId: string; patch: unknown }> = [];
    const createdTasks: Array<{ botId: string; input: CreateBotTaskInput }> = [];
    const handoverImports: Array<{ botId: string; input: HandoverImportInput }> = [];
    const handlerCalls: Array<{
      environmentId: EnvironmentId;
      threadId: ThreadId;
      handler: BotThreadHandler | null;
    }> = [];
    const disabledAutomations: string[] = [];

    let taskSeq = 0;
    const mockClient = {
      listBots: vi.fn(async () => [existingMainBot]),
      createBot: vi.fn(async (input: CreateBotInput) => {
        createdBots.push(input);
        return makeBotProfile({
          id: "bot-new-fishcode",
          name: input.name,
          projects: input.projects ?? [],
          allowed_computers: input.allowed_computers ?? ["ephemeral"],
          allowed_secrets: input.allowed_secrets ?? {},
        });
      }),
      updateBot: vi.fn(async (botId: string, patch: unknown) => {
        updatedBots.push({ botId, patch });
        return existingMainBot;
      }),
      createTask: vi.fn(async (botId: string, input: CreateBotTaskInput): Promise<BotTask> => {
        taskSeq += 1;
        createdTasks.push({ botId, input });
        return {
          id: `task-${taskSeq}`,
          bot_id: botId,
          title: input.title,
          mode: "focused",
          status: "running",
          role_tier: "coder",
          rules: [],
          summary: input.summary ?? input.title,
          created_at: "2026-12-19T20:01:00Z",
          updated_at: "2026-12-19T20:01:00Z",
        };
      }),
      handoverImport: vi.fn(async (botId: string, input: HandoverImportInput) => {
        handoverImports.push({ botId, input });
        return { ok: true, facts_imported: 1, schedules_imported: 1 };
      }),
    } as unknown as FluidBotsClient;

    const journalStore = makeMemoryJournalStore();
    const completeOnboardingSettings = vi.fn(async () => {});

    const result = await applyHandoverPlan({
      plan,
      selections: maliciousSelections,
      inventories: [makeInventoryWithAssistant()],
      deps: {
        botsClient: mockClient,
        journalStore,
        setThreadBotHandler: async (call) => {
          handlerCalls.push({
            environmentId: call.environmentId,
            threadId: call.threadId,
            handler: call.handler,
          });
          return true;
        },
        disableLegacyAutomation: async ({ automationId }) => {
          disabledAutomations.push(automationId);
        },
        completeOnboardingSettings,
      },
    });

    expect(result.completed).toBe(true);
    expect(result.mainBotId).toBe("bot-main-existing");
    expect(result.existingBotIds).toEqual(["bot-main-existing"]);
    expect(result.createdBotIds).toEqual(["bot-new-fishcode"]);

    // Existing bot was NEVER overwritten or modified.
    expect(updatedBots).toHaveLength(0);

    // Only the new specialist bot was created, atomically, with idempotency_key and no wildcards.
    expect(createdBots).toHaveLength(1);
    expect(createdBots[0]).toMatchObject({
      idempotency_key: handoverBotIdempotencyKey("proj:fishcode"),
      name: "Payments & Backend",
      projects: ["fishcode"],
      allowed_computers: ["computer:395"],
      allowed_secrets: {},
    });

    // Tasks created: 2 attached (takeover + drain_and_close) + 1 restart_fresh = 3.
    // Neither `ignore` nor `agents_closed` got a task!
    expect(createdTasks).toHaveLength(3);

    // 1. takeover → POST /v1/bots/{id}/tasks with attached_thread + thread.handler.set
    expect(createdTasks[0]).toMatchObject({
      botId: "bot-new-fishcode",
      input: {
        title: "Fix Stripe webhook retries",
        project: "fishcode",
        attached_thread: {
          computer_id: "computer:395",
          box_id: 395,
          thread_id: "t-takeover",
          mode: "takeover",
          title: "Fix Stripe webhook retries",
          project_name: "fishcode",
        },
      },
    });

    // 2. drain_and_close → POST /v1/bots/{id}/tasks with attached_thread + thread.handler.set
    expect(createdTasks[1]).toMatchObject({
      botId: "bot-new-fishcode",
      input: {
        title: "Long refactor thread",
        attached_thread: {
          computer_id: "computer:395",
          box_id: 395,
          thread_id: "t-drain",
          mode: "drain_and_close",
        },
      },
    });

    // 3. restart_fresh → clean BotTask without attached_thread and WITHOUT touching old chat
    expect(createdTasks[2]).toMatchObject({
      botId: "bot-main-existing",
      input: {
        title: "Landing page copy",
        project: "uno-site",
        source_ref: {
          kind: "uno_thread",
          thread_id: "t-restart",
          computer_name: "Mac",
        },
      },
    });
    expect(createdTasks[2]!.input.attached_thread).toBeUndefined();

    // thread.handler.set called ONLY for takeover and drain_and_close — NEVER for restart_fresh, ignore, or agents_closed!
    expect(handlerCalls).toHaveLength(2);
    expect(handlerCalls[0]).toEqual({
      environmentId: "env-395",
      threadId: "t-takeover",
      handler: {
        kind: "bot",
        botId: "bot-new-fishcode",
        mode: "takeover",
        attachedTaskId: "task-1",
        pausedByHuman: false,
        label: "Payments & Backend",
      },
    });
    expect(handlerCalls[1]).toEqual({
      environmentId: "env-395",
      threadId: "t-drain",
      handler: {
        kind: "bot",
        botId: "bot-new-fishcode",
        mode: "drain_and_close",
        attachedTaskId: "task-2",
        pausedByHuman: false,
        label: "Payments & Backend",
      },
    });

    // Main bot received additive handover-import for assistant memory & automations.
    expect(handoverImports).toHaveLength(1);
    expect(handoverImports[0]!.botId).toBe("bot-main-existing");
    expect(handoverImports[0]!.input.facts).toEqual(["Prefers direct bullet summaries"]);
    expect(handoverImports[0]!.input.automations).toHaveLength(1);
    expect(disabledAutomations).toEqual(["auto-1"]);

    expect(result.handedOverDealsCount).toBe(2);
    expect(result.restartedDealsCount).toBe(1);
    expect(result.ignoredDealsCount).toBe(2);
    expect(result.importedAssistantMemory).toBe(true);
    expect(completeOnboardingSettings).toHaveBeenCalledTimes(1);
    expect(journalStore.saves.length).toBeGreaterThanOrEqual(2);
  });

  it("stops safely before creating bots on HTTP 409 journal version_conflict or read failure", async () => {
    const plan = makePlan();
    const selections = buildInitialHandoverSelections(plan);
    const createBot = vi.fn();
    const createTask = vi.fn();
    const setThreadBotHandler = vi.fn();

    const mockClient = {
      listBots: vi.fn(async () => []),
      createBot,
      createTask,
    } as unknown as FluidBotsClient;

    const conflictingStore: OnboardingJournalStore = {
      load: async () => ({ version: 3, journal: null }),
      save: async () => {
        throw new OnboardingJournalVersionConflictError(4, null);
      },
    };

    await expect(
      applyHandoverPlan({
        plan,
        selections,
        deps: {
          botsClient: mockClient,
          journalStore: conflictingStore,
          setThreadBotHandler,
        },
      }),
    ).rejects.toThrow(OnboardingJournalVersionConflictError);

    expect(createBot).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
    expect(setThreadBotHandler).not.toHaveBeenCalled();
    expect(
      formatHandoverApplyError(new OnboardingJournalVersionConflictError(4, null)),
    ).toContain("Повторить");

    // Read error on journal also halts before any mutation
    const brokenJournalStore: OnboardingJournalStore = {
      load: async () => {
        throw new Error("503 service unavailable");
      },
      save: async () => ({ version: 1, journal: null }),
    };

    await expect(
      applyHandoverPlan({
        plan,
        selections,
        deps: {
          botsClient: mockClient,
          journalStore: brokenJournalStore,
          setThreadBotHandler,
        },
      }),
    ).rejects.toThrow(HandoverApplyReadError);

    expect(createBot).not.toHaveBeenCalled();
  });
});
