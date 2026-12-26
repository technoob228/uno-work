/**
 * "Let bots run your open chats": the line in the sidebar that opens the
 * pickup. When it stands there is in pickupOffer.ts.
 *
 * @module components/onboarding/pickup/PickupOffer
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueries } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";

import { environmentFetchJson } from "../../../environments/http/target";
import { readEnvironmentTellsChatTree as tellsChatTree } from "../../../environments/handToSupport";
import { cn } from "../../../lib/utils";
import type { SidebarThreadSummary } from "../../../types";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  type ChatRhythms,
  offersPickup,
  putPickupOfferAway,
  readOfferAway,
  watchOfferAway,
} from "../../../uno2/onboarding/pickup/pickupOffer";

/** Its answer changes over hours. */
const RHYTHM_MS = 15 * 60_000;

const readRhythms = async (environmentId: EnvironmentId): Promise<ChatRhythms> => {
  const said = await environmentFetchJson<{
    readonly passes?: readonly string[];
    readonly barely?: readonly string[];
  }>({ environmentId, pathname: "/api/manager/onboarding/rhythm" });
  return { passes: new Set(said.passes), barely: new Set(said.barely) };
};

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
  const answering = useMemo(
    () =>
      new Set(
        computers.flatMap(({ environmentId, status }) =>
          environmentId && status === "online" ? [environmentId] : [],
        ),
      ),
    [computers],
  );
  const telling = [...answering]
    .filter((id) => tellsChatTree(id as EnvironmentId))
    .toSorted();
  // While the line rests nobody is asked for it.
  const rests = away !== null && now < away.until;
  const rhythms = useQueries({
    queries: telling.map((id) => ({
      queryKey: ["uno2", "chat-rhythms", id],
      queryFn: () => readRhythms(id as EnvironmentId),
      enabled: !rests,
      staleTime: RHYTHM_MS,
      refetchInterval: RHYTHM_MS,
      retry: 1,
    })),
    combine: (answers) => answers.map((answer) => answer.data),
  });
  const offered = offersPickup({
    chats,
    answering,
    tellTree: new Set(telling),
    rhythms: new Map(
      telling.flatMap((id, index) => {
        const said = rhythms[index];
        return said ? [[id, said] as const] : [];
      }),
    ),
    away,
    now,
  });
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
