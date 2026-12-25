import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HandoverInventoryResponse } from "../handoverTypes";
import type { OnboardingScanManifestV1 } from "../onboardingContract";
import {
  FOLDERS_WAIT_MS,
  MAX_WAIT_MS,
  PickupReader,
  type PickupReaderIo,
  type ReadComputer,
  SETTLE_MS,
  SLOW_ONES_MS,
} from "./pickupReader";

const computer = (id: string, over: Partial<ReadComputer> = {}): ReadComputer => ({
  id: `env-${id}`,
  name: id,
  kind: "cloud_vm",
  status: "online",
  environmentId: `env-${id}`,
  boxId: null,
  ...over,
});
const inventory = (title: string) =>
  ({ schema_version: 1, computer: { name: title }, threads: [] }) as unknown as HandoverInventoryResponse;
const FOLDERS = { projects: [] } as unknown as OnboardingScanManifestV1;

/** Answers when told to. */
function world() {
  const chats = new Map<string, (answer: Awaited<ReturnType<PickupReaderIo["readChats"]>>) => void>();
  const folders = new Map<string, (manifest?: OnboardingScanManifestV1) => void>();
  const io = {
    readChats: vi.fn<PickupReaderIo["readChats"]>(
      (one) => new Promise((resolve) => chats.set(one.name, resolve)),
    ),
    readFolders: vi.fn<PickupReaderIo["readFolders"]>(
      (one) => new Promise((resolve) => folders.set(one.name, resolve)),
    ),
    readSync: vi.fn<PickupReaderIo["readSync"]>(async () => ({ undecided: [], inCloud: [] })),
  };
  const reader = new PickupReader(io);
  reader.subscribe(() => undefined);
  const answer = async (name: string, what: Parameters<NonNullable<ReturnType<typeof chats.get>>>[0]) => {
    folders.get(name)?.(FOLDERS);
    chats.get(name)!(what);
    await vi.advanceTimersByTimeAsync(0);
  };
  const names = () => reader.snapshot().readings.map((one) => one.computer.name);
  return { io, reader, answer, names, chats, folders };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("reading the computers", () => {
  it("everybody has answered: shown as soon as nobody new is expected", async () => {
    const { reader, answer, names } = world();
    reader.see([computer("a"), computer("b")]);
    await answer("a", inventory("a"));
    await answer("b", inventory("b"));
    expect(names()).toEqual(["a", "b"]);
    expect(reader.snapshot().ready).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(reader.snapshot()).toMatchObject({ ready: true, later: [] });
    expect(reader.snapshot().readings[0]!.manifest).toBe(FOLDERS);
  });

  it("a slow one doesn't hold the others back; it joins when it answers", async () => {
    const { reader, answer, names } = world();
    reader.see([computer("a"), computer("slow")]);
    await answer("a", inventory("a"));
    await vi.advanceTimersByTimeAsync(SLOW_ONES_MS);
    expect(reader.snapshot()).toMatchObject({
      ready: true,
      later: [{ id: "env-slow", name: "slow" }],
    });
    await answer("slow", inventory("slow"));
    expect(names()).toEqual(["a", "slow"]);
    expect(reader.snapshot().later).toEqual([]);
  });

  it("nobody answers: the person isn't kept longer than that", async () => {
    const { reader } = world();
    reader.see([computer("a")]);
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 1);
    expect(reader.snapshot().ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(reader.snapshot()).toMatchObject({ ready: true, readings: [], later: [{ name: "a" }] });
  });

  it("no computers at all: nothing to wait for, unless the list is still coming", async () => {
    const { reader } = world();
    reader.see([], true);
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
    expect(reader.snapshot().ready).toBe(false);
    reader.see([], false);
    expect(reader.snapshot()).toMatchObject({ ready: true, readings: [], later: [] });
  });

  it("asleep, too old and somebody else's: each said for what it is", async () => {
    const { reader, answer, io } = world();
    reader.see([
      computer("asleep", { status: "offline", environmentId: null, boxId: 9 }),
      computer("old"),
      computer("theirs"),
      computer("mute"),
    ]);
    await answer("old", "outdated");
    await answer("theirs", "closed");
    await answer("mute", "silent");
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(reader.snapshot()).toEqual({
      ready: true,
      readings: [],
      later: [
        { id: "env-asleep", name: "asleep", boxId: 9 },
        { id: "env-mute", name: "mute" },
      ],
      outdated: ["old"],
    });
    expect(io.readChats).toHaveBeenCalledTimes(3);
  });

  it("a computer that comes online later is read then", async () => {
    const { reader, answer, names } = world();
    const asleep = computer("b", { status: "offline", environmentId: null });
    reader.see([computer("a"), asleep]);
    await answer("a", inventory("a"));
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(reader.snapshot().later).toHaveLength(1);
    reader.see([computer("a"), computer("b")]);
    await answer("b", inventory("b"));
    expect(names()).toEqual(["a", "b"]);
    expect(reader.snapshot().later).toEqual([]);
  });

  it("one that didn't answer and comes back is asked again, once", async () => {
    const { reader, answer, io } = world();
    reader.see([computer("a")]);
    await answer("a", "silent");
    reader.see([computer("a")]);
    expect(io.readChats).toHaveBeenCalledTimes(1);
    reader.see([computer("a", { status: "offline" })]);
    reader.see([computer("a")]);
    reader.see([computer("a")]);
    expect(io.readChats).toHaveBeenCalledTimes(2);
  });

  it("the folders only add names: the chats don't wait for them long", async () => {
    const { reader, chats, folders, names } = world();
    reader.see([computer("a")]);
    chats.get("a")!(inventory("a"));
    await vi.advanceTimersByTimeAsync(FOLDERS_WAIT_MS - 1);
    expect(names()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(names()).toEqual(["a"]);
    expect(reader.snapshot().readings[0]!.manifest).toBeUndefined();
    folders.get("a")!(FOLDERS);
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.snapshot().readings[0]!.manifest).toBe(FOLDERS);
  });

  it("the older projects it would ask about come with the chats, or a little later", async () => {
    const { reader, answer, io } = world();
    const said = (id: string) => ({ undecided: [id], inCloud: [`${id}-sent`] });
    let tell!: (sync: ReturnType<typeof said>) => void;
    io.readSync.mockImplementation((one) =>
      one.name === "a" ? Promise.resolve(said("p1")) : new Promise((resolve) => (tell = resolve)),
    );
    reader.see([computer("a"), computer("b")]);
    await answer("a", inventory("a"));
    await answer("b", inventory("b"));
    await vi.advanceTimersByTimeAsync(FOLDERS_WAIT_MS);
    const undecided = () => reader.snapshot().readings.map((one) => one.undecided);
    expect(undecided()).toEqual([["p1"], undefined]);
    tell(said("p2"));
    await vi.advanceTimersByTimeAsync(0);
    expect(undecided()).toEqual([["p1"], ["p2"]]);
    expect(reader.snapshot().readings.map((one) => one.inCloud)).toEqual([["p1-sent"], ["p2-sent"]]);
  });

  it("read once more before the press; what doesn't answer now stays as it was read", async () => {
    const { reader, answer, io } = world();
    reader.see([computer("a"), computer("b")]);
    await answer("a", inventory("a"));
    await answer("b", inventory("b"));
    io.readChats.mockImplementation(async (one) =>
      one.name === "a" ? inventory("a2") : new Promise(() => undefined),
    );
    const again = reader.refresh(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await again).readings.map((one) => one.inventory.computer.name)).toEqual(["a2", "b"]);
  });
});
