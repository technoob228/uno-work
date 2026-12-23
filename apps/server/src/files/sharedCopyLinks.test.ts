/**
 * Links to copies in Uno Drive, against a console that keeps a link as the
 * real one does: a key, and whatever lies there is what the link opens.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copiesWithoutLink, deleteLinkCopy, uploadSharedCopy } from "@t3tools/shared/sharedCopy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { driveLinkForFile } from "../manager/largeFileLink.ts";
import { cloudDelete, cloudList, copyToCloud } from "./cloudStorage.ts";
import { fakeCloud } from "./cloudStorage.testkit.ts";
import { driveShareCreate, driveShareList, driveShareRevoke } from "./drive.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "shared-copy-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function consoleWithLinks() {
  const cloud = fakeCloud();
  const links: Array<{ id: number; key: string; people: boolean }> = [];
  const answers = { links: (): unknown => ({ shares: [...links] }) };
  const deps = {
    ...cloud.deps,
    fetchJson: async (token: string, path: string, init?: RequestInit) => {
      if (path === "/api/v1/drive") {
        return { bucket_id: 7, used_bytes: 0, quota_bytes: 10_000 };
      }
      if (path === "/api/v1/drive/shares" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { key: string; emails?: string[] };
        const people = (body.emails?.length ?? 0) > 0;
        const link = { id: links.length + 1, key: body.key, people };
        links.push(link);
        return {
          id: link.id,
          key: link.key,
          access: people ? "people" : "link",
          emails: body.emails ?? [],
          domains: [],
          url: `https://uno.test/d/${link.id}`,
        };
      }
      if (path === "/api/v1/drive/shares") return answers.links();
      if (path.startsWith("/api/v1/drive/shares/") && init?.method === "DELETE") {
        const at = links.findIndex(({ id }) => path.endsWith(`/${id}`));
        links.splice(at, 1);
        return { ok: true };
      }
      return cloud.deps.fetchJson!(token, path, init);
    },
  };
  /** What somebody without an account sees at the link. */
  const openAsStranger = (id: number) => {
    const link = links.find((entry) => entry.id === id)!;
    return link.people ? "asked to sign in" : new TextDecoder().decode(cloud.objects.get(link.key));
  };
  const api = {
    driveState: async () => ({ available: true, bucketId: 7, message: null }),
    cloudCopyToCloud: (input: {
      readonly paths: ReadonlyArray<string>;
      readonly bucketId: number;
      readonly prefix: string;
    }) => copyToCloud(deps, input),
    driveShareList: () => driveShareList(deps),
    driveShareRevoke: ({ id }: { readonly id: number }) => driveShareRevoke(deps, id),
    cloudList: (input: { readonly bucketId: number; readonly prefix: string }) =>
      cloudList(deps, input),
    cloudDelete: (input: { readonly bucketId: number; readonly key: string }) =>
      cloudDelete(deps, input.bucketId, input.key),
  };
  const share = async (path: string, emails?: string[]) => {
    const key = await uploadSharedCopy(api, path);
    const link = await driveShareCreate(deps, { key, ...(emails ? { emails } : {}) });
    return { id: link.id, key };
  };
  return { deps, api, answers, links, openAsStranger, share, objects: cloud.objects };
}

async function twoFilesWithOneName() {
  const forAll = join(root, "public", "report.pdf");
  const forAna = join(root, "private", "report.pdf");
  await mkdir(join(root, "public"));
  await mkdir(join(root, "private"));
  await writeFile(forAll, "price list");
  await writeFile(forAna, "only for Ana");
  return { forAll, forAna };
}

describe("each link opens its own copy", () => {
  it("a file shared later under the same name stays out of a link made before", async () => {
    const uno = consoleWithLinks();
    const { forAll, forAna } = await twoFilesWithOneName();
    const first = await uno.share(forAll);
    const second = await uno.share(forAna, ["ana@acme.test"]);
    expect(uno.openAsStranger(first.id)).toBe("price list");
    expect(uno.openAsStranger(second.id)).toBe("asked to sign in");
    // Whoever downloads it gets the file's own name.
    for (const { key } of [first, second]) expect(key.split("/").pop()).toBe("report.pdf");
  });

  it("Update copy changes its own link only", async () => {
    const uno = consoleWithLinks();
    const { forAll, forAna } = await twoFilesWithOneName();
    const first = await uno.share(forAll);
    const second = await uno.share(forAna, ["ana@acme.test"]);
    await writeFile(forAna, "only for Ana, v2");
    await uploadSharedCopy(uno.api, forAna, { linkKey: second.key });
    expect(uno.openAsStranger(first.id)).toBe("price list");
    expect(new TextDecoder().decode(uno.objects.get(second.key))).toBe("only for Ana, v2");
    await writeFile(forAll, "price list v2");
    await uploadSharedCopy(uno.api, forAll, { linkKey: first.key });
    expect(uno.openAsStranger(first.id)).toBe("price list v2");
  });

  it("links given out before keep opening what they opened", async () => {
    const uno = consoleWithLinks();
    const { forAll, forAna } = await twoFilesWithOneName();
    await copyToCloud(uno.deps, { paths: [forAll], bucketId: 7, prefix: "Shared/" });
    const old = await driveShareCreate(uno.deps, { key: "Shared/report.pdf" });
    await uno.share(forAna, ["ana@acme.test"]);
    expect(uno.openAsStranger(old.id)).toBe("price list");
  });

  it("files too big for a messenger, sent from chats", async () => {
    const uno = consoleWithLinks();
    const { forAll, forAna } = await twoFilesWithOneName();
    expect(await driveLinkForFile(uno.deps, forAll)).toBe("https://uno.test/d/1");
    expect(await driveLinkForFile(uno.deps, forAna)).toBe("https://uno.test/d/2");
    expect(uno.openAsStranger(1)).toBe("price list");
    expect(uno.openAsStranger(2)).toBe("only for Ana");
    expect(uno.links.every((link) => link.key.endsWith("/report.pdf"))).toBe(true);
  });
});

describe("Delete copy", () => {
  it("is offered for the copy of a link that is off, and deletes that one", async () => {
    const uno = consoleWithLinks();
    const { forAll, forAna } = await twoFilesWithOneName();
    const first = await uno.share(forAll);
    const second = await uno.share(forAna);
    expect((await copiesWithoutLink(uno.api)).copies).toEqual([]);
    await uno.api.driveShareRevoke({ id: first.id });
    expect((await copiesWithoutLink(uno.api)).copies.map(({ key }) => key)).toEqual([first.key]);
    await deleteLinkCopy(uno.api, first.key);
    expect([...uno.objects.keys()]).toEqual([second.key]);
  });

  it.each([
    ["no list", {}],
    ["nothing", null],
    ["null for the list", { shares: null }],
  ])("the console answers with %s: that isn't 'no links'", async (_, answer) => {
    const uno = consoleWithLinks();
    const { forAll } = await twoFilesWithOneName();
    const { key } = await uno.share(forAll);
    uno.answers.links = () => answer;
    await expect(copiesWithoutLink(uno.api)).rejects.toThrow(/list of links/);
    await expect(deleteLinkCopy(uno.api, key)).rejects.toThrow(/list of links/);
    expect(uno.objects.has(key)).toBe(true);
  });
});
