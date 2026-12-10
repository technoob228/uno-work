/**
 * Inbox (`/inbox`) — every decision a bot is waiting on and what finished
 * lately, across all bots. A question is answered right here: one click on an
 * option (or a short reply) resumes the waiting task.
 *
 * @module components/uno2/Uno2InboxView
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import type { BotInboxItem } from "../../uno2/types";
import { useBotInbox, useBotInboxMutations } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { BotMonogram, TextAction, Uno2Page, Uno2PageHeader, Uno2Section } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Waiting questions first (oldest first — they've waited longest), then updates newest first. */
export function splitInbox(items: readonly BotInboxItem[]): {
  readonly waiting: readonly BotInboxItem[];
  readonly updates: readonly BotInboxItem[];
} {
  const waiting = items
    .filter((item) => item.kind === "needs_input")
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at));
  const updates = items
    .filter((item) => item.kind !== "needs_input")
    .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { waiting, updates };
}

function WaitingItem(props: { readonly item: BotInboxItem; readonly onOpenBot: () => void }) {
  const { item } = props;
  const { answer } = useBotInboxMutations();
  const [reply, setReply] = useState("");
  const [picked, setPicked] = useState<string | null>(null);

  const send = async (text: string) => {
    if (!text.trim() || answer.isPending) return;
    try {
      await answer.mutateAsync({ botId: item.bot_id, taskId: item.task_id, text: text.trim() });
      setReply("");
      toastManager.add({ type: "success", title: `Sent to ${item.bot_name}` });
    } catch (error) {
      setPicked(null);
      toastManager.add({ type: "error", title: "Answer not sent", description: errorText(error) });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(reply);
  };

  return (
    <div className="flex flex-col gap-3 px-5 py-4" data-testid={`inbox-item-${item.id}`}>
      <div className="flex items-center gap-2.5">
        <BotMonogram name={item.bot_name} />
        <span className="text-[13px] font-medium text-foreground">{item.bot_name}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">
          · {item.title}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTime(item.created_at, Date.now())}
        </span>
      </div>
      <p className="text-[14px] leading-snug text-foreground">{item.summary}</p>
      {item.options && item.options.length > 0 ? (
        <ChoiceOptions
          options={item.options}
          selected={picked}
          busy={answer.isPending}
          testId={`inbox-options-${item.id}`}
          onChoose={(option) => {
            setPicked(choiceAnswer(option));
            void send(choiceAnswer(option));
          }}
        />
      ) : null}
      <div className="flex items-center gap-3">
        <form onSubmit={submit} className="flex min-w-0 flex-1 items-center gap-1.5">
          <input
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            placeholder="Reply…"
            aria-label={`Reply to ${item.bot_name}`}
            data-testid={`inbox-reply-${item.id}`}
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25"
          />
          <button
            type="submit"
            aria-label="Send reply"
            disabled={!reply.trim() || answer.isPending}
            className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg bg-foreground text-background transition-colors hover:bg-foreground/90 disabled:cursor-default disabled:bg-foreground/15"
          >
            <ArrowUpIcon className="size-3.5" />
          </button>
        </form>
        <TextAction onClick={props.onOpenBot}>Open {item.bot_name}</TextAction>
      </div>
    </div>
  );
}

function UpdateItem(props: { readonly item: BotInboxItem; readonly onOpenBot: () => void }) {
  const { item } = props;
  const { dismiss } = useBotInboxMutations();
  return (
    <div className="group flex items-start gap-3 px-5 py-3.5" data-testid={`inbox-item-${item.id}`}>
      <BotMonogram name={item.bot_name} />
      <button
        type="button"
        onClick={props.onOpenBot}
        className="min-w-0 flex-1 cursor-pointer text-left"
      >
        <span className="block truncate text-[13.5px] text-foreground">
          <span className="font-medium">{item.title}</span>
          <span className="text-muted-foreground">
            {" "}
            · {item.kind === "failed" ? "didn't finish" : "done"}
          </span>
        </span>
        {item.summary ? (
          <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">
            {item.summary}
          </span>
        ) : null}
      </button>
      <span className="mt-0.5 shrink-0 text-xs text-muted-foreground">
        {item.bot_name} · {formatRelativeTime(item.updated_at, Date.now())}
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        disabled={dismiss.isPending}
        onClick={() => void dismiss.mutateAsync(item.id)}
        data-testid={`inbox-dismiss-${item.id}`}
        className="-me-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-60 transition hover:bg-muted/60 hover:text-foreground group-hover:opacity-100"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

export function Uno2InboxView() {
  const navigate = useNavigate();
  const { inbox, isLoading } = useBotInbox();
  const { waiting, updates } = splitInbox(inbox.items);
  const openBot = (botId: string) => void navigate({ to: "/bots/$botId", params: { botId } });

  return (
    <Uno2Page testId="uno2-inbox-view" width="wide">
      <Uno2PageHeader title="Inbox" description="Decisions and finished work across your bots." />
      {isLoading ? null : waiting.length === 0 && updates.length === 0 ? (
        <p
          className="pt-[10vh] text-center text-[15px] text-muted-foreground"
          data-testid="inbox-empty"
        >
          Nothing waiting for you.
        </p>
      ) : (
        <>
          {waiting.length > 0 ? (
            <Uno2Section
              label="Waiting for you"
              aside={String(waiting.length)}
              testId="inbox-waiting"
            >
              {waiting.map((item) => (
                <WaitingItem key={item.id} item={item} onOpenBot={() => openBot(item.bot_id)} />
              ))}
            </Uno2Section>
          ) : null}
          {updates.length > 0 ? (
            <Uno2Section label="Recent updates" testId="inbox-updates">
              {updates.map((item) => (
                <UpdateItem key={item.id} item={item} onOpenBot={() => openBot(item.bot_id)} />
              ))}
            </Uno2Section>
          ) : null}
        </>
      )}
    </Uno2Page>
  );
}
