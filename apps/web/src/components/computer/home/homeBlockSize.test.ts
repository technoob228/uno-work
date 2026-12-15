import { describe, expect, it } from "vitest";

import type { WorkspaceBlock } from "../../../uno2/types";
import {
  homeBlockSpan,
  homeBlockWidth,
  homeRows,
  homeSizeForWidth,
  resizeHomeBlock,
} from "./homeBlockSize";

describe("Home block widths", () => {
  it("keeps the width a block always had until the person picks one", () => {
    expect(homeBlockWidth(undefined, 4)).toBe("full");
    expect(homeBlockWidth(undefined, 2)).toBe("half");
    expect(homeBlockWidth(undefined, 1)).toBe("half");
  });

  it("reads the account's size: l is the whole row, m and s a half", () => {
    expect(homeBlockWidth("l", 2)).toBe("full");
    expect(homeBlockWidth("m", 4)).toBe("half");
    expect(homeBlockWidth("s", 4)).toBe("half");
  });

  it("writes only the contract's sizes, and a half takes one of two columns", () => {
    expect(homeSizeForWidth("half")).toBe("m");
    expect(homeSizeForWidth("full")).toBe("l");
    expect(homeBlockSpan("half")).toBe(1);
    expect(homeBlockSpan("full")).toBe(2);
  });
});

describe("Home rows", () => {
  const widths: Record<string, "half" | "full"> = {
    message: "full",
    resources: "half",
    limits: "half",
    files: "half",
    apps: "full",
    sites: "half",
  };
  const widthOf = (id: string) => widths[id] ?? "full";

  it("puts two halves side by side and a whole-row block alone", () => {
    expect(homeRows(["message", "resources", "limits", "apps"], widthOf)).toEqual([
      ["message"],
      ["resources", "limits"],
      ["apps"],
    ]);
  });

  it("leaves a half alone when a whole-row block follows it", () => {
    expect(homeRows(["resources", "limits", "files", "apps", "sites"], widthOf)).toEqual([
      ["resources", "limits"],
      ["files"],
      ["apps"],
      ["sites"],
    ]);
  });
});

describe("resizeHomeBlock", () => {
  const home: WorkspaceBlock[] = [
    { id: "home:message", type: "apps", label: "Message" },
    { id: "home-needs-you", type: "needs-you" },
    { id: "home:plan-limits", type: "apps" },
  ];

  it("sizes any Home block — the message box and sections too, not only widgets", () => {
    const next = resizeHomeBlock(home, "home:message", "m");
    expect(next.find((block) => block.id === "home:message")?.size).toBe("m");
    expect(resizeHomeBlock(home, "home-needs-you", "m")[1]?.size).toBe("m");
  });

  it("returns the same list when nothing changes", () => {
    const sized = resizeHomeBlock(home, "home:plan-limits", "l");
    expect(resizeHomeBlock(sized, "home:plan-limits", "l")).toBe(sized);
    expect(resizeHomeBlock(home, "nope", "m")).toBe(home);
  });
});
