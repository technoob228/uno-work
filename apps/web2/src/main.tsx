import React from "react";
import { Button } from "./components/ui/button";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./components/ui/dialog";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { createHashHistory, createBrowserHistory } from "@tanstack/react-router";

import "@xterm/xterm/css/xterm.css";
import "./assets/fonts/dm-sans.css";
import "./index.css";

import { isElectron } from "./env";
import { getRouter } from "./router";
import { APP_DISPLAY_NAME } from "./branding";
import { handleUncaughtRenderError } from "./fatalRecovery";
import { installPreloadErrorReload } from "./staleBundle";
import { isWindowFirst } from "./windowFirst/hands";
import { installServerFetch } from "./windowFirst/serverFetch";
import { syncDocumentWindowControlsOverlayClass } from "./lib/windowControlsOverlay";
import { syncDocumentFullscreenClass } from "./lib/windowFullscreen";
import { BotShortcutPickerControl } from "./components/uno2/BotShortcutSection";
import { registerBotShortcutPicker } from "./components/uno2/BotShortcutSlot";
import { DEMO, DEMO_ASSIST, DEMO_LOOM } from "./demo/demoFlag";
import { createDemoHashHistory } from "./demo/demoHistory";

// Demo mode (?demo=w0138): computers answered in the page from fixtures,
// plus the "what to look at" panel and the variant switcher. Loaded only with the parameter.
const DemoPanelLazy = React.lazy(() =>
  DEMO_LOOM
    ? import("./demo/loom/LoomDemoPanel")
    : // The assistants base (VITE_DEMO=assist) has its own card: the account's state and scenes.
      DEMO_ASSIST
      ? import("./demo/assist/AssistPanel")
      : import("./demo/DemoPanel"),
);
if (DEMO) {
  const { startDemo } = await import("./demo/demoBoot");
  await startDemo();
  if (DEMO_LOOM) {
    const { startLoomDemo } = await import("./demo/loom/loomDemo");
    startLoomDemo();
  }
}

// A tab still on the previous bundle asks for chunks that are gone after an
// update: reload once into the current one instead of a broken screen.
installPreloadErrorReload();
// "Window first": the desktop window may open before the computer's server.
installServerFetch();
// Whatever the shell was copying here, the person's own words come next
// (UNFINISHED_KEY in apps/desktop/src/windowFirst/pageStorage.ts).
if (isWindowFirst()) localStorage.removeItem("uno:window-first:carrying");

// Electron loads the app from a file-backed shell, so hash history avoids path resolution issues.
// The demo's route is in the hash too; its page query is the demo's world.
const history = isElectron
  ? createHashHistory()
  : DEMO
    ? createDemoHashHistory()
    : createBrowserHistory();

const router = getRouter(history);

if (isElectron) {
  syncDocumentWindowControlsOverlayClass();
  syncDocumentFullscreenClass();
  registerBotShortcutPicker(BotShortcutPickerControl);
}

function FirstEnableDialog() {
  const [open, setOpen] = React.useState(true);
  const close = () => {
    setOpen(false);
    void window.desktopBridge?.uno2?.acknowledgeFirstEnable().catch(() => undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete("uno2First");
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Welcome to Uno Work 2.0</DialogTitle>
          <DialogDescription>
            To return to classic Uno Work, open Settings → Advanced, choose Switch back and restart the app. If Advanced is hidden, turn on Dev mode in Settings.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter><Button onClick={close}>Continue</Button></DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

document.title = APP_DISPLAY_NAME;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement, {
  // Never leave a blank page when a render error escapes every boundary.
  onUncaughtError: handleUncaughtRenderError,
}).render(
  <React.StrictMode>
    <RouterProvider router={router} />
    {window.desktopBridge?.uno2 && new URLSearchParams(window.location.search).get("uno2First") === "1"
      ? <FirstEnableDialog /> : null}
    {DEMO ? (
      <React.Suspense fallback={null}>
        <DemoPanelLazy router={router} />
      </React.Suspense>
    ) : null}
  </React.StrictMode>,
);
