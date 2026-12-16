/**
 * One click on a pin (the sidebar's "Pinned", Home's shelf) opens it where the
 * person already works — the right panel when it can show it, its own screen
 * otherwise:
 *
 * - `doc` — beside its bot: straight into the panel when that bot is on
 *   screen, else `/bots/$botId?doc=…` (the bot view opens it on the right);
 * - `file` — a panel tab of its computer (a kind the panel can show), else
 *   Files with the file open;
 * - `folder` — beside a chat or a bot, the panel's Files tab at that folder;
 *   else the Files screen there;
 * - `site` — a panel tab (a new browser tab outside the panel);
 * - `app` — its live address on a connected computer (the pin's own `url` as
 *   a fallback), in a panel tab.
 *
 * The returned function is stable: rows pass it down without re-rendering.
 *
 * @module blocks/useOpenPinnedItem
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useRef } from "react";

import { basename, dirname } from "../components/files/fileTypes";
import { usePanelFilesStore } from "../components/files/filesPanelTab";
import {
  detectFileKind,
  makeBotDocFile,
  makeFilesTabFile,
  useOptionalPreviewPane,
} from "../components/preview/PreviewPaneContext";
import { toastManager } from "../components/ui/toast";
import { botPanelThreadId } from "../components/uno2/useBotWorkspacePanel";
import { openExternal, usePanelOpener } from "../components/uno2/usePanelOpener";
import { useActiveMachine } from "../hooks/useActiveMachine";
import { pinnedWidgetId } from "../navigation/pins";
import { computerFileTab } from "../navigation/useOpenComputerFile";
import { getSharedFluidBotsClient } from "../uno2/fluidBotsClient";
import type { PinnedItem } from "../uno2/types";
import { DEFAULT_BOT_ID, readLastBotId, uno2QueryKeys } from "../uno2/useUno2Data";
import { liveAppUrl, useConnectedMachineApps, type WidgetApp } from "./catalog";

/** A phone has no room for the conversation and the panel side by side. */
function isNarrowScreen(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

/** The app's live address on a connected computer, or null when it isn't there or running. */
export function pinnedAppUrl(
  apps: ReadonlyArray<WidgetApp>,
  item: Pick<PinnedItem, "app_id" | "env_id" | "url">,
): string | null {
  if (item.app_id) {
    const match =
      apps.find((entry) => entry.app.id === item.app_id && entry.environmentId === item.env_id) ??
      apps.find((entry) => entry.app.id === item.app_id);
    const live = match ? liveAppUrl(match) : null;
    if (live) return live;
  }
  return item.url ?? null;
}

export function useOpenPinnedItem(): (item: PinnedItem) => void {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const pane = useOptionalPreviewPane();
  const queryClient = useQueryClient();
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const apps = useConnectedMachineApps();
  const openInPanel = usePanelOpener();
  const latest = useRef({
    navigate,
    pathname,
    pane,
    queryClient,
    activeEnvironmentId,
    apps,
    openInPanel,
  });
  latest.current = {
    navigate,
    pathname,
    pane,
    queryClient,
    activeEnvironmentId,
    apps,
    openInPanel,
  };

  return useCallback((item: PinnedItem) => {
    const current = latest.current;
    const panel = current.pane;
    const environmentId = (item.env_id ?? current.activeEnvironmentId) as EnvironmentId | null;
    const chatThreadId = panel?.currentChatThreadId ?? null;
    const inBot = current.pathname.startsWith("/bots/");
    const inChat = chatThreadId !== null && !chatThreadId.startsWith("bot:");
    const otherComputer =
      item.env_id && item.env_id !== current.activeEnvironmentId ? { computer: item.env_id } : {};

    switch (item.kind) {
      case "doc": {
        if (!item.doc_id) return;
        const docId = item.doc_id;
        const botId = item.bot_id ?? readLastBotId() ?? DEFAULT_BOT_ID;
        const onBot =
          current.pathname === `/bots/${botId}` || current.pathname === `/bots/${botId}/`;
        if (onBot && panel) {
          const target = { projectKey: botPanelThreadId(botId), threadId: botPanelThreadId(botId) };
          void current.queryClient
            .fetchQuery({
              queryKey: uno2QueryKeys.botDoc(botId, docId),
              queryFn: () => getSharedFluidBotsClient().getDoc(botId, docId),
              staleTime: 0,
            })
            .then((doc) => panel.openFileForTarget(target, "chat", makeBotDocFile(doc), "person"))
            .catch((error: unknown) =>
              toastManager.add({
                type: "error",
                title: "Couldn't open the doc",
                description: error instanceof Error ? error.message : String(error),
              }),
            );
          return;
        }
        void current.navigate({ to: "/bots/$botId", params: { botId }, search: { doc: docId } });
        return;
      }
      case "file": {
        const path = item.path;
        if (!path) return;
        const showable = detectFileKind(basename(path) || path) !== "unknown";
        if (panel && environmentId && showable && path.startsWith("/")) {
          panel.openFile(computerFileTab(path, environmentId));
          return;
        }
        void current.navigate({
          to: "/files",
          search: { ...otherComputer, path: dirname(path), file: path },
        });
        return;
      }
      case "folder": {
        const path = item.path;
        if (!path) return;
        if (panel && environmentId && (inChat || inBot) && !isNarrowScreen()) {
          const tab = makeFilesTabFile(environmentId, inChat ? chatThreadId : null);
          usePanelFilesStore.getState().setPlace(tab.id, { path });
          if (inChat) {
            panel.openFileForTarget(
              { projectKey: panel.currentProjectKey, threadId: chatThreadId },
              "chat",
              tab,
            );
          } else {
            panel.openFile(tab);
          }
          return;
        }
        void current.navigate({ to: "/files", search: { ...otherComputer, path } });
        return;
      }
      case "site": {
        if (item.url) current.openInPanel({ url: item.url, name: item.label });
        return;
      }
      case "app": {
        const widgetId = item.app_id
          ? pinnedWidgetId({ kind: "app", target: item.app_id })
          : null;
        if (widgetId === "plan-limits" || widgetId === "ai-spend") {
          void current.navigate({ to: "/settings/ai" });
          return;
        }
        if (widgetId === "cloud") {
          void current.navigate({ to: "/files", search: { place: "drive" } });
          return;
        }
        if (widgetId === "sites") {
          void current.navigate({ to: "/apps" });
          return;
        }
        const url = pinnedAppUrl(current.apps, item);
        if (url) current.openInPanel({ url, name: item.label });
        return;
      }
    }
  }, []);
}

/** A site's (or app's) address in a new browser tab. */
export function openPinnedExternally(item: Pick<PinnedItem, "url">): void {
  if (item.url) openExternal(item.url);
}
