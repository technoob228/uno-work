import { describe, expect, it } from "vitest";

import { newBotComputers, setupComputers } from "./newBotComputers";

const CLOUD = { boxId: 395, connectedViaHelper: false };
const MAC = { boxId: null, connectedViaHelper: true };
const none = new Set<string>();

describe("computers of a bot made by setup", () => {
  it("an own computer the plan names isn't given unless it was shown", () => {
    const listNotLoaded = setupComputers([CLOUD, MAC], [], none);
    for (const named of ["computer:12", "mac:12", "12", " computer:12 ", "*", "Computer:12"]) {
      expect(newBotComputers([named, "computer:395"], listNotLoaded)).toEqual({
        allowed_computers: ["computer:395"],
        personal_mac_ids: [],
      });
    }
    expect(newBotComputers(["computer:12"])).toEqual({
      allowed_computers: ["ephemeral"],
      personal_mac_ids: [],
    });
  });

  it("shown and ticked is given by name; taken off is not, even when the plan names it", () => {
    expect(newBotComputers(["ephemeral"], setupComputers([], [{ id: "12" }], none))).toEqual({
      allowed_computers: ["ephemeral", "computer:12"],
      personal_mac_ids: ["computer:12"],
    });
    expect(
      newBotComputers(["computer:12"], setupComputers([], [{ id: "12" }], new Set(["12"]))),
    ).toEqual({ allowed_computers: ["ephemeral"], personal_mac_ids: [] });
  });

  it("a cloud computer with the number of an own one isn't a way in", () => {
    const off = setupComputers([{ boxId: 12, connectedViaHelper: false }], [{ id: "12" }], new Set(["12"]));
    expect(newBotComputers(["computer:12"], off).allowed_computers).toEqual(["ephemeral"]);
  });

  it("computers taken off one bot's card stay off that bot", () => {
    const shown = setupComputers([CLOUD], [{ id: "12" }], none);
    expect(newBotComputers(["ephemeral", "computer:12"], shown, ["ephemeral"])).toEqual({
      allowed_computers: ["ephemeral"],
      personal_mac_ids: [],
    });
  });
});
