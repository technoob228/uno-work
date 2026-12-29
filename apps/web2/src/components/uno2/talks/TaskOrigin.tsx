/**
 * Whose message a task began with, when it wasn't the person's own.
 *
 * @module components/uno2/talks/TaskOrigin
 */
import { ChevronRightIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import type { BotTaskOrigin } from "../../../uno2/types";
import { PlaceIcon } from "./PlaceIcon";
import { talkInPlace, talkTime, talkTitleWithPlace } from "./talks.logic";

/** In the row of a task. */
export function OriginWords({ origin }: { readonly origin: BotTaskOrigin | undefined }) {
  if (!origin) return null;
  return (
    <span
      className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
      data-testid="task-origin"
    >
      <PlaceIcon place={origin.place} talkId={origin.talk_id} className="size-3 shrink-0" />
      <span className="truncate">
        {origin.who} {talkInPlace(origin.place, origin.talk_id)}
      </span>
    </span>
  );
}

/** On the task's card: the very words. `here`: the talk opens in this panel. */
export function OriginCard(props: {
  readonly botId: string;
  readonly origin: BotTaskOrigin | undefined;
  readonly here: boolean;
}) {
  const { botId, origin, here } = props;
  if (!origin) return null;
  const body = (
    <>
      <span className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground">{origin.who}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{talkTime(origin.at)}</span>
      </span>
      <span className="mt-0.5 line-clamp-6 text-[0.8125rem] leading-snug break-words whitespace-pre-line text-foreground">
        {origin.text}
      </span>
      <span className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
        <PlaceIcon place={origin.place} talkId={origin.talk_id} className="size-3 shrink-0" />
        <span className="min-w-0 truncate">
          {talkTitleWithPlace(origin.title, origin.place, origin.talk_id)}
        </span>
        {here ? <ChevronRightIcon className="size-3 shrink-0" /> : null}
      </span>
    </>
  );
  const box = "block w-full rounded-lg border border-border/70 px-3 py-2.5 text-left";
  return (
    <section data-testid="task-source">
      <h4 className="mb-1.5 text-xs font-medium text-muted-foreground">Started by a message</h4>
      {here ? (
        <button
          type="button"
          onClick={() =>
            useBotReviewPanelStore
              .getState()
              .showTalks({ botId, talkId: origin.talk_id, seq: origin.seq })
          }
          // ui-primitives-ok: a quotation that opens where it was said
          className={`${box} cursor-pointer transition-colors hover:bg-muted/35`}
        >
          {body}
        </button>
      ) : (
        <div className={box}>{body}</div>
      )}
    </section>
  );
}
