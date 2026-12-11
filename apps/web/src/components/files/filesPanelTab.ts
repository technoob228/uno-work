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
import { useMatch } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import { create } from "zustand";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { makeFilesTabFile, usePreviewPane } from "../preview/PreviewPaneContext";
import type { FilesRouteSearch } from "./filesRouteSearch";

interface PanelFilesState {
  /** Tab id → the place in Files it shows. */
  readonly byTab: Readonly<Record<string, FilesRouteSearch>>;
  readonly setPlace: (tabId: string, place: FilesRouteSearch) => void;
}

export const usePanelFilesStore = create<PanelFilesState>((set) => ({
  byTab: {},
  setPlace: (tabId, place) => set((state) => ({ byTab: { ...state.byTab, [tabId]: place } })),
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
