/**
 * The message box at the bottom of a bot's right panel. It says what the words
 * are about (the open task, document or page) and the bot gets the same thing as
 * `active_panel`. While someone writes here, what the bot shows on its own never
 * takes the screen (`botPanelAutoOpen`).
 *
 * @module components/uno2/PanelComposer
 */
import { QueryClientContext, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, CheckIcon, FileTextIcon, GlobeIcon, ListChecksIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { type AnswerSent, NO_DRAFT, questionOfDraft, writeDraft } from "../../uno2/answerDraft";
import { botErrorText } from "../../uno2/botErrorText";
import { messageLanded } from "../../uno2/botStreamState";
import { useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { draftAfterSend, panelDraft, usePanelDrafts } from "../../uno2/panelDrafts";
import { PERSONAL_REPLY } from "../../uno2/personalMessage";
import type { BotActivePanelContext, BotStreamResponse } from "../../uno2/types";
import { uno2QueryKeys, useBotMutations } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { ACCESS_CARD } from "./accessCard.logic";
import { CREATE_BOT_CARD } from "./preparedBot.logic";

/** The bot's answer lands in the chat, which draws these cards. */
const CHAT_CAN = [CREATE_BOT_CARD, ACCESS_CARD, PERSONAL_REPLY] as const;
/** The bot keeps the person's words before it answers: the chat shows them by then. */
const SHOW_IN_CHAT_MS = 900;
const MAX_BOX_HEIGHT = 120;

function contextIcon(source: BotActivePanelContext["source"]) {
  switch (source) {
    case "task":
      return <ListChecksIcon className="size-3 shrink-0" />;
    case "url":
    case "app":
      return <GlobeIcon className="size-3 shrink-0" />;
    default:
      return <FileTextIcon className="size-3 shrink-0" />;
  }
}

export interface PanelComposerProps {
  readonly botId: string;
  readonly botName: string;
  /** Where the words are kept while they are written: one place, one draft. */
  readonly draftKey: string;
  readonly context: BotActivePanelContext | null;
  /** The context as it is at the moment of sending (a document may have unsaved edits). */
  readonly readContext?: (() => BotActivePanelContext | null) | undefined;
  readonly placeholder?: string | undefined;
  readonly inputTestId?: string | undefined;
  /** The question on screen, when the words may answer one (`answerDraft`). */
  readonly question?: string | undefined;
  /** The task on screen waits for an answer: the words go to it, not to the chat. */
  readonly answering?: boolean | undefined;
  readonly onAnswer?: ((text: string, question?: string) => Promise<AnswerSent>) | undefined;
  readonly onSent?: (() => void) | undefined;
}

export function PanelComposer(props: PanelComposerProps) {
  // Isolated views have nobody to write to.
  if (!useContext(QueryClientContext)) return null;
  // Another place is another box: its own words, height and "sent" mark.
  return <PanelComposerBox key={props.draftKey} {...props} />;
}

function PanelComposerBox(props: PanelComposerProps) {
  const { botId, botName, context, draftKey } = props;
  const queryClient = useQueryClient();
  const { sendMessage } = useBotMutations();
  const setTypingInPanel = useBotWorkPanelStore((s) => s.setTypingInPanel);
  const text = usePanelDrafts((s) => (s.drafts[draftKey] ?? NO_DRAFT).text);
  const write = usePanelDrafts((s) => s.write);
  const [focused, setFocused] = useState(false);
  const [detachedKey, setDetachedKey] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const answerOnItsWay = usePanelDrafts((s) => s.answering[draftKey] === true);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  const contextKey = context
    ? [context.source, context.task_id, context.doc_id, context.url, context.path].join("|")
    : null;
  const attached = context && !props.answering && contextKey !== detachedKey ? context : null;

  const typing = focused || text.trim().length > 0;
  useEffect(() => {
    setTypingInPanel(botId, typing);
    return () => setTypingInPanel(botId, false);
  }, [botId, setTypingInPanel, typing]);

  // As tall as the words, whether typed, restored or gone.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(MAX_BOX_HEIGHT, box.scrollHeight)}px`;
  }, [text]);

  useEffect(() => {
    if (state !== "sent") return;
    const timer = window.setTimeout(() => setState("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [state]);

  const sendToChat = async (words: string): Promise<AnswerSent> => {
    const about = attached ? (props.readContext?.() ?? attached) : null;
    const streamKey = uno2QueryKeys.botStream(botId);
    const before = queryClient.getQueryData<BotStreamResponse>(streamKey)?.messages ?? [];
    const sent = {
      text: words,
      created_at: new Date().toISOString(),
      baselineMaxSeq: before.reduce((max, message) => Math.max(max, message.seq), 0),
    };
    const showInChat = window.setTimeout(
      () => void queryClient.invalidateQueries({ queryKey: streamKey }),
      SHOW_IN_CHAT_MS,
    );
    try {
      await sendMessage.mutateAsync({
        botId,
        input: { text: words, ui_can: CHAT_CAN, ...(about ? { active_panel: about } : {}) },
      });
      return "sent";
    } catch (error) {
      // The answer was lost, the message may not be: look before saying it didn't go out.
      const stream = await getSharedFluidBotsClient()
        .getStream(botId, { limit: 50 })
        .catch(() => null);
      if (stream && messageLanded(stream.messages, sent)) {
        queryClient.setQueryData(streamKey, stream);
        return "sent";
      }
      toastManager.add({
        type: "error",
        title: "Couldn't send message",
        description: botErrorText(error),
      });
      return "failed";
    } finally {
      window.clearTimeout(showInChat);
    }
  };

  const submit = async () => {
    const draft = panelDraft(draftKey);
    const words = draft.text.trim();
    const { answering, setAnswering } = usePanelDrafts.getState();
    // Two presses come faster than a render: the second one must see the first.
    if (!words || answering[draftKey]) return;
    setState("sending");
    const question = questionOfDraft(draft, props.question);
    const { onAnswer } = props;
    const toTask = onAnswer !== undefined && (props.answering === true || question !== undefined);
    let result: AnswerSent = "failed";
    try {
      if (toTask) {
        setAnswering(draftKey, true);
        result = await onAnswer(words, question);
      } else {
        // The bot may think for a minute: the box is free for the next words at once.
        write(draftKey, () => NO_DRAFT);
        result = await sendToChat(words);
      }
    } finally {
      if (toTask) setAnswering(draftKey, false);
      // To the chat the box was emptied at once: what stands in it now is all new.
      if (toTask || result !== "sent") {
        write(draftKey, (current) => draftAfterSend(current, draft, result));
      }
      setState(result === "sent" ? "sent" : "idle");
    }
    if (result === "sent") props.onSent?.();
  };

  const placeholder =
    props.placeholder ??
    (attached ? `Ask ${botName} to update or explain…` : `Message ${botName}…`);

  return (
    <div
      data-testid="panel-composer"
      className="shrink-0 border-t border-border/80 bg-background/95 px-3 py-2.5 backdrop-blur-xs"
    >
      {attached || state !== "idle" || answerOnItsWay ? (
        <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2 px-0.5">
          {attached ? (
            <span
              data-testid="panel-composer-context"
              title={attached.title}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground"
            >
              {contextIcon(attached.source)}
              <span className="truncate text-foreground/85">{attached.title}</span>
              <button
                type="button"
                aria-label="Detach panel context"
                title="Send without this context"
                onClick={() => setDetachedKey(contextKey)}
                className="ml-0.5 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <XIcon className="size-2.5" />
              </button>
            </span>
          ) : (
            <span />
          )}
          <span
            aria-live="polite"
            data-testid="panel-composer-sent"
            className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground"
          >
            {state === "sending" || answerOnItsWay ? (
              "Sending…"
            ) : state === "sent" ? (
              <>
                <CheckIcon className="size-3 text-success" />
                Sent to {botName}
              </>
            ) : null}
          </span>
        </div>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className={cn(
          "flex items-end gap-1.5 rounded-xl border border-border bg-card px-2.5 py-1.5 transition-colors",
          focused && "border-foreground/30",
        )}
      >
        <textarea
          ref={boxRef}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          data-testid={props.inputTestId ?? "panel-composer-input"}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            const next = event.target.value;
            write(draftKey, (draft) => writeDraft(draft, next, props.question));
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          className="max-h-[120px] min-h-[26px] w-full flex-1 resize-none bg-transparent py-0.5 text-[0.8125rem] leading-5 text-foreground placeholder:text-muted-foreground/80 focus:outline-none"
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={answerOnItsWay || !text.trim()}
          data-testid={props.inputTestId ? `${props.inputTestId}-send` : "panel-composer-send"}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground disabled:opacity-60"
        >
          <ArrowUpIcon className="size-3.5" />
        </button>
      </form>
    </div>
  );
}
