import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import type { BotProfile, BotTask } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { BotBurstRowCard, QueuePositionTag } from "./BotBurstCard";
import {
  BotInterimStatusLine,
  resolveLiveReplyPresentation,
  stripInterimDuplicateEta,
} from "./BotInterimStatus";
import { describeTaskLine } from "../../uno2/taskLine.logic";
import { groupTasks } from "../../uno2/taskApp.logic";
import { BotTaskLine, useTaskLine } from "./BotTaskLine";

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

const { FluidBotView, streamTailKey } = await import("./FluidBotView");

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

const makeTask = (id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask => ({
  id,
  bot_id: "scout",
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
    const rows = groupTasks([{ id: "scout", name: "Scout" } as BotProfile], { scout: slices });
    expect(rows).toHaveLength(1);
    expect(describeTaskLine(rows, [])).toMatchObject({
      text: "Working on: Аудит 6 сервисов",
      more: ["4 of 6 done"],
      tone: "quiet",
    });

    const cardHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <BotBurstRowCard
          botId="scout"
          botName="Scout"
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

    // The line under the message box counts the six parts as one job, in one button.
    const Line = () => (
      <BotTaskLine
        line={useTaskLine({ botId: "scout", now: rows, shown: null })}
        onOpen={() => undefined}
      />
    );
    const lineHtml = renderToStaticMarkup(<Line />);
    expect(lineHtml).toContain("Working on: Аудит 6 сервисов");
    expect(lineHtml).toContain("4 of 6 done");
    expect(lineHtml.match(/<button/g)?.length).toBe(1);
    expect(lineHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("wires live_interim, and no badge under a message that started a task", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), []);
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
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
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-live-interim"');
    expect(html).toContain("Ищу свежие цифры по Stripe.");
    expect(html).toContain("~15–25 сек");
    // The task's own card says it is being worked on: no second badge under the words.
    expect(html).not.toContain("In background");
    expect(html).not.toContain("~1–3 мин");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders polled live_reply through appearing -> updating -> clearing on final message with zero duplicates or side stripes", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const freshAt = new Date().toISOString();

    // Presentation helper: polled live_reply displays streamed text; local SSE wins when active.
    const polled = {
      text: "Проверил логи: ошибок нет",
      updated_at: freshAt,
      run_id: "live_wake_1",
      task_id: "tsk_logs",
    };
    expect(
      resolveLiveReplyPresentation({
        liveStep: 0,
        liveText: "",
        sseInterim: null,
        polledLiveReply: polled,
      }),
    ).toEqual({ kind: "streamed", text: "Проверил логи: ошибок нет" });
    expect(
      resolveLiveReplyPresentation({
        liveStep: 1,
        liveText: "Локальный SSE ответ",
        sseInterim: null,
        polledLiveReply: polled,
      }),
    ).toEqual({ kind: "streamed", text: "Локальный SSE ответ" });

    const renderWithStream = (stream: {
      messages: readonly Record<string, unknown>[];
      live_reply?: typeof polled;
    }) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(uno2QueryKeys.bots, bots);
      queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), []);
      queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
        active_tasks: [],
        ...stream,
      });
      return renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <FluidBotView botId="scout" />
        </QueryClientProvider>,
      );
    };

    const baseMessages = [
      {
        seq: 1,
        id: "m_user",
        sender: "user",
        text: "Проверь логи стейджинга",
        created_at: freshAt,
      },
    ];

    // Step 1: live_reply appears after task completion
    const html1 = renderWithStream({
      messages: baseMessages,
      live_reply: { ...polled, text: "Проверил логи стейджинга:" },
    });
    expect(html1).toContain('data-testid="bot-live-reply"');
    expect(html1).toContain('data-live-source="polled"');
    expect(html1).toContain("Проверил логи стейджинга:");
    expect(html1).not.toMatch(SIDE_STRIPE_RE);

    // Step 2: live_reply updates word-by-word
    const html2 = renderWithStream({
      messages: baseMessages,
      live_reply: {
        ...polled,
        text: "Проверил логи стейджинга: все 3 сервиса отвечают стабильно, 5xx нет.",
      },
    });
    expect(html2).toContain('data-testid="bot-live-reply"');
    expect(html2).toContain("все 3 сервиса отвечают стабильно, 5xx нет.");
    expect(html2).not.toMatch(SIDE_STRIPE_RE);

    // Step 3: final message lands and live_reply clears -> zero live slot, zero duplication
    const finalText = "Проверил логи стейджинга: все 3 сервиса отвечают стабильно, 5xx нет.";
    const html3 = renderWithStream({
      messages: [
        ...baseMessages,
        {
          seq: 2,
          id: "m_final",
          sender: "bot",
          text: finalText,
          created_at: freshAt,
        },
      ],
    });
    expect(html3).not.toContain('data-testid="bot-live-reply"');
    expect(html3).toContain('data-testid="bot-message-m_final"');
    expect(html3.split(finalText).length - 1).toBe(1);
    expect(html3).not.toMatch(SIDE_STRIPE_RE);

    // Step 4: empty conversation with active live_reply (e.g. first_look) renders live bubble cleanly
    const htmlEmpty = renderWithStream({
      messages: [],
      live_reply: { ...polled, text: "Привет! Я уже посмотрел твои проекты." },
    });
    expect(htmlEmpty).toContain('data-testid="bot-live-reply"');
    expect(htmlEmpty).toContain("Привет! Я уже посмотрел твои проекты.");
    expect(htmlEmpty).not.toContain('data-testid="bot-starters"');
    expect(htmlEmpty).not.toMatch(SIDE_STRIPE_RE);

    // Step 5: auto-scroll tail key updates as polled live_reply.text grows for the same run_id
    const lastMessage = { id: "m_user", seq: 1 };
    const kIdle = streamTailKey({
      botId: "scout",
      lastMessage,
      unresolvedOptimisticCount: 0,
      polledLiveReply: null,
    });
    const kChunk1 = streamTailKey({
      botId: "scout",
      lastMessage,
      unresolvedOptimisticCount: 0,
      polledLiveReply: { run_id: "live_wake_1", text: "Проверил логи" },
    });
    const kChunk2 = streamTailKey({
      botId: "scout",
      lastMessage,
      unresolvedOptimisticCount: 0,
      polledLiveReply: { run_id: "live_wake_1", text: "Проверил логи: все 3 сервиса отвечают стабильно." },
    });
    expect(kChunk1).not.toBe(kIdle);
    expect(kChunk2).not.toBe(kChunk1);
  });
});
