/**
 * A request from a computer this window isn't connected to, as a row of Needs
 * you: what it asks, whose chat it is, and where to answer. This window can't
 * decide for that computer — the person does it on the request's page in the
 * console (or in Telegram), or in the chat itself.
 */
import { useNavigate } from "@tanstack/react-router";
import { MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";
import { memo } from "react";

import { Button } from "../components/ui/button";
import { openUntrustedLinkExternally } from "../lib/externalLinks";
import { cn } from "../lib/utils";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../store";
import { formatRelativeTime } from "../timestampFormat";
import { askPlace, type PersonAsk } from "./personAsks.logic";

/** Opens the asking chat: here if this window knows it, else by its address. Null: no way there. */
export function useOpenAskChat(ask: PersonAsk): (() => void) | null {
  const navigate = useNavigate();
  const environmentId = useStore(
    (state) =>
      selectSidebarThreadsAcrossEnvironments(state).find((thread) => thread.id === ask.threadId)
        ?.environmentId ?? null,
  );
  if (environmentId !== null) {
    return () =>
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: ask.threadId },
      });
  }
  return ask.openUrl === null ? null : () => void openUntrustedLinkExternally(ask.openUrl);
}

export const AskRow = memo(function AskRow(props: {
  readonly ask: PersonAsk;
  /** Before it opens something (the bell closes its list). */
  readonly onNavigate?: (() => void) | undefined;
}) {
  const { ask } = props;
  const openChat = useOpenAskChat(ask);
  const go = (action: () => void) => () => {
    props.onNavigate?.();
    action();
  };
  const answer =
    ask.consoleUrl === null ? null : () => void openUntrustedLinkExternally(ask.consoleUrl);
  const main = ask.kind === "approval" ? (answer ?? openChat) : (openChat ?? answer);
  const Icon = ask.kind === "approval" ? ShieldAlertIcon : MessageCircleQuestionIcon;
  return (
    <li className="list-none" data-testid={`person-ask-${ask.id}`}>
      <div className="flex w-full items-start gap-2.5 rounded-lg py-2 pr-2 pl-3 transition-colors hover:bg-accent/50">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-warning/10 text-warning">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <button
            type="button"
            disabled={main === null}
            onClick={main === null ? undefined : go(main)}
            className={cn("min-w-0 text-left", main !== null && "cursor-pointer")}
          >
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold text-foreground">
                {ask.title}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {formatRelativeTime(ask.createdAt).value}
              </span>
            </span>
            {ask.detail ? (
              <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                {ask.detail}
              </span>
            ) : null}
            <span className="block truncate text-2xs text-muted-foreground">{askPlace(ask)}</span>
          </button>
          <div className="flex flex-wrap items-center gap-1">
            {ask.kind === "approval" && answer !== null ? (
              <Button size="xs" onClick={go(answer)}>
                Answer
              </Button>
            ) : null}
            {openChat !== null ? (
              <Button
                size="xs"
                variant={ask.kind === "approval" && answer !== null ? "ghost" : "outline"}
                onClick={go(openChat)}
              >
                Open chat
              </Button>
            ) : ask.kind === "question" && answer !== null ? (
              <Button size="xs" variant="outline" onClick={go(answer)}>
                Details
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
});

export function AskRows(props: {
  readonly asks: ReadonlyArray<PersonAsk>;
  readonly className?: string;
  readonly onNavigate?: () => void;
}) {
  if (props.asks.length === 0) return null;
  return (
    <ul className={cn("flex flex-col gap-px", props.className)} data-testid="person-asks">
      {props.asks.map((ask) => (
        <AskRow key={ask.id} ask={ask} onNavigate={props.onNavigate} />
      ))}
    </ul>
  );
}
