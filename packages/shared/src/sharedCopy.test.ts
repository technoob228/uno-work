import type { FilesDriveShare } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  copiesWithoutLink,
  copyKeyIn,
  driveLinksToFile,
  deleteLinkCopy,
  linkOpensFor,
  linkTime,
  newCopyFolder,
  olderLinksForOthers,
  turnOffLink,
  uploadSharedCopy,
  withoutCopyFolder,
} from "./sharedCopy.ts";

const OWN = "0123456789abcdef0123456789abcdef";

describe("a copy made to share", () => {
  it("gets a folder of its own that can't be guessed, and keeps the file's name", () => {
    const folders = new Set(Array.from({ length: 50 }, () => newCopyFolder("/me/report.pdf")));
    expect(folders.size).toBe(50);
    for (const folder of folders) expect(folder).toMatch(/^Shared\/[0-9a-f]{32}$/);
    expect(newCopyFolder("/me/video.zip", { parent: "sent-from-chats" })).toMatch(
      /^sent-from-chats\/[0-9a-f]{32}$/,
    );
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
    expect(await uploadSharedCopy(api, "/home/me/report.pdf", { linkKey: key })).toBe(key);
    expect(prefixes[1]).toBe(prefixes[0]);
    await uploadSharedCopy(api, "/home/me/report.pdf", { linkKey: "Shared/report.pdf" });
    expect(prefixes[2]).toBe("Shared/");
    await expect(uploadSharedCopy(api, "/home/me/other.pdf", { linkKey: key })).rejects.toThrow(
      /another file/,
    );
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

describe("driveLinksToFile", () => {
  const file = { path: "/home/me/a/report.pdf", computer: "studio" };
  const link = (id: number, key: string) => ({ id, key }) as FilesDriveShare;
  const ids = (keys: ReadonlyArray<string>, of = file) => {
    const { sure, maybe } = driveLinksToFile(
      keys.map((key, at) => link(at, key)),
      of,
    );
    return { sure: sure.map(({ id }) => id), maybe: maybe.map(({ id }) => id) };
  };
  const copy = (path: string, computer?: string, parent?: string) =>
    `${newCopyFolder(path, { ...(computer ? { computer } : {}), ...(parent ? { parent } : {}) })}/${path.split("/").pop()}`;

  it("tells a copy of another file from the same folder: maybe this one before a rename", () => {
    const keys = [
      copy("/home/me/a/draft.PDF", "studio"),
      copy("/home/me/a/draft.txt", "studio"),
      copy("/home/me/b/draft.pdf", "studio"),
      copy("/home/me/a/draft.pdf", "laptop"),
      copy("/home/me/a/draft.pdf"),
      "Shared/draft.pdf",
    ];
    const { sure, maybe, beside } = driveLinksToFile(
      keys.map((key, at) => link(at, key)),
      file,
    );
    expect(beside.map(({ id }) => id)).toEqual([0]);
    expect([...sure, ...maybe]).toEqual([]);
  });

  it("is sure only of a copy marked with this very file", () => {
    expect(ids([copy(file.path, "studio"), copy(file.path, "studio")])).toEqual({
      sure: [0, 1],
      maybe: [],
    });
  });

  it("the same name from another folder or computer, unmarked or older is a maybe, never lost", () => {
    const keys = [
      copy("/home/me/b/report.pdf", "studio"),
      copy(file.path, "laptop"),
      copy(file.path),
      copy(file.path, undefined, "sent-from-chats"),
      `Shared/${OWN}/report.pdf`,
      "Shared/report.pdf",
      "Shared/report (2).pdf",
      "Clients/report.pdf",
    ];
    expect(ids(keys)).toEqual({ sure: [], maybe: [0, 1, 2, 3, 4, 5, 6, 7] });
  });

  it("another file isn't shown, nor one put into this file's folder", () => {
    const folder = newCopyFolder(file.path, { computer: "studio" });
    const keys = [copy("/home/me/a/plan.pdf", "studio"), `${folder}/signed.pdf`, "report.pdf.zip"];
    expect(ids(keys)).toEqual({ sure: [], maybe: [] });
  });

  it("a name with accents is the same name however the disk writes it", () => {
    const path = "/home/me/résumé.pdf";
    const key = copy(path.normalize("NFD"), "studio");
    expect(ids([key], { path: path.normalize("NFC"), computer: "studio" }).sure).toEqual([0]);
  });
});

describe("a link turned off and its copy", () => {
  const key = `Shared/${OWN}/report.pdf`;
  function uno(over: { links?: string[]; listFails?: boolean; objects?: string[] } = {}) {
    const links = (over.links ?? []).map((linkKey) => ({ key: linkKey }));
    const deleted: string[] = [];
    const revoked: number[] = [];
    return {
      links,
      deleted,
      revoked,
      api: {
        driveShareRevoke: async ({ id }: { readonly id: number }) => revoked.push(id),
        driveShareList: async () => {
          if (over.listFails) throw new Error("down");
          return { shares: links };
        },
        driveState: async () => ({ available: true, bucketId: 7, message: null }),
        cloudList: async () => ({
          objects: (over.objects ?? [key]).map((object) => ({
            key: object,
            name: "report.pdf",
            size: 2048,
            modifiedAt: null,
          })),
          truncated: false,
          listingSupported: true,
        }),
        cloudDelete: async (input: { readonly key: string }) => deleted.push(input.key),
      },
    };
  }

  it("Turn off deletes nothing; Delete copy deletes exactly one key", async () => {
    const { api, deleted, revoked } = uno({ links: ["Shared/plan.pdf"] });
    expect(await turnOffLink(api, { id: 5, key })).toEqual({ key, size: 2048 });
    expect(revoked).toEqual([5]);
    expect(deleted).toEqual([]);
    await deleteLinkCopy(api, key);
    expect(deleted).toEqual([key]);
  });

  it("offers nothing when another link opens the copy, or that can't be told", async () => {
    for (const drive of [
      uno({ links: [key] }),
      uno({ listFails: true }),
      uno({ links: Array.from({ length: 200 }, (_, index) => `Shared/${index}.pdf`) }),
      // Deleted by hand before.
      uno({ objects: [] }),
    ]) {
      expect(await turnOffLink(drive.api, { id: 5, key })).toBeNull();
      expect(drive.revoked).toEqual([5]);
      expect(drive.deleted).toEqual([]);
    }
  });

  it("never touches a file that isn't a copy made for one link", async () => {
    for (const other of [
      "Shared/report.pdf",
      "Reports/q3.pdf",
      `Shared/${OWN}/`,
      `Shared/${OWN}/more/report.pdf`,
      `sent-from-chats/${OWN}/report.pdf`,
      `Work/Shared/${OWN}/report.pdf`,
    ]) {
      const { api, deleted } = uno({ objects: [other] });
      expect(await turnOffLink(api, { id: 5, key: other }), other).toBeNull();
      await expect(deleteLinkCopy(api, other), other).rejects.toThrow();
      expect(deleted).toEqual([]);
    }
  });

  it("a link made to the copy in between keeps it", async () => {
    const { api, deleted, links } = uno();
    expect(await turnOffLink(api, { id: 5, key })).not.toBeNull();
    links.push({ key });
    await expect(deleteLinkCopy(api, key)).rejects.toThrow(/another link/);
    expect(deleted).toEqual([]);
  });
});

describe("copies no link opens anymore", () => {
  const NOW = Date.parse("2026-12-23T08:00:00Z");
  const OLD = "2026-12-23T07:07:00Z";
  function drive(keys: string[], linked: string[], modified: Record<string, string | null> = {}) {
    const asked: string[] = [];
    const listing = { truncated: false, listingSupported: true };
    return {
      asked,
      listing,
      api: {
        driveShareRevoke: async () => ({ ok: true }),
        driveShareList: async () => {
          asked.push("links");
          return { shares: linked.map((key) => ({ key })) };
        },
        driveState: async () => ({ available: true, bucketId: 7, message: null }),
        cloudList: async ({ prefix }: { readonly prefix: string }) => {
          asked.push(prefix);
          const under = keys.filter((key) => key.startsWith(prefix));
          const rest = under.map((key) => key.slice(prefix.length));
          return {
            folders: [...new Set(rest.filter((name) => name.includes("/")))].map((name) => ({
              prefix: `${prefix}${name.slice(0, name.indexOf("/") + 1)}`,
              name: name.slice(0, name.indexOf("/")),
            })),
            objects: under
              .filter((_, index) => !rest[index]!.includes("/"))
              .map((key) => ({
                key,
                name: key.slice(prefix.length),
                size: 48,
                modifiedAt: key in modified ? modified[key]! : OLD,
              })),
            ...listing,
          };
        },
        cloudDelete: async () => ({ deleted: 1 }),
      },
    };
  }
  const copyOf = (name: string) => `${newCopyFolder(name)}/${name}`;
  const offered = async (...given: Parameters<typeof drive>) =>
    (await copiesWithoutLink(drive(...given).api, NOW)).copies.map(({ key }) => key);

  it("finds them in the Drive itself, so a reload or another computer changes nothing", async () => {
    const off = copyOf("report.pdf");
    const live = copyOf("report.pdf");
    const { api, asked } = drive([off, live, "Shared/old.pdf", "Shared/mine/plan.pdf"], [live]);
    expect(await copiesWithoutLink(api, NOW)).toEqual({
      copies: [{ key: off, size: 48, modifiedAt: OLD }],
      more: 0,
    });
    // The links are read after the folders: a link made in between keeps its copy off this list.
    expect(asked).toEqual(["Shared/", "links", off.slice(0, off.lastIndexOf("/") + 1)]);
  });

  it("passes over a folder with anything else in it: that may be the person's own", async () => {
    const copy = copyOf("offer.pdf");
    const folder = copy.slice(0, copy.lastIndexOf("/"));
    expect(await offered([copy], [])).toEqual([copy]);
    expect(await offered([copy, `${folder}/signed contract.pdf`], [])).toEqual([]);
    expect(await offered([copy, `${folder}/mine/notes.txt`], [])).toEqual([]);
  });

  it("passes over a file that isn't the one the folder was made for", async () => {
    // The person deleted the copy, or renamed it, and keeps a file of their own there.
    expect(await offered([`${newCopyFolder("offer.pdf")}/signed contract.pdf`], [])).toEqual([]);
    // A folder from before folders were marked: nobody can say what lay there.
    expect(await offered([`Shared/${"a".repeat(32)}/offer.pdf`], [])).toEqual([]);
    // One name in the two ways computers write its letters is one name.
    const name = "Й отчёт.pdf";
    const other = `${newCopyFolder(name.normalize("NFD"))}/${name.normalize("NFC")}`;
    expect(await offered([other], [])).toEqual([other]);
  });

  it("passes over a copy younger than ten minutes: its link may still be on the way", async () => {
    const copy = copyOf("offer.pdf");
    expect(await offered([copy], [], { [copy]: "2026-12-23T07:50:01Z" })).toEqual([]);
    expect(await offered([copy], [], { [copy]: "2026-12-23T07:50:00Z" })).toEqual([copy]);
    expect(await offered([copy], [], { [copy]: null })).toEqual([]);
    expect(await offered([copy], [], { [copy]: "2026-12-23T09:00:00Z" })).toEqual([]);
  });

  it("passes over a folder the Drive didn't list in full", async () => {
    const { api, listing } = drive([copyOf("offer.pdf")], []);
    listing.truncated = true;
    expect((await copiesWithoutLink(api, NOW)).copies).toEqual([]);
  });

  it("says nothing when the list of links may be incomplete", async () => {
    const links = Array.from({ length: 200 }, (_, n) => `Reports/${n}.pdf`);
    const { api } = drive([copyOf("report.pdf")], links);
    expect(await copiesWithoutLink(api, NOW)).toEqual({ copies: [], more: 0 });
  });

  it("reads twenty of them at most and counts the rest", async () => {
    const keys = Array.from({ length: 23 }, () => copyOf("report.pdf"));
    const { api, asked } = drive(keys, []);
    const found = await copiesWithoutLink(api, NOW);
    expect(found.copies).toHaveLength(20);
    expect(found.more).toBe(3);
    expect(asked).toHaveLength(22);
  });
});

it("the time a link was made, to the minute; the year only when it isn't this one", () => {
  const now = new Date("2026-12-23T12:00:00");
  expect(linkTime("2026-12-23T07:07:00", now).replace(/\s/g, " ")).toBe("Dec 23, 7:07 AM");
  expect(linkTime("2025-12-23T07:07:00", now).replace(/\s/g, " ")).toBe("Dec 23, 2025, 7:07 AM");
});
