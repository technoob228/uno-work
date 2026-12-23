/** What was attached here and didn't stay: after a reload, or out of memory (`chatBoxFiles`). */
import { XIcon } from "lucide-react";

import { Button } from "../ui/button";

const SHOWN = 3;

export function goneFilesText(names: ReadonlyArray<string>): string {
  const rest = names.length - SHOWN;
  const listed =
    rest > 0
      ? `${names.slice(0, SHOWN).join(", ")} and ${rest} more`
      : [names.slice(0, -1).join(", "), names[names.length - 1]].filter(Boolean).join(" and ");
  return names.length === 1
    ? `${listed} is no longer attached. Attach it again to send it.`
    : `${listed} are no longer attached. Attach them again to send them.`;
}

export function GoneFilesNote({
  names,
  onDismiss,
}: {
  readonly names: ReadonlyArray<string>;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      className="mb-3 flex items-start gap-2 rounded-md border border-border/80 bg-muted/40 py-1.5 pr-1.5 pl-3 text-xs leading-snug text-muted-foreground"
      data-testid="composer-gone-files"
    >
      <span className="min-w-0 flex-1 py-1 break-words">{goneFilesText(names)}</span>
      <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label="Dismiss">
        <XIcon />
      </Button>
    </div>
  );
}
