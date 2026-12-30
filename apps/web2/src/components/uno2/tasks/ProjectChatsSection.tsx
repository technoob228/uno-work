/**
 * Automatic Project Threads ("Project chats") section inside the bot's right
 * panel: surfaces live and recent Mac & cloud threads matched to the bot's
 * projects with zero manual thread dragging.
 *
 * Synced with Track 2's live contract (`chats`, `computer_name`, `is_own_computer`,
 * `waiting_user`, `last_human_ask`, `last_assistant_snippet`, `ended_note`, `app`,
 * `computers` offline/timeout notes, and `?refresh=1`).
 *
 * Zero colored side stripes; semantic tokens only.
 *
 * @module components/uno2/tasks/ProjectChatsSection
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CloudIcon, LaptopIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import type { BotProjectChat, BotProjectChatComputerStatus } from "../../../uno2/types";
import { shortAgo } from "../../computer/home/homeModel";
import { toastManager } from "../../ui/toast";
import { TextAction } from "../uno2Layout";

const INITIAL_SHOWN = 3;

function statusDotClass(status: BotProjectChat["status"]): string {
  switch (status) {
    case "running":
      return "bg-success animate-pulse motion-reduce:animate-none";
    case "waiting_user":
    case "waiting":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

function isMacChat(chat: BotProjectChat): boolean {
  if (chat.is_own_computer === true) return true;
  if (chat.is_own_computer === false) return false;
  return chat.computer_kind === "mac";
}

function computerBadgeLabel(chat: BotProjectChat): string {
  const named = chat.computer_name?.trim() || chat.computer?.trim();
  if (named) return named;
  return isMacChat(chat) ? "Mac" : "Cloud";
}

function chatSnippet(chat: BotProjectChat): string | undefined {
  if (chat.last_summary?.trim()) return chat.last_summary.trim();
  if (chat.status === "running") {
    return (
      chat.last_human_ask?.trim() ||
      chat.ended_note?.trim() ||
      chat.last_assistant_snippet?.trim() ||
      undefined
    );
  }
  if (chat.status === "waiting_user" || chat.status === "waiting") {
    return (
      chat.last_assistant_snippet?.trim() ||
      chat.ended_note?.trim() ||
      chat.last_human_ask?.trim() ||
      undefined
    );
  }
  return (
    chat.ended_note?.trim() ||
    chat.last_assistant_snippet?.trim() ||
    chat.last_human_ask?.trim() ||
    undefined
  );
}

function unreachedComputerLabel(comp: BotProjectChatComputerStatus): string {
  if (comp.state === "timeout") {
    return `${comp.computer_name} didn’t answer in time`;
  }
  return `${comp.computer_name} is offline`;
}

export function ProjectChatsSection(props: {
  readonly chats: readonly BotProjectChat[];
  readonly computers?: readonly BotProjectChatComputerStatus[] | undefined;
  readonly stale?: boolean | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onOpenChat?: ((chat: BotProjectChat) => void) | undefined;
}) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);

  const unreachedComputers = (props.computers ?? []).filter(
    (comp) => comp.state === "offline" || comp.state === "timeout",
  );

  if (props.chats.length === 0 && unreachedComputers.length === 0) return null;

  const visible = expanded ? props.chats : props.chats.slice(0, INITIAL_SHOWN);
  const hiddenCount = props.chats.length - visible.length;
  const nowMs = Date.now();

  const handleOpen = (chat: BotProjectChat) => {
    if (props.onOpenChat) {
      props.onOpenChat(chat);
      return;
    }
    if (chat.environment_id) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: chat.environment_id, threadId: chat.thread_id },
      });
      return;
    }
    toastManager.add({
      type: "info",
      title: chat.title,
      description: `Open in ${computerBadgeLabel(chat)} (${chat.project}) when connected.`,
    });
  };

  return (
    <section data-testid="tasks-project-chats">
      <div className="flex min-w-0 items-center justify-between gap-2 px-2 pb-1.5">
        <h4 className="truncate text-xs font-medium text-foreground">Project chats</h4>
        <div className="flex shrink-0 items-center gap-1.5">
          {props.chats.length > 0 ? (
            <span className="text-2xs text-muted-foreground tabular-nums">
              {props.chats.length} linked
            </span>
          ) : null}
          {props.onRefresh ? (
            <button
              type="button"
              onClick={props.onRefresh}
              disabled={props.isRefreshing}
              data-testid="project-chats-refresh"
              aria-label="Refresh project chats"
              title={props.stale ? "Refresh stale project chats" : "Refresh project chats"}
              // ui-primitives-ok: quiet icon button in section header
              className={cn(
                "inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-60",
                props.stale && !props.isRefreshing && "text-foreground/75",
              )}
            >
              <RefreshCwIcon
                className={cn(
                  "size-3",
                  props.isRefreshing && "animate-spin motion-reduce:animate-none",
                )}
              />
            </button>
          ) : null}
        </div>
      </div>

      {visible.length > 0 ? (
        <ul className="overflow-hidden rounded-xl border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border/70">
          {visible.map((chat) => {
            const ts = Date.parse(chat.updated_at);
            const ago = Number.isFinite(ts) ? shortAgo(ts, nowMs) : null;
            const isMac = isMacChat(chat);
            const ComputerIcon = isMac ? LaptopIcon : CloudIcon;
            const snippet = chatSnippet(chat);
            const showApp = Boolean(chat.app && chat.app !== "Uno Work");
            const metaParts = [chat.project, showApp ? chat.app : null, snippet].filter(
              (part): part is string => Boolean(part),
            );
            return (
              <li key={chat.id ?? chat.thread_id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => handleOpen(chat)}
                  data-testid={`project-chat-row-${chat.thread_id}`}
                  data-status={chat.status}
                  // ui-primitives-ok: full-width linked project chat row
                  className="group flex w-full min-w-0 cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/55"
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1.5 size-1.5 shrink-0 rounded-full",
                      statusDotClass(chat.status),
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-baseline justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground">
                        {chat.title}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                        <ComputerIcon className="size-3 shrink-0 opacity-75" />
                        <span className="max-w-28 truncate">{computerBadgeLabel(chat)}</span>
                      </span>
                    </span>

                    <span className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate">{metaParts.join(" · ")}</span>
                      {ago ? <span className="shrink-0 tabular-nums">{ago}</span> : null}
                    </span>
                  </span>
                  <ChevronRightIcon className="mt-1 size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {unreachedComputers.length > 0 ? (
        <p
          className="mt-1.5 px-2 text-2xs text-muted-foreground"
          data-testid="project-chats-computer-notes"
        >
          {unreachedComputers.map(unreachedComputerLabel).join(" · ")} — updates when online.
        </p>
      ) : null}

      {hiddenCount > 0 ? (
        <div className="mt-1 px-2">
          <TextAction
            onClick={() => setExpanded(true)}
            data-testid="project-chats-more"
            className="text-2xs font-normal"
          >
            Show {hiddenCount} more
          </TextAction>
        </div>
      ) : null}
    </section>
  );
}
