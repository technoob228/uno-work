/**
 * What a right-panel tab pins as (the panel's Pin button, the quick-pin
 * popover's "Open on the right"): a bot's doc, a file of a computer, an app
 * of a connected computer, or a site. Internal tabs (Tasks, Files, plugin
 * panels, "browser is being set up") pin as nothing.
 *
 * @module components/preview/previewPinTarget
 */
import type { WorkspacePinItemOp } from "../../uno2/types";
import { isSafePinnedUrl } from "../../uno2/workspaceUiModel";
import { isAppTab, isBotDocTab, isRecordableFileTab, type PreviewFile } from "./PreviewPaneContext";

/** A connected computer's app, as far as matching a tab's address goes. */
export interface PinnableApp {
  readonly appId: string;
  readonly environmentId: string;
  /** Its live address (null when it isn't running). */
  readonly url: string | null;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The connected app this address belongs to (same origin), if any. */
export function matchPinnableApp(
  apps: ReadonlyArray<PinnableApp>,
  url: string,
): PinnableApp | undefined {
  const origin = originOf(url);
  if (!origin) return undefined;
  return apps.find((app) => app.url !== null && originOf(app.url) === origin);
}

/** Work's own pages (the demo's apps, plugin pages): served from this origin. */
function isInternalAppUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  if (typeof window === "undefined") return false;
  return originOf(url) === window.location.origin;
}

/** The pin a tab makes; null for tabs that aren't pinnable. */
export function pinTargetOfPreviewFile(
  file: PreviewFile,
  apps: ReadonlyArray<PinnableApp> = [],
): WorkspacePinItemOp | null {
  if (isBotDocTab(file)) {
    return {
      kind: "doc",
      bot_id: file.botDoc.botId,
      doc_id: file.botDoc.docId,
      label: file.name,
    };
  }
  if (isAppTab(file)) {
    const url = file.url?.trim() ?? "";
    if (!url || !isSafePinnedUrl(url)) return null;
    const app = matchPinnableApp(apps, url);
    if (app) {
      return {
        kind: "app",
        app_id: app.appId,
        env_id: app.environmentId,
        url,
        label: file.name,
      };
    }
    if (isInternalAppUrl(url)) return { kind: "app", url, label: file.name };
    return { kind: "site", url, label: file.name };
  }
  if (file.kind === "browser" || file.kind === "live-browser") {
    const url = file.url?.trim() ?? "";
    if (!/^https?:\/\//i.test(url) || !isSafePinnedUrl(url)) return null;
    return { kind: "site", url, label: file.name || url };
  }
  if (file.kind === "tasks" || file.kind === "files") return null;
  if (file.path && isRecordableFileTab(file)) {
    return {
      kind: "file",
      path: file.path,
      label: file.name,
      ...(file.environmentId ? { env_id: file.environmentId } : {}),
    };
  }
  return null;
}
