import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import { fileNameMatches, fileNameNeedles } from "@t3tools/shared/fileNameSearch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { atomicWriteFile } from "./atomicWrite.ts";
import {
  createFolder,
  deleteEntries,
  invalidateListFolderCache,
  listFolder,
  moveEntries,
  renameEntry,
  searchByName,
} from "./fileManager.ts";
import {
  FilesPathError,
  numberedName,
  resolveFilesRoot,
  resolveInsideRoot,
  validateEntryName,
} from "./filesPaths.ts";

let sandbox: string;
let root: string;
let outside: string;

beforeEach(async () => {
  sandbox = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), "uno-files-")));
  root = nodePath.join(sandbox, "home");
  outside = nodePath.join(sandbox, "elsewhere");
  fs.mkdirSync(nodePath.join(root, "Documents"), { recursive: true });
  fs.mkdirSync(nodePath.join(root, ".ssh"));
  fs.mkdirSync(outside);
  fs.writeFileSync(nodePath.join(root, "Documents", "report.docx"), "docx");
  fs.writeFileSync(nodePath.join(root, "notes.md"), "# notes");
  fs.writeFileSync(nodePath.join(root, ".ssh", "id_rsa"), "key");
  fs.writeFileSync(nodePath.join(outside, "secret.txt"), "secret");
  fs.symlinkSync(outside, nodePath.join(root, "escape"));
  root = await resolveFilesRoot(root);
});

afterEach(() => {
  invalidateListFolderCache();
  vi.restoreAllMocks();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

async function expectRefusal(promise: Promise<unknown>, code: FilesPathError["code"]) {
  await expect(promise).rejects.toBeInstanceOf(FilesPathError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe("resolveInsideRoot", () => {
  it("accepts paths inside the root", async () => {
    expect(await resolveInsideRoot(root, nodePath.join(root, "notes.md"))).toBe(
      nodePath.join(root, "notes.md"),
    );
  });

  it("refuses relative paths, traversal and symlinks out of the root", async () => {
    await expectRefusal(resolveInsideRoot(root, "notes.md"), "invalid_path");
    await expectRefusal(resolveInsideRoot(root, `${root}/../elsewhere/secret.txt`), "outside_root");
    await expectRefusal(resolveInsideRoot(root, "/etc/passwd"), "outside_root");
    await expectRefusal(resolveInsideRoot(root, `${root}-evil/x`), "outside_root");
    await expectRefusal(resolveInsideRoot(root, `${root}/escape/secret.txt`), "outside_root");
    await expectRefusal(resolveInsideRoot(root, `${root}/notes.md\0`), "invalid_path");
    await expectRefusal(resolveInsideRoot(root, `${root}/missing.txt`), "not_found");
  });

  it("resolves not-yet-existing paths through their parent", async () => {
    expect(await resolveInsideRoot(root, `${root}/new.txt`, { mustExist: false })).toBe(
      nodePath.join(root, "new.txt"),
    );
    await expectRefusal(
      resolveInsideRoot(root, `${root}/escape/new.txt`, { mustExist: false }),
      "outside_root",
    );
  });
});

describe("names", () => {
  it("validates what a person types", () => {
    expect(validateEntryName("Q3 report.docx")).toBe("Q3 report.docx");
    for (const bad of ["", "   ", ".", "..", "a/b", "a\\b", "a\0b", "x".repeat(256)]) {
      expect(() => validateEntryName(bad), JSON.stringify(bad)).toThrow(FilesPathError);
    }
  });

  it("numbers duplicates before the extension", () => {
    expect(numberedName("report.docx", 2)).toBe("report (2).docx");
    expect(numberedName("Makefile", 3)).toBe("Makefile (3)");
    expect(numberedName(".env", 2)).toBe(".env (2)");
  });
});

describe("listFolder", () => {
  it("lists folders first, hides dotfiles unless asked", async () => {
    const result = await listFolder(root, {});
    expect(result.path).toBe(root);
    expect(result.parentPath).toBeNull();
    expect(result.entries.map((entry) => entry.name)).toEqual(["Documents", "escape", "notes.md"]);
    const withHidden = await listFolder(root, { showHidden: true });
    expect(withHidden.entries.find((entry) => entry.name === ".ssh")?.hidden).toBe(true);
  });

  it("refuses to list outside the root", async () => {
    await expectRefusal(listFolder(root, { path: outside }), "outside_root");
    await expectRefusal(listFolder(root, { path: `${root}/escape` }), "outside_root");
  });

  it("caches sorted listings per (dir, showHidden), speeds up repeated calls, and invalidates on writes/mutations", async () => {
    const bigDir = nodePath.join(root, "BigDir");
    fs.mkdirSync(bigDir);
    for (let i = 0; i < 400; i += 1) {
      fs.writeFileSync(nodePath.join(bigDir, `item-${i}.txt`), `body-${i}`);
    }
    fs.writeFileSync(nodePath.join(bigDir, ".secret"), "hidden");

    const readdirSpy = vi.spyOn(fsPromises, "readdir");

    const coldStart = performance.now();
    const first = await listFolder(root, { path: bigDir });
    const coldMs = performance.now() - coldStart;
    expect(first.entries).toHaveLength(400);
    // Numeric natural sort via cached Intl.Collator puts item-2 before item-10.
    expect(first.entries[0]?.name).toBe("item-0.txt");
    expect(first.entries[2]?.name).toBe("item-2.txt");
    expect(first.entries[10]?.name).toBe("item-10.txt");
    expect(readdirSpy).toHaveBeenCalledTimes(1);

    // Warm hit: zero readdir syscalls and markedly faster than cold walk.
    const warmStart = performance.now();
    const second = await listFolder(root, { path: bigDir });
    const warmMs = performance.now() - warmStart;
    expect(second.entries).toHaveLength(400);
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(warmMs).toBeLessThan(coldMs);

    // Different showHidden key is cached independently.
    const hiddenRes = await listFolder(root, { path: bigDir, showHidden: true });
    expect(hiddenRes.entries).toHaveLength(401);
    expect(readdirSpy).toHaveBeenCalledTimes(2);

    // atomicWriteFile invalidates the parent folder cache immediately.
    await atomicWriteFile({
      targetPath: nodePath.join(bigDir, "added-by-atomic.md"),
      data: Buffer.from("new"),
    });
    const afterWrite = await listFolder(root, { path: bigDir });
    expect(afterWrite.entries).toHaveLength(401);
    expect(readdirSpy).toHaveBeenCalledTimes(3);

    // deleteEntries invalidates cache immediately too.
    await deleteEntries(root, [nodePath.join(bigDir, "added-by-atomic.md")]);
    const afterDelete = await listFolder(root, { path: bigDir });
    expect(afterDelete.entries).toHaveLength(400);
    expect(readdirSpy).toHaveBeenCalledTimes(4);
  });
});

describe("mutations", () => {
  it("creates folders and refuses duplicates", async () => {
    const entry = await createFolder(root, { parentPath: root, name: "Photos" });
    expect(entry.kind).toBe("directory");
    await expectRefusal(createFolder(root, { parentPath: root, name: "Photos" }), "exists");
  });

  it("renames with each conflict policy", async () => {
    fs.writeFileSync(nodePath.join(root, "a.txt"), "A");
    fs.writeFileSync(nodePath.join(root, "b.txt"), "B");
    await expectRefusal(renameEntry(root, { path: `${root}/a.txt`, newName: "b.txt" }), "exists");
    const kept = await renameEntry(root, {
      path: `${root}/a.txt`,
      newName: "b.txt",
      onConflict: "keepBoth",
    });
    expect(kept.entry.name).toBe("b (2).txt");
    const replaced = await renameEntry(root, {
      path: kept.entry.path,
      newName: "b.txt",
      onConflict: "replace",
    });
    expect(replaced.entry.name).toBe("b.txt");
    expect(fs.readFileSync(nodePath.join(root, "b.txt"), "utf8")).toBe("A");
  });

  it("refuses renaming the root or into another folder", async () => {
    await expectRefusal(renameEntry(root, { path: root, newName: "x" }), "forbidden");
    await expectRefusal(
      renameEntry(root, { path: `${root}/notes.md`, newName: "../notes.md" }),
      "invalid_name",
    );
  });

  it("moves, keeps both on conflict and refuses moving a folder into itself", async () => {
    fs.writeFileSync(nodePath.join(root, "Documents", "notes.md"), "other");
    const moved = await moveEntries(root, {
      paths: [`${root}/notes.md`],
      destinationPath: `${root}/Documents`,
    });
    expect(moved[0]?.entry.name).toBe("notes (2).md");
    fs.mkdirSync(nodePath.join(root, "Documents", "Inner"));
    await expectRefusal(
      moveEntries(root, {
        paths: [`${root}/Documents`],
        destinationPath: `${root}/Documents/Inner`,
      }),
      "forbidden",
    );
    await expectRefusal(
      moveEntries(root, { paths: [`${root}/Documents/report.docx`], destinationPath: outside }),
      "outside_root",
    );
  });

  it("deletes files and folders but never the root or outside it", async () => {
    await deleteEntries(root, [`${root}/Documents`]);
    expect(fs.existsSync(nodePath.join(root, "Documents"))).toBe(false);
    await expectRefusal(deleteEntries(root, [root]), "forbidden");
    await expectRefusal(deleteEntries(root, [`${outside}/secret.txt`]), "outside_root");
    await expectRefusal(deleteEntries(root, [`${root}/escape/secret.txt`]), "outside_root");
    expect(fs.existsSync(nodePath.join(outside, "secret.txt"))).toBe(true);
  });
});

describe("file name search words", () => {
  it("finds a Latin folder by its Russian word", () => {
    expect(fileNameMatches("utro-site", fileNameNeedles("утро"))).toBe(true);
    expect(fileNameMatches("utro-site", fileNameNeedles("вечер"))).toBe(false);
  });

  it("finds Cyrillic names, in any case, in either Unicode form", () => {
    expect(fileNameMatches("Меню кофейни.pdf", fileNameNeedles("меню"))).toBe(true);
    expect(fileNameMatches("Чай\u0306.txt", fileNameNeedles("чай"))).toBe(true);
    expect(fileNameMatches("чаи\u0306.txt", fileNameNeedles("чай"))).toBe(true);
  });

  it("leaves a Latin query as it is", () => {
    expect(fileNameNeedles("  Report ")).toEqual(["report"]);
  });
});

describe("searchByName", () => {
  it("finds by name case-insensitively, skipping hidden and symlinked folders", async () => {
    fs.writeFileSync(nodePath.join(root, ".ssh", "report-key"), "x");
    const result = await searchByName(root, { query: "REPORT" });
    expect(result.entries.map((entry) => entry.name)).toEqual(["report.docx"]);
    expect(result.truncated).toBe(false);
  });

  it("walks deep multi-branch trees with bounded concurrent readdir/stat and honors limit", async () => {
    const tree = nodePath.join(root, "Tree");
    fs.mkdirSync(tree);
    for (let dirIndex = 0; dirIndex < 24; dirIndex += 1) {
      const sub = nodePath.join(tree, `dir-${dirIndex}`, "nested");
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(nodePath.join(sub, `needle-${dirIndex}.md`), "ok");
      fs.writeFileSync(nodePath.join(sub, `other-${dirIndex}.txt`), "nope");
    }
    // Skipped dir must never appear in matches.
    fs.mkdirSync(nodePath.join(tree, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(nodePath.join(tree, "node_modules", "pkg", "needle-ignored.md"), "no");

    const all = await searchByName(root, { path: tree, query: "needle" });
    expect(all.entries).toHaveLength(24);
    expect(all.truncated).toBe(false);
    expect(all.entries[0]?.name).toBe("needle-0.md");
    expect(all.entries[2]?.name).toBe("needle-2.md");
    expect(all.entries[10]?.name).toBe("needle-10.md");

    const limited = await searchByName(root, { path: tree, query: "needle", limit: 5 });
    expect(limited.entries).toHaveLength(5);
    expect(limited.truncated).toBe(true);
  });

  it("skips macOS TCC-protected directories when searching from os.homedir(), but allows explicit searches inside them", async () => {
    fs.mkdirSync(nodePath.join(root, "Desktop"), { recursive: true });
    fs.mkdirSync(nodePath.join(root, "Downloads"), { recursive: true });
    fs.mkdirSync(nodePath.join(root, "projects"), { recursive: true });
    fs.writeFileSync(nodePath.join(root, "Desktop", "uno-v35-qa-secret.md"), "tcc");
    fs.writeFileSync(nodePath.join(root, "Downloads", "uno-v35-qa-dl.md"), "tcc");
    fs.writeFileSync(nodePath.join(root, "uno-v35-qa-tmp.md"), "top");
    fs.writeFileSync(nodePath.join(root, "projects", "uno-v35-qa-proj.md"), "proj");

    const originalHome = process.env.HOME;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
    const readdirSpy = vi.spyOn(fsPromises, "readdir");

    process.env.HOME = root;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const fromHome = await searchByName(root, { query: "uno-v35-qa" });
      expect(fromHome.entries.map((entry) => entry.name)).toEqual([
        "uno-v35-qa-proj.md",
        "uno-v35-qa-tmp.md",
      ]);
      expect(fromHome.notSearched).toEqual(["Desktop", "Documents", "Downloads"]);
      const readDirs = readdirSpy.mock.calls.map((call) => String(call[0]));
      expect(readDirs).not.toContain(nodePath.join(root, "Desktop"));
      expect(readDirs).not.toContain(nodePath.join(root, "Documents"));
      expect(readDirs).not.toContain(nodePath.join(root, "Downloads"));

      const insideDesktop = await searchByName(root, {
        path: nodePath.join(root, "Desktop"),
        query: "uno-v35-qa",
      });
      expect(insideDesktop.entries.map((entry) => entry.name)).toEqual(["uno-v35-qa-secret.md"]);
    } finally {
      if (originalHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = originalHome;
      }
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, "platform", originalPlatformDescriptor);
      }
    }
  });
});

describe("symlinked prefixes", () => {
  it("accepts a path that reaches the root through a symlink, and still refuses the outside", async () => {
    const alias = nodePath.join(sandbox, "alias");
    fs.symlinkSync(root, alias);
    expect(await resolveInsideRoot(root, `${alias}/notes.md`)).toBe(
      nodePath.join(root, "notes.md"),
    );
    expect(await resolveInsideRoot(root, `${alias}/new.md`, { mustExist: false })).toBe(
      nodePath.join(root, "new.md"),
    );
    await expectRefusal(resolveInsideRoot(root, `${alias}/escape/secret.txt`), "outside_root");
    await expectRefusal(
      resolveInsideRoot(root, `${alias}/../elsewhere/secret.txt`),
      "outside_root",
    );
  });
});
