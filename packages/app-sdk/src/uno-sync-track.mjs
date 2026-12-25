// uno-sync-track — a folder with its own git (a GitHub or GitLab project)
// synced without touching its history. Zero dependencies, Node >= 18. The Uno
// Work daemon keeps this file at ~/.uno/sdk/js/ next to uno-sync.mjs, which
// runs it for every repository except the ones Uno itself started on GitHub
// for the person (those keep pushing by themselves, uno-sync.mjs `hostRemote`).
//
// The person's history is theirs. Uno never commits, merges or rebases in
// their branches, never stashes for them, and pushes nothing to GitHub. What
// Uno keeps of its own lives on a hidden track, refs under `refs/uno/`, which
// `git log`, `git branch` and a `git push` of the person never show or take:
//
//   cloud (uno::<name>)               this computer
//   refs/heads/<b>                    the person's branches, as they are; Uno
//                                     moves one only forward, and only when
//                                     nothing here is in the way
//   refs/uno/wip/<b>                  the working folder of <b>: a commit whose
//                                     tree is the folder (committed, changed and
//                                     new files, without what never travels);
//                                     first parent = the branch's commit, then the
//                                     wip it replaces (so a write is a fast-forward
//                                     and two computers writing at once can't lose
//                                     each other's work), then a version that lost
//                                     a conflict, kept in the history
//   refs/uno/index/<b>                what is staged, when anything is
//   refs/uno/stash/<commit>           the stash, one ref per entry: positions shift,
//                                     commits don't
//   refs/uno/side/<computer>/<b>      a computer's own <b> when it went another way
//                                     than the cloud's; the other computers show it
//                                     as the branch <b>-from-<computer>
//
//   refs/uno/cloud/...                here only: the cloud's refs at the last look
//   .git/uno-track.json               here only: what this computer and the cloud
//                                     last agreed on, per branch
//
// A sync: look at the cloud → for each branch: take it, send it, or — when
// both sides made commits — leave both and show the other one next to it →
// for the current branch, the working folder: a three-way merge of folder
// states (what was agreed, what is here, what the cloud has); the same place
// changed on both sides is a conflict and nothing is overwritten → the
// stash → one push. The folder is only ever written through `git read-tree
// -m -u` from a scratch index, under the person's own `index.lock`, so a file
// someone is editing is never overwritten: the sync then runs again later.
//
// What looks stuck heals by itself: a lock git left behind, an apply Uno
// didn't finish, Uno's own old scratch files. What doesn't heal in 10 minutes
// says so in the result (`stuck`).

import { spawnSync } from "node:child_process";
import { closeSync, openSync, readlinkSync, writeSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { git } from "./git-remote-uno.mjs";
import {
  DEFAULT_EXCLUDES,
  LOCK_STALE_MS,
  MAX_FILE_BYTES,
  SyncError,
  builtFolders,
  conflictFile,
  entryAt,
  exactPattern,
  gitOk,
  heldInHistoryMessage,
  heldMessage,
  holdFilesWithKeys,
  isAncestor,
  isKeyFile,
  keysIn,
  processAlive,
  readConflict,
  scanKey,
  treeWith,
  writeConflict,
} from "./uno-sync-base.mjs";

/** The cloud's refs as this computer last saw them. */
export const CLOUD_REFS = "refs/uno/cloud/";
const KINDS = /** @type {const} */ (["wip", "index", "stash", "side"]);
/** What a sync fetches: the person's branches and the hidden track. */
export const FETCH_SPECS = [
  "+refs/heads/*:refs/uno/cloud/heads/*",
  ...KINDS.map((kind) => `+refs/uno/${kind}/*:refs/uno/cloud/${kind}/*`),
];
/** How a branch from another computer is named next to the person's own. */
export const NEIGHBOR_WORD = "-from-";
/** The other side of a branch, when it is the cloud's. */
const FROM_CLOUD = "cloud";
/** What doesn't heal in this long is said. */
export const STUCK_MS = LOCK_STALE_MS;
const SCRATCH_MAX_AGE_MS = 60 * 60_000;
const ZERO = "0".repeat(40);
const UNO_AUTHOR = {
  GIT_AUTHOR_NAME: "Uno",
  GIT_AUTHOR_EMAIL: "sync@uno4.me",
  GIT_COMMITTER_NAME: "Uno",
  GIT_COMMITTER_EMAIL: "sync@uno4.me",
};
const WIP_SUBJECT = "Uno: folder on ";

/**
 * @typedef {{ env: NodeJS.ProcessEnv, cwd: string, input?: string }} At
 * @typedef {{ heads: Record<string, string>, wip: Record<string, string>,
 *   index: Record<string, string>, stash: string[],
 *   neighbors: Record<string, { branch: string, tip: string }>,
 *   stuck: { since: number, why: string } | null,
 *   resolve: { branch: string, keep: "mine" | "theirs", theirs: string } | null,
 *   current?: string | null }} Track
 *   heads/wip: the commit this computer and the cloud last agreed on, per branch;
 *   index: the staged tree agreed on; stash: the entries both have;
 *   neighbors: branches Uno made here for the other side of a branch;
 *   resolve: the person's pick for a conflict, used by the next sync;
 *   current: the branch this computer was on when the cloud last heard of it.
 * @typedef {{ branch: string, neighbor: string, from: string }} Diverged
 */

// ── What this computer remembers ────────────────────────────────────────

const trackFile = (/** @type {string} */ gitDir) => path.join(gitDir, "uno-track.json");
const scratchDir = (/** @type {string} */ gitDir) => path.join(gitDir, "uno");

/** True for a repository this engine syncs (and so: never commits in). */
export async function isTracked(/** @type {string} */ gitDir) {
  return Boolean(await fsp.stat(trackFile(gitDir)).catch(() => null));
}

/** @returns {Promise<Track>} */
async function readTrack(/** @type {string} */ gitDir) {
  /** @type {Track} */
  const empty = {
    heads: {},
    wip: {},
    index: {},
    stash: [],
    neighbors: {},
    stuck: null,
    resolve: null,
  };
  try {
    const raw = JSON.parse(await fsp.readFile(trackFile(gitDir), "utf8"));
    const record = (/** @type {unknown} */ value) =>
      value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
    return {
      heads: record(raw.heads),
      wip: record(raw.wip),
      index: record(raw.index),
      stash: Array.isArray(raw.stash) ? raw.stash.filter((id) => typeof id === "string") : [],
      neighbors: record(raw.neighbors),
      stuck:
        raw.stuck && typeof raw.stuck.since === "number" && typeof raw.stuck.why === "string"
          ? raw.stuck
          : null,
      resolve: raw.resolve && typeof raw.resolve.branch === "string" ? raw.resolve : null,
      current: typeof raw.current === "string" ? raw.current : null,
    };
  } catch {
    return empty;
  }
}

async function writeTrack(/** @type {string} */ gitDir, /** @type {Track} */ track) {
  const file = trackFile(gitDir);
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(track, null, 2)}\n`);
  await fsp.rename(tmp, file);
}

/**
 * The person's pick for a conflict on the hidden track: the next sync takes
 * that side for the conflicted files (the other side stays in the history).
 * @param {string} gitDir @param {"mine" | "theirs" | "dismiss"} keep
 * @returns {Promise<boolean>} false: no such conflict here
 */
export async function pickSide(gitDir, keep) {
  const record = await readConflict(gitDir);
  if (!record?.track) return false;
  const track = await readTrack(gitDir);
  track.resolve = {
    branch: record.track,
    keep: keep === "theirs" ? "theirs" : "mine",
    theirs: record.theirs,
  };
  await writeTrack(gitDir, track);
  await writeConflict(gitDir, null);
  return true;
}

// ── Small git pieces ────────────────────────────────────────────────────

/** name → commit for every ref under `prefix`. */
async function refsUnder(/** @type {string} */ prefix, /** @type {At} */ at) {
  const out = await gitOk(
    ["for-each-ref", "--format=%(objectname) %(refname)", prefix],
    at,
    "Couldn't read the project's branches",
  );
  /** @type {Map<string, string>} */
  const refs = new Map();
  for (const line of out.split("\n")) {
    const space = line.indexOf(" ");
    if (space > 0) refs.set(line.slice(space + 1 + prefix.length), line.slice(0, space));
  }
  return refs;
}

/** @param {At} at */
function trees(at) {
  /** @type {Map<string, string>} */
  const known = new Map();
  /** The tree of a commit; the empty tree for none. */
  return async (/** @type {string | null} */ commit) => {
    const key = commit ?? "";
    const have = known.get(key);
    if (have) return have;
    const tree = commit
      ? (await gitOk(["rev-parse", `${commit}^{tree}`], at, "git")).trim()
      : (await gitOk(["mktree"], { ...at, input: "" }, "git")).trim();
    known.set(key, tree);
    return tree;
  };
}

const exists = async (/** @type {string} */ id, /** @type {At} */ at) =>
  (await git(["cat-file", "-e", `${id}^{commit}`], at)).code === 0;

const firstParent = async (/** @type {string} */ commit, /** @type {At} */ at) => {
  const out = await git(["rev-parse", "--verify", "--quiet", `${commit}^1`], at);
  return out.code === 0 ? out.stdout.trim() : null;
};

/** `a` is `b` or comes before it. */
const within = async (/** @type {string} */ a, /** @type {string} */ b, /** @type {At} */ at) =>
  a === b || isAncestor(a, b, at);

/** A commit of Uno's own (never in the person's branches). */
async function unoCommit(
  /** @type {string} */ tree,
  /** @type {string[]} */ parents,
  /** @type {string} */ message,
  /** @type {At} */ at,
) {
  const args = ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])];
  return (
    await gitOk(
      [...args, "-m", message],
      { ...at, env: { ...at.env, ...UNO_AUTHOR } },
      "Couldn't save the folder",
    )
  ).trim();
}

/** A computer's name as it can stand in a branch name. */
export function computerSlug(/** @type {string} */ name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 40)
    .replace(/[-.]+$/g, "")
    .replace(/\.lock$/, "-lock");
  return slug || "computer";
}

const refOk = (/** @type {string} */ ref, /** @type {At} */ at) =>
  git(["check-ref-format", ref], at).then((result) => result.code === 0);

// ── Healing ─────────────────────────────────────────────────────────────

const applyMarker = (/** @type {string} */ gitDir) => path.join(scratchDir(gitDir), "apply.json");

/**
 * Whether a git command runs in this repository now. Unsure → yes: a lock of
 * a living git is never taken away.
 * @param {string} top
 */
function gitRunsIn(top) {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,comm="], { encoding: "utf8" });
  if (ps.status !== 0) return true;
  const inside = (/** @type {string} */ cwd) => cwd === top || cwd.startsWith(`${top}${path.sep}`);
  for (const line of ps.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match || !/^git(-|$)/.test(path.basename(/** @type {string} */ (match[2]).trim())))
      continue;
    const pid = Number(match[1]);
    if (pid === process.pid) continue;
    if (process.platform === "linux") {
      try {
        if (inside(readlinkSync(`/proc/${pid}/cwd`))) return true;
      } catch {
        // Someone else's process, or gone: not in this person's repository.
      }
      continue;
    }
    const lsof = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8",
    });
    if (lsof.status !== 0 && !lsof.stdout) return true;
    const cwd = lsof.stdout.split("\n").find((item) => item.startsWith("n"));
    if (cwd && inside(cwd.slice(1))) return true;
  }
  return false;
}

/**
 * Put right what a stopped git or a stopped sync left behind, without ever
 * taking a lock from a living git. Returns why the repository can't be
 * written now, or null.
 * @param {{ gitDir: string, top: string, at: At, now: number }} x
 */
async function heal(x) {
  const { gitDir, at } = x;
  // An apply of ours that didn't finish: its index.lock is ours.
  const marker = await fsp
    .readFile(applyMarker(gitDir), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => null);
  if (marker && !(Number(marker.pid) !== process.pid && processAlive(Number(marker.pid)))) {
    await fsp.rm(path.join(gitDir, "index.lock"), { force: true });
    await fsp.rm(applyMarker(gitDir), { force: true });
  }
  // Locks git left: old ones, while no git runs here.
  const common = (await git(["rev-parse", "--git-common-dir"], at)).stdout.trim();
  const commonDir = path.resolve(at.cwd, common || gitDir);
  const candidates = [
    path.join(gitDir, "index.lock"),
    path.join(gitDir, "HEAD.lock"),
    path.join(commonDir, "packed-refs.lock"),
    path.join(commonDir, "config.lock"),
    ...(await lockFilesUnder(path.join(commonDir, "refs"))),
  ];
  /** @type {string | null} */
  let locked = null;
  /** @type {boolean | null} */
  let running = null;
  for (const file of candidates) {
    const stats = await fsp.stat(file).catch(() => null);
    if (!stats) continue;
    if (x.now - stats.mtimeMs >= LOCK_STALE_MS) {
      running ??= gitRunsIn(x.top);
      if (!running) {
        await fsp.rm(file, { force: true });
        continue;
      }
    }
    locked ??= path.relative(x.top, file);
  }
  // Uno's own scratch files from a sync that stopped.
  const scratch = scratchDir(gitDir);
  for (const entry of await fsp.readdir(scratch).catch(() => [])) {
    if (!entry.startsWith("track-")) continue;
    const stats = await fsp.stat(path.join(scratch, entry)).catch(() => null);
    if (stats && x.now - stats.mtimeMs > SCRATCH_MAX_AGE_MS) {
      await fsp.rm(path.join(scratch, entry), { force: true });
    }
  }
  return locked;
}

/** `*.lock` files under `dir` (refs being written, or left by a git that stopped). */
async function lockFilesUnder(/** @type {string} */ dir) {
  const entries = await fsp.readdir(dir, { recursive: true }).catch(() => []);
  return entries
    .filter((entry) => String(entry).endsWith(".lock"))
    .map((entry) => path.join(dir, String(entry)));
}

/**
 * What came from older versions of Uno: copies of the cloud's branches under
 * `refs/remotes/uno/` (seen in `git branch -a`), branches set to follow them,
 * and records of merges this engine no longer makes.
 * @param {string} gitDir @param {At} at
 */
async function tidyOldWays(gitDir, at) {
  const stale = await git(["for-each-ref", "--format=%(refname)", "refs/remotes/uno/"], at);
  for (const ref of stale.stdout.split("\n").filter(Boolean)) {
    await git(["update-ref", "-d", ref], at);
  }
  const following = await git(["config", "--get-regexp", "^branch\\..*\\.remote$"], at);
  for (const line of following.stdout.split("\n")) {
    const [key, value] = line.split(" ");
    if (!key || value !== "uno") continue;
    const branch = key.slice("branch.".length, -".remote".length);
    await git(["config", "--unset", `branch.${branch}.remote`], at);
    await git(["config", "--unset", `branch.${branch}.merge`], at);
  }
  const fetchSpec = await git(["config", "--get-all", "remote.uno.fetch"], at);
  if (fetchSpec.stdout.trim() !== FETCH_SPECS[0]) {
    await git(["config", "--unset-all", "remote.uno.fetch"], at);
    await git(["config", "--add", "remote.uno.fetch", /** @type {string} */ (FETCH_SPECS[0])], at);
  }
  const record = await readConflict(gitDir);
  if (record && !record.track) await writeConflict(gitDir, null);
}

/** What the person is in the middle of here, or null. */
async function personOperation(/** @type {string} */ gitDir) {
  for (const [file, what] of [
    ["MERGE_HEAD", "a merge"],
    ["rebase-merge", "a rebase"],
    ["rebase-apply", "a rebase"],
    ["CHERRY_PICK_HEAD", "a cherry-pick"],
    ["REVERT_HEAD", "a revert"],
    ["BISECT_LOG", "a bisect"],
  ]) {
    if (await fsp.stat(path.join(gitDir, /** @type {string} */ (file))).catch(() => null)) {
      return what;
    }
  }
  return null;
}

// ── The working folder ──────────────────────────────────────────────────

/** `<gitDir>/index` as it is now, to see whether it changed. */
async function indexStamp(/** @type {string} */ gitDir) {
  const stats = await fsp.stat(path.join(gitDir, "index")).catch(() => null);
  return stats ? `${stats.ino}:${stats.size}:${stats.mtimeMs}` : "none";
}

/** A scratch index file, a copy of the person's when there is one. */
async function scratchIndex(/** @type {string} */ gitDir, /** @type {string} */ what) {
  const dir = scratchDir(gitDir);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `track-${what}-${process.pid}-${Date.now()}`);
  const index = path.join(gitDir, "index");
  const stats = await fsp.stat(index).catch(() => null);
  if (stats) {
    await fsp.copyFile(index, file);
    // The original's time: git re-reads a file changed in the same second as the
    // index ("racily clean") only when it knows when the index was written.
    await fsp.utimes(file, stats.atime, stats.mtime);
  }
  return file;
}

/** Paths git would send through a large-file store (LFS): those Uno leaves alone. */
async function largeFileStore(/** @type {string[]} */ files, /** @type {At} */ at) {
  if (files.length === 0) return new Set();
  const out = await git(["check-attr", "-z", "--stdin", "filter"], {
    ...at,
    input: `${files.join("\0")}\0`,
  });
  const fields = out.stdout.split("\0");
  /** @type {Set<string>} */
  const lfs = new Set();
  for (let index = 0; index + 2 < fields.length; index += 3) {
    if (fields[index + 2] === "lfs") lfs.add(/** @type {string} */ (fields[index]));
  }
  return lfs;
}

/**
 * The working folder and the staged state as trees, without what never
 * travels: Uno's list and the project's ignores, key files, files with a key
 * inside, files bigger than a file can sync, files in a large-file store.
 * Written in scratch indexes: the person's index and files are not touched.
 * @param {{ gitDir: string, at: At, head: string | null }} x
 */
async function snapshot(x) {
  const { gitDir, at, head } = x;
  const stamp = await indexStamp(gitDir);
  const failed = "Couldn't read the project's files";
  // What is staged.
  const staged = await scratchIndex(gitDir, "staged");
  const stagedAt = { ...at, env: { ...at.env, GIT_INDEX_FILE: staged } };
  /** @type {{ tree: string, index: string, rawIndex: string, held: string[], skipped: string[],
   *   scratch: string, stamp: string }} */
  let result;
  try {
    const rawIndex = await git(["write-tree"], stagedAt);
    if (rawIndex.code !== 0) return null;
    const keyNames = (
      await gitOk(["diff", "--cached", "--name-only", "-z", "--no-renames"], stagedAt, failed)
    )
      .split("\0")
      .filter((file) => file && isKeyFile(file));
    if (keyNames.length > 0) await unstage(keyNames, stagedAt);
    await holdFilesWithKeys(stagedAt);
    const index = (await gitOk(["write-tree"], stagedAt, failed)).trim();
    // The folder.
    const scratch = await scratchIndex(gitDir, "folder");
    const folderAt = { ...at, env: { ...at.env, GIT_INDEX_FILE: scratch } };
    await gitOk(["add", "-u"], folderAt, failed);
    const excludes = await folderExcludes(gitDir, folderAt);
    const others = (
      await gitOk(
        ["ls-files", "-z", "--others", "--exclude-standard", `--exclude-from=${excludes}`],
        folderAt,
        failed,
      )
    )
      .split("\0")
      .filter((file) => file && !file.endsWith("/"));
    /** @type {string[]} */
    const skipped = [];
    /** @type {string[]} */
    const take = [];
    const lfsOthers = await largeFileStore(others, folderAt);
    for (const file of others) {
      if (isKeyFile(file) || lfsOthers.has(file)) continue;
      const stats = await fsp.lstat(path.join(at.cwd, file)).catch(() => null);
      if (!stats) continue;
      if (stats.isFile() && stats.size > MAX_FILE_BYTES) skipped.push(file);
      else take.push(file);
    }
    if (take.length > 0) {
      await gitOk(
        ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"],
        { ...folderAt, input: `${take.join("\0")}\0` },
        failed,
      );
    }
    if (head) {
      const changed = (
        await gitOk(
          ["diff", "--cached", "--name-only", "-z", "--no-renames", head],
          folderAt,
          failed,
        )
      )
        .split("\0")
        .filter(Boolean);
      const lfs = await largeFileStore(changed, folderAt);
      const big = [];
      for (const file of changed) {
        if (lfs.has(file)) continue;
        const stats = await fsp.lstat(path.join(at.cwd, file)).catch(() => null);
        if (stats?.isFile() && stats.size > MAX_FILE_BYTES) big.push(file);
      }
      skipped.push(...big);
      if (lfs.size > 0 || big.length > 0) await unstage([...lfs, ...big], folderAt);
    }
    const held = await holdFilesWithKeys(folderAt);
    const tree = (await gitOk(["write-tree"], folderAt, failed)).trim();
    result = {
      tree,
      index,
      rawIndex: rawIndex.stdout.trim(),
      held,
      skipped: skipped.toSorted(),
      scratch,
      stamp,
    };
  } finally {
    await fsp.rm(staged, { force: true });
  }
  return result;
}

/** Back to the commit's version in a scratch index (out of it, for a new file). */
async function unstage(/** @type {string[]} */ files, /** @type {At} */ at) {
  await gitOk(
    ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
    { ...at, input: `${files.join("\0")}\0` },
    "Couldn't read the project's files",
  );
}

/**
 * Uno's list of what never travels, for `--exclude-from` (the repository's
 * own ignore files stay as the person keeps them).
 * @param {string} gitDir @param {At} at
 */
async function folderExcludes(gitDir, at) {
  const file = path.join(scratchDir(gitDir), "excludes");
  await fsp.writeFile(file, `${DEFAULT_EXCLUDES.join("\n")}\n`);
  const listed = await gitOk(
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", `--exclude-from=${file}`],
    at,
    "Couldn't list the project's files",
  );
  const built = builtFolders(listed.split("\0").filter(Boolean));
  if (built.length > 0) {
    await fsp.writeFile(
      file,
      `${[...DEFAULT_EXCLUDES, "# Made again on each computer:", ...built.map(exactPattern)].join("\n")}\n`,
    );
  }
  return file;
}

/**
 * Three folder states merged by lines, git's way: a different place of the
 * same file merges; the same place changed on both sides is a conflict.
 * Works with git 2.38 (no `--merge-base`): the base is a commit of its own.
 * @param {string} base @param {string} mine @param {string} theirs @param {At} at
 */
async function mergeFolders(base, mine, theirs, at) {
  const root = await unoCommit(base, [], "Uno: base", at);
  const ours = await unoCommit(mine, [root], "Uno: this computer", at);
  const other = await unoCommit(theirs, [root], "Uno: the cloud", at);
  const merged = await git(
    ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", ours, other],
    at,
  );
  if (merged.code !== 0 && merged.code !== 1) {
    const why = merged.stderr.trim().split("\n").at(-1) ?? "";
    throw new SyncError(
      /usage|unknown option|write-tree/i.test(why)
        ? "This computer's git is too old to sync projects (needs git 2.38 or newer)."
        : `Couldn't merge the changes from your other computer: ${why}`,
    );
  }
  const parts = merged.stdout.split("\0");
  const files = new Set(parts.slice(1).filter(Boolean));
  return { tree: parts[0] ?? "", conflicts: [...files].toSorted(), ours, other };
}

/**
 * Write the folder from `mine` to `target`, move the branch from `from` to
 * `to` and set the staged state to `nextIndex`, all under the person's own
 * `index.lock`: git commands of the person wait meanwhile, and nothing they
 * changed since the snapshot is overwritten.
 * @param {{ gitDir: string, at: At, scratch: string, stamp: string, mine: string,
 *   target: string, branchRef: string, from: string | null, to: string | null,
 *   nextIndex: string | null }} x
 * @returns {Promise<"ok" | "locked" | "changed" | "in-the-way">}
 */
async function applyFolder(x) {
  const { gitDir, at } = x;
  const lockFile = path.join(gitDir, "index.lock");
  try {
    closeSync(openSync(lockFile, "wx"));
  } catch {
    return "locked";
  }
  try {
    await fsp.mkdir(scratchDir(gitDir), { recursive: true });
    const marker = openSync(applyMarker(gitDir), "w");
    writeSync(marker, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    closeSync(marker);
    if ((await indexStamp(gitDir)) !== x.stamp) return "changed";
    if (x.target !== x.mine) {
      const scratchAt = { ...at, env: { ...at.env, GIT_INDEX_FILE: x.scratch } };
      const moved = await git(["read-tree", "-m", "-u", x.mine, x.target], scratchAt);
      if (moved.code !== 0) return /not uptodate/i.test(moved.stderr) ? "changed" : "in-the-way";
    }
    if (x.to && x.to !== x.from) {
      const updated = await git(["update-ref", x.branchRef, x.to, x.from ?? ZERO], at);
      if (updated.code !== 0) return "changed";
    }
    if (x.nextIndex) {
      const next = await scratchIndex(gitDir, "next");
      await fsp.rm(next, { force: true });
      const nextAt = { ...at, env: { ...at.env, GIT_INDEX_FILE: next } };
      await gitOk(["read-tree", x.nextIndex], nextAt, "Couldn't update the project");
      await git(["update-index", "-q", "--refresh"], nextAt);
      await fsp.rename(next, path.join(gitDir, "index"));
    }
    return "ok";
  } finally {
    await fsp.rm(applyMarker(gitDir), { force: true });
    await fsp.rm(lockFile, { force: true });
  }
}

// ── What leaves is read first ───────────────────────────────────────────

const heldCache = (/** @type {string} */ gitDir) => path.join(gitDir, "uno-track-held.json");

/**
 * The files with a key that would leave with `tip`: every object the cloud
 * and the project's other remotes don't have yet. Remembered per tip.
 * @param {string} tip @param {string} gitDir @param {At} at
 */
async function keysLeaving(tip, gitDir, at) {
  const cache = await fsp
    .readFile(heldCache(gitDir), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => ({}));
  const key = scanKey(tip);
  if (Array.isArray(cache[key])) return /** @type {string[]} */ (cache[key]);
  const held = await keysIn([tip, "--not", `--glob=${CLOUD_REFS}*`, "--remotes"], at);
  const next = Object.fromEntries([...Object.entries(cache).slice(-49), [key, held]]);
  await fsp.writeFile(heldCache(gitDir), JSON.stringify(next)).catch(() => undefined);
  return held;
}

// ── One sync ────────────────────────────────────────────────────────────

/**
 * Sync a repository with the cloud on the hidden track. Fills `result`.
 * @param {{ at: At, gitDir: string, name: string, hostname: string, now: number,
 *   result: import("./uno-sync.mjs").SyncResult & { diverged?: Diverged[],
 *     stuck?: { since: string, reason: string } | null },
 *   refuseUnrelated: boolean, saveMeta: () => Promise<void>,
 *   cloudHead?: () => Promise<string | null> }} x
 *   cloudHead: the branch the cloud says is current (`refs/heads/<b>`), read only after
 *   this computer switched branches.
 */
export async function syncTracked(x) {
  const { at, gitDir, result } = x;
  const track = await readTrack(gitDir);
  await tidyOldWays(gitDir, at);
  const locked = await heal({ gitDir, top: at.cwd, at, now: x.now });
  const busyWith = await personOperation(gitDir);
  /** @type {string | null} */
  let waiting = locked
    ? `git left ${locked} in this project. It goes by itself once no git command runs there.`
    : busyWith
      ? `git is in the middle of ${busyWith} here. Finish it (or abort it) and the project syncs.`
      : null;
  result.diverged = [];
  result.stuck = null;
  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const fetched = await git(["fetch", "-q", "--no-tags", "--prune", "uno", ...FETCH_SPECS], at);
      if (fetched.code !== 0) {
        const lines = fetched.stderr.trim().split("\n");
        const why = lines.findLast((line) => line.startsWith("uno: ")) ?? lines.at(-1) ?? "";
        throw new SyncError(
          why.replace(/^(fatal|error|uno): /, "") || "Couldn't reach your Uno cloud.",
        );
      }
      const round = await syncRound({ ...x, track, frozen: Boolean(locked || busyWith) });
      if (round.waiting) waiting = round.waiting;
      if (round.again && attempt < 3) continue;
      if (round.again) waiting ??= "Another computer kept saving at the same moment.";
      break;
    }
    if (result.ok && result.head) await x.saveMeta().catch(() => undefined);
  } finally {
    if (waiting && result.state !== "conflict") {
      track.stuck = track.stuck?.why === waiting ? track.stuck : { since: x.now, why: waiting };
    } else {
      track.stuck = null;
    }
    await writeTrack(gitDir, track);
  }
  if (track.stuck) {
    result.ok = false;
    result.state = "busy";
    result.message = track.stuck.why;
    if (x.now - track.stuck.since >= STUCK_MS) {
      result.state = "error";
      const since = new Date(track.stuck.since);
      result.stuck = { since: since.toISOString(), reason: track.stuck.why };
      result.message = `This project hasn't synced since ${since.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}: ${track.stuck.why}`;
    }
  }
}

/**
 * One look at the cloud and one push.
 * @param {Parameters<typeof syncTracked>[0] & { track: Track, frozen: boolean }} x
 * @returns {Promise<{ again: boolean, waiting: string | null }>}
 */
async function syncRound(x) {
  const { at, gitDir, track, result } = x;
  const me = computerSlug(x.hostname);
  const treeOf = trees(at);
  const local = await refsUnder("refs/heads/", at);
  const cloud = {
    heads: await refsUnder(`${CLOUD_REFS}heads/`, at),
    wip: await refsUnder(`${CLOUD_REFS}wip/`, at),
    index: await refsUnder(`${CLOUD_REFS}index/`, at),
    stash: await refsUnder(`${CLOUD_REFS}stash/`, at),
    side: await refsUnder(`${CLOUD_REFS}side/`, at),
  };
  const headRef = (await git(["symbolic-ref", "--quiet", "HEAD"], at)).stdout.trim();
  const current = headRef.startsWith("refs/heads/") ? headRef.slice("refs/heads/".length) : null;
  const head = current ? (local.get(current) ?? null) : null;
  /** @type {string | null} */
  let waiting = null;
  /** @type {Set<string>} */
  const heldFiles = new Set();
  let heldHistory = false;

  if (x.refuseUnrelated && head && cloud.heads.size > 0) {
    let related = false;
    for (const tip of cloud.heads.values()) {
      if ((await git(["merge-base", head, tip], at)).code === 0) related = true;
    }
    if (!related) {
      throw new SyncError(
        `"${x.name}" in your Uno cloud is a different project. Save this one under another name.`,
        "blocked",
      );
    }
  }

  /** @type {Array<{ spec: string, dst: string, done: () => void }>} */
  const pushes = [];
  const send = (
    /** @type {string} */ src,
    /** @type {string} */ dst,
    /** @type {() => void} */ done,
    force = false,
  ) => pushes.push({ spec: `${force ? "+" : ""}${src}:${dst}`, dst, done });
  /** Whether `tip` may leave; keys keep it here. */
  const mayLeave = async (/** @type {string} */ tip) => {
    const held = await keysLeaving(tip, gitDir, at);
    for (const file of held) heldFiles.add(file);
    if (held.length > 0) heldHistory = true;
    return held.length === 0;
  };

  // Branches Uno made for the other side of a branch: still Uno's while the person
  // hasn't moved them (then they are the person's, and travel like any).
  for (const [name, neighbor] of Object.entries(track.neighbors)) {
    if (local.get(name) !== neighbor.tip) delete track.neighbors[name];
  }
  const ours = new Set(Object.keys(track.neighbors));

  // ── Branches ──
  /** @type {string | null} */
  let forward = null;
  let currentGone = false;
  /** @type {Array<{ name: string, mine: string, theirs: string }>} */
  const diverged = [];
  const names = [...new Set([...local.keys(), ...cloud.heads.keys()])]
    .filter((name) => !ours.has(name))
    .toSorted();
  for (const name of names) {
    const mine = local.get(name) ?? null;
    const theirs = cloud.heads.get(name) ?? null;
    const agreed = track.heads[name] ?? null;
    const ref = `refs/heads/${name}`;
    if (!mine && theirs) {
      if (agreed === theirs) {
        // Deleted here: gone from the cloud too (and its folder with it).
        send("", ref, () => delete track.heads[name]);
        if (cloud.wip.has(name)) send("", `refs/uno/wip/${name}`, () => delete track.wip[name]);
        if (cloud.index.has(name)) send("", `refs/uno/index/${name}`, () => undefined);
      } else if (name === current) {
        forward = theirs;
      } else if (!x.frozen && (await git(["update-ref", ref, theirs, ZERO], at)).code === 0) {
        track.heads[name] = theirs;
        result.pulled = true;
      }
      continue;
    }
    if (!mine) continue;
    if (!theirs) {
      // Deleted in the cloud and not changed here since: it stays here, unsent.
      if (agreed && agreed === mine) {
        if (name === current) currentGone = true;
        continue;
      }
      if (await mayLeave(mine)) send(ref, ref, () => (track.heads[name] = mine));
      continue;
    }
    if (mine === theirs) {
      track.heads[name] = mine;
      continue;
    }
    const wentBack = agreed && agreed !== mine && (await isAncestor(mine, agreed, at));
    if (!wentBack && (await isAncestor(mine, theirs, at))) {
      if (name === current) forward = theirs;
      else if (!x.frozen && (await git(["update-ref", ref, theirs, mine], at)).code === 0) {
        track.heads[name] = theirs;
        result.pulled = true;
      }
      continue;
    }
    if (await isAncestor(theirs, mine, at)) {
      if (await mayLeave(mine)) send(ref, ref, () => (track.heads[name] = mine));
      continue;
    }
    diverged.push({ name, mine, theirs });
  }

  // ── The working folder of the current branch ──
  const currentDiverged = diverged.some((item) => item.name === current);
  if (current && !x.frozen && !currentDiverged && !currentGone) {
    // Switched branches here: the cloud learns the new current branch from a
    // write to it (a fresh wip), when it still names another one. Only after a
    // switch on this computer: two computers on two branches don't take turns.
    let announce = false;
    if (track.current !== current) {
      const said = x.cloudHead ? await x.cloudHead().catch(() => null) : null;
      announce = Boolean(said && said !== `refs/heads/${current}`);
      if (!announce) track.current = current;
    }
    const folder = await syncFolder({
      announce,
      ...x,
      name: current,
      head,
      theirs: cloud.heads.get(current) ?? null,
      forward,
      cloudWip: cloud.wip.get(current) ?? null,
      cloudIndex: cloud.index.get(current) ?? null,
      treeOf,
      send,
      mayLeave,
    });
    waiting = folder.waiting;
    for (const file of folder.held) heldFiles.add(file);
  }

  // ── The stash ──
  const stash = x.frozen
    ? null
    : await syncStash({ at, gitDir, track, result, stash: cloud.stash, send, mayLeave });

  // ── Branches that went two ways ──
  /** @type {Set<string>} */
  const shown = new Set();
  const neighbor = async (
    /** @type {string} */ branch,
    /** @type {string} */ from,
    /** @type {string} */ tip,
  ) => {
    // Mid-rebase or mid-merge here: the person's branches are left alone.
    if (x.frozen) return;
    const base = `${branch}${NEIGHBOR_WORD}${from}`;
    for (let n = 1; n <= 9; n += 1) {
      const name = n === 1 ? base : `${base}-${n}`;
      if (!(await refOk(`refs/heads/${name}`, at))) return;
      const there = local.get(name) ?? null;
      if (there && !ours.has(name)) continue;
      if (there !== tip) {
        const moved = await git(["update-ref", `refs/heads/${name}`, tip, there ?? ZERO], at);
        if (moved.code !== 0) return;
        result.pulled = true;
      }
      track.neighbors[name] = { branch, tip };
      shown.add(name);
      result.diverged?.push({ branch, neighbor: name, from });
      return;
    }
  };
  for (const { name, mine, theirs } of diverged) {
    await neighbor(name, FROM_CLOUD, theirs);
    const side = `refs/uno/side/${me}/${name}`;
    if (cloud.side.get(`${me}/${name}`) !== mine && (await mayLeave(mine))) {
      send(mine, side, () => undefined, true);
    }
  }
  for (const [key, tip] of cloud.side) {
    const slash = key.indexOf("/");
    const from = key.slice(0, slash);
    const branch = key.slice(slash + 1);
    if (from === me) {
      if (!diverged.some((item) => item.name === branch)) {
        send("", `refs/uno/side/${key}`, () => undefined);
      }
      continue;
    }
    const mine = local.get(branch);
    if (mine && (await within(tip, mine, at))) continue;
    await neighbor(branch, from, tip);
  }
  for (const [name, { branch, tip }] of Object.entries(track.neighbors)) {
    if (x.frozen || shown.has(name) || name === current) continue;
    // Its side came in (or went away): the branch goes, unless it holds work found nowhere else.
    const kept = await git(
      [
        "for-each-ref",
        `--contains=${tip}`,
        "--count=1",
        "--format=x",
        CLOUD_REFS,
        `refs/heads/${branch}`,
      ],
      at,
    );
    if (kept.stdout.trim()) await git(["update-ref", "-d", `refs/heads/${name}`, tip], at);
    delete track.neighbors[name];
  }

  // ── One push ──
  let again = false;
  if (pushes.length > 0) {
    const pushed = await git(
      ["push", "--porcelain", "--no-verify", "uno", ...pushes.map((item) => item.spec)],
      at,
    );
    /** @type {Map<string, string>} */
    const status = new Map();
    for (const line of pushed.stdout.split("\n")) {
      const [flag, refs, summary = ""] = line.split("\t");
      if (!flag || !refs) continue;
      const dst = refs.slice(refs.indexOf(":") + 1);
      status.set(dst, flag === "!" ? summary || "rejected" : "ok");
    }
    let failed = "";
    for (const item of pushes) {
      const said = status.get(item.dst);
      if (said === "ok") {
        item.done();
        result.pushed = true;
        const copy = `${CLOUD_REFS}${item.dst.slice(item.dst.startsWith("refs/heads/") ? "refs/".length : "refs/uno/".length)}`;
        const src = item.spec.replace(/^\+/, "").split(":")[0] ?? "";
        if (src) await git(["update-ref", copy, src], at);
        else await git(["update-ref", "-d", copy], at);
      } else if (said && /fetch first|non-fast-forward|stale|rejected/i.test(said)) {
        again = true;
      } else {
        failed ||= said ?? "";
      }
    }
    if (!again && (pushed.code !== 0 || failed) && !result.pushed) {
      const lines = pushed.stderr.trim().split("\n");
      const why =
        lines.findLast((line) => line.startsWith("uno: ")) ?? (failed || lines.at(-1) || "");
      throw new SyncError(
        why.replace(/^(fatal|error|uno): /, "") || "Couldn't save to your Uno cloud.",
        /too big/.test(pushed.stderr) ? "too-big" : "error",
      );
    }
  }

  if (stash) track.stash = [...stash];

  // ── What the person reads ──
  const conflict = await readConflict(gitDir);
  result.held = [...heldFiles].toSorted();
  result.head =
    (current && (await git(["rev-parse", "--verify", "--quiet", "HEAD"], at)).stdout.trim()) ||
    null;
  result.conflict = conflict?.track ? conflict : null;
  result.ok = true;
  const split = result.diverged ?? [];
  if (result.conflict) {
    const files = result.conflict.files;
    result.state = "conflict";
    result.message = `${files.length === 1 ? files[0] : `${files.length} files`} changed in the same place on two computers, and neither change is a commit yet. This computer keeps its own; pick which one stays.`;
  } else if (split.length > 0) {
    const first = /** @type {Diverged} */ (split[0]);
    result.state = "blocked";
    result.message = `${first.branch} has new commits on two computers. The other side is next to it as ${first.neighbor}${split.length > 1 ? ` (and ${split.length - 1} more)` : ""}: merge them when you're ready, or ask the agent to.`;
  } else {
    result.state = "synced";
    result.message = heldHistory
      ? heldInHistoryMessage(result.held)
      : result.held.length > 0
        ? heldMessage(result.held)
        : result.pulled || result.pushed
          ? "Up to date on all your computers."
          : "Already up to date.";
  }
  if (!current && result.state === "synced") {
    result.message = `${result.message} Changes that aren't commits travel once this folder is on a branch again.`;
  }
  return { again, waiting };
}

/**
 * The current branch's working folder, staged state and branch, both ways.
 * @param {Parameters<typeof syncRound>[0] & { name: string, head: string | null, announce: boolean,
 *   theirs: string | null, forward: string | null, cloudWip: string | null,
 *   cloudIndex: string | null, treeOf: (commit: string | null) => Promise<string>,
 *   send: (src: string, dst: string, done: () => void, force?: boolean) => void,
 *   mayLeave: (tip: string) => Promise<boolean> }} x
 * @returns {Promise<{ waiting: string | null, held: string[] }>}
 */
async function syncFolder(x) {
  const { at, gitDir, track, result, name, head, theirs, cloudWip, treeOf } = x;
  const nothing = { waiting: null, held: [] };
  if (!head && !theirs) return nothing;
  const validWip = cloudWip && theirs ? await within(theirs, cloudWip, at) : false;
  const seen = track.wip[name] ?? null;
  // What the cloud says the folder is, and the state both sides last agreed on.
  /** @type {string | null} */
  let theirsTree = null;
  let baseTree = await treeOf(head);
  if (validWip && cloudWip) {
    theirsTree = await treeOf(cloudWip);
    if (seen && (await exists(seen, at)) && (await within(seen, cloudWip, at))) {
      baseTree = await treeOf(seen);
    } else {
      // Nothing agreed yet: both folders are changes on top of their commits, and
      // the older of the two commits is what both have.
      const common = head ? await git(["merge-base", head, cloudWip], at) : null;
      baseTree = await treeOf(common?.code === 0 ? common.stdout.trim() : null);
    }
  } else if (x.forward) {
    theirsTree = await treeOf(x.forward);
  }
  const snap = await snapshot({ gitDir, at, head });
  if (!snap) return { waiting: "git is in the middle of a merge here.", held: [] };
  try {
    /** @type {string} */
    let target = snap.tree;
    /** @type {string | null} */
    let lost = null;
    const resolve = track.resolve?.branch === name ? track.resolve : null;
    track.resolve = null;
    if (theirsTree && theirsTree !== baseTree && snap.tree !== theirsTree) {
      if (snap.tree === baseTree) target = theirsTree;
      else {
        const merged = await mergeFolders(baseTree, snap.tree, theirsTree, at);
        target = merged.tree;
        if (merged.conflicts.length > 0) {
          if (!resolve || resolve.theirs !== (cloudWip ?? x.forward)) {
            await fsp.mkdir(scratchDir(gitDir), { recursive: true });
            await git(["update-ref", `refs/uno/conflict/${name}`, merged.ours], at);
            const said = cloudWip
              ? (await git(["log", "-1", "--format=%s", cloudWip], at)).stdout.trim()
              : "";
            await writeConflict(gitDir, {
              files: merged.conflicts,
              kept: Object.fromEntries(merged.conflicts.map((file) => [file, "mine"])),
              mine: merged.ours,
              theirs: cloudWip ?? x.forward ?? "",
              theirsFrom: said.startsWith(WIP_SUBJECT) ? said.slice(WIP_SUBJECT.length) : null,
              theirsPerson: null,
              at: new Date(x.now).toISOString(),
              track: name,
            });
            return nothing;
          }
          const side = resolve.keep === "theirs" ? merged.other : merged.ours;
          /** @type {Map<string, { mode: string, oid: string } | null>} */
          const changes = new Map();
          for (const file of merged.conflicts) changes.set(file, await entryAt(side, file, at));
          target = await treeWith(merged.tree, changes, at, gitDir);
          if (resolve.keep === "theirs") lost = merged.ours;
        }
      }
    }
    const record = await readConflict(gitDir);
    if (record?.track === name) await writeConflict(gitDir, null);

    // The branch and the staged state.
    let to = head;
    /** @type {string | null} */
    let nextIndex = null;
    const agreedIndex = track.index[name] ?? (await treeOf(head));
    const indexUntouched = snap.rawIndex === agreedIndex || snap.rawIndex === (await treeOf(head));
    const cloudIndexOk =
      x.cloudIndex && theirs ? (await firstParent(x.cloudIndex, at)) === theirs : false;
    const theirsIndex =
      cloudIndexOk && x.cloudIndex
        ? await treeOf(x.cloudIndex)
        : validWip || x.forward
          ? await treeOf(theirs)
          : null;
    if (x.forward) {
      if (!indexUntouched) {
        return {
          waiting: `Newer commits of ${name} are waiting: they come in once what you staged here is committed or unstaged.`,
          held: snap.held,
        };
      }
      to = x.forward;
      nextIndex = theirsIndex ?? (await treeOf(to));
    } else if (theirsIndex && theirsIndex !== agreedIndex && snap.rawIndex === agreedIndex) {
      nextIndex = theirsIndex;
    }
    if (nextIndex === snap.rawIndex && to === head) nextIndex = null;
    if (target !== snap.tree || to !== head || nextIndex) {
      const applied = await applyFolder({
        gitDir,
        at,
        scratch: snap.scratch,
        stamp: snap.stamp,
        mine: snap.tree,
        target,
        branchRef: `refs/heads/${name}`,
        from: head,
        to,
        nextIndex,
      });
      if (applied !== "ok") {
        return {
          waiting:
            applied === "locked"
              ? "git is using this project right now; it syncs once it's done."
              : snap.held.length > 0
                ? "Your other computer changed a file that's waiting here because of a key. Move the key to this project's Keys and it syncs."
                : applied === "changed"
                  ? "Files kept changing while syncing; it syncs again in a moment."
                  : "A file here that isn't part of the project is in the way of a newer version of the project. Move it, or add it to the project.",
          held: snap.held,
        };
      }
      result.pulled = true;
      if (to && to !== head) track.heads[name] = to;
      if (validWip && cloudWip) track.wip[name] = cloudWip;
      if (nextIndex) track.index[name] = nextIndex;
    } else if (validWip && cloudWip && theirsTree === target) {
      track.wip[name] = cloudWip;
    }
    if (!to) return { waiting: null, held: snap.held };

    // What goes back: the folder, and what is staged.
    const finalIndex = nextIndex ?? snap.index;
    const wipFits =
      validWip && cloudWip && (await within(to, cloudWip, at))
        ? (await treeOf(cloudWip)) === target
        : target === (await treeOf(to));
    if (!wipFits || lost || x.announce) {
      const parents = [to, ...(cloudWip ? [cloudWip] : []), ...(lost ? [lost] : [])];
      const wip = await unoCommit(target, parents, `${WIP_SUBJECT}${x.hostname}`, at);
      if (await x.mayLeave(wip)) {
        x.send(wip, `refs/uno/wip/${name}`, () => {
          track.wip[name] = wip;
          track.current = name;
        });
      }
    }
    const agree = () => (track.index[name] = finalIndex);
    if (finalIndex === (await treeOf(to))) {
      if (x.cloudIndex) x.send("", `refs/uno/index/${name}`, agree);
      else agree();
    } else if (
      cloudIndexOk &&
      to === theirs &&
      x.cloudIndex &&
      (await treeOf(x.cloudIndex)) === finalIndex
    ) {
      agree();
    } else {
      const staged = await unoCommit(finalIndex, [to], `Uno: staged on ${x.hostname}`, at);
      if (await x.mayLeave(staged)) x.send(staged, `refs/uno/index/${name}`, agree, true);
    }
    return { waiting: null, held: snap.held };
  } finally {
    await fsp.rm(snap.scratch, { force: true });
  }
}

/**
 * The stash, both ways: an entry made on one computer shows on the others;
 * one dropped on any computer goes from all of them.
 * @param {{ at: At, gitDir: string, track: Track,
 *   result: import("./uno-sync.mjs").SyncResult, stash: Map<string, string>,
 *   send: (src: string, dst: string, done: () => void, force?: boolean) => void,
 *   mayLeave: (tip: string) => Promise<boolean> }} x
 */
async function syncStash(x) {
  const { at, track, result } = x;
  const list = async () =>
    (await git(["stash", "list", "--format=%H"], at)).stdout.split("\n").filter(Boolean);
  const seen = new Set(track.stash);
  let here = await list();
  // New in the cloud: oldest first, so the newest ends up on top.
  const arriving = [...x.stash.keys()].filter((id) => !here.includes(id) && !seen.has(id));
  /** @type {Array<{ id: string, time: number, subject: string }>} */
  const dated = [];
  for (const id of arriving) {
    const out = (await git(["log", "-1", "--format=%ct%x1f%s", id], at)).stdout.trim();
    const [time = "0", subject = "Stash"] = out.split("\x1f");
    dated.push({ id, time: Number(time), subject });
  }
  for (const item of dated.toSorted((a, b) => a.time - b.time)) {
    const stored = await git(["stash", "store", "-q", "-m", item.subject, item.id], at);
    if (stored.code === 0) result.pulled = true;
  }
  // Dropped in the cloud: drop here.
  for (const id of track.stash) {
    if (x.stash.has(id)) continue;
    here = await list();
    const at_ = here.indexOf(id);
    if (at_ >= 0 && (await git(["stash", "drop", "-q", `stash@{${at_}}`], at)).code === 0) {
      result.pulled = true;
    }
  }
  here = await list();
  /** @type {Set<string>} */
  const next = new Set(here.filter((id) => x.stash.has(id)));
  for (const id of here) {
    if (x.stash.has(id) || seen.has(id)) continue;
    if (await x.mayLeave(id)) x.send(id, `refs/uno/stash/${id}`, () => next.add(id));
  }
  for (const id of x.stash.keys()) {
    if (!here.includes(id) && seen.has(id)) {
      x.send("", `refs/uno/stash/${id}`, () => next.delete(id));
    }
  }
  // Read once the push is done: entries it sent join `next`.
  return next;
}

// ── A copy of the project that just arrived ─────────────────────────────

/**
 * A fresh clone: on the branch someone last worked on (the newest folder in
 * the cloud), when that isn't the one git checked out.
 * @param {At} at
 */
export async function afterClone(at) {
  const fetched = await git(["fetch", "-q", "--no-tags", "uno", ...FETCH_SPECS], at);
  if (fetched.code !== 0) return;
  const wip = await refsUnder(`${CLOUD_REFS}wip/`, at);
  const heads = await refsUnder(`${CLOUD_REFS}heads/`, at);
  let newest = { branch: "", time: -1 };
  for (const [branch, id] of wip) {
    const tip = heads.get(branch);
    if (!tip || !(await within(tip, id, at))) continue;
    const time = Number((await git(["log", "-1", "--format=%ct", id], at)).stdout.trim()) || 0;
    if (time > newest.time) newest = { branch, time };
  }
  const current = (await git(["symbolic-ref", "--quiet", "--short", "HEAD"], at)).stdout.trim();
  const tip = heads.get(newest.branch);
  if (!newest.branch || newest.branch === current || !tip) return;
  await git(["checkout", "-q", "-B", newest.branch, tip], at);
  await git(["config", "--unset", `branch.${newest.branch}.remote`], at);
  await git(["config", "--unset", `branch.${newest.branch}.merge`], at);
}

/**
 * Bring files of a version back into the folder, as changes that aren't
 * commits: the history stays as the person has it.
 * @param {{ at: At, version: string, files: string[] }} x
 */
export async function restoreIntoFolder(x) {
  const args = ["restore", `--source=${x.version}`, "--worktree"];
  const done = await git(
    x.files.length > 0
      ? ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"]
      : [...args, "--", ":/"],
    x.files.length > 0 ? { ...x.at, input: `${x.files.join("\0")}\0` } : x.at,
  );
  return done.code === 0;
}

export { conflictFile };
