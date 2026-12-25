import type { ProjectSyncSnapshot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  ANSWER_WAIT_MS,
  answerBack,
  askedNow,
  backAnswered,
  type BackOffer,
  backOfferText,
  parseBackOffer,
  projectsOfBack,
  PUT_OFF_MS,
  putBackOff,
  saveBackOffer,
} from "./pickupBack";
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

  const offer = (over: Partial<BackOffer> = {}): BackOffer => ({
    account: "42",
    projects: [project("reports"), project("site", "mac")],
    ...over,
  });
  const slugs = (projects: readonly PickupProject[] | undefined) =>
    projects?.map((one) => one.slug);
  const kept = (store: ReturnType<typeof box>) => parseBackOffer(backOfferText(store));

  it("only the person who pressed is asked, and nobody while it isn't known who is here", () => {
    const here = { online: new Set(["studio", "mac"]), at: 1_000 };
    expect(slugs(askedNow(offer(), { ...here, account: "42" }))).toEqual(["reports", "site"]);
    expect(askedNow(offer(), { ...here, account: "43" })).toEqual([]);
    expect(askedNow(offer(), { ...here, account: null })).toEqual([]);
    expect(askedNow(null, { ...here, account: "42" })).toEqual([]);
  });

  it("somebody else has signed in while it stood on the screen: the press sends nothing", async () => {
    const send = vi.fn(async () => []);
    const press = (account: string | null) =>
      answerBack({ account: "42", accountNow: async () => account, send });
    expect(await press("43")).toBe("another-person");
    expect(await press(null)).toBe("silent");
    expect(send).not.toHaveBeenCalled();
    expect(await press("42")).toBe("done");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a computer that doesn't take it, or hangs, is no answer", async () => {
    const press = (send: () => Promise<readonly PickupProject[]>) =>
      answerBack({ account: "42", accountNow: async () => "42", send });
    expect(await press(async () => [project("reports")])).toBe("silent");
    expect(await press(() => Promise.reject(new Error("offline")))).toBe("silent");
    vi.useFakeTimers();
    try {
      const hangs = press(() => new Promise(() => undefined));
      await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
      expect(await hangs).toBe("silent");
    } finally {
      vi.useRealTimers();
    }
  });

  it("two are back and one sleeps again: asked about the one that is here, the other waits", () => {
    const store = box();
    saveBackOffer(offer(), store);
    const now = askedNow(kept(store), { account: "42", online: new Set(["mac"]), at: 1 });
    expect(slugs(now)).toEqual(["site"]);
    backAnswered("42", now, store);
    expect(slugs(kept(store)?.projects)).toEqual(["reports"]);
    backAnswered("42", [project("reports")], store);
    expect(backOfferText(store)).toBeNull();
  });

  it("put off: not asked for a while, then asked again; a computer that comes back asks at once", () => {
    const store = box();
    const asked = (at: number) =>
      slugs(askedNow(kept(store), { account: "42", online: new Set(["studio", "mac"]), at }));
    saveBackOffer(offer({ projects: [project("reports")] }), store);
    putBackOff("43", 1_000, store);
    expect(asked(1_001)).toEqual(["reports"]);
    putBackOff("42", 1_000, store);
    expect(asked(1_001)).toEqual([]);
    expect(asked(1_000 + PUT_OFF_MS)).toEqual(["reports"]);
    saveBackOffer(offer({ projects: [project("site", "mac")] }), store);
    expect(asked(1_001)).toEqual(["reports", "site"]);
  });

  it("another person's question takes the place of the first one's; what is broken is no question", () => {
    const store = box();
    saveBackOffer(offer({ projects: [] }), store);
    expect(backOfferText(store)).toBeNull();
    saveBackOffer(offer(), store);
    backAnswered("43", offer().projects, store);
    expect(slugs(kept(store)?.projects)).toEqual(["reports", "site"]);
    saveBackOffer({ account: "43", projects: [project("own", "mac")] }, store);
    expect(slugs(kept(store)?.projects)).toEqual(["own"]);
    expect(parseBackOffer("{broken")).toBeNull();
  });
});
