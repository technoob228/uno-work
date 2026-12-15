import { parseUnoBox } from "@t3tools/shared/unoCloud";
import { describe, expect, it } from "vitest";

import { parseAccountComputer } from "../account/accountOverview";
import { isInvisibleBaseHost, withoutBaseHosts } from "./baseHost.logic";
import { handLabel } from "./useUno2Computers";

describe("the account's service machine is never one of the person's computers", () => {
  const boxes = [
    { name: "uno-work" },
    { name: "uno-product" },
    { name: "sterile-token-vm" },
    { name: "box-9", serviceHost: true },
    { name: "harness-box", isHarnessHost: true },
  ];

  it("old way: the console's marks and the token-vm name both hide it", () => {
    expect(withoutBaseHosts(boxes, (box) => isInvisibleBaseHost(box)).map((b) => b.name)).toEqual([
      "uno-work",
      "uno-product",
    ]);
  });

  it("new way: only the console's marks, a name alone hides nothing", () => {
    expect(
      withoutBaseHosts(boxes, (box) => isInvisibleBaseHost(box, { byName: false })).map(
        (b) => b.name,
      ),
    ).toEqual(["uno-work", "uno-product", "sterile-token-vm"]);
  });

  it("keeps the same list when nothing is hidden", () => {
    const mine = [{ name: "a" }, { name: "b" }];
    expect(withoutBaseHosts(mine, (box) => isInvisibleBaseHost(box))).toBe(mine);
  });

  it("reads the console's role and host kind from the box list", () => {
    const base = { id: 7, name: "box-7", status: "running" };
    expect(parseUnoBox({ ...base, role: "harness" })?.serviceHost).toBe(true);
    expect(parseUnoBox({ ...base, role: "harness_hands" })?.serviceHost).toBe(true);
    expect(parseUnoBox({ ...base, host_kind: "token_vm" })?.serviceHost).toBe(true);
    expect(parseUnoBox({ ...base, role: "work" })?.serviceHost).toBeUndefined();
    expect(parseAccountComputer({ ...base, role: "harness" })?.serviceHost).toBe(true);
    expect(parseAccountComputer({ ...base, role: "standalone" })?.serviceHost).toBeUndefined();
  });

  it("a task on the service machine reads as Uno cloud, not its name", () => {
    const computers = [
      { id: "env-1", name: "sterile-token-vm", boxId: 41 },
      { id: "env-2", name: "uno-work", boxId: 42 },
    ];
    expect(handLabel("computer:41", computers)).toBe("Uno cloud");
    expect(handLabel("computer:42", computers)).toBe("uno-work");
  });
});
