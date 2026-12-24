import "../../index.css";

import type { UnoTranscribeStreamEvent } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

/** The microphone and the computer are stubs; the recording's way is the real one. */
const h = vi.hoisted(() => ({
  say: (_event: unknown) => {},
  whole: [] as Array<string | Error>,
}));
vi.mock("../../hooks/pcmCapture", async (original) => {
  const actual = await original<typeof import("../../hooks/pcmCapture")>();
  return {
    ...actual,
    isPcmCaptureSupported: () => true,
    startPcmDictationCapture: async (options: { onLevel?: (level: number) => void }) => {
      options.onLevel?.(0.5);
      const sound = {
        pcmChunks: [new Uint8Array(3_200)],
        sampleRate: 16_000,
        durationMs: 4_000,
        maxPeak: 0.5,
      };
      return { startedAt: Date.now(), stop: () => sound, cancel: () => {} };
    },
  };
});
vi.mock("../../localApi", () => ({
  ensureLocalApi: () => ({}),
  readLocalApi: () => ({
    server: {
      streamTranscribeAudio: (_: unknown, onEvent: (event: UnoTranscribeStreamEvent) => void) =>
        new Promise<void>((resolve) => {
          h.say = (event) => {
            onEvent(event as UnoTranscribeStreamEvent);
            const { type } = event as UnoTranscribeStreamEvent;
            if (type === "done" || type === "error") resolve();
          };
        }),
      sendTranscribeAudioChunk: async () => ({}),
      stopTranscribeAudioStream: async () => ({}),
      transcribeAudio: async () => {
        const heard = h.whole.shift();
        if (heard instanceof Error) throw heard;
        return { text: heard ?? "" };
      },
    },
  }),
}));

const { heldVoiceOf, saveVoiceMessage, useHeldVoice } =
  await import("../../mediaCapture/heldVoice");
const { useComposerDictation } = await import("../../mediaCapture/useComposerDictation");
const { resetVoiceRecordingStoreForTests, useVoiceRecordingStore } =
  await import("../../mediaCapture/voiceRecordingStore");

const saved = vi.fn();
const realRecordClip = useVoiceRecordingStore.getState().recordClip;
const command = { next: false };

function Box({ chat = "chat" }: { chat?: string }) {
  const [text, setText] = useState("");
  const textRef = useRef(text);
  textRef.current = text;
  const dictation = useComposerDictation({
    box: chat,
    text,
    saveTo: { threadKey: chat, environmentId: "env", projectCwd: "/home/maya/bakery" },
    captureDraft: () => ({ owner: chat, text: textRef.current, cursor: textRef.current.length }),
    onTranscript: (words) => {
      if (command.next) return false;
      setText((now) => (now ? `${now} ${words}` : words));
    },
    onError: () => {},
  });
  return (
    <div>
      <input aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
      <button type="button" onClick={() => void dictation.start()}>
        Start
      </button>
      <button type="button" onClick={dictation.stop}>
        Stop
      </button>
      <button type="button" onClick={() => setText("")}>
        Send
      </button>
      {dictation.voiceControls()}
      <output>{dictation.state}</output>
    </div>
  );
}
const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
const save = () => page.getByRole("button", { name: "Save voice to project" });
const box = () => page.getByLabelText("Message");

async function take(end: unknown) {
  await press("Start");
  await expect.element(page.getByText("recording")).toBeInTheDocument();
  h.say({ type: "ready", model: "m" });
  await press("Stop");
  h.say(end);
  await expect.element(page.getByText("idle")).toBeInTheDocument();
}
const words = (text: string) => ({ type: "done", text, model: "m" });
const broken = { type: "error", reason: "gateway", message: "closed", fallbackToBatch: true };

beforeEach(() => {
  h.whole = [];
  command.next = false;
  saved.mockClear();
  localStorage.clear();
  resetVoiceRecordingStoreForTests();
  useHeldVoice.setState({ boxes: {} });
  useVoiceRecordingStore.setState({
    recordClip: async (input) => {
      saved(input);
      return "id";
    },
  });
});
afterEach(() => {
  useVoiceRecordingStore.setState({ recordClip: realRecordClip });
  return cleanup();
});

describe("a dictation", () => {
  it("gives only words; sent without a press, its recording is gone", async () => {
    await render(<Box />);
    await take(words("Ship it"));
    await expect.element(box()).toHaveValue("Ship it");
    await expect.element(save()).toBeVisible();
    await press("Send");
    await expect.element(save()).not.toBeInTheDocument();
    expect(heldVoiceOf("chat")).toEqual([]);
    expect(saved).not.toHaveBeenCalled();
  });

  it("after a dictation: one button for both, and it saves both", async () => {
    await render(<Box />);
    await take(words("Ship it"));
    await take(words("today"));
    await expect.element(box()).toHaveValue("Ship it today");
    expect(page.getByTestId("save-voice").elements()).toHaveLength(1);
    await save().click();
    expect(saved).toHaveBeenCalledTimes(2);
    expect(saved.mock.calls[0]![0]).toMatchObject({ projectCwd: "/home/maya/bakery" });
    await expect.element(save()).not.toBeInTheDocument();
  });

  it("that was a command and not a text leaves nothing", async () => {
    command.next = true;
    await render(<Box />);
    await take(words("Stop."));
    expect(heldVoiceOf("chat")).toEqual([]);
  });
});

describe("a dictation that couldn't be heard", () => {
  it("stays with Retry and Save, also after a typed message went out", async () => {
    await render(<Box />);
    h.whole = [new Error("status 502"), "Ship it"];
    await take(broken);
    await expect.element(page.getByTestId("dictation-retry-save")).toBeVisible();
    await box().fill("Typed meanwhile");
    await press("Send");
    await expect.element(page.getByTestId("dictation-retry")).toBeVisible();

    await page.getByTestId("dictation-retry").click();
    await expect.element(box()).toHaveValue("Ship it");
    // Heard now: the ordinary button.
    await expect.element(save()).toBeVisible();
    expect(saved).not.toHaveBeenCalled();
  });

  it("sent as a voice message leaves no Retry behind", async () => {
    await render(<Box />);
    h.whole = [new Error("status 502")];
    await take(broken);
    await expect.element(page.getByTestId("dictation-retry")).toBeVisible();
    saveVoiceMessage("chat", "", { threadKey: "chat", environmentId: "env", projectCwd: null });
    expect(saved).toHaveBeenCalledTimes(1);
    await expect.element(page.getByTestId("dictation-retry")).not.toBeInTheDocument();
  });

  it("is saved on request", async () => {
    await render(<Box />);
    h.whole = [new Error("status 502")];
    await take(broken);
    await page.getByTestId("dictation-retry-save").click();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("is found in its own chat after the composer was closed, and Retry works there", async () => {
    const first = await render(<Box />);
    h.whole = [new Error("status 502"), "Ship it"];
    await take(broken);
    await first.unmount();
    const other = await render(<Box chat="other" />);
    await expect.element(page.getByTestId("dictation-retry")).not.toBeInTheDocument();
    await other.unmount();
    await render(<Box />);
    await page.getByTestId("dictation-retry").click();
    await expect.element(box()).toHaveValue("Ship it");
  });

  it("because the service refused while the person spoke: the recording is kept", async () => {
    await render(<Box />);
    await press("Start");
    await expect.element(page.getByText("recording")).toBeInTheDocument();
    h.say({ type: "error", message: "No key", reason: "missing-api-key", fallbackToBatch: false });
    await expect.element(page.getByTestId("dictation-retry-save")).toBeVisible();
    expect(heldVoiceOf("chat")).toHaveLength(1);
  });
});
