import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  buildInitialHandoverSelections,
  resolveEffectiveDealMode,
} from "../../../uno2/onboarding/handoverApply";
import type {
  HandoverBotProposal,
  HandoverDeal,
  HandoverPlan,
} from "../../../uno2/onboarding/handoverTypes";
import { BotHandlerHeaderControls } from "../../chat/BotHandlerHeaderControls";
import {
  createLegacyAutomationDisabler,
  filterHandoverDeals,
  formatHandoverSummaryLine,
  formatOfflineComputerLine,
  HandoverScreenView,
  type HandoverScreenViewProps,
} from "./HandoverScreen";
import { buildHandoverTargetsFromComputers } from "./useHandoverFlow";

vi.mock("../../uno2/AddAISourceDialog", () => ({
  AddAISourceDialog: () => null,
}));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

function renderWithQuery(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function makeBaseViewProps(
  overrides: Partial<HandoverScreenViewProps> = {},
): HandoverScreenViewProps {
  return {
    rerun: false,
    phase: "start",
    aiReadiness: {
      unoAiReady: true,
      readyPlansCount: 1,
      readyKeysCount: 0,
      canContinue: true,
    },
    includeUnoChats: true,
    includeCliHistory: false,
    scanState: {
      phase: "collecting",
      activeCount: 18,
      projectsCount: 4,
      processed: 10,
      total: 18,
      completedComputers: 1,
      totalComputers: 2,
      offlineComputers: [
        {
          environment_id: "env-mac",
          computer_id: "computer:mac",
          name: "Mac",
          reason: "offline",
        },
      ],
      message: "",
      error: null,
    },
    plan: null,
    selections: null,
    dealsExpanded: false,
    dealsFilter: "all",
    applyProgress: null,
    applyError: null,
    onChangeIncludeUnoChats: () => undefined,
    onChangeIncludeCliHistory: () => undefined,
    onContinueFromAi: () => undefined,
    onStartScan: () => undefined,
    onToggleDealsExpanded: () => undefined,
    onChangeDealsFilter: () => undefined,
    onToggleDealIncluded: () => undefined,
    onChangeDealMode: () => undefined,
    onRenameNewBot: () => undefined,
    onApply: () => undefined,
    onSwitchToClassic: () => undefined,
    onExit: () => undefined,
    ...overrides,
  };
}

function makeFiveDealsPlan(): HandoverPlan {
  const deals: HandoverDeal[] = [
    {
      deal_id: "thread:c1:t1",
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      thread_id: "t1",
      project_canonical_id: "billing",
      project_name: "billing",
      title: "Доделать платёжную форму",
      goal: "Закончить платёжную форму и проверить вебхук",
      state: "waiting_human",
      last_result: "Ждёт проверки",
      waiting_for: "Подтвердить формат чека",
      turn_count: 9,
      compacted: false,
      agents_closed: false,
      recommended_mode: "takeover",
      recommended_reason: "Живой чат",
      assigned_bot_key: "proj:billing",
    },
    {
      deal_id: "thread:c1:t2",
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      thread_id: "t2",
      project_canonical_id: "billing",
      project_name: "billing",
      title: "Прогон тестов на сервере",
      goal: "Дождаться зелёного прогона",
      state: "active",
      last_result: "Идут e2e тесты",
      turn_count: 14,
      compacted: false,
      agents_closed: false,
      recommended_mode: "takeover",
      recommended_reason: "Активный прогон",
      assigned_bot_key: "proj:billing",
    },
    {
      deal_id: "thread:c1:t3",
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      thread_id: "t3",
      project_canonical_id: "billing",
      project_name: "billing",
      title: "Длинный рефакторинг API",
      goal: "Доделать последний шаг",
      state: "bloated",
      last_result: "Почти готово",
      turn_count: 46,
      compacted: true,
      agents_closed: false,
      recommended_mode: "drain_and_close",
      recommended_reason: "Длинный контекст",
      assigned_bot_key: "proj:billing",
    },
    {
      deal_id: "thread:c1:t4",
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      thread_id: "t4",
      project_canonical_id: "ops",
      project_name: "ops",
      title: "Утренняя сводка",
      goal: "Собрать дайджест",
      state: "idle_unfinished",
      last_result: "Черновик готов",
      turn_count: 12,
      compacted: false,
      agents_closed: false,
      recommended_mode: "restart_fresh",
      recommended_reason: "Начать начисто",
      assigned_bot_key: "main",
    },
    {
      deal_id: "thread:c1:t5",
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      thread_id: "t5",
      project_canonical_id: "ops",
      project_name: "ops",
      title: "Личный черновик договора",
      goal: "Только для человека",
      state: "waiting_human",
      last_result: "Ожидает владельца",
      turn_count: 3,
      compacted: false,
      agents_closed: true,
      recommended_mode: "ignore",
      recommended_reason: "Закрыт от агентов",
      assigned_bot_key: "main",
    },
  ];

  const bots: HandoverBotProposal[] = [
    {
      bot_key: "main",
      existing_bot_id: "bot-uno",
      is_existing: true,
      is_main: true,
      name: "Uno",
      role_summary: "Главный координатор",
      projects: ["ops"],
      workspace_paths: {},
      allowed_computers: ["computer:142"],
      default_hand: "computer:142",
      deal_ids: ["thread:c1:t4", "thread:c1:t5"],
      active_count: 1,
      waiting_count: 0,
      recent_memory_count: 3,
      top_highlights: ["Утренняя сводка"],
      inherit_assistant_memory: true,
    },
    {
      bot_key: "proj:billing",
      is_existing: false,
      is_main: false,
      name: "Billing Bot",
      role_summary: "Отвечает за платежи и биллинг",
      projects: ["billing"],
      workspace_paths: { billing: "~/projects/billing" },
      allowed_computers: ["computer:142"],
      default_hand: "computer:142",
      deal_ids: ["thread:c1:t1", "thread:c1:t2", "thread:c1:t3"],
      active_count: 2,
      waiting_count: 1,
      recent_memory_count: 4,
      top_highlights: [
        "Доделывает платёжную форму — ждёт проверки",
        "Идёт прогон тестов на сервере",
      ],
    },
  ];

  return {
    schema_version: 1,
    generated_at: "2026-12-19T20:00:00Z",
    fallback_used: false,
    summary: {
      total_deals: 5,
      to_handover: 4,
      to_ignore: 1,
      waiting_human: 2,
      active: 1,
      projects_count: 2,
      offline_computers: [],
      skipped_history_count: 2,
    },
    projects: [],
    deals,
    bots,
  };
}

function makeThreeHundredDealsPlan(): HandoverPlan {
  const deals: HandoverDeal[] = Array.from({ length: 300 }, (_, i) => {
    const isWaiting = i % 10 === 0;
    const isActive = i % 3 === 0 && !isWaiting;
    const isClosed = i === 7;
    const botKey = i % 2 === 0 ? "proj:uno-project" : "proj:infra";
    return {
      deal_id: `thread:c142:t-${i}`,
      source_kind: "uno_thread",
      computer_id: "computer:142",
      environment_id: "env-142",
      computer_name: "uno-work",
      box_id: 142,
      thread_id: `t-${i}`,
      project_canonical_id: i % 2 === 0 ? "uno-project" : "infra",
      project_name: i % 2 === 0 ? "uno-project" : "infra",
      title: `Дело #${i + 1}`,
      goal: `Цель дела #${i + 1}`,
      state: isWaiting ? "waiting_human" : isActive ? "active" : "done",
      last_result: `Итог #${i + 1}`,
      turn_count: 5,
      compacted: false,
      agents_closed: isClosed,
      recommended_mode: isClosed ? "ignore" : isWaiting || isActive ? "takeover" : "ignore",
      recommended_reason: isClosed ? "Закрыт от агентов" : "Авто",
      assigned_bot_key: botKey,
    };
  });

  return {
    schema_version: 1,
    generated_at: "2026-12-19T20:05:00Z",
    fallback_used: false,
    summary: {
      total_deals: 300,
      to_handover: 119,
      to_ignore: 181,
      waiting_human: 30,
      active: 90,
      projects_count: 3,
      offline_computers: [
        {
          environment_id: "env-mac",
          computer_id: "computer:mac",
          name: "Mac",
          reason: "offline",
        },
      ],
      skipped_history_count: 240,
    },
    projects: [],
    deals,
    bots: [
      {
        bot_key: "main",
        is_existing: false,
        is_main: true,
        name: "Главный бот",
        role_summary: "Координация всех проектов",
        projects: [],
        workspace_paths: {},
        allowed_computers: ["computer:142"],
        default_hand: "computer:142",
        deal_ids: [],
        active_count: 2,
        waiting_count: 1,
        recent_memory_count: 12,
        top_highlights: ["Утренний разбор", "Координация релизов"],
      },
      {
        bot_key: "proj:uno-project",
        is_existing: false,
        is_main: false,
        name: "Uno Product Bot",
        role_summary: "Продукт и интерфейс",
        projects: ["uno-project"],
        workspace_paths: {},
        allowed_computers: ["computer:142"],
        default_hand: "computer:142",
        deal_ids: deals.filter((d) => d.assigned_bot_key === "proj:uno-project").map((d) => d.deal_id),
        active_count: 7,
        waiting_count: 3,
        recent_memory_count: 12,
        top_highlights: ["Экран приёмки 2.0", "Исправление платежей", "Обновление доков"],
      },
      {
        bot_key: "proj:infra",
        is_existing: true,
        existing_bot_id: "bot-infra",
        is_main: false,
        name: "Infra Bot",
        role_summary: "Серверы и деплой",
        projects: ["infra"],
        workspace_paths: {},
        allowed_computers: ["computer:142"],
        default_hand: "computer:142",
        deal_ids: deals.filter((d) => d.assigned_bot_key === "proj:infra").map((d) => d.deal_id),
        active_count: 4,
        waiting_count: 1,
        recent_memory_count: 8,
        top_highlights: ["Обновление нод"],
      },
    ],
  };
}

describe("HandoverScreen (X4)", () => {
  it("renders Step 0 quick-start toggles with Uno chats ON and local CLI OFF by default", () => {
    const html = renderWithQuery(<HandoverScreenView {...makeBaseViewProps({ phase: "start" })} />);

    expect(html).toContain('data-testid="handover-step-start"');
    expect(html).toContain("Uno Work chats");
    expect(html).toContain("Terminal sessions");
    expect(html).toMatch(/data-testid="handover-toggle-uno-chats"[^>]*checked=""/);
    expect(html).not.toMatch(/data-testid="handover-toggle-cli-history"[^>]*checked=""/);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders Step 1 live counters and quiet offline computer note", () => {
    const html = renderWithQuery(
      <HandoverScreenView {...makeBaseViewProps({ phase: "scanning" })} />,
    );

    expect(html).toContain('data-testid="handover-step-scanning"');
    expect(html).toContain(
      "Found 18 open chats in 4 projects. Matching them to bots…",
    );
    expect(html).toContain('data-testid="handover-offline-notice"');
    expect(html).toContain("Mac is offline. Its chats will be picked up when it’s back.");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("Scenario 5 chats: renders 1 screen with all 5 rows immediately, 1 primary button, and locked agents_closed row", () => {
    const plan = makeFiveDealsPlan();
    const selections = buildInitialHandoverSelections(plan);

    const html = renderWithQuery(
      <HandoverScreenView
        {...makeBaseViewProps({
          phase: "review",
          plan,
          selections,
        })}
      />,
    );

    // Summary + single primary CTA
    expect(html).toContain(
      formatHandoverSummaryLine({ projectBotsCount: 1, toHandover: 4, toIgnore: 1 }),
    );
    expect(html).toContain('data-testid="handover-submit-btn"');
    expect(html).toContain("Hand over");

    // Existing bot has «уже есть» badge and NO rename input; new bot HAS rename input
    expect(html).toContain('data-testid="handover-bot-existing-badge-main"');
    expect(html).toContain("Already yours");
    expect(html).not.toContain('data-testid="handover-bot-name-input-main"');
    expect(html).toContain('data-testid="handover-bot-name-input-proj:billing"');

    // All 5 rows are shown immediately without requiring expansion
    expect(html).toContain('data-testid="handover-compact-deals-list"');
    expect(html).not.toContain('data-testid="handover-expand-deals-btn"');
    for (const deal of plan.deals) {
      expect(html).toContain(`data-testid="handover-deal-row-${deal.deal_id}"`);
    }

    // agents_closed: true deal is locked in ignore with «закрыт от агентов» badge and disabled controls
    expect(html).toContain('data-testid="handover-deal-agents-closed-thread:c1:t5"');
    expect(html).toContain("Private");
    expect(html).toMatch(/data-testid="handover-deal-checkbox-thread:c1:t5"[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="handover-deal-mode-thread:c1:t5"/);
    expect(html).toContain("Bot continues");
    expect(html).toContain("Finish, then close");
    expect(html).toContain("Start a fresh task");
    expect(html).toContain("Keep with me");
    expect(
      resolveEffectiveDealMode(plan.deals[4]!, { included: true, mode: "takeover", botKey: "main" }),
    ).toBe("ignore");

    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("Scenario 300 chats + 1 offline computer: renders compact bot cards without 300-row wall, shows offline notice, and expands with filters", () => {
    const plan = makeThreeHundredDealsPlan();
    const selections = buildInitialHandoverSelections(plan);

    // Default collapsed view: NO 300-row table!
    const collapsedHtml = renderWithQuery(
      <HandoverScreenView
        {...makeBaseViewProps({
          phase: "review",
          plan,
          selections,
          dealsExpanded: false,
        })}
      />,
    );

    expect(collapsedHtml).toContain('data-testid="handover-bot-card-main"');
    expect(collapsedHtml).toContain('data-testid="handover-bot-card-proj:uno-project"');
    expect(collapsedHtml).toContain('data-testid="handover-bot-card-proj:infra"');
    expect(collapsedHtml).toContain("Review all 300 chats");
    expect(collapsedHtml).toContain(formatOfflineComputerLine({ name: "Mac" }));
    expect(collapsedHtml).not.toContain('data-testid="handover-expanded-deals-panel"');
    expect(collapsedHtml).not.toContain('data-testid="handover-deal-row-thread:c142:t-0"');
    expect(collapsedHtml).not.toMatch(SIDE_STRIPE_RE);

    // Expanded view with filter "waiting_human": shows filter tabs and only waiting_human deals
    const waitingDeals = filterHandoverDeals(plan.deals, "waiting_human");
    const activeDeals = filterHandoverDeals(plan.deals, "active");
    expect(waitingDeals).toHaveLength(30);
    expect(activeDeals).toHaveLength(90);

    const expandedHtml = renderWithQuery(
      <HandoverScreenView
        {...makeBaseViewProps({
          phase: "review",
          plan,
          selections,
          dealsExpanded: true,
          dealsFilter: "waiting_human",
        })}
      />,
    );

    expect(expandedHtml).toContain('data-testid="handover-expanded-deals-panel"');
    expect(expandedHtml).toContain("All (300)");
    expect(expandedHtml).toContain("Need you (30)");
    expect(expandedHtml).toContain("Active (90)");
    expect(expandedHtml).toContain('data-testid="handover-deal-row-thread:c142:t-0"');
    // Deal #1 is `done`, so filtered out under `waiting_human`
    expect(expandedHtml).not.toContain('data-testid="handover-deal-row-thread:c142:t-1"');
    // Active selected mode label present
    expect(expandedHtml).toContain("Bot continues");
    expect(expandedHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders BotHandlerHeaderControls with «Вернуть себе» and conditional «Вернуть боту» when pausedByHuman", () => {
    const activeHtml = renderWithQuery(
      <BotHandlerHeaderControls
        environmentId={"env-142" as EnvironmentId}
        threadId={"t-1" as ThreadId}
        handler={{
          kind: "bot",
          botId: "bot-1",
          mode: "takeover",
          pausedByHuman: false,
          label: "Billing Bot",
        }}
      />,
    );

    expect(activeHtml).toContain('data-testid="chat-bot-handler-take-back"');
    expect(activeHtml).toContain("Take over");
    expect(activeHtml).not.toContain('data-testid="chat-bot-handler-resume"');
    expect(activeHtml).not.toMatch(SIDE_STRIPE_RE);

    const pausedHtml = renderWithQuery(
      <BotHandlerHeaderControls
        environmentId={"env-142" as EnvironmentId}
        threadId={"t-1" as ThreadId}
        handler={{
          kind: "bot",
          botId: "bot-1",
          mode: "takeover",
          pausedByHuman: true,
          label: "Billing Bot",
        }}
      />,
    );

    expect(pausedHtml).toContain('data-testid="chat-bot-handler-take-back"');
    expect(pausedHtml).toContain("Take over");
    expect(pausedHtml).toContain('data-testid="chat-bot-handler-resume"');
    expect(pausedHtml).toContain("Resume bot");
    expect(pausedHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("names the person's computer and its folders before new bots are made", () => {
    const plan = makeFiveDealsPlan();
    const html = renderWithQuery(
      <HandoverScreenView
        {...makeBaseViewProps({
          phase: "review",
          plan,
          selections: buildInitialHandoverSelections(plan),
          ownComputers: {
            computers: [
              {
                id: "12",
                name: "MacBook",
                botExecEnabled: true,
                botAllowedFolders: ["~/projects"],
                localPolicy: null,
              },
            ],
            off: new Set<string>(),
            setOff: () => undefined,
          },
        })}
      />,
    );
    expect(html).toContain('data-testid="own-computer-12"');
    expect(html).toContain("~/projects");
  });

  it("highlights bot name conflicts on cards and disables submit before POST /v1/bots", () => {
    const plan = makeFiveDealsPlan();
    const selections = buildInitialHandoverSelections(plan);

    // Rename new bot `proj:billing` into existing bot "Uno"
    const conflictHtml = renderWithQuery(
      <HandoverScreenView
        {...makeBaseViewProps({
          phase: "review",
          plan,
          selections: {
            ...selections,
            bots: {
              ...selections.bots,
              "proj:billing": { name: "uno" },
            },
          },
          existingBots: [{ id: "bot-uno", name: "Uno" }],
        })}
      />,
    );

    expect(conflictHtml).toContain('data-testid="handover-bot-name-error-proj:billing"');
    expect(conflictHtml).toContain("Already yours");
    expect(conflictHtml).toContain('aria-invalid="true"');
    expect(conflictHtml).toMatch(/disabled=""[^>]*data-testid="handover-submit-btn"|data-testid="handover-submit-btn"[^>]*disabled=""/);
    expect(conflictHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("createLegacyAutomationDisabler toggles enabled:false without deleting and reports offline machines", async () => {
    const updateFn = vi.fn(async () => ({}) as never);
    const disable = createLegacyAutomationDisabler(updateFn);

    await disable({
      automationId: "7",
      environmentId: "env-142" as EnvironmentId,
      title: "Morning digest",
      computerName: "uno-work",
    });

    expect(updateFn).toHaveBeenCalledTimes(1);
    expect(updateFn).toHaveBeenCalledWith({
      environmentId: "env-142",
      id: 7,
      patch: { enabled: false },
    });

    await expect(
      disable({
        automationId: "7",
        environmentId: undefined,
        title: "Morning digest",
        computerName: "Mac",
      }),
    ).rejects.toThrow(/is offline/);
  });

  it("buildHandoverTargetsFromComputers marks only desktop primary local non-helper non-box machines as isLocalMachine", () => {
    const computers = [
      {
        id: "remote-mac",
        name: "Remote Mac",
        kind: "mac" as const,
        status: "online" as const,
        protocol: null,
        serverVersion: null,
        detail: "",
        capabilities: [],
        environmentId: "env-remote-mac",
        boxId: null,
        connectedViaHelper: true,
        source: "local-helper" as const,
      },
      {
        id: "cloud-box",
        name: "uno-work",
        kind: "cloud_vm" as const,
        status: "online" as const,
        protocol: null,
        serverVersion: null,
        detail: "",
        capabilities: [],
        environmentId: "env-142",
        boxId: 142,
        connectedViaHelper: false,
        source: "daemon" as const,
      },
    ];

    // In web/non-desktop runtime (no window.desktopBridge), even a Mac is NOT isLocalMachine
    const webTargets = buildHandoverTargetsFromComputers(computers);
    expect(webTargets.every((t) => t.isLocalMachine === false)).toBe(true);
  });
});
