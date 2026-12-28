/**
 * Over a question the bot puts to the person because of somebody else: who it is.
 *
 * @module components/uno2/talks/OriginLink
 */
import { ChevronRightIcon, SendIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { useBotTasks } from "../../../uno2/useUno2Data";
import { useOptionalPreviewPaneActions } from "../../preview/PreviewPaneContext";

export function OriginLink(props: {
  readonly botId: string;
  readonly taskId: string | undefined;
}) {
  return props.taskId ? <Link botId={props.botId} taskId={props.taskId} /> : null;
}

function Link({ botId, taskId }: { readonly botId: string; readonly taskId: string }) {
  const origin = useBotTasks(botId).data?.find(({ id }) => id === taskId)?.origin;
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
      <SendIcon className="size-3 shrink-0" />
      <span className="truncate">{origin.who} in Telegram</span>
      <ChevronRightIcon className="size-3 shrink-0" />
    </button>
  );
}
