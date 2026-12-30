/**
 * Automatic Project Threads ("Project chats") section inside the bot's right
 * panel: surfaces live and recent Mac & cloud threads matched to the bot's
 * projects with zero manual thread dragging.
 *
 * Zero colored side stripes; semantic tokens only.
 *
 * @module components/uno2/tasks/ProjectChatsSection
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CloudIcon, LaptopIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import type { BotProjectChat } from "../../../uno2/types";
import { shortAgo } from "../../computer/home/homeModel";
import { toastManager } from "../../ui/toast";
import { TextAction } from "../uno2Layout";

const INITIAL_SHOWN = 3;

function statusDotClass(status: BotProjectChat["status"]): string {
  switch (status) {
    case "running":
      return "bg-success animate-pulse motion-reduce:animate-none";
    case "waiting":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

function computerBadgeLabel(chat: BotProjectChat): string {
  if (chat.computer_kind === "mac") return chat.computer || "Mac";
  if (chat.computer_kind === "cloud") return chat.computer || "Cloud";
  return chat.computer || "Cloud";
}

export function ProjectChatsSection(props: {
  readonly chats: readonly BotProjectChat[];
  readonly onOpenChat?: ((chat: BotProjectChat) => void) | undefined;
}) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);

  if (props.chats.length === 0) return null;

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
      <div className="flex min-w-0 items-baseline justify-between gap-2 px-2 pb-1.5">
        <h4 className="truncate text-xs font-medium text-foreground">Project chats</h4>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {props.chats.length} linked
        </span>
      </div>

      <ul className="overflow-hidden rounded-xl border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border/70">
        {visible.map((chat) => {
          const ts = Date.parse(chat.updated_at);
          const ago = Number.isFinite(ts) ? shortAgo(ts, nowMs) : null;
          const isMac = chat.computer_kind === "mac";
          const ComputerIcon = isMac ? LaptopIcon : CloudIcon;
          return (
            <li key={chat.thread_id} className="min-w-0">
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
                  className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", statusDotClass(chat.status))}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground">
                      {chat.title}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                      <ComputerIcon className="size-3 shrink-0 opacity-75" />
                      <span className="max-w-24 truncate">{computerBadgeLabel(chat)}</span>
                    </span>
                  </span>

                  <span className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">
                      {chat.project}
                      {chat.last_summary ? ` · ${chat.last_summary}` : ""}
                    </span>
                    {ago ? <span className="shrink-0 tabular-nums">{ago}</span> : null}
                  </span>
                </span>
                <ChevronRightIcon className="mt-1 size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
              </button>
            </li>
          );
        })}
      </ul>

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
