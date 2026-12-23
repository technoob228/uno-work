/**
 * Files waiting in a box that writes to a bot: a picture as a thumbnail (the
 * same one as in a chat's box), the rest by name.
 *
 * @module components/uno2/BotAttachmentChips
 */
import { FileTextIcon, XIcon } from "lucide-react";

import type { BotAttachment } from "./useBotAttachments";

export function BotAttachmentChips(props: {
  readonly items: readonly BotAttachment[];
  readonly onRemove: (id: string) => void;
}) {
  return props.items.map((item) =>
    item.previewUrl ? (
      <span
        key={item.id}
        className="relative size-14 overflow-hidden rounded-lg border bg-muted"
        title={item.name}
        data-testid="bot-composer-image"
      >
        <img src={item.previewUrl} alt={item.name} className="size-full object-cover object-top" />
        <button
          type="button"
          onClick={() => props.onRemove(item.id)}
          aria-label={`Remove ${item.name}`}
          className="absolute top-0.5 right-0.5 flex size-4 cursor-pointer items-center justify-center rounded-full bg-background/85 text-foreground hover:bg-background"
        >
          <XIcon className="size-3" />
        </button>
      </span>
    ) : (
      <span
        key={item.id}
        data-testid="bot-composer-image"
        className="inline-flex h-7 max-w-64 items-center gap-1.5 rounded-lg border border-border bg-background ps-2 pe-1 text-xs text-foreground"
      >
        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{item.name}</span>
        <button
          type="button"
          aria-label={`Remove ${item.name}`}
          onClick={() => props.onRemove(item.id)}
          className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      </span>
    ),
  );
}
