/**
 * Small channel icon for Telegram, DOINC, calls, Slack, and other places.
 *
 * @module components/uno2/talks/PlaceIcon
 */
import { HashIcon, MessageSquareIcon, SendIcon, VideoIcon } from "lucide-react";

import { talkPlaceKind } from "./talks.logic";

export function PlaceIcon(props: {
  readonly place?: string | null | undefined;
  readonly talkId?: string | null | undefined;
  readonly className?: string | undefined;
}) {
  const kind = talkPlaceKind(props.place, props.talkId);
  if (kind === "telegram") return <SendIcon className={props.className} />;
  if (kind === "call") return <VideoIcon className={props.className} />;
  if (kind === "slack") return <HashIcon className={props.className} />;
  return <MessageSquareIcon className={props.className} />;
}
