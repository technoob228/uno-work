/**
 * What the person has open on the right, as the bot should know it with the
 * next message (`active_panel`, BOT_WORKSPACE_CANVAS_SPEC §2.3): a bot doc,
 * a file of a computer, an app or a web page. Text goes along capped at 6000
 * characters; launchers, task lists and Files tabs say nothing.
 *
 * @module components/uno2/botPanelContext
 */
import type { PreviewFile } from "../preview/PreviewPaneContext";
import type { BotActivePanelContext } from "../../uno2/types";

export const ACTIVE_PANEL_EXCERPT_LIMIT = 6000;

export function capPanelExcerpt(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  return text.length > ACTIVE_PANEL_EXCERPT_LIMIT
    ? text.slice(0, ACTIVE_PANEL_EXCERPT_LIMIT)
    : text;
}

const TEXT_KINDS: ReadonlySet<PreviewFile["kind"]> = new Set([
  "md",
  "mermaid",
  "html",
  "csv",
  "json",
  "svg",
  "text",
]);

/**
 * The context for the tab shown in the right panel; null when nothing there
 * is worth telling. `cachedFileContent` — the text of a computer's file when
 * the tab itself doesn't carry it.
 */
export function buildActivePanelContext(
  activeTab: PreviewFile | null | undefined,
  cachedFileContent?: string | null,
): BotActivePanelContext | null {
  if (!activeTab) return null;
  const title = activeTab.name.trim() || "Untitled";
  if (activeTab.botDoc) {
    const excerpt = capPanelExcerpt(activeTab.content);
    return {
      source: "bot_doc",
      doc_id: activeTab.botDoc.docId,
      title,
      kind: activeTab.botDoc.docKind,
      ...(excerpt ? { content_excerpt: excerpt } : {}),
      ...(activeTab.botDoc.updatedBy === "user" ? { updated_by_user: true } : {}),
    };
  }
  switch (activeTab.kind) {
    case "app":
      return activeTab.url ? { source: "app", url: activeTab.url, title, kind: "app" } : null;
    case "browser":
    case "live-browser":
      return activeTab.url ? { source: "url", url: activeTab.url, title, kind: "url" } : null;
    case "tasks":
    case "files":
    case "plugin-panel":
    case "unknown":
      return null;
    default: {
      if (!activeTab.path) return null;
      const text = TEXT_KINDS.has(activeTab.kind)
        ? activeTab.content || cachedFileContent
        : undefined;
      const excerpt = capPanelExcerpt(text);
      return {
        source: "file",
        path: activeTab.path,
        title,
        kind: activeTab.kind,
        ...(excerpt ? { content_excerpt: excerpt } : {}),
      };
    }
  }
}
