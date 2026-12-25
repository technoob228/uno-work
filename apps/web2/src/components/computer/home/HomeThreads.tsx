/**
 * Home's chat blocks: the "N things need you" pill, the "Continue" cards and
 * the chat widgets (Needs you, Recent chats). All read the same thread
 * summaries the sidebar shows, with the sidebar's status colors.
 *
 * Approvals get Allow / Decline / View right in the Needs-you widget (the row
 * subscribes to the chat's details to learn the request); questions get Open
 * chat / Skip for now — the same actions as the Inbox (`inboxActions.logic.ts`).
 */
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
  PlusIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { cn } from "~/lib/utils";
import { usePendingApproval } from "../../../inbox/usePendingApproval";
import { useDeployLiveCount } from "../../../deployApprovals/deployApprovalsStore";
import { DeployApprovalCards } from "../../inbox/DeployApprovalCards";
import { ChatRequestCards } from "../../inbox/ChatRequestCards";
import { TeamRequestCards } from "../../team/TeamRequestCards";
import { useChatRequestsWaitingCount } from "../../../chatRequests/chatRequestsStore";
import { useMinuteClock } from "../../../hooks/useMinuteClock";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../../../store";
import { buildThreadRouteParams } from "../../../threadRoutes";
import {
  INBOX_BUTTON_LABEL,
  questionItemIdsToSkip,
  resolveInboxItemActions,
  skippedQuestionThreadKeys,
} from "../../../inbox/inboxActions.logic";
import { markChatDone, markInboxItemDone } from "../../../inbox/inboxDone";
import { type InboxEntry, updateInbox, useInboxEntries } from "../../../inbox/inboxStore";
import { chatOpenRequests } from "../../../inbox/openRequests.logic";
import {
  itemsBesideThreads,
  waitingInboxItems,
} from "../../../inbox/inboxNeedsYou.logic";
import { useOpenInboxItem } from "../../../inbox/useOpenInboxItem";
import { AskRows } from "../../../personAsks/AskRows";
import { useAsksFromElsewhere } from "../../../personAsks/personAsksStore";
import { useUiStateStore } from "../../../uiStateStore";
import { SkipForNowMenu } from "../../inbox/InboxItemActions";
import { InboxItemRow } from "../../inbox/InboxItemRow";
import { ItemIcon } from "../../inbox/InboxPanel";
import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { Button } from "../../ui/button";
import { BotNeedsYouRows, useBotNeedsYouItems } from "../../uno2/HomeBotSections";
import { toastManager } from "../../ui/toast";
import {
  agentChatStillWaits,
  approvalQuestion,
  attentionThreads,
  canMarkHomeChatDone,
  homeThreadStatus,
  pickContinueItems,
  recentThreads,
  shortAgo,
  threadActivityAt,
  type HomeThread,
} from "./homeModel";
import { isAgentStartedChat, isPersonCallPending } from "../../Sidebar.owner";
import { threadDisplayTitle } from "../../sidebar/threadDisplayTitle";

/** Every chat summary, with when the person last opened it. */
export function useHomeThreads(): { threads: HomeThread[]; now: number } {
  const summaries = useStore(useShallow(selectSidebarThreadsAcrossEnvironments));
  const visited = useUiStateStore((state) => state.threadLastVisitedAtById);
  const clock = useMinuteClock();
  const threads = useMemo(
    () =>
      summaries.map((thread) => ({
        ...thread,
        lastVisitedAt: visited[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      })),
    [summaries, visited],
  );
  // The minute clock keeps "12 min" labels and snooze expiry moving.
  return { threads, now: Math.max(Date.parse(clock), Date.now()) };
}

export function useOpenThread() {
  const navigate = useNavigate();
  return useCallback(
    (thread: HomeThread) =>
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
      }),
    [navigate],
  );
}

function StatusLabel({ thread }: { thread: HomeThread }) {
  const status = homeThreadStatus(thread);
  if (!status) return null;
  return (
    <span className={cn("flex items-center gap-1 text-[11px] font-medium", status.colorClass)}>
      <span
        className={cn("size-1.5 rounded-full", status.dotClass, status.pulse && "animate-pulse")}
        aria-hidden
      />
      {status.label}
    </span>
  );
}

/** "3 things need you ›" — opens the first chat that waits. Nothing when nothing waits. */
export function NeedsYouPill({ threads, now }: { threads: HomeThread[]; now: number }) {
  const open = useOpenThread();
  const waiting = useAttentionThreads(threads, now);
  const first = waiting[0];
  if (!first) return null;
  return (
    <button
      type="button"
      onClick={() => open(first)}
      data-testid="home-needs-you"
      className="flex items-center gap-2 self-start rounded-full bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-500/15 dark:text-amber-300"
    >
      <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
      {waiting.length} {waiting.length === 1 ? "thing needs" : "things need"} you
      <ChevronRightIcon className="size-3.5" />
    </button>
  );
}

function threadLine(thread: HomeThread): string {
  if (thread.hasPendingApprovals) return "Wants your OK to go on.";
  if (thread.hasPendingUserInput) return "Asked you a question.";
  if (thread.session?.status === "running" || thread.session?.status === "connecting")
    return "Working on it…";
  if (thread.session?.status === "error" && thread.session.lastError)
    return thread.session.lastError;
  return "";
}

function DoneButton({ onDone, label }: { onDone: () => Promise<void>; label: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={busy}
      data-testid="continue-done"
      onClick={(event) => {
        event.stopPropagation();
        setBusy(true);
        onDone()
          .catch((error: unknown) =>
            toastManager.add({
              type: "error",
              title: "Couldn't mark it done",
              description: error instanceof Error ? error.message : String(error),
            }),
          )
          .finally(() => setBusy(false));
      }}
      className="-my-1 -mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/continue:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 max-md:opacity-100"
    >
      <CheckIcon className="size-3.5" />
    </button>
  );
}

const CARD_CLASS =
  "group/continue flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-2xl border border-border/70 bg-card/40 p-3.5 text-left transition-colors hover:bg-accent/40";

/**
 * What needs the person or is worth picking up: chats and unread app
 * notifications (the same items as the Inbox), most urgent first. Done
 * settles a chat (not while it works or waits for an answer) or dismisses a
 * notification — so Continue, the sidebar and the Inbox stay in agreement.
 */
export function ContinueCards({
  threads,
  now,
  withoutWaiting = false,
  withoutQuiet = false,
  hideWhenEmpty = false,
}: {
  threads: HomeThread[];
  now: number;
  /** "Needs you" is shown above (the simple start screen): leave those chats out. */
  withoutWaiting?: boolean;
  /** Work 2.0: only what moves or hasn't been looked at, no chats that are simply there. */
  withoutQuiet?: boolean;
  /** Nothing at all when there is nothing to continue (no empty section on the simple Home). */
  hideWhenEmpty?: boolean;
}) {
  const open = useOpenThread();
  const openItem = useOpenInboxItem();
  const inbox = useInboxEntries();
  const cards = pickContinueItems(
    withoutWaiting
      ? threads.filter((thread) => !thread.hasPendingApprovals && !thread.hasPendingUserInput)
      : threads,
    inbox,
    { now, withoutQuiet },
  );
  if (cards.length === 0) {
    if (hideWhenEmpty) return null;
    return (
      <p className="rounded-2xl border border-dashed border-border/80 px-4 py-3 text-sm text-muted-foreground">
        {withoutWaiting
          ? "Nothing in progress yet. Type a task above and it starts here."
          : "Nothing in progress yet. Type a task above or pick a goal, and Uno starts on it."}
      </p>
    );
  }
  return (
    <div
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      data-testid="home-continue"
    >
      {cards.map((card) => {
        if (card.kind === "notification") {
          const item = card.item;
          return (
            <div
              key={card.key}
              role="button"
              tabIndex={0}
              data-testid="continue-notification"
              onClick={() => void openItem(item)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void openItem(item);
              }}
              className={CARD_CLASS}
            >
              <div className="flex min-h-4 items-center gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-primary">
                  <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
                  <span className="truncate">{item.source.name}</span>
                </span>
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {shortAgo(Date.parse(item.updatedAt), now)}
                </span>
                <DoneButton label="Done" onDone={() => markInboxItemDone(item)} />
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="[&>span]:size-5 [&>span]:rounded-md [&>span]:text-[12px] [&_svg]:size-3">
                  <ItemIcon item={item} />
                </span>
                <span className="truncate text-sm font-medium">{item.title}</span>
              </div>
              {item.body ? (
                <span className="line-clamp-2 text-xs text-muted-foreground">{item.body}</span>
              ) : null}
            </div>
          );
        }
        const thread = card.thread;
        const line = threadLine(thread);
        return (
          <div
            key={card.key}
            role="button"
            tabIndex={0}
            onClick={() => open(thread)}
            onKeyDown={(event) => {
              if (event.key === "Enter") open(thread);
            }}
            className={CARD_CLASS}
          >
            <div className="flex min-h-4 items-center gap-2">
              <StatusLabel thread={thread} />
              <span className="ml-auto text-[11px] text-muted-foreground">
                {shortAgo(threadActivityAt(thread), now)}
              </span>
              {canMarkHomeChatDone(thread) ? (
                <DoneButton
                  label="Done: settle this chat"
                  onDone={() => markChatDone(thread.environmentId, thread.id)}
                />
              ) : null}
            </div>
            <div className="truncate text-sm font-medium">{threadDisplayTitle(thread.title)}</div>
            {line ? (
              <span className="line-clamp-2 text-xs text-muted-foreground">{line}</span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Chats whose question was skipped for now (their Inbox item is snoozed). */
export function useSkippedQuestionThreads(now: number): ReadonlySet<string> {
  const inbox = useInboxEntries();
  return useMemo(() => skippedQuestionThreadKeys(inbox, now), [inbox, now]);
}

/** The Inbox's requests that still wait (`inboxNeedsYou.logic.ts`), by what became of their chats. */
export function useWaitingInboxItems(
  threads: ReadonlyArray<HomeThread>,
  now: number,
): ReadonlyArray<InboxEntry> {
  const entries = useInboxEntries();
  return useMemo(() => {
    const putAway = new Set<string>();
    const ledByAgent = new Set<string>();
    const gone = new Set<string>();
    for (const thread of threads) {
      const key = `${thread.environmentId}:${thread.id}`;
      const snoozed = thread.snoozedUntil ? Date.parse(thread.snoozedUntil) > now : false;
      if (thread.archivedAt !== null || thread.settledOverride === "settled" || snoozed) {
        putAway.add(key);
      }
      if (isAgentStartedChat(thread) && !isPersonCallPending(thread)) ledByAgent.add(key);
      if (thread.hasPendingApprovals && !agentChatStillWaits(thread)) gone.add(key);
    }
    return waitingInboxItems(entries, now, { putAway, ledByAgent, gone });
  }, [entries, now, threads]);
}

/** Needs you on Home: waiting chats, without questions skipped for now. */
function useAttentionThreads(threads: HomeThread[], now: number): HomeThread[] {
  const skipped = useSkippedQuestionThreads(now);
  return useMemo(() => attentionThreads(threads, now, skipped), [threads, now, skipped]);
}

/**
 * An approval, answerable right here: the row keeps the chat's details
 * subscribed (only the chat's own events name the request) and sends the same
 * `thread.approval.respond` the chat's Allow / Decline buttons send. Until
 * the request is known — or when it's gone — the row offers View only.
 */
function ApprovalRow({ thread, onOpen }: { thread: HomeThread; onOpen: () => void }) {
  const { approval, phase, responding, respond } = usePendingApproval(
    thread.environmentId,
    thread.id,
  );
  const actions = resolveInboxItemActions({
    kind: "agent.approval",
    hasThread: true,
    unread: true,
    open: chatOpenRequests(thread),
    approvalPhase: phase,
  });
  const question = approval ? approvalQuestion(approval) : null;
  return (
    <div
      className="flex w-full items-center gap-3 rounded-lg px-2 py-2"
      data-testid="home-approval"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 [&_svg]:size-4">
        <ShieldAlertIcon />
      </span>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-medium">
          {question ? (
            <>
              {question.lead}
              {question.subject ? (
                <>
                  {" "}
                  <span className="font-mono text-[13px]">{question.subject}</span>
                </>
              ) : null}
              ?
            </>
          ) : (
            threadDisplayTitle(thread.title)
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {question ? threadDisplayTitle(thread.title) : "Wants your OK to go on"}
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-1.5">
        {actions.buttons.map((id) =>
          id === "allow" ? (
            <Button
              key={id}
              size="xs"
              disabled={responding || !approval}
              onClick={() => void respond("accept")}
              data-testid="home-approval-allow"
            >
              {INBOX_BUTTON_LABEL.allow}
            </Button>
          ) : id === "decline" ? (
            <Button
              key={id}
              size="xs"
              variant="outline"
              disabled={responding || !approval}
              onClick={() => void respond("decline")}
              data-testid="home-approval-decline"
            >
              {INBOX_BUTTON_LABEL.decline}
            </Button>
          ) : (
            <Button key={id} size="xs" variant="ghost" onClick={onOpen}>
              {INBOX_BUTTON_LABEL[id]}
            </Button>
          ),
        )}
      </span>
    </div>
  );
}

/**
 * A question: Open chat, or Skip for now — the chat's question item in the
 * Inbox is snoozed, so the row (and the Inbox's Needs you) stay quiet until
 * it wakes. No Inbox item for it (dismissed long ago) → nothing to skip with.
 */
function QuestionRow({
  thread,
  now,
  onOpen,
}: {
  thread: HomeThread;
  now: number;
  onOpen: () => void;
}) {
  const inbox = useInboxEntries();
  const skipIds = useMemo(
    () => questionItemIdsToSkip(inbox, thread.environmentId, thread.id, now),
    [inbox, thread.environmentId, thread.id, now],
  );
  const actions = resolveInboxItemActions({
    kind: "agent.input",
    hasThread: true,
    unread: true,
    open: chatOpenRequests(thread),
  });
  return (
    <div
      className="flex w-full items-center gap-3 rounded-lg px-2 py-2"
      data-testid="home-question"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 [&_svg]:size-4">
          <MessageCircleQuestionIcon />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{threadDisplayTitle(thread.title)}</span>
          <span className="block truncate text-xs text-muted-foreground">Asked you a question</span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-1.5">
        {actions.buttons.map((id) => (
          <Button key={id} size="xs" variant="outline" onClick={onOpen}>
            {INBOX_BUTTON_LABEL[id]}
          </Button>
        ))}
        {actions.skip && skipIds.length > 0 ? (
          <SkipForNowMenu
            onSkip={(until) =>
              updateInbox(thread.environmentId, { action: "snooze", ids: skipIds, until })
            }
          />
        ) : null}
      </span>
    </div>
  );
}

/** Widget: the chats waiting for the person — approvals answered in place, questions open or wait. */
export function NeedsYouWidget({ threads, now }: { threads: HomeThread[]; now: number }) {
  const open = useOpenThread();
  // Work 2.0: one queue — the bots' waiting questions too, and every item
  // (the sidebar's Home count is the same list, so the two always agree).
  const v2 = useFeatureFlag("unoWorkV2");
  const attention = useAttentionThreads(threads, now);
  const waiting = v2 ? attention : attention.slice(0, 4);
  const botItems = useBotNeedsYouItems(v2);
  // What waits only in the Inbox: a request no chat above shows.
  const waitingItems = useWaitingInboxItems(threads, now);
  const inboxItems = useMemo(
    () => (v2 ? itemsBesideThreads(waitingItems, attention) : []),
    [attention, v2, waitingItems],
  );
  // What chats on the account's other computers wait for (personAsks/).
  const asks = useAsksFromElsewhere({ waitingThreads: attention, waitingItems, now });
  // Deploy-window requests and open windows (deployApprovals/): on top.
  const deployLive = useDeployLiveCount();
  // Chat requests from the cloud (chatRequests/), first: they wait at most 2 h.
  const chatRequests = useChatRequestsWaitingCount();
  if (
    waiting.length === 0 &&
    botItems.length === 0 &&
    inboxItems.length === 0 &&
    deployLive === 0 &&
    chatRequests === 0 &&
    asks.length === 0
  ) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="size-2 rounded-full bg-success" aria-hidden />
        Nothing waits for you.
      </p>
    );
  }
  return (
    <>
      <TeamRequestCards className="-mx-1 px-0" />
      <ChatRequestCards className="-mx-1 px-0" />
      <DeployApprovalCards liveOnly className="-mx-1 px-0" />
      <BotNeedsYouRows items={botItems} now={now} />
      <WaitingThreadRows threads={waiting} now={now} onOpen={open} />
      {inboxItems.length > 0 ? (
        <ul className="-mx-3 flex flex-col" data-testid="home-inbox-needs-you">
          {inboxItems.map((item) => (
            <InboxItemRow key={`${item.environmentId}:${item.id}`} item={item} />
          ))}
        </ul>
      ) : null}
      <AskRows asks={asks} className="-mx-3" />
    </>
  );
}

/** Waiting chats as rows: an approval answered in place, a question to open or skip. */
export function WaitingThreadRows(props: {
  threads: ReadonlyArray<HomeThread>;
  now: number;
  onOpen: (thread: HomeThread) => void;
}) {
  if (props.threads.length === 0) return null;
  return (
    <ul className="-mx-2 flex flex-col">
      {props.threads.map((thread) => (
        <li key={`${thread.environmentId}:${thread.id}`}>
          {thread.hasPendingApprovals ? (
            <ApprovalRow thread={thread} onOpen={() => props.onOpen(thread)} />
          ) : (
            <QuestionRow thread={thread} now={props.now} onOpen={() => props.onOpen(thread)} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** Widget: the latest chats, newest first, and "New chat". */
export function RecentChatsWidget({
  threads,
  now,
  onNewChat,
}: {
  threads: HomeThread[];
  now: number;
  onNewChat: () => void;
}) {
  const open = useOpenThread();
  const recent = recentThreads(threads, { now, limit: 8 });
  return (
    <div className="flex flex-col gap-0.5">
      {recent.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <MessagesSquareIcon className="size-4" />
          No chats yet.
        </p>
      ) : null}
      {recent.map((thread) => {
        const pill = homeThreadStatus(thread);
        return (
          <button
            key={`${thread.environmentId}:${thread.id}`}
            type="button"
            onClick={() => open(thread)}
            className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/50"
          >
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                pill ? pill.dotClass : "bg-muted-foreground/40",
                pill?.pulse && "animate-pulse",
              )}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">{threadDisplayTitle(thread.title)}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {shortAgo(threadActivityAt(thread), now)}
            </span>
          </button>
        );
      })}
      <Button
        size="xs"
        variant="ghost"
        className="mt-1 self-start text-muted-foreground"
        onClick={onNewChat}
      >
        <PlusIcon />
        New chat
      </Button>
    </div>
  );
}
