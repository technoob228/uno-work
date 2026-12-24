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
  active: true,
  ...over,
});

function world(status: Partial<ProjectSyncSnapshot> = {}) {
  const api = {
    status: vi.fn(async () => ({ projects: [], elsewhere: [], ...status }) as unknown as ProjectSyncSnapshot),
    setEnabled: vi.fn(async () => undefined),
    answerOld: vi.fn(async () => undefined),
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

  it("the older question about projects is answered with it, the one about big ones is not", async () => {
    const ask = [{ projectId: "p1", title: "old" }] as unknown as ProjectSyncSnapshot["askAbout"];
    const older = world({ askAbout: ask });
    await older.go([project("shop"), project("course")]);
    expect(older.api.answerOld).toHaveBeenCalledTimes(1);
    expect(older.api.answerOld).toHaveBeenCalledWith({ turnOn: false });
    const big = world({ askAbout: ask, askKind: "big" });
    await big.go([project("shop")]);
    expect(big.api.answerOld).not.toHaveBeenCalled();
    const none = world();
    await none.go([project("shop")]);
    expect(none.api.answerOld).not.toHaveBeenCalled();
  });
});
