import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { inferImageExtension, parseBase64DataUrl } from "./imageMime.ts";

describe("imageMime", () => {
  it("parses base64 data URL with mime type", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("parses base64 data URL with mime parameters", () => {
    expect(parseBase64DataUrl("data:image/png;charset=utf-8;base64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("rejects non-base64 data URL", () => {
    expect(parseBase64DataUrl("data:image/png;charset=utf-8,hello")).toBeNull();
  });

  it("rejects missing mime type", () => {
    expect(parseBase64DataUrl("data:;base64,SGVsbG8=")).toBeNull();
  });

  it("parses base64 data URL with spaces in payload", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVs bG8=\n")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("rejects characters outside base64 and an empty payload", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVs*G8=")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64,")).toBeNull();
    expect(parseBase64DataUrl("image/png;base64,SGVsbG8=")).toBeNull();
  });

  it("parses a 10 MB picture when V8 doesn't optimize regexes", () => {
    // V8 stops optimizing regexes in a process that has run for days; a greedy
    // regex over the payload threw RangeError there. The flag needs its own process.
    const script = `
      const { parseBase64DataUrl } = await import(${JSON.stringify(new URL("./imageMime.ts", import.meta.url).href)});
      const base64 = Buffer.alloc(10_000_000, 77).toString("base64");
      const parsed = parseBase64DataUrl("data:image/png;base64," + base64);
      console.log(parsed?.mimeType, parsed?.base64 === base64);
    `;
    const run = spawnSync(
      process.execPath,
      ["--no-regexp-optimization", "--input-type=module", "-e", script],
      { encoding: "utf8" },
    );
    expect(run.stderr).not.toContain("RangeError");
    expect(run.stdout.trim()).toBe("image/png true");
  }, 20_000);

  it("does not read inherited keys from mime extension map", () => {
    expect(inferImageExtension({ mimeType: "constructor" })).toBe(".bin");
  });
});
