import { describe, expect, it } from "vitest";

import { conflictSourceLine } from "./DocumentStatusPill";
import { botDocId, fsDocId } from "./draftJournal";

describe("conflictSourceLine", () => {
  it("names the copy the draft disagrees with", () => {
    expect(conflictSourceLine("cloud:proj-1:/docs/a.md")).toBe("Conflict with the cloud copy");
    expect(conflictSourceLine(botDocId("bot-1", "doc-1"))).toBe("Conflict with the bot's copy");
    expect(conflictSourceLine(fsDocId("env-1", "/home/a.md"))).toBe("Conflict on disk");
  });
});
