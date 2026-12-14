import { describe, expect, it } from "vitest";

import { TASK_STATUS_LABEL } from "../components/uno2/BotTaskTrace";
import { handLabel, withoutSignInConnections } from "./useUno2Computers";

describe("the personal cloud session is never a computer", () => {
  it("leaves the plan's sign-in connection out of the account's computers", () => {
    const rows = [
      { environmentId: "env-mac", label: "MacBook" },
      { environmentId: "env-session", label: "Personal cloud session" },
      { environmentId: null, label: "Asleep box" },
    ];
    expect(withoutSignInConnections(rows, ["env-session"]).map((row) => row.label)).toEqual([
      "MacBook",
      "Asleep box",
    ]);
    expect(withoutSignInConnections(rows, [])).toBe(rows);
  });

  it("names the place a plan's task runs as Uno cloud, never token-vm", () => {
    expect(handLabel("token-vm")).toBe("Uno cloud");
    expect(handLabel("computer:token-vm")).toBe("Uno cloud");
    expect(handLabel("ephemeral")).toBe("Uno cloud");
    expect(
      handLabel("computer:42", [{ id: "a", name: "Office", environmentId: null, boxId: 42 }]),
    ).toBe("Office");
  });

  it("calls a task waiting for room in Uno cloud calmly", () => {
    expect(TASK_STATUS_LABEL.queued).toBe("Waiting in line");
  });
});
