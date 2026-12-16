/**
 * The pin in a Home widget's title:
 * - In Work 2.0: adds/removes a link to this widget in the sidebar's real
 *   "Pinned" block (`ui.pinned_items` via `useWorkspacePins`); clicking the
 *   pinned item opens the widget in place.
 * - In Work v1: pins to the v1 sidebar icon row (`usePins`).
 */
import type { EnvironmentId, UnoMachineApp } from "@t3tools/contracts";
import { PinIcon, PinOffIcon } from "lucide-react";

import { useWorkspacePins } from "../../../blocks/useWorkspacePins";
import { useFeatureFlag } from "../../../hooks/useFeatureFlags";
import { widgetPinTarget } from "../../../navigation/pins";
import { usePins } from "../../../navigation/usePins";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { useAppWidgetPinTarget } from "./HomeAppWidget";
import { HOME_WIDGETS } from "./HomeWidgets";
import type { PinnableHomeWidgetId } from "./homeModel";

function PinToggle(props: { pinned: boolean; title: string; onToggle: () => void }) {
  const label = props.pinned ? "Unpin from Pinned" : "Pin to Pinned";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`${label}: ${props.title}`}
            aria-pressed={props.pinned}
            data-testid="home-widget-pin"
            onClick={props.onToggle}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/widget:opacity-100 aria-pressed:opacity-100 max-md:opacity-100"
          />
        }
      >
        {props.pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function HomeWidgetPin({ id }: { id: PinnableHomeWidgetId }) {
  const v2 = useFeatureFlag("unoWorkV2");
  const legacyPins = usePins();
  const workspacePins = useWorkspacePins();
  const title = HOME_WIDGETS[id].title;
  const target = widgetPinTarget(id);

  if (v2) {
    const pinOp = { kind: "app" as const, app_id: target, label: title };
    return (
      <PinToggle
        title={title}
        pinned={workspacePins.isPinned(pinOp)}
        onToggle={() => workspacePins.toggle(pinOp)}
      />
    );
  }

  return (
    <PinToggle
      title={title}
      pinned={legacyPins.isPinned("app", target)}
      onToggle={() => legacyPins.toggle({ kind: "app", title, target, icon: null })}
    />
  );
}

export function HomeAppWidgetPin({
  app,
  environmentId,
}: {
  app: UnoMachineApp;
  environmentId: EnvironmentId | null;
}) {
  const v2 = useFeatureFlag("unoWorkV2");
  const legacyPins = usePins();
  const workspacePins = useWorkspacePins();
  const target = useAppWidgetPinTarget(app, environmentId);
  if (target === null) return null;

  if (v2) {
    const pinOp = {
      kind: "app" as const,
      app_id: app.id,
      ...(environmentId ? { env_id: environmentId } : {}),
      url: target,
      label: app.name,
    };
    return (
      <PinToggle
        title={app.name}
        pinned={workspacePins.isPinned(pinOp)}
        onToggle={() => workspacePins.toggle(pinOp)}
      />
    );
  }

  return (
    <PinToggle
      title={app.name}
      pinned={legacyPins.isPinned("app", target)}
      onToggle={() => legacyPins.toggle({ kind: "app", title: app.name, target, icon: app.icon })}
    />
  );
}
