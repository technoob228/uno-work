/**
 * One quiet line under a bot's message box when the Quick Bar draws an image,
 * diagram, or HTML canvas while the user is talking: a click opens it in the
 * right panel. Drawing never pushes the conversation, and the
 * line is gone while that same visual is open in the panel.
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

  if (!visual || !pane) return null;

  const expectedTabId = `summon-visual:${visual.id}`;
  if (props.panelOpen && props.activeTabId === expectedTabId) {
    return null;
  }

  const openInPanel = () => {
    const scopeId = botPanelThreadId(props.botId);
    pane.openFileForTarget(
      { projectKey: scopeId, threadId: scopeId },
      "chat",
      summonVisualToPreviewFile(visual),
      "agent",
    );
  };

  return (
    <span className="flex min-w-0 items-center gap-1" data-testid="summon-live-visual-strip">
      <TextAction
        onClick={openInPanel}
        className="min-w-0"
        data-testid="summon-live-visual-open-panel"
      >
        <SparklesIcon className="size-3 shrink-0" />
        <span className="truncate">{visual.title}</span>
        <ArrowUpRightIcon className="size-3 shrink-0" />
      </TextAction>
      <TextAction
        onClick={() => dismissSummonVisual(props.botId, visual.id)}
        aria-label="Dismiss visual"
        data-testid="summon-live-visual-dismiss"
      >
        <XIcon className="size-3" />
      </TextAction>
    </span>
  );
}
