/**
 * Contextual composer docked at the bottom of the right panel (Variant B, П10).
 * Always knows what is open on the right (`task`, `bot_doc`, `url`, `file`, `app`)
 * and sends `active_panel` matching `CONTRACT.md`, while signaling typing state
 * so bot `panel_action` never steals focus mid-sentence.
 *
 * @module components/uno2/PanelComposer
 */
import { QueryClientContext } from "@tanstack/react-query";
import { ArrowUpIcon, CheckIcon, FileTextIcon, GlobeIcon, ListChecksIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { botErrorText } from "../../uno2/botErrorText";
import { useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import type { BotActivePanelContext } from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";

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

export function PanelComposer(props: {
  readonly botId: string;
  readonly botName: string;
  readonly context: BotActivePanelContext | null;
  readonly placeholder?: string | undefined;
  readonly className?: string | undefined;
  /** Optional custom send handler (e.g. steering a waiting task question). */
  readonly onCustomSend?: ((text: string) => Promise<boolean>) | undefined;
  readonly onSent?: (() => void) | undefined;
}) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient && !props.onCustomSend) return null;
  return <PanelComposerInner {...props} hasQueryClient={Boolean(queryClient)} />;
}

function PanelComposerInner(props: {
  readonly botId: string;
  readonly botName: string;
  readonly context: BotActivePanelContext | null;
  readonly placeholder?: string | undefined;
  readonly className?: string | undefined;
  readonly onCustomSend?: ((text: string) => Promise<boolean>) | undefined;
  readonly onSent?: (() => void) | undefined;
  readonly hasQueryClient: boolean;
}) {
  const { botId, botName, context } = props;
  const mutations = props.hasQueryClient ? useBotMutations() : null;
  const setTypingInPanel = useBotWorkPanelStore((s) => s.setTypingInPanel);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [detachedKey, setDetachedKey] = useState<string | null>(null);
  const [sentFlash, setSentFlash] = useState(false);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const contextKey = context
    ? `${context.source}:${context.task_id ?? ""}:${context.doc_id ?? ""}:${context.url ?? ""}:${context.path ?? ""}`
    : null;
  const attached = context && contextKey !== detachedKey ? context : null;

  useEffect(() => {
    setTypingInPanel(botId, focused || text.trim().length > 0);
    return () => {
      setTypingInPanel(botId, false);
    };
  }, [botId, focused, setTypingInPanel, text]);

  useEffect(() => {
    if (!sentFlash) return;
    const timer = window.setTimeout(() => setSentFlash(false), 2400);
    return () => window.clearTimeout(timer);
  }, [sentFlash]);

  const submit = async () => {
    const clean = text.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      if (props.onCustomSend) {
        const ok = await props.onCustomSend(clean);
        if (ok) {
          setText("");
          setSentFlash(true);
          props.onSent?.();
        }
        return;
      }
      if (!mutations) return;
      await mutations.sendMessage.mutateAsync({
        botId,
        input: {
          text: clean,
          ...(attached ? { active_panel: attached } : {}),
        },
      });
      setText("");
      setSentFlash(true);
      props.onSent?.();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't send message",
        description: botErrorText(error),
      });
    } finally {
      setSending(false);
    }
  };

  const placeholder =
    props.placeholder ??
    (attached ? `Write to ${botName} about “${attached.title}”…` : `Message ${botName}…`);

  return (
    <div
      data-testid="panel-composer"
      className={cn(
        "shrink-0 border-t border-border/80 bg-background/95 px-3 py-2.5 backdrop-blur-xs",
        props.className,
      )}
    >
      {attached || sentFlash ? (
        <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2 px-0.5">
          {attached ? (
            <span
              data-testid="panel-composer-context"
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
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
          {sentFlash ? (
            <span
              data-testid="panel-composer-sent"
              className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
            >
              <CheckIcon className="size-3" />
              Sent to {botName}
            </span>
          ) : null}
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
          ref={textareaRef}
          rows={1}
          value={text}
          disabled={sending}
          placeholder={placeholder}
          aria-label={placeholder}
          data-testid="panel-composer-input"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            setText(event.target.value);
            const el = event.currentTarget;
            el.style.height = "auto";
            el.style.height = `${Math.min(120, el.scrollHeight)}px`;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          className="max-h-[120px] min-h-[26px] w-full flex-1 resize-none bg-transparent py-0.5 text-[13px] leading-5 text-foreground placeholder:text-muted-foreground/80 focus:outline-none"
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={sending || !text.trim()}
          data-testid="panel-composer-send"
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground disabled:opacity-60"
        >
          <ArrowUpIcon className="size-3.5" />
        </button>
      </form>
    </div>
  );
}
