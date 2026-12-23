import "../../index.css";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import type { RecordingItem } from "../../screenRecording/pipeline";

/**
 * Done pressed on another screen: the bot's box isn't there, so this sends the recording.
 * The files' way to the computer and the bot's address are stubs; the message is the real one.
 */
const h = vi.hoisted(() => ({
  sent: [] as Array<{ botId: string; input: { text: string } }>,
  sendError: null as Error | null,
  saved: [] as string[],
  saveFails: (_name: string): boolean => false,
  saving: null as Promise<void> | null,
}));
vi.mock("../../uno2/useUno2Data", async (original) => ({
  ...(await original<object>()),
  useBotMutations: () => ({
    sendMessage: {
      mutateAsync: async (message: (typeof h.sent)[number]) => {
        h.sent.push(message);
        if (h.sendError) throw h.sendError;
        return {};
      },
    },
  }),
}));
vi.mock("../../mediaCapture/rawMediaWriter", async (original) => ({
  ...(await original<object>()),
  saveRawMedia: async (_deps: unknown, input: { readonly fileName: string }) => {
    await h.saving;
    if (h.saveFails(input.fileName)) throw new Error("The computer didn't answer.");
    h.saved.push(input.fileName);
    return {
      localPath: `/home/me/Recordings/2026-12/${input.fileName}`,
      driveKey: `Recordings/2026-12/${input.fileName}`,
      shareUrl: "https://example.com/d/one",
    };
  },
}));

const { RecordingAutoSend } = await import("../../screenRecording/RecordingAutoSend");
const { isCapturing } = await import("../../screenRecording/capturing");
const { resetScreenRecordingStoreForTests, useScreenRecordingStore } =
  await import("../../screenRecording/recordingStore");

const jpeg = () => new Blob([new Uint8Array(64)], { type: "image/jpeg" });

function recording(threadKey: string, change: Partial<RecordingItem> = {}): RecordingItem {
  return {
    id: "r1",
    threadKey,
    environmentId: "env-1",
    projectCwd: null,
    mode: "screen",
    name: "Screen recording.mp4",
    mimeType: "video/mp4",
    sizeBytes: 10,
    durationMs: 12_000,
    blob: new Blob(["x"]),
    previewUrl: "blob:x",
    agentParts: [],
    agentCopyMimeType: null,
    hasVoice: true,
    width: 1280,
    height: 720,
    events: [],
    liveFrames: [],
    createdAt: "2026-12-23T04:00:00Z",
    prefilled: false,
    sendWhenReady: true,
    save: {
      status: "done",
      progress: 1,
      error: null,
      localPath: "/home/me/r.mp4",
      driveKey: "Recordings/r.mp4",
      shareUrl: null,
    },
    watch: {
      status: "done",
      error: null,
      speech: "Rename the button",
      visual: "A form",
      timeline: [],
      frames: [
        { t: 1000, reason: "click", blob: jpeg() },
        { t: 5000, reason: "scene", blob: jpeg() },
      ],
    },
    ...change,
  } as RecordingItem;
}

const put = (item: RecordingItem) =>
  useScreenRecordingStore.setState({ items: { [item.threadKey]: item } });
const items = () => useScreenRecordingStore.getState().items;

beforeEach(() => {
  h.sent.length = 0;
  h.saved.length = 0;
  h.sendError = null;
  h.saveFails = () => false;
  h.saving = null;
  localStorage.clear();
  resetScreenRecordingStoreForTests();
});
afterEach(() => cleanup());

describe("a recording for a bot, Done pressed on another screen", () => {
  it("goes with its key frames: each one named where the bot opens it", async () => {
    put(recording("bot:b1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.sent.length).toBe(1);
    const { botId, input } = h.sent[0]!;
    expect(botId).toBe("b1");
    expect(input.text).toContain("Rename the button");
    for (const name of ["recording-frame 0m1.0s click.jpg", "recording-frame 0m5.0s scene.jpg"]) {
      expect(input.text).toContain(`**${name}** (image)`);
      expect(input.text).toMatch(new RegExp(`- Uno Drive: \`Recordings/.*${name}\``));
    }
    expect(input.text).toContain('frames="2"');
    expect(Object.keys(items())).toEqual([]);
  });

  it("promises only the frames that are there", async () => {
    h.saveFails = (name) => name.includes("scene");
    put(recording("bot:b1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.sent.length).toBe(1);
    const { text } = h.sent[0]!.input;
    expect(text).toContain('frames="1"');
    expect(text).toContain("**recording-frame 0m1.0s click.jpg** (image)");
    expect(text).not.toContain("scene");
  });

  it("with no frame saved says nothing about pictures", async () => {
    h.saveFails = () => true;
    put(recording("bot:b1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.sent.length).toBe(1);
    expect(h.sent[0]!.input.text).not.toMatch(/frames=|attached as pictures/);
  });

  it("not sent: it is back in the bot's box, and the page is held until then", async () => {
    h.sendError = new Error("The bot didn't answer.");
    let saved = () => {};
    h.saving = new Promise((resolve) => (saved = resolve));
    put(recording("bot:b1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => Object.keys(items())).toEqual([]);
    expect(isCapturing()).toBe(true);
    saved();
    await expect.poll(() => Object.keys(items())).toEqual(["bot:b1"]);
    expect(h.sent).toHaveLength(1);
    expect(items()["bot:b1"]!.sendWhenReady).toBe(false);
  });

  it("sent: nothing holds the page any more", async () => {
    put(recording("bot:b1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.sent.length).toBe(1);
    await expect.poll(() => isCapturing()).toBe(false);
  });
});
