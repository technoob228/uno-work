import type { EnvironmentId, ProjectId, ProjectSecretsList, ProjectSyncSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { copiesOf, holdsBack, syncedName } from "./keptKey";
import {
  answerFor,
  answersFor,
  countAll,
  EMPTY_DRAFT,
  keysLine,
  type KeysProject,
  newKeysLabel,
  putOff,
  tickAll,
  tickKey,
} from "./keysDraft";

const project = (key: string, names: readonly string[], kept: readonly string[] = []): KeysProject => ({
  key,
  title: key,
  look: {
    keys: names.map((name) => ({ name, choice: kept.includes(name) ? "keep" : "new" })),
    stay: [],
  },
});

const shop = project("shop", ["A", "B", "C"], ["C"]);
const site = project("site", ["A"]);
const both = [shop, site];

describe("the keys before a project goes", () => {
  it("everything is ticked but what was kept before", () => {
    expect(keysLine(EMPTY_DRAFT, both)).toBe("Keys: 3 of 4");
    expect(answersFor(EMPTY_DRAFT, both)).toEqual({
      shop: { send: ["A", "B"], keep: ["C"] },
      site: { send: ["A"], keep: [] },
    });
  });

  it("the same name in two projects is two ticks", () => {
    const draft = tickKey(EMPTY_DRAFT, both, "shop", "A", false);
    expect(answerFor(draft, shop)?.keep).toEqual(["A", "C"]);
    expect(answerFor(draft, site)?.send).toEqual(["A"]);
  });

  it("All and None", () => {
    expect(countAll(tickAll(EMPTY_DRAFT, both, both, true), both)).toEqual({ on: 4, total: 4 });
    const none = tickAll(EMPTY_DRAFT, both, both, false);
    expect(keysLine(none, both)).toBe("Keys: 0 of 4");
    expect(answerFor(none, shop)).toEqual({ send: [], keep: ["A", "B", "C"] });
  });

  it("Later decides nothing, and a tick after it starts from none", () => {
    const later = putOff(EMPTY_DRAFT);
    expect(keysLine(later, both)).toBe("Keys: later");
    expect(answerFor(later, shop)).toEqual({ send: [], keep: [] });
    expect(countAll(tickKey(later, both, "shop", "B", true), both).on).toBe(1);
  });

  it("nothing to choose, nothing to say; not known isn't none", () => {
    expect(keysLine(EMPTY_DRAFT, [project("empty", [])])).toBeNull();
    expect(answerFor(EMPTY_DRAFT, { key: "x", title: "x", look: null })).toBeNull();
    expect([newKeysLabel(1), newKeysLabel(3)]).toEqual(["1 new key", "3 new keys"]);
  });
});

describe("a key the cloud lacks", () => {
  const entry = (projectId: string, more = {}) => ({ projectId, enabled: true, name: "shop", ...more });
  const at = (environmentId: string, ...projects: readonly object[]) => ({
    environmentId: environmentId as EnvironmentId,
    status: { projects } as unknown as ProjectSyncSnapshot,
  });
  const statuses = [
    at("cloud", entry("p1")),
    at("mac", entry("p2")),
    at("old", entry("p3", { enabled: false })),
    at("theirs", entry("p4", { team: { id: 1, owner: "Ann" } })),
  ];
  const cloud = { environmentId: "cloud" as EnvironmentId, projectId: "p1" as ProjectId };

  it("is looked for in the same project on the person's other computers", () => {
    expect(syncedName(statuses, cloud)).toBe("shop");
    expect(copiesOf(statuses, "shop", cloud.environmentId)).toEqual([
      { environmentId: "mac", projectId: "p2" },
    ]);
    expect(syncedName(statuses, { ...cloud, environmentId: "theirs" as EnvironmentId })).toBeNull();
  });

  it("is offered only where it really stays", () => {
    const list = (secret: object) => ({ secrets: [{ name: "A", ...secret }] }) as unknown as ProjectSecretsList;
    expect(holdsBack(list({ inFile: true, inVault: false, choice: "keep" }), "A")).toBe(true);
    expect(holdsBack(list({ inFile: true, inVault: false, choice: "new" }), "A")).toBe(true);
    expect(holdsBack(list({ inFile: true, inVault: true, choice: "keep" }), "A")).toBe(false);
    expect(holdsBack(list({ inFile: false, inVault: false }), "A")).toBe(false);
    expect(holdsBack(undefined, "A")).toBe(false);
  });
});
