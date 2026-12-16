/**
 * A pin's monochrome type icon: a file or a bot's doc, a folder, a site, an app,
 * or a pinned built-in Home widget (AI plan limits, Cloud, Sites, Uno AI).
 *
 * @module blocks/PinnedItemIcon
 */
import {
  CloudIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  LayoutGridIcon,
  WalletIcon,
} from "lucide-react";

import { pinnedWidgetId } from "../navigation/pins";
import type { PinnedItemKind } from "../uno2/types";

const ICONS = {
  file: FileTextIcon,
  doc: FileTextIcon,
  folder: FolderIcon,
  site: GlobeIcon,
  app: LayoutGridIcon,
} as const satisfies Record<PinnedItemKind, unknown>;

const WIDGET_ICONS = {
  "plan-limits": GaugeIcon,
  cloud: CloudIcon,
  sites: GlobeIcon,
  "ai-spend": WalletIcon,
} as const;

export function PinnedItemIcon(props: {
  readonly kind: PinnedItemKind;
  readonly appId?: string | undefined;
  readonly className?: string;
}) {
  const widgetId =
    props.kind === "app" && props.appId
      ? pinnedWidgetId({ kind: "app", target: props.appId })
      : null;
  const Icon =
    (widgetId && widgetId in WIDGET_ICONS
      ? WIDGET_ICONS[widgetId as keyof typeof WIDGET_ICONS]
      : null) ??
    ICONS[props.kind] ??
    FileTextIcon;
  return <Icon aria-hidden className={props.className} data-pin-kind={props.kind} />;
}
