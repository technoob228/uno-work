import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
  return {
    screen: Object.assign(new EventEmitter(), {
      getDisplayMatching: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    }),
  };
});

import type { BrowserWindow } from "electron";

import {
  createRecordingBarWindows,
  isRecordingBarRequest,
  readRecordingBarSize,
  recordingBarBounds,
} from "./recordingBarWindow.ts";

describe("the recording bar's window", () => {
  it("is the only window a page may open", () => {
    const ok = { url: "about:blank", frameName: "uno-recording-bar" };
    expect(isRecordingBarRequest(ok)).toBe(true);
    expect(isRecordingBarRequest({ ...ok, url: "https://example.com" })).toBe(false);
    expect(isRecordingBarRequest({ ...ok, frameName: "" })).toBe(false);
  });

  it("sits at the top centre of its display, a second one too", () => {
    const second = { x: 1920, y: 25, width: 1280, height: 775 };
    expect(recordingBarBounds(second, { width: 320, height: 48 })).toEqual({
      x: 1920 + 480,
      y: 35,
      width: 320,
      height: 48,
    });
  });

  it("never leaves the display, however large the page's zoom makes it", () => {
    const small = { x: 0, y: 0, width: 600, height: 400 };
    const bounds = recordingBarBounds(small, { width: 5_000, height: 5_000 });
    expect(bounds.x).toBe(0);
    expect(bounds.width).toBe(600);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(400);
  });

  it("is exactly as large as the bar the page measured, zoom counted", () => {
    expect(readRecordingBarSize({ width: 228.4, height: 46 }, 1)).toEqual({
      width: 229,
      height: 46,
    });
    expect(readRecordingBarSize({ width: 200, height: 46 }, 1.5)).toEqual({
      width: 300,
      height: 69,
    });
    for (const wrong of [null, "10", {}, { width: 0, height: 46 }, { width: NaN, height: 1 }]) {
      expect(readRecordingBarSize(wrong, 1)).toBeNull();
    }
  });
});

/** As much of an Electron window as the bar and its page need. */
class FakeWindow extends EventEmitter {
  visible = true;
  fullScreen = false;
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), {
    setBackgroundThrottling: () => {},
    setWindowOpenHandler: () => {},
    getZoomFactor: () => 1,
  });
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isFullScreen = () => this.fullScreen;
  setFullScreen = (on: boolean) => void (this.fullScreen = on);
  hide = () => void (this.visible = false);
  show = () => void (this.visible = true);
  showInactive = this.show;
  getBounds = () => ({ x: 0, y: 0, width: 1, height: 1 });
  setBounds = () => {};
  setAlwaysOnTop = () => {};
  setVisibleOnAllWorkspaces = () => {};
  setContentProtection = () => {};
  moveTop = () => {};
  destroy = () => {
    this.destroyed = true;
    this.emit("closed");
  };
}
const fake = () => {
  const window = new FakeWindow();
  return { window, asWindow: window as unknown as BrowserWindow };
};

describe("closing the window that records", () => {
  let cleanUp = () => {};
  afterEach(() => cleanUp());
  function record(platform: NodeJS.Platform) {
    const bars = createRecordingBarWindows(platform);
    const [page, bar] = [fake(), fake()];
    bars.adopt(bar.asWindow, page.asWindow);
    cleanUp = () => bar.window.destroy();
    return { bars, page, bar };
  }

  it("while recording puts it out of sight: the recording and its bar stay", () => {
    const { bars, page, bar } = record("darwin");
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(true);
    expect(page.window.visible).toBe(false);
    expect(bar.window.destroyed).toBe(false);
    // On a Mac the Dock brings it back: Done doesn't throw it over the person's app.
    bar.window.destroy();
    expect(page.window.visible).toBe(false);
  });

  it("closes as ever with nothing recorded", () => {
    const { bars, page, bar } = record("darwin");
    bar.window.destroy();
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(false);
    expect(page.window.visible).toBe(true);
  });

  it("after Done stays until the recording is saved and sent", () => {
    const { bars, page, bar } = record("darwin");
    bars.keep(page.window.webContents as never, true);
    bar.window.destroy();
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(true);
    bars.keep(page.window.webContents as never, false);
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(false);
  });

  it("leaves full screen first: a hidden full-screen window is a black one", () => {
    const { bars, page } = record("darwin");
    page.window.fullScreen = true;
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(true);
    expect(page.window.visible).toBe(true);
    page.window.emit("leave-full-screen");
    expect(page.window.visible).toBe(false);
  });

  it("without a Dock comes back by itself when the recording ends", () => {
    const { bars, page, bar } = record("win32");
    bars.keep(page.window.webContents as never, true);
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(true);
    bar.window.destroy();
    expect(page.window.visible).toBe(true);
    expect(bars.putAwayInsteadOfClosing(page.asWindow)).toBe(false);
  });
});

describe("the main window", () => {
  it("asks the recording before it closes, except when the app quits", () => {
    const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    const handler = main.slice(main.indexOf('window.on("close", (event) => {'));
    expect(handler.slice(0, 400)).toMatch(
      /!uno2Lifetime \|\| isQuitting \|\| modeRestart\.closing\(\)[\s\S]*putAwayInsteadOfClosing\(window\)[\s\S]*preventDefault/,
    );
  });
});
