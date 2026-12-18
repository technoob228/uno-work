import { afterEach, describe, expect, it } from "vitest";

import {
  __resetLiveDocumentsForTests,
  activeLiveDocument,
  registerLiveDocument,
} from "./liveDocumentEditor";

function fakeRoot(options: { visible?: boolean } = {}): HTMLElement {
  return {
    isConnected: true,
    contains: () => false,
    getClientRects: () => (options.visible === false ? [] : [{}]),
  } as unknown as HTMLElement;
}

const reg = (docId: string, root = fakeRoot(), focused = false) =>
  registerLiveDocument({ docId, title: docId, root, changed: () => undefined, focused });

afterEach(() => __resetLiveDocumentsForTests());

describe("which document voice edits", () => {
  it("a reload of the bot's document does not take the target from the file in use", async () => {
    const file = reg("fs:plan.md");
    reg("bot:draft");
    file.use();
    await new Promise((r) => setTimeout(r, 2));
    // The bot saved its version: the panel's editor mounts again.
    reg("bot:draft");
    expect(activeLiveDocument()?.docId).toBe("fs:plan.md");
  });

  it("a hidden mounted tab never counts", () => {
    const hidden = reg("bot:hidden", fakeRoot({ visible: false }));
    hidden.use();
    reg("fs:shown");
    expect(activeLiveDocument()?.docId).toBe("fs:shown");
  });

  it("a document just made with the cursor in it is the target", async () => {
    const old = reg("fs:old");
    old.use();
    await new Promise((r) => setTimeout(r, 2));
    reg("bot:new", fakeRoot(), true);
    expect(activeLiveDocument()?.docId).toBe("bot:new");
  });
});
