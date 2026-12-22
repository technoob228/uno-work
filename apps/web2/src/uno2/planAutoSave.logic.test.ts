import { describe, expect, it } from "vitest";

import { findSavedPlan, shouldAutoSavePlan } from "./planAutoSave.logic";
import type { AISource } from "./types";

const base = { signedIn: true, askedHere: false, sawSigningIn: false, alreadyTried: false };

describe("shouldAutoSavePlan", () => {
  it("saves a sign-in made here, once; never a plan that only shows as signed in", () => {
    expect(shouldAutoSavePlan({ ...base, askedHere: true })).toBe(true);
    expect(shouldAutoSavePlan({ ...base, sawSigningIn: true })).toBe(true);
    expect(shouldAutoSavePlan(base)).toBe(false);
    expect(shouldAutoSavePlan({ ...base, askedHere: true, signedIn: false })).toBe(false);
    expect(shouldAutoSavePlan({ ...base, askedHere: true, alreadyTried: true })).toBe(false);
  });
});

describe("findSavedPlan", () => {
  const cloud = {
    id: "c",
    kind: "harness_host",
    provider: "gemini",
    account_tag: "work",
    host_kind: "token_vm",
    host_state: "ready",
    harness_host_box_id: null,
  } as AISource;
  const mac = { ...cloud, id: "m", host_kind: "mac", host_state: null, computer_id: "env-mac" };
  const key = { ...cloud, id: "k", kind: "api_key" } as AISource;
  const sources = [key, mac as AISource, cloud];
  const find = (host: { id: string; boxId: number | null } | null, accountTag = "") =>
    findSavedPlan(sources, { provider: "gemini", host, accountTag })?.id ?? null;

  it("finds the same plan in the same place, by name when one is typed", () => {
    expect(find(null)).toBe("c");
    expect(find(null, "Work")).toBe("c");
    expect(find(null, "Family")).toBeNull();
    expect(find({ id: "env-mac", boxId: null })).toBe("m");
    expect(find({ id: "env-other", boxId: null })).toBeNull();
    expect(findSavedPlan(sources, { provider: "openai", host: null, accountTag: "" })).toBeNull();
  });
});
