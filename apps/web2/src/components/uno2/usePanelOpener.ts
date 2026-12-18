/**
 * Opens an Uno app or site in Uno Work's right panel — next to the bot, not in
 * a new browser tab. Safe outside the panel provider (isolated views, tests):
 * then it falls back to a new tab.
 *
 * @module components/uno2/usePanelOpener
 */
import { useCallback } from "react";

import { makeAppFile, useOptionalPreviewPane } from "../preview/PreviewPaneContext";

export type PanelOpener = (target: { readonly url: string; readonly name: string }) => void;

export function absoluteUrl(url: string): string {
  if (typeof window === "undefined") return url;
  try {
    return new URL(url, window.location.origin).toString();
  } catch {
    return url;
  }
}

export function openExternal(url: string): void {
  if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
}

export function usePanelOpener(): PanelOpener {
  const pane = useOptionalPreviewPane();
  return useCallback(
    (target) => {
      const url = absoluteUrl(target.url);
      if (!pane) {
        openExternal(url);
        return;
      }
      pane.openFile(makeAppFile({ url, name: target.name }));
    },
    [pane],
  );
}
