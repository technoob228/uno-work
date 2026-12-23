import "../../index.css";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { resetQueuedMessageSenderForTests } from "../../queuedMessageSender";
import { useQueuedMessageStore } from "../../queuedMessageStore";
import { TransportConnectionLostError } from "../../rpc/transportError";
import type { RecordingItem } from "../../screenRecording/pipeline";
import { useStore } from "../../store";
import { toastManager } from "../ui/toast";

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
  turns: [] as Array<{ environmentId: string; command: any }>,
  turnError: null as Error | null,
  linkUp: true,
  navigated: [] as unknown[],
  toasts: [] as any[],
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useNavigate: () => async (to: unknown) => void h.navigated.push(to),
}));
vi.mock("../../outbox/outboxFlusher", async () => {
  const { TransportConnectionLostError } = await import("../../rpc/transportError");
  return {
    isEnvironmentLinkUp: () => h.linkUp,
    isEnvironmentLinkKnownDown: () => !h.linkUp,
    isConnectionShapedSendError: (error: unknown) => error instanceof TransportConnectionLostError,
  };
});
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
const { configureRecordingRuntime, resetScreenRecordingStoreForTests, useScreenRecordingStore } =
  await import("../../screenRecording/recordingStore");

const jpeg = () => new Blob([new Uint8Array(64)], { type: "image/jpeg" });

let made = 0;
function recording(threadKey: string, change: Partial<RecordingItem> = {}): RecordingItem {
  return {
    id: `r${++made}`,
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

/** A work chat of env-1 as the chat list knows it. */
function chat(change: { status?: string; error?: string | null } = {}) {
  const status = change.status ?? "ready";
  const shell = {
    id: "thread-1",
    title: "Landing page",
    error: change.error ?? null,
    archivedAt: null,
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
  };
  const summary = {
    id: "thread-1",
    session: { provider: "claudeAgent", status, orchestrationStatus: status, updatedAt: "" },
    latestTurn: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  useStore.setState({
    environmentStateById: {
      "env-1": {
        ...useStore.getInitialState().environmentStateById["env-1"],
        threadShellById: { "thread-1": shell },
        sidebarThreadSummaryById: { "thread-1": summary },
      },
    } as never,
  });
}
const titles = () => h.toasts.map((toast) => toast.title);
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

beforeEach(() => {
  h.sent.length = 0;
  h.saved.length = 0;
  h.turns.length = 0;
  h.turnError = null;
  h.linkUp = true;
  h.navigated.length = 0;
  h.toasts.length = 0;
  vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    h.toasts.push(toast);
    return "toast";
  });
  __setEnvironmentApiOverrideForTests(
    "env-1" as never,
    {
      orchestration: {
        dispatchCommand: async (command: unknown) => {
          h.turns.push({ environmentId: "env-1", command });
          if (h.turnError) throw h.turnError;
          return { sequence: 1 };
        },
      },
    } as never,
  );
  resetQueuedMessageSenderForTests();
  useQueuedMessageStore.setState({ queuesByThreadKey: {} });
  useStore.setState({ environmentStateById: {} });
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  h.sendError = null;
  h.saveFails = () => false;
  h.saving = null;
  localStorage.clear();
  resetScreenRecordingStoreForTests();
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  __resetEnvironmentApiOverridesForTests();
});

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

describe("the desktop's window while a recording isn't out yet", () => {
  afterEach(() => void delete window.desktopBridge);
  it("is kept until the recording is sent, then closes as ever", async () => {
    const kept: boolean[] = [];
    window.desktopBridge = {
      keepWindowForRecording: async (on: boolean) => void kept.push(on),
    } as never;
    let saved = () => {};
    h.saving = new Promise((resolve) => (saved = resolve));
    await render(<RecordingAutoSend />);
    expect(kept).toEqual([false]);
    const { session } = useScreenRecordingStore.getState();
    useScreenRecordingStore.setState({ session: { ...session, phase: "recording" } });
    await expect.poll(() => kept).toEqual([false, true]);
    useScreenRecordingStore.setState({ session, items: { "bot:b1": recording("bot:b1") } });
    await expect.poll(() => items()).toEqual({});
    await settled();
    expect(kept).toEqual([false, true]);
    saved();
    await expect.poll(() => kept).toEqual([false, true, false]);
    expect(h.sent).toHaveLength(1);
  });
});

describe("a recording for a work chat, Done pressed on another screen", () => {
  it("starts the chat's turn: the person's words and the key frames as pictures", async () => {
    chat();
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.turns.length).toBe(1);
    const { environmentId, command } = h.turns[0]!;
    expect(environmentId).toBe("env-1");
    expect(command).toMatchObject({
      type: "thread.turn.start",
      threadId: "thread-1",
      modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    expect(command.message.text).toContain("Rename the button");
    expect(command.message.text).toContain('frames="2"');
    expect(command.message.attachments).toHaveLength(2);
    expect(command.message.attachments[0]).toMatchObject({
      type: "image",
      name: "recording-frame 0m1.0s click.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 64,
    });
    expect(command.message.attachments[0].dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    await expect.poll(() => isCapturing()).toBe(false);
    expect(items()).toEqual({});
  });

  it("the agent is at work there: waits for it and says so once, then goes", async () => {
    chat({ status: "running" });
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await settled();
    expect(h.turns).toEqual([]);
    expect(items()["thread-1"]!.sendWhenReady).toBe(true);
    expect(titles()).toEqual(["Your recording goes when the agent is done"]);
    chat();
    await expect.poll(() => h.turns.length).toBe(1);
    expect(h.toasts).toHaveLength(1);
  });

  it("a message waits in Up next: that one goes first", async () => {
    chat();
    useQueuedMessageStore.getState().enqueue("env-1:thread-1", "And the footer");
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await settled();
    expect(h.turns).toEqual([]);
    expect(items()["thread-1"]!.sendWhenReady).toBe(true);
  });

  it("the person has something in that chat's box: Send is theirs", async () => {
    chat();
    useComposerDraftStore
      .getState()
      .setPrompt({ environmentId: "env-1", threadId: "thread-1" } as never, "Half a thought");
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => items()["thread-1"]!.sendWhenReady).toBe(false);
    expect(h.turns).toEqual([]);
    expect(titles()).toEqual(["Your recording waits in the chat"]);
    h.toasts[0].actionProps.onClick();
    expect(h.navigated).toEqual([
      {
        to: "/$environmentId/$threadId",
        params: { environmentId: "env-1", threadId: "thread-1" },
      },
    ]);
  });

  it("the link dropped under it: tried again as the same message", async () => {
    chat();
    h.turnError = new TransportConnectionLostError("gone");
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => h.turns.length).toBe(1);
    await expect.poll(() => items()["thread-1"]?.sendWhenReady).toBe(true);
    expect(h.toasts).toEqual([]);
    h.turnError = null;
    await expect.poll(() => h.turns.length, { timeout: 6_000 }).toBe(2);
    const [first, second] = h.turns.map((turn) => turn.command);
    expect(second.commandId).toBe(first.commandId);
    expect(second.message.messageId).toBe(first.message.messageId);
    await expect.poll(() => items()).toEqual({});
  });

  it("the computer refused it: it is back in the chat's box, and the person is told", async () => {
    chat();
    h.turnError = new Error("The chat was deleted.");
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => titles()).toEqual(["Recording not sent"]);
    expect(items()["thread-1"]!.sendWhenReady).toBe(false);
    await settled();
    expect(h.turns).toHaveLength(1);
  });

  it("a new chat with nothing sent yet: goes when it is opened, one press away", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadKey: {
        "draft-1": { threadId: "thread-1", environmentId: "env-1", projectId: "p1" },
      } as never,
    });
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => titles()).toEqual(["Your recording is ready"]);
    expect(items()["thread-1"]!.sendWhenReady).toBe(true);
    h.toasts[0].actionProps.onClick();
    expect(h.navigated).toEqual([{ to: "/draft/$draftId", params: { draftId: "draft-1" } }]);
  });
});

describe("its chat was deleted meanwhile", () => {
  it("nothing waits for it, and the person is told where the recording is", async () => {
    chat();
    const environment = useStore.getState().environmentStateById["env-1"]!;
    useStore.setState({
      environmentStateById: {
        "env-1": {
          ...environment,
          bootstrapComplete: true,
          threadShellById: {},
          sidebarThreadSummaryById: {},
        },
      },
    });
    configureRecordingRuntime({
      deps: () => ({}),
      revokeObjectUrl: () => {},
    } as never);
    put(recording("thread-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => titles()).toEqual(["Recording not sent: its chat was deleted"]);
    expect(h.toasts[0].description).toContain("/home/me/r.mp4");
    expect(items()).toEqual({});
    expect(h.turns).toEqual([]);
  });
});

describe("a recording made on Home, Done pressed on another screen", () => {
  it("still goes by itself on Home, and the person is told where, once", async () => {
    put(recording("home:env-1"));
    await render(<RecordingAutoSend />);
    await expect.poll(() => titles()).toEqual(["Your recording is ready"]);
    expect(items()["home:env-1"]!.sendWhenReady).toBe(true);
    // Something else in the store changes: not told again.
    put({ ...items()["home:env-1"]!, meetingFolder: "Meetings/one" });
    await settled();
    expect(h.toasts).toHaveLength(1);
    h.toasts[0].actionProps.onClick();
    expect(h.navigated).toEqual([{ to: "/" }]);
  });

  it("not seen or heard in full: waits on Home for the person", async () => {
    const item = recording("home:env-1");
    put({ ...item, watch: { ...item.watch, missed: ["0:05-0:09"] } });
    await render(<RecordingAutoSend />);
    await expect.poll(() => titles()).toEqual(["Your recording waits on Home"]);
    expect(items()["home:env-1"]!.sendWhenReady).toBe(false);
  });
});
