/**
 * One Inbox item as a row: the bell's list and Home's Needs you. Its title
 * opens it; the buttons answer in place (`InboxItemActions.tsx`).
 */
import { memo } from "react";

import type { InboxEntry } from "../../inbox/inboxStore";
import { assistantPageOfUrl, useOpenInboxItem } from "../../inbox/useOpenInboxItem";
import { cn } from "../../lib/utils";
import { formatRelativeTime } from "../../timestampFormat";
import { AssistantNoticeActions } from "../assistants/AssistantNoticeActions";
import { useInboxWho } from "../assistants/PersonaMode";
import { InboxActionButtons, WithInboxItemActions } from "./InboxItemActions";
import { ItemIcon } from "./InboxPanel";

export const InboxItemRow = memo(function InboxItemRow({
  item,
  title = item.title,
  onNavigate,
}: {
  item: InboxEntry;
  /** The chat's name as the sidebar shows it ("Uno" for the assistant chat). */
  title?: string;
  /** Before it opens (the bell closes its list). */
  onNavigate?: () => void;
}) {
  const openItem = useOpenInboxItem();
  const unread = item.readAt === null;
  // Variant D: which computer and which persona it is from (audit 27.10 #9).
  const who = useInboxWho(
    item.environmentId,
    item.open?.kind === "thread" ? item.open.threadId : null,
  );
  // "Uno set up assistant Scout": revoke right here (w0138 p7).
  const assistantNotice =
    item.open?.kind === "url" ? assistantPageOfUrl(item.open.url, item.environmentId) : null;
  const open = () => {
    onNavigate?.();
    void openItem(item);
  };

  return (
    <li className="group/bell relative list-none" data-testid="inbox-item">
      <div
        className={cn(
          "flex w-full items-start gap-2.5 rounded-lg py-2 pr-2 pl-3 transition-colors hover:bg-accent/50",
          !unread && "opacity-75",
        )}
      >
        {unread ? (
          <span
            aria-label="Unread"
            className="absolute top-3.5 left-1 size-1.5 rounded-full bg-primary"
          />
        ) : null}
        <ItemIcon item={item} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <button type="button" onClick={open} className="min-w-0 cursor-pointer text-left">
            <span className="flex items-baseline gap-2">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[0.8125rem]",
                  unread ? "font-semibold text-foreground" : "font-medium",
                )}
              >
                {title}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {formatRelativeTime(item.updatedAt).value}
              </span>
            </span>
            {item.body ? (
              <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                {item.body}
              </span>
            ) : null}
            {item.source.kind === "app" || item.count > 1 || who ? (
              <span className="flex items-center gap-1.5 text-2xs text-muted-foreground/70">
                {item.source.kind === "app" ? <span>{item.source.name}</span> : null}
                {who ? <span data-testid="inbox-item-who">{who}</span> : null}
                {item.count > 1 ? <span className="tabular-nums">×{item.count}</span> : null}
              </span>
            ) : null}
          </button>
          <div className="flex flex-wrap items-center gap-1">
            <WithInboxItemActions item={item}>
              {(resolved) => (
                <InboxActionButtons
                  item={item}
                  resolved={resolved}
                  onOpen={open}
                  withDone
                  withSnooze
                />
              )}
            </WithInboxItemActions>
            {assistantNotice ? (
              <AssistantNoticeActions
                environmentId={assistantNotice.environmentId}
                projectId={assistantNotice.projectId}
                onOpen={open}
                revokeOnly
              />
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
});
