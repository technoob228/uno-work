/**
 * Inline reversibility controls for a chat handed over to a 2.0 Fluid Bot
 * (`handler.kind === "bot"`).
 *
 * - Always offers one-click **«Вернуть себе»** (`thread.handler.set` with `handler: null`).
 * - When `handler.pausedByHuman === true` (the person wrote in the chat so the bot
 *   stepped aside), also offers **«Вернуть боту»** (`thread.handler.set` with
 *   `pausedByHuman: false`).
 *
 * Zero colored side stripes; uses full-perimeter borders and calm pills.
 *
 * @module components/chat/BotHandlerHeaderControls
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { BotIcon, CornerUpLeftIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import {
  type BotThreadHandler,
  setThreadBotHandler,
} from "../../agentsAccess";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

export interface BotHandlerHeaderControlsProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly handler: BotThreadHandler;
  /** Compact variant for narrow headers; full pill for composer context line. */
  readonly compact?: boolean | undefined;
  /** Injectable handler updater for unit tests. */
  readonly onSetBotHandler?: typeof setThreadBotHandler | undefined;
}

export function BotHandlerHeaderControls(props: BotHandlerHeaderControlsProps) {
  const { environmentId, threadId, handler, compact = false } = props;
  const setBotHandler = props.onSetBotHandler ?? setThreadBotHandler;
  const [busy, setBusy] = useState(false);

  const botLabel = handler.label?.trim() || handler.title?.trim() || "бот";
  const paused = handler.pausedByHuman === true;

  const handleTakeBack = () => {
    if (busy) return;
    setBusy(true);
    void setBotHandler({
      environmentId,
      threadId,
      handler: null,
    }).finally(() => {
      setBusy(false);
    });
  };

  const handleResumeBot = () => {
    if (busy) return;
    setBusy(true);
    void setBotHandler({
      environmentId,
      threadId,
      handler: {
        ...handler,
        pausedByHuman: false,
        pausedAt: null,
      },
    }).finally(() => {
      setBusy(false);
    });
  };

  return (
    <div
      data-testid="chat-bot-handler-bar"
      className={cn(
        "inline-flex max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
        paused
          ? "border-warning/40 bg-warning/10 text-foreground"
          : "border-border bg-muted/50 text-foreground",
      )}
    >
      <BotIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
      <span className="min-w-0 truncate">
        {paused ? `На паузе · ${botLabel}` : compact ? botLabel : `Ведёт ${botLabel}`}
      </span>
      {paused ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={handleResumeBot}
          data-testid="chat-bot-handler-resume"
          className="h-5 gap-1 rounded-full px-2 text-2xs"
        >
          <PlayIcon aria-hidden className="size-2.5" />
          Вернуть боту
        </Button>
      ) : null}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={handleTakeBack}
        data-testid="chat-bot-handler-take-back"
        className="h-5 gap-1 rounded-full px-2 text-2xs"
      >
        <CornerUpLeftIcon aria-hidden className="size-2.5" />
        Вернуть себе
      </Button>
    </div>
  );
}
