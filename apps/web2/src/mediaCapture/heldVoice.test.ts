import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RecordedAudioClip } from "../hooks/useDictation";
import { heldVoiceOf, saveHeldVoice, saveVoiceMessage, useHeldVoice } from "./heldVoice";
import {
  configureVoiceRecordingRuntime,
  resetVoiceRecordingStoreForTests,
  useVoiceRecordingStore,
} from "./voiceRecordingStore";

const writeFile = vi.fn(async () => ({}));
let ids = 0;

const clip = (): RecordedAudioClip => ({
  audioBase64: "",
  mimeType: "audio/wav",
  fileName: "dictation.wav",
  blob: new Blob([new Uint8Array(64)], { type: "audio/wav" }),
  startedAtIso: "2026-12-24T09:00:00.000Z",
  endedAtIso: "2026-12-24T09:00:04.000Z",
  durationMs: 4_000,
});
const target = { threadKey: "chat", environmentId: "env", projectCwd: "/home/maya/bakery" };
const attached = () => useVoiceRecordingStore.getState().items["chat"] ?? [];
const { hold, settle } = useHeldVoice.getState();

beforeEach(() => {
  writeFile.mockClear();
  useHeldVoice.setState({ boxes: {} });
  resetVoiceRecordingStoreForTests();
  configureVoiceRecordingRuntime({
    deps: () => ({
      homePath: async () => "/home/maya",
      readFile: async () => ({ content: "", encoding: "utf8" as const }),
      writeFile,
      driveState: async () => ({
        available: false,
        message: null,
        bucketId: null,
        usedBytes: 0,
        quotaBytes: 0,
      }),
      copyToCloud: async () => ({ files: 0, skipped: [] }),
      shareCreate: async () => ({ url: "" }),
      removePaths: async () => ({}),
    }),
    createObjectUrl: () => "blob:x",
    revokeObjectUrl: () => {},
    newId: () => `v${++ids}`,
  });
});

describe("the recording of a dictation", () => {
  it("is written nowhere and attached to nothing by itself", () => {
    hold("chat", clip(), "words");
    expect(attached()).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("saved: every take since the last message is a file and goes with the message", async () => {
    hold("chat", clip(), "words");
    hold("chat", clip(), "words");
    saveHeldVoice("chat", target);
    expect(heldVoiceOf("chat")).toEqual([]);
    expect(attached()).toHaveLength(2);
    await vi.waitFor(() =>
      expect(attached().every((item) => item.localPath !== null && item.inProject)).toBe(true),
    );
  });

  it("still being heard is not saved yet", () => {
    hold("chat", clip(), "pending");
    saveHeldVoice("chat", target);
    expect(attached()).toEqual([]);
    expect(heldVoiceOf("chat")).toHaveLength(1);
  });

  it("is known by its sound: a copy made for Retry settles the same one", () => {
    const first = clip();
    hold("chat", first, "failed");
    settle({ ...first }, "words");
    expect(heldVoiceOf("chat")[0]!.heard).toBe("words");
  });
});

describe("Send", () => {
  it("on speech that never became words, with nothing typed: the recording is the message", () => {
    hold("chat", clip(), "failed");
    saveVoiceMessage("chat", " ", target);
    expect(attached()).toHaveLength(1);
    expect(heldVoiceOf("chat")).toEqual([]);
  });

  it("with words in the box takes no recording, and the unheard one stays", () => {
    hold("chat", clip(), "failed");
    hold("chat", clip(), "words");
    saveVoiceMessage("chat", "Ship it", target);
    expect(attached()).toEqual([]);
    expect(heldVoiceOf("chat")).toHaveLength(2);
  });

  it("on words the person erased sends no recording of them", () => {
    hold("chat", clip(), "words");
    saveVoiceMessage("chat", "", target);
    expect(attached()).toEqual([]);
  });
});
