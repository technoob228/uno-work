import { describe, expect, it } from "vitest";

import { newTaskPlaceholder } from "./newTaskHint";

describe("newTaskPlaceholder", () => {
  it("names the bot the task goes to", () => {
    expect(newTaskPlaceholder("Cooper")).toBe("New task for Cooper…");
  });
});
