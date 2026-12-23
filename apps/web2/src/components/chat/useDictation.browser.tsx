import "../../index.css";

import type { UnoTranscribeStreamEvent } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

/** The microphone and the computer are stubs; the words' way into the box is the real one. */
const h = vi.hoisted(() => ({
  say: (_event: unknown) => {},
  breakStream: (_error: Error) => {},
  /** What the whole recording is heard as; an Error: the voice service fails. */
  whole: [] as Array<string | Error>,
  wholeAsked: 0,
}));
vi.mock("../../hooks/pcmCapture", async (original) => {
  const actual = await original<typeof import("../../hooks/pcmCapture")>();
  const sound = {
    pcmChunks: [new Uint8Array(3_200)],
    sampleRate: 16_000,
    durationMs: 4_000,
    maxPeak: 0.5,
  };
  return {
    ...actual,
    isPcmCaptureSupported: () => true,
    startPcmDictationCapture: async (options: { onLevel?: (level: number) => void }) => {
      options.onLevel?.(0.5);
      return { startedAt: Date.now(), stop: () => sound, cancel: () => {} };
    },
  };
});
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({
    server: {
      streamTranscribeAudio: (
        _input: unknown,
        onEvent: (event: UnoTranscribeStreamEvent) => void,
      ) =>
        new Promise<void>((resolve, reject) => {
          h.say = (event) => {
            onEvent(event as UnoTranscribeStreamEvent);
            const { type } = event as UnoTranscribeStreamEvent;
            if (type === "done" || type === "error") resolve();
          };
          h.breakStream = reject;
        }),
      sendTranscribeAudioChunk: async () => ({}),
      stopTranscribeAudioStream: async () => ({}),
      transcribeAudio: async () => {
        h.wholeAsked += 1;
        const heard = h.whole.shift();
        if (heard instanceof Error) throw heard;
        return { text: heard ?? "" };
      },
    },
  }),
}));

const { useDictation } = await import("../../hooks/useDictation");
const { useLiveDictationDraft } = await import("../../hooks/useLiveDictationDraft");

const finished: string[] = [];
const errors: Array<{ message: string; retry: (() => void) | null }> = [];

function Box() {
  const [text, setText] = useState("");
  const textRef = useRef(text);
  textRef.current = text;
  const capture = () => ({ owner: "box", text: textRef.current, cursor: textRef.current.length });
  const live = useLiveDictationDraft({
    capture,
    write: (next) => {
      textRef.current = next;
      setText(next);
    },
  });
  const dictation = useDictation({
    captureDraft: capture,
    onLiveStart: live.start,
    onLiveUpdate: live.show,
    onLiveCancel: live.drop,
    onTranscript: (words) => {
      finished.push(words);
      if (!live.settle(words)) setText(words);
    },
    onError: (message, retry) => errors.push({ message, retry }),
  });
  return (
    <div>
      <textarea aria-label="Message" value={text} readOnly />
      <button type="button" onClick={() => void dictation.start()}>
        Start
      </button>
      <button type="button" onClick={dictation.stop}>
        Stop
      </button>
      {dictation.canRetry ? (
        <button type="button" onClick={dictation.retry}>
          Retry
        </button>
      ) : null}
      <output>{dictation.state}</output>
    </div>
  );
}
const box = () => page.getByLabelText("Message");
const press = (name: string) => page.getByRole("button", { name, exact: true }).click();

async function speakHalf() {
  await render(<Box />);
  await press("Start");
  await expect.element(page.getByText("recording")).toBeInTheDocument();
  h.say({ type: "ready", model: "m" });
  h.say({ type: "committed", text: "Rename the button" });
  await expect.element(box()).toHaveValue("Rename the button");
}

beforeEach(() => {
  h.whole = [];
  h.wholeAsked = 0;
  finished.length = 0;
  errors.length = 0;
  localStorage.clear();
});
afterEach(() => cleanup());

describe("a dictation whose live words stopped halfway", () => {
  it("and the recording can't be heard either: says so, sends nothing, Retry hears it whole", async () => {
    await speakHalf();
    h.say({ type: "error", reason: "gateway", message: "closed", fallbackToBatch: true });
    h.whole = [new Error("status 502"), "Rename the button and move it left"];
    await press("Stop");
    await expect.poll(() => errors.length).toBe(1);
    // A half goes nowhere by itself: a shortcut sends what `onTranscript` brings.
    expect(finished).toEqual([]);
    expect(errors[0]!.message).toMatch(/^Only part of it was heard/);
    expect(errors[0]!.retry).not.toBeNull();
    await expect.element(box()).toHaveValue("Rename the button");

    await press("Retry");
    await expect.element(box()).toHaveValue("Rename the button and move it left");
    expect(finished).toEqual(["Rename the button and move it left"]);
    await expect.element(page.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("because the link dropped: the recording is heard whole", async () => {
    await speakHalf();
    h.breakStream(new Error("SocketCloseError: 1006"));
    h.whole = ["Rename the button and move it left"];
    await press("Stop");
    await expect.element(box()).toHaveValue("Rename the button and move it left");
    expect(finished).toEqual(["Rename the button and move it left"]);
  });

  it("because no answer came after Stop: the recording is heard whole", async () => {
    await speakHalf();
    h.whole = ["Rename the button and move it left"];
    await press("Stop");
    await expect
      .poll(() => finished, { timeout: 9_000 })
      .toEqual(["Rename the button and move it left"]);
  }, 15_000);

  it("heard to the end: the live words are it, nothing is asked twice", async () => {
    await speakHalf();
    await press("Stop");
    h.say({ type: "done", text: "Rename the button", model: "m" });
    await expect.poll(() => finished).toEqual(["Rename the button"]);
    expect(h.wholeAsked).toBe(0);
    expect(errors).toEqual([]);
  });
});
