/**
 * Small pieces Settings → Network shares between the list, the exit's panel
 * and Who uses what: the exit's icon (a flag for a Uno address), the
 * Clean / Datacenter / Working / Not checked badge and the status words with their tone
 * (colour on the text only — never a stripe).
 *
 * @module components/uno2/networkExitParts
 */
import { Building2Icon, CableIcon, CloudIcon, WaypointsIcon } from "lucide-react";

import { flagOf } from "../../lib/networkApi";
import { cn } from "../../lib/utils";
import {
  addressBadgeWords,
  exitStatusWords,
  type NetworkExitView,
} from "../../uno2/networkExits.logic";

export function ExitIcon(props: { readonly exit: NetworkExitView }) {
  const { exit } = props;
  const flag = exit.kind === "uno_clean" ? flagOf(exit.country) : "";
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4"
    >
      {exit.kind === "uno_clean" ? (
        <span className="text-base leading-none">{flag || "🌐"}</span>
      ) : exit.kind === "uno_datacenter" ? (
        <Building2Icon />
      ) : exit.kind === "own_tunnel" ? (
        // A tunnel, not a lock: a lock read as "locked" when the config was down (QA 14.12).
        <CableIcon />
      ) : exit.kind === "own_proxy" ? (
        <WaypointsIcon />
      ) : (
        <CloudIcon />
      )}
    </span>
  );
}

export function AddressBadge(props: { readonly exit: NetworkExitView }) {
  const type = props.exit.addressType;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        type === "clean"
          ? "bg-success/10 text-success-foreground"
          : "bg-muted text-muted-foreground",
      )}
      data-testid="network-exit-badge"
    >
      {addressBadgeWords(props.exit)}
    </span>
  );
}

export function statusTone(exit: NetworkExitView): string {
  return exit.state === "down"
    ? "text-destructive-foreground"
    : exit.state === "setting_up"
      ? "text-warning-foreground"
      : "text-muted-foreground";
}

export function ExitStatus(props: { readonly exit: NetworkExitView; readonly className?: string }) {
  // Rendered even when empty: the list's columns stay aligned. Down: a dot and words.
  return (
    <span className={cn(statusTone(props.exit), props.className)}>
      {props.exit.state === "down" ? (
        <span
          aria-hidden
          className="mr-1.5 inline-block size-1.5 rounded-full bg-current align-middle"
        />
      ) : null}
      {exitStatusWords(props.exit)}
    </span>
  );
}
