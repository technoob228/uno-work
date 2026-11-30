import type { EnvironmentId, UnoBox, UnoCloudState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  FIRST_RUN_LOOKBACK_MS,
  firstRunSince,
  MAX_BACKGROUND_COMPUTERS,
  planAccountComputers,
  retryDelayMs,
  type AccountComputersInput,
} from "./accountComputers.logic";

vi.mock("../environmentApi", () => ({ ensureEnvironmentApi: vi.fn() }));
vi.mock("../environments/runtime", () => ({ addSavedEnvironment: vi.fn() }));

const NOW = Date.parse("2026-11-30T18:00:00Z");
const EPOCH = new Date(0).toISOString();
const env = (id: string) => id as EnvironmentId;

function box(id: number, overrides: Partial<UnoBox> = {}): UnoBox {
  return {
    id,
    name: `box-${id}`,
    status: "running",
    os: "",
    ramMb: 8192,
    vcpu: 4,
    diskGb: 40,
    ssh: null,
    publicIp: null,
    internalIp: null,
    createdAt: "2026-11-30T15:00:00Z",
    sleepDeadlineAt: null,
    workMachine: true,
    ...overrides,
  };
}

function cloud(boxes: UnoBox[], overrides: Partial<UnoCloudState> = {}): UnoCloudState {
  return { connected: true, account: null, boxes, fetchedAt: "", error: null, ...overrides };
}

function plan(boxes: UnoBox[], overrides: Partial<AccountComputersInput> = {}) {
  return planAccountComputers({
    cloud: cloud(boxes),
    knownBoxIds: new Set(),
    records: [],
    declined: new Set(),
    since: EPOCH,
    retryAt: new Map(),
    now: NOW,
    ...overrides,
  });
}

const ids = (boxes: ReadonlyArray<UnoBox>) => boxes.map((entry) => entry.id);

describe("planAccountComputers: what connects by itself", () => {
  it("connects a running Uno Work computer nothing is connected to", () => {
    expect(ids(plan([box(46356)]).connect)).toEqual([46356]);
  });

  it("leaves servers, sleeping, starting, archived and failed computers alone", () => {
    const boxes = [
      box(1, { workMachine: false }),
      box(2, { workMachine: undefined }),
      box(3, { status: "sleeping" }),
      box(4, { status: "stopped" }),
      box(5, { status: "starting" }),
      box(6, { status: "archived" }),
      box(7, { status: "error" }),
    ];
    expect(plan(boxes)).toEqual({ connect: [], resume: [], park: [], forget: [] });
  });

  it("connects a sleeping computer once it is seen running", () => {
    expect(ids(plan([box(3, { status: "sleeping" })]).connect)).toEqual([]);
    expect(ids(plan([box(3)]).connect)).toEqual([3]);
  });

  it("never brings back a computer the person removed", () => {
    expect(plan([box(1)], { declined: new Set([1]) }).connect).toEqual([]);
  });

  it("skips a computer already in the list, by id or by the fold's best match", () => {
    const records = [{ environmentId: env("a"), unoBoxId: 1 }];
    expect(
      ids(plan([box(1), box(2), box(3)], { records, knownBoxIds: new Set([2]) }).connect),
    ).toEqual([3]);
  });

  it("does nothing when signed out or when the list did not arrive", () => {
    const records = [{ environmentId: env("a"), unoBoxId: 9, autoConnected: true }];
    const nothing = { connect: [], resume: [], park: [], forget: [] };
    expect(plan([], { records, cloud: cloud([box(1)], { connected: false }) })).toEqual(nothing);
    expect(plan([], { records, cloud: cloud([], { error: "502" }) })).toEqual(nothing);
  });

  it("waits out a failed attempt", () => {
    expect(plan([box(1)], { retryAt: new Map([[1, NOW + 1]]) }).connect).toEqual([]);
    expect(ids(plan([box(1)], { retryAt: new Map([[1, NOW]]) }).connect)).toEqual([1]);
  });

  it("stops at the limit, most recently used first", () => {
    const boxes = Array.from({ length: MAX_BACKGROUND_COMPUTERS + 3 }, (_, index) =>
      box(index + 1, { createdAt: new Date(NOW - index * 60_000).toISOString() }),
    );
    boxes[10] = box(11, {
      createdAt: "2026-01-01T00:00:00Z",
      lastActiveAt: new Date(NOW).toISOString(),
    });
    const picked = ids(plan(boxes).connect);
    expect(picked).toHaveLength(MAX_BACKGROUND_COMPUTERS);
    expect(picked).toContain(11);
    const records = Array.from({ length: MAX_BACKGROUND_COMPUTERS }, (_, index) => ({
      environmentId: env(`e${index}`),
      unoBoxId: 100 + index,
      autoConnected: true,
    }));
    const all = [...boxes, ...records.map((record) => box(record.unoBoxId))];
    expect(plan(all, { records }).connect).toEqual([]);
  });
});

describe("planAccountComputers: the first run on a device that already has computers", () => {
  it("connects recent computers and leaves older ones (maybe removed before) alone", () => {
    const since = firstRunSince(2, NOW);
    const old = new Date(NOW - FIRST_RUN_LOOKBACK_MS - 1).toISOString();
    const boxes = [box(1), box(2, { createdAt: old }), box(3, { createdAt: null })];
    expect(ids(plan(boxes, { since }).connect)).toEqual([1]);
  });

  it("connects them all on a fresh device", () => {
    const since = firstRunSince(0, NOW);
    const boxes = [
      box(1),
      box(2, { createdAt: "2026-01-01T00:00:00Z" }),
      box(3, { createdAt: null }),
    ];
    expect(ids(plan(boxes, { since }).connect).toSorted()).toEqual([1, 2, 3]);
  });
});

describe("planAccountComputers: computers already in the background", () => {
  const records = [{ environmentId: env("bg"), unoBoxId: 1, autoConnected: true }];

  it("lets the link up while the computer runs and takes it down when it sleeps", () => {
    expect(plan([box(1)], { records }).resume).toEqual(["bg"]);
    expect(plan([box(1, { status: "sleeping" })], { records }).park).toEqual(["bg"]);
    expect(plan([box(1, { status: "waking" })], { records }).park).toEqual(["bg"]);
  });

  it("keeps a computer the person disconnected down", () => {
    expect(plan([box(1)], { records, declined: new Set([1]) })).toMatchObject({
      resume: [],
      park: ["bg"],
    });
  });

  it("drops one that left the account", () => {
    expect(plan([], { records }).forget).toEqual(["bg"]);
    expect(plan([box(1, { status: "deleted" })], { records }).forget).toEqual(["bg"]);
    expect(plan([box(1, { status: "archived" })], { records }).forget).toEqual(["bg"]);
  });

  it("never touches computers the person connected or opened", () => {
    const own = [{ environmentId: env("own"), unoBoxId: 1 }];
    const nothing = { connect: [], resume: [], park: [], forget: [] };
    expect(plan([box(1, { status: "sleeping" })], { records: own })).toEqual(nothing);
    expect(plan([], { records: own })).toEqual(nothing);
  });
});

describe("retryDelayMs", () => {
  it("backs off from a minute to half an hour", () => {
    expect([1, 2, 3, 20].map(retryDelayMs)).toEqual([60_000, 120_000, 240_000, 1_800_000]);
  });
});
