/**
 * Calm Focus ("Разгон") vs Review ("Приёмка") strip pill and Cross-Bot Shared
 * Board right-panel view (`GET /v1/board` with graceful fallback).
 *
 * - `BotFocusReviewPill`: quiet status strip in the bot header (`3 в работе · 2 ждут приёмки`).
 *   Completely absent when both counts are 0.
 * - `BotSharedBoardPanel`: right-panel overlay showing:
 *     1) **Ждут приёмки** cards across all bots (Accept/Close, Reply/Steer, Open artifact/trace)
 *     2) **Идут сейчас (все боты)** compact 1-line-per-task/burst list with bot face + progress
 *     3) One-click **← Разгон** button returning cleanly to whatever artifact/draft/files
 *        tab the user had open.
 *
 * Zero colored side stripes, zero visual noise, Light & Dark theme ready.
 *
 * @module components/uno2/BotSharedBoardPanel
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ExternalLinkIcon,
  FileTextIcon,
  MessageSquareIcon,
} from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { type BotReviewPanelTab, useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { burstProgressMetrics, formatQueuePositionLabel } from "../../uno2/botBursts.logic";
import { sanitizeHumanTaskText, useHumanTaskActions } from "../../uno2/humanTasksApi";
import { useDeliverablesShelf } from "../../uno2/proactive/useProactive";
import {
  formatFocusReviewStripLabel,
  partitionSharedBoard,
  useAccountSharedBoard,
  useBurstActions,
} from "../../uno2/sharedBoardApi";
import type {
  AccountSharedBoard,
  BotProfile,
  SharedBoardBurstEntry,
  SharedBoardTaskEntry,
} from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import { makeAppFile, useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { BotBurstRowCard, BurstProgressBar, QueuePositionTag } from "./BotBurstCard";
import { DeliverablesShelfPanel } from "./DeliverablesShelfPanel";
import { BotMonogram, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { absoluteUrl } from "./usePanelOpener";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function taskStatusShort(task: SharedBoardTaskEntry): string {
  if (task.status === "waiting_user") return "Ждёт ответа";
  if (task.status === "failed") return "Ошибка";
  if (task.status === "done") return "Готово";
  if (task.status === "queued") {
    return formatQueuePositionLabel(task.queue_position) ?? "В очереди";
  }
  if (task.status === "running") return "В работе";
  return "Остановлено";
}

function taskDotTone(status: SharedBoardTaskEntry["status"]): "ok" | "attention" | "off" {
  if (status === "waiting_user" || status === "failed") return "attention";
  if (status === "running" || status === "done") return "ok";
  return "off";
}

/**
 * Calm Focus/Review status strip for the bot chat header (`3 в работе · 2 ждут приёмки`).
 * Returns `null` when both counts are zero so Focus mode stays completely quiet.
 */
export function BotFocusReviewPill(props: {
  readonly activeCount: number;
  readonly waitingReviewCount: number;
  readonly reviewOpen: boolean;
  readonly onToggle: () => void;
}) {
  const label = formatFocusReviewStripLabel(props.activeCount, props.waitingReviewCount);
  if (!label) return null;

  const hasReview = props.waitingReviewCount > 0;
  return (
    <button
      type="button"
      onClick={props.onToggle}
      aria-pressed={props.reviewOpen}
      data-testid="bot-focus-review-pill"
      title={props.reviewOpen ? "Вернуться в режим Разгон" : "Открыть Приёмку и задачи всех ботов"}
      className={cn(
        "no-drag inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs tabular-nums transition-colors",
        props.reviewOpen
          ? "border-border bg-secondary font-medium text-foreground"
          : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <StatusDot tone={hasReview ? "attention" : "ok"} />
      <span className="truncate">{label}</span>
    </button>
  );
}

function BoardReviewTaskCard(props: {
  readonly task: SharedBoardTaskEntry;
  readonly botProfile?: BotProfile | undefined;
  readonly onOpenChat: (botId: string, taskId?: string) => void;
  readonly onOpenArtifact: (url: string, title: string) => void;
}) {
  const { task } = props;
  const actions = useHumanTaskActions();
  const { steerTask } = useBotMutations();
  const [dismissed, setDismissed] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");

  if (dismissed) return null;

  const busy = actions.closeTask.isPending || steerTask.isPending || actions.rejectTask.isPending;
  const isWaiting = task.status === "waiting_user";
  const cleanSummary = sanitizeHumanTaskText(task.summary);
  const firstArtifactUrl = task.artifact_urls?.[0] ?? null;
  const monogramBot = props.botProfile ?? { id: task.bot_id, emoji: task.bot_emoji };

  const handleAccept = async () => {
    if (busy) return;
    setDismissed(true);
    try {
      await actions.closeTask.mutateAsync({ botId: task.bot_id, taskId: task.task_id });
    } catch (error) {
      setDismissed(false);
      toastManager.add({
        type: "error",
        title: "Не удалось закрыть задачу",
        description: errorMessage(error),
      });
    }
  };

  const handleReplySubmit = async (event: FormEvent) => {
    event.preventDefault();
    const text = replyText.trim();
    if (!text || busy) return;
    try {
      if (isWaiting || task.status === "running" || task.status === "queued") {
        await steerTask.mutateAsync({
          botId: task.bot_id,
          taskId: task.task_id,
          input: { text },
        });
      } else {
        await actions.rejectTask.mutateAsync({
          botId: task.bot_id,
          taskId: task.task_id,
          comment: text,
          wish: task.title,
          active: false,
        });
      }
      setReplyText("");
      setReplyOpen(false);
      toastManager.add({ type: "success", title: `Отправлено боту ${task.bot_name}` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Не удалось отправить",
        description: errorMessage(error),
      });
    }
  };

  return (
    <article
      data-testid={`board-review-task-${task.task_id}`}
      className="rounded-xl border border-border/80 bg-card p-3 transition-colors"
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">
          <BotMonogram name={task.bot_name} bot={monogramBot} size="sm" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-2xs font-medium text-muted-foreground">
              {task.bot_name}
              {task.project ? ` · ${task.project}` : ""}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
              <StatusDot tone={taskDotTone(task.status)} />
              <span>{taskStatusShort(task)}</span>
            </span>
          </div>
          <p className="mt-0.5 text-[0.8125rem] font-medium leading-snug text-foreground">
            {task.title}
          </p>
          {cleanSummary ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {cleanSummary}
            </p>
          ) : null}

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <QuietButton
              disabled={busy}
              onClick={() => void handleAccept()}
              data-testid={`board-accept-${task.task_id}`}
              className="h-7 px-2.5 text-xs"
            >
              <CheckIcon className="size-3" />
              Принять
            </QuietButton>
            <TextAction
              disabled={busy}
              onClick={() => setReplyOpen((prev) => !prev)}
              data-testid={`board-reply-toggle-${task.task_id}`}
              className="px-1.5 py-1 text-xs"
            >
              <MessageSquareIcon className="size-3" />
              {isWaiting ? "Ответить" : "Поправить"}
            </TextAction>
            {firstArtifactUrl ? (
              <TextAction
                onClick={() => props.onOpenArtifact(firstArtifactUrl, task.title)}
                data-testid={`board-artifact-${task.task_id}`}
                className="px-1.5 py-1 text-xs"
              >
                <ExternalLinkIcon className="size-3" />
                Артефакт
              </TextAction>
            ) : (
              <TextAction
                onClick={() => props.onOpenChat(task.bot_id, task.task_id)}
                data-testid={`board-trace-${task.task_id}`}
                className="px-1.5 py-1 text-xs"
              >
                <FileTextIcon className="size-3" />
                Лог
              </TextAction>
            )}
          </div>

          {replyOpen ? (
            <form
              onSubmit={(event) => void handleReplySubmit(event)}
              className="mt-2 flex items-center gap-1.5"
              data-testid={`board-reply-form-${task.task_id}`}
            >
              <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-border bg-background focus-within:border-foreground/25">
                <input
                  value={replyText}
                  onChange={(event) => setReplyText(event.target.value)}
                  placeholder={isWaiting ? "Ответ боту…" : "Что поправить…"}
                  aria-label={isWaiting ? "Ответ боту" : "Что поправить"}
                  disabled={busy}
                  className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
                />
                <button
                  type="submit"
                  aria-label="Отправить"
                  disabled={busy || !replyText.trim()}
                  className="mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  <ArrowUpIcon className="size-3.5" />
                </button>
              </div>
              <TextAction
                onClick={() => props.onOpenChat(task.bot_id, task.task_id)}
                className="shrink-0 text-xs"
              >
                В чат
              </TextAction>
            </form>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function BoardReviewBurstCard(props: {
  readonly burst: SharedBoardBurstEntry;
  readonly botProfile?: BotProfile | undefined;
  readonly onOpenChat: (botId: string, taskId?: string) => void;
}) {
  const { burst } = props;
  const { closeOrCancelBurst } = useBurstActions();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  const handleClose = async (mode: "close" | "cancel") => {
    if (closeOrCancelBurst.isPending) return;
    setDismissed(true);
    try {
      await closeOrCancelBurst.mutateAsync({
        botId: burst.bot_id,
        burstId: burst.burst_id,
        mode,
      });
    } catch (error) {
      setDismissed(false);
      toastManager.add({
        type: "error",
        title: "Не удалось закрыть залп",
        description: errorMessage(error),
      });
    }
  };

  return (
    <div
      data-testid={`board-review-burst-${burst.burst_id}`}
      className="rounded-xl border border-border/80 bg-card px-3 py-1"
    >
      <BotBurstRowCard
        botId={burst.bot_id}
        botName={burst.bot_name}
        botEmoji={burst.bot_emoji}
        botProfile={props.botProfile}
        showBot
        burst={{
          id: burst.burst_id,
          title: burst.title,
          total: burst.total,
          done: burst.done,
          failed: burst.failed,
          cancelled: burst.cancelled,
          running: burst.running,
          status: burst.status,
        }}
        busy={closeOrCancelBurst.isPending}
        onOpenConversation={props.onOpenChat}
        onCloseOrCancel={(mode) => void handleClose(mode)}
      />
      <div className="flex items-center gap-2 pb-2 pl-7">
        <QuietButton
          disabled={closeOrCancelBurst.isPending}
          onClick={() => void handleClose("close")}
          data-testid={`board-accept-burst-${burst.burst_id}`}
          className="h-7 px-2.5 text-xs"
        >
          <CheckIcon className="size-3" />
          Принять
        </QuietButton>
        <TextAction onClick={() => props.onOpenChat(burst.bot_id)} className="px-1.5 py-1 text-xs">
          <MessageSquareIcon className="size-3" />В чат
        </TextAction>
      </div>
    </div>
  );
}

function ActiveBoardCompactList(props: {
  readonly activeTasks: readonly SharedBoardTaskEntry[];
  readonly activeBursts: readonly SharedBoardBurstEntry[];
  readonly botById: ReadonlyMap<string, BotProfile>;
  readonly onOpenChat: (botId: string, taskId?: string) => void;
}) {
  const { activeTasks, activeBursts, botById, onOpenChat } = props;
  if (activeTasks.length === 0 && activeBursts.length === 0) {
    return (
      <p className="px-1 py-1 text-xs text-muted-foreground" data-testid="board-active-empty">
        Сейчас ничего не выполняется
      </p>
    );
  }

  return (
    <ul className="flex flex-col gap-1" data-testid="board-active-list">
      {activeBursts.map((burst) => {
        const metrics = burstProgressMetrics({
          total: burst.total,
          done: burst.done,
          failed: burst.failed,
          cancelled: burst.cancelled,
          running: burst.running,
          status: burst.status,
        });
        const monogramBot = botById.get(burst.bot_id) ?? {
          id: burst.bot_id,
          emoji: burst.bot_emoji,
        };
        return (
          <li key={`burst:${burst.bot_id}:${burst.burst_id}`} className="list-none">
            <button
              type="button"
              onClick={() => onOpenChat(burst.bot_id)}
              data-testid={`board-active-burst-${burst.burst_id}`}
              className="flex w-full cursor-pointer flex-col gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
            >
              <div className="flex min-w-0 items-center gap-2">
                <BotMonogram name={burst.bot_name} bot={monogramBot} size="sm" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {burst.title}
                </span>
                <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                  {metrics.label}
                </span>
              </div>
              <div className="pl-7">
                <BurstProgressBar
                  burst={{
                    total: burst.total,
                    done: burst.done,
                    failed: burst.failed,
                    cancelled: burst.cancelled,
                    running: burst.running,
                    status: burst.status,
                  }}
                />
              </div>
            </button>
          </li>
        );
      })}
      {activeTasks.map((task) => {
        const monogramBot = botById.get(task.bot_id) ?? {
          id: task.bot_id,
          emoji: task.bot_emoji,
        };
        const queueLabel = formatQueuePositionLabel(task.queue_position);
        return (
          <li key={`task:${task.bot_id}:${task.task_id}`} className="list-none">
            <button
              type="button"
              onClick={() => onOpenChat(task.bot_id, task.task_id)}
              data-testid={`board-active-task-${task.task_id}`}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
            >
              <BotMonogram name={task.bot_name} bot={monogramBot} size="sm" />
              <span className="min-w-0 flex-1 truncate text-xs text-foreground">{task.title}</span>
              {queueLabel ? (
                <QueuePositionTag position={task.queue_position} />
              ) : (
                <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                  <StatusDot tone={taskDotTone(task.status)} />
                  <span>{taskStatusShort(task)}</span>
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Pure presentation body of the Review & Shared Board view — used both inside
 * `PreviewPane` and in standalone unit tests.
 */
export function SharedBoardViewBody(props: {
  readonly board: AccountSharedBoard;
  readonly bots: readonly BotProfile[];
  readonly activeTab?: BotReviewPanelTab;
  readonly deliverablesCount?: number;
  readonly onChangeTab?: (tab: BotReviewPanelTab) => void;
  readonly deliverablesNode?: import("react").ReactNode;
  readonly returnLabel?: string | undefined;
  readonly onReturnToFocus: () => void;
  readonly onOpenChat: (botId: string, taskId?: string) => void;
  readonly onOpenArtifact: (url: string, title: string) => void;
}) {
  const partitioned = useMemo(() => partitionSharedBoard(props.board), [props.board]);
  const botById = useMemo(
    () => new Map(props.bots.map((bot) => [bot.id, bot] as const)),
    [props.bots],
  );
  const reviewCount = partitioned.reviewTasks.length + partitioned.reviewBursts.length;
  const activeCount = partitioned.activeTasks.length + partitioned.activeBursts.length;
  const activeTab: BotReviewPanelTab = props.activeTab ?? "review";

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="bot-shared-board-panel"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <div
          className="flex min-w-0 items-center gap-1"
          role="tablist"
          aria-label="Приёмка и полка Готовое"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "review"}
            data-testid="right-panel-tab-review"
            onClick={() => props.onChangeTab?.("review")}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] transition-colors",
              activeTab === "review"
                ? "bg-muted font-semibold text-foreground"
                : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            <span>Приёмка</span>
            <span className="shrink-0 rounded-md bg-background/80 px-1.5 py-px text-2xs font-normal text-muted-foreground">
              Все боты
            </span>
          </button>

          {props.onChangeTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "deliverables"}
              data-testid="right-panel-tab-deliverables"
              onClick={() => props.onChangeTab?.("deliverables")}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] transition-colors",
                activeTab === "deliverables"
                  ? "bg-muted font-semibold text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              <span>Готовое</span>
              {props.deliverablesCount && props.deliverablesCount > 0 ? (
                <span className="shrink-0 rounded-md bg-background/80 px-1.5 py-px text-2xs tabular-nums text-muted-foreground">
                  {props.deliverablesCount}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>

        <TextAction
          onClick={props.onReturnToFocus}
          data-testid="board-return-to-focus"
          title={
            props.returnLabel
              ? `Вернуться в Разгон (${props.returnLabel})`
              : "Вернуться в режим Разгон"
          }
          className="gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          <span>Разгон</span>
        </TextAction>
      </div>

      {activeTab === "deliverables" && props.deliverablesNode ? (
        props.deliverablesNode
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
          <section data-testid="shared-board-review-section">
            <div className="mb-2 flex items-center gap-1.5 px-0.5">
              <h4 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
                Ждут приёмки
              </h4>
              {reviewCount > 0 ? (
                <span className="text-2xs tabular-nums text-muted-foreground/80">
                  {reviewCount}
                </span>
              ) : null}
            </div>
            {reviewCount === 0 ? (
              <p
                className="rounded-xl border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground"
                data-testid="board-review-empty"
              >
                Всё разобрано — приёмка пуста
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {partitioned.reviewBursts.map((burst) => (
                  <BoardReviewBurstCard
                    key={`rev-burst:${burst.bot_id}:${burst.burst_id}`}
                    burst={burst}
                    botProfile={botById.get(burst.bot_id)}
                    onOpenChat={props.onOpenChat}
                  />
                ))}
                {partitioned.reviewTasks.map((task) => (
                  <BoardReviewTaskCard
                    key={`rev-task:${task.bot_id}:${task.task_id}`}
                    task={task}
                    botProfile={botById.get(task.bot_id)}
                    onOpenChat={props.onOpenChat}
                    onOpenArtifact={props.onOpenArtifact}
                  />
                ))}
              </div>
            )}
          </section>

          <section
            className="mt-5 border-t border-border/60 pt-4"
            data-testid="shared-board-active-section"
          >
            <div className="mb-2 flex items-center gap-1.5 px-0.5">
              <h4 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
                Идут сейчас (все боты)
              </h4>
              {activeCount > 0 ? (
                <span className="text-2xs tabular-nums text-muted-foreground/80">
                  {activeCount}
                </span>
              ) : null}
            </div>
            <ActiveBoardCompactList
              activeTasks={partitioned.activeTasks}
              activeBursts={partitioned.activeBursts}
              botById={botById}
              onOpenChat={props.onOpenChat}
            />
          </section>
        </div>
      )}
    </div>
  );
}

/**
 * Connected Review & Shared Board view mounted inside the right panel (`PreviewPane`).
 * Includes the calm «Готовое» (Deliverables Shelf) tab right alongside «Приёмка · Все боты».
 */
export function BotSharedBoardPanel(props: {
  readonly returnLabel?: string | undefined;
  readonly onReturnToFocus: () => void;
}) {
  const navigate = useNavigate();
  const pane = useOptionalPreviewPane();
  const { board, bots } = useAccountSharedBoard();
  const activeTab = useBotReviewPanelStore((s) => s.tab);
  const setTab = useBotReviewPanelStore((s) => s.setTab);
  const deliverablesCountQuery = useDeliverablesShelf({ reviewed: false, limit: 50 });

  const handleOpenChat = (targetBotId: string, taskId?: string) => {
    props.onReturnToFocus();
    void navigate({
      to: "/bots/$botId",
      params: { botId: targetBotId },
      ...(taskId ? { search: { task: taskId } } : {}),
    });
  };

  const handleOpenArtifact = (url: string, title: string) => {
    if (pane) {
      pane.openAppTab(makeAppFile({ url: absoluteUrl(url), name: title }));
    }
    props.onReturnToFocus();
  };

  return (
    <SharedBoardViewBody
      board={board}
      bots={bots}
      activeTab={activeTab}
      deliverablesCount={deliverablesCountQuery.data?.unreviewed_count ?? 0}
      onChangeTab={setTab}
      deliverablesNode={<DeliverablesShelfPanel onCloseOverlay={props.onReturnToFocus} />}
      returnLabel={props.returnLabel}
      onReturnToFocus={props.onReturnToFocus}
      onOpenChat={handleOpenChat}
      onOpenArtifact={handleOpenArtifact}
    />
  );
}
