import { describe, expect, it } from "vitest";

import { guardedHelperCommand, helperMemoryLimitBytes } from "./helperGuard.ts";

const GIB = 1024 ** 3;

describe("helperMemoryLimitBytes", () => {
  it("is half of the computer, between 1.5 and 4 GB", () => {
    expect(helperMemoryLimitBytes(2 * GIB, {})).toBe(1.5 * GIB);
    expect(helperMemoryLimitBytes(4 * GIB, {})).toBe(2 * GIB);
    expect(helperMemoryLimitBytes(8 * GIB, {})).toBe(4 * GIB);
    expect(helperMemoryLimitBytes(48 * GIB, {})).toBe(4 * GIB);
  });

  it("can be set, and turned off with 0", () => {
    const set = (value: string) =>
      helperMemoryLimitBytes(8 * GIB, { UNO_WORK_HELPER_MEMORY_LIMIT_MB: value });
    expect(set("1024")).toBe(GIB);
    expect(set("0")).toBeNull();
    expect(set("lots")).toBe(4 * GIB);
  });
});

describe("guardedHelperCommand", () => {
  it("leaves the command alone on Windows", () => {
    expect(guardedHelperCommand("opencode.exe", ["serve"], "win32")).toEqual({
      command: "opencode.exe",
      args: ["serve"],
    });
  });
});
