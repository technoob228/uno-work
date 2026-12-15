/**
 * The conversation column under the Quick Bar slot: earlier turns (thin and
 * faded), the current question, the reply as it streams, cards in the same
 * column, and the bot's own messages and cards.
 *
 * It grows the bar downwards up to `maxHeightPx`, then scrolls inside. It is a
 * `no-drag` area so text can be selected and scrolled.
 *
 * @module components/uno2/SummonReplyPane
 */
import type { DesktopSummonBridge } from "@t3tools/contracts";
import { CheckIcon } from "lucide-react";
import type { ReactNode, RefObject, UIEventHandler } from "react";

import type { BotChoiceCard, BotChoiceOption, BotMessage, BotTask } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { BotMessageContent, withContentKeys } from "./BotMessageContent";
import type { JarvisContextTurn, JarvisRichCard } from "./jarvisContract";
import { SummonRichCards } from "./SummonRichCards";
import { TextAction } from "./uno2Layout";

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
    <div className="flex items-baseline gap-3">
      <p
        className="min-w-0 flex-1 text-[0.8125rem] leading-snug font-medium text-muted-foreground [overflow-wrap:anywhere]"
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
}) {
  const { directReply, priorTurns } = props;
  // A thin trail of the last turns, not a wall: two exchanges at most.
  const visiblePriorTurns = priorTurns.slice(-4);
  const question = directReply ? (directReply.transcript ?? directReply.prompt ?? null) : null;
  const timings = directReply
    ? [
        typeof directReply.sttMs === "number" ? `STT ${directReply.sttMs} ms` : null,
        typeof directReply.ttftMs === "number" ? `first ${directReply.ttftMs} ms` : null,
        typeof directReply.totalMs === "number" ? `total ${directReply.totalMs} ms` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <div
      ref={props.scrollRef}
      onScroll={props.onScroll}
      style={{ maxHeight: props.maxHeightPx }}
      className="summon-scroll overflow-y-auto overscroll-contain px-4 pt-3 pb-3.5 select-text"
      data-testid="summon-reply-pane"
    >
      {visiblePriorTurns.length > 0 ? (
        <div className="mb-4 flex flex-col gap-1.5 opacity-55" data-testid="summon-history-turns">
          {withContentKeys(visiblePriorTurns, (t) => `${t.role}:${t.text}`).map(
            ({ key, item: turn }) =>
              turn.role === "user" ? (
                <p key={key} className="truncate text-xs font-medium text-muted-foreground">
                  {turn.text}
                </p>
              ) : (
                <p
                  key={key}
                  className="line-clamp-2 text-xs leading-relaxed text-foreground [overflow-wrap:anywhere]"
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
                    className="opacity-0 transition-opacity group-hover/reply:opacity-100 focus-visible:opacity-100"
                    onClick={() => {
                      props.onClearDirectReply();
                      void props.onSendFollowUp(question, { forceBotDirect: true });
                    }}
                  >
                    Ask {props.activeBotName} in chat
                  </TextAction>
                ) : null
              }
            />
          ) : null}

          {directReply.text ? (
            <div className="summon-reply-text text-sm leading-relaxed text-foreground">
              <BotMessageContent text={directReply.text} />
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
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="summon-action-result"
            >
              <CheckIcon className="size-3.5 text-primary" />
              {directReply.actionSummary}
            </p>
          ) : null}

          {!directReply.streaming &&
          (directReply.delegatedBotId || (props.showTimings && timings)) ? (
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              {directReply.delegatedBotId ? (
                <>
                  <span>Passed to {directReply.delegatedBotName ?? "bot"}</span>
                  <TextAction
                    onClick={() =>
                      void props.summonBridge?.openInMainWindow(directReply.delegatedBotId!)
                    }
                  >
                    Open
                  </TextAction>
                </>
              ) : null}
              {props.showTimings && timings ? (
                <span className="ms-auto tabular-nums" data-testid="summon-timings">
                  {timings}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {props.exchangeUserMessage && !directReply ? (
        <div className="mb-1.5">
          <QuestionLine text={props.exchangeUserMessage.text} />
        </div>
      ) : null}

      {props.exchangeBotMessages.map((msg) => (
        <div
          key={msg.id}
          className="mt-2 text-sm leading-relaxed text-foreground first:mt-0"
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
    </div>
  );
}
