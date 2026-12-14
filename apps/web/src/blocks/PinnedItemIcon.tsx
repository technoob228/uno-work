/**
 * A pin's monochrome type icon: a file or a bot's doc, a folder, a site, an app.
 *
 * @module blocks/PinnedItemIcon
 */
import { FileTextIcon, FolderIcon, GlobeIcon, LayoutGridIcon } from "lucide-react";

import type { PinnedItemKind } from "../uno2/types";

const ICONS = {
  file: FileTextIcon,
  doc: FileTextIcon,
  folder: FolderIcon,
  site: GlobeIcon,
  app: LayoutGridIcon,
} as const satisfies Record<PinnedItemKind, unknown>;

export function PinnedItemIcon(props: {
  readonly kind: PinnedItemKind;
  readonly className?: string;
}) {
  const Icon = ICONS[props.kind] ?? FileTextIcon;
  return <Icon aria-hidden className={props.className} data-pin-kind={props.kind} />;
}
