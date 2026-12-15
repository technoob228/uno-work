/**
 * Scrollable conversation & rich-card reply pane for Uno Work's Quick Bar.
 *
 * Displays recent Quick Bar turns (so multi-turn dialogue feels continuous),
 * the live streaming Jarvis reply with immediate voice transcript, interactive
 * Choice/Report/Link/Image cards (`SummonRichCards`), executed Mac action badges,
 * and live Fluid Bot messages + cards (`BotCards`).
 *
 * @module components/uno2/SummonReplyPane
 */
import type { DesktopSummonBridge } from "@t3tools/contracts";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import type { RefObject } from "react";

import type { BotChoiceCard, BotChoiceOption, BotMessage, BotTask } from "../../uno2/types";
import { Button } from "../ui/button";
import { BotCards } from "./BotCards";
import { BotMessageContent, withContentKeys } from "./BotMessageContent";
import { BotThinkingIndicator } from "./FluidBotView";
import type { JarvisContextTurn, JarvisRichCard } from "./jarvisContract";
import { SummonRichCards } from "./SummonRichCards";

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

export function SummonReplyPane(props: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly priorTurns: readonly JarvisContextTurn[];
  readonly directReply: DirectReplyState | null;
  readonly exchangeUserMessage: BotMessage | null;
  readonly exchangeBotMessages: readonly BotMessage[];
  readonly awaitingSince: string | null;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly activeBotName: string;
  readonly busy: boolean;
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly onChooseBotCard: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onSendFollowUp: (text: string, options?: { readonly forceBotDirect?: boolean }) => Promise<void>;
  readonly onClearDirectReply: () => void;
}) {
  const {
    scrollRef,
    priorTurns,
    directReply,
    exchangeUserMessage,
    exchangeBotMessages,
    awaitingSince,
    taskById,
    activeBotName,
    busy,
    summonBridge,
    onChooseBotCard,
    onSendFollowUp,
    onClearDirectReply,
  } = props;

  // Show up to the last 4 prior turns above the active reply so multi-turn
  // context is visually clear without bloating the floating bar.
  const visiblePriorTurns = directReply ? priorTurns.slice(-4) : priorTurns.slice(-6);

  return (
    <div
      ref={scrollRef}
      className="max-h-96 overflow-y-auto border-t border-border/60 bg-background/55 px-4 py-3 select-text"
      data-testid="summon-reply-pane"
    >
      {visiblePriorTurns.length > 0 ? (
        <div
          className="mb-3 space-y-2 border-b border-border/40 pb-2.5"
          data-testid="summon-history-turns"
        >
          {withContentKeys(visiblePriorTurns, (t) => `${t.role}:${t.text}`).map(
            ({ key, item: turn }) =>
              turn.role === "user" ? (
                <div key={key} className="flex justify-end">
                  <div className="max-w-[84%] rounded-xl border border-border/50 bg-secondary/75 px-2.5 py-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {turn.text}
                  </div>
                </div>
              ) : (
                <div
                  key={key}
                  className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
                >
                  {turn.text.replace(/\s*\[Executed on Mac:[^\]]*\]/g, "").trim() || turn.text}
                </div>
              ),
          )}
        </div>
      ) : null}

      {directReply ? (
        <div className="mb-3 last:mb-0" data-testid="summon-direct-reply">
          {directReply.transcript || directReply.prompt ? (
            <div className="mb-2 flex justify-end">
              <div
                className="max-w-[86%] rounded-xl border border-border/60 bg-secondary px-3 py-1.5 text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]"
                data-testid="summon-user-bubble"
              >
                {directReply.transcript ?? directReply.prompt}
              </div>
            </div>
          ) : null}

          <div className="text-sm leading-relaxed text-foreground">
            {directReply.text ? (
              <BotMessageContent text={directReply.text} />
            ) : directReply.streaming ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <LoaderCircleIcon className="size-3 animate-spin" />
                {directReply.transcript ? "Thinking…" : "Listening & transcribing…"}
              </span>
            ) : null}
          </div>

          {directReply.cards && directReply.cards.length > 0 ? (
            <SummonRichCards
              cards={directReply.cards}
              busy={busy}
              onChooseOption={(answer) => {
                void onSendFollowUp(answer);
              }}
            />
          ) : null}

          {directReply.actionSummary ? (
            <div
              className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
              data-testid="summon-action-result"
            >
              <CheckIcon className="size-3" />
              {directReply.actionSummary}
            </div>
          ) : null}

          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {directReply.delegatedBotName
                ? `Sent to ${directReply.delegatedBotName}`
                : activeBotName || "Quick"}
              {typeof directReply.sttMs === "number" ? ` · STT ${directReply.sttMs} ms` : ""}
              {typeof directReply.ttftMs === "number" ? ` · ${directReply.ttftMs} ms` : ""}
              {directReply.streaming ? " · streaming…" : ""}
            </span>
            <div className="flex items-center gap-1">
              {directReply.delegatedBotId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void summonBridge?.openInMainWindow(directReply.delegatedBotId!)}
                >
                  Open {directReply.delegatedBotName ?? "bot"}
                </Button>
              ) : activeBotName && (directReply.transcript || directReply.prompt) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    const text = directReply.transcript ?? directReply.prompt ?? "";
                    onClearDirectReply();
                    void onSendFollowUp(text, { forceBotDirect: true });
                  }}
                >
                  Send to {activeBotName} chat
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {exchangeUserMessage ? (
        <div className="mb-2.5 flex justify-end">
          <div className="max-w-[86%] rounded-xl border border-border/60 bg-secondary px-3 py-1.5 text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]">
            {exchangeUserMessage.text}
          </div>
        </div>
      ) : null}

      {exchangeBotMessages.map((msg) => (
        <div
          key={msg.id}
          className="mb-3 last:mb-0 text-sm leading-relaxed text-foreground"
          data-testid={`summon-bot-reply-${msg.id}`}
        >
          {msg.text ? <BotMessageContent text={msg.text} /> : null}
          {msg.cards && msg.cards.length > 0 ? (
            <BotCards
              cards={msg.cards}
              taskById={taskById}
              onChoose={onChooseBotCard}
              onSendPrompt={async (prompt) => {
                await onSendFollowUp(prompt);
              }}
            />
          ) : null}
        </div>
      ))}

      {awaitingSince ? <BotThinkingIndicator startedAt={awaitingSince} /> : null}
    </div>
  );
}
