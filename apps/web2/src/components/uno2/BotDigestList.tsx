/**
 * The summary a bot keeps up to date in one message while the person is away
 * (`digest`): a line per task, what came of it and how. A click opens the task
 * in the right panel. The rows change in place, in the order the bot gave.
 *
 * @module components/uno2/BotDigestList
 */
import { CheckIcon, CircleAlertIcon, CircleDashedIcon, CircleHelpIcon } from "lucide-react";

import type { DigestItem, DigestState } from "../../uno2/botTaskSignals";

const MARK: Readonly<
  Record<
    DigestState,
    { readonly label: string; readonly icon: typeof CheckIcon; readonly tone: string }
  >
> = {
  needs_you: { label: "Needs you", icon: CircleHelpIcon, tone: "text-warning" },
  done: { label: "Done", icon: CheckIcon, tone: "text-success" },
  failed: { label: "Didn't finish", icon: CircleAlertIcon, tone: "text-destructive" },
  working: { label: "Working", icon: CircleDashedIcon, tone: "text-muted-foreground" },
};

export function BotDigestList(props: {
  readonly items: readonly DigestItem[];
  /** Which of these tasks the panel can open: the rest are only read. */
  readonly canOpen: (taskId: string) => boolean;
  readonly onOpen: (taskId: string) => void;
}) {
  return (
    <ul className="-mx-2 mt-3 flex flex-col first:mt-0" data-testid="bot-digest">
      {props.items.map((item) => {
        const mark = item.state ? MARK[item.state] : null;
        const Icon = mark?.icon;
        const words = (
          <>
            <span className="grid size-5 shrink-0 place-items-center" title={mark?.label}>
              {Icon ? <Icon aria-hidden className={`size-4 ${mark.tone}`} /> : null}
              {mark ? <span className="sr-only">{mark.label}: </span> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.9375rem] leading-snug font-medium text-foreground">
                {item.title}
              </span>
              {item.line ? (
                <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">
                  {item.line}
                </span>
              ) : null}
            </span>
          </>
        );
        return (
          <li key={item.taskId} data-state={item.state ?? undefined}>
            {props.canOpen(item.taskId) ? (
              <button
                type="button"
                onClick={() => props.onOpen(item.taskId)}
                data-testid={`bot-digest-${item.taskId}`}
                // ui-primitives-ok: a line of a list that opens its task
                className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
              >
                {words}
              </button>
            ) : (
              <div className="flex items-start gap-2.5 px-2 py-1.5">{words}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
