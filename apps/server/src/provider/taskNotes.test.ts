import { describe, expect, it } from "vitest";

import { permissionTouchesOnlyTaskNotes, taskNotePath, taskNotesBrief } from "./taskNotes.ts";

const note = taskNotePath("/state", "thread-1");
const notes = new Set([note, "/private/state/task-notes/thread-1.md"]);
// agy 1.6.0's request to edit a file (live, 17.12.2026).
const editRequest = (filePath: string, kind = "edit") =>
  ({
    sessionId: "s",
    toolCall: {
      toolCallId: "call_1",
      kind,
      title: "File ../state/task-notes/thread-1.md",
      locations: [{ path: filePath }],
      rawInput: { Path: filePath, Replacement: "x", Target: "y" },
    },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  }) as never;

describe("task notes", () => {
  it("live in Work's data, one file per chat", () => {
    expect(note).toBe("/state/task-notes/thread-1.md");
    expect(taskNotesBrief(note)).toContain(note);
  });

  it("are the only file Work lets the agent touch without a card", () => {
    expect(permissionTouchesOnlyTaskNotes(editRequest(note), notes)).toBe(true);
    expect(
      permissionTouchesOnlyTaskNotes(editRequest("/private/state/task-notes/thread-1.md"), notes),
    ).toBe(true);
    expect(
      permissionTouchesOnlyTaskNotes(editRequest("/state/task-notes/thread-2.md"), notes),
    ).toBe(false);
    expect(permissionTouchesOnlyTaskNotes(editRequest("/home/me/project/app.ts"), notes)).toBe(
      false,
    );
    expect(permissionTouchesOnlyTaskNotes(editRequest(note, "execute"), notes)).toBe(false);
    expect(permissionTouchesOnlyTaskNotes(editRequest(note, "delete"), notes)).toBe(false);
  });
});
