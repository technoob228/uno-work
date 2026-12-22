import { describe, expect, it } from "vitest";

import { createSendQueue, previewWithFiles } from "./outgoingBotMessage";

describe("previewWithFiles", () => {
  it("always has something to show", () => {
    expect(
      previewWithFiles("look", {
        saving: [{ name: "a.png" }, { name: "report.pdf", kind: "file" }],
        voiceClips: 0,
      }),
    ).toBe("look\n\n**a.png** (image)\n\n**report.pdf** (file)");
    expect(previewWithFiles("said aloud", { saving: [], voiceClips: 1 })).toBe("said aloud");
    expect(previewWithFiles(" ", { saving: [], voiceClips: 1 })).toBe("Voice message");
  });
});

describe("createSendQueue", () => {
  it("keeps the order: a follow-up waits for the message before it", async () => {
    const queue = createSendQueue();
    const order: string[] = [];
    let saved!: () => void;
    const first = queue.add(async () => {
      await new Promise<void>((resolve) => (saved = resolve));
      order.push("picture");
    });
    const second = queue.add(async () => void order.push("follow-up"));
    expect(queue.waiting).toBe(true);
    await Promise.resolve();
    expect(order).toEqual([]);
    saved();
    await Promise.all([first, second]);
    expect(order).toEqual(["picture", "follow-up"]);
    await Promise.resolve();
    expect(queue.waiting).toBe(false);
  });

  it("goes on after a message that could not be prepared", async () => {
    const queue = createSendQueue();
    const failed = queue.add(() => Promise.reject(new Error("disk full")));
    const next = queue.add(async () => "sent");
    await expect(failed).rejects.toThrow("disk full");
    await expect(next).resolves.toBe("sent");
  });
});
