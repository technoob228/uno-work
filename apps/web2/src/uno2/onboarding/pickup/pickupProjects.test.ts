import type { EnvironmentId, ProjectId, ProjectSyncSnapshot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import type { PickupProject } from "./pickupPlan";
import { syncPickupProjects } from "./pickupProjects";
import { projectKey } from "./pickupProposal";

const project = (slug: string, over: Partial<PickupProject> = {}): PickupProject => ({
  slug,
  title: slug,
  computerId: "cloud",
  path: `/w/${slug}`,
  canSync: true,
  ...over,
});

function world(status: Partial<ProjectSyncSnapshot> = {}) {
  const api = {
    status: vi.fn(async () => ({ projects: [], elsewhere: [], ...status }) as unknown as ProjectSyncSnapshot),
    setEnabled: vi.fn(async () => undefined),
    answerOld: vi.fn(async (_answer: { readonly turnOn: boolean }) => undefined),
  };
  const deps = {
    findLocalProjectIdByPath: vi.fn((path: string) =>
      path === "/w/new" ? null : (`id:${path}` as ProjectId),
    ),
    createLocalProject: vi.fn(async () => "id:created" as ProjectId),
    enableProjectSync: vi.fn(async (_id: ProjectId) => true as boolean | void),
  };
  const go = (projects: readonly PickupProject[], kept: readonly PickupProject[] = []) =>
    syncPickupProjects({
      projects,
      kept: new Set(kept.map(projectKey)),
      deps,
      environmentOf: (id) => (id === "away" ? null : (`env-${id}` as EnvironmentId)),
      syncApi: () => api,
    });
  return { api, deps, go };
}

describe("the projects of the entry", () => {
  it("go to the cloud, one that isn't in Uno Work yet is added first; one kept off is turned off", async () => {
    const { api, deps, go } = world();
    const own = project("own");
    await expect(go([project("shop"), project("new"), own], [own])).resolves.toEqual([]);
    expect(deps.enableProjectSync.mock.calls.map(([id]) => id)).toEqual(["id:/w/shop", "id:created"]);
    expect(deps.createLocalProject).toHaveBeenCalledWith({
      path: "/w/new",
      title: "new",
      environmentId: "cloud",
    });
    expect(api.setEnabled).toHaveBeenCalledWith({ projectId: "id:/w/own", enabled: false });
  });

  it("one that can't start stays, and the others go", async () => {
    const { deps, go } = world();
    deps.enableProjectSync.mockImplementation(async (id) => {
      if (id === "id:/w/shop") throw new Error("offline");
      return id !== "id:/w/course";
    });
    const all = [project("shop"), project("course"), project("ok"), project("far", { computerId: "away" })];
    expect((await go(all)).toSorted()).toEqual(["course", "far", "shop"]);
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
      await expect(deaf.go([project("shop")])).resolves.toEqual([]);
      expect(deaf.deps.enableProjectSync).toHaveBeenCalledTimes(1);
    });
  });
});
