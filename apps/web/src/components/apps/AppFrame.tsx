/**
 * One of the computer's web apps (Nextcloud, Vaultwarden, Open WebUI…) shown
 * inside Uno Work — in the main area or in the right panel.
 *
 * Desktop app: an Electron `<webview>` with its own persistent session, which
 * no frame header can refuse. Browser: an iframe, after the daemon has read
 * the app's X-Frame-Options / CSP `frame-ancestors` (`uno.computer.embedCheck`)
 * — the browser can't see why a frame stays blank, the daemon can. An app that
 * refuses to be framed gets an honest card with "Open in a new tab" instead of
 * the browser's grey "refused to connect". The card says what the app is (its
 * own description), and the browser remembers the refusal, so the next click
 * on the app opens the tab right away (`ownTabApps.ts`).
 */
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";

import { isElectron } from "../../env";
import { ensureEnvironmentApi } from "../../environmentApi";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import { openInNewTab } from "../../navigation/useOpenApp";
import { ProgramIcon } from "../computer/ComputerPrograms";
import { MACHINE_APPS_ON_SCREEN_MS, machineAppsQueryOptions } from "../computer/computerQueries";
import { originOf } from "../computer/useProgramTiles";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AppConnectListener } from "./appConnectBridge";
import { rememberOwnTabVerdict } from "./ownTabApps";

/**
 * The app runs as itself (scripts, its own cookies, forms, downloads, popups
 * such as "sign in with…"), but may not navigate Uno Work away: no
 * allow-top-navigation, so frame-busting scripts stay inside the frame.
 */
const FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-storage-access-by-user-activation";

const FRAME_ALLOW =
  "clipboard-read; clipboard-write; fullscreen; camera; microphone; display-capture; autoplay";

export function AppFrame({
  url,
  name,
  icon,
  reloadKey = 0,
  firstSrc = null,
  compact = false,
  portAddress = false,
  connectRequests = false,
  className,
}: {
  url: string;
  name: string;
  icon?: string | null;
  /**
   * The frame shows the installed Uno Notetaker: its "Connect" buttons may ask
   * Uno Work for the calendar sign-in (`appConnectBridge.ts`).
   */
  connectRequests?: boolean;
  /** Bump to reload the app. */
  reloadKey?: number;
  /**
   * What the frame loads first instead of `url`: the one-time "Sign in with
   * Uno" link of an App Store app, which lands in the app already signed in.
   * A reload goes to `url` (the sign-in is there by then).
   */
  firstSrc?: string | null;
  /** The right panel: a smaller "can't show it here" card. */
  compact?: boolean;
  /**
   * A cloud computer's own page from its port address (ComputerAppFrame):
   * Uno serves it and lets Work frame it, so there is nothing to check.
   */
  portAddress?: boolean;
  className?: string;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // Electron's <webview> can't post to us: the app shows its own fallback there.
  const listener = connectRequests ? <AppConnectListener frame={frameRef} /> : null;
  if (isElectron) {
    return (
      <webview
        key={`${url}#${reloadKey}`}
        src={reloadKey === 0 && firstSrc ? firstSrc : url}
        partition="persist:uno-apps"
        allowpopups
        className={cn("h-full w-full", className)}
        style={{ display: "flex" }}
      />
    );
  }
  if (portAddress) {
    return (
      <>
        {listener}
        <iframe
          key={`${url}#${reloadKey}`}
          ref={frameRef}
          src={reloadKey === 0 && firstSrc ? firstSrc : url}
          title={name}
          allow={FRAME_ALLOW}
          sandbox={FRAME_SANDBOX}
          referrerPolicy="strict-origin-when-cross-origin"
          className={cn("h-full w-full border-0 bg-background", className)}
          data-testid="computer-app-frame"
        />
      </>
    );
  }
  return (
    <>
      {listener}
      <BrowserAppFrame
        frameRef={frameRef}
        url={url}
        name={name}
        icon={icon ?? null}
        reloadKey={reloadKey}
        firstSrc={firstSrc}
        compact={compact}
        className={className}
      />
    </>
  );
}

function BrowserAppFrame({
  frameRef,
  url,
  name,
  icon,
  reloadKey,
  firstSrc,
  compact,
  className,
}: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  url: string;
  name: string;
  icon: string | null;
  reloadKey: number;
  firstSrc: string | null;
  compact: boolean;
  className: string | undefined;
}) {
  const { environmentId } = useActiveMachine();
  const embedderOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const check = useQuery({
    queryKey: ["uno-embed-check", environmentId, originOf(url), embedderOrigin],
    queryFn: () =>
      ensureEnvironmentApi(environmentId!).unoComputer.embedCheck({ url, embedderOrigin }),
    enabled: environmentId !== null,
    staleTime: 60_000,
    retry: false,
  });
  const verdict = check.data?.verdict ?? null;
  // Next time the click on this app opens its tab right away — or shows it
  // here again, once it can be shown.
  useEffect(() => {
    if (verdict === "blocked") rememberOwnTabVerdict(url, true);
    else if (verdict === "ok") rememberOwnTabVerdict(url, false);
  }, [url, verdict]);
  // What the app is, in its own words (the manifest's description).
  const machineApps = useQuery(
    machineAppsQueryOptions(environmentId, verdict === "blocked", MACHINE_APPS_ON_SCREEN_MS),
  );
  const appOrigin = originOf(url);
  const description =
    machineApps.data?.apps
      .find(
        (app) =>
          appOrigin !== null &&
          (originOf(app.url) === appOrigin || originOf(app.publication?.url) === appOrigin),
      )
      ?.description?.trim() || null;

  if (check.isPending && environmentId !== null) {
    return (
      <div className={cn("flex h-full items-center justify-center", className)}>
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    );
  }

  if (check.data?.verdict === "blocked") {
    return (
      <div
        className={cn(
          "flex h-full flex-col items-center justify-center gap-4 overflow-y-auto px-6 text-center",
          className,
        )}
      >
        <ProgramIcon
          name={name}
          icon={icon}
          iconImage={null}
          {...(compact ? { className: "size-12" } : {})}
        />
        <div className="max-w-md">
          <h2 className="text-base font-semibold text-foreground">{name} opens in its own tab</h2>
          {description ? (
            <p
              className="mt-2 text-sm leading-relaxed text-foreground/90"
              data-testid="app-own-tab-description"
            >
              {description}
            </p>
          ) : null}
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {name} can't be shown inside other pages, so it opens in a new browser tab. Uno Work
            stays open in this one. Next time a click on {name} opens the tab right away.
          </p>
        </div>
        <Button onClick={() => openInNewTab(url)}>
          <ExternalLinkIcon />
          Open {name} in a new tab
        </Button>
      </div>
    );
  }

  // Unknown (the app didn't answer, or an older computer can't check): try.
  return (
    <iframe
      key={`${url}#${reloadKey}`}
      ref={frameRef}
      src={reloadKey === 0 && firstSrc ? firstSrc : url}
      title={name}
      allow={FRAME_ALLOW}
      sandbox={FRAME_SANDBOX}
      referrerPolicy="strict-origin-when-cross-origin"
      className={cn("h-full w-full border-0 bg-background", className)}
    />
  );
}
