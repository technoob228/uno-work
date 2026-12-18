import { afterEach, describe, expect, it, vi } from "vitest";

import {
  __resetAppCommandBusForTests,
  registerAppCommandHandler,
  runAppCommand,
} from "./commandBus";

afterEach(() => __resetAppCommandBusForTests());

describe("one undo stack, two kinds of undo", () => {
  it("«Отмени» by voice takes back the last thing said, not a ⌘K jump made after it", async () => {
    const undoHeading = vi.fn();
    const undoJump = vi.fn();
    registerAppCommandHandler("doc.heading", () => ({
      ok: true,
      summary: "heading",
      undo: undoHeading,
    }));
    registerAppCommandHandler("nav.open", () => ({ ok: true, summary: "Files", undo: undoJump }));
    await runAppCommand("doc.heading", { text: "Goals" }, { source: "dictation", quiet: true });
    await runAppCommand("nav.open", { place: "files" }, { source: "palette", quiet: true });

    const said = await runAppCommand("app.undo", {}, { source: "dictation", quiet: true });
    expect(said.outcome.ok).toBe(true);
    expect(undoHeading).toHaveBeenCalledOnce();
    expect(undoJump).not.toHaveBeenCalled();

    // ⌘Z / the toast's Undo still take back the very last action.
    await runAppCommand("app.undo", {}, { source: "button", quiet: true });
    expect(undoJump).toHaveBeenCalledOnce();
  });

  it("nothing said to undo: voice undo does nothing", async () => {
    const undoJump = vi.fn();
    registerAppCommandHandler("nav.open", () => ({ ok: true, summary: "Files", undo: undoJump }));
    await runAppCommand("nav.open", { place: "files" }, { source: "palette", quiet: true });
    const said = await runAppCommand("app.undo", {}, { source: "voice", quiet: true });
    expect(said.outcome.ok).toBe(false);
    expect(undoJump).not.toHaveBeenCalled();
  });
});
