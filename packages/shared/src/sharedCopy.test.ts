import type { FilesDriveShare } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  copyKeyIn,
  linkOpensFor,
  newCopyFolder,
  olderLinksForOthers,
  uploadSharedCopy,
  withoutCopyFolder,
} from "./sharedCopy.ts";

const OWN = "0123456789abcdef0123456789abcdef";

describe("a copy made to share", () => {
  it("gets a folder of its own that can't be guessed, and keeps the file's name", () => {
    const folders = new Set(Array.from({ length: 50 }, () => newCopyFolder()));
    expect(folders.size).toBe(50);
    for (const folder of folders) expect(folder).toMatch(/^Shared\/[0-9a-f]{32}$/);
    expect(newCopyFolder("sent-from-chats")).toMatch(/^sent-from-chats\/[0-9a-f]{32}$/);
    expect(copyKeyIn("Shared/x", "/Users/me/site/pricing.md")).toBe("Shared/x/pricing.md");
    expect(copyKeyIn("Shared/x", "C:\\work\\report.pdf")).toBe("Shared/x/report.pdf");
  });

  it("people read its place without the random folder", () => {
    expect(withoutCopyFolder(`Shared/${OWN}/report.pdf`)).toBe("Shared/report.pdf");
    expect(withoutCopyFolder("Shared/report.pdf")).toBe("Shared/report.pdf");
    expect(withoutCopyFolder(`Reports/${OWN}/q3.pdf`)).toBe(`Reports/${OWN}/q3.pdf`);
  });
});

describe("uploadSharedCopy", () => {
  function drive(result = { files: 1, skipped: [] as Array<{ name: string; reason: string }> }) {
    const prefixes: string[] = [];
    return {
      prefixes,
      api: {
        driveState: async () => ({ available: true, bucketId: 7, message: null }),
        cloudCopyToCloud: async (input: { readonly prefix: string }) => {
          prefixes.push(input.prefix);
          return result;
        },
      },
    };
  }

  it("two files with one name never share a key", async () => {
    const { api, prefixes } = drive();
    const first = await uploadSharedCopy(api, "/home/me/public/report.pdf");
    const second = await uploadSharedCopy(api, "/home/me/private/report.pdf");
    expect(first).toBe(`${prefixes[0]}report.pdf`);
    expect(second).toBe(`${prefixes[1]}report.pdf`);
    expect(first).not.toBe(second);
  });

  it("Update copy writes to the key of its own link, an old one included", async () => {
    const { api, prefixes } = drive();
    const key = await uploadSharedCopy(api, "/home/me/report.pdf");
    expect(await uploadSharedCopy(api, "/home/me/report.pdf", key)).toBe(key);
    expect(prefixes[1]).toBe(prefixes[0]);
    await uploadSharedCopy(api, "/home/me/report.pdf", "Shared/report.pdf");
    expect(prefixes[2]).toBe("Shared/");
    await expect(uploadSharedCopy(api, "/home/me/other.pdf", key)).rejects.toThrow(/another file/);
    expect(prefixes).toHaveLength(3);
  });

  it("no copy, no key: says why", async () => {
    const { api } = drive({ files: 0, skipped: [{ name: "a", reason: "too big" }] });
    await expect(uploadSharedCopy(api, "/home/me/a")).rejects.toThrow(/too big/);
  });
});

describe("olderLinksForOthers", () => {
  let id = 0;
  const link = (key: string, over: Partial<FilesDriveShare> = {}): FilesDriveShare => ({
    id: ++id,
    key,
    url: null,
    expiresAt: null,
    downloads: 0,
    createdVia: "app",
    createdAt: null,
    hasPassword: false,
    access: "link",
    ...over,
  });
  const people = (emails: string[], domains: string[] = []) => ({
    access: "people" as const,
    emails,
    domains,
  });
  const open = link("Shared/report.pdf");
  const second = link("Shared/report (2).pdf");
  const own = link(`Shared/${OWN}/report.pdf`, { access: "password", hasPassword: true });
  const chat = link(`sent-from-chats/${OWN}/report.pdf`);
  const bob = link(`Shared/${OWN}/report.pdf`, people(["bob@acme.test"]));
  const ana = link(`Shared/${OWN}/report.pdf`, people(["Ana@acme.test"]));
  const elsewhere = link("Reports/report.pdf");
  const other = link("Shared/plan.pdf");
  const all = [open, second, own, chat, bob, ana, elsewhere, other];
  const made = { id: 999, key: `Shared/${"f".repeat(32)}/report.pdf`, name: "report.pdf" };

  it("a link for people: every older link that lets in somebody else", () => {
    const list = { emails: ["ana@acme.test"], domains: [] };
    expect(olderLinksForOthers(all, { ...made, people: list })).toEqual([
      open,
      second,
      own,
      chat,
      bob,
    ]);
    expect(
      olderLinksForOthers(all, { ...made, people: { emails: [], domains: ["acme.test"] } }),
    ).toEqual([open, second, own, chat]);
  });

  it("a password link: links open without it, not links for people", () => {
    expect(olderLinksForOthers(all, { ...made, people: null })).toEqual([open, second, own, chat]);
  });

  it("never the new link itself", () => {
    expect(olderLinksForOthers([own], { ...made, id: own.id, people: null })).toEqual([]);
    expect(olderLinksForOthers([own], { ...made, id: null, key: own.key, people: null })).toEqual(
      [],
    );
    // A link the computer itself answers: every copy in the Drive is another link.
    expect(olderLinksForOthers([own], { ...made, id: null, key: null, people: null })).toEqual([
      own,
    ]);
  });

  it("a file of the Drive: only links to that very file", () => {
    const list = { emails: ["ana@acme.test"], domains: [] };
    expect(olderLinksForOthers(all, { ...made, key: "Reports/report.pdf", people: list })).toEqual([
      elsewhere,
    ]);
  });

  it("says who each one opens for; an older console's answer too", () => {
    expect(linkOpensFor(open)).toBe("Anyone with the link");
    expect(linkOpensFor({ hasPassword: true })).toBe("Anyone with the link and its password");
    expect(linkOpensFor(bob)).toMatch(/^Only .*bob@acme\.test/);
  });
});
