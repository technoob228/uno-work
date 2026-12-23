/**
 * "Update available" at the bottom of the 2.0 sidebar: a new Uno Work for the
 * computer in use, one click, on every screen. Agents at work finish first;
 * the page comes back by itself where it was, with everything typed kept.
 * (The desktop app's own update is the pill next to it, `SidebarUpdatePill`.)
 */
import { CircleCheckIcon, DownloadIcon, HourglassIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { usePrimaryEnvironmentDescriptor } from "../../environments/primary";
import { cn } from "../../lib/utils";
import { SELF_UPDATE_COPY as COPY } from "../../selfUpdate/selfUpdate";
import { useSelfUpdate } from "../../selfUpdate/SelfUpdateNotice";
import { useStore } from "../../store";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

function Pill(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly hint: string;
  readonly calm?: boolean;
  readonly onPress?: (() => void) | undefined;
  readonly disabled?: boolean;
  readonly close?: { readonly label: string; readonly onPress: () => void } | undefined;
}) {
  return (
    <div
      data-testid="computer-update-pill"
      role="status"
      className={cn(
        "flex h-7 w-full items-center rounded-lg text-xs",
        props.calm ? "bg-muted text-foreground" : "bg-primary/15 text-primary",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="xs"
              variant="ghost"
              className="h-full min-w-0 flex-1 justify-start gap-2 px-2.5 font-medium text-inherit hover:bg-transparent"
              disabled={props.disabled || !props.onPress}
              onClick={props.onPress}
              data-testid="computer-update-action"
            >
              {props.icon}
              <span className="truncate">{props.label}</span>
            </Button>
          }
        />
        <TooltipPopup side="top" className="w-60">
          {props.hint}
        </TooltipPopup>
      </Tooltip>
      {props.close ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={props.close.label}
          className="me-0.5 text-inherit opacity-70 hover:bg-transparent hover:opacity-100"
          onClick={props.close.onPress}
        >
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}

export function SidebarComputerUpdatePill() {
  const primary = usePrimaryEnvironmentDescriptor();
  const active = useStore((state) => state.activeEnvironmentId);
  const update = useSelfUpdate(active ?? primary?.environmentId ?? null, {
    offerInCloudBotMode: true,
  });
  const { view } = update;
  if (!view || update.dismissed) return null;
  const later = { label: "Later", onPress: update.dismiss };
  switch (view.kind) {
    case "available":
      // Only the owner can press it; for anyone else it would be a dead button.
      if (!view.canUpdate) return null;
      return (
        <Pill
          icon={<DownloadIcon />}
          label={update.startError ? "Didn't start. Try again" : "Update available"}
          hint={update.startError ?? COPY.pillHint(view.version, view.agents)}
          disabled={update.starting}
          onPress={update.start}
          close={later}
        />
      );
    case "waiting":
      return (
        <Pill
          icon={<HourglassIcon />}
          label="Updates after the agents"
          hint={COPY.waitingTitle(view.version)}
          calm
          onPress={view.canUpdate ? update.updateNow : undefined}
          disabled={update.starting}
          close={
            view.canUpdate ? { label: COPY.cancelWaiting, onPress: update.cancelWaiting } : undefined
          }
        />
      );
    case "updating":
      return (
        <Pill
          icon={<Spinner />}
          label="Updating…"
          hint={COPY.updatingBody(view.step)}
          calm
        />
      );
    case "done":
      return (
        <Pill
          icon={<CircleCheckIcon />}
          label={view.needsReload ? "Updated. Reload" : "Updated"}
          hint={COPY.doneTitle(view.version)}
          calm
          onPress={view.needsReload ? update.reload : undefined}
          close={{ label: "Hide", onPress: update.dismiss }}
        />
      );
    case "failed":
      return (
        <Pill
          icon={<TriangleAlertIcon />}
          label={view.canRetry ? "Not updated. Try again" : "Not updated"}
          hint={view.message}
          calm
          onPress={view.canRetry ? update.start : undefined}
          disabled={update.starting}
          close={later}
        />
      );
    case "protocol_incompatible":
      return null;
  }
}
