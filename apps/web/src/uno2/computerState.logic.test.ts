import { describe, expect, it } from "vitest";

import { computerState } from "./computerState.logic";

describe("computerState: one word, one dot on every screen", () => {
  it("says Asleep in blue, never an orange Idle", () => {
    expect(computerState({ status: "idle" })).toMatchObject({ word: "Asleep", dot: "bg-info" });
  });

  it("says Connected in green, and stays quiet about it", () => {
    expect(computerState({ status: "online" })).toMatchObject({
      word: "Connected",
      dot: "bg-success",
      quiet: true,
    });
  });

  it("names what is off in amber", () => {
    expect(computerState({ status: "online", strained: "disk" }).word).toBe("Disk almost full");
    expect(computerState({ status: "online", strained: "cpu" }).word).toBe("Busy");
    expect(computerState({ status: "online", needsUpdate: true })).toMatchObject({
      word: "Needs an update",
      dot: "bg-warning",
    });
  });

  it("says Offline in grey, whatever else is known", () => {
    expect(computerState({ status: "offline", needsUpdate: true })).toMatchObject({
      word: "Offline",
      dot: "bg-muted-foreground/40",
    });
  });
});
