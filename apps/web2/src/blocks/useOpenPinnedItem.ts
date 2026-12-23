/**
 * One click on a pin (the sidebar's "Pinned", Home's shelf) opens it where the
 * person already works — the right panel when the screen has one and it can
 * show the thing, its own screen otherwise. Home, Files and Settings have no
 * panel (`isPanelSuppressedAt`): there a pin opens full size (Misha 17.12:
 * "on Home a click on a pinned file does nothing").
 *
 * - `doc` — beside its bot: straight into the panel when that bot is on
 *   screen, else `/bots/$botId?doc=…` (the bot view opens it on the right);
 * - `file` — a panel tab (a kind the panel can show; the tab finds the
 *   computer that has the file, `ComputerFileLocator`), else Files with the
 *   file open, on the computer that has it;
 * - `folder` — beside a chat or a bot, the panel's Files tab at that folder;
 *   else the Files screen there;
 * - a `file` or `folder` of a project on a computer that is off or not
 *   connected: Files with that project read from the account's cloud (the
 *   cloud first, `files2/cloudProjects`), when the cloud has it;
 * - `site` — a panel tab; without a panel, a new browser tab;
 * - `app` — its live address on a connected computer (the pin's own `url` as
 *   a fallback), in a panel tab; without a panel, the app's own screen.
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
import { isPanelSuppressedAt } from "../components/preview/panelSuppressed";
import { toastManager } from "../components/ui/toast";
import { botPanelThreadId } from "../components/uno2/useBotWorkspacePanel";
import { absoluteUrl, openExternal, usePanelOpener } from "../components/uno2/usePanelOpener";
import { useActiveMachine } from "../hooks/useActiveMachine";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { type FileComputer, placeComputerFile } from "../navigation/fileComputer.logic";
import { pinnedWidgetId } from "../navigation/pins";
import { useOpenApp } from "../navigation/useOpenApp";
import { computerFileTab } from "../navigation/useOpenComputerFile";
import { findComputerWithFile, useFileComputers } from "../navigation/useFileComputers";
import { cloudOnlyKey, cloudProjectForPath } from "../components/files2/cloudProjects";
import { cloudProjectsQueryOptions } from "../components/files2/useCloudProjects";
import { botErrorText } from "../uno2/botErrorText";
import { getSharedFluidBotsClient } from "../uno2/fluidBotsClient";
import type { PinnedItem } from "../uno2/types";
import { DEFAULT_BOT_ID, readLastBotId, uno2QueryKeys } from "../uno2/useUno2Data";
import { liveAppUrl, useConnectedMachineApps, type WidgetApp } from "./catalog";

/** A phone has no room for the conversation and the panel side by side. */
function isNarrowScreen(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

/** The likeliest computer for a pinned path, without asking any: see `pinnedPathComputer`. */
export function likelyPathComputer(
  item: Pick<PinnedItem, "path">,
  environmentId: string | null,
  computers: ReadonlyArray<FileComputer>,
): string | null {
  if (!item.path || computers.length === 0) return environmentId;
  const placement = placeComputerFile({ path: item.path, environmentId, computers });
  if (placement.kind === "here") return environmentId;
  return placement.order[0] ?? placement.home?.environmentId ?? environmentId;
}

/**
 * The computer to open a pinned file or folder on: its own when it can hold
 * the path and is connected, else the likely one (a file: the first that
 * really has it).
 */
export async function pinnedPathComputer(
  item: Pick<PinnedItem, "kind" | "path" | "env_id">,
  fallback: string | null,
  computers: ReadonlyArray<FileComputer>,
): Promise<string | null> {
  const environmentId = item.env_id ?? fallback;
  if (!item.path || computers.length === 0) return environmentId;
  const placement = placeComputerFile({ path: item.path, environmentId, computers });
  if (placement.kind === "here") return environmentId;
  if (item.kind !== "file") return likelyPathComputer(item, environmentId, computers);
  const found = await findComputerWithFile(item.path, placement.order);
  return found ?? placement.home?.environmentId ?? environmentId;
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
  const { openHere } = useOpenApp();
  const computers = useFileComputers();
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const latest = useRef({
    navigate,
    pathname,
    pane,
    queryClient,
    activeEnvironmentId,
    apps,
    openInPanel,
    openHere,
    computers,
    unoWorkV2,
  });
  latest.current = {
    navigate,
    pathname,
    pane,
    queryClient,
    activeEnvironmentId,
    apps,
    openInPanel,
    openHere,
    computers,
    unoWorkV2,
  };

  return useCallback((item: PinnedItem) => {
    const current = latest.current;
    // Home, Files, Settings: no panel on screen — nothing may open into an unseen one.
    const panel = isPanelSuppressedAt(current.pathname, current.unoWorkV2) ? null : current.pane;
    const environmentId = (item.env_id ?? current.activeEnvironmentId) as EnvironmentId | null;
    const chatThreadId = panel?.currentChatThreadId ?? null;
    const inBot = current.pathname.startsWith("/bots/");
    const inChat = chatThreadId !== null && !chatThreadId.startsWith("bot:");
    /** Files, on the computer that has the path. */
    const openInFiles = (search: { readonly path: string; readonly file?: string }) =>
      void pinnedPathComputer(item, current.activeEnvironmentId, current.computers).then(
        (computer) =>
          current.navigate({
            to: "/files",
            search: { ...(computer ? { computer } : {}), ...search },
          }),
      );

    /** The pin's own computer is known and off or not connected (not still connecting). */
    const computerAway = () => {
      const own = item.env_id
        ? current.computers.find((computer) => computer.environmentId === item.env_id)
        : undefined;
      return own !== undefined && !own.reachable && !own.connecting;
    };
    /** Files with the pinned path's project read from the cloud; false when the cloud hasn't it. */
    const openFromCloud = async (path: string, kind: "file" | "folder"): Promise<boolean> => {
      try {
        const cloud = await current.queryClient.fetchQuery(cloudProjectsQueryOptions());
        const target = cloud ? cloudProjectForPath(path, cloud, kind) : null;
        if (!target) return false;
        void current.navigate({
          to: "/files",
          search: {
            place: "projects",
            project: cloudOnlyKey(target.ref),
            ...(kind === "file"
              ? { path: dirname(target.path), file: target.path }
              : { path: target.path }),
          },
        });
        return true;
      } catch {
        return false;
      }
    };

    if ((item.kind === "file" || item.kind === "folder") && item.path && computerAway()) {
      const kind = item.kind;
      void openFromCloud(item.path, kind).then((opened) => {
        if (!opened)
          openInFiles(
            kind === "file"
              ? { path: dirname(item.path!), file: item.path! }
              : { path: item.path! },
          );
      });
      return;
    }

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
                description: botErrorText(error),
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
        openInFiles({ path: dirname(path), file: path });
        return;
      }
      case "folder": {
        const path = item.path;
        if (!path) return;
        const folderComputer = likelyPathComputer(item, environmentId, current.computers);
        if (panel && folderComputer && (inChat || inBot) && !isNarrowScreen()) {
          const tab = makeFilesTabFile(
            folderComputer as EnvironmentId,
            inChat ? chatThreadId : null,
          );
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
        openInFiles({ path });
        return;
      }
      case "site": {
        if (!item.url) return;
        if (panel) current.openInPanel({ url: item.url, name: item.label });
        else openExternal(absoluteUrl(item.url));
        return;
      }
      case "app": {
        const widgetId = item.app_id ? pinnedWidgetId({ kind: "app", target: item.app_id }) : null;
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
        if (!url) return;
        if (panel) current.openInPanel({ url, name: item.label });
        else current.openHere({ url: absoluteUrl(url), name: item.label });
        return;
      }
    }
  }, []);
}

/** A site's (or app's) address in a new browser tab. */
export function openPinnedExternally(item: Pick<PinnedItem, "url">): void {
  if (item.url) openExternal(item.url);
}
