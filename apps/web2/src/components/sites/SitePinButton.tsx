/**
 * Pin / Unpin a published site in the account's "Pinned" (Work 2.0 only:
 * the classic app has no account pins for sites).
 */
import { PinIcon } from "lucide-react";

import { useWorkspacePins } from "../../blocks/useWorkspacePins";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import type { SiteRow } from "./sitesModel";

function WorkspaceSitePinButton(props: { readonly row: SiteRow }) {
  const { row } = props;
  const pins = useWorkspacePins();
  const pinned = pins.isPinned({ kind: "site", url: row.url });
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${row.host}` : `Pin ${row.host}`}
      title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      data-testid="site-pin"
      className={cn(pinned && "bg-accent text-foreground")}
      onClick={() =>
        pins.toggle({ kind: "site", url: row.url, label: row.host, subtitle: "Your site on Uno" })
      }
    >
      <PinIcon className={cn(pinned && "fill-current")} />
    </Button>
  );
}

export function SitePinButton(props: { readonly row: SiteRow }) {
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  return unoWorkV2 ? <WorkspaceSitePinButton row={props.row} /> : null;
}
