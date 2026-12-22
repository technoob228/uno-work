import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import type { AccountSharedBoard, BotBurst, BotProfile, BotTask } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { BotBurstRowCard, QueuePositionTag } from "./BotBurstCard";
import {
  BotInterimStatusLine,
  BotPersistedInterimTag,
  resolveLiveReplyPresentation,
  stripInterimDuplicateEta,
} from "./BotInterimStatus";
import { BotReviewPill, SharedBoardViewBody } from "./BotSharedBoardPanel";
import { describeTaskLine } from "../../uno2/taskLine.logic";
import { ActiveTasksBar } from "./BotTaskTrace";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useOptionalSidebar: () => null,
}));

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => null }));

const { FluidBotView } = await import("./FluidBotView");

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

const makeTask = (id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask => ({
  id,
  bot_id: "cooper",
  title: `Slice ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:05:00Z",
  ...extra,
});

describe("Wave 1 UI Glue", () => {
  it("resolves live interim -> streamed answer transitions without flicker or duplicated text", () => {
    const interim = {
      text: "Проверяю цены в вебе (~15–25 сек) — сразу пришлю ответ.",
      eta: "~15–25 сек",
      tools: ["web_search"],
      step: 1,
      at: "2026-12-16T10:00:02Z",
    };

    expect(stripInterimDuplicateEta(interim.text, interim.eta)).toBe(
      "Проверяю цены в вебе — сразу пришлю ответ.",
    );

    // Backend mirrors interim text onto step 1 on_delta for legacy clients: UI must NOT duplicate it.
    expect(
      resolveLiveReplyPresentation({
        liveStep: 1,
        liveText: interim.text,
        sseInterim: interim,
      }),
    ).toEqual({ kind: "interim", interim });

    // Once step 2 begins streaming the real answer, seamlessly switch to streamed text.
    expect(
      resolveLiveReplyPresentation({
        liveStep: 2,
        liveText: "Вот актуальные тарифы:",
        sseInterim: interim,
      }),
    ).toEqual({ kind: "streamed", text: "Вот актуальные тарифы:" });

    // Polled live_interim from GET /v1/bots/{id}/stream renders when no local SSE is active.
    expect(
      resolveLiveReplyPresentation({
        liveStep: 0,
        liveText: "",
        sseInterim: null,
        polledInterim: interim,
      }),
    ).toEqual({ kind: "interim", interim });

    const html = renderToStaticMarkup(<BotInterimStatusLine interim={interim} />);
    expect(html).toContain('data-testid="bot-live-interim"');
    expect(html).toContain("Проверяю цены в вебе — сразу пришлю ответ.");
    expect(html).toContain("~15–25 сек");
    // The words once, the ETA once beside them (the tooltip has the whole line).
    expect(html.replace(/ title="[^"]*"/g, "")).not.toContain("(~15–25 сек)");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders subtle muted ETA tag on persisted background handoff messages and hides once tasks finish", () => {
    const activeTasks = new Map<string, BotTask>([["t1", makeTask("t1", "running")]]);
    const activeHtml = renderToStaticMarkup(
      <BotPersistedInterimTag
        message={{ interim: true, eta: "~1–3 мин", task_ids: ["t1"] }}
        taskById={activeTasks}
      />,
    );
    expect(activeHtml).toContain('data-testid="bot-message-interim-tag"');
    expect(activeHtml).toContain("In background");
    expect(activeHtml).toContain("~1–3 мин");
    expect(activeHtml).not.toMatch(SIDE_STRIPE_RE);

    const finishedTasks = new Map<string, BotTask>([["t1", makeTask("t1", "done")]]);
    const doneHtml = renderToStaticMarkup(
      <BotPersistedInterimTag
        message={{ interim: true, eta: "~1–3 мин", task_ids: ["t1"] }}
        taskById={finishedTasks}
      />,
    );
    expect(doneHtml).toBe("");
  });

  it("renders a parallel burst as one calm group card with progress bar and queue_position tag", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const slices = [
      makeTask("s1", "done", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 1,
        burst_total: 6,
      }),
      makeTask("s2", "done", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 2,
        burst_total: 6,
      }),
      makeTask("s3", "done", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 3,
        burst_total: 6,
      }),
      makeTask("s4", "done", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 4,
        burst_total: 6,
      }),
      makeTask("s5", "running", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 5,
        burst_total: 6,
      }),
      makeTask("s6", "queued", {
        burst_id: "b1",
        burst_title: "Аудит 6 сервисов",
        burst_index: 6,
        burst_total: 6,
        live_snapshot: {
          phase: "queued",
          step: 0,
          current_action: "Queued",
          queue_position: 2,
          updated_at: "2026-12-16T10:05:00Z",
        },
      }),
    ];
    const burst: BotBurst = {
      id: "b1",
      bot_id: "cooper",
      title: "Аудит 6 сервисов",
      task_ids: slices.map((s) => s.id),
      total: 6,
      done: 4,
      failed: 0,
      cancelled: 0,
      status: "running",
      created_at: "2026-12-16T10:00:00Z",
      updated_at: "2026-12-16T10:05:00Z",
    };

    expect(describeTaskLine(slices, [burst], [])).toEqual({
      text: "Working on: Аудит 6 сервисов (4 of 6 done)",
      tone: "quiet",
    });

    const cardHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <BotBurstRowCard
          botId="cooper"
          botName="Cooper"
          botEmoji="🧭"
          showBot
          burst={{
            id: "b1",
            title: "Аудит 6 сервисов",
            total: 6,
            done: 4,
            failed: 0,
            cancelled: 0,
            running: 2,
            status: "running",
          }}
        />
      </QueryClientProvider>,
    );
    expect(cardHtml).toContain('data-testid="burst-card-b1"');
    expect(cardHtml).toContain("Batch: 4/6 done");
    expect(cardHtml).toContain('role="progressbar"');
    expect(cardHtml).not.toMatch(SIDE_STRIPE_RE);

    const queueHtml = renderToStaticMarkup(<QueuePositionTag position={2} />);
    expect(queueHtml).toContain("Queued #2");
    expect(queueHtml).not.toMatch(SIDE_STRIPE_RE);

    // ActiveTasksBar collapses the 6 burst slices into ONE burst row.
    const barHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <ActiveTasksBar
          botId="cooper"
          botName="Cooper"
          botEmoji="🧭"
          activeTasks={slices.filter((s) => s.status !== "done")}
          finishedTasks={slices.filter((s) => s.status === "done")}
          bursts={[burst]}
          computers={[]}
          expanded
          onExpandedChange={() => undefined}
          focusTaskId={null}
          busy={false}
          onSteer={async () => undefined}
          onStop={async () => undefined}
        />
      </QueryClientProvider>,
    );
    expect(barHtml).toContain('data-testid="burst-card-b1"');
    expect(barHtml).not.toContain('data-testid="bot-task-card-s5"');
    expect(barHtml).not.toContain('data-testid="bot-task-card-s6"');
  });

  it("renders Focus/Review pill quietly (hidden at 0/0) and renders the Cross-Bot Shared Board view", () => {
    const quietPill = renderToStaticMarkup(
      <BotReviewPill
        activeCount={0}
        waitingReviewCount={0}
        reviewOpen={false}
        onToggle={() => undefined}
      />,
    );
    expect(quietPill).toBe("");

    const activePill = renderToStaticMarkup(
      <BotReviewPill
        activeCount={3}
        waitingReviewCount={2}
        reviewOpen={false}
        onToggle={() => undefined}
      />,
    );
    expect(activePill).toContain('data-testid="bot-review-pill"');
    expect(activePill).toContain("3 running · 2 to review");
    expect(activePill).not.toMatch(SIDE_STRIPE_RE);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const bots = [
      { id: "cooper", name: "Cooper", emoji: "🧭" },
      { id: "seersite", name: "Seersite", emoji: "🔭" },
    ] as BotProfile[];
    const board: AccountSharedBoard = {
      updated_at: "2026-12-16T12:00:00Z",
      bots_count: 2,
      active_count: 3,
      waiting_review_count: 2,
      tasks: [
        {
          bot_id: "cooper",
          bot_name: "Cooper",
          bot_emoji: "🧭",
          task_id: "t_review_1",
          title: "Релиз лендинга",
          status: "waiting_user",
          needs_review: true,
          summary: "Выкатывать на прод сейчас?",
          updated_at: "2026-12-16T11:55:00Z",
        },
        {
          bot_id: "seersite",
          bot_name: "Seersite",
          bot_emoji: "🔭",
          task_id: "t_review_2",
          title: "Аудит SEO",
          status: "done",
          needs_review: true,
          summary: "Отчёт готов",
          artifact_urls: ["https://report.uno4.me/seo"],
          updated_at: "2026-12-16T11:50:00Z",
        },
        {
          bot_id: "seersite",
          bot_name: "Seersite",
          bot_emoji: "🔭",
          task_id: "t_queued",
          title: "Проверка метатегов",
          status: "queued",
          summary: "",
          queue_position: 2,
          updated_at: "2026-12-16T11:58:00Z",
        },
      ],
      bursts: [
        {
          bot_id: "cooper",
          bot_name: "Cooper",
          bot_emoji: "🧭",
          burst_id: "b_live",
          title: "Сравнение 6 конкурентов",
          total: 6,
          done: 4,
          failed: 0,
          cancelled: 0,
          running: 2,
          queued: 0,
          waiting_user: 0,
          status: "running",
          updated_at: "2026-12-16T11:59:00Z",
        },
      ],
    };

    const panelHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <SharedBoardViewBody
          board={board}
          bots={bots}
          returnLabel="Launch Plan.md"
          onClose={() => undefined}
          onOpenChat={() => undefined}
          onOpenArtifact={() => undefined}
        />
      </QueryClientProvider>,
    );

    expect(panelHtml).toContain('data-testid="bot-shared-board-panel"');
    expect(panelHtml).toContain("Review");
    expect(panelHtml).toContain("All bots");
    expect(panelHtml).toContain("Back");
    expect(panelHtml).toContain("To review");
    expect(panelHtml).toContain("Running now");
    expect(panelHtml).toContain("Релиз лендинга");
    expect(panelHtml).toContain("Accept");
    expect(panelHtml).toContain("Reply");
    expect(panelHtml).toContain('data-testid="board-artifact-');
    expect(panelHtml).toContain("Сравнение 6 конкурентов");
    expect(panelHtml).toContain("Batch: 4/6 done");
    expect(panelHtml).toContain("Queued #2");
    expect(panelHtml).not.toMatch(/Ждут|Разгон|Приёмка/);
    expect(panelHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("wires live_interim, persisted interim ETA tag, and Shared Board pill inside FluidBotView", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
    queryClient.setQueryData(uno2QueryKeys.botTasks("cooper"), []);
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
      active_tasks: [],
      live_interim: {
        text: "Ищу свежие цифры по Stripe (~15–25 сек).",
        eta: "~15–25 сек",
        tools: ["web_search"],
        step: 1,
        at: "2026-12-16T12:00:01Z",
      },
      messages: [
        {
          seq: 1,
          id: "m_handoff",
          sender: "bot",
          text: "Запустил аудит в фоне — напишу, как закончу.",
          interim: true,
          eta: "~1–3 мин",
          created_at: "2026-12-16T11:59:00Z",
        },
      ],
    });
    queryClient.setQueryData(uno2QueryKeys.sharedBoard, {
      updated_at: "2026-12-16T12:00:00Z",
      bots_count: 2,
      active_count: 3,
      waiting_review_count: 2,
      tasks: [],
      bursts: [],
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-live-interim"');
    expect(html).toContain("Ищу свежие цифры по Stripe.");
    expect(html).toContain("~15–25 сек");
    expect(html).toContain('data-testid="bot-message-interim-tag"');
    expect(html).toContain("~1–3 мин");
    expect(html).toContain('data-testid="bot-review-pill"');
    expect(html).toContain("3 running · 2 to review");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });
});
