import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ screen: {} }));

import {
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
