import { describe, expect, it } from "vitest";

import { appendImagesToMessage } from "../components/uno2/botComposerImages";
import { drivePictureUrl, extractSentFiles, textWithFileNames } from "./botMessageFiles";
import { previewWithFiles } from "./outgoingBotMessage";

const LINK = "https://console.uno.place/api/v1/drive/d/abc_123";
const SHOT = {
  name: "checkout-error.png",
  localPath: "/home/uno/shop/.uno/media/2026-12-22 checkout-error.png",
  driveKey: "Recordings/2026-12/2026-12-22 checkout-error.png",
  shareUrl: LINK,
};

describe("what went with a message to a bot", () => {
  it("reads back every block the composer writes and leaves only the words", () => {
    const text = appendImagesToMessage("What's wrong here?", [
      SHOT,
      { ...SHOT, kind: "file", name: "prices.xlsx", shareUrl: null },
      { ...SHOT, kind: "chat", name: "Pricing chat.md", shareUrl: null },
    ]);
    const sent = extractSentFiles(text);
    expect(sent.text).toBe("What's wrong here?");
    expect(sent.files).toEqual([
      { kind: "image", name: SHOT.name, localPath: SHOT.localPath, shareUrl: LINK },
      { kind: "file", name: "prices.xlsx", localPath: SHOT.localPath, shareUrl: null },
      { kind: "chat", name: "Pricing chat.md", localPath: SHOT.localPath, shareUrl: null },
    ]);
    expect(textWithFileNames(sent.text, sent.files)).not.toContain("/home/uno");
  });

  it("knows a picture that is still being saved", () => {
    const text = previewWithFiles("Look", { saving: [{ name: "image.png" }], voiceClips: 0 });
    expect(extractSentFiles(text)).toEqual({
      text: "Look",
      files: [{ kind: "image", name: "image.png", localPath: null, shareUrl: null }],
    });
  });

  it("keeps ordinary bold text as it is", () => {
    const text = "**Plan** (draft)\n- Link: https://example.com";
    expect(extractSentFiles(text)).toEqual({ text, files: [] });
  });

  it("loads pictures only from Uno Drive", () => {
    expect(drivePictureUrl(LINK)).toBe(LINK);
    expect(drivePictureUrl("https://evil.example/api/v1/drive/d/abc")).toBeNull();
    expect(drivePictureUrl("https://uno.place.evil.example/api/v1/drive/d/abc")).toBeNull();
    expect(drivePictureUrl("http://console.uno.place/api/v1/drive/d/abc")).toBeNull();
    expect(drivePictureUrl("https://console.uno.place/api/v1/me")).toBeNull();
  });
});
