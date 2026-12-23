/**
 * The reply under the Quick Bar pill — small and calm:
 *
 *   what you said (one muted line)
 *   live steps   ✓ Opened Chrome · ⟳ Going to mail.google.com
 *   the bot's reply in compact type, at most ~5 lines, then More / Open in Uno Work
 *   one honest result line ("Opened Gmail — it asks you to sign in…")
 *
 * When the pill opens again, the previous reply waits as a one-line "Last"
 * chip (`SummonLastReplyChip`) instead of the whole conversation.
 *
 * @module components/uno2/SummonReplyPane
 */
import type { DesktopSummonBridge } from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  HistoryIcon,
  LoaderCircleIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import {
  type RefObject,
  type UIEventHandler,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "~/lib/utils";
import { extractSentFiles } from "../../uno2/botMessageFiles";
import { seenText } from "../../uno2/personalMessage";
import type { BotChoiceCard, BotChoiceOption, BotMessage, BotTask } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { SentBotFiles } from "./SentBotFiles";
import type { JarvisRichCard } from "./jarvisContract";
import { PersonalText } from "./PersonalText";
import type { SummonStepView } from "./SummonActions";
import { plainCompactLine, SummonCompactText } from "./SummonCompactText";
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
  /** The answer: the real bot's reply (or the fast model's when no bot is reachable). */
  readonly text: string;
  readonly model: string;
  readonly transcript?: string | undefined;
  readonly prompt?: string | undefined;
  /** The router's instant phrase ("Открываю почту…") — shown until there is an answer. */
  readonly phrase?: string | undefined;
  /** Live status from the bot ("Checking the board…"). */
  readonly status?: string | undefined;
  readonly fromBot?: boolean | undefined;
  readonly streaming?: boolean | undefined;
  /** Press → first microphone frame of the take (0 with a warm mic). */
  readonly micMs?: number | undefined;
  readonly sttMs?: number | null | undefined;
  readonly ttftMs?: number | null | undefined;
  readonly totalMs?: number | null | undefined;
  readonly delegatedBotId?: string | undefined;
  readonly delegatedBotName?: string | undefined;
  readonly steps?: readonly SummonStepView[] | undefined;
  /** One honest line about what the hands did. */
  readonly resultLine?: string | undefined;
  readonly cards?: readonly JarvisRichCard[] | undefined;
  readonly visuals?: readonly SummonReplyVisual[] | undefined;
}

/** ~5 lines of 13.5 px × 1.45. */
const CLAMP_PX = 98;

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? ""
  );
}

/** Collapses the reply into the "Last" chip whenever the pill hides; a new turn opens it again. */
export function useSummonReplyCollapse(
  summonBridge: DesktopSummonBridge | undefined,
  turnInFlight: boolean,
): { readonly collapsed: boolean; readonly expand: () => void; readonly collapse: () => void } {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (!summonBridge) return;
    return summonBridge.onEvent((event) => {
      if (event.type === "hide") setCollapsed(true);
    });
  }, [summonBridge]);
  useEffect(() => {
    if (turnInFlight) setCollapsed(false);
  }, [turnInFlight]);
  return { collapsed, expand: () => setCollapsed(false), collapse: () => setCollapsed(true) };
}

/** One line under the pill: the previous reply, tap to open it. */
export function SummonLastReplyChip(props: {
  readonly text: string;
  readonly onExpand: () => void;
  readonly onDismiss: () => void;
}) {
  return (
    <div className="flex items-center gap-1 px-3 pb-1.5" data-testid="summon-last-reply">
      <TextAction
        className="min-w-0 flex-1 justify-start gap-1.5 py-0.5 text-start font-normal"
        onClick={props.onExpand}
        title="Show the last reply"
      >
        <HistoryIcon className="shrink-0" />
        <span className="min-w-0 truncate">
          <span className="text-foreground/80">Last:</span> {props.text}
        </span>
      </TextAction>
      <TextAction aria-label="Clear the last reply" onClick={props.onDismiss} className="px-1">
        <XIcon />
      </TextAction>
    </div>
  );
}

/** Text of the reply for the "Last" chip. */
export function lastReplyLine(
  reply: DirectReplyState | null,
  botMessages: readonly BotMessage[],
): string {
  const text = reply?.text || reply?.resultLine || botMessages.at(-1)?.text || reply?.phrase || "";
  return plainCompactLine(firstLine(text)).slice(0, 160);
}

function StepList(props: { readonly steps: readonly SummonStepView[] }) {
  if (props.steps.length === 0) return null;
  return (
    <ol
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
      data-testid="summon-steps"
    >
      {props.steps.map((step, index) => (
        <li key={step.id} className="flex min-w-0 items-center gap-1" data-state={step.state}>
          {index > 0 ? (
            <span aria-hidden className="text-muted-foreground/50">
              ·
            </span>
          ) : null}
          {step.state === "done" ? (
            <CheckIcon className="size-3 shrink-0 text-primary" />
          ) : step.state === "failed" ? (
            <CircleAlertIcon className="size-3 shrink-0 text-destructive" />
          ) : (
            <LoaderCircleIcon
              className={cn(
                "size-3 shrink-0",
                step.state === "running" && "animate-spin text-primary",
              )}
            />
          )}
          <span className={cn("max-w-60 truncate", step.state === "running" && "text-foreground")}>
            {step.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** ~5 lines, then "More"; the full thread is one tap away in the footer ("Open in Uno Work"). */
function ClampedText(props: { readonly text: string; readonly streaming: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setOverflows(el.scrollHeight > CLAMP_PX + 4);
  }, [props.text]);
  const clamp = !expanded && overflows;
  return (
    <div>
      <div
        ref={ref}
        style={clamp ? { maxHeight: CLAMP_PX } : undefined}
        className={cn("summon-reply-text overflow-hidden", clamp && "summon-fade-bottom")}
      >
        <SummonCompactText
          text={props.text}
          className="text-[0.84375rem] leading-[1.45] text-foreground"
        />
      </div>
      {clamp && !props.streaming ? (
        <TextAction
          className="mt-0.5"
          onClick={() => setExpanded(true)}
          data-testid="summon-reply-more"
        >
          <ChevronDownIcon />
          More
        </TextAction>
      ) : null}
    </div>
  );
}

export function SummonReplyPane(props: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onScroll?: UIEventHandler<HTMLDivElement>;
  readonly maxHeightPx: number;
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
    options?: { readonly forceBotDirect?: boolean; readonly shownText?: string },
  ) => Promise<void>;
  readonly onCollapse?: () => void;
}) {
  const reply = props.directReply;
  const question = reply
    ? (reply.transcript ?? reply.prompt ?? null)
    : props.exchangeUserMessage
      ? seenText(props.exchangeUserMessage)
      : null;
  const asked =
    !reply && props.exchangeUserMessage?.private
      ? { text: question ?? "", files: [] }
      : extractSentFiles(question ?? "");
  const openTargetBotId = reply?.delegatedBotId ?? props.activeBotId;
  const openWork =
    openTargetBotId && props.summonBridge
      ? () => void props.summonBridge?.openInMainWindow(openTargetBotId)
      : undefined;
  const said = reply?.text?.trim() ?? "";
  // The reply in hand is only a note: the words are in the message and shown below, once.
  const replyText = props.exchangeBotMessages.some(
    (msg) => msg.private && normalize(msg.text) === normalize(said),
  )
    ? ""
    : said;
  const resultLine = reply?.resultLine?.trim() ?? "";
  // Only this turn's bot messages: until the pill records an action-only turn, the stream's
  // last exchange is still the previous one, and its answer must not show under new steps.
  const exchangeIsThisTurn =
    !reply ||
    !props.exchangeUserMessage ||
    !question ||
    normalize(seenText(props.exchangeUserMessage)) === normalize(question);
  // The bot's reply and the action's result line are already shown above (the result is
  // also recorded into the bot's history and comes back through the stream).
  const extraBotMessages = exchangeIsThisTurn
    ? props.exchangeBotMessages.filter(
        (msg) =>
          (!replyText || normalize(msg.text) !== normalize(replyText)) &&
          (!resultLine || !normalize(msg.text).startsWith(normalize(resultLine))),
      )
    : [];
  const dupCards = props.exchangeBotMessages.filter(
    (msg) =>
      replyText &&
      normalize(msg.text) === normalize(replyText) &&
      msg.cards &&
      msg.cards.length > 0,
  );
  // While working: the router's first phrase or a status, shimmering. Once done,
  // the phrase stays only if nothing better replaced it (bot text, result line).
  const waitingLine =
    reply && !replyText && reply.streaming ? (reply.status ?? reply.phrase ?? "Thinking…") : "";
  const settledPhrase =
    reply && !replyText && !reply.streaming && !reply.resultLine
      ? (reply.phrase?.trim() ?? "")
      : "";
  const timings = reply
    ? [
        typeof reply.micMs === "number" ? `mic ${reply.micMs}ms` : null,
        typeof reply.sttMs === "number" ? `STT ${reply.sttMs}ms` : null,
        typeof reply.ttftMs === "number" ? `first ${reply.ttftMs}ms` : null,
        typeof reply.totalMs === "number" ? `${reply.totalMs}ms` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <div
      ref={props.scrollRef}
      onScroll={props.onScroll}
      style={{ maxHeight: props.maxHeightPx }}
      className="summon-scroll flex flex-col gap-1.5 overflow-y-auto overscroll-contain px-3.5 pt-2 pb-2.5 select-text"
      data-testid="summon-reply-pane"
    >
      {asked.text ? (
        <p
          className="truncate text-xs text-muted-foreground"
          title={asked.text}
          data-testid="summon-user-bubble"
        >
          {asked.text}
        </p>
      ) : null}
      {asked.files.length > 0 ? <SentBotFiles files={asked.files} small /> : null}

      {waitingLine ? (
        <p
          className="summon-shimmer truncate text-[0.84375rem] leading-[1.45]"
          data-testid="summon-phrase"
        >
          {waitingLine}
        </p>
      ) : null}

      {reply?.steps && reply.steps.length > 0 ? <StepList steps={reply.steps} /> : null}

      {replyText || settledPhrase ? (
        <div data-testid="summon-direct-reply">
          <ClampedText text={replyText || settledPhrase} streaming={Boolean(reply?.streaming)} />
        </div>
      ) : null}

      {reply?.resultLine ? (
        <p
          className="text-[0.84375rem] leading-[1.45] font-medium text-foreground"
          data-testid="summon-action-result"
        >
          {reply.resultLine}
        </p>
      ) : null}

      {reply?.visuals && reply.visuals.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="summon-reply-visuals">
          {reply.visuals.map((visual) => (
            <div
              key={visual.id}
              className="overflow-hidden rounded-xl border border-border/70"
              data-testid={`summon-visual-${visual.id}`}
            >
              <div className="flex items-center gap-1.5 px-2.5 py-1 text-xs">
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
                    <ArrowUpRightIcon />
                    Open in Uno Work
                  </TextAction>
                ) : null}
              </div>
              {visual.loading ? (
                <p className="summon-shimmer px-2.5 pb-2 text-xs">Drawing…</p>
              ) : visual.error ? (
                <p className="px-2.5 pb-2 text-xs text-destructive">
                  Couldn't draw it: {visual.error}
                </p>
              ) : visual.kind === "image" && visual.imageUrl ? (
                <img
                  src={visual.imageUrl}
                  alt={visual.title}
                  className="max-h-40 w-full object-contain"
                />
              ) : visual.html ? (
                <iframe
                  title={visual.title}
                  sandbox=""
                  srcDoc={visual.html}
                  className="h-32 w-full border-0"
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {reply?.cards && reply.cards.length > 0 ? (
        <SummonRichCards
          cards={reply.cards}
          busy={props.busy}
          onChooseOption={(answer, label) =>
            void props.onSendFollowUp(answer, { shownText: label })
          }
        />
      ) : null}

      {[...dupCards, ...extraBotMessages].map((msg) => (
        <div key={msg.id} data-testid={`summon-bot-reply-${msg.id}`}>
          {msg.private ? (
            <PersonalText text={msg.private.text} className="text-[0.84375rem] leading-[1.45]" />
          ) : extraBotMessages.includes(msg) && msg.text ? (
            <ClampedText text={msg.text} streaming={false} />
          ) : null}
          {msg.cards && msg.cards.length > 0 ? (
            <BotCards
              cards={msg.cards}
              botId={props.activeBotId}
              personal={Boolean(msg.private)}
              taskById={props.taskById}
              onChoose={props.onChooseBotCard}
              onSendPrompt={async (prompt) => {
                await props.onSendFollowUp(prompt);
              }}
            />
          ) : null}
        </div>
      ))}

      {!reply?.streaming &&
      (replyText || settledPhrase || reply?.resultLine || extraBotMessages.length > 0) ? (
        <div className="flex items-center gap-3 pt-0.5 text-xs text-muted-foreground">
          {reply?.delegatedBotName && reply.delegatedBotName !== props.activeBotName ? (
            <span>Passed to {reply.delegatedBotName}</span>
          ) : null}
          {openWork ? (
            <TextAction onClick={openWork} data-testid="summon-drawer-open-work">
              <ArrowUpRightIcon />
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
              Hide
            </TextAction>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
