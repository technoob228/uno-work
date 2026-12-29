/**
 * Over a question the bot puts to the person because of somebody else: who it is and where.
 *
 * @module components/uno2/talks/OriginLink
 */
import { ChevronRightIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { useBotTasks } from "../../../uno2/useUno2Data";
import { useOptionalPreviewPaneActions } from "../../preview/PreviewPaneContext";
import { PlaceIcon } from "./PlaceIcon";
import { talkInPlace } from "./talks.logic";

export function OriginLink(props: {
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly taskIds?: readonly string[] | undefined;
}) {
  const ids = props.taskIds?.length ? props.taskIds : props.taskId ? [props.taskId] : [];
  return ids.length > 0 ? <Link botId={props.botId} taskIds={ids} /> : null;
}

function Link({ botId, taskIds }: { readonly botId: string; readonly taskIds: readonly string[] }) {
  const tasks = useBotTasks(botId).data;
  const origin = taskIds
    .map((taskId) => tasks?.find(({ id }) => id === taskId)?.origin)
    .find((item) => item !== undefined);
  const panel = useOptionalPreviewPaneActions();
  if (!origin || !panel) return null;
  return (
    <button
      type="button"
      data-testid="message-origin"
      onClick={() => {
        useBotReviewPanelStore
          .getState()
          .showTalks({ botId, talkId: origin.talk_id, seq: origin.seq });
        panel.setOpen(true);
      }}
      // ui-primitives-ok: a caption that opens the talk
      className="mb-1 inline-flex max-w-full cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <PlaceIcon place={origin.place} talkId={origin.talk_id} className="size-3 shrink-0" />
      <span className="truncate">
        {origin.who} {talkInPlace(origin.place, origin.talk_id)}
      </span>
      <ChevronRightIcon className="size-3 shrink-0" />
    </button>
  );
}
