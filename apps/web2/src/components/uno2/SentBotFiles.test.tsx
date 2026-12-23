import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { RawMediaWriterDeps } from "../../mediaCapture/rawMediaWriter";
import { appendRecordingToPrompt } from "../../screenRecording/recordingLogic";
import type { BotMessage } from "../../uno2/types";
import { appendImagesToMessage, saveRecordingFrames } from "./botComposerImages";
import { UserMessageBubble } from "./BotUserMessage";

const LINK = "https://console.uno.place/api/v1/drive/d/abc123";
const picture = (name: string, shareUrl: string | null) => ({
  name,
  localPath: `/home/uno/.uno/media/${name}`,
  driveKey: `Recordings/2026-12/${name}`,
  shareUrl,
});
const bubble = (text: string) =>
  renderToStaticMarkup(
    <UserMessageBubble
      message={{ id: "m1", text, sender: "user", created_at: "2026-12-22T10:00:00Z" } as BotMessage}
    />,
  );

describe("the person's line with what they attached", () => {
  it("shows a screenshot as a picture, without paths and links", () => {
    const html = bubble(appendImagesToMessage("What's wrong?", [picture("shot.png", LINK)]));
    expect(html).toContain(`src="${LINK}"`);
    expect(html).toContain("What&#x27;s wrong?");
    expect(html).not.toContain("On the computer");
    expect(html).not.toContain("/home/uno/.uno");
  });

  it("shows a file and a picture with no link as chips", () => {
    const html = bubble(
      appendImagesToMessage("", [
        { ...picture("prices.xlsx", null), kind: "file" },
        picture("offline.png", null),
      ]),
    );
    expect(html.match(/data-testid="sent-file-chip"/g)).toHaveLength(2);
    expect(html).not.toContain("<img");
  });

  it("keeps a recording's frames inside the recording's card", () => {
    const text = appendRecordingToPrompt(
      appendImagesToMessage("Fix this", [picture("recording-frame 0m5.0s click.jpg", LINK)]),
      {
        name: "Recording.webm",
        durationMs: 9_000,
        localPath: "/home/uno/Recordings/Recording.webm",
        driveKey: null,
        shareUrl: null,
        speech: "",
        visual: "",
      } as Parameters<typeof appendRecordingToPrompt>[1],
    );
    const html = bubble(text);
    expect(html).toContain('data-testid="recording-message-card"');
    expect(html).toContain('data-testid="recording-message-what"');
    expect(html).not.toContain('data-testid="sent-files"');
  });
});

describe("the frames of a recording", () => {
  it("are saved in order, and one that fails doesn't stop the message", async () => {
    const writeFile = vi.fn<RawMediaWriterDeps["writeFile"]>(async (input) => {
      if (JSON.stringify(input).includes("0m2.0s")) throw new Error("disk is full");
      return {};
    });
    const names = [1, 2, 3, 4, 5, 6].map((second) => `recording-frame 0m${second}.0s click.jpg`);
    const saved = await saveRecordingFrames(
      { homePath: async () => "/home/uno", writeFile },
      { frames: names.map((name) => ({ name, blob: new File(["x"], name, { type: "image/jpeg" }) })) },
    );
    expect(saved.map((frame) => frame.name)).toEqual(names.filter((name) => !name.includes("2.0s")));
  });
});
