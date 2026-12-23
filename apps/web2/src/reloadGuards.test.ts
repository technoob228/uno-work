import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // The desktop shell asks the page through `window`; the tests run without one.
  Object.assign(globalThis, { window: globalThis });
});

import { useComposerDropStore } from "./components/chat/chatDrop";
import { useComposerFileHandoffStore } from "./components/computer/composerFileHandoffStore";
import { useBotBoxFiles } from "./components/uno2/botBoxFiles";
import { useComposerDraftStore } from "./composerDraftStore";
import { useVoiceRecordingStore } from "./mediaCapture/voiceRecordingStore";
import { useProjectUploads } from "./projectUploadJobs";
import "./reloadGuards";
import { guardReload, holdReload, reloadLosesWork } from "./reloadHold";
import { useScreenRecordingStore } from "./screenRecording/recordingStore";

/**
 * After an update the page loads again by itself. Whatever lives only in this
 * page until it's sent stops that (23.12: a screen recording was cut).
 */
const idle = useScreenRecordingStore.getState().session;

afterEach(() => {
  useScreenRecordingStore.setState({ session: idle, items: {} });
  useComposerDropStore.setState({ pending: {} });
  useComposerFileHandoffStore.setState({ pending: {} });
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  useProjectUploads.setState({ jobs: [] });
  useBotBoxFiles.setState({ saved: {}, texts: {} });
  useVoiceRecordingStore.setState({ items: {} });
});

/** A draft with one picture; `kept` are the pictures the browser has saved. */
const draftWith = (kept: ReadonlyArray<string>) =>
  useComposerDraftStore.setState({
    draftsByThreadKey: {
      "env:chat": {
        prompt: "",
        terminalContexts: [],
        modelSelectionByProvider: {},
        images: [{ id: "shot" }],
        persistedAttachments: kept.map((id) => ({ id })),
      } as never,
    },
  });

describe("the page doesn't load again by itself", () => {
  it("does when nothing would be lost", () => {
    expect(reloadLosesWork()).toBe(false);
  });

  it.each<[string, () => void]>([
    [
      "the screen is recorded",
      () => useScreenRecordingStore.setState({ session: { ...idle, phase: "recording" } }),
    ],
    [
      "a finished recording waits in the box",
      () => useScreenRecordingStore.setState({ items: { "env:chat": {} as never } }),
    ],
    [
      "a voice message waits in the box",
      () => useVoiceRecordingStore.setState({ items: { "bot:halo": [{} as never] } }),
    ],
    [
      "a file waits in a bot's box",
      () => useBotBoxFiles.setState({ saved: { "bot:halo": [{} as never] } }),
    ],
    [
      "a file was dropped on a chat that isn't open",
      () =>
        useComposerDropStore
          .getState()
          .offer("env:other", { files: [new File([], "a")], chats: [] }),
    ],
    [
      "a file goes from Home to its new chat",
      () => useComposerFileHandoffStore.setState({ pending: { draft: [{} as never] } }),
    ],
    ["a picture in a draft couldn't be kept in the browser", () => draftWith([])],
    [
      "a project is being uploaded",
      () => useProjectUploads.setState({ jobs: [{ status: "uploading" } as never] }),
    ],
  ])("%s", (_what, put) => {
    put();
    expect(reloadLosesWork()).toBe(true);
    // The desktop shell gets the same answer.
    expect(window.__unoReloadLosesWork?.()).toBe(true);
  });

  it("a picture kept in the browser comes back by itself: no reason to wait", () => {
    draftWith(["shot"]);
    expect(reloadLosesWork()).toBe(false);
  });

  it("waits for everything that holds it, each once", () => {
    const file = holdReload();
    const upload = holdReload();
    const unguard = guardReload(() => true);
    file();
    file();
    upload();
    expect(reloadLosesWork()).toBe(true);
    unguard();
    expect(reloadLosesWork()).toBe(false);
  });
});
