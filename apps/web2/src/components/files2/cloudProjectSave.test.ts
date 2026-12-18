import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CloudFile, CloudSaveResult } from "../../uno2/projectStoreClient";
import {
  __resetCloudDocsForTests,
  cloudConflictBy,
  cloudDocId,
  makeCloudSaver,
  noteCloudBase,
  takeCloudTheirs,
} from "./cloudProjectSave";
import { conflictLine, keyRefusedLine, lineDiff } from "./cloudProjects";

const docId = cloudDocId("notes", "/README.md");
const ctx = (content: string, force = false) => ({
  docId,
  content,
  baseSha256: null,
  baseMtimeMs: null,
  baseVersion: null,
  force,
});
const file = (content: string, id: string, version: string): CloudFile => ({
  path: "README.md",
  version,
  id,
  size: content.length,
  content,
  url: null,
  inline: false,
});

function setup(answers: CloudSaveResult[], reads: CloudFile[] = []) {
  const save = vi.fn(async () => answers.shift()!);
  const read = vi.fn(async () => reads.shift()!);
  const saver = makeCloudSaver(
    { ref: "notes", path: "/README.md", author: { kind: "screen", name: "Edited in the browser" } },
    { save, read } as never,
  );
  return { save, read, saver };
}

beforeEach(() => __resetCloudDocsForTests());

describe("saving a cloud file", () => {
  it("saves from the version it was opened at, and the next save starts from the new one", async () => {
    noteCloudBase(docId, "v1", "f1");
    const { save, saver } = setup([
      { ok: true, version: "v2", seq: 2, merged: [] },
      { ok: true, version: "v3", seq: 3, merged: [] },
    ]);
    expect(await saver(ctx("hello"))).toEqual({ ok: true });
    await saver(ctx("hello again"));
    expect(save.mock.calls.map((call) => (call as unknown[])[1])).toMatchObject([
      {
        baseVersion: "v1",
        message: "Edited in the browser",
        changes: [{ op: "put", path: "README.md", content: "hello" }],
      },
      { baseVersion: "v2" },
    ]);
  });

  it("brings the merged text back when the cloud folded in other edits", async () => {
    noteCloudBase(docId, "v1", "f1");
    const { saver } = setup(
      [{ ok: true, version: "v3", seq: 3, merged: ["README.md"] }],
      [file("theirs line\nmy line", "f3", "v3")],
    );
    expect(await saver(ctx("my line"))).toEqual({
      ok: true,
      savedContent: "theirs line\nmy line",
      sha256: "f3",
    });
  });

  it("a conflict gives the buffer their text; Keep mine goes on top of their version", async () => {
    noteCloudBase(docId, "v1", "f1");
    const { save, saver } = setup(
      [
        {
          ok: false,
          kind: "conflict",
          head: {
            version: "v2",
            seq: 2,
            at: null,
            by: { kind: "computer", name: "uno-work", computer: "box-1" },
            message: "",
            branch: "",
          },
          conflicts: [
            { path: "README.md", baseId: "f1", theirsId: "f2", mineId: "fm", reason: "content" },
          ],
        },
        { ok: true, version: "v3", seq: 3, merged: [] },
      ],
      [file("their line", "f2", "v2")],
    );
    expect(await saver(ctx("my line"))).toEqual({
      ok: false,
      kind: "conflict",
      externalContent: "their line",
      externalSha256: "f2",
    });
    expect(cloudConflictBy(docId)).toMatchObject({ kind: "computer", name: "uno-work" });
    expect(await saver(ctx("my line", true))).toEqual({ ok: true });
    expect((save.mock.calls[1] as unknown[])[1]).toMatchObject({
      baseVersion: "v2",
      changes: [{ path: "README.md", content: "my line", expectId: "f2" }],
    });
  });

  it("Take theirs: later saves start from their version", async () => {
    noteCloudBase(docId, "v1", "f1");
    const { save, saver } = setup(
      [
        {
          ok: false,
          kind: "conflict",
          head: { version: "v2", seq: 2, at: null, by: null, message: "", branch: "" },
          conflicts: [
            { path: "README.md", baseId: "f1", theirsId: "f2", mineId: "fm", reason: "content" },
          ],
        },
        { ok: true, version: "v3", seq: 3, merged: [] },
      ],
      [file("their line", "f2", "v2")],
    );
    await saver(ctx("mine"));
    takeCloudTheirs(docId);
    await saver(ctx("their line, then more"));
    expect((save.mock.calls[1] as unknown[])[1]).toMatchObject({ baseVersion: "v2" });
    expect((save.mock.calls[1] as { changes: unknown[] }[])[1]!.changes[0]).not.toHaveProperty(
      "expectId",
    );
  });

  it("a key in the text is refused with one calm line", async () => {
    noteCloudBase(docId, "v1", "f1");
    const { saver } = setup([{ ok: false, kind: "key", paths: ["README.md"] }]);
    expect(await saver(ctx("sk-live-…"))).toEqual({
      ok: false,
      kind: "error",
      message: keyRefusedLine("sk-live-…"),
    });
  });
});

describe("a save that fails", () => {
  it("never shows the console's own words", async () => {
    noteCloudBase(docId, "v1", "f1");
    const save = vi.fn(async () => {
      throw new Error('400: {"error":"IDEMPOTENCY_KEY_REQUIRED"}');
    });
    const saver = makeCloudSaver(
      { ref: "notes", path: "/README.md", author: { kind: "screen", name: "Edited in Uno Work" } },
      { save, read: vi.fn() } as never,
    );
    expect(await saver(ctx("hello"))).toEqual({
      ok: false,
      kind: "error",
      message: "Couldn't save. Trying again soon.",
    });
  });
});

describe("what the person reads", () => {
  it("names who acted, a machine only when nothing else is known", () => {
    expect(conflictLine({ kind: "bot", name: "Cooper", computer: null })).toBe(
      "Cooper just changed this part.",
    );
    expect(
      conflictLine({ kind: "screen", name: "Edited in the browser (iPhone)", computer: null }),
    ).toBe("You just changed this part on another device.");
    expect(conflictLine({ kind: "computer", name: "uno-work", computer: "box-1" })).toBe(
      "This part was just changed on uno-work.",
    );
    expect(conflictLine(null)).toBe("This part was just changed elsewhere.");
  });

  it("points at the line with the key", () => {
    expect(keyRefusedLine("a\nb ghp_Ab3dEf6hIj9kLm2nOp5qRs8tUv1w\nc")).toBe(
      "Line 2 has a key (ghp_Ab…), so it isn't saved yet. Take the key out to save; keys go in the project's keys.",
    );
  });
});

describe("Compare", () => {
  it("marks their lines and mine around what both kept", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "theirs", text: "b" },
      { kind: "mine", text: "B" },
      { kind: "same", text: "c" },
    ]);
  });
});
