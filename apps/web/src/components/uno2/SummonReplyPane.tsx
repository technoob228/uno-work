/**
 * Compact frosted reply drawer beneath the Skydive Glass Pill:
 * shows the current question, streaming/finished reply (concise with smooth
 * scroll), rich cards, action step result, and a 1-click "Open in Uno Work" /
 * collapse footer.
 *
 * `no-drag` area so text can be selected and scrolled cleanly.
 *
 * @module components/uno2/SummonReplyPane
 */
import type { DesktopSummonBridge } from "@t3tools/contracts";
import { ArrowUpRightIcon, CheckIcon, ChevronUpIcon, SparklesIcon } from "lucide-react";
import type { ReactNode, RefObject, UIEventHandler } from "react";

import type { BotChoiceCard, BotChoiceOption, BotMessage, BotTask } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { BotMessageContent, withContentKeys } from "./BotMessageContent";
import type { JarvisContextTurn, JarvisRichCard } from "./jarvisContract";
import { SummonRichCards } from "./SummonRichCards";
import { TextAction } from "./uno2Layout";

export interface SummonReplyVisual {
  readonly id: string;
  readonly botId: string;
  readonly kind: "image" | "html" | "diagram";
  readonly title: string;
  readonly loading?: boolean;
  readonly imageUrl?: string;
  readonly html?: string;
  readonly error?: string;
}

export interface DirectReplyState {
  readonly text: string;
  readonly model: string;
  readonly transcript?: string;
  readonly prompt?: string;
  readonly streaming?: boolean;
  readonly sttMs?: number | null;
  readonly ttftMs?: number | null;
  readonly totalMs?: number | null;
  readonly delegatedBotId?: string;
  readonly delegatedBotName?: string;
  readonly actionSummary?: string;
  readonly cards?: readonly JarvisRichCard[];
  readonly visuals?: readonly SummonReplyVisual[];
}

function stripActionRecord(text: string): string {
  return text.replace(/\s*\[Executed on Mac:[^\]]*\]/g, "").trim() || text;
}

function QuestionLine(props: {
  readonly text: string;
  readonly testId?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2">
      <p
        className="min-w-0 flex-1 text-xs leading-snug font-medium text-muted-foreground [overflow-wrap:anywhere]"
        data-testid={props.testId}
      >
        {props.text}
      </p>
      {props.action}
    </div>
  );
}

export function SummonReplyPane(props: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onScroll?: UIEventHandler<HTMLDivElement>;
  readonly maxHeightPx: number;
  readonly priorTurns: readonly JarvisContextTurn[];
  readonly directReply: DirectReplyState | null;
  readonly exchangeUserMessage: BotMessage | null;
  readonly exchangeBotMessages: readonly BotMessage[];
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly activeBotId: string | null;
  readonly activeBotName: string;
  readonly busy: boolean;
  readonly showTimings: boolean;
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly onChooseBotCard: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onSendFollowUp: (
    text: string,
    options?: { readonly forceBotDirect?: boolean },
  ) => Promise<void>;
  readonly onClearDirectReply: () => void;
  readonly onCollapse?: () => void;
}) {
  const { directReply, priorTurns } = props;
  // Keep drawer concise: at most one brief prior exchange trail when helpful.
  const visiblePriorTurns = priorTurns.slice(-2);
  const question = directReply ? (directReply.transcript ?? directReply.prompt ?? null) : null;
  const openTargetBotId = directReply?.delegatedBotId ?? props.activeBotId;
  const timings = directReply
    ? [
        typeof directReply.sttMs === "number" ? `STT ${directReply.sttMs}ms` : null,
        typeof directReply.ttftMs === "number" ? `first ${directReply.ttftMs}ms` : null,
        typeof directReply.totalMs === "number" ? `${directReply.totalMs}ms` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <div
      ref={props.scrollRef}
      onScroll={props.onScroll}
      style={{ maxHeight: props.maxHeightPx }}
      className="summon-scroll overflow-y-auto overscroll-contain px-3.5 pt-2.5 pb-2.5 select-text"
      data-testid="summon-reply-pane"
    >
      {visiblePriorTurns.length > 0 ? (
        <div className="mb-2.5 flex flex-col gap-1 opacity-55" data-testid="summon-history-turns">
          {withContentKeys(visiblePriorTurns, (t) => `${t.role}:${t.text}`).map(
            ({ key, item: turn }) =>
              turn.role === "user" ? (
                <p key={key} className="truncate text-2xs font-medium text-muted-foreground">
                  {turn.text}
                </p>
              ) : (
                <p
                  key={key}
                  className="line-clamp-2 text-2xs leading-relaxed text-foreground [overflow-wrap:anywhere]"
                >
                  {stripActionRecord(turn.text)}
                </p>
              ),
          )}
        </div>
      ) : null}

      {directReply ? (
        <div className="group/reply flex flex-col gap-1.5" data-testid="summon-direct-reply">
          {question ? (
            <QuestionLine
              text={question}
              testId="summon-user-bubble"
              action={
                !directReply.streaming && !directReply.delegatedBotId && props.activeBotName ? (
                  <TextAction
                    className="shrink-0 opacity-0 transition-opacity group-hover/reply:opacity-100 focus-visible:opacity-100"
                    onClick={() => {
                      props.onClearDirectReply();
                      void props.onSendFollowUp(question, { forceBotDirect: true });
                    }}
                  >
                    Ask {props.activeBotName}
                  </TextAction>
                ) : null
              }
            />
          ) : null}

          {directReply.text ? (
            <div className="summon-reply-text text-[0.8125rem] leading-relaxed text-foreground">
              <BotMessageContent text={directReply.text} />
            </div>
          ) : null}

          {directReply.visuals && directReply.visuals.length > 0 ? (
            <div className="flex flex-col gap-2" data-testid="summon-reply-visuals">
              {directReply.visuals.map((visual) => (
                <div
                  key={visual.id}
                  className="overflow-hidden rounded-xl border border-border/70 bg-background/60"
                  data-testid={`summon-visual-${visual.id}`}
                >
                  <div className="flex items-center gap-1.5 border-b border-border/50 px-2.5 py-1 text-2xs">
                    <SparklesIcon className="size-3 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {visual.title}
                    </span>
                    {!visual.loading && !visual.error && props.summonBridge?.showVisualInMainWindow ? (
                      <TextAction
                        onClick={() => {
                          void props.summonBridge?.showVisualInMainWindow?.({
                            id: visual.id,
                            botId: visual.botId,
                            kind: visual.kind,
                            title: visual.title,
                            ...(visual.imageUrl ? { imageUrl: visual.imageUrl } : {}),
                            ...(visual.html ? { html: visual.html } : {}),
                            openWork: true,
                            createdAt: new Date().toISOString(),
                          });
                        }}
                        data-testid={`summon-visual-open-${visual.id}`}
                      >
                        <ArrowUpRightIcon className="size-3" />
                        Open in Uno Work
                      </TextAction>
                    ) : null}
                  </div>
                  {visual.loading ? (
                    <div className="flex h-24 items-center justify-center px-3 text-xs text-muted-foreground">
                      <span className="animate-pulse">Drawing visual…</span>
                    </div>
                  ) : visual.error ? (
                    <p className="px-2.5 py-2 text-2xs text-destructive">{visual.error}</p>
                  ) : visual.kind === "image" && visual.imageUrl ? (
                    <div className="flex max-h-44 items-center justify-center bg-muted/25 p-1.5">
                      <img
                        src={visual.imageUrl}
                        alt={visual.title}
                        className="max-h-40 w-auto rounded-lg object-contain"
                      />
                    </div>
                  ) : visual.html ? (
                    <iframe
                      title={visual.title}
                      sandbox=""
                      srcDoc={visual.html}
                      className="h-36 w-full border-0 bg-background"
                    />
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {directReply.cards && directReply.cards.length > 0 ? (
            <SummonRichCards
              cards={directReply.cards}
              busy={props.busy}
              onChooseOption={(answer) => {
                void props.onSendFollowUp(answer);
              }}
            />
          ) : null}

          {directReply.actionSummary ? (
            <p
              className="flex items-center gap-1.5 text-2xs text-muted-foreground"
              data-testid="summon-action-result"
            >
              <CheckIcon className="size-3 shrink-0 text-primary" />
              <span className="min-w-0 truncate">{directReply.actionSummary}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {props.exchangeUserMessage && !directReply ? (
        <div className="mb-1">
          <QuestionLine text={props.exchangeUserMessage.text} />
        </div>
      ) : null}

      {props.exchangeBotMessages.map((msg) => (
        <div
          key={msg.id}
          className="mt-1.5 text-[0.8125rem] leading-relaxed text-foreground first:mt-0"
          data-testid={`summon-bot-reply-${msg.id}`}
        >
          {msg.text ? <BotMessageContent text={msg.text} /> : null}
          {msg.cards && msg.cards.length > 0 ? (
            <BotCards
              cards={msg.cards}
              taskById={props.taskById}
              onChoose={props.onChooseBotCard}
              onSendPrompt={async (prompt) => {
                await props.onSendFollowUp(prompt);
              }}
            />
          ) : null}
        </div>
      ))}

      {!directReply?.streaming ? (
        <div className="mt-2 flex items-center gap-2.5 pt-1 text-2xs text-muted-foreground">
          {directReply?.delegatedBotName ? (
            <span>Passed to {directReply.delegatedBotName}</span>
          ) : null}
          {openTargetBotId && props.summonBridge ? (
            <TextAction
              onClick={() => void props.summonBridge?.openInMainWindow(openTargetBotId)}
              data-testid="summon-drawer-open-work"
            >
              <ArrowUpRightIcon className="size-3" />
              Open in Uno Work
            </TextAction>
          ) : null}
          {props.showTimings && timings ? (
            <span className="ms-auto tabular-nums" data-testid="summon-timings">
              {timings}
            </span>
          ) : null}
          {props.onCollapse ? (
            <TextAction
              className={props.showTimings && timings ? "" : "ms-auto"}
              onClick={props.onCollapse}
              data-testid="summon-collapse-reply"
            >
              <ChevronUpIcon className="size-3" />
              Collapse
            </TextAction>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
