import "../../index.css";

import type { DesktopSummonEvent } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { dictationErrorMessage, MIC_DENIED_MESSAGE } from "../../hooks/dictationDraft";
import type { BotAttachment } from "./useBotAttachments";

/**
 * The Quick Bar's eyes in a real page: when a turn takes the window, and that the camera is
 * off whenever the take came to nothing. The desktop app is a stub; the camera is a canvas.
 */

type Dictation = Parameters<typeof import("../../hooks/useDictation").useDictation>[0];
const mic = vi.hoisted(() => ({
  callbacks: null as unknown as Dictation,
  setState: (_state: "idle" | "recording" | "transcribing") => {},
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("../../hooks/useDictation", () => ({
  isDictationSupported: () => true,
  useDictation: (callbacks: Dictation) => {
    const [state, setState] = useState<"idle" | "recording" | "transcribing">("idle");
    mic.callbacks = callbacks;
    mic.setState = setState;
    const { start, stop, cancel } = mic;
    const audioLevelRef = useRef(0);
    return { state, start, stop, cancel, audioLevelRef, canRetry: false, retry() {}, discardRetry() {} };
  },
}));
const turn = vi.hoisted(() => vi.fn(async (_input: Record<string, unknown>) => true));
vi.mock("./useSummonTurn", () => ({ useSummonTurn: () => ({ runJarvisTurn: turn }) }));

// A pasted file is on the computer at once: saving it is useBotAttachments' own work.
vi.mock("./useBotAttachments", async (original) => {
  const actual = await original<typeof import("./useBotAttachments")>();
  return {
    ...actual,
    useBotAttachments: () => {
      const [items, setItems] = useState<readonly BotAttachment[]>([]);
      const add = (files: readonly File[]) => {
        const added = files.map(({ name }) => ({
          id: name,
          name,
          saved: Promise.resolve({
            name,
            localPath: `/home/me/${name}`,
            driveKey: null,
            shareUrl: null,
          }),
        }));
        setItems((prev) => [...prev, ...added]);
        return true;
      };
      return { items, setItems, add, addChat() {}, remove() {} };
    },
  };
});

const { SummonBar } = await import("./SummonBar");

let emit: (event: DesktopSummonEvent) => void = () => {};
const captureScreen = vi.fn(async () => ({
  ok: true as const,
  imageBase64: "AAAA",
  mimeType: "image/jpeg",
  sourceTitle: "Mail",
}));
const setListening = vi.fn(async (_on: boolean) => {});
let cameras: MediaStream[] = [];
const camerasOn = () =>
  cameras.filter((stream) => stream.getTracks().some((track) => track.readyState === "live")).length;

function cameraOn(): MediaStream {
  const canvas = document.createElement("canvas");
  canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
  const stream = canvas.captureStream(5);
  cameras.push(stream);
  return stream;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  cameras = [];
  const listeners = new Set<(event: DesktopSummonEvent) => void>();
  emit = (event) => listeners.forEach((listener) => listener(event));
  const summon = {
    getState: async () => ({
      shortcuts: { toggleShortcut: "ctrl+space", screenShortcut: "ctrl+shift+space", botShortcuts: {} },
      permissions: { microphone: "unknown", screen: "granted", accessibility: "unknown" },
    }),
    captureScreen,
    setListening,
    onEvent: (listener: (event: DesktopSummonEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  // Anything else the bar asks the desktop app for just works.
  const bridge = new Proxy(summon as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : async () => undefined),
  });
  Object.assign(window, { desktopBridge: { summon: bridge } });
  vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(async () => cameraOn());
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { desktopBridge?: unknown }).desktopBridge;
});

async function openBar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <SummonBar />
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(document.querySelector("textarea")).not.toBeNull());
  return screen;
}
const open = (withScreen: boolean) =>
  emit({
    type: "open",
    mode: "voice",
    botId: null,
    triggeredAtMs: Date.now(),
    ...(withScreen ? { withScreen: true } : {}),
  });

async function say(words: string) {
  await userEvent.fill(document.querySelector("textarea")!, words);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
  return turn.mock.calls[0]![0];
}

describe("the first key and typing", () => {
  it("«это», «вот» and «here» don't take the window; naming the screen does", async () => {
    await openBar();
    open(false);
    expect(await say("Почини это вот тут, look here")).toMatchObject({ screen: null, pointed: false });
    expect(captureScreen).not.toHaveBeenCalled();
    turn.mockClear();
    expect(await say("Что у меня на экране?")).toMatchObject({ screen: { sourceTitle: "Mail" } });
    expect(cameras).toHaveLength(0);
  });

  it("whoever turned 'Sees your screen' off keeps it off", async () => {
    localStorage.setItem("uno-work:summon:sees-screen", "0");
    await openBar();
    expect(await say("Что у меня на экране?")).toMatchObject({ screen: null });
    expect(captureScreen).not.toHaveBeenCalled();
  });
});

describe("the camera goes off when the take came to nothing", () => {
  const start = async () => {
    await openBar();
    open(true);
    await vi.waitFor(() => expect(camerasOn()).toBe(1));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-testid=summon-camera]")).not.toBeNull(),
    );
  };
  const off = async () => {
    await vi.waitFor(() => expect(camerasOn()).toBe(0));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-testid=summon-camera]")).toBeNull(),
    );
  };

  it.each([
    ["silence", "No speech was recognized."],
    ["a refused microphone", "Microphone access was denied."],
    ["a failed transcript", "The speech service didn't answer."],
  ])("%s", async (_what, message) => {
    await start();
    mic.callbacks.onError(message, null);
    await off();
    // The desktop app hears that nobody is talking: the next press starts a new take.
    expect(setListening).toHaveBeenLastCalledWith(false);
    // And what the eyes saw doesn't slip into the next words.
    captureScreen.mockClear();
    await userEvent.keyboard("{Escape}"); // "not now" to the microphone's permission, if it asks
    expect(await say("Посчитай, сколько будет два плюс два")).toMatchObject({ screen: null });
  });

  it("silence is not a refused microphone: nothing asks for the permission", async () => {
    await start();
    mic.callbacks.onError(dictationErrorMessage("No speech was recognized."), null);
    await off();
    expect(document.querySelector("[data-testid=summon-permission]")).toBeNull();
    mic.callbacks.onError(MIC_DENIED_MESSAGE, null);
    await vi.waitFor(() =>
      expect(document.querySelector("[data-testid=summon-permission]")).not.toBeNull(),
    );
  });

  it("the key pressed again before the microphone started", async () => {
    await start();
    emit({ type: "ptt-release" });
    await off();
    expect(mic.stop).toHaveBeenCalled();
  });

  it("a camera that wakes up after that is stopped at once", async () => {
    let wake = () => {};
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(async () => {
      await new Promise<void>((resolve) => (wake = resolve));
      return cameraOn();
    });
    await openBar();
    open(true);
    emit({ type: "ptt-release" });
    wake();
    await vi.waitFor(() => expect(cameras).toHaveLength(1));
    await off();
  });

  it("Retry of a failed take sends what it had seen, with the camera already off", async () => {
    await start();
    mic.setState("recording");
    await vi.waitFor(() => expect(setListening).toHaveBeenCalledWith(true));
    emit({ type: "ptt-release" });
    mic.callbacks.onError("The speech service didn't answer.", () => {});
    mic.setState("idle");
    await off();
    mic.callbacks.onTranscript("Что это за кабель?", null);
    await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    expect(turn.mock.calls[0]![0]).toMatchObject({ pointed: true, screen: { sourceTitle: "Mail" } });
  });
});

describe("a screenshot pasted into the bar goes with the words", () => {
  const thumbnail = () => document.querySelector("[data-testid=summon-attachments]");
  const paste = async () => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["x"], "broken-page.png", { type: "image/png" }));
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
    await vi.waitFor(() => expect(thumbnail()).not.toBeNull());
  };
  const recording = async () => {
    mic.setState("recording");
    await vi.waitFor(() => expect(setListening).toHaveBeenCalledWith(true));
  };
  const sent = async () => {
    await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(thumbnail()).toBeNull());
    return turn.mock.calls[0]![0];
  };
  const withFile = {
    text: expect.stringMatching(/^Fix this page[^]*broken-page\.png/),
    forceBotDirect: true,
  };

  it("typed", async () => {
    await openBar();
    open(false);
    await paste();
    await say("Fix this page");
    expect(await sent()).toMatchObject({ ...withFile, screen: null });
  });

  it("typed while the bar looks at the screen: the window goes too", async () => {
    await openBar();
    open(true);
    await paste();
    await say("Fix this page");
    expect(await sent()).toMatchObject({
      ...withFile,
      pointed: true,
      screen: { sourceTitle: "Mail" },
    });
  });

  it("said while holding the shortcut", async () => {
    await openBar();
    open(false);
    await paste();
    await recording();
    emit({ type: "ptt-release" });
    mic.setState("idle");
    mic.callbacks.onTranscript("Fix this page", null);
    expect(await sent()).toMatchObject({ ...withFile, screen: null });
  });

  it("said, then Enter", async () => {
    await openBar();
    open(false);
    await paste();
    await recording();
    document.querySelector("textarea")!.focus();
    await userEvent.keyboard("{Enter}");
    expect(mic.stop).toHaveBeenCalled();
    mic.setState("idle");
    mic.callbacks.onTranscript("Fix this page", null);
    expect(await sent()).toMatchObject(withFile);
  });

  it("said with the screen shortcut: the window goes too", async () => {
    await openBar();
    open(true);
    await paste();
    await recording();
    emit({ type: "ptt-release" });
    mic.setState("idle");
    mic.callbacks.onTranscript("Fix this page", null);
    expect(await sent()).toMatchObject({
      ...withFile,
      pointed: true,
      screen: { sourceTitle: "Mail" },
    });
  });

  it("heard only on Retry", async () => {
    await openBar();
    open(true);
    await paste();
    await recording();
    emit({ type: "ptt-release" });
    mic.callbacks.onError("The speech service didn't answer.", () => {});
    mic.setState("idle");
    await vi.waitFor(() => expect(camerasOn()).toBe(0));
    expect(thumbnail()).not.toBeNull();
    mic.callbacks.onTranscript("Fix this page", null);
    expect(await sent()).toMatchObject({
      ...withFile,
      pointed: true,
      screen: { sourceTitle: "Mail" },
    });
  });

  it("not sent: the words are in the box and the screenshot is back", async () => {
    turn.mockResolvedValueOnce(false);
    await openBar();
    open(false);
    await paste();
    await recording();
    emit({ type: "ptt-release" });
    mic.setState("idle");
    mic.callbacks.onTranscript("Fix this page", null);
    await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.querySelector("textarea")!.value).toBe("Fix this page"));
    await vi.waitFor(() => expect(thumbnail()).not.toBeNull());
  });
});
