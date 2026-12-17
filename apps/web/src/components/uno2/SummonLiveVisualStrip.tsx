/**
 * Compact live visual card rendered in a Fluid Bot's conversation when the
 * Quick Bar draws an image, diagram, or HTML canvas while the user is talking.
 * Automatically stays out of the way when the exact same visual is already
 * open in the right PreviewPane, and offers 1-click "Open in panel" + dismiss.
 *
 * @module components/uno2/SummonLiveVisualStrip
 */
import { ArrowUpRightIcon, SparklesIcon, XIcon } from "lucide-react";

import { useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import {
  dismissSummonVisual,
  summonVisualToPreviewFile,
  useLatestSummonVisual,
} from "./summonVisualStore";
import { TextAction } from "./uno2Layout";
import { botPanelThreadId } from "./useBotWorkspacePanel";

export function SummonLiveVisualStrip(props: {
  readonly botId: string;
  readonly activeTabId: string | null;
  readonly panelOpen: boolean;
}) {
  const visual = useLatestSummonVisual(props.botId);
  const pane = useOptionalPreviewPane();

  if (!visual) return null;

  const expectedTabId = `summon-visual:${visual.id}`;
  if (props.panelOpen && props.activeTabId === expectedTabId) {
    return null;
  }

  const openInPanel = () => {
    if (!pane) return;
    const scopeId = botPanelThreadId(props.botId);
    pane.openFileForTarget(
      { projectKey: scopeId, threadId: scopeId },
      "chat",
      summonVisualToPreviewFile(visual),
      "agent",
    );
  };

  return (
    <div
      className="mb-2 overflow-hidden rounded-xl border border-border/80 bg-card/90 shadow-sm"
      data-testid="summon-live-visual-strip"
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-xs">
        <SparklesIcon className="size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{visual.title}</span>
        {pane ? (
          <TextAction onClick={openInPanel} data-testid="summon-live-visual-open-panel">
            <ArrowUpRightIcon className="size-3" />
            Open in panel
          </TextAction>
        ) : null}
        <TextAction
          onClick={() => dismissSummonVisual(props.botId, visual.id)}
          aria-label="Dismiss visual"
          data-testid="summon-live-visual-dismiss"
        >
          <XIcon className="size-3" />
        </TextAction>
      </div>
      {visual.kind === "image" && visual.imageUrl ? (
        <div className="flex max-h-56 items-center justify-center bg-muted/30 p-2">
          <img
            src={visual.imageUrl}
            alt={visual.title}
            className="max-h-52 w-auto rounded-lg object-contain"
          />
        </div>
      ) : visual.html ? (
        <iframe
          title={visual.title}
          sandbox=""
          srcDoc={visual.html}
          className="h-44 w-full border-0 bg-background"
        />
      ) : null}
    </div>
  );
}
