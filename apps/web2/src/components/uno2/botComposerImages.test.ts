import { describe, expect, it, vi } from "vitest";

import type { RawMediaWriterDeps } from "../../mediaCapture/rawMediaWriter";
import {
  appendImagesToMessage,
  botImageFileName,
  isAttachableImageFile,
  saveBotImage,
} from "./botComposerImages";
import { isAttachableTextFile } from "./BotComposer";

describe("bot composer pictures", () => {
  it("takes a macOS screenshot as a picture, not a rejected text file", () => {
    const shot = { name: "Screenshot 2026-12-21 at 10.15.02.png", type: "image/png" };
    expect(isAttachableTextFile(shot)).toBe(false);
    expect(isAttachableImageFile(shot)).toBe(true);
    expect(isAttachableImageFile({ name: "photo.HEIC", type: "" })).toBe(true);
    expect(isAttachableImageFile({ name: "image.png", type: "" })).toBe(true);
    expect(isAttachableImageFile({ name: "notes.md", type: "text/markdown" })).toBe(false);
    expect(isAttachableImageFile({ name: "logo.svg", type: "image/svg+xml" })).toBe(false);
  });

  it("names the file with a timestamp so pasted image.png never overwrite each other", () => {
    const at = new Date(2026, 11, 21, 9, 5, 7);
    expect(botImageFileName({ name: "image.png", type: "image/png" }, at)).toBe(
      "2026-12-21-09-05-07 image.png",
    );
    expect(botImageFileName({ name: "", type: "image/jpeg" }, at)).toBe(
      "2026-12-21-09-05-07 image.jpg",
    );
    expect(botImageFileName({ name: "a/b:c?.png", type: "image/png" }, at)).toBe(
      "2026-12-21-09-05-07 b c .png",
    );
  });

  it("saves the picture on the computer and the message says where it is", async () => {
    const writeFile = vi.fn<RawMediaWriterDeps["writeFile"]>(async () => ({}));
    const deps: RawMediaWriterDeps = {
      homePath: async () => "/Users/me",
      writeFile,
    };
    const file = new File([new Uint8Array([137, 80, 78, 71])], "Screenshot.png", {
      type: "image/png",
    });
    const saved = await saveBotImage(deps, { file, date: new Date(2026, 11, 21, 9, 5, 7) });
    expect(saved.localPath).toBe("/Users/me/Recordings/2026-12/2026-12-21-09-05-07 Screenshot.png");
    expect(writeFile).toHaveBeenCalled();

    const message = appendImagesToMessage("What's wrong here?", [saved]);
    expect(message).toContain("What's wrong here?");
    expect(message).toContain("**Screenshot.png** (image)");
    expect(message).toContain(saved.localPath);
    expect(appendImagesToMessage("hi", [])).toBe("hi");
  });
});

describe("a chat attached to a bot message", () => {
  it("is named as a transcript to read, with no public link", () => {
    const text = appendImagesToMessage("go on", [
      {
        kind: "chat",
        name: "Chat - Fix the login page.md",
        localPath: "/Users/me/Recordings/2026-12/Chat - Fix the login page.md",
        driveKey: null,
        shareUrl: null,
      },
    ]);
    expect(text).toContain("another chat's transcript, read it for context");
    expect(text).toContain("/Users/me/Recordings/2026-12/Chat - Fix the login page.md");
    expect(text).not.toContain("- Link:");
  });
});

describe("a file attached to a bot message", () => {
  it("keeps its name and gets no public link", async () => {
    const createShareLink = vi.fn(async () => "https://example.com/x");
    const saved = await saveBotImage(
      {
        homePath: async () => "/home/me",
        writeFile: vi.fn(async () => undefined),
        uploadToDrive: vi.fn(async () => "a/Report.pdf"),
        createShareLink,
      } as never,
      { file: new File(["%PDF"], "Report.pdf", { type: "application/pdf" }), kind: "file" },
    );
    expect(saved.localPath).toMatch(/Report\.pdf$/);
    expect(saved.shareUrl).toBeNull();
    expect(createShareLink).not.toHaveBeenCalled();
    expect(appendImagesToMessage("look", [saved])).toContain("**Report.pdf** (file)");
  });

  it("doesn't make up an extension for a file without one", () => {
    expect(botImageFileName({ name: "Makefile", type: "" }, new Date(2026, 11, 22))).toMatch(
      / Makefile$/,
    );
  });
});
