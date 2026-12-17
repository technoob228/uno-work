/**
 * A repository with its own git, synced on the hidden track: real git, the
 * real git-remote-uno helper, the cloud kept in a folder
 * (UNO_GIT_FAKE_STORAGE_DIR), "computers" = temp HOMEs, a bare repository
 * standing in for GitHub. Nothing here reaches a real host.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FAKE_STORAGE_ENV } from "./git-remote-uno.mjs";
import { getProject, resolveConflict, restoreVersion, syncProject } from "./uno-sync.mjs";

/** Obviously fake, and put together here so no scanner flags this test file. */
const FAKE_KEY = ["sk-ant-", "FAKE".repeat(6)].join("");

let root = "";
let cloud = "";

function computer(label: string, extra: { now?: () => number; track?: "hidden" | "legacy" } = {}) {
  const home = path.join(root, label);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = Sam\n\temail = sam@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  const env: NodeJS.ProcessEnv = {
    PATH: `${path.join(home, ".uno", "sync", "bin")}${path.delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    [FAKE_STORAGE_ENV]: cloud,
  };
  return { home, env, hostname: label, track: "hidden" as "hidden" | "legacy", ...extra };
}
type Computer = ReturnType<typeof computer>;

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file: string) => fs.readFileSync(file, "utf8");
const exists = (file: string) => fs.existsSync(file);
const age = (file: string, secondsAgo: number) => {
  const at = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(file, at, at);
};

function gitIn(at: Computer, cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, env: at.env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  // Not trimmed at the start: `git status --porcelain` begins with a space.
  return result.stdout.trimEnd();
}
const lines = (text: string) => text.split("\n").filter(Boolean).toSorted();
const status = (at: Computer, dir: string) =>
  lines(gitIn(at, dir, "status", "--porcelain", "--untracked-files=all"));
const branches = (at: Computer, dir: string) =>
  lines(gitIn(at, dir, "branch", "--format=%(refname:short)"));
const commit = (at: Computer, dir: string, message: string) => {
  gitIn(at, dir, "add", "-A");
  gitIn(at, dir, "commit", "-q", "-m", message);
  return gitIn(at, dir, "rev-parse", "HEAD");
};
const sync = (at: Computer, dir: string) => syncProject({ dir, name: "app" }, at);

/** A repository on `at` with one commit on main, synced as "app". */
async function started(at: Computer) {
  const dir = path.join(at.home, "projects", "app");
  fs.mkdirSync(dir, { recursive: true });
  gitIn(at, dir, "init", "-q", "-b", "main");
  write(path.join(dir, "README.md"), "# app\n");
  write(path.join(dir, "plan.md"), "one\ntwo\nthree\nfour\nfive\n");
  write(path.join(dir, "old.txt"), "old\n");
  commit(at, dir, "first");
  expect(await sync(at, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });
  return dir;
}
async function arrived(at: Computer) {
  const result = await getProject({ name: "app" }, at);
  expect(result).toMatchObject({ ok: true, mode: "git" });
  return path.join(at.home, "projects", "app");
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uno-track-")));
  cloud = path.join(root, "cloud");
  fs.mkdirSync(cloud);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a repository syncs on a hidden track", { timeout: 120_000 }, () => {
  it("Mac on feature-x with 3 changes → the cloud computer: same commit, same git status", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    gitIn(mac, dir, "checkout", "-q", "-b", "feature-x");
    write(path.join(dir, "feature.md"), "x\n");
    const tip = commit(mac, dir, "feature x");
    write(path.join(dir, "README.md"), "# app, edited\n");
    write(path.join(dir, "staged.md"), "staged\n");
    gitIn(mac, dir, "add", "staged.md");
    write(path.join(dir, "notes", "idea.md"), "idea\n");
    fs.rmSync(path.join(dir, "old.txt"));
    write(path.join(dir, ".env"), `KEY=${FAKE_KEY}\n`);
    write(path.join(dir, "node_modules", "x", "index.js"), "x\n");
    const before = ["?? notes/idea.md", "A  staged.md", " D old.txt", " M README.md"].toSorted();
    // Not ignored by the project, yet never synced.
    expect(status(mac, dir)).toEqual(
      [...before, "?? .env", "?? node_modules/x/index.js"].toSorted(),
    );

    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });
    // Nothing of the person's changed: their status is what it was.
    expect(status(mac, dir).filter((line) => !/\.env|node_modules/.test(line))).toEqual(before);

    const there = await arrived(pc);
    expect(gitIn(pc, there, "symbolic-ref", "--short", "HEAD")).toBe("feature-x");
    expect(gitIn(pc, there, "rev-parse", "HEAD")).toBe(tip);
    expect(status(pc, there)).toEqual(before);
    expect(read(path.join(there, "README.md"))).toBe("# app, edited\n");
    expect(read(path.join(there, "notes", "idea.md"))).toBe("idea\n");
    expect(exists(path.join(there, ".env"))).toBe(false);
    expect(exists(path.join(there, "node_modules"))).toBe(false);

    // History, branches: only the person's. No merge of Uno's anywhere.
    for (const [at, folder] of [
      [mac, dir],
      [pc, there],
    ] as const) {
      expect(gitIn(at, folder, "log", "--format=%s")).toBe("feature x\nfirst");
      expect(gitIn(at, folder, "log", "--all", "--format=%s")).not.toContain("(Uno sync)");
      expect(gitIn(at, folder, "log", "--merges", "--format=%s", "--branches")).toBe("");
      expect(branches(at, folder)).toEqual(["feature-x", "main"]);
      expect(gitIn(at, folder, "branch", "-a", "--format=%(refname)")).not.toContain("uno");
    }
  });

  it("the person's git push takes nothing of Uno's to GitHub", async () => {
    const mac = computer("mac");
    const dir = await started(mac);
    write(path.join(dir, "draft.md"), "not committed\n");
    gitIn(mac, dir, "stash", "push", "-q", "-u", "-m", "later");
    write(path.join(dir, "draft2.md"), "not committed\n");
    await sync(mac, dir);
    expect(gitIn(mac, dir, "for-each-ref", "--format=%(refname)", "refs/uno/")).toContain(
      "refs/uno/cloud/wip/main",
    );
    const github = path.join(root, "github.git");
    gitIn(mac, root, "init", "-q", "--bare", github);
    gitIn(mac, dir, "remote", "add", "origin", github);
    gitIn(mac, dir, "push", "-q", "-u", "origin", "main");
    gitIn(mac, dir, "push", "-q", "--all", "origin");
    gitIn(mac, dir, "push", "-q", "--tags", "origin");
    gitIn(mac, dir, "push", "-q");
    expect(lines(gitIn(mac, root, "ls-remote", github).replace(/^\S+\t/gm, ""))).toEqual([
      "HEAD",
      "refs/heads/main",
    ]);
  });

  it("a cloud computer already on the branch gets each change, and sends its own back", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);

    write(path.join(dir, "README.md"), "# from the mac\n");
    fs.rmSync(path.join(dir, "old.txt"));
    await sync(mac, dir);
    expect(await sync(pc, there)).toMatchObject({ ok: true, state: "synced", pulled: true });
    expect(read(path.join(there, "README.md"))).toBe("# from the mac\n");
    expect(exists(path.join(there, "old.txt"))).toBe(false);
    expect(status(pc, there)).toEqual(status(mac, dir));

    write(path.join(there, "bot.md"), "from the bot\n");
    await sync(pc, there);
    expect(await sync(mac, dir)).toMatchObject({ state: "synced", pulled: true });
    expect(read(path.join(dir, "bot.md"))).toBe("from the bot\n");
    expect(status(mac, dir)).toEqual(status(pc, there));

    // Committed on the Mac: the cloud computer moves forward, its folder clean again.
    const tip = commit(mac, dir, "saved");
    await sync(mac, dir);
    await sync(pc, there);
    expect(gitIn(pc, there, "rev-parse", "HEAD")).toBe(tip);
    expect(status(pc, there)).toEqual([]);
    expect(gitIn(pc, there, "log", "--format=%s")).toBe("saved\nfirst");
  });

  it("a git pull on one computer: the others catch up without new commits", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const github = path.join(root, "github.git");
    gitIn(mac, root, "init", "-q", "--bare", github);
    gitIn(mac, dir, "remote", "add", "origin", github);
    gitIn(mac, dir, "push", "-q", "origin", "main");
    const there = await arrived(pc);

    const elsewhere = path.join(root, "elsewhere");
    gitIn(mac, root, "clone", "-q", github, elsewhere);
    write(path.join(elsewhere, "web.md"), "from github\n");
    const tip = commit(mac, elsewhere, "on github");
    gitIn(mac, elsewhere, "push", "-q", "origin", "HEAD:main");

    write(path.join(there, "wip.md"), "the bot is busy\n");
    await sync(pc, there);
    gitIn(mac, dir, "pull", "-q", "--ff-only", "origin", "main");
    await sync(mac, dir);
    expect(read(path.join(dir, "wip.md"))).toBe("the bot is busy\n");
    expect(await sync(pc, there)).toMatchObject({ state: "synced", pulled: true });
    for (const [at, folder] of [
      [mac, dir],
      [pc, there],
    ] as const) {
      expect(gitIn(at, folder, "rev-parse", "HEAD")).toBe(tip);
      expect(gitIn(at, folder, "rev-list", "--count", "--branches")).toBe("2");
      expect(read(path.join(folder, "web.md"))).toBe("from github\n");
      expect(status(at, folder)).toEqual(["?? wip.md"]);
    }
  });

  it("commits on both computers: nothing is merged, the other side shows next to it", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    write(path.join(dir, "a.md"), "a\n");
    const a = commit(mac, dir, "on the mac");
    write(path.join(there, "b.md"), "b\n");
    const b = commit(pc, there, "on the cloud computer");

    await sync(mac, dir);
    const split = await sync(pc, there);
    expect(split).toMatchObject({ ok: true, state: "blocked" });
    expect(split.message).toContain("main-from-cloud");
    expect(gitIn(pc, there, "rev-parse", "main")).toBe(b);
    expect(gitIn(pc, there, "rev-parse", "main-from-cloud")).toBe(a);

    const seen = await sync(mac, dir);
    expect(seen).toMatchObject({ state: "blocked" });
    expect(gitIn(mac, dir, "rev-parse", "main")).toBe(a);
    expect(gitIn(mac, dir, "rev-parse", "main-from-cloud-pc")).toBe(b);
    for (const [at, folder] of [
      [mac, dir],
      [pc, there],
    ] as const) {
      expect(gitIn(at, folder, "log", "--merges", "--format=%s", "--branches")).toBe("");
    }

    // The person merges on the cloud computer: everyone follows, the extra branches go.
    gitIn(pc, there, "merge", "-q", "--no-edit", "main-from-cloud");
    const merged = gitIn(pc, there, "rev-parse", "HEAD");
    expect(await sync(pc, there)).toMatchObject({ state: "synced", pushed: true });
    expect(branches(pc, there)).toEqual(["main"]);
    expect(await sync(mac, dir)).toMatchObject({ state: "synced", pulled: true });
    expect(gitIn(mac, dir, "rev-parse", "main")).toBe(merged);
    expect(branches(mac, dir)).toEqual(["main"]);
    expect(read(path.join(dir, "b.md"))).toBe("b\n");
  });

  it("the same place changed on both, not committed: a conflict, nothing overwritten", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    write(path.join(dir, "plan.md"), "one\nMAC\nthree\nfour\nfive\n");
    await sync(mac, dir);
    write(path.join(there, "plan.md"), "one\nCLOUD\nthree\nfour\nfive\n");
    write(path.join(there, "other.md"), "fine\n");

    const clash = await sync(pc, there);
    expect(clash).toMatchObject({ ok: true, state: "conflict" });
    expect(clash.conflict).toMatchObject({ files: ["plan.md"], theirsFrom: "mac" });
    expect(read(path.join(there, "plan.md"))).toBe("one\nCLOUD\nthree\nfour\nfive\n");
    await sync(mac, dir);
    expect(read(path.join(dir, "plan.md"))).toBe("one\nMAC\nthree\nfour\nfive\n");

    // Keep the cloud computer's: it goes everywhere; the Mac's stays in the history.
    const kept = await resolveConflict({ dir: there, name: "app", keep: "mine" }, pc);
    expect(kept).toMatchObject({ state: "synced", conflict: null });
    expect(read(path.join(there, "plan.md"))).toBe("one\nCLOUD\nthree\nfour\nfive\n");
    await sync(mac, dir);
    expect(read(path.join(dir, "plan.md"))).toBe("one\nCLOUD\nthree\nfour\nfive\n");
    expect(read(path.join(dir, "other.md"))).toBe("fine\n");
    expect(
      gitIn(mac, dir, "log", "-p", "--full-history", "refs/uno/cloud/wip/main", "--", "plan.md"),
    ).toContain("+MAC");

    // Again, and this time take the other side: this computer's version stays in the history.
    write(path.join(dir, "plan.md"), "one\nMAC 2\nthree\nfour\nfive\n");
    await sync(mac, dir);
    write(path.join(there, "plan.md"), "one\nCLOUD 2\nthree\nfour\nfive\n");
    expect(await sync(pc, there)).toMatchObject({ state: "conflict" });
    await resolveConflict({ dir: there, name: "app", keep: "theirs" }, pc);
    expect(read(path.join(there, "plan.md"))).toBe("one\nMAC 2\nthree\nfour\nfive\n");
    expect(
      gitIn(pc, there, "log", "-p", "--full-history", "refs/uno/cloud/wip/main", "--", "plan.md"),
    ).toContain("+CLOUD 2");
    expect(await sync(mac, dir)).toMatchObject({ state: "synced" });
  });

  it("different files, or different places of one file: merged by themselves", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    write(path.join(dir, "plan.md"), "ONE\ntwo\nthree\nfour\nfive\n");
    write(path.join(dir, "mac.md"), "m\n");
    await sync(mac, dir);
    write(path.join(there, "plan.md"), "one\ntwo\nthree\nfour\nFIVE\n");
    write(path.join(there, "pc.md"), "p\n");
    expect(await sync(pc, there)).toMatchObject({ state: "synced", conflict: null });
    await sync(mac, dir);
    for (const folder of [dir, there]) {
      expect(read(path.join(folder, "plan.md"))).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
      expect(read(path.join(folder, "mac.md"))).toBe("m\n");
      expect(read(path.join(folder, "pc.md"))).toBe("p\n");
    }
  });

  it("the stash travels, and a dropped entry goes everywhere", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    write(path.join(dir, "README.md"), "# tried something\n");
    gitIn(mac, dir, "stash", "push", "-q", "-m", "try");
    await sync(mac, dir);
    await sync(pc, there);
    expect(gitIn(pc, there, "stash", "list", "--format=%gs")).toBe("On main: try");
    expect(gitIn(pc, there, "stash", "show", "-p", "stash@{0}")).toContain("+# tried something");
    expect(status(pc, there)).toEqual([]);

    gitIn(pc, there, "stash", "drop", "-q");
    await sync(pc, there);
    await sync(mac, dir);
    expect(gitIn(mac, dir, "stash", "list")).toBe("");
  });

  it("keys never travel: a file with a key waits, the rest goes", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    write(path.join(dir, "config.json"), `{ "token": "${FAKE_KEY}" }\n`);
    write(path.join(dir, "server.pem"), "-----BEGIN-----\n");
    write(path.join(dir, "fine.md"), "fine\n");
    const saved = await sync(mac, dir);
    expect(saved).toMatchObject({ ok: true, held: ["config.json"] });
    expect(JSON.stringify(saved)).not.toContain(FAKE_KEY);
    await sync(pc, there);
    expect(read(path.join(there, "fine.md"))).toBe("fine\n");
    expect(exists(path.join(there, "config.json"))).toBe(false);
    expect(exists(path.join(there, "server.pem"))).toBe(false);
  });

  it("switching to a branch the cloud has: the cloud hears it once, with a clean folder too", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    gitIn(mac, dir, "branch", "topic");
    await sync(mac, dir);
    const there = await arrived(pc);
    const cloudWip = () =>
      gitIn(mac, dir, "for-each-ref", "--format=%(objectname)", "refs/uno/cloud/wip/topic");

    gitIn(mac, dir, "checkout", "-q", "topic");
    expect(status(mac, dir)).toEqual([]);
    expect(await sync(mac, dir)).toMatchObject({ state: "synced", pushed: true });
    const sent = cloudWip();
    expect(sent).not.toBe("");
    expect(gitIn(mac, dir, "rev-parse", `${sent}^1`)).toBe(gitIn(mac, dir, "rev-parse", "topic"));
    expect(gitIn(mac, dir, "rev-parse", `${sent}^{tree}`)).toBe(
      gitIn(mac, dir, "rev-parse", "topic^{tree}"),
    );
    // Said once: nothing more to send while nothing changes.
    expect(await sync(mac, dir)).toMatchObject({ state: "synced", pushed: false });
    expect(cloudWip()).toBe(sent);
    // The other computer, still on main, doesn't answer back on every sync.
    await sync(pc, there);
    expect(await sync(pc, there)).toMatchObject({ pushed: false });
    expect(await sync(mac, dir)).toMatchObject({ pushed: false });
    expect(gitIn(mac, dir, "log", "--format=%s")).toBe("first");
  });

  it("bringing a version back changes files, not the history", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const first = gitIn(mac, dir, "rev-parse", "HEAD");
    write(path.join(dir, "plan.md"), "changed\n");
    const second = commit(mac, dir, "second");
    await sync(mac, dir);
    const there = await arrived(pc);
    const back = await restoreVersion(
      { dir, name: "app", version: first, files: ["plan.md"] },
      mac,
    );
    expect(back).toMatchObject({ ok: true, state: "synced" });
    expect(gitIn(mac, dir, "rev-parse", "HEAD")).toBe(second);
    expect(status(mac, dir)).toEqual([" M plan.md"]);
    await sync(pc, there);
    expect(read(path.join(there, "plan.md"))).toBe("one\ntwo\nthree\nfour\nfive\n");
    expect(status(pc, there)).toEqual([" M plan.md"]);
  });

  it("files kept in a large-file store (LFS) are left to it", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    write(path.join(dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
    commit(mac, dir, "lfs");
    await sync(mac, dir);
    const there = await arrived(pc);
    write(path.join(dir, "model.bin"), "big\n");
    write(path.join(dir, "small.md"), "s\n");
    await sync(mac, dir);
    await sync(pc, there);
    expect(read(path.join(there, "small.md"))).toBe("s\n");
    expect(exists(path.join(there, "model.bin"))).toBe(false);
  });

  it("a key in a commit keeps that branch here; the rest of the project still syncs", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    gitIn(mac, dir, "checkout", "-q", "-b", "leaky");
    write(path.join(dir, "config.json"), `{ "token": "${FAKE_KEY}" }\n`);
    commit(mac, dir, "oops");
    write(path.join(dir, "config.json"), `{ "token": "gone" }\n`);
    commit(mac, dir, "taken out");
    const result = await sync(mac, dir);
    expect(result).toMatchObject({ ok: true, held: ["config.json"] });
    expect(result.message).not.toContain(FAKE_KEY);
    await sync(pc, there);
    expect(branches(pc, there)).toEqual(["main"]);
  });

  it("branches arrive, move forward when behind, and a deleted one leaves the cloud only", async () => {
    const mac = computer("mac");
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);
    gitIn(mac, dir, "branch", "topic");
    await sync(mac, dir);
    await sync(pc, there);
    expect(branches(pc, there)).toEqual(["main", "topic"]);

    gitIn(mac, dir, "checkout", "-q", "topic");
    write(path.join(dir, "t.md"), "t\n");
    const tip = commit(mac, dir, "topic work");
    await sync(mac, dir);
    await sync(pc, there);
    expect(gitIn(pc, there, "rev-parse", "topic")).toBe(tip);

    gitIn(mac, dir, "checkout", "-q", "main");
    gitIn(mac, dir, "branch", "-q", "-D", "topic");
    await sync(mac, dir);
    await sync(pc, there);
    // Gone from the cloud, kept where someone may still need it.
    expect(gitIn(pc, there, "for-each-ref", "refs/uno/cloud/heads/topic")).toBe("");
    expect(branches(pc, there)).toEqual(["main", "topic"]);
    await sync(mac, dir);
    expect(branches(mac, dir)).toEqual(["main"]);
  });

  it("an older Uno elsewhere moves the branch the old way: this one follows and loses nothing", async () => {
    const mac = computer("mac");
    const dir = await started(mac);
    write(path.join(dir, "wip.md"), "not committed\n");
    await sync(mac, dir);
    // An older engine only ever pushes the current branch, with plain git.
    const old = path.join(root, "old");
    gitIn(mac, root, "clone", "-q", "-o", "uno", "uno::app", old);
    write(path.join(old, "older.md"), "older\n");
    const tip = commit(mac, old, "Merge changes from old (Uno sync)");
    gitIn(mac, old, "push", "-q", "uno", "main");

    expect(await sync(mac, dir)).toMatchObject({ state: "synced", pulled: true });
    expect(gitIn(mac, dir, "rev-parse", "HEAD")).toBe(tip);
    expect(read(path.join(dir, "wip.md"))).toBe("not committed\n");
    expect(status(mac, dir)).toEqual(["?? wip.md"]);
    expect(gitIn(mac, dir, "rev-list", "--count", "HEAD")).toBe("2");
  });

  it("one computer on the hidden track, the other the old way: both keep up, nothing lost", async () => {
    const mac = computer("mac");
    const old = computer("old-pc", { track: "legacy" });
    const dir = await started(mac);
    const there = await arrived(old);
    // The old way: plain clone, the usual remote-tracking refs.
    expect(gitIn(old, there, "branch", "-a", "--format=%(refname)")).toContain(
      "refs/remotes/uno/main",
    );

    // A commit the old way reaches the hidden-track computer as is.
    write(path.join(there, "old.md"), "from the old one\n");
    const fromOld = commit(old, there, "from the old one");
    expect(await sync(old, there)).toMatchObject({ ok: true, pushed: true });
    write(path.join(dir, "wip.md"), "not committed\n");
    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pulled: true });
    expect(gitIn(mac, dir, "rev-parse", "HEAD")).toBe(fromOld);
    expect(status(mac, dir)).toEqual(["?? wip.md"]);

    // Commits on both at once: the old way merges (as it always did), the other follows.
    write(path.join(dir, "mac.md"), "mac\n");
    gitIn(mac, dir, "add", "mac.md");
    gitIn(mac, dir, "commit", "-q", "-m", "from the mac");
    write(path.join(there, "old2.md"), "old again\n");
    commit(old, there, "old again");
    expect(await sync(mac, dir)).toMatchObject({ ok: true, pushed: true });
    expect(await sync(old, there)).toMatchObject({ ok: true, state: "synced" });
    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pulled: true });
    expect(gitIn(mac, dir, "rev-parse", "HEAD")).toBe(gitIn(old, there, "rev-parse", "HEAD"));
    for (const file of ["old.md", "old2.md", "mac.md"]) {
      expect(exists(path.join(dir, file))).toBe(true);
      expect(exists(path.join(there, file))).toBe(true);
    }
    // The folder of each is its own: the Mac's change not committed stays there only.
    expect(status(mac, dir)).toEqual(["?? wip.md"]);
    expect(exists(path.join(there, "wip.md"))).toBe(false);
    expect(status(old, there)).toEqual([]);
    // The hidden-track computer made no merge of its own; the one there is the old way's.
    expect(gitIn(mac, dir, "log", "--merges", "--format=%s")).toContain("(Uno sync)");
    expect(lines(gitIn(mac, dir, "log", "--merges", "--format=%H"))).toHaveLength(1);
  });

  it("a lock git left behind heals; what doesn't heal in 10 minutes says so", async () => {
    let now = Date.now();
    const mac = computer("mac", { now: () => now });
    const pc = computer("cloud-pc");
    const dir = await started(mac);
    const there = await arrived(pc);

    const lockFile = path.join(dir, ".git", "index.lock");
    write(lockFile, "");
    age(lockFile, 11 * 60);
    write(path.join(dir, "after-lock.md"), "x\n");
    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });
    expect(exists(lockFile)).toBe(false);
    await sync(pc, there);
    expect(read(path.join(there, "after-lock.md"))).toBe("x\n");

    // A fresh one belongs to a git that runs: it waits.
    write(lockFile, "");
    const fresh = await sync(mac, dir);
    expect(fresh).toMatchObject({ ok: false, state: "busy" });
    expect(fresh.message).toContain("index.lock");
    expect(exists(lockFile)).toBe(true);
    fs.rmSync(lockFile);

    // Something only the person can finish: after 10 minutes it is said.
    fs.mkdirSync(path.join(dir, ".git", "rebase-merge"));
    gitIn(pc, there, "branch", "topic");
    await sync(pc, there);
    expect(await sync(mac, dir)).toMatchObject({ ok: false, state: "busy" });
    // Mid-rebase, the person's branches are left alone.
    expect(branches(mac, dir)).toEqual(["main"]);
    now += 11 * 60_000;
    const stuck = await sync(mac, dir);
    expect(stuck).toMatchObject({ ok: false, state: "error" });
    expect(stuck.stuck?.reason).toContain("rebase");
    fs.rmSync(path.join(dir, ".git", "rebase-merge"), { recursive: true });
    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", stuck: null });
    expect(branches(mac, dir)).toEqual(["main", "topic"]);
  });

  it("an apply Uno didn't finish is put right by the next sync", async () => {
    const mac = computer("mac");
    const dir = await started(mac);
    write(path.join(dir, ".git", "index.lock"), "");
    write(path.join(dir, ".git", "uno", "apply.json"), JSON.stringify({ pid: 999_999_999 }));
    write(path.join(dir, "x.md"), "x\n");
    expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });
    expect(exists(path.join(dir, ".git", "index.lock"))).toBe(false);
  });
});
