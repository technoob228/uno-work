/**
 * One line of a bot's chat: the person's bubble, the bot's answer with its
 * cards and blocks, or the service's small print. Tasks are not shown here:
 * the line under the message box and the right panel have them (`botRows`).
 *
 * @module components/uno2/BotMessageItem
 */
import { useNavigate } from "@tanstack/react-router";

import { answerParts, ownWords, withLineBreaks } from "../../uno2/botAnswerText";
import { type DigestRow, digestView } from "../../uno2/botDigest";
import { seenText } from "../../uno2/personalMessage";
import type { BotChoiceCard, BotChoiceOption, BotMessage, BotTask } from "../../uno2/types";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { REPLY_QUOTE_SOURCE_ATTRIBUTE } from "../chat/ReplySelectionToolbar";
import { BotCards, type BotPromptSender } from "./BotCards";
import { BotDigestList } from "./BotDigestList";
import { BotDynamicBlocks } from "./BotDynamicBlocks";
import { type BotFaceState, type BotSpeaker, BotTurnFace } from "./BotLivingFace";
import { BotMessageContent, withContentKeys } from "./BotMessageContent";
import type { BotRow } from "./botRows.logic";
import { providerLabel } from "./BotTaskTrace";
import { OriginLink } from "./talks/OriginLink";
import { formatTime, type UnsentActions, UserMessageBubble } from "./BotUserMessage";
import { BotWorkNotes } from "./BotWorkNotes";
import { PersonalText } from "./PersonalText";

/** What a row can ask of the chat; the same functions for every row (`useStableActions`). */
export interface BotRowActions {
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onConfirmOnboarding?: (card: BotChoiceCard, instruction: string) => Promise<void>;
  readonly onSendPrompt: BotPromptSender;
  readonly onOpenDoc: (docId: string) => void;
  readonly onOpenTask: (taskId: string) => void;
  /** Its report itself, where the message holds only the beginning of it. */
  readonly onOpenReport?: (taskId: string) => void;
  /** Something is opened in the row: it grows down, the chat lets go of its end. */
  readonly onUnfold?: () => void;
}

/** `Claude · 10:42` — the provider in plain words, never raw model ids or gateway slugs. */
export function formatMessageFootnote(msg: BotMessage): string {
  const time = formatTime(msg.created_at);
  if (!msg.route) return time;
  const provider = providerLabel(msg.route.provider, msg.route.model);
  return time ? `${provider} · ${time}` : provider;
}

/**
 * Where an answer came from when it was not the chosen plan:
 * "Answered by Uno AI · your plan is resting until 14:20". Null — nothing to say.
 */
export function messageFallbackLine(msg: Pick<BotMessage, "route">): string | null {
  const fallback = msg.route?.fallback;
  if (!fallback || fallback.mode !== "auto") return null;
  const until = /until\s+([0-9]{1,2}:[0-9]{2})/i.exec(fallback.reason ?? "")?.[1];
  return until
    ? `Answered by Uno AI · your plan is resting until ${until}`
    : "Answered by Uno AI · your plan couldn't answer";
}

/**
 * A result too long for the chat stands there as its beginning with one row
 * under it, and the message names the report it is of: the row opens that.
 */
export function reportUnder(
  message: Pick<BotMessage, "panel_action">,
  rows: readonly DigestRow[],
): string | null {
  const action = message.panel_action;
  const only = rows.length === 1 && rows[0]!.items.length === 1 ? rows[0]!.items[0]! : null;
  return only && action?.action === "open" && action.kind === "report" && action.task_id === only.taskId
    ? only.taskId
    : null;
}

/** The bot's answer as it is read; Copy gives the text as it came. */
function AnswerWords(props: { readonly text: string; readonly own: string | null }) {
  const parts = answerParts(props.text, props.own);
  return (
    <div className="flex flex-col gap-4">
      {withContentKeys(parts, (part) => part.kind).map(({ key, item: part }) =>
        part.kind === "words" ? (
          <BotMessageContent key={key} text={withLineBreaks(part.text)} className="bot-answer" />
        ) : (
          <BotWorkNotes key={key} groups={part.groups} />
        ),
      )}
    </div>
  );
}

export function MessageItem(props: {
  readonly message: BotMessage;
  readonly kind: BotRow["kind"];
  /** What is read (`BotRow.words`). */
  readonly words: string;
  readonly actions: BotRowActions;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly openDocId: string | null;
  readonly botId: string;
  readonly botOnboardingStatus?: string | null | undefined;
  /** The person's own line that didn't go out. */
  readonly notSent?: UnsentActions | undefined;
  /** The bot begins to speak here: its face stands beside the first line. */
  readonly speaker?: BotSpeaker | null | undefined;
  /** This answer is on its way: what the bot is doing. */
  readonly live?: Extract<BotFaceState, "thinking" | "writing"> | undefined;
}) {
  const { message, actions, kind } = props;
  const navigate = useNavigate();
  if (kind === "person") return <UserMessageBubble message={message} notSent={props.notSent} />;
  if (kind === "caption") {
    return (
      <div className="text-center text-xs text-muted-foreground">
        <BotMessageContent
          text={props.words}
          className="text-xs leading-5 text-muted-foreground [&>p]:my-0"
        />
      </div>
    );
  }

  const own = ownWords(message);
  const { words, rows } = digestView(message, props.words, own);
  const report = reportUnder(message, rows);
  // Nothing loads by itself in an answer from the person's computer.
  const blocks = message.private ? [] : (message.blocks ?? []);
  const cards = message.cards ?? [];
  /** A press in something this message shows: the bot is told where. */
  const sendFromHere: BotPromptSender = (text, from) =>
    actions.onSendPrompt(text, { message_id: message.id, ...from });
  // Blocks render before cards (BOT_WORKSPACE_CANVAS_SPEC §2.2).
  const extras = (
    <>
      {rows.length > 0 && !message.private ? (
        <BotDigestList
          rows={rows}
          canOpen={(taskId) => props.taskById.has(taskId)}
          onOpen={(taskId) =>
            taskId === report && actions.onOpenReport
              ? actions.onOpenReport(taskId)
              : actions.onOpenTask(taskId)
          }
          onUnfold={actions.onUnfold}
        />
      ) : null}
      {blocks.length > 0 ? (
        <BotDynamicBlocks
          blocks={blocks}
          botId={props.botId}
          messageId={message.id}
          onSendPrompt={sendFromHere}
          onOpenDoc={actions.onOpenDoc}
          openDocId={props.openDocId}
        />
      ) : null}
      {cards.length > 0 ? (
        <BotCards
          cards={cards}
          botId={props.botId}
          personal={Boolean(message.private)}
          messageText={message.text}
          botOnboardingStatus={props.botOnboardingStatus}
          taskById={props.taskById}
          onChoose={actions.onChoose}
          onConfirmOnboarding={actions.onConfirmOnboarding}
          onSendPrompt={sendFromHere}
          onOpenBot={(id) => void navigate({ to: "/bots/$botId", params: { botId: id } })}
          onOpenAiSettings={() => void navigate({ to: "/settings/ai" })}
        />
      ) : null}
    </>
  );

  const face = props.speaker ? <BotTurnFace speaker={props.speaker} state={props.live} /> : null;

  if (message.sender === "system") {
    return (
      <div
        className="bot-turn"
        data-testid={`bot-message-${message.id}`}
        data-message-id={message.id}
      >
        {face}
        {words && kind === "bot" ? (
          <div data-thread-find-text>
            <AnswerWords text={words} own={null} />
          </div>
        ) : null}
        {words && kind === "note" ? (
          <div className="mb-2 text-xs text-muted-foreground" data-thread-find-text>
            <BotMessageContent
              text={words}
              className="text-[0.8125rem] leading-6 text-muted-foreground"
            />
          </div>
        ) : null}
        {extras}
      </div>
    );
  }

  const footnote = props.live ? "" : formatMessageFootnote(message);
  const fallbackLine = messageFallbackLine(message);
  return (
    <div
      className="group bot-turn"
      data-testid={`bot-message-${message.id}`}
      data-message-id={message.id}
    >
      {face}
      {message.cards?.length ? (
        <OriginLink botId={props.botId} taskId={message.task_ids?.[0]} />
      ) : null}
      {words || message.private ? (
        <div {...{ [REPLY_QUOTE_SOURCE_ATTRIBUTE]: "true" }} data-thread-find-text>
          {message.private ? (
            <PersonalText text={message.private.text} />
          ) : (
            <AnswerWords text={words} own={own} />
          )}
        </div>
      ) : null}
      {message.private ? (
        <p className="mt-1 text-xs text-muted-foreground">From your computer. Only you see this.</p>
      ) : null}
      {fallbackLine ? (
        <p data-testid="bot-message-fallback" className="mt-1 text-xs text-muted-foreground">
          {fallbackLine}
        </p>
      ) : null}
      {extras}
      {footnote || (message.text.trim() && !props.live) ? (
        // In the gap under the answer, so that an answer nobody points at has no hole below it.
        <div className="absolute top-full left-0 flex h-7 items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {footnote ? (
            <p data-testid="bot-message-route" className="text-xs text-muted-foreground">
              {footnote}
            </p>
          ) : null}
          {message.text.trim() ? (
            <MessageCopyButton text={seenText(message)} size="icon-xs" variant="ghost" />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
