/**
 * Beside Tasks in a bot's panel, once the bot has spoken with anybody else. No
 * count: nothing there waits for the person.
 *
 * @module components/uno2/talks/TalksTabButton
 */
import { MessagesSquareIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { useBotTalks } from "./useBotTalks";

export function TalksTabButton(props: {
  readonly botId: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const talks = useBotTalks(props.botId, props.active);
  if (!props.active && !talks.data?.talks.length) return null;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.active}
      title="What others ask the bot, and what it answers"
      onClick={props.onPress}
      data-testid="panel-talks-tab"
      // ui-primitives-ok: a tab of the panel's own strip
      className={cn(
        "ms-0.5 inline-flex h-6 shrink-0 cursor-default items-center gap-1.5 rounded-md px-2 text-xs outline-none select-none focus-visible:ring-1 focus-visible:ring-ring",
        props.active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/50",
      )}
    >
      <MessagesSquareIcon className="size-3.5" />
      Talks
    </button>
  );
}
