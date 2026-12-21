/**
 * Brings Uno Work's own copy of Claude Code / Codex (agentCliStore.ts) to
 * npm's `latest`. One call is one look:
 *
 *   npm's `latest` → newer than what chats run now? → the package for this
 *   computer into a temp folder → sha512 against the registry → the probe
 *   (agentCliProbe.ts) → one rename into `versions/` → one rename of
 *   state.json, and new chats run it.
 *
 * Until that last rename nothing a chat uses has changed: there is no moment
 * without a CLI, a turn already running keeps the file it started from, and a
 * daemon killed at any step leaves only a temp folder for the next look to
 * sweep. "Rolling back" a build that fails its probe is not switching to it.
 *
 * What a failure means:
 *   - the probe said no      → that version is never installed again;
 *   - the probe couldn't say → tried again later; after three times, once a day;
 *   - network, registry, disk, checksum → nothing about the version: a pause
 *     (10 minutes, doubling to 6 hours), then another look.
 *
 * When the person removed their own CLI and a day has passed, the copies go too.
 *
 * The packages are the native builds npm itself installs for this platform;
 * none of their scripts run.
 *
 * @module agentCli/agentCliUpdater
 */
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { compareCliVersions } from "@t3tools/contracts";

import { errorText, isComputerFault, isCrashSignal } from "./agentCliFaults.ts";
import { acquireAgentCliLock, type AgentCliLock } from "./agentCliLock.ts";
import type { AgentCliProbe } from "./agentCliProbe.ts";
import {
  activeOwnCli,
  agentCliDir,
  type AgentCliKind,
  type AgentCliState,
  type AgentCliVersionRecord,
  agentCliVersionDir,
  findPackageExecutable,
  installedAgentCli,
  listDir,
  readAgentCliState,
  rememberBad,
  writeAgentCliState,
} from "./agentCliStore.ts";

export const NPM_PACKAGE: Readonly<Record<AgentCliKind, string>> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
};
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
/** Another npm registry (a mirror, a test): https, or this computer itself. */
export const REGISTRY_ENV = "UNO_WORK_NPM_REGISTRY";

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/u;
const METADATA_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 20 * 60_000;
const UNPACK_TIMEOUT_MS = 5 * 60_000;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
/** Left free after the archive and the unpacked package are both on disk. */
const DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
const PAUSE_MIN_MS = 10 * 60_000;
const PAUSE_MAX_MS = 6 * 60 * 60_000;
const UNCLEAR_PROBES_IN_A_ROW = 3;
const UNCLEAR_AGAIN_MS = 24 * 60 * 60_000;
/** The person's CLI is missing for this long: removed, not being replaced or off PATH for a moment. */
const GONE_FOR_GOOD_MS = 24 * 60 * 60_000;

export interface AgentCliUpdaterDeps {
  readonly root?: string;
  /** Where the person's CLI is looked up (PATH), and the proxy variables for the probe. */
  readonly env: NodeJS.ProcessEnv;
  /** Follows the connection's network exit; rejects rather than go around it. */
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly probe: AgentCliProbe;
  readonly registry?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly musl?: boolean;
  readonly now?: () => number;
  readonly freeBytes?: (dir: string) => Promise<number>;
  readonly versionInUse?: (dir: string) => Promise<boolean>;
}

export type AgentCliUpdateResult =
  | { readonly outcome: "not-installed" | "busy" | "paused" }
  | { readonly outcome: "current"; readonly version: string }
  | { readonly outcome: "updated"; readonly version: string; readonly from: string }
  | { readonly outcome: "rejected"; readonly version: string; readonly reason: string }
  | { readonly outcome: "failed"; readonly reason: string };

/** The npm package (and its version) with the native build for this computer. */
export function platformPackage(
  kind: AgentCliKind,
  version: string,
  input: { readonly platform: NodeJS.Platform; readonly arch: string; readonly musl: boolean },
): { readonly name: string; readonly version: string } | null {
  const { platform, arch } = input;
  if (platform !== "linux" && platform !== "darwin") return null;
  if (arch !== "x64" && arch !== "arm64") return null;
  if (kind === "codex")
    return { name: NPM_PACKAGE.codex, version: `${version}-${platform}-${arch}` };
  const libc = platform === "linux" && input.musl ? "-musl" : "";
  return { name: `${NPM_PACKAGE.claude}-${platform}-${arch}${libc}`, version };
}

export function npmRegistry(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env[REGISTRY_ENV]?.trim().replace(/\/+$/u, "");
  return configured && isAllowedSource(configured) ? configured : DEFAULT_REGISTRY;
}

function isAllowedSource(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === "https:" ||
      (protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname))
    );
  } catch {
    return false;
  }
}

export function pauseAfter(failures: number): number {
  return Math.min(PAUSE_MIN_MS * 2 ** Math.max(0, failures - 1), PAUSE_MAX_MS);
}

/** musl instead of glibc (Alpine): Claude Code has a build of its own for it. */
function detectMusl(): boolean {
  if (process.platform !== "linux") return false;
  const report = process.report?.getReport() as
    | { readonly header?: { readonly glibcVersionRuntime?: string } }
    | undefined;
  return report?.header !== undefined && !report.header.glibcVersionRuntime;
}

/**
 * An x64 Uno Work on Apple Silicon runs under Rosetta and is told "x64"; the
 * computer is arm64, and so are its CLIs. An Intel Mac has no such setting.
 */
export function machineArch(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  translated: () => string = () =>
    execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
      encoding: "utf8",
      timeout: 5_000,
    }),
): string {
  if (platform !== "darwin" || arch !== "x64") return arch;
  try {
    return translated().trim() === "1" ? "arm64" : arch;
  } catch {
    return arch;
  }
}

async function defaultFreeBytes(dir: string): Promise<number> {
  const info = await fs.promises.statfs(dir);
  return info.bavail * info.bsize;
}

/**
 * Somebody still runs a file from `dir`. Claude Code starts its own
 * executable again for helpers, so a folder in use must stay. When the
 * question can't be answered the answer is yes.
 */
export async function defaultVersionInUse(dir: string): Promise<boolean> {
  const inside = `${fs.realpathSync(dir)}${nodePath.sep}`;
  if (process.platform === "linux") return runsFrom(inside);
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-axww", "-o", "comm="],
      { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => resolve(error !== null || String(stdout).includes(inside)),
    );
  });
}

/**
 * Linux: does a process run from `inside`? One that won't say (access denied)
 * counts as yes, unless its command line shows another program: every login
 * has a few of those for good (`systemd --user`, sshd), and nothing would ever
 * be removed. Another user's process counts only when it names our folder.
 */
export function runsFrom(
  inside: string,
  proc = "/proc",
  uid: number | undefined = process.getuid?.(),
): boolean {
  const pids = listDir(proc).filter((name) => /^\d+$/u.test(name));
  if (pids.length === 0) return true;
  return pids.some((pid) => {
    const of = nodePath.join(proc, pid);
    try {
      return fs.readlinkSync(nodePath.join(of, "exe")).startsWith(inside);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ESRCH") return false; // ended, or the kernel's own
    }
    const ours = fs.statSync(of, { throwIfNoEntry: false })?.uid === uid;
    try {
      const command = fs.readFileSync(nodePath.join(of, "cmdline"), "utf8");
      // The CLIs may rewrite theirs to a bare "claude".
      return (
        command.includes(inside) || (ours && (command === "" || /claude|codex/iu.test(command)))
      );
    } catch {
      return ours;
    }
  });
}

class LockLost extends Error {}

export async function updateAgentCli(
  kind: AgentCliKind,
  deps: AgentCliUpdaterDeps,
): Promise<AgentCliUpdateResult> {
  const now = deps.now ?? Date.now;
  const dir = agentCliDir(kind, deps.root);
  // Nothing to keep current when the person doesn't have this CLI — or has
  // one that doesn't start: that is theirs to see and repair.
  const installed = await installedAgentCli(kind, deps.env, now());
  if (installed === null) {
    await dropCopiesWhenGone(kind, dir, now(), deps.versionInUse ?? defaultVersionInUse);
    return { outcome: "not-installed" };
  }
  if (installed.version === null && activeOwnCli(kind, dir) === null) {
    return { outcome: "not-installed" };
  }
  const { pause } = readAgentCliState(dir);
  // A pause that ends further away than any pause lasts: the clock was wrong.
  if (pause && now() < pause.until && pause.until - now() <= PAUSE_MAX_MS) {
    return { outcome: "paused" };
  }

  const lock = acquireAgentCliLock(dir);
  if (lock === null) return { outcome: "busy" };
  try {
    return await lookOnce(kind, dir, installed.version, lock, deps);
  } catch (error) {
    if (error instanceof LockLost) return { outcome: "busy" };
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    if (lock.held()) {
      // With a full disk this can't be written either; the next look simply comes sooner.
      const state = readAgentCliState(dir);
      const failures = (state.pause?.failures ?? 0) + 1;
      writeAgentCliState(dir, {
        ...state,
        pause: {
          until: now() + pauseAfter(failures),
          failures,
          since: state.pause?.since ?? now(),
          reason,
        },
      });
    }
    return { outcome: "failed", reason };
  } finally {
    lock.release();
  }
}

async function lookOnce(
  kind: AgentCliKind,
  dir: string,
  installedVersion: string | null,
  lock: AgentCliLock,
  deps: AgentCliUpdaterDeps,
): Promise<AgentCliUpdateResult> {
  const commit = (edit: (state: AgentCliState) => AgentCliState) => {
    if (!lock.held()) throw new LockLost();
    writeAgentCliState(dir, edit(readAgentCliState(dir)));
  };

  sweepLeftovers(dir);
  commit(({ goneSince: _goneSince, ...state }) => state);
  await dropDamagedActive(kind, dir, deps.env, commit);

  const registry = deps.registry ?? npmRegistry();
  const target = await latestVersion(kind, registry, deps.fetch);

  const before = readAgentCliState(dir);
  const own = activeOwnCli(kind, dir, before);
  const running = [installedVersion, own?.version]
    .filter((version): version is string => typeof version === "string")
    .toSorted(compareCliVersions)
    .at(-1);
  if (running === undefined) return { outcome: "not-installed" };
  if (before.bad?.[target] !== undefined || compareCliVersions(target, running) <= 0) {
    commit(({ pause: _pause, ...state }) => state);
    await sweepVersions(dir, readAgentCliState(dir), deps.versionInUse ?? defaultVersionInUse);
    return { outcome: "current", version: running };
  }
  const now = deps.now ?? Date.now;
  const retryAt = before.unclear?.version === target ? (before.unclear.until ?? 0) : 0;
  if (retryAt > now() && retryAt - now() <= UNCLEAR_AGAIN_MS) {
    commit(({ pause: _pause, ...state }) => state);
    return { outcome: "current", version: running };
  }

  const work = fs.mkdtempSync(nodePath.join(dir, "tmp-"));
  try {
    const unpacked = await downloadPackage(kind, target, work, registry, deps);
    const executable = findPackageExecutable(kind, unpacked);
    const verdict =
      executable === null
        ? ({ kind: "bad", reason: "the package has no executable" } as const)
        : await deps.probe({ kind, executable, version: target, env: deps.env });
    if (verdict.kind !== "ok" || executable === null) {
      const reason = verdict.kind === "ok" ? "" : verdict.reason;
      const tries = before.unclear?.version === target ? before.unclear.count + 1 : 1;
      if (verdict.kind === "unclear") {
        const noAnswer = `the check of ${target} gave no answer: ${reason}`;
        if (tries < UNCLEAR_PROBES_IN_A_ROW) {
          commit((state) => ({ ...state, unclear: { version: target, count: tries } }));
          throw new Error(noAnswer);
        }
        // Never held against the version, but not downloaded every few hours
        // either. A newer release is not held back.
        commit(({ pause: _pause, ...state }) => ({
          ...state,
          unclear: { version: target, count: tries, until: now() + UNCLEAR_AGAIN_MS },
        }));
        return { outcome: "failed", reason: noAnswer };
      }
      commit(({ unclear: _unclear, pause: _pause, ...state }) => ({
        ...state,
        bad: rememberBad(state.bad, target, reason),
      }));
      return { outcome: "rejected", version: target, reason };
    }

    // On disk for good before anything points at it.
    const file = await fs.promises.open(executable, "r");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    const record: AgentCliVersionRecord = { version: target, size: fs.statSync(executable).size };
    if (!lock.held()) throw new LockLost();
    const home = agentCliVersionDir(dir, target);
    fs.mkdirSync(nodePath.dirname(home), { recursive: true });
    // Left by a daemon that was killed right here: nothing points at it.
    fs.rmSync(home, { recursive: true, force: true });
    fs.renameSync(unpacked, home);
    commit(({ unclear: _unclear, pause: _pause, previous: _previous, ...state }) => {
      const previous = state.active ?? before.previous;
      return { ...state, active: record, ...(previous ? { previous } : {}) };
    });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  await sweepVersions(dir, readAgentCliState(dir), deps.versionInUse ?? defaultVersionInUse);
  return { outcome: "updated", version: target, from: running };
}

/** The person removed their CLI: a day later our copies of it go too, except one still running. */
async function dropCopiesWhenGone(
  kind: AgentCliKind,
  dir: string,
  now: number,
  inUse: (dir: string) => Promise<boolean>,
): Promise<void> {
  const versions = nodePath.join(dir, "versions");
  if (listDir(versions).length === 0) return;
  const lock = acquireAgentCliLock(dir);
  if (lock === null) return;
  try {
    const { active: _active, previous: _previous, ...state } = readAgentCliState(dir);
    const since = state.goneSince !== undefined && state.goneSince <= now ? state.goneSince : now;
    if (now - since < GONE_FOR_GOOD_MS) {
      writeAgentCliState(dir, { ...readAgentCliState(dir), goneSince: since });
      return;
    }
    const bad = state.bad ? { bad: state.bad } : {};
    writeAgentCliState(dir, { ...bad, goneSince: since });
    sweepLeftovers(dir);
    await sweepVersions(dir, {}, inUse);
    if (listDir(versions).length === 0) writeAgentCliState(dir, bad);
  } catch {
    // Next look.
  } finally {
    lock.release();
  }
}

/** An active copy that no longer starts goes, so that it can come again whole. */
async function dropDamagedActive(
  kind: AgentCliKind,
  dir: string,
  env: NodeJS.ProcessEnv,
  commit: (edit: (state: AgentCliState) => AgentCliState) => void,
): Promise<void> {
  const state = readAgentCliState(dir);
  if (!state.active) return;
  const executable = findPackageExecutable(kind, agentCliVersionDir(dir, state.active.version));
  const whole = executable !== null && fs.statSync(executable).size === state.active.size;
  // Twice: one stumble is not damage.
  if (whole && ((await starts(executable, env)) || (await starts(executable, env)))) return;
  commit(({ active: _active, previous, ...rest }) => ({
    ...rest,
    ...(previous ? { active: previous } : {}),
  }));
}

/** False only when the file itself fails; a computer too busy to answer in time says nothing. */
function starts(executable: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(executable, ["--version"], { env, timeout: 20_000 }, (error) => {
      resolve(
        error === null ||
          error.killed === true ||
          (typeof error.signal === "string" && !isCrashSignal(error.signal)) ||
          isComputerFault(errorText(error)),
      );
    });
  });
}

/* ------------------------------------------------------------------ *
 * npm
 * ------------------------------------------------------------------ */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function registryJson(
  url: string,
  fetch: AgentCliUpdaterDeps["fetch"],
): Promise<Record<string, unknown>> {
  const response = await fetch(url, { signal: AbortSignal.timeout(METADATA_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${url}`);
  const text = await response.text();
  if (text.length > MAX_METADATA_BYTES) throw new Error(`npm's answer is too long for ${url}`);
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`npm's answer is not an object for ${url}`);
  return parsed;
}

const packageUrl = (registry: string, name: string, version: string) =>
  `${registry}/${name.replace("/", "%2F")}/${version}`;

async function latestVersion(
  kind: AgentCliKind,
  registry: string,
  fetch: AgentCliUpdaterDeps["fetch"],
): Promise<string> {
  const { version } = await registryJson(packageUrl(registry, NPM_PACKAGE[kind], "latest"), fetch);
  if (typeof version !== "string" || !RELEASE_VERSION.test(version)) {
    throw new Error(`npm's latest ${NPM_PACKAGE[kind]} is not a release: ${String(version)}`);
  }
  return version;
}

async function downloadPackage(
  kind: AgentCliKind,
  version: string,
  work: string,
  registry: string,
  deps: AgentCliUpdaterDeps,
): Promise<string> {
  const wanted = platformPackage(kind, version, {
    platform: deps.platform ?? process.platform,
    arch: deps.arch ?? machineArch(),
    musl: deps.musl ?? detectMusl(),
  });
  if (wanted === null) throw new Error("no build for this computer");
  const { dist } = await registryJson(
    packageUrl(registry, wanted.name, wanted.version),
    deps.fetch,
  );
  const { tarball, integrity, unpackedSize } = isRecord(dist) ? dist : {};
  if (typeof tarball !== "string" || !isAllowedSource(tarball)) {
    throw new Error(`npm gave no address for ${wanted.name}@${wanted.version}`);
  }
  const sha512 = /(?:^|\s)sha512-([A-Za-z0-9+/=]+)/u.exec(
    typeof integrity === "string" ? integrity : "",
  )?.[1];
  if (!sha512) throw new Error(`npm gave no sha512 for ${wanted.name}@${wanted.version}`);

  const needed = (typeof unpackedSize === "number" ? unpackedSize : 0) * 2 + DISK_RESERVE_BYTES;
  const free = await (deps.freeBytes ?? defaultFreeBytes)(work);
  if (free < needed) {
    const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
    throw new Error(`not enough disk space: ${mb(free)} MB free, ${mb(needed)} MB needed`);
  }

  const archive = nodePath.join(work, "package.tgz");
  const response = await deps.fetch(tarball, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`the download answered ${response.status}`);
  await saveVerified(response.body, archive, sha512);
  const unpacked = nodePath.join(work, "package");
  fs.mkdirSync(unpacked);
  await unpack(archive, unpacked);
  fs.rmSync(archive, { force: true });
  return unpacked;
}

async function saveVerified(
  body: ReadableStream<Uint8Array>,
  file: string,
  sha512: string,
): Promise<void> {
  const hash = createHash("sha512");
  let size = 0;
  await pipeline(
    Readable.fromWeb(body as unknown as NodeReadableStream),
    async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        size += chunk.byteLength;
        if (size > MAX_ARCHIVE_BYTES) throw new Error("the download is larger than expected");
        hash.update(chunk);
        yield chunk;
      }
    },
    fs.createWriteStream(file, { mode: 0o600 }),
  );
  if (hash.digest("base64") !== sha512) throw new Error("the download doesn't match npm's sha512");
}

/** GNU tar and macOS's bsdtar alike; the archive is npm's own, checked above. */
function unpack(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "tar",
      ["-xzf", archive, "-C", into, "--strip-components=1", "--no-same-owner"],
      { timeout: UNPACK_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, _stdout, stderr) =>
        error
          ? reject(new Error(`unpacking failed: ${String(stderr).trim() || error.message}`))
          : resolve(),
    );
  });
}

/* ------------------------------------------------------------------ *
 * Sweeping
 * ------------------------------------------------------------------ */

/** Under the lock, so every temp folder here is a dead daemon's. */
function sweepLeftovers(dir: string): void {
  for (const name of listDir(dir)) {
    if (/^(?:tmp-|state\.json\.|lock\.gone-)/u.test(name)) {
      fs.rmSync(nodePath.join(dir, name), { recursive: true, force: true });
    }
  }
}

async function sweepVersions(
  dir: string,
  state: AgentCliState,
  inUse: (dir: string) => Promise<boolean>,
): Promise<void> {
  const versions = nodePath.join(dir, "versions");
  for (const name of listDir(versions)) {
    if (name === state.active?.version || name === state.previous?.version) continue;
    const old = nodePath.join(versions, name);
    try {
      if (!(await inUse(old))) fs.rmSync(old, { recursive: true, force: true });
    } catch {
      // Next look.
    }
  }
}
