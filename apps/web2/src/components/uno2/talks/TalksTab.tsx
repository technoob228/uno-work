/**
 * What others ask the bot and what it answers: all its talks (Telegram, DOINC, calls),
 * or one of them. The person only looks; to answer they write in that channel themselves.
 *
 * @module components/uno2/talks/TalksTab
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BanIcon, ListChecksIcon, MessageCircleQuestionIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import { type TalksLocation, useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import type { BotRefusal, BotTalk, BotTalkLine } from "../../../uno2/types";
import { useFluidBots } from "../../../uno2/useUno2Data";
import { BotMonogram, TextAction } from "../uno2Layout";
import { PlaceIcon } from "./PlaceIcon";
import { refusedWords, talkPlaceName, talkTime, talkTitleWithPlace } from "./talks.logic";
import { useBotTalks, useTalkPages } from "./useBotTalks";

type Filter = "all" | "refused";
const NOTE = "px-2 pt-1 text-[0.8125rem] text-muted-foreground";

function useBotName(botId: string): string {
  return useFluidBots().bots.find(({ id }) => id === botId)?.name ?? "Bot";
}

export function TalksTab({ at }: { readonly at: TalksLocation }) {
  const [filter, setFilter] = useState<Filter>("all");
  return at.talkId ? (
    <TalkPage key={`${at.talkId}:${at.seq}`} botId={at.botId} talkId={at.talkId} seq={at.seq} />
  ) : (
    <TalkList botId={at.botId} filter={filter} onFilter={setFilter} />
  );
}

function Row(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly meta?: string | undefined;
  readonly time: string;
  readonly testId: string;
  readonly onOpen: () => void;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={props.onOpen}
        data-testid={props.testId}
        // ui-primitives-ok: a list row
        className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60"
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border/70 text-muted-foreground">
          {props.icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground">
              {props.title}
            </span>
            {props.meta ? (
              <span className="shrink-0 text-xs text-muted-foreground">{props.meta}</span>
            ) : null}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {props.time}
            </span>
          </span>
          {props.children}
        </span>
      </button>
      {props.footer ? <div className="ps-11.5 pe-2 pb-1.5">{props.footer}</div> : null}
    </li>
  );
}

function TalkList(props: {
  readonly botId: string;
  readonly filter: Filter;
  readonly onFilter: (filter: Filter) => void;
}) {
  const { botId, filter } = props;
  const navigate = useNavigate();
  const query = useBotTalks(botId, true);
  const name = useBotName(botId);
  const show = useBotReviewPanelStore((state) => state.showTalks);
  const talks: readonly BotTalk[] = query.data?.talks ?? [];
  const refused: readonly BotRefusal[] = query.data?.refused ?? [];
  const placesByTalkId = new Map(talks.map((talk) => [talk.id, talk.place]));
  const openTeamAccess = () =>
    void navigate({
      to: "/bots/$botId/settings",
      params: { botId },
      search: { tab: "team" },
    });
  const filters: readonly (readonly [Filter, string, number])[] = [
    ["all", "All", talks.length],
    ["refused", "Refused", refused.length],
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="talks-list">
      <div
        role="radiogroup"
        aria-label="Which talks to show"
        className="mx-auto flex w-full max-w-2xl shrink-0 items-center gap-0.5 px-3 pt-2"
      >
        {filters.map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={filter === id}
            data-testid={`talks-filter-${id}`}
            onClick={() => props.onFilter(id)}
            // ui-primitives-ok: the same filter as over the tasks
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
              filter === id
                ? "font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
            {count > 0 ? (
              <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div className="mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto px-3 pt-3 pb-4">
        {query.isPending ? null : query.isError && !query.data ? (
          <p className={NOTE}>Couldn't load the talks.</p>
        ) : filter === "all" ? (
          talks.length === 0 ? (
            <p className={NOTE}>Nobody else has written to {name} yet.</p>
          ) : (
            <ul className="flex flex-col">
              {talks.map((talk) => (
                <Row
                  key={talk.id}
                  icon={<PlaceIcon place={talk.place} talkId={talk.id} className="size-3.5" />}
                  title={talk.title}
                  meta={talkPlaceName(talk.place, talk.id)}
                  time={talkTime(talk.last.at, true)}
                  testId={`talk-row-${talk.id}`}
                  onOpen={() => show({ botId, talkId: talk.id, seq: null })}
                >
                  <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
                    {talk.last.who ?? name}: {talk.last.text}
                  </span>
                </Row>
              ))}
            </ul>
          )
        ) : refused.length === 0 ? (
          <p className={NOTE}>Nothing refused.</p>
        ) : (
          <ul className="flex flex-col">
            {refused.map((item) => {
              const place = item.place ?? placesByTalkId.get(item.talk_id);
              const where = talkTitleWithPlace(item.title, place, item.talk_id);
              return (
                <Row
                  key={item.seq}
                  icon={<BanIcon className="size-3.5" />}
                  title={item.who ?? item.title}
                  meta={talkPlaceName(place, item.talk_id)}
                  time={talkTime(item.at, true)}
                  testId={`refused-${item.seq}`}
                  onOpen={() =>
                    show({ botId, talkId: item.talk_id, seq: item.ask_seq ?? item.seq })
                  }
                  footer={
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <span>{refusedWords(item.what)}</span>
                      <TextAction
                        className="text-foreground"
                        onClick={openTeamAccess}
                        data-testid={`refused-access-${item.seq}`}
                      >
                        Change access
                      </TextAction>
                    </div>
                  }
                >
                  <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed break-words text-foreground">
                    {item.text}
                  </span>
                  {item.who ? (
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {where}
                    </span>
                  ) : null}
                </Row>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function LineNote({ note, botId }: { readonly note: BotTalkLine["note"]; readonly botId: string }) {
  const navigate = useNavigate();
  const showTask = useBotReviewPanelStore((state) => state.showTask);
  if (!note) return null;
  const Icon =
    note.kind === "refused"
      ? BanIcon
      : note.kind === "asked"
        ? MessageCircleQuestionIcon
        : ListChecksIcon;
  const taskId = note.task_id;
  return (
    <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <Icon className="size-3 shrink-0" />
      {note.kind === "refused" ? <span>Refused: {refusedWords(note.what)}</span> : null}
      {note.kind === "asked" ? <span>Asked you</span> : null}
      {note.kind === "refused" ? (
        <TextAction
          className="text-foreground"
          onClick={() =>
            void navigate({
              to: "/bots/$botId/settings",
              params: { botId },
              search: { tab: "team" },
            })
          }
        >
          Change access
        </TextAction>
      ) : null}
      {taskId ? (
        <TextAction className="text-foreground" onClick={() => showTask({ botId, taskId })}>
          Open task
        </TextAction>
      ) : null}
    </p>
  );
}

function Line(props: {
  readonly line: BotTalkLine;
  readonly botId: string;
  readonly name: string;
  readonly focused: boolean;
}) {
  const { line, name, focused } = props;
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center" });
  }, [focused]);
  const who = line.me ? "You" : (line.who ?? name);
  return (
    <li
      ref={ref}
      data-testid={`talk-line-${line.seq}`}
      data-focused={focused || undefined}
      className={cn("flex gap-2.5 rounded-lg px-2 py-2", focused && "bg-primary/8")}
    >
      {line.who === null ? (
        <BotMonogram name={name} size="sm" className="mt-px" />
      ) : (
        <span
          aria-hidden
          className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-muted text-3xs font-semibold text-muted-foreground"
        >
          {[...who.replace(/^@/, "")][0]?.toUpperCase()}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline justify-between gap-2 text-xs">
          <span className="min-w-0 truncate font-medium text-foreground">{who}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">{talkTime(line.at)}</span>
        </p>
        <p className="mt-0.5 text-[0.8125rem] leading-snug break-words whitespace-pre-line text-foreground">
          {line.text}
        </p>
        <LineNote note={line.note} botId={props.botId} />
      </div>
    </li>
  );
}

function TalkPage(props: {
  readonly botId: string;
  readonly talkId: string;
  readonly seq: number | null;
}) {
  const { botId, talkId, seq } = props;
  const show = useBotReviewPanelStore((state) => state.showTalks);
  const name = useBotName(botId);
  const query = useTalkPages(botId, talkId, seq);
  const pages = query.data?.pages ?? [];
  const talk = pages[0]?.talk;
  const lines = pages.toReversed().flatMap((page) => page.lines);
  const last = lines.at(-1)?.seq;
  const end = useRef<HTMLDivElement>(null);
  // It opens at its end and stays there as they write; not when the person came for one message.
  useEffect(() => {
    if (last !== undefined && seq === null) end.current?.scrollIntoView({ block: "end" });
  }, [last, seq]);

  const subtitle = talk
    ? [
        talkPlaceName(talk.place, talk.id),
        talk.direct ? "Direct messages" : talk.people.join(", "),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="talk-page">
      <div className="flex h-10 shrink-0 items-center px-3">
        <TextAction
          onClick={() => show({ botId, talkId: null, seq: null })}
          data-testid="talk-back"
        >
          <ArrowLeftIcon />
          Talks
        </TextAction>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div className="mx-auto max-w-2xl">
          {talk ? (
            <header className="px-2 pb-3">
              <h3 className="text-base leading-snug font-semibold break-words text-foreground">
                {talk.title}
              </h3>
              <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <PlaceIcon place={talk.place} talkId={talk.id} className="size-3 shrink-0" />
                <span className="truncate">{subtitle}</span>
              </p>
            </header>
          ) : query.isPending ? null : (
            <p className={NOTE}>Couldn't load this talk.</p>
          )}
          {query.hasNextPage ? (
            <TextAction
              className="mx-2 mb-2"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
              data-testid="talk-earlier"
            >
              Show earlier
            </TextAction>
          ) : null}
          <ul className="flex flex-col">
            {lines.map((line) => (
              <Line
                key={line.seq}
                line={line}
                botId={botId}
                name={name}
                focused={line.seq === seq}
              />
            ))}
          </ul>
          {pages[0]?.newer ? (
            <TextAction
              className="mx-2 mt-2"
              onClick={() => show({ botId, talkId, seq: null })}
              data-testid="talk-latest"
            >
              Go to the latest
            </TextAction>
          ) : null}
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}
