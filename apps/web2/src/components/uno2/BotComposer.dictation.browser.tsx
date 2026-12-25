import "../../index.css";

import type { UnoTranscribeStreamEvent } from "@t3tools/contracts";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  configureVoiceRecordingRuntime,
  resetVoiceRecordingStoreForTests,
} from "../../mediaCapture/voiceRecordingStore";
import type { OutgoingBotMessage } from "../../uno2/outgoingBotMessage";

/** The microphone and the voice service are stubs; the box and the saving are real. */
const h = vi.hoisted(() => ({ phrases: [] as string[] }));
vi.mock("../../hooks/pcmCapture", async (original) => ({
  ...(await original<object>()),
  isPcmCaptureSupported: () => true,
  startPcmDictationCapture: async () => {
    const sound = {
      pcmChunks: [new Uint8Array(3_200)],
      sampleRate: 16_000,
      durationMs: 4_000,
      maxPeak: 0.5,
    };
    return { startedAt: Date.now(), stop: () => sound, cancel: () => {} };
  },
}));
vi.mock("../../localApi", () => {
  let end = () => {};
  const server = {
    streamTranscribeAudio: (_: unknown, onEvent: (event: UnoTranscribeStreamEvent) => void) =>
      new Promise<void>((resolve) => {
        onEvent({ type: "ready", model: "m" });
        end = () => {
          onEvent({ type: "done", text: h.phrases.shift() ?? "", model: "m" });
          resolve();
        };
      }),
    sendTranscribeAudioChunk: async () => ({}),
    stopTranscribeAudioStream: async () => end(),
  };
  return { ensureLocalApi: () => ({ server }), readLocalApi: () => ({ server }) };
});
vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => "env-1" }));

const { BotComposer } = await import("./BotComposer");

const written: string[] = [];
const onSend = vi.fn<(message: OutgoingBotMessage) => void>();

function Chat() {
  const [draft, setDraft] = useState("");
  return (
    <BotComposer
      botId="scout"
      botName="Scout"
      projectCwd="/home/maya/bakery"
      draft={draft}
      onDraftChange={setDraft}
      busy={false}
      onSend={async (message) => {
        setDraft("");
        onSend(message);
        return true;
      }}
    />
  );
}

async function dictate(screen: Awaited<ReturnType<typeof render>>, phrase: string) {
  h.phrases.push(phrase);
  await screen.getByTestId("bot-dictate").click();
  await screen.getByRole("button", { name: "Stop and transcribe" }).click();
  await expect
    .element(screen.getByTestId("bot-message-input"))
    .toHaveValue(expect.stringContaining(phrase));
}

beforeEach(() => {
  h.phrases = [];
  written.splice(0);
  onSend.mockClear();
  localStorage.clear();
  resetVoiceRecordingStoreForTests();
  configureVoiceRecordingRuntime({
    deps: () => ({
      homePath: async () => "/home/maya",
      readFile: async () => ({ content: "", encoding: "utf8" as const }),
      writeFile: async (input) => {
        written.push(input.relativePath);
        return {};
      },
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
    newId: () => crypto.randomUUID(),
  });
});

describe("a message dictated to a bot", () => {
  it("is its words alone: no file is written, nothing is attached", async () => {
    const screen = await render(<Chat />);
    await dictate(screen, "Ship it");
    await dictate(screen, "today");
    await expect.element(screen.getByTestId("voice-recording-chip")).not.toBeInTheDocument();
    await userEvent.type(screen.getByTestId("bot-message-input"), "{Enter}");
    expect(onSend.mock.calls).toEqual([["Ship it today"]]);
    expect(written).toEqual([]);
    await expect.element(screen.getByTestId("save-voice")).not.toBeInTheDocument();
  });

  it("carries the recording after Save voice, unless its chip is removed", async () => {
    const screen = await render(<Chat />);
    await dictate(screen, "Ship it");
    await screen.getByTestId("save-voice").click();
    await expect.element(screen.getByTestId("voice-recording-chip")).toBeVisible();
    await userEvent.type(screen.getByTestId("bot-message-input"), "{Enter}");
    const message = onSend.mock.calls[0]![0];
    if (typeof message === "string") throw new Error("expected a message with its recording");
    expect(await message.text).toMatch(/^Ship it\n\n<voice_recording [^>]*\/bakery\//);
    expect(written.some((path) => /\/voice-[^/]+$/.test(path))).toBe(true);

    await dictate(screen, "And test it");
    await screen.getByTestId("save-voice").click();
    await screen.getByTestId("voice-recording-chip-remove").click();
    await userEvent.type(screen.getByTestId("bot-message-input"), "{Enter}");
    expect(onSend.mock.calls[1]).toEqual(["And test it"]);
  });
});
