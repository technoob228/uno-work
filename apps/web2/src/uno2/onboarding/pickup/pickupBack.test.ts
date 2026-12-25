import type { ProjectSyncSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { backOfferText, parseBackOffer, projectsOfBack, saveBackOffer } from "./pickupBack";
import type { PickupPlan, PickupProject } from "./pickupPlan";
import { projectKey } from "./pickupProposal";

const project = (slug: string, computerId = "studio", canSync = true): PickupProject => ({
  slug,
  title: slug,
  computerId,
  path: `/w/${slug}`,
  canSync,
});
const box = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
};

describe("the projects of a computer that is back", () => {
  const plan: PickupPlan = {
    bots: [],
    plansWaiting: 0,
    projects: [
      project("reports"),
      project("decided"),
      project("downloads", "studio", false),
      project("shop", "cloud"),
    ],
  };
  const ask = (status: () => Promise<ProjectSyncSnapshot | null>, kept: readonly string[] = []) =>
    projectsOfBack({
      plan,
      back: [{ id: "studio" }],
      kept: new Set(kept),
      idOf: (one) => `id:${one.slug}`,
      statusOf: status,
    });

  it("asks about its own ones that nobody has decided on, and only real projects", async () => {
    const decided = { projects: [{ projectId: "id:decided" }] } as unknown as ProjectSyncSnapshot;
    expect((await ask(async () => decided)).map((one) => one.slug)).toEqual(["reports"]);
    expect((await ask(() => Promise.reject(new Error("away")))).map((one) => one.slug)).toEqual([
      "reports",
      "decided",
    ]);
    // They have said no to that one already.
    expect(await ask(async () => decided, [projectKey(project("reports"))])).toEqual([]);
  });

  it("the question waits until answered, one for all computers of the same person", () => {
    const store = box();
    saveBackOffer({ account: "42", computers: ["Studio"], projects: [] }, store);
    expect(backOfferText(store)).toBeNull();
    saveBackOffer({ account: "42", computers: ["Studio"], projects: [project("reports")] }, store);
    saveBackOffer({ account: "42", computers: ["Mac"], projects: [project("site", "mac")] }, store);
    expect(parseBackOffer(backOfferText(store))).toEqual({
      account: "42",
      computers: ["Studio", "Mac"],
      projects: [project("reports"), project("site", "mac")],
    });
    saveBackOffer({ account: "43", computers: ["Mac"], projects: [project("own", "mac")] }, store);
    expect(parseBackOffer(backOfferText(store))?.projects.map((one) => one.slug)).toEqual(["own"]);
    saveBackOffer(null, store);
    expect(parseBackOffer(backOfferText(store))).toBeNull();
    expect(parseBackOffer("{broken")).toBeNull();
  });
});
