/**
 * The Inbox as a bell on top of the sidebar (Work 2.0: beside Search; on the
 * collapsed rail under it). The number is everything that waits for
 * you — the same list as Home's and the sidebar's Needs you — and a quiet dot
 * says there is news since you last looked. The list opens over whatever is on
 * screen; each item answers in place, by why it is there
 * (`InboxItemActions.tsx`): Allow / Decline / View for an approval, Open chat /
 * Skip for now for a question, Open / Done / Snooze for the rest.
 */
import { BellIcon, BellOffIcon, CheckCheckIcon, InboxIcon } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { useInboxBellStore } from "../../inbox/inboxBellStore";
import { hasNewsSince, threadsBesideItems } from "../../inbox/inboxNeedsYou.logic";
import { isSnoozed, updateInboxEverywhere, useInboxEntries } from "../../inbox/inboxStore";
import {
  setSystemNotifications,
  useSystemNotificationsState,
} from "../../inbox/systemNotifications";
import { cn } from "../../lib/utils";
import { AskRows } from "../../personAsks/AskRows";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { DeployApprovalCards } from "./DeployApprovalCards";
import { DeployFreezeControl } from "./DeployFreezeControl";
import { useChatRequestsWaitingCount } from "../../chatRequests/chatRequestsStore";
import { useUnifiedNeedsYou } from "../../uno2/useUnifiedNeedsYou";
import { useOpenThread, WaitingThreadRows } from "../computer/home/HomeThreads";
import { BotNeedsYouRows } from "../uno2/HomeBotSections";
import { ChatRequestCards } from "./ChatRequestCards";
import { InboxItemRow } from "./InboxItemRow";
import { TeamRequestCards } from "../team/TeamRequestCards";
import { type BellFilter, BELL_FILTERS, bellSections } from "./inboxBell.logic";
import { useAssistantChat } from "../../assistant/useAssistantChat";
import { ASSISTANT_CHAT_NAME } from "../../assistant/assistantChat.logic";

export function inboxBellLabel(needsYou: number, news: boolean): string {
  if (needsYou > 0) return `Inbox · ${needsYou} waiting for you`;
  return news ? "Inbox · new" : "Inbox";
}

export const InboxBell = memo(function InboxBell(props: {
  /** `header` — an icon beside Search; `rail` — a button of the collapsed sidebar. */
  variant: "header" | "rail";
}) {
  const open = useInboxBellStore((state) => state.open);
  const setOpen = useInboxBellStore((state) => state.setOpen);
  const seenAtMs = useInboxBellStore((state) => state.seenAtMs);
  const entries = useInboxEntries();
  const { summary, now } = useUnifiedNeedsYou();
  const needsYou = summary.total;
  const news = useMemo(() => hasNewsSince(entries, seenAtMs, now), [entries, now, seenAtMs]);
  const label = inboxBellLabel(needsYou, news);
  const rail = props.variant === "rail";
  // A folded sidebar stays mounted out of sight beside the rail. Two bells with
  // one open list shut it at once: a press on one is "outside" for the other.
  const sidebar = useSidebar();
  const headerShown = sidebar.isMobile ? sidebar.openMobile : sidebar.open;
  if (!rail && !headerShown) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={label}
              data-testid="inbox-bell"
              className={cn(
                "no-drag relative shrink-0 cursor-pointer text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground",
                rail
                  ? "grid size-9 place-items-center rounded-lg"
                  : "inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5",
                needsYou > 0 && "text-foreground",
              )}
            />
          }
        >
          <span className="relative inline-flex">
            <BellIcon className={rail ? "size-[18px]" : "size-4"} />
            {news && needsYou === 0 ? (
              <span
                aria-hidden
                data-testid="inbox-bell-news"
                className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-foreground"
              />
            ) : null}
          </span>
          {needsYou > 0 ? (
            <span
              aria-hidden
              data-testid="inbox-bell-count"
              className={cn(
                "font-medium tabular-nums",
                rail ? "absolute top-0.5 right-1 text-[10px] leading-3" : "text-xs",
              )}
            >
              {needsYou > 99 ? "99+" : needsYou}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side={rail ? "right" : "bottom"}>{label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side={rail ? "right" : "bottom"}
        align="start"
        className="w-[min(26rem,calc(100vw-1.5rem))] [--viewport-inline-padding:0px]"
        data-testid="inbox-popover"
      >
        <BellPanel onClose={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
});

export function BellPanel({ onClose }: { onClose: () => void }) {
  const entries = useInboxEntries();
  const [filter, setFilter] = useState<BellFilter>("all");
  const { summary, bots, threads, waitingItems, asks, now } = useUnifiedNeedsYou();
  const sections = useMemo(
    () => bellSections(entries, filter, now, waitingItems),
    [entries, filter, now, waitingItems],
  );
  // A waiting chat whose Inbox item was read: listed here, or the number lies.
  const bareThreads = useMemo(
    () => threadsBesideItems(threads, waitingItems),
    [threads, waitingItems],
  );
  const chatRequestsWaiting = useChatRequestsWaitingCount();
  const needsYouCount = summary.total;
  const openThread = useOpenThread();
  const { isMobile, setOpenMobile } = useSidebar();
  const anyUnread = entries.some((item) => item.readAt === null && !isSnoozed(item));
  const system = useSystemNotificationsState();
  const empty =
    sections.every((section) => section.items.length === 0) &&
    !(
      (filter === "all" || filter === "needs-you") &&
      (chatRequestsWaiting > 0 || bots.length > 0 || bareThreads.length > 0 || asks.length > 0)
    );
  const assistantChatId = useAssistantChat().chat?.id ?? null;

  return (
    <section aria-label="Inbox" className="-my-4 flex max-h-[min(34rem,75vh)] flex-col">
      <header className="flex items-center gap-1 border-b border-border/60 px-3 py-2.5">
        <span className="flex-1 text-sm font-semibold">Inbox</span>
        <Button
          size="xs"
          variant="ghost"
          disabled={!anyUnread}
          onClick={() => void updateInboxEverywhere({ action: "readAll" })}
          data-testid="inbox-mark-all-read"
        >
          <CheckCheckIcon />
          Mark all read
        </Button>
        {system !== "unsupported" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={
                    system === "on"
                      ? "Notifications here: on"
                      : system === "blocked"
                        ? "Notifications are blocked in this browser's settings"
                        : "Notify me here"
                  }
                  disabled={system === "blocked"}
                  onClick={() => void setSystemNotifications(system !== "on")}
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                />
              }
            >
              {system === "on" ? (
                <BellIcon className="size-3.5 text-primary" />
              ) : (
                <BellOffIcon className="size-3.5" />
              )}
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {system === "on" ? "Device notifications on" : "Notify me here"}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </header>
      <DeployFreezeControl variant="panel" />
      <div className="flex gap-1 px-3 pt-2 pb-1.5" role="tablist" aria-label="Filter">
        {BELL_FILTERS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            role="tab"
            aria-selected={filter === chip.id}
            onClick={() => setFilter(chip.id)}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
              filter === chip.id
                ? "border-foreground bg-foreground text-background"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {chip.label}
            {chip.id === "needs-you" && needsYouCount > 0 ? (
              <span className="tabular-nums opacity-80">{needsYouCount}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {filter === "all" || filter === "needs-you" ? (
          <>
            <TeamRequestCards className="px-0 pt-2" onOpened={onClose} />
            <ChatRequestCards className="px-0 pt-2" onOpened={onClose} />
            <DeployApprovalCards liveOnly={filter === "needs-you"} className="px-0 pt-2" />
            {bots.length > 0 || bareThreads.length > 0 ? (
              <div className="px-3 pt-2">
                <BotNeedsYouRows
                  items={bots}
                  now={now}
                  onOpened={() => {
                    onClose();
                    if (isMobile) setOpenMobile(false);
                  }}
                />
                <WaitingThreadRows
                  threads={bareThreads}
                  now={now}
                  onOpen={(thread) => {
                    onClose();
                    if (isMobile) setOpenMobile(false);
                    openThread(thread);
                  }}
                />
              </div>
            ) : null}
            {asks.length > 0 ? (
              <p className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-muted-foreground/70 uppercase">
                On other computers
              </p>
            ) : null}
            <AskRows asks={asks} onNavigate={onClose} />
          </>
        ) : null}
        {empty ? (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-xs text-muted-foreground/70">
            <InboxIcon className="size-5" />
            {filter === "needs-you"
              ? "Nothing waits for you."
              : "All caught up. Chats that finish or need you, and apps with news, show up here."}
          </div>
        ) : (
          sections.map((section) =>
            section.items.length === 0 ? null : (
              <div key={section.id}>
                <p className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/70 uppercase">
                  {section.label}
                </p>
                <ul className="flex flex-col gap-px">
                  {section.items.map((item) => (
                    <InboxItemRow
                      key={`${item.environmentId}:${item.id}`}
                      item={item}
                      title={
                        assistantChatId !== null &&
                        item.open?.kind === "thread" &&
                        item.open.threadId === assistantChatId
                          ? ASSISTANT_CHAT_NAME
                          : item.title
                      }
                      onNavigate={onClose}
                    />
                  ))}
                </ul>
              </div>
            ),
          )
        )}
      </div>
    </section>
  );
}
