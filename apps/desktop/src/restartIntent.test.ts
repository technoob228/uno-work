import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DESKTOP_RESTART_INTENT_FILE,
  parseDesktopRestartIntent,
} from "@t3tools/shared/desktopRestartIntent";
import { describe, expect, it, vi } from "vitest";

import { noteDesktopRestart } from "./restartIntent.ts";

describe("noteDesktopRestart", () => {
  it("leaves the next server a note it can read", () => {
    const stateDir = join(mkdtempSync(join(tmpdir(), "uno-restart-intent-")), "userdata");
    const now = Date.parse("2026-12-22T12:00:00.000Z");
    noteDesktopRestart(stateDir, now);
    const raw = readFileSync(join(stateDir, DESKTOP_RESTART_INTENT_FILE), "utf8");
    expect(parseDesktopRestartIntent(raw)).toEqual({ at: "2026-12-22T12:00:00.000Z" });
  });

  it("never stands in the way of the restart", () => {
    const file = join(mkdtempSync(join(tmpdir(), "uno-restart-intent-")), "not-a-dir");
    writeFileSync(file, "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(() => noteDesktopRestart(file)).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
