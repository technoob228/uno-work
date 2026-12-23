/**
 * The one line about a bot's tasks under its message box. It never opens
 * anything over the conversation: a click shows the tasks in the right panel.
 *
 * @module components/uno2/BotTaskLine
 */
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { TaskAppGroup } from "../../uno2/taskApp.logic";
import {
  describeTaskLine,
  freshFailures,
  readSeenFailures,
  rememberSeenFailures,
} from "../../uno2/taskLine.logic";
import { StatusDot } from "./uno2Layout";

export function BotTaskLine(props: {
  readonly botId: string;
  /** The bot's tasks in Now: the same rows its list shows. */
  readonly now: readonly TaskAppGroup[];
  readonly onOpen: () => void;
}) {
  const { botId, now } = props;
  const [seen, setSeen] = useState(() => ({ botId, ids: readSeenFailures(botId) }));
  const seenIds = seen.botId === botId ? seen.ids : readSeenFailures(botId);
  const failures = freshFailures(now, seenIds, Date.now());
  const line = describeTaskLine(now, failures);
  if (!line) return null;
  const attention = line.tone === "attention";
  return (
    <button
      type="button"
      onClick={() => {
        if (failures.length > 0) {
          const ids = failures.map(({ task }) => task.id);
          setSeen({ botId, ids: rememberSeenFailures(botId, seenIds, ids) });
        }
        props.onOpen();
      }}
      title="Show in the panel"
      data-testid="bot-task-line"
      data-tone={line.tone}
      // ui-primitives-ok: a line of text that opens the panel
      className={cn(
        "flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs transition-colors hover:text-foreground",
        attention ? "font-medium text-foreground" : "text-muted-foreground",
      )}
    >
      {attention ? <StatusDot tone="attention" /> : null}
      <span className="min-w-0 truncate">{line.text}</span>
      <ChevronRightIcon className="size-3.5 shrink-0" />
    </button>
  );
}
