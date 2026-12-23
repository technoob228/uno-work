/**
 * The recording bar (Pause, Done, Discard) in a window of its own: it floats
 * over every app, over full-screen ones and on every desktop, so the recording
 * can always be ended where the person is.
 *
 * The page that records opens it with `window.open("about:blank", NAME)` and
 * draws the bar into it, so there is no second copy of the state and no IPC:
 * a click there is a click in the page. This module only allows that one
 * window, keeps it on top and places it.
 */
import {
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type HandlerDetails,
  type Rectangle,
  screen,
} from "electron";

/** The same name as in apps/web2/src/screenRecording/recordingBarWindow.ts. */
export const RECORDING_BAR_FRAME_NAME = "uno-recording-bar";

const START_SIZE = { width: 320, height: 48 } as const;
const MAX_SIZE = { width: 720, height: 160 } as const;
const TOP_GAP = 10;
const KEEP_ON_TOP_MS = 700;

export function isRecordingBarRequest(details: Pick<HandlerDetails, "url" | "frameName">): boolean {
  return details.frameName === RECORDING_BAR_FRAME_NAME && details.url === "about:blank";
}

/** Top centre of the display's free area, inside it whatever the bar's size is. */
export function recordingBarBounds(
  workArea: Rectangle,
  size: { readonly width: number; readonly height: number },
): Rectangle {
  const width = Math.min(Math.max(1, Math.round(size.width)), MAX_SIZE.width, workArea.width);
  const height = Math.min(Math.max(1, Math.round(size.height)), MAX_SIZE.height, workArea.height);
  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + Math.min(TOP_GAP, workArea.height - height),
  };
}

export function recordingBarWindowOptions(
  platform: NodeJS.Platform,
): BrowserWindowConstructorOptions {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  return {
    ...recordingBarBounds(workArea, START_SIZE),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // The person's app keeps the keyboard, and the first click already counts.
    focusable: false,
    acceptFirstMouse: true,
    // A panel is the one kind of window macOS shows over a full-screen app.
    ...(platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: { backgroundThrottling: false },
  };
}

export interface RecordingBarWindows {
  /** The bar's window: other code that walks all windows skips it. */
  readonly isBar: (win: BrowserWindow) => boolean;
  /** A bar is up: the page that records must not be slowed down behind other apps. */
  readonly isOpen: () => boolean;
  readonly adopt: (bar: BrowserWindow, page: BrowserWindow) => void;
}

export function createRecordingBarWindows(platform: NodeJS.Platform): RecordingBarWindows {
  const bars = new Set<BrowserWindow>();

  const adopt = (bar: BrowserWindow, page: BrowserWindow) => {
    bars.add(bar);
    page.webContents.setBackgroundThrottling(false);

    const contents = bar.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());

    let size: { width: number; height: number } = START_SIZE;
    let display = screen.getDisplayMatching(bar.getBounds());
    let draggedByPerson = false;
    const place = () => bar.setBounds(recordingBarBounds(display.workArea, size));
    // The page says how big the bar is (window.resizeTo); where it goes is decided here.
    contents.on("content-bounds-updated", (event, bounds) => {
      event.preventDefault();
      if (bar.isDestroyed()) return;
      size = { width: bounds.width, height: bounds.height };
      if (draggedByPerson) {
        const at = bar.getBounds();
        bar.setBounds({
          ...recordingBarBounds(display.workArea, size),
          x: at.x,
          y: at.y,
        });
      } else {
        place();
      }
      if (!bar.isVisible()) bar.showInactive();
    });
    // Only the person's own drag says "will-move".
    bar.on("will-move", () => {
      draggedByPerson = true;
    });

    bar.setAlwaysOnTop(true, "screen-saver");
    if (platform === "darwin") {
      bar.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    // Not in the video (where the system can leave a window out).
    if (platform !== "linux") bar.setContentProtection(true);

    // It goes where the pointer is: the other display, unless the person put it somewhere.
    let seenOn = display.id;
    const timer = setInterval(() => {
      if (bar.isDestroyed()) return;
      if (platform !== "darwin" && bar.isVisible()) bar.moveTop();
      const now = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (!draggedByPerson && now.id !== display.id && now.id === seenOn) {
        display = now;
        place();
      }
      seenOn = now.id;
    }, KEEP_ON_TOP_MS);
    const onDisplayChange = () => {
      if (bar.isDestroyed()) return;
      display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      draggedByPerson = false;
      place();
    };
    screen.on("display-removed", onDisplayChange);
    screen.on("display-metrics-changed", onDisplayChange);

    const drop = () => {
      if (!bar.isDestroyed()) bar.destroy();
    };
    // The recording lives in the page: gone or reloaded, there is nothing to end.
    const onPageNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) drop();
    };
    page.webContents.on("did-start-navigation", onPageNavigation);
    page.webContents.on("render-process-gone", drop);
    page.once("closed", drop);

    bar.once("closed", () => {
      bars.delete(bar);
      clearInterval(timer);
      screen.off("display-removed", onDisplayChange);
      screen.off("display-metrics-changed", onDisplayChange);
      if (page.isDestroyed()) return;
      page.off("closed", drop);
      page.webContents.off("did-start-navigation", onPageNavigation);
      page.webContents.off("render-process-gone", drop);
      page.webContents.setBackgroundThrottling(true);
    });
  };

  return { isBar: (win) => bars.has(win), isOpen: () => bars.size > 0, adopt };
}
