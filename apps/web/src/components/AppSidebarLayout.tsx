import { SpacesRail, useSpacesRailShown } from "./sidebar/SpacesRail";
import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import LegacyThreadSidebar from "./LegacySidebar";
import ThreadSidebar from "./Sidebar";
import { isElectron } from "../env";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { InboxListener } from "../inbox/InboxListener";
import { DockBadgeListener } from "../inbox/DockBadgeListener";
import { DeployApprovalsListener } from "../deployApprovals/DeployApprovalsListener";
import { ChatRequestsListener } from "../chatRequests/ChatRequestsListener";
import { TeamInboxListener } from "../team/TeamInboxListener";
import { ChatRequestBriefDialog } from "./chatRequests/ChatRequestBriefDialog";
import { PaymentNoticeBanner } from "./billing/PaymentNoticeBanner";
import { useNavLayout } from "../navigation/useNavLayout";
import { DesktopTabs } from "./DesktopTabs";
import { NavRail, RAIL_WIDTH } from "./sidebar/NavRail";
import { SidebarShortcutListener } from "./sidebar/SidebarShowButton";
import { AppShortcuts } from "./AppShortcuts";
import {
  SIDEBAR_D_RAIL_WIDTH,
  SIDEBAR_D_RAIL_WIDTH_ELECTRON,
  SidebarDRail,
} from "./sidebar/SidebarDParts";
import { Uno2SidebarRail } from "./uno2/Uno2SidebarRail";
import { useSidebarDOpenState } from "./sidebar/sidebarDState";
import { useIsMobile } from "../hooks/useMediaQuery";
import { BrowserBridgeListener } from "./preview/BrowserBridgeListener";
import { BrowserLiveListener } from "./preview/BrowserLiveListener";
import { ChatPanelCleanupListener } from "./preview/ChatPanelCleanupListener";
import { FileBrowser } from "./preview/FileBrowser";
import { PreviewPane } from "./preview/PreviewPane";
import { cn } from "../lib/utils";
import { isOfficeStandaloneLocation } from "./office/officeLinks";
import { scheduleIdleOfficePrewarm } from "./office/officePrewarm";
import { Sidebar, SidebarProvider, SidebarRail } from "./ui/sidebar";
import {
  clearShortcutModifierState,
  syncShortcutModifierStateFromKeyboardEvent,
} from "../shortcutModifierState";

const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_MIN_WIDTH = 13 * 16;
const THREAD_MAIN_CONTENT_MIN_WIDTH = 40 * 16;
export function AppSidebarLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  // Labs "Sidebar (legacy)": the old project-grouped sidebar. Off (default)
  // is the flat chat list ported from upstream T3 Code's Sidebar v2.
  const legacySidebar = useFeatureFlag("legacySidebar");
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  // Labs "Layout options": rail + panel, or tabs on top (desktop app).
  const layout = useNavLayout();
  const rail = layout === "rail";
  const spacesRail = useSpacesRailShown();
  // Sidebar D (0.0.105): the standard sidebar folds to a rail of icons, a
  // choice remembered on this device; a narrow window shows the rail by itself.
  const sidebarD = !legacySidebar && !rail;
  const isMobile = useIsMobile();
  const sidebarDState = useSidebarDOpenState({ enabled: sidebarD, isMobile });
  // В настройках, в полноэкранном Files 2.0 и на Главной правая панель не
  // показывается (контекст файла живёт в том диалоге, где его открыли).
  const inSettings = useLocation({
    select: (location) => location.pathname.startsWith("/settings"),
  });
  const inFiles = useLocation({
    select: (location) => location.pathname === "/files" || location.pathname.startsWith("/files/"),
  });
  const inHome = useLocation({
    select: (location) => location.pathname === "/" || location.pathname === "/computer",
  });
  // "Open in a new tab" from Office: the editor alone, no app around it.
  const officeStandalone = useLocation({
    select: (location) => isOfficeStandaloneLocation(location.pathname, location.search),
  });

  // Get the office engine into this browser's cache while nobody waits for it
  // (only for people who have opened documents here before).
  useEffect(() => {
    scheduleIdleOfficePrewarm();
  }, []);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      syncShortcutModifierStateFromKeyboardEvent(event);
    };
    const onWindowKeyUp = (event: KeyboardEvent) => {
      syncShortcutModifierStateFromKeyboardEvent(event);
    };
    // Dictation tools paste with a synthetic ⌘V whose Meta keyup never reaches
    // the page: a paste is never jump intent, so it resets like a blur (5d76653960).
    const onWindowBlur = () => {
      clearShortcutModifierState();
    };

    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("keyup", onWindowKeyUp, true);
    window.addEventListener("paste", onWindowBlur, true);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("keyup", onWindowKeyUp, true);
      window.removeEventListener("paste", onWindowBlur, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") {
      return;
    }

    const unsubscribe = onMenuAction((action) => {
      if (action === "open-settings") {
        void navigate({ to: "/settings" });
      } else if (action === "open-settings:keyboard") {
        void navigate({ to: "/settings/keyboard" });
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, [navigate]);

  if (officeStandalone) {
    return (
      <SidebarProvider className="h-dvh! min-h-0!" defaultOpen={false}>
        {children}
      </SidebarProvider>
    );
  }

  // PreviewPaneProvider живёт выше, в __root: контекст нужен и командной
  // палитре (она рендерится вне этого layout-а).
  return (
    <>
      <SidebarProvider
        className="h-dvh! min-h-0!"
        defaultOpen
        {...(sidebarD
          ? { open: !sidebarDState.railShown, onOpenChange: sidebarDState.setOpen }
          : {})}
        style={{ ["--nav-rail-width" as string]: RAIL_WIDTH }}
      >
        {rail ? <NavRail isElectron={isElectron} /> : null}
        {/* Spaces on (Settings, Misha 28.10): a space per computer, picked in this rail. */}
        {spacesRail && !rail ? <SpacesRail /> : null}
        {sidebarD && sidebarDState.railShown ? (
          unoWorkV2 ? (
            <Uno2SidebarRail
              isElectron={isElectron}
              width={isElectron ? SIDEBAR_D_RAIL_WIDTH_ELECTRON : SIDEBAR_D_RAIL_WIDTH}
            />
          ) : (
            <SidebarDRail isElectron={isElectron} />
          )
        ) : null}
        <Sidebar
          side="left"
          collapsible="offcanvas"
          className={cn(
            "border-r border-border bg-card text-foreground",
            // The panel sits right of the rail; folded, it is gone (the rail stays).
            rail && "left-(--nav-rail-width) group-data-[collapsible=offcanvas]:invisible",
            spacesRail && !rail && "md:left-(--nav-rail-width)",
          )}
          resizable={{
            minWidth: THREAD_SIDEBAR_MIN_WIDTH,
            shouldAcceptWidth: ({ nextWidth, wrapper }) =>
              wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
            storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
          }}
        >
          {legacySidebar ? <LegacyThreadSidebar /> : <ThreadSidebar />}
          <SidebarRail />
        </Sidebar>
        {layout === "tabs" && !inSettings ? (
          <div className="flex h-dvh min-w-0 flex-1 flex-col">
            <DesktopTabs />
            <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
          </div>
        ) : (
          children
        )}
        <PreviewPane suppressed={inSettings || (unoWorkV2 && (inFiles || inHome))} />
        <SidebarShortcutListener />
        <AppShortcuts />
        {/* Inside the provider: opening an item may close the phone sidebar. */}
        <InboxListener />
        <DeployApprovalsListener />
        <ChatRequestsListener />
        <TeamInboxListener />
        <ChatRequestBriefDialog />
        <DockBadgeListener />
      </SidebarProvider>
      <FileBrowser />
      <BrowserBridgeListener />
      <BrowserLiveListener />
      <ChatPanelCleanupListener />
      <PaymentNoticeBanner />
    </>
  );
}
