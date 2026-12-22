import { afterEach, expect, it, vi } from "vitest";

import { LATER_SINCE_STORAGE_KEY, laterCaptureSince } from "./laterApi";

afterEach(() => vi.unstubAllGlobals());

it("Later begins at the first start after the update and stays there", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  });
  expect(laterCaptureSince(1_000)).toBe(1_000);
  expect(stored.get(LATER_SINCE_STORAGE_KEY)).toBe("1000");
  expect(laterCaptureSince(9_000)).toBe(1_000);
});
