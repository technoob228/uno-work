import { describe, expect, it, vi } from "vitest";

import {
  allowOwnComputer,
  CLOUD_VERSION_FOR_OWN_COMPUTER,
  type CloudComputer,
  type CloudReadyDeps,
  makeCloudReady,
  pickMainCloud,
  planCloudReady,
} from "./cloudReady.logic";

const cloud = (patch: Partial<CloudComputer> = {}): CloudComputer => ({
  id: "box:1",
  version: "0.0.230",
  latestVersion: "0.0.236",
  asleep: false,
  canUpdate: true,
  updating: false,
  archived: false,
  own: true,
  main: false,
  ...patch,
});
const old = (id: string, patch: Partial<CloudComputer> = {}) => cloud({ id, ...patch });
const fresh = (id: string, patch: Partial<CloudComputer> = {}) =>
  cloud({ id, version: "0.0.236", ...patch });
const asleep = (id: string, patch: Partial<CloudComputer> = {}) =>
  cloud({ id, version: null, latestVersion: null, asleep: true, ...patch });

describe("planCloudReady", () => {
  it("needs the version the bot reads the computer through", () => {
    expect(CLOUD_VERSION_FOR_OWN_COMPUTER).toBe("0.0.235");
    expect(planCloudReady([old("a", { version: "0.0.234" })]).kind).toBe("update");
    expect(planCloudReady([old("a", { version: "0.0.235" })])).toEqual({
      kind: "leave",
      why: "fresh",
    });
  });

  it("updates an old one on the line", () => {
    expect(planCloudReady([old("a")])).toEqual({
      kind: "update",
      update: ["a"],
      follow: [],
      freshAlready: false,
    });
  });

  it("leaves a recent one on the line as it is", () => {
    expect(planCloudReady([fresh("a"), asleep("b", { main: true })])).toEqual({
      kind: "leave",
      why: "fresh",
    });
  });

  it("with an old and a recent one on the line, updates the old one only", () => {
    expect(planCloudReady([old("a"), fresh("b")])).toEqual({
      kind: "update",
      update: ["a"],
      follow: [],
      freshAlready: true,
    });
  });

  it("with none on the line, wakes the main one only", () => {
    expect(planCloudReady([asleep("a"), asleep("b", { main: true }), asleep("c")])).toEqual({
      kind: "wake",
      id: "b",
    });
  });

  it("wakes the main one when the ones on the line can't be updated from here", () => {
    expect(
      planCloudReady([old("a", { canUpdate: false }), asleep("b", { main: true })]),
    ).toEqual({ kind: "wake", id: "b" });
  });

  it("never touches an archived one or the account's service machine", () => {
    expect(planCloudReady([old("a", { archived: true }), old("b", { own: false })])).toEqual({
      kind: "no_cloud",
    });
    expect(
      planCloudReady([asleep("a", { archived: true, main: true }), old("b", { own: false }), old("c")]),
    ).toMatchObject({ kind: "update", update: ["c"] });
  });

  it("leaves one with an unknown version as it is, and wakes no other for it", () => {
    for (const version of [null, "", "nightly"]) {
      expect(planCloudReady([old("a", { version }), asleep("b", { main: true })])).toEqual({
        kind: "leave",
        why: "unknown",
      });
    }
  });

  it("starts nothing when the newest version on offer is old too", () => {
    expect(planCloudReady([old("a", { latestVersion: "0.0.233" })])).toEqual({
      kind: "leave",
      why: "no_newer",
    });
    expect(planCloudReady([old("a", { latestVersion: null })])).toEqual({
      kind: "leave",
      why: "no_newer",
    });
    expect(
      planCloudReady([old("a", { latestVersion: "0.0.233" }), asleep("b", { main: true })]),
    ).toEqual({ kind: "leave", why: "no_newer" });
  });

  it("says when there is no cloud computer at all", () => {
    expect(planCloudReady([])).toEqual({ kind: "no_cloud" });
  });

  it("waits for an update that already runs instead of asking again", () => {
    expect(planCloudReady([old("a", { updating: true })])).toEqual({
      kind: "update",
      update: [],
      follow: ["a"],
      freshAlready: false,
    });
  });
});

describe("pickMainCloud", () => {
  const candidate = (id: string, patch: object = {}) => ({
    id,
    own: true,
    archived: false,
    chosenDefault: false,
    servesPage: false,
    lastUsedMs: 0,
    ...patch,
  });

  it("the chosen default first, then the page's own, then the one used last", () => {
    expect(
      pickMainCloud([
        candidate("a", { lastUsedMs: 9 }),
        candidate("b", { servesPage: true }),
        candidate("c", { chosenDefault: true }),
      ]),
    ).toBe("c");
    expect(pickMainCloud([candidate("a", { lastUsedMs: 9 }), candidate("b", { servesPage: true })])).toBe(
      "b",
    );
    expect(pickMainCloud([candidate("a", { lastUsedMs: 1 }), candidate("b", { lastUsedMs: 9 })])).toBe(
      "b",
    );
    expect(
      pickMainCloud([candidate("a", { archived: true, chosenDefault: true }), candidate("b", { own: false })]),
    ).toBeNull();
  });
});

describe("makeCloudReady", () => {
  const deps = (clouds: readonly CloudComputer[] | null, patch: Partial<CloudReadyDeps> = {}) => ({
    list: vi.fn(async () => clouds),
    wake: vi.fn(async (id: string) => old(id)),
    update: vi.fn(async (_id: string): Promise<"updated" | "waiting"> => "updated"),
    follow: vi.fn(async (_id: string): Promise<unknown> => undefined),
    onWork: vi.fn(),
    ...patch,
  });

  it("updates the old ones on the line and says so on the card", async () => {
    const d = deps([old("a"), old("b"), fresh("c", { asleep: true })]);
    expect(await makeCloudReady(d)).toBe("updated");
    expect(d.update).toHaveBeenCalledTimes(2);
    expect(d.update).toHaveBeenNthCalledWith(1, "a");
    expect(d.update).toHaveBeenNthCalledWith(2, "b");
    expect(d.wake).not.toHaveBeenCalled();
    expect(d.onWork).toHaveBeenCalled();
  });

  it("leaves everything as it is when the account's list isn't known or one is recent", async () => {
    for (const clouds of [null, [fresh("a")]]) {
      const d = deps(clouds);
      expect(await makeCloudReady(d)).toBe("ready");
      expect(d.update).not.toHaveBeenCalled();
      expect(d.onWork).not.toHaveBeenCalled();
    }
  });

  it("wakes the main one and updates it when it turns out old", async () => {
    const d = deps([asleep("a", { main: true })]);
    expect(await makeCloudReady(d)).toBe("updated");
    expect(d.wake).toHaveBeenCalledExactlyOnceWith("a");
    expect(d.update).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("a woken one that is recent needs nothing more", async () => {
    const d = deps([asleep("a", { main: true })], { wake: vi.fn(async (id: string) => fresh(id)) });
    expect(await makeCloudReady(d)).toBe("ready");
    expect(d.update).not.toHaveBeenCalled();
  });

  it("waits for the agents, fails, or has no cloud", async () => {
    expect(await makeCloudReady(deps([old("a")], { update: vi.fn(async () => "waiting" as const) }))).toBe(
      "waiting",
    );
    const broken = vi.fn(async (): Promise<"updated" | "waiting"> => {
      throw new Error("no");
    });
    expect(await makeCloudReady(deps([old("a")], { update: broken }))).toBe("failed");
    const sleepy = vi.fn(async (): Promise<CloudComputer> => {
      throw new Error("no");
    });
    expect(await makeCloudReady(deps([asleep("a", { main: true })], { wake: sleepy }))).toBe("failed");
    expect(await makeCloudReady(deps([]))).toBe("no_cloud");
  });

  it("a failed update of one doesn't hold back a recent one already on the line", async () => {
    const broken = vi.fn(async (): Promise<"updated" | "waiting"> => {
      throw new Error("no");
    });
    expect(await makeCloudReady(deps([old("a"), fresh("b")], { update: broken }))).toBe("updated");
  });

  it("follows an update that already runs without asking for another", async () => {
    const d = deps([old("a", { updating: true })]);
    expect(await makeCloudReady(d)).toBe("updated");
    expect(d.follow).toHaveBeenCalledExactlyOnceWith("a");
    expect(d.update).not.toHaveBeenCalled();
  });
});

describe("allowOwnComputer", () => {
  const steps = () => {
    const order: string[] = [];
    return {
      order,
      open: vi.fn(async () => {
        order.push("open");
        return null;
      }),
      readyCloud: vi.fn(async () => {
        order.push("cloud");
        return "updated" as const;
      }),
      tellBot: vi.fn(async () => {
        order.push("bot");
      }),
    };
  };

  it("opens the access, makes the cloud ready, then tells the bot", async () => {
    const s = steps();
    expect(await allowOwnComputer(s)).toEqual({ kind: "told", cloud: "updated" });
    expect(s.order).toEqual(["open", "cloud", "bot"]);
  });

  it("tells the bot at once when the cloud waits for its agents", async () => {
    const s = steps();
    s.readyCloud.mockImplementation(async () => "waiting" as never);
    expect(await allowOwnComputer(s)).toEqual({ kind: "told", cloud: "waiting" });
    expect(s.tellBot).toHaveBeenCalledOnce();
  });

  it("touches neither the cloud nor the bot when the access didn't open", async () => {
    const s = steps();
    s.open.mockImplementation(async () => "changed" as never);
    expect(await allowOwnComputer(s)).toEqual({ kind: "not_opened", problem: "changed" });
    expect(s.readyCloud).not.toHaveBeenCalled();
    expect(s.tellBot).not.toHaveBeenCalled();
  });

  it("a failed update keeps the access open, and the bot hears once, after the retry", async () => {
    const s = steps();
    s.readyCloud.mockImplementationOnce(async () => {
      throw new Error("no");
    });
    expect(await allowOwnComputer(s)).toEqual({ kind: "held", cloud: "failed" });
    expect(s.open).toHaveBeenCalledOnce();
    expect(s.tellBot).not.toHaveBeenCalled();

    // The retry: no second opening, and the bot is told exactly once.
    expect(await allowOwnComputer({ readyCloud: s.readyCloud, tellBot: s.tellBot })).toEqual({
      kind: "told",
      cloud: "updated",
    });
    expect(s.open).toHaveBeenCalledOnce();
    expect(s.tellBot).toHaveBeenCalledOnce();
    expect(s.order).toEqual(["open", "cloud", "bot"]);
  });

  it("without a cloud computer the bot isn't told yet", async () => {
    const s = steps();
    s.readyCloud.mockImplementation(async () => "no_cloud" as never);
    expect(await allowOwnComputer(s)).toEqual({ kind: "held", cloud: "no_cloud" });
    expect(s.tellBot).not.toHaveBeenCalled();
  });
});
