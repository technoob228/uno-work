/**
 * What the desktop's built-in programs do when clicked:
 *
 * - **Uno** — a new chat, exactly like "New chat" in the sidebar: in the home
 *   folder, with the folder chip on the chat to pick another one;
 * - **Start a chat in a folder…** — the folder becomes a project (or is one
 *   already) and a new chat opens there;
 * - **Terminal** — a new chat with its terminal already open: Work's terminal
 *   belongs to a chat, so this is the shortest honest path to a shell.
 *
 * All of it goes through the existing orchestration commands
 * (`project.create`, the draft-thread machinery); nothing new on the server.
 */
import { scopeThreadRef } from "@t3tools/client-runtime";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useCallback } from "react";

import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import {
  HOME_FOLDER_TITLE,
  resolveHomeFolder,
  useChatOnComputer,
  useFolderChats,
} from "../../hooks/useFolderChats";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useSettings } from "../../hooks/useSettings";
import { startNewLocalThreadFromContext } from "../../lib/chatThreadActions";
import { useTerminalStateStore } from "../../terminalStateStore";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useScreenRecordingStore } from "../../screenRecording/recordingStore";
import { useVoiceRecordingStore } from "../../mediaCapture/voiceRecordingStore";
import type { HomeStartOptions } from "./home/HomeComposer";
import { usePendingSendStore } from "./pendingSendStore";
import { useComposerFileHandoffStore } from "./composerFileHandoffStore";

export function useHomeLaunchers(environmentId: EnvironmentId | null) {
  const router = useRouter();
  const newThreadContext = useHandleNewThread();
  const defaultThreadEnvMode = useSettings((s) => s.defaultThreadEnvMode);
  const openAddProject = useCommandPaletteStore((store) => store.openAddProject);
  const folderChats = useFolderChats(environmentId);
  const chatOnComputer = useChatOnComputer();
  const setTerminalOpen = useTerminalStateStore((store) => store.setTerminalOpen);

  const context = useCallback(
    () => ({
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef:
        newThreadContext.defaultProjectRef?.environmentId === environmentId
          ? newThreadContext.defaultProjectRef
          : null,
      defaultThreadEnvMode: "local" as const,
      handleNewThread: newThreadContext.handleNewThread,
      activeEnvironmentId: environmentId,
      createStarterProject: newThreadContext.createStarterProject,
      onMissingProject: openAddProject,
    }),
    [environmentId, newThreadContext, openAddProject],
  );

  /** New chat: the home folder; the old project-based path only if it can't be reached. */
  const newChat = useCallback(async () => {
    if (await folderChats.chatInHomeFolder()) return;
    await startNewLocalThreadFromContext({ ...context(), defaultThreadEnvMode });
  }, [context, defaultThreadEnvMode, folderChats]);

  const openTerminalIn = useCallback(
    (started: boolean) => {
      if (!started) return;
      const params = router.state.matches[router.state.matches.length - 1]?.params ?? {};
      const target = resolveThreadRouteTarget(params);
      if (target?.kind === "draft") {
        const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
        if (draft) setTerminalOpen(scopeThreadRef(draft.environmentId, draft.threadId), true);
      } else if (target?.kind === "server") {
        setTerminalOpen(target.threadRef, true);
      }
    },
    [router, setTerminalOpen],
  );

  const chatInFolder = useCallback(
    async (folder: string, title?: string) => {
      await folderChats.chatInFolder(folder, title);
    },
    [folderChats],
  );

  /**
   * Terminal = a chat in the home folder with its terminal open: Work's
   * terminal belongs to a chat, and the home folder is where a person expects
   * a shell to start.
   */
  const openTerminal = useCallback(async () => {
    if (environmentId === null) return;
    const home = await resolveHomeFolder(environmentId);
    if (home) {
      await chatInFolder(home, HOME_FOLDER_TITLE);
      openTerminalIn(true);
      return;
    }
    openTerminalIn(await startNewLocalThreadFromContext(context()));
  }, [chatInFolder, context, environmentId, openTerminalIn]);

  /**
   * A new chat in `folder` (the home folder when absent) with `prompt` typed
   * into its composer. Never a draft that holds something already (`ownWords`).
   * Returns the draft it opened, when it opened one.
   */
  const openChatWithPrompt = useCallback(
    async (
      prompt: string,
      folder?: string | null,
      onEnvironmentId?: EnvironmentId | null,
      assistant?: ScopedProjectRef | null,
    ): Promise<DraftId | null> => {
      if (environmentId === null) return null;
      if (assistant) {
        await newThreadContext.handleNewThread(assistant, { envMode: "local", ownWords: true });
      } else if (onEnvironmentId && onEnvironmentId !== environmentId) {
        // Home's "on [computer ▾]": another connected computer.
        await chatOnComputer.chatIn(onEnvironmentId, folder ?? null, { ownWords: true });
      } else {
        const target = folder || (await resolveHomeFolder(environmentId));
        if (target) {
          await folderChats.chatInFolder(target, folder ? undefined : HOME_FOLDER_TITLE, {
            ownWords: true,
          });
        } else {
          await startNewLocalThreadFromContext({
            ...context(),
            handleNewThread: (projectRef, options) =>
              newThreadContext.handleNewThread(projectRef, { ...options, ownWords: true }),
          });
        }
      }
      const params = router.state.matches[router.state.matches.length - 1]?.params ?? {};
      const route = resolveThreadRouteTarget(params);
      const store = useComposerDraftStore.getState();
      if (route?.kind === "draft") {
        store.setPrompt(route.draftId, prompt);
        return route.draftId;
      }
      if (route?.kind === "server") store.setPrompt(route.threadRef, prompt);
      return null;
    },
    [chatOnComputer, context, environmentId, folderChats, newThreadContext, router],
  );

  /**
   * "Ask Uno": a new chat in the home folder with the note already typed in
   * the composer — the person reads it and presses Send.
   */
  const askUno = useCallback(
    async (prompt: string) => {
      await openChatWithPrompt(prompt);
    },
    [openChatWithPrompt],
  );

  /**
   * Home's composer: a new chat in the chosen folder (home by default), on the
   * chosen model and permissions, that sends the task right away — the chat
   * sends it itself once it has mounted (see `pendingSendStore`). If it
   * can't, the task stays typed there.
   */
  const startTask = useCallback(
    async (prompt: string, options: HomeStartOptions) => {
      const draftId = await openChatWithPrompt(
        prompt,
        options.folder,
        options.environmentId,
        options.assistant,
      );
      if (!draftId) return;
      const store = useComposerDraftStore.getState();
      // Set on the draft itself: a reused draft doesn't pick up the sticky model.
      // An assistant works on its own model and permissions.
      if (options.modelSelection && !options.assistant) {
        store.setModelSelection(draftId, options.modelSelection);
      }
      if (options.images?.length) store.addImages(draftId, [...options.images]);
      if (options.files?.length) {
        useComposerFileHandoffStore.getState().handOff(draftId, options.files);
      }
      // Home's screen & voice recordings become this chat's: its send carries the blocks.
      const threadId =
        options.recordingKey || options.voiceRecordingKey
          ? store.getDraftSession(draftId)?.threadId
          : null;
      if (options.recordingKey && threadId) {
        useScreenRecordingStore.getState().moveTo(options.recordingKey, threadId);
      }
      if (options.voiceRecordingKey && threadId) {
        useVoiceRecordingStore.getState().moveTo(options.voiceRecordingKey, threadId);
      }
      if (!options.assistant && options.runtimeMode !== null) {
        store.setRuntimeMode(draftId, options.runtimeMode);
        store.setDraftThreadContext(draftId, { runtimeMode: options.runtimeMode });
      }
      usePendingSendStore
        .getState()
        .request(draftId, prompt, { backToHome: options.inBackground === true });
    },
    [openChatWithPrompt],
  );

  /**
   * An app's "Set up with Uno" / "Fix with Uno": a new chat in the home folder
   * that sends `prompt` at once, on the chat's own model and permissions. If it
   * can't send, the prompt stays typed there.
   */
  const sendToUno = useCallback(
    async (prompt: string) => {
      const draftId = await openChatWithPrompt(prompt);
      if (draftId) usePendingSendStore.getState().request(draftId, prompt);
    },
    [openChatWithPrompt],
  );

  /** A new chat in `folder` with `prompt` typed, not sent (setup's first tasks). */
  const askInFolder = useCallback(
    async (prompt: string, folder: string) => {
      await openChatWithPrompt(prompt, folder);
    },
    [openChatWithPrompt],
  );

  return { newChat, openTerminal, chatInFolder, askUno, askInFolder, startTask, sendToUno };
}
