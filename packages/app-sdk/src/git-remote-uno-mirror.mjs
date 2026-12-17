// The file view of an `uno::<name>` project, next to its git bundles, so the
// Uno console and screens without git (a phone, a browser) can open folders
// and files of the current version: git-remote-uno.mjs writes it with each
// push, before the version becomes current.
//
//   .uno-git/<name>/trees/<id>.json   one folder: [{ n, id, m, s }] in git's
//                                     order — name, object id, git mode
//                                     ("100644", "040000", ...), size in bytes
//                                     (0 for folders and submodules)
//   .uno-git/<name>/files/<id>        one file, as is
//
// Keys are git object ids, so a file or folder that is the same in two
// versions (or two places) is stored once. A version names its folder in its
// log entry (`root_tree`, with `root_commit`, the commit it is the tree of)
// only after all of its view was written: a root_tree in the log always has
// its whole view in storage. So a push compares the new version with the
// last named one and writes only what changed.
//
// Which commit a version shows: `refs/uno/wip/<branch>` of the branch HEAD
// names when the version has it (the person's working folder, uncommitted
// files included), else that branch itself.
//
// Also here: whether the Uno console takes versions itself (`advance`). A
// computer writes file views only for a console that has taken one of its
// versions: an older console gets no extra files and one extra request every
// few hours. The first push to a console that takes versions goes without a
// view (the console builds it from the bundle itself).
//
// Zero dependencies, Node >= 18; installed next to git-remote-uno.mjs.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

/** Up to this size a file goes up from memory, with one conditional write. */
export const MIRROR_INLINE_MAX = 8 * 1024 * 1024;
/** Uploads at once. */
export const MIRROR_CONCURRENCY = 8;
/** The console took a version: write file views for this long without asking again. */
export const ADVANCE_ON_MS = 7 * 24 * 60 * 60_000;
/** The console said it doesn't take versions: ask again after this long. */
export const ADVANCE_OFF_MS = 6 * 60 * 60_000;
/** The console couldn't answer: ask again after this long. */
export const ADVANCE_RETRY_MS = 5 * 60_000;

const ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** The Work daemon puts this computer's id (as a hand of projects) here for git. */
export const COMPUTER_ID_ENV = "UNO_COMPUTER_ID";

export const treeKey = (/** @type {string} */ name, /** @type {string} */ id) =>
  `.uno-git/${name}/trees/${id}.json`;
export const fileKey = (/** @type {string} */ name, /** @type {string} */ id) =>
  `.uno-git/${name}/files/${id}`;

/**
 * The commit a state's file view shows: the hidden working ref of HEAD's
 * branch when the state has one, else HEAD's branch. Null: nothing to show.
 * @param {{ refs: Record<string, string>, head: string | null }} state
 */
export function rootCommitOf(state) {
  const head = state.head;
  if (!head || !state.refs[head]) return null;
  const wip = head.startsWith("refs/heads/")
    ? state.refs[`refs/uno/wip/${head.slice("refs/heads/".length)}`]
    : undefined;
  return wip ?? state.refs[head] ?? null;
}

/**
 * git with its output as bytes; never throws for a non-zero exit.
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: Buffer }>}
 */
function gitBytes(args) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { stdio: ["ignore", "pipe", "ignore"] });
    /** @type {Buffer[]} */
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("error", () => resolve({ code: 127, stdout: Buffer.alloc(0) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(chunks) }));
  });
}

/** The tree of a commit here; null when this repository doesn't have it. */
export async function treeOf(/** @type {string} */ commit) {
  const { code, stdout } = await gitBytes(["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]);
  const id = stdout.toString("utf8").trim();
  return code === 0 && ID_RE.test(id) ? id : null;
}

/**
 * @typedef {{ n: string, id: string, m: string, s: number }} MirrorEntry
 * @typedef {MirrorEntry & { type: string, path: string }} ListedEntry
 * @typedef {{ storage: import("./git-remote-uno.mjs").Storage, name: string, tmpDir: string,
 *   isTaken?: (error: unknown) => boolean }} MirrorInput
 *   isTaken: the storage's "this name is taken" (someone else's project).
 */

/** `git ls-tree -l -z` output → entries (path as git printed it). */
function parseLsTree(/** @type {Buffer} */ out) {
  /** @type {ListedEntry[]} */
  const entries = [];
  for (const record of out.toString("utf8").split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [m = "", type = "", id = "", size = ""] = record.slice(0, tab).trim().split(/\s+/);
    const entryPath = record.slice(tab + 1);
    entries.push({
      n: entryPath.slice(entryPath.lastIndexOf("/") + 1),
      id,
      m,
      s: type === "blob" ? Number(size) || 0 : 0,
      type,
      path: entryPath,
    });
  }
  return entries;
}

async function lsTree(/** @type {string[]} */ args) {
  const { code, stdout } = await gitBytes(["ls-tree", "-l", "-z", ...args]);
  if (code !== 0) throw new Error(`git ls-tree ${args.at(-1)} failed`);
  return parseLsTree(stdout);
}

const view = (/** @type {ListedEntry[]} */ entries) =>
  entries.map(({ n, id, m, s }) => ({ n, id, m, s }));

/**
 * The folders and files of `root` a view built on `base` lacks: every folder
 * that differs, with its entries, and the files in them that `base` doesn't
 * have. No base: all of them (one listing).
 * @param {string} root
 * @param {string | null} base a tree whose whole view is in storage
 */
export async function changedObjects(root, base) {
  /** @type {Map<string, MirrorEntry[]>} */
  const trees = new Map();
  /** @type {Map<string, number>} file id → size */
  const files = new Map();
  if (base === null) {
    const all = await lsTree(["-r", "-t", root]);
    /** @type {Map<string, string>} folder path → tree id */
    const folders = new Map([["", root]]);
    /** @type {Map<string, ListedEntry[]>} */
    const children = new Map([["", []]]);
    for (const entry of all) {
      const slash = entry.path.lastIndexOf("/");
      const parent = slash < 0 ? "" : entry.path.slice(0, slash);
      if (entry.type === "tree") {
        folders.set(entry.path, entry.id);
        if (!children.has(entry.path)) children.set(entry.path, []);
      } else if (entry.type === "blob") {
        files.set(entry.id, entry.s);
      }
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)?.push(entry);
    }
    for (const [folder, entries] of children) {
      const id = folders.get(folder);
      if (id) trees.set(id, view(entries));
    }
    return { trees, files };
  }
  /** Ids the base view already has: folders and files seen on its side. */
  const known = new Set([base]);
  /** @param {string} id @param {string | null} old */
  const walk = async (id, old) => {
    if (id === old || trees.has(id) || (known.has(id) && id !== root)) return;
    const [entries, before] = await Promise.all([
      lsTree([id]),
      old ? lsTree([old]) : Promise.resolve([]),
    ]);
    const byName = new Map(before.map((entry) => [entry.n, entry]));
    for (const entry of before) known.add(entry.id);
    trees.set(id, view(entries));
    const subtrees = [];
    for (const entry of entries) {
      const was = byName.get(entry.n);
      if (entry.type === "tree") {
        subtrees.push(walk(entry.id, was?.type === "tree" ? was.id : null));
      } else if (entry.type === "blob" && !known.has(entry.id)) {
        files.set(entry.id, entry.s);
      }
    }
    await Promise.all(subtrees);
  };
  await walk(root, base);
  // A folder or file that moved within the version is already there.
  for (const id of trees.keys()) if (id !== root && known.has(id)) trees.delete(id);
  for (const id of files.keys()) if (known.has(id)) files.delete(id);
  return { trees, files };
}

/** Run `task` over `items`, `limit` at a time; the first failure stops the rest. */
async function pool(
  /** @type {string[]} */ items,
  /** @type {number} */ limit,
  /** @type {(item: string) => Promise<void>} */ task,
) {
  let next = 0;
  const failed = { yes: false };
  const worker = async () => {
    while (next < items.length && !failed.yes) {
      const item = /** @type {string} */ (items[next]);
      next += 1;
      await task(item).catch((error) => {
        failed.yes = true;
        throw error;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Ids among `prefix`'s objects (the keys after it, minus `suffix`). */
async function listedIds(
  /** @type {import("./git-remote-uno.mjs").Storage} */ storage,
  /** @type {string} */ prefix,
  suffix = "",
) {
  const { objects } = await storage.list(prefix).catch(() => ({ objects: [] }));
  return new Set(
    objects
      .map((object) => object.key.slice(prefix.length))
      .map((rest) => (suffix && rest.endsWith(suffix) ? rest.slice(0, -suffix.length) : rest))
      .filter((id) => ID_RE.test(id)),
  );
}

/**
 * Write the file view of `commit` for project `name`; returns its tree id and
 * what went up, null when this repository doesn't have the commit. Only what the view of `bases[0..]` (the first this repository
 * has) lacks is written; without one, what storage lists as there is skipped.
 * Every write is "only if absent", so the same bytes never overwrite anything
 * and someone else's project (new objects only) works the same.
 * @param {MirrorInput & { commit: string, bases: Array<string | null | undefined> }} input
 */
export async function writeMirror(input) {
  const root = await treeOf(input.commit);
  if (!root) return null;
  const candidates = input.bases.filter(
    (/** @type {unknown} */ id) => typeof id === "string" && ID_RE.test(id),
  );
  let base = null;
  for (const candidate of candidates) {
    if (candidate === root) return { tree: root, trees: 0, files: 0, bytes: 0 };
    if ((await gitBytes(["cat-file", "-e", `${candidate}^{tree}`])).code === 0) {
      base = /** @type {string} */ (candidate);
      break;
    }
  }
  const { trees, files } = await changedObjects(root, base);
  if (base === null) {
    const [haveFiles, haveTrees] = await Promise.all([
      listedIds(input.storage, `.uno-git/${input.name}/files/`),
      listedIds(input.storage, `.uno-git/${input.name}/trees/`, ".json"),
    ]);
    for (const id of haveFiles) files.delete(id);
    for (const id of haveTrees) if (id !== root) trees.delete(id);
  }
  let bytes = 0;
  // All at once: the version names its folder only after every write is done.
  await pool([...files.keys(), ...trees.keys()], MIRROR_CONCURRENCY, async (id) => {
    const entries = trees.get(id);
    if (entries) return putTree(input, id, entries);
    const size = files.get(id) ?? 0;
    bytes += size;
    return putFile(input, id, size);
  });
  return { tree: root, trees: trees.size, files: files.size, bytes };
}

/**
 * @param {{ storage: import("./git-remote-uno.mjs").Storage, name: string }} input
 * @param {string} id
 * @param {MirrorEntry[]} entries
 */
async function putTree(input, id, entries) {
  await input.storage.write(treeKey(input.name, id), Buffer.from(JSON.stringify(entries)), {
    ifNoneMatch: true,
  });
}

/**
 * @param {MirrorInput} input
 * @param {string} id
 * @param {number} size
 */
async function putFile(input, id, size) {
  const key = fileKey(input.name, id);
  if (size <= MIRROR_INLINE_MAX) {
    const { code, stdout } = await gitBytes(["cat-file", "blob", id]);
    if (code !== 0) throw new Error(`git cat-file ${id} failed`);
    await input.storage.write(key, stdout, { ifNoneMatch: true });
    return;
  }
  // Big: look first (storage can't refuse a multi-part upload up front).
  if (!input.storage.shared && (await input.storage.list(key)).objects.some((o) => o.key === key)) {
    return;
  }
  await fsp.mkdir(input.tmpDir, { recursive: true });
  const file = path.join(input.tmpDir, `mirror-${randomBytes(6).toString("hex")}.blob`);
  try {
    const child = spawn("git", ["cat-file", "blob", id], { stdio: ["ignore", "pipe", "ignore"] });
    const exited = new Promise((resolve) => {
      child.on("error", () => resolve(127));
      child.on("close", (code) => resolve(code ?? 1));
    });
    await pipeline(child.stdout, createWriteStream(file));
    if ((await exited) !== 0) throw new Error(`git cat-file ${id} failed`);
    await input.storage.upload(key, file, size).catch((error) => {
      // Someone else's project refuses a name that is taken: the same file is there.
      if (!(input.storage.shared && input.isTaken?.(error))) throw error;
    });
  } finally {
    await fsp.rm(file, { force: true });
  }
}

// ── Does the console take versions? ─────────────────────────────────────

/**
 * What this computer remembers about `key` ("console + kind of project"):
 * "on" — it takes versions (pushes write the file view), "off" — it doesn't
 * or couldn't answer (pushes don't ask), null — ask.
 * @param {string | null} file
 * @param {string} key
 * @returns {Promise<"on" | "off" | null>}
 */
export async function advanceMemory(file, key) {
  if (!file) return null;
  try {
    const entry = JSON.parse(await fsp.readFile(file, "utf8"))?.[key];
    if (!(Number(entry?.until) > Date.now())) return null;
    return entry.state === "on" || entry.state === "off" ? entry.state : null;
  } catch {
    return null;
  }
}

/** Remember `state` for `key` for `ms` (0: forget). Best effort. */
export async function rememberAdvance(
  /** @type {string | null} */ file,
  /** @type {string} */ key,
  /** @type {"on" | "off"} */ state,
  /** @type {number} */ ms,
) {
  if (!file) return;
  /** @type {Record<string, { state: string, until: number }>} */
  let all = {};
  try {
    all = JSON.parse(await fsp.readFile(file, "utf8")) ?? {};
  } catch {
    // none yet
  }
  const now = Date.now();
  for (const [name, entry] of Object.entries(all)) if (!(entry?.until > now)) delete all[name];
  if (ms > 0) all[key] = { state, until: now + ms };
  else delete all[key];
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(all)}\n`);
    await fsp.rename(tmp, file);
  } catch {
    // a read-only home: ask again next time
  }
}

/**
 * What a console answer to `advance` means for this push, and how long to
 * remember it.
 * @param {number} status 0: no answer
 * @param {string} body
 * @returns {{ kind: "ok", seq: number, forMs: number } | { kind: "fetch-first" }
 *   | { kind: "off", forMs: number }}
 */
export function advanceAnswer(status, body) {
  if (status >= 200 && status < 300) {
    let seq = 0;
    try {
      seq = Number(JSON.parse(body)?.seq) || 0;
    } catch {
      // the console took it; the number is only informative
    }
    return { kind: "ok", seq, forMs: ADVANCE_ON_MS };
  }
  if (status === 409) return { kind: "fetch-first" };
  // No such route, not for this account or this key: the old way, for hours.
  if ([403, 404, 405, 501].includes(status)) return { kind: "off", forMs: ADVANCE_OFF_MS };
  // The key itself (storage will say so), or a hiccup: the old way, for now.
  return { kind: "off", forMs: status === 401 ? 0 : ADVANCE_RETRY_MS };
}

// ── The version this copy is on ─────────────────────────────────────────

/**
 * Where the helper notes the cloud's version a repository last saw or saved
 * for a project (`team`: someone else's project): the sync engine reads it
 * after its git commands.
 * @param {string} gitDir
 * @param {string} name
 * @param {number | null} [team]
 */
export const cloudVersionFile = (gitDir, name, team = null) =>
  path.join(gitDir, "uno", "cloud", `${team === null ? "own" : `team-${team}`}-${name}.json`);

/**
 * Note `seq` and `version` (the commit the version shows) for the engine.
 * Best effort: a copy that can't note it only syncs once more later.
 * @param {string | null | undefined} file
 * @param {{ seq: number, version: string | null }} cloud
 */
export async function noteCloudVersion(file, cloud) {
  if (!file || !(cloud.seq > 0)) return;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
    const body = { seq: cloud.seq, version: cloud.version, at: new Date().toISOString() };
    await fsp.writeFile(tmp, `${JSON.stringify(body)}\n`);
    await fsp.rename(tmp, file);
  } catch {
    // nowhere to write it
  }
}

/**
 * The cloud's version this repository last saw or saved for a project, as
 * the sync engine returns it (`cloud` of its result); null when none.
 * @param {string} gitDir
 * @param {string} name
 * @param {number | null} [team]
 * @returns {Promise<{ seq: number, version: string | null } | null>}
 */
export async function readCloudVersion(gitDir, name, team = null) {
  try {
    const raw = JSON.parse(await fsp.readFile(cloudVersionFile(gitDir, name, team), "utf8"));
    const seq = Number(raw?.seq);
    if (!Number.isSafeInteger(seq) || seq <= 0) return null;
    return { seq, version: ID_RE.test(String(raw.version)) ? raw.version : null };
  } catch {
    return null;
  }
}

/**
 * This computer as a hand of the project, for the console (`author.computer`):
 * `box-<id>` on an Uno cloud computer, else the id the Work daemon gives its
 * environment (UNO_COMPUTER_ID); null when neither.
 * @param {number | null} boxId
 * @param {NodeJS.ProcessEnv} env
 */
export function handId(boxId, env) {
  if (boxId !== null && Number.isSafeInteger(boxId) && boxId > 0) return `box-${boxId}`;
  const id = String(env[COMPUTER_ID_ENV] ?? "")
    .trim()
    .toLowerCase();
  return /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(id) ? id : null;
}
