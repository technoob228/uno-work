// uno-sync-base — the pieces of the folder sync engine (uno-sync.mjs) that
// every way of syncing shares: the rules of what never travels, git calls with
// a reason for the person, the lock per repository, and the reading of what
// leaves for keys. Zero dependencies, Node >= 18. The Uno Work daemon keeps
// this file at ~/.uno/sdk/js/ next to uno-sync.mjs.

import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { UnoGitError, git } from "./git-remote-uno.mjs";

/**
 * @typedef {import("./uno-sync.mjs").ConflictRecord} ConflictRecord
 * @typedef {import("./uno-sync.mjs").SyncState} SyncState
 */

/** One file can be at most this big. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** A lock older than this belongs to a sync that died. */
export const LOCK_STALE_MS = 10 * 60_000;

/**
 * Keys by their look. The same list as SECRET_TOKEN_PATTERN in the daemon's
 * apps/server/src/secretRedaction.ts (a test keeps them equal): this file
 * runs on its own, with no imports from the daemon.
 */
export const SECRET_PATTERN = new RegExp(
  [
    // Uno: gateway key, user/agent/box tokens, GPU, refresh.
    String.raw`\b(unollm_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_)[A-Za-z0-9_\-]{12,}`,
    // Anthropic / OpenRouter / OpenAI project keys.
    String.raw`\b(sk-ant-|sk-or-v1-|sk-proj-)[A-Za-z0-9_\-]{16,}`,
    // GitHub.
    String.raw`\b(ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{20,}`,
  ].join("|"),
);
/** Enough of one read kept for the next, so a key across two reads is seen whole. */
const SCAN_OVERLAP = 96;

/** Values the person keeps on this computer, for the sync that runs now (withPrivateValues). */
const kept = /** @type {AsyncLocalStorage<string[]>} */ (new AsyncLocalStorage());

/**
 * Run a sync that also holds back files with one of `values` inside: keys of
 * `.env` the person didn't let go, whatever they look like. In memory only:
 * they are never written anywhere, nor given to git.
 * @template A
 * @param {ReadonlyArray<string>} values @param {() => Promise<A>} run
 * @returns {Promise<A>}
 */
export function withPrivateValues(values, run) {
  // The scan reads bytes as latin1: the values are looked for the same way.
  const bytes = values
    .filter(Boolean)
    .map((value) => Buffer.from(value, "utf8").toString("latin1"));
  return kept.run([...new Set(bytes)].toSorted(), run);
}

/** Tells an answer remembered for other values from one for these: too short to say anything of them. */
const scanMark = () => {
  const values = kept.getStore() ?? [];
  return values.length === 0
    ? ""
    : createHash("sha256").update(values.join("\0")).digest("hex").slice(0, 6);
};

/** What an answer about `tip` is remembered under. */
export const scanKey = (/** @type {string} */ tip) => {
  const mark = scanMark();
  return mark ? `${tip}+${mark}` : tip;
};

/** Skipped only next to a project file: elsewhere a person's own folder of that name. */
export const BUILD_FOLDERS = ["build", "dist", "out"];
/** A file that says "software is built here" for the folder it lies in. */
const PROJECT_FILE_RE =
  /^(package\.json|pyproject\.toml|setup\.py|requirements\.txt|Pipfile|Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|Makefile|CMakeLists\.txt|.*\.(sln|csproj))$/;

/**
 * What never travels with a project (git ignore syntax). Keys go through the
 * Uno vault; packages and builds are made again on each computer. BUILD_FOLDERS
 * join this list per folder (`excludesFor`).
 */
export const DEFAULT_EXCLUDES = [
  "# Kept by Uno: never synced to your other computers.",
  "# Keys travel through the Uno vault, not in files:",
  ".env",
  ".env.*",
  ".envrc",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "*.ppk",
  "id_rsa*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  ".ssh/",
  ".aws/",
  ".netrc",
  ".npmrc",
  ".pypirc",
  "# Made again on each computer:",
  "node_modules/",
  ".pnpm-store/",
  "bower_components/",
  ".venv/",
  "venv/",
  "__pycache__/",
  "*.pyc",
  ".mypy_cache/",
  ".pytest_cache/",
  ".tox/",
  ".next/",
  ".nuxt/",
  ".svelte-kit/",
  ".output/",
  ".turbo/",
  ".parcel-cache/",
  ".cache/",
  "coverage/",
  "target/",
  ".gradle/",
  "*.log",
  "# Recordings of voice and screen: Uno Drive keeps them, not the project's history:",
  ".uno/media/",
  ".DS_Store",
  "Thumbs.db",
  ".git/",
  ".uno-git/",
  ".uno-git.*",
];

/** Paths a project's own git must not carry for Uno to sync it (keys). */
const KEY_FILE_RE =
  /(^|\/)(\.env(\..*)?|\.envrc|[^/]*\.(pem|key|p12|pfx|jks|keystore|ppk)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|\.netrc|\.npmrc|\.pypirc)$/;

/** True when a path (relative, "/"-separated) is a key file Uno never syncs. */
export function isKeyFile(/** @type {string} */ relative) {
  return KEY_FILE_RE.test(relative) && !/(^|\/)\.env\.(example|sample|template)$/.test(relative);
}

/** A failure the person can act on; `state` says which kind. */
export class SyncError extends UnoGitError {
  /** @param {string} message @param {SyncState} [state] */
  constructor(message, state = "error") {
    super(message);
    this.state = state;
  }
}

/**
 * @param {string[]} args
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, input?: string }} at
 * @param {string} what what failed, for the message
 */
export async function gitOk(args, at, what) {
  const result = await git(args, at);
  if (result.code !== 0) {
    const reason =
      result.stderr
        .trim()
        .split("\n")
        .findLast((line) => line.trim()) ?? "";
    throw new SyncError(`${what}: ${reason.replace(/^(fatal|error|uno): /, "")}`);
  }
  return result.stdout;
}

export const revOf = async (/** @type {string} */ ref, /** @type {any} */ at) => {
  const result = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], at);
  return result.code === 0 ? result.stdout.trim() : null;
};

export const isAncestor = async (
  /** @type {string} */ a,
  /** @type {string} */ b,
  /** @type {any} */ at,
) => (await git(["merge-base", "--is-ancestor", a, b], at)).code === 0;

// ── A lock per repository ───────────────────────────────────────────────

/** Take `<gitDir>/uno-sync.lock`; null when another live sync holds it. */
export async function lock(/** @type {string} */ gitDir) {
  const file = path.join(gitDir, "uno-sync.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
      closeSync(fd);
      return () => fsp.rm(file, { force: true });
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error).code !== "EEXIST") throw error;
      const text = await fsp.readFile(file, "utf8").catch(() => "");
      const stats = await fsp.stat(file).catch(() => null);
      const pid = Number(text.split(" ")[0]);
      const alive = Number.isSafeInteger(pid) && pid > 0 && processAlive(pid);
      if (alive && stats && Date.now() - stats.mtimeMs < LOCK_STALE_MS) return null;
      await fsp.rm(file, { force: true });
    }
  }
  return null;
}

export function processAlive(/** @type {number} */ pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {{ code?: string }} */ (error).code === "EPERM";
  }
}

/** One exact path as an ignore pattern, anchored at the folder. */
export const exactPattern = (/** @type {string} */ relative) =>
  `/${relative.replace(/[\\*?[\]]/g, "\\$&")}`;

/**
 * BUILD_FOLDERS that lie next to a project file, as ignore patterns: the
 * outermost one on each path. A folder with no project file beside it is the
 * person's own and syncs.
 * @param {string[]} files every file the folder would sync, "/"-separated
 */
export function builtFolders(files) {
  /** @type {Set<string>} */
  const projects = new Set();
  for (const file of files) {
    const slash = file.lastIndexOf("/");
    if (PROJECT_FILE_RE.test(file.slice(slash + 1))) projects.add(file.slice(0, slash + 1));
  }
  /** @type {Set<string>} */
  const built = new Set();
  for (const file of files) {
    const parts = file.split("/").slice(0, -1);
    for (const [index, part] of parts.entries()) {
      if (!BUILD_FOLDERS.includes(part)) continue;
      const parent = parts
        .slice(0, index)
        .map((item) => `${item}/`)
        .join("");
      if (!projects.has(parent)) continue;
      built.add(`${parent}${part}/`);
      break;
    }
  }
  return [...built].toSorted();
}

// ── What leaves is read first ───────────────────────────────────────────

/**
 * Which of `oids` look like they hold a key. Streams `git cat-file --batch`
 * (a blob can be as big as a file can sync: no blob is ever held in memory,
 * and the daemon's loop gets a turn between reads). Text or not doesn't
 * matter: keys are ASCII, so a binary is read the same way. Any failure
 * throws: nothing leaves unread.
 * @param {string[]} oids
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} at
 * @returns {Promise<Set<string>>}
 */
export async function objectsWithKeys(oids, at) {
  /** @type {Set<string>} */
  const found = new Set();
  if (oids.length === 0) return found;
  const failed = () => new SyncError("Couldn't check the project's files before syncing.");
  const child = spawn("git", ["cat-file", "--batch"], {
    cwd: at.cwd,
    env: at.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
  child.stdin.on("error", () => {});
  child.stdin.end(`${oids.join("\n")}\n`);
  let header = Buffer.alloc(0);
  /** @type {string | null} */
  let blob = null;
  let left = 0;
  let newline = 0;
  let carry = "";
  const values = kept.getStore() ?? [];
  const overlap = values.reduce((most, value) => Math.max(most, value.length), SCAN_OVERLAP);
  const hasKey = (/** @type {string} */ text) =>
    SECRET_PATTERN.test(text) || values.some((value) => text.includes(value));
  for await (const chunk of child.stdout) {
    let offset = 0;
    while (offset < chunk.length) {
      if (left > 0) {
        const take = Math.min(left, chunk.length - offset);
        const text = chunk.toString("latin1", offset, offset + take);
        if (blob !== null && !found.has(blob) && hasKey(carry + text)) {
          found.add(blob);
        }
        carry = (carry + text).slice(-overlap);
        left -= take;
        offset += take;
        if (left === 0) newline = 1;
        continue;
      }
      if (newline > 0) {
        offset += 1;
        newline = 0;
        continue;
      }
      const end = chunk.indexOf(10, offset);
      if (end < 0) {
        header = Buffer.concat([header, chunk.subarray(offset)]);
        break;
      }
      const line = Buffer.concat([header, chunk.subarray(offset, end)]).toString("latin1");
      header = Buffer.alloc(0);
      offset = end + 1;
      const [id, kind, size] = line.split(" ");
      if (!id || !kind || kind === "missing") throw failed();
      blob = kind === "blob" ? id : null;
      left = Number(size);
      carry = "";
      if (left === 0) newline = 1;
    }
  }
  if ((await closed) !== 0 || left > 0) throw failed();
  return found;
}

/**
 * Read what `git add -A` just staged; a file with a key goes back out of the
 * index, so it stays out of this version and the rest goes. Reads the staged
 * objects, not the files: what's read is exactly what would leave.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} at
 * @returns {Promise<string[]>} the files held back
 */
export async function holdFilesWithKeys(at) {
  const raw = await gitOk(
    ["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--diff-filter=d"],
    at,
    "Couldn't check the project's files before syncing",
  );
  const fields = raw.split("\0");
  /** @type {Map<string, string[]>} */
  const byObject = new Map();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, mode, , oid] = /** @type {string} */ (fields[index]).split(" ");
    const file = /** @type {string} */ (fields[index + 1]);
    if (!oid || mode === "160000") continue;
    byObject.set(oid, [...(byObject.get(oid) ?? []), file]);
  }
  const flagged = await objectsWithKeys([...byObject.keys()], at);
  const held = [...flagged].flatMap((oid) => byObject.get(oid) ?? []).toSorted();
  if (held.length > 0) {
    await gitOk(
      ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
      { ...at, input: `${held.join("\0")}\0` },
      "Couldn't check the project's files before syncing",
    );
  }
  return held;
}

export const scanFile = (/** @type {string} */ gitDir, /** @type {string | null} */ remote) =>
  path.join(
    gitDir,
    remote ? `uno-held-${remote.replace(/[^A-Za-z0-9._-]/g, "_")}.json` : "uno-held.json",
  );

/**
 * The files with a key among the objects `revisions` name, by name or by
 * what's inside.
 * @param {string[]} revisions arguments of `git rev-list --objects`
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} at
 * @returns {Promise<string[]>}
 */
export async function keysIn(revisions, at) {
  const listed = await gitOk(
    ["-c", "core.quotePath=false", "rev-list", "--objects", ...revisions],
    at,
    "Couldn't check the project before syncing",
  );
  /** @type {Set<string>} */
  const held = new Set();
  /** @type {Map<string, string>} */
  const byObject = new Map();
  for (const line of listed.split("\n")) {
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const file = line.slice(space + 1);
    if (!file) continue;
    if (isKeyFile(file)) held.add(file);
    const oid = line.slice(0, space);
    if (!byObject.has(oid)) byObject.set(oid, file);
  }
  for (const oid of await objectsWithKeys([...byObject.keys()], at)) {
    held.add(/** @type {string} */ (byObject.get(oid)));
  }
  return [...held].toSorted();
}

/**
 * A repository: what would leave with `tip` — every object of the commits
 * that aren't on any remote yet (or, with `remote`, aren't on that one: a
 * GitHub repository hasn't seen what the Uno cloud has), history included (a
 * key taken out in a later commit still leaves with the earlier one). Commits
 * already there aren't read: a clone doesn't start by answering for its whole
 * past.
 * @param {string} tip @param {string} gitDir
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} at
 * @param {string | null} [remote]
 * @returns {Promise<string[]>} the files with a key (by name, or by what's inside)
 */
export async function keysLeavingWith(tip, gitDir, at, remote = null) {
  // A held project is looked at on every sync: its answer stays until the tip moves.
  const seen = await fsp
    .readFile(scanFile(gitDir, remote), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => null);
  const key = scanKey(tip);
  if (seen?.tip === key && Array.isArray(seen.held)) return seen.held;
  const result = await keysIn([tip, "--not", remote ? `--remotes=${remote}` : "--remotes"], at);
  await fsp
    .writeFile(scanFile(gitDir, remote), JSON.stringify({ tip: key, held: result }))
    .catch(() => {});
  return result;
}

export const fileList = (/** @type {string[]} */ files) =>
  `${files.slice(0, 3).join(", ")}${files.length > 3 ? ", …" : ""}`;

/** Calm, and never the value. */
export function heldMessage(/** @type {string[]} */ files) {
  return files.length === 1
    ? `${files[0]} is waiting on this computer: it looks like there's a key in it. Move the key to this project's Keys and the file syncs.`
    : `${files.length} files are waiting on this computer (${fileList(files)}): it looks like there are keys in them. Move the keys to this project's Keys and the files sync.`;
}

/** A repository can't send a file on its own: everything new waits with it. */
export function heldInHistoryMessage(/** @type {string[]} */ files) {
  return `New versions of this project are waiting on this computer: it looks like there's a key in ${fileList(files)}. Ask the agent to take it out of the project's history; the key itself goes to this project's Keys.`;
}

/** Why a repository wasn't published. Never the value. */
export function heldFromPublishMessage(/** @type {string[]} */ files) {
  return `Nothing was published: it looks like there's a key in ${fileList(files)}, in the project or in its history. Move the key to this project's Keys and ask the agent to take it out of the history.`;
}

/** `git ls-tree` entry of one path at a commit, or null when it isn't there. */
export async function entryAt(
  /** @type {string} */ commit,
  /** @type {string} */ file,
  /** @type {any} */ at,
) {
  const out = (await git(["ls-tree", "-z", commit, "--", file], at)).stdout;
  const match = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(out);
  if (!match || match[2] === "tree") return null;
  return { mode: /** @type {string} */ (match[1]), oid: /** @type {string} */ (match[3]) };
}

/**
 * A tree: `base` with the given paths set to (or removed from) these entries,
 * built in a scratch index — the person's index and files are not touched.
 * @param {string} base a tree or commit
 * @param {Map<string, { mode: string, oid: string } | null>} changes
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} at
 * @param {string} gitDir
 */
export async function treeWith(base, changes, at, gitDir) {
  const index = path.join(gitDir, "uno", `index-${process.pid}-${Date.now()}`);
  await fsp.mkdir(path.dirname(index), { recursive: true });
  const scratch = { ...at, env: { ...at.env, GIT_INDEX_FILE: index } };
  try {
    await gitOk(["read-tree", base], scratch, "Couldn't prepare the merge");
    const input = [...changes]
      .map(([file, entry]) =>
        entry ? `${entry.mode} ${entry.oid}\t${file}` : `0 ${"0".repeat(40)}\t${file}`,
      )
      .join("\n");
    if (input) {
      await gitOk(
        ["update-index", "--index-info"],
        { ...scratch, input: `${input}\n` },
        "Couldn't prepare the merge",
      );
    }
    return (await gitOk(["write-tree"], scratch, "Couldn't prepare the merge")).trim();
  } finally {
    await fsp.rm(index, { force: true });
  }
}

export const conflictFile = (/** @type {string} */ gitDir) =>
  path.join(gitDir, "uno-conflict.json");

/** @returns {Promise<ConflictRecord | null>} */
export async function readConflict(/** @type {string} */ gitDir) {
  try {
    const raw = JSON.parse(await fsp.readFile(conflictFile(gitDir), "utf8"));
    return Array.isArray(raw?.files) && typeof raw.mine === "string" ? raw : null;
  } catch {
    return null;
  }
}

/** @param {string} gitDir @param {ConflictRecord | null} record */
export async function writeConflict(gitDir, record) {
  if (!record) {
    await fsp.rm(conflictFile(gitDir), { force: true });
    return;
  }
  await fsp.writeFile(conflictFile(gitDir), `${JSON.stringify(record, null, 2)}\n`);
}
