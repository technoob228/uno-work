import { describe, expect, it } from "vitest";

import { linkRow, QUICK_PIN_LIMIT, quickPinGroups } from "./quickPin.logic";

const docs = {
  id: "docs",
  label: "Bot docs",
  rows: Array.from({ length: 7 }, (_, index) => ({
    op: { kind: "doc" as const, bot_id: "cooper", doc_id: `d${index}` },
    title: `Plan ${index}`,
    where: "Cooper",
  })),
};
const sites = {
  id: "sites",
  label: "Your sites",
  rows: [
    { op: { kind: "site" as const, url: "https://a.uno4.me" }, title: "a.uno4.me", where: "" },
  ],
};

describe("quick pin groups", () => {
  it("shows every row under its source, a few each until something is typed", () => {
    const groups = quickPinGroups("", [docs, sites, { id: "apps", label: "Apps", rows: [] }]);
    expect(groups.map((group) => group.label)).toEqual(["Bot docs", "Your sites"]);
    expect(groups[0]!.rows).toHaveLength(QUICK_PIN_LIMIT);
  });

  it("narrows by name and offers a pasted link first", () => {
    expect(
      quickPinGroups("plan 6", [docs, sites]).flatMap((g) => g.rows.map((r) => r.title)),
    ).toEqual(["Plan 6"]);
    const pasted = quickPinGroups("example.com/docs", [docs, sites]);
    expect(pasted[0]!.label).toBe("Link");
    expect(pasted[0]!.rows[0]!.op).toEqual({ kind: "site", url: "https://example.com/docs" });
    expect(linkRow("~/projects/app/")?.op).toEqual({ kind: "folder", path: "~/projects/app/" });
    expect(linkRow("launch plan")).toBeNull();
  });
});
