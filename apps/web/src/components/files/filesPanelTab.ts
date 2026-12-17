/**
 * Files in the right panel (Misha 18.10): in a chat, Files in the sidebar (and
 * the panel's own Files tile) opens the computer's files as a tab of the
 * panel, beside the chat, so the chat stays put — the chat's own tab, starting
 * in its folder (19.10). The tab's full-screen button
 * gives it the whole window; "Open in Files" in its menu leaves the chat for
 * the Files screen. Beside a bot (Work 2.0) Files opens the same way, as the
 * computer's Files tab next to the bot's conversation. Outside a chat or a bot
 * (Home, Apps…) Files opens as a screen, as before.
 *
 * The folder the tab shows lives here, not in the URL (the URL is the chat's),
 * so switching tabs or chats keeps the place.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useLocation, useMatch, useNavigate } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import { create } from "zustand";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import {
  isAppTab,
  isBrowserTab,
  isFilesTab,
  isLiveBrowserTab,
  isPluginPanelTab,
  makeFilesTabFile,
  type PreviewTabScope,
  useOptionalPreviewPane,
  usePreviewPane,
} from "../preview/PreviewPaneContext";
import { dispatchFlushDocumentBuffers } from "./filesApi";
import type { FilesRouteSearch } from "./filesRouteSearch";

export interface PanelFilesReturnTarget {
  /** The chat or bot route to navigate back to when "Return to panel" is clicked. */
  readonly pathname: string;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: string | null;
  /** Originating project key (so returning to panel restores the chat/project scope instead of Everywhere). */
  readonly projectKey?: string | null;
  /** Originating tab scope when expanding from the right panel. */
  readonly scope?: PreviewTabScope | null;
}

interface PanelFilesState {
  /** Tab id → the place in Files it shows. */
  readonly byTab: Readonly<Record<string, FilesRouteSearch>>;
  /** Where to return when expanding Files from a chat/bot into fullscreen `/files`. */
  readonly returnTo: PanelFilesReturnTarget | null;
  readonly setPlace: (tabId: string, place: FilesRouteSearch) => void;
  readonly setReturnTo: (target: PanelFilesReturnTarget | null) => void;
}

export const usePanelFilesStore = create<PanelFilesState>((set) => ({
  byTab: {},
  returnTo: null,
  setPlace: (tabId, place) => set((state) => ({ byTab: { ...state.byTab, [tabId]: place } })),
  setReturnTo: (returnTo) => set({ returnTo }),
}));

const HOME: FilesRouteSearch = {};

/** The place a Files tab shows (the home folder until the person moves). */
export function usePanelFilesPlace(tabId: string): FilesRouteSearch {
  return usePanelFilesStore((state) => state.byTab[tabId] ?? HOME);
}

/** Where Files opens when the person asks for it. */
export function filesOpensInPanel(input: {
  readonly inChat: boolean;
  readonly inBot?: boolean;
  readonly isMobile: boolean;
  readonly hasEnvironment: boolean;
}): boolean {
  // A phone has no room for the conversation and the panel side by side.
  return (input.inChat || input.inBot === true) && !input.isMobile && input.hasEnvironment;
}

/**
 * Opens (or focuses) this chat's Files tab, in the chat's group (Misha 19.10:
 * "new tab → file" and Files in the sidebar, from a chat, open in the chat's
 * folder, pinned to the chat). A tab seen for the first time starts in
 * `startFolder`, by default the chat's project folder (the home folder for a
 * chat without one); one already used keeps its place. Beside a bot it opens
 * the active computer's Files tab. Returns false when Files isn't for the
 * panel here (not in a chat or a bot, a phone) — then the caller opens the
 * Files screen, as before.
 */
export function useOpenFilesInPanel(isMobile: boolean): (startFolder?: string | null) => boolean {
  const preview = usePreviewPane();
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const inChat = useMatch({ from: "/_chat/$environmentId/$threadId", shouldThrow: false });
  const inBot = useMatch({ from: "/_chat/bots", shouldThrow: false });
  const latest = useRef({ preview, activeEnvironmentId, inChat, inBot, isMobile });
  latest.current = { preview, activeEnvironmentId, inChat, inBot, isMobile };
  return useCallback((startFolder?: string | null) => {
    const {
      preview: pane,
      activeEnvironmentId: active,
      inChat: chat,
      inBot: bot,
      isMobile: phone,
    } = latest.current;
    const environmentId: EnvironmentId | null = pane.currentChatEnvironmentId ?? active;
    if (
      !filesOpensInPanel({
        inChat: Boolean(chat),
        inBot: Boolean(bot),
        isMobile: phone,
        hasEnvironment: !!environmentId,
      })
    ) {
      return false;
    }
    if (!environmentId) return false;
    if (!chat) {
      // Beside a bot: the computer's own Files tab, no chat folder to start in.
      const botTab = makeFilesTabFile(environmentId, null);
      const places = usePanelFilesStore.getState();
      if (startFolder && !places.byTab[botTab.id])
        places.setPlace(botTab.id, { path: startFolder });
      pane.openFile(botTab);
      return true;
    }
    const tab = makeFilesTabFile(environmentId, pane.currentChatThreadId);
    const store = usePanelFilesStore.getState();
    const folder = startFolder ?? pane.currentChatProjectCwd;
    if (folder && !store.byTab[tab.id]) store.setPlace(tab.id, { path: folder });
    pane.openFileForTarget(
      { projectKey: pane.currentProjectKey, threadId: pane.currentChatThreadId },
      "chat",
      tab,
    );
    return true;
  }, []);
}

/**
 * Work 2.0 sidebar Files action: always opens fullscreen `/files`.
 * If a Files or file tab is currently open in the right panel, transfers its
 * folder and file into `/files`, records where to return, and closes the panel
 * tab so two Files views never appear at the same time.
 */
export function useOpenFullscreenFiles(): () => void {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const preview = useOptionalPreviewPane();
  const latest = useRef({ navigate, pathname, preview });
  latest.current = { navigate, pathname, preview };

  return useCallback(() => {
    const { navigate: go, pathname: fromPath, preview: pane } = latest.current;
    let transferred: FilesRouteSearch | undefined;
    if (pane) {
      const active =
        pane.files.find((f) => f.id === pane.activeFileId) ?? pane.files.find((f) => isFilesTab(f));
      if (pane.open && active) {
        const activeEnvId = active.environmentId ?? pane.currentChatEnvironmentId ?? null;
        if (isFilesTab(active)) {
          const place = usePanelFilesStore.getState().byTab[active.id] ?? {};
          const computer = place.computer ?? activeEnvId ?? undefined;
          transferred = {
            ...(place.place ? {} : { place: "computer" as const }),
            ...(computer ? { computer } : {}),
            ...place,
          };
          dispatchFlushDocumentBuffers(active.path ?? null);
          pane.closeFile(active.id);
          pane.setOpen(false);
        } else if (
          active.path?.startsWith("/") &&
          !isAppTab(active) &&
          !isBrowserTab(active) &&
          !isPluginPanelTab(active) &&
          !isLiveBrowserTab(active)
        ) {
          const folder = active.path.replace(/\/[^/]*$/, "") || "/";
          transferred = {
            place: "computer",
            ...(activeEnvId ? { computer: activeEnvId } : {}),
            path: folder,
            file: active.path,
          };
          dispatchFlushDocumentBuffers(active.path);
          pane.closeFile(active.id);
          pane.setOpen(false);
        }
      }
      if (!fromPath.startsWith("/files")) {
        const isConversation = fromPath.startsWith("/bots") || pane.currentChatThreadId !== null;
        const activeScope = active ? (pane.tabScopeById[active.id] ?? null) : null;
        usePanelFilesStore.getState().setReturnTo(
          isConversation
            ? {
                pathname: fromPath,
                environmentId: pane.currentChatEnvironmentId ?? null,
                threadId: pane.currentChatThreadId ?? null,
                projectKey: pane.currentProjectKey ?? null,
                scope: activeScope,
              }
            : null,
        );
      }
    }
    void go({ to: "/files", ...(transferred ? { search: transferred } : {}) });
  }, []);
}
