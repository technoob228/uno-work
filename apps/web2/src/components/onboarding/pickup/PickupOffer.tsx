/**
 * "Let bots run your open chats": the line in the sidebar that opens the
 * pickup. When it stands there is in pickupOffer.ts.
 *
 * @module components/onboarding/pickup/PickupOffer
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";

import { readEnvironmentTellsChatTree as tellsChatTree } from "../../../environments/handToSupport";
import { cn } from "../../../lib/utils";
import type { SidebarThreadSummary } from "../../../types";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  offersPickup,
  putPickupOfferAway,
  readOfferAway,
  watchOfferAway,
} from "../../../uno2/onboarding/pickup/pickupOffer";

export function PickupOffer(props: {
  readonly chats: ReadonlyArray<SidebarThreadSummary>;
  readonly now: number;
  readonly onOpen: () => void;
  readonly rowClass: string;
  readonly buttonClass: string;
}) {
  const { chats, now } = props;
  const computers = useVisibleComputers();
  const away = useSyncExternalStore(watchOfferAway, readOfferAway, readOfferAway);
  const offered = useMemo(() => {
    const answering = new Set(
      computers.flatMap(({ environmentId, status }) =>
        environmentId && status === "online" ? [environmentId] : [],
      ),
    );
    const tellTree = new Set([...answering].filter((id) => tellsChatTree(id as EnvironmentId)));
    return offersPickup({ chats, answering, tellTree, away, now });
  }, [away, chats, computers, now]);
  if (!offered) return null;
  return (
    <div className="group/offer flex items-center">
      <button
        type="button"
        onClick={props.onOpen}
        data-testid="uno2-offer-pickup"
        className={cn(props.rowClass, "flex-1 text-muted-foreground hover:bg-sidebar-row-hover")}
      >
        <span className="min-w-0 flex-1 truncate">Let bots run your open chats</span>
      </button>
      <button
        type="button"
        onClick={() => putPickupOfferAway("no")}
        aria-label="Hide for a week"
        title="Hide for a week"
        data-testid="uno2-offer-pickup-close"
        className={cn(
          props.buttonClass,
          "opacity-0 group-focus-within/offer:opacity-100 group-hover/offer:opacity-100 pointer-coarse:opacity-100",
        )}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}
