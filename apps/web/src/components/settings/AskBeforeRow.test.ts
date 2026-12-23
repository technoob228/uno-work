import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { askBeforeSummary, withAskBefore } from "./AskBeforeRow";

describe("Ask me first", () => {
  it("nothing is switched on by default, and the line says so", () => {
    expect(DEFAULT_SERVER_SETTINGS.askBefore).toEqual([]);
    expect(askBeforeSummary([])).toBe("Agents work without asking. Only deleting for good asks.");
  });

  it("switches one kind on and off and keeps the others", () => {
    const one = withAskBefore([], "email", true);
    expect(one).toEqual(["email"]);
    const two = withAskBefore(one, "internet", true);
    expect(two).toEqual(["email", "internet"]);
    expect(askBeforeSummary(two)).toBe("Agents ask before 2 of 7 kinds of actions.");
    expect(withAskBefore(two, "email", false)).toEqual(["internet"]);
  });
});
