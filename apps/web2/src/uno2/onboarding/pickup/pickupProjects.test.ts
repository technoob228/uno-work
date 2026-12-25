import type { EnvironmentId, ProjectId, ProjectSyncSnapshot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import type { KeysAnswer } from "../../../projectKeys/keysDraft";
import type { PickupProject } from "./pickupPlan";
import { keepOffCloud, syncPickupProjects } from "./pickupProjects";
import { projectKey } from "./pickupProposal";

const project = (slug: string, over: Partial<PickupProject> = {}): PickupProject => ({
  slug,
  title: slug,
  computerId: "cloud",
  path: `/w/${slug}`,
  canSync: true,
  ...over,
});

function world(status: Partial<ProjectSyncSnapshot> = {}, known = true) {
  const api = {
    status: vi.fn(async () => ({ projects: [], elsewhere: [], ...status }) as unknown as ProjectSyncSnapshot),
    setEnabled: vi.fn(async () => undefined),
    answerOld: vi.fn(async (_answer: { readonly turnOn: boolean }) => undefined),
    keysChoose: vi.fn(async (_answer: KeysAnswer & { readonly projectId: ProjectId }) => undefined),
  };
  const deps = {
    findLocalProjectIdByPath: vi.fn((path: string) =>
      path === "/w/new" ? null : (`id:${path}` as ProjectId),
    ),
    createLocalProject: vi.fn(async () => "id:created" as ProjectId),
    enableProjectSync: vi.fn(async (_id: ProjectId) => true as boolean | void),
  };
  const at = (
    projects: readonly PickupProject[],
    kept: readonly PickupProject[] = [],
    keys: Readonly<Record<string, KeysAnswer>> = {},
  ) => ({
    projects,
    keys,
    kept: new Set(kept.map(projectKey)),
    deps,
    environmentOf: (id: string) => (id === "away" ? null : (`env-${id}` as EnvironmentId)),
    projectsKnown: () => known,
    syncApi: () => api,
  });
  const go = (
    projects: readonly PickupProject[],
    kept?: readonly PickupProject[],
    keys?: Readonly<Record<string, KeysAnswer>>,
  ) => syncPickupProjects(at(projects, kept, keys));
  return { api, deps, at, go };
}

describe("the projects of the entry", () => {
  it("go to the cloud, one that isn't in Uno Work yet is added first; one kept off is turned off", async () => {
    const { api, deps, go } = world();
    const own = project("own");
    await expect(go([project("shop"), project("new"), own], [own])).resolves.toEqual({ stuck: [], waiting: [] });
    expect(deps.enableProjectSync.mock.calls.map(([id]) => id)).toEqual(["id:/w/shop", "id:created"]);
    expect(deps.createLocalProject).toHaveBeenCalledWith({
      path: "/w/new",
      title: "new",
      environmentId: "cloud",
    });
    expect(api.setEnabled).toHaveBeenCalledWith({ projectId: "id:/w/own", enabled: false });
  });

  it("the computer hears which keys go before a project starts; one that didn't hear it doesn't start", async () => {
    const { api, deps, go } = world({
      askAbout: [{ projectId: "id:/w/shop" as ProjectId, title: "shop" }],
    });
    const shop = project("shop");
    const fresh = project("new");
    const answer = { send: ["A"], keep: ["B"] };
    const said: string[] = [];
    api.keysChoose.mockImplementation(async ({ projectId }) => {
      if (projectId === ("id:/w/shop" as ProjectId)) throw new Error("offline");
      said.push(`keys ${projectId}`);
    });
    deps.enableProjectSync.mockImplementation(async (id) => {
      said.push(`on ${id}`);
    });
    const end = await go([shop, fresh], [], {
      [projectKey(shop)]: answer,
      [projectKey(fresh)]: answer,
    });
    expect(said).toEqual(["keys id:created", "on id:created"]);
    expect(api.keysChoose).toHaveBeenCalledWith({ projectId: "id:created", ...answer });
    // Its own question isn't answered for it either: that would start it.
    expect(api.answerOld).not.toHaveBeenCalled();
    expect(end.stuck).toEqual(["shop"]);
  });

  it("one that can't start stays, and the others go", async () => {
    const { deps, go } = world();
    deps.enableProjectSync.mockImplementation(async (id) => {
      if (id === "id:/w/shop") throw new Error("offline");
      return id !== "id:/w/course";
    });
    const all = [project("shop"), project("course"), project("ok"), project("far", { computerId: "away" })];
    expect((await go(all)).stuck.toSorted()).toEqual(["course", "far", "shop"]);
  });

  it("one kept off comes back until its computer has taken the word, and nothing of it is turned on", async () => {
    const { api, deps, go } = world();
    const own = project("own");
    const far = project("far", { computerId: "away" });
    const unknown = project("new");
    const kept = [own, far, unknown];
    api.setEnabled.mockRejectedValueOnce(new Error("offline"));
    await expect(go([project("shop"), ...kept], kept)).resolves.toEqual({
      stuck: [],
      waiting: [own, far, project("shop")],
    });
    await expect(go([own], [own])).resolves.toEqual({ stuck: [], waiting: [] });
    // Its other projects wait for the word too.
    expect(deps.enableProjectSync).not.toHaveBeenCalled();
    expect(deps.createLocalProject).not.toHaveBeenCalled();
  });

  it("a project isn't found while its computer's list is still coming: told again later", async () => {
    const own = project("new");
    await expect(world({}, false).go([own], [own])).resolves.toEqual({ stuck: [], waiting: [own] });
    await expect(world().go([own], [own])).resolves.toEqual({ stuck: [], waiting: [] });
  });

  it("a computer that hangs counts as not told", async () => {
    vi.useFakeTimers();
    try {
      const own = project("own");
      const { api, at } = world();
      api.setEnabled.mockReturnValue(new Promise(() => undefined));
      const told = keepOffCloud(at([own, project("shop")], [own]));
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(told).resolves.toEqual([own]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a computer that asks about its older projects", () => {
    const ask = (...titles: readonly string[]) =>
      titles.map((title) => ({ projectId: `id:/w/${title}`, title })) as unknown as NonNullable<
        ProjectSyncSnapshot["askAbout"]
      >;

    it("hears yes when the entry covered them all: it starts them itself", async () => {
      const { api, deps, go } = world({ askAbout: ask("old", "older") });
      const kept = project("mine");
      await go([project("shop"), project("old"), project("older"), kept], [kept]);
      expect(api.answerOld.mock.calls).toEqual([[{ turnOn: true }]]);
      expect(deps.enableProjectSync.mock.calls.map(([id]) => id)).toEqual(["id:/w/shop"]);
      // The one that stays was decided before the yes, so the yes isn't about it.
      expect(api.setEnabled.mock.invocationCallOrder[0]).toBeLessThan(
        api.answerOld.mock.invocationCallOrder[0]!,
      );
    });

    it("hears no yes while it doesn't know which one stays", async () => {
      const { api, deps, go } = world({ askAbout: ask("old") });
      api.setEnabled.mockRejectedValue(new Error("offline"));
      const kept = project("mine");
      const result = await go([project("old"), kept], [kept]);
      expect(result.waiting).toEqual([kept, project("old")]);
      expect(api.answerOld).not.toHaveBeenCalled();
      expect(deps.enableProjectSync).not.toHaveBeenCalled();
    });

    it("asks on about those the entry didn't name", async () => {
      const { api, deps, go } = world({ askAbout: ask("old", "unseen") });
      await go([project("shop"), project("old")]);
      expect(api.answerOld).not.toHaveBeenCalled();
      expect(deps.enableProjectSync).toHaveBeenCalledTimes(2);
    });

    it("asks on about the too big ones, and one that can't hear gets them one by one", async () => {
      const big = world({ askAbout: ask("shop"), askKind: "big" });
      await big.go([project("shop")]);
      expect(big.api.answerOld).not.toHaveBeenCalled();
      expect(big.deps.enableProjectSync).toHaveBeenCalledTimes(1);
      const deaf = world({ askAbout: ask("shop") });
      deaf.api.answerOld.mockRejectedValue(new Error("offline"));
      await expect(deaf.go([project("shop")])).resolves.toEqual({ stuck: [], waiting: [] });
      expect(deaf.deps.enableProjectSync).toHaveBeenCalledTimes(1);
    });
  });
});
