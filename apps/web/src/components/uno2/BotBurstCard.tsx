/**
 * Parallel Burst ("Залп") compact group card, thin progress bar, expandable
 * slice list, and calm `В очереди #N` tag.
 *
 * Replaces 2–15 cluttered child task rows with ONE calm row showing
 * `Залп: 4/6 готово` + thin progress bar, expandable on click to inspect
 * individual slices and jump to any slice's trace.
 *
 * Zero colored side stripes; works cleanly in Light and Dark themes.
 *
 * @module components/uno2/BotBurstCard
 */
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  MessageSquareIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import {
  burstProgressMetrics,
  formatQueuePositionLabel,
  taskQueuePosition,
} from "../../uno2/botBursts.logic";
import { useBotBurstDetail } from "../../uno2/sharedBoardApi";
import type { BotProfile, BotTask, HumanTaskBurst } from "../../uno2/types";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { BotMonogram, StatusDot, TextAction } from "./uno2Layout";

const SLICE_STATUS_LABEL: Readonly<Record<BotTask["status"], string>> = {
  queued: "В очереди",
  running: "В работе",
  waiting_user: "Ждёт тебя",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Остановлено",
};

function sliceDotTone(status: BotTask["status"]): "ok" | "attention" | "off" {
  if (status === "waiting_user" || status === "failed") return "attention";
  if (status === "running" || status === "done") return "ok";
  return "off";
}

/** Calm muted tag (`В очереди #2`) when a task is waiting in the FIFO queue. */
export function QueuePositionTag(props: {
  readonly position: number | null | undefined;
  readonly className?: string;
}) {
  const label = formatQueuePositionLabel(props.position);
  if (!label) return null;
  return (
    <span
      data-testid="task-queue-position"
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/50 px-1.5 py-px text-2xs font-medium tabular-nums text-muted-foreground",
        props.className,
      )}
    >
      {label}
    </span>
  );
}

/** Thin subtle progress bar for a parallel burst (`done` in primary, `failed` in destructive). */
export function BurstProgressBar(props: {
  readonly burst: Pick<
    HumanTaskBurst,
    "total" | "done" | "failed" | "cancelled" | "running" | "status"
  >;
  readonly className?: string;
}) {
  const metrics = burstProgressMetrics(props.burst);
  return (
    <div
      role="progressbar"
      aria-label={metrics.label}
      aria-valuemin={0}
      aria-valuemax={metrics.total}
      aria-valuenow={metrics.done}
      data-testid="burst-progress-bar"
      className={cn("flex h-1 w-full overflow-hidden rounded-full bg-muted/85", props.className)}
    >
      {metrics.donePercent > 0 ? (
        <span
          className="h-full bg-primary/75 transition-[width] duration-300"
          style={{ width: `${metrics.donePercent}%` }}
        />
      ) : null}
      {metrics.failedPercent > 0 ? (
        <span
          className="h-full bg-destructive/70 transition-[width] duration-300"
          style={{ width: `${metrics.failedPercent}%` }}
        />
      ) : null}
    </div>
  );
}

function BurstSliceList(props: {
  readonly botId: string;
  readonly burstId: string;
  readonly active: boolean;
  readonly initialSlices?: readonly BotTask[] | undefined;
  readonly onOpenSlice?: ((botId: string, taskId: string) => void) | undefined;
}) {
  const hasInitial = Boolean(props.initialSlices && props.initialSlices.length > 0);
  const detail = useBotBurstDetail(props.botId, props.burstId, !hasInitial, {
    active: props.active,
  });
  const slices = hasInitial ? props.initialSlices! : (detail.data?.tasks ?? []);

  if (!hasInitial && detail.isLoading) {
    return (
      <p className="py-1.5 text-xs text-muted-foreground" data-testid="burst-slices-loading">
        Загружаю части залпа…
      </p>
    );
  }
  if (slices.length === 0) {
    return (
      <p className="py-1 text-xs text-muted-foreground" data-testid="burst-slices-empty">
        Детали частей пока недоступны
      </p>
    );
  }

  return (
    <ul
      className="mt-2 flex flex-col gap-1 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2"
      data-testid={`burst-slices-${props.burstId}`}
    >
      {slices.map((slice) => {
        const queuePos = taskQueuePosition(slice);
        const statusLabel = formatQueuePositionLabel(queuePos) ?? SLICE_STATUS_LABEL[slice.status];
        return (
          <li key={slice.id} className="flex min-w-0 items-center gap-2 text-xs">
            <StatusDot tone={sliceDotTone(slice.status)} />
            {props.onOpenSlice ? (
              <button
                type="button"
                onClick={() => props.onOpenSlice?.(props.botId, slice.id)}
                className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground/90 transition-colors hover:text-foreground"
              >
                {slice.wish?.trim() || slice.title}
              </button>
            ) : (
              <span className="min-w-0 flex-1 truncate text-foreground/90">
                {slice.wish?.trim() || slice.title}
              </span>
            )}
            <span className="shrink-0 tabular-nums text-muted-foreground">{statusLabel}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Single rolled-up burst row/card for Tasks widget, Bot Panel, or ActiveTasksBar.
 */
export function BotBurstRowCard(props: {
  readonly botId: string;
  readonly botName: string;
  readonly botEmoji: string;
  readonly botProfile?: BotProfile | undefined;
  readonly burst: HumanTaskBurst;
  readonly summary?: string | undefined;
  readonly showBot?: boolean;
  readonly compact?: boolean;
  readonly initialSlices?: readonly BotTask[] | undefined;
  readonly busy?: boolean;
  readonly onOpenConversation?: ((botId: string, taskId?: string) => void) | undefined;
  readonly onCloseOrCancel?: ((mode: "close" | "cancel") => void) | undefined;
}) {
  const { burst } = props;
  const [expanded, setExpanded] = useState(false);
  const metrics = burstProgressMetrics(burst);
  const isRunning = burst.running > 0 || burst.status === "running";
  const monogramBot = props.botProfile ?? { id: props.botId, emoji: props.botEmoji };

  return (
    <div
      className={cn(props.compact ? "px-4 py-3" : "py-2")}
      data-testid={`burst-card-${burst.id}`}
    >
      <div className="flex items-start gap-2.5">
        {props.showBot ? (
          <span className="mt-0.5 shrink-0">
            <BotMonogram name={props.botName} bot={monogramBot} />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              data-testid={`burst-toggle-${burst.id}`}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
            >
              {expanded ? (
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 truncate text-sm font-medium text-foreground">
                {burst.title}
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className="shrink-0 text-xs tabular-nums text-muted-foreground"
                data-testid={`burst-status-${burst.id}`}
              >
                {metrics.label}
              </span>
              {props.onOpenConversation || props.onCloseOrCancel ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        disabled={props.busy}
                        aria-label={`Actions for ${burst.title}`}
                        data-testid={`burst-menu-${burst.id}`}
                        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-70 outline-hidden transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:opacity-100"
                      />
                    }
                  >
                    <EllipsisIcon className="size-3.5" />
                  </MenuTrigger>
                  <MenuPopup align="end" className="w-44">
                    {props.onOpenConversation ? (
                      <MenuItem onClick={() => props.onOpenConversation?.(props.botId)}>
                        <MessageSquareIcon />
                        Открыть чат
                      </MenuItem>
                    ) : null}
                    {props.onCloseOrCancel ? (
                      <>
                        {props.onOpenConversation ? <MenuSeparator /> : null}
                        <MenuItem
                          onClick={() => props.onCloseOrCancel?.(isRunning ? "cancel" : "close")}
                          data-testid={`burst-close-${burst.id}`}
                        >
                          <XIcon />
                          {isRunning ? "Остановить залп" : "Закрыть"}
                        </MenuItem>
                      </>
                    ) : null}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <BurstProgressBar burst={burst} className="flex-1" />
          </div>

          {props.summary ? (
            <p className="mt-1 truncate text-xs text-muted-foreground">{props.summary}</p>
          ) : props.showBot ? (
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">{props.botName}</span>
              <TextAction
                onClick={() => setExpanded((prev) => !prev)}
                className="text-2xs font-normal"
              >
                {expanded ? "Свернуть" : `Части (${burst.total})`}
              </TextAction>
            </div>
          ) : null}

          {expanded ? (
            <BurstSliceList
              botId={props.botId}
              burstId={burst.id}
              active={isRunning}
              initialSlices={props.initialSlices}
              onOpenSlice={props.onOpenConversation}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
