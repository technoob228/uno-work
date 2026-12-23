import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteDraftFile,
  deleteDraftFilesForAccount,
  deleteDraftFilesForChat,
  DRAFT_FILE_TTL_MS,
  draftFileStorageKey,
  MAX_DRAFT_FILE_BYTES,
  MAX_DRAFT_FILES_TOTAL_BYTES,
  putDraftFile,
  readDraftFilesForAccount,
  readStash,
  type StoredDraftFile,
  writeStashEntry,
} from "./stashDb";
import { createFakeIndexedDb, type FakeIndexedDbControl } from "./testIndexedDb";

const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

let idb: FakeIndexedDbControl;

function makeDraftFile(overrides: Partial<StoredDraftFile> = {}): StoredDraftFile {
  const account = overrides.account ?? "acc-1";
  const environmentId = overrides.environmentId ?? "env-1";
  const chatKey = overrides.chatKey ?? `${environmentId}:chat-1`;
  const kind = overrides.kind ?? "file";
  const id = overrides.id ?? "file-1";
  const name = overrides.name ?? "report.pdf";
  const file = overrides.file ?? new File(["hello"], name, { type: "application/pdf" });
  const sizeBytes = overrides.sizeBytes ?? file.size;
  return {
    key: overrides.key ?? draftFileStorageKey(account, chatKey, kind, id),
    account,
    environmentId,
    chatKey,
    kind,
    id,
    name,
    mimeType: overrides.mimeType ?? file.type,
    sizeBytes,
    file,
    updatedAt: overrides.updatedAt ?? 1_000_000,
    ...(overrides.requestId ? { requestId: overrides.requestId } : {}),
    ...(overrides.panelContext !== undefined ? { panelContext: overrides.panelContext } : {}),
  };
}

beforeEach(() => {
  idb = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", idb.factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("stashDb draft-files store", () => {
  it("reuses uno-work-stash, upgrades v1 cleanly, and keeps stash separate from draft files", async () => {
    // Seed an existing v1 database with a stashed message before v2 opens.
    idb.databases.set("uno-work-stash", {
      version: 1,
      stores: new Map([
        [
          "stash",
          {
            keyPath: "id",
            records: new Map([["stash-1", { id: "stash-1", text: "saved note", files: [] }]]),
          },
        ],
      ]),
    });

    const entry = makeDraftFile({ id: "f1", name: "brief.pdf" });
    expect(await putDraftFile(entry, 1_000_000)).toBe(true);

    // Still a single IndexedDB database.
    expect(Array.from(idb.databases.keys())).toEqual(["uno-work-stash"]);
    expect(await readStash<{ id: string; text: string }>()).toEqual([
      { id: "stash-1", text: "saved note", files: [] },
    ]);
    await writeStashEntry({ id: "stash-2", text: "second" });
    expect((await readStash<{ id: string }>()).map((item) => item.id)).toEqual([
      "stash-1",
      "stash-2",
    ]);

    const restored = await readDraftFilesForAccount("acc-1", 1_000_000);
    expect(restored.map((item) => item.name)).toEqual(["brief.pdf"]);
  });

  it("isolates files by account and deletes only the targeted account on sign-out", async () => {
    await putDraftFile(makeDraftFile({ account: "acc-1", id: "f1", name: "a.pdf" }), 10_000);
    await putDraftFile(makeDraftFile({ account: "acc-2", id: "f2", name: "b.pdf" }), 10_000);

    expect((await readDraftFilesForAccount("acc-1", 10_000)).map((f) => f.name)).toEqual(["a.pdf"]);
    expect((await readDraftFilesForAccount("acc-2", 10_000)).map((f) => f.name)).toEqual(["b.pdf"]);

    await deleteDraftFilesForAccount("acc-1");
    expect(await readDraftFilesForAccount("acc-1", 10_000)).toEqual([]);
    expect((await readDraftFilesForAccount("acc-2", 10_000)).map((f) => f.name)).toEqual(["b.pdf"]);
  });

  it("enforces the 50 MB per-file and 200 MB total limits", async () => {
    const now = 50_000;
    expect(
      await putDraftFile(
        makeDraftFile({ id: "too-big", name: "huge.bin", sizeBytes: MAX_DRAFT_FILE_BYTES + 1 }),
        now,
      ),
    ).toBe(false);
    expect(await readDraftFilesForAccount("acc-1", now)).toEqual([]);

    // Four 50 MB files fit right at the 200 MB total cap.
    for (let i = 1; i <= 4; i += 1) {
      expect(
        await putDraftFile(
          makeDraftFile({
            id: `f-${i}`,
            name: `part-${i}.bin`,
            sizeBytes: MAX_DRAFT_FILE_BYTES,
            updatedAt: now + i,
          }),
          now + i,
        ),
      ).toBe(true);
    }
    expect(MAX_DRAFT_FILE_BYTES * 4).toBe(MAX_DRAFT_FILES_TOTAL_BYTES);

    // Any extra byte over 200 MB is rejected without disturbing what is already stored.
    expect(
      await putDraftFile(
        makeDraftFile({ id: "f-5", name: "overflow.pdf", sizeBytes: 1 * MB, updatedAt: now + 5 }),
        now + 5,
      ),
    ).toBe(false);
    expect((await readDraftFilesForAccount("acc-1", now + 5)).map((f) => f.id)).toEqual([
      "f-1",
      "f-2",
      "f-3",
      "f-4",
    ]);
  });

  it("prunes files older than 14 days on read and before checking the 200 MB cap on write", async () => {
    const t0 = 100_000;
    for (let i = 1; i <= 4; i += 1) {
      expect(
        await putDraftFile(
          makeDraftFile({
            id: `old-${i}`,
            name: `old-${i}.bin`,
            sizeBytes: MAX_DRAFT_FILE_BYTES,
            updatedAt: t0,
          }),
          t0,
        ),
      ).toBe(true);
    }

    const after14Days = t0 + DRAFT_FILE_TTL_MS + 1;
    // Expired entries are pruned so a fresh file fits within 200 MB.
    expect(
      await putDraftFile(
        makeDraftFile({
          id: "fresh",
          name: "fresh.pdf",
          sizeBytes: 10 * MB,
          updatedAt: after14Days,
        }),
        after14Days,
      ),
    ).toBe(true);

    const remaining = await readDraftFilesForAccount("acc-1", after14Days);
    expect(remaining.map((f) => f.id)).toEqual(["fresh"]);

    // Reading after 14 days also drops expired files.
    expect(
      await readDraftFilesForAccount("acc-1", after14Days + 15 * DAY_MS),
    ).toEqual([]);
  });

  it("deletes a single file or a single chat without affecting others", async () => {
    const a1 = makeDraftFile({ chatKey: "env-1:chat-a", id: "1", name: "a1.pdf" });
    const a2 = makeDraftFile({ chatKey: "env-1:chat-a", id: "2", name: "a2.pdf" });
    const b1 = makeDraftFile({ chatKey: "env-1:chat-b", id: "3", name: "b1.pdf" });
    await putDraftFile(a1, 1_000_000);
    await putDraftFile(a2, 1_000_000);
    await putDraftFile(b1, 1_000_000);

    await deleteDraftFile(a1.key);
    expect((await readDraftFilesForAccount("acc-1", 1_000_000)).map((f) => f.id)).toEqual([
      "2",
      "3",
    ]);

    await deleteDraftFilesForChat("acc-1", "env-1:chat-a");
    expect((await readDraftFilesForAccount("acc-1", 1_000_000)).map((f) => f.id)).toEqual(["3"]);
  });

  it("fails quietly when IndexedDB is unavailable or quota is exceeded", async () => {
    idb.failPut = new DOMException("Quota exceeded", "QuotaExceededError");
    expect(await putDraftFile(makeDraftFile(), 1_000_000)).toBe(false);

    idb.failPut = null;
    idb.failOpen = new DOMException("Blocked", "SecurityError");
    expect(await putDraftFile(makeDraftFile(), 1_000_000)).toBe(false);
    expect(await readDraftFilesForAccount("acc-1", 1_000_000)).toEqual([]);

    vi.stubGlobal("indexedDB", undefined);
    expect(await putDraftFile(makeDraftFile(), 1_000_000)).toBe(false);
    expect(await readDraftFilesForAccount("acc-1", 1_000_000)).toEqual([]);
  });
});
