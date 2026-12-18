/**
 * The right panel's Pin (Work 2.0): pins the tab on screen — a bot's doc, a
 * file of a computer, an app or a site — to the account's "Pinned" (sidebar,
 * Home, every device). Filled while pinned. Nothing for tabs that can't be
 * pinned (Tasks, Files, plugin panels) or in the classic app.
 *
 * @module components/preview/PreviewPinButton
 */
import { PinIcon } from "lucide-react";

import { usePinnableApps } from "../../blocks/catalog";
import { useWorkspacePins } from "../../blocks/useWorkspacePins";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import type { PreviewFile } from "./PreviewPaneContext";
import { pinTargetOfPreviewFile } from "./previewPinTarget";

function WorkspacePreviewPinButton(props: {
  readonly file: PreviewFile;
  readonly className?: string | undefined;
}) {
  const apps = usePinnableApps();
  const pins = useWorkspacePins();
  const target = pinTargetOfPreviewFile(props.file, apps);
  if (!target) return null;
  const pinned = pins.isPinned(target);
  return (
    <button
      type="button"
      onClick={() => pins.toggle(target)}
      aria-pressed={pinned}
      aria-label={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      data-testid="preview-pin-toggle"
      className={cn(
        "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded transition-colors",
        pinned
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
        props.className,
      )}
    >
      <PinIcon className={cn("size-3.5", pinned && "fill-current")} />
    </button>
  );
}

export function PreviewPinButton(props: {
  readonly file: PreviewFile;
  readonly className?: string;
}) {
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  return unoWorkV2 ? (
    <WorkspacePreviewPinButton file={props.file} className={props.className} />
  ) : null;
}
