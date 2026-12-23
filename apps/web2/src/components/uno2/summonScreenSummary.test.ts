import type { DesktopFrontmostAppInfo } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { buildPillActivePanel } from "./jarvisContract";
import { readCameraSummary, readScreenSummary } from "./summonScreenSummary";

const label = (name: string) => ({ role: "AXButton", name });
// Every macOS permission granted: Accessibility gives the UI list, Screen Recording the picture.
const frontmost = {
  appName: "Preview",
  windowTitle: "chart.png",
  axTree: ["Zoom In", "Zoom Out", "Share", "Markup", "Search"].map(label),
} as unknown as DesktopFrontmostAppInfo;
const screen = { imageBase64: "AAAA", mimeType: "image/jpeg", sourceTitle: "chart.png" };
const seen = "A red line chart falling from 90 to 12";

describe("readScreenSummary", () => {
  it.each(["Что на экране?", "What does the chart on my screen show?", ""])(
    "«%s»: with all permissions on, the picture is read and reaches the bot",
    async (text) => {
      const read = vi.fn(async () => ({ description: seen }));
      const screenSummary = await readScreenSummary({ text, frontmost, screen, describe: read });
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ imageBase64: "AAAA" }));
      const panel = buildPillActivePanel({ frontmost, screenSummary, journal: [] });
      expect(panel?.content_excerpt).toContain(seen);
    },
  );

  it("a phrase that is not about the screen never sends the picture when labels are there", async () => {
    const read = vi.fn(async () => ({ description: seen }));
    const text = "Open my work email";
    const summary = await readScreenSummary({ text, frontmost, screen, describe: read });
    expect(read).not.toHaveBeenCalled();
    expect(summary).toContain("Zoom In");
  });

  it("«это» is not a question about the screen: no reading, no long wait, no note", async () => {
    const read = vi.fn(() => new Promise<never>(() => undefined));
    const input = { text: "Сделай это быстрее", screen, describe: read };
    expect(await readScreenSummary({ ...input, frontmost })).toContain("Zoom In");
    expect(read).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      let summary: string | null | undefined;
      void readScreenSummary({ ...input, frontmost: null }).then((value) => (summary = value));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(summary).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed read is said, with the reason, and keeps the labels", async () => {
    const summary = await readScreenSummary({
      text: "Что на экране?",
      frontmost,
      screen,
      describe: async () => {
        throw new Error("Not enough balance");
      },
    });
    expect(summary).toContain("could not be read: Not enough balance");
    expect(summary).toContain("Zoom In");
  });

  it("a reader that hangs is given up on, not waited for", async () => {
    const summary = await readScreenSummary({
      text: "Look at my screen",
      frontmost: null,
      screen,
      describe: () => new Promise(() => undefined),
      waitMs: 5,
    });
    expect(summary).toContain("took too long");
  });

  it("no picture: only the labels", async () => {
    const summary = await readScreenSummary({
      text: "Что на экране?",
      frontmost,
      screen: null,
      describe: undefined,
    });
    expect(summary).toMatch(/^Zoom In/);
  });

  it("no picture and a known reason: the bot is told, and only when the words are about the screen", async () => {
    const read = (text: string) =>
      readScreenSummary({
        text,
        frontmost,
        screen: null,
        describe: undefined,
        unseen: "Screen Recording is off for Uno Work",
      });
    const asked = await read("Что на экране?");
    expect(asked).toContain("screen was not seen: Screen Recording is off for Uno Work");
    expect(asked).toContain("Zoom In");
    expect(await read("Open my work email")).toMatch(/^Zoom In/);
  });
});

describe("a take with eyes", () => {
  const picture = { imageBase64: "AAAA", mimeType: "image/jpeg", sourceTitle: "Camera" };

  it("reads the screen even when the words don't mention it", async () => {
    const axTree = ["A", "B", "C", "D"].map((name) => ({ role: "AXButton", name }));
    const read = (pointed: boolean) =>
      readScreenSummary({
        text: "Make it bigger",
        frontmost: { appName: "App", axTree } as never,
        screen: picture,
        describe: async () => ({ description: "A button in the corner" }),
        pointed,
      });
    expect(await read(true)).toBe("A button in the corner");
    expect(await read(false)).toBe("A · B · C · D");
  });

  it("says what the camera saw, and says so when it could not be read", async () => {
    const hints: string[] = [];
    const camera = (fail: boolean) =>
      readCameraSummary({
        text: "What is this cable?",
        camera: picture,
        describe: async (input) => {
          hints.push(input.promptHint);
          if (fail) throw new Error("no credit");
          return { description: "A USB-C cable" };
        },
      });
    expect(await camera(false)).toBe("Camera: A USB-C cable");
    expect(hints[0]).toContain("What is this cable?");
    expect(await camera(true)).toContain("Camera: (A photo was taken but could not be read: no credit");
    expect(await readCameraSummary({ text: "", camera: null, describe: undefined })).toBeNull();
  });
});
