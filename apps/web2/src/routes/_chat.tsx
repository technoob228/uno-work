import { Outlet, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@t3tools/contracts";

import { useCommandPaletteStore } from "../commandPaletteStore";
import { useFolderChats } from "../hooks/useFolderChats";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import {
  startNewLocalThreadFromContext,
  startNewThreadFromContext,
} from "../lib/chatThreadActions";
import { isTerminalFocused } from "../lib/terminalFocus";
import { useStartNewChatAtDefault } from "../components/sidebar/NewChatPicker";
import { openNewChatPicker } from "../components/sidebar/newChatPickerStore";
import { resolveShortcutCommand } from "../keybindings";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { resolveSidebarNewThreadEnvMode } from "~/components/Sidebar.logic";
import { useAutoModelRoles } from "~/components/settings/useAutoModelRoles";
import { useDefaultModelMirror } from "~/components/settings/useDefaultModelMirror";
import { useActiveMachine } from "~/hooks/useActiveMachine";
import { useSettings } from "~/hooks/useSettings";
import { useServerKeybindings } from "~/rpc/serverState";
import { liteRedirectHref } from "~/lite/webLite";
import { pickupJobText, subscribePickupJob } from "~/uno2/onboarding/pickup/pickupJob";

const PickupResume = lazy(() =>
  import("~/components/onboarding/pickup/PickupResume").then((module) => ({
    default: module.PickupResume,
  })),
);

function ChatRouteGlobalShortcuts() {
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const selectedThreadKeysSize = useThreadSelectionStore((state) => state.selectedThreadKeys.size);
  const {
    activeDraftThread,
    activeThread,
    activeEnvironmentId,
    createStarterProject,
    defaultProjectRef,
    handleNewThread,
    routeThreadRef,
  } = useHandleNewThread();
  const keybindings = useServerKeybindings();
  const terminalOpen = useTerminalStateStore((state) =>
    routeThreadRef
      ? selectThreadTerminalState(state.terminalStateByThreadKey, routeThreadRef).terminalOpen
      : false,
  );
  const appSettings = useSettings();
  const folderChats = useFolderChats(activeEnvironmentId);
  const startNewChatAtDefault = useStartNewChatAtDefault();

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
        },
      });

      if (useCommandPaletteStore.getState().open) {
        return;
      }

      if (event.key === "Escape" && selectedThreadKeysSize > 0) {
        event.preventDefault();
        clearSelection();
        return;
      }

      if (command === "chat.newLocal") {
        event.preventDefault();
        event.stopPropagation();
        void startNewLocalThreadFromContext({
          activeDraftThread,
          activeThread,
          defaultProjectRef,
          defaultThreadEnvMode: resolveSidebarNewThreadEnvMode({
            defaultEnvMode: appSettings.defaultThreadEnvMode,
          }),
          handleNewThread,
          activeEnvironmentId,
          createStarterProject,
          onMissingProject: () => useCommandPaletteStore.getState().openAddProject(),
        });
        return;
      }

      if (command === "chat.new") {
        event.preventDefault();
        event.stopPropagation();
        // Same as the sidebar's New chat (T53): its picker of computer and
        // folder opens on the button; no button on screen — the chat starts
        // where the picker would have. chat.newLocal stays "this project".
        if (openNewChatPicker()) return;
        void startNewChatAtDefault()
          .then(async (started) => started || (await folderChats.chatInHomeFolder()) !== null)
          .then((started) => {
            if (started) return;
            void startNewThreadFromContext({
              activeDraftThread,
              activeThread,
              defaultProjectRef,
              defaultThreadEnvMode: resolveSidebarNewThreadEnvMode({
                defaultEnvMode: appSettings.defaultThreadEnvMode,
              }),
              handleNewThread,
              activeEnvironmentId,
              createStarterProject,
              onMissingProject: () => useCommandPaletteStore.getState().openAddProject(),
            });
          });
      }
    };

    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [
    activeDraftThread,
    activeThread,
    activeEnvironmentId,
    createStarterProject,
    clearSelection,
    folderChats,
    handleNewThread,
    startNewChatAtDefault,
    keybindings,
    defaultProjectRef,
    selectedThreadKeysSize,
    terminalOpen,
    appSettings.defaultThreadEnvMode,
  ]);

  return null;
}

function ChatRouteLayout() {
  const { authGateState } = Route.useRouteContext();
  // Web lite has no chats and no machine: nothing for the shortcuts to act on.
  if (authGateState.status === "account-only") return <Outlet />;
  return (
    <>
      <ChatRouteGlobalShortcuts />
      <PromptLinkBridge />
      <DefaultModelMirror />
      <AutoModelRoles />
      <UnfinishedPickup />
      <Outlet />
    </>
  );
}

/** Chats that were being handed to bots when the window was closed, or whose computer was away. */
function UnfinishedPickup() {
  const waiting = useSyncExternalStore(subscribePickupJob, () => pickupJobText()) !== null;
  return waiting ? (
    <Suspense fallback={null}>
      <PickupResume />
    </Suspense>
  ) : null;
}

/** Settings → AI "Default model" reaches every computer's server (13.11 v2). */
function DefaultModelMirror() {
  useDefaultModelMirror();
  return null;
}

/** The model set for the plans connected on the computer in view (T41 v4). */
function AutoModelRoles() {
  const { environmentId } = useActiveMachine();
  return environmentId ? (
    <AutoModelRolesFor key={environmentId} environmentId={environmentId} />
  ) : null;
}

function AutoModelRolesFor({ environmentId }: { readonly environmentId: EnvironmentId }) {
  useAutoModelRoles(environmentId);
  return null;
}

/** `uno-work://new?prompt=…` opened from outside the desktop app. */
function PromptLinkBridge() {
  const router = useRouter();
  useEffect(() => {
    return window.desktopBridge?.onPromptLink?.((appPath) => {
      void router.navigate({ href: appPath });
    });
  }, [router]);
  return null;
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (context.authGateState.status === "account-only") {
      const href = liteRedirectHref(location.pathname, location.searchStr);
      if (href) throw redirect({ href, replace: true });
      return;
    }
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      // A standalone Office tab comes back to its document after signing in,
      // a prompt link to its prompt
      // (the pair page validates the path, unoSignIn.ts safeReturnPath).
      if (location.pathname === "/office" || location.pathname === "/new") {
        throw redirect({
          href: `/pair?return=${encodeURIComponent(location.href)}`,
          replace: true,
        });
      }
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ChatRouteLayout,
});
