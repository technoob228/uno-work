/**
 * Uno Work's own copies of Claude Code and Codex, one folder per version,
 * beside whatever the person installed (npm, sudo npm, the native installer,
 * Homebrew) — that install is never written to.
 *
 *   ~/.local/share/uno-work/agent-cli/<claude|codex>/
 *     state.json          which version is active, the previous one, bad builds
 *     lock                one updater at a time (agentCliLock.ts)
 *     versions/<version>/ the unpacked npm package
 *     tmp-<random>/       a download in progress
 *
 * The folder is the user's, not one daemon's: `apps/server` and
 * `apps/server2` run side by side on one computer and share it.
 *
 * {@link resolveAgentCli} is what every launch goes through (turns, status
 * checks, sign-in, text generation). It answers our copy only when Settings
 * has the default binary and our copy is newer than the person's own; a
 * custom path is always run as is. Only the executable changes — HOME,
 * sign-in and settings are the ones the CLI had before.
 *
 * The switch ({@link setOwnAgentClisEnabled}) is the way out of a version
 * that turned out bad: off, everything started from then on is the person's
 * own CLI. The copies stay on disk for when it is on again.
 *
 * Updating is agentCliUpdater.ts.
 *
 * @module agentCli/agentCliStore
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import { compareCliVersions, extractNumericCliVersion } from "@t3tools/contracts";

export type AgentCliKind = "claude" | "codex";
export const AGENT_CLI_KINDS: ReadonlyArray<AgentCliKind> = ["claude", "codex"];

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/u;
const VERSION_TIMEOUT_MS = 10_000;
/** A version-manager shim stays the same file when the CLI behind it changes. */
const INSTALLED_VERSION_TTL_MS = 10 * 60_000;
/** A CLI that didn't answer `--version` is asked again after this. */
const INSTALLED_FAILURE_TTL_MS = 30_000;
/** `npm install -g` takes the old CLI away before the new one is there. */
const INSTALLED_GONE_GRACE_MS = 15 * 60_000;

/**
 * Not on Windows: there the CLIs are started through a shell, where a path
 * with a space ("C:\Users\First Last\…") breaks, and nobody has checked it.
 */
export function agentCliSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "linux" || platform === "darwin";
}

/** Relative to the home folder; the sandbox binds it read-only (sandbox/harnessSandbox.ts). */
export const AGENT_CLI_HOME_RELATIVE = ".local/share/uno-work/agent-cli";

export function agentCliRoot(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string {
  const dataHome = env.XDG_DATA_HOME?.trim();
  // The XDG rule: a relative path there is no path.
  return dataHome && nodePath.isAbsolute(dataHome)
    ? nodePath.join(dataHome, "uno-work", "agent-cli")
    : nodePath.join(home, AGENT_CLI_HOME_RELATIVE);
}

export function agentCliDir(kind: AgentCliKind, root: string = agentCliRoot()): string {
  return nodePath.join(root, kind);
}

export function agentCliVersionDir(dir: string, version: string): string {
  return nodePath.join(dir, "versions", version);
}

/** The executable inside an unpacked package; null when it isn't there. */
export function findPackageExecutable(kind: AgentCliKind, packageDir: string): string | null {
  const candidates =
    kind === "claude"
      ? [nodePath.join(packageDir, "claude")]
      : listDir(nodePath.join(packageDir, "vendor")).map((target) =>
          nodePath.join(packageDir, "vendor", target, "bin", "codex"),
        );
  return candidates.find(isExecutableFile) ?? null;
}

export function listDir(dir: string): ReadonlyArray<string> {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * state.json
 * ------------------------------------------------------------------ */

export interface AgentCliVersionRecord {
  readonly version: string;
  /** Size of the executable that passed the probe: a cut-off file is not run. */
  readonly size: number;
}

export interface AgentCliPause {
  /** Epoch ms: no look before this. */
  readonly until: number;
  readonly failures: number;
  /** Epoch ms of the first failure in a row. */
  readonly since: number;
  readonly reason: string;
}

export interface AgentCliState {
  readonly active?: AgentCliVersionRecord;
  readonly previous?: AgentCliVersionRecord;
  /** Builds that failed the probe: never installed again. Version → why. */
  readonly bad?: Readonly<Record<string, string>>;
  /**
   * Probes of one version that ended without a verdict (a timeout, no
   * memory). `until`: after several, epoch ms before which it isn't tried.
   */
  readonly unclear?: {
    readonly version: string;
    readonly count: number;
    readonly until?: number;
  };
  /** Epoch ms since when the person has no CLI of their own (see agentCliUpdater.ts). */
  readonly goneSince?: number;
  /** The network, the disk or the registry failed: wait, then look again. */
  readonly pause?: AgentCliPause;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseVersionRecord(value: unknown): AgentCliVersionRecord | undefined {
  if (!isRecord(value) || typeof value.version !== "string" || typeof value.size !== "number") {
    return undefined;
  }
  return RELEASE_VERSION.test(value.version)
    ? { version: value.version, size: value.size }
    : undefined;
}

/** Anything unreadable is simply not there: the worst case is one more download. */
export function readAgentCliState(dir: string): AgentCliState {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(nodePath.join(dir, "state.json"), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(raw)) return {};
  const active = parseVersionRecord(raw.active);
  const previous = parseVersionRecord(raw.previous);
  const bad = isRecord(raw.bad)
    ? Object.fromEntries(
        Object.entries(raw.bad).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};
  const unclear =
    isRecord(raw.unclear) &&
    typeof raw.unclear.version === "string" &&
    typeof raw.unclear.count === "number"
      ? {
          version: raw.unclear.version,
          count: raw.unclear.count,
          ...(typeof raw.unclear.until === "number" ? { until: raw.unclear.until } : {}),
        }
      : undefined;
  const pause =
    isRecord(raw.pause) &&
    typeof raw.pause.until === "number" &&
    typeof raw.pause.failures === "number" &&
    typeof raw.pause.since === "number"
      ? {
          until: raw.pause.until,
          failures: raw.pause.failures,
          since: raw.pause.since,
          reason: String(raw.pause.reason ?? ""),
        }
      : undefined;
  return {
    ...(active ? { active } : {}),
    ...(previous ? { previous } : {}),
    ...(Object.keys(bad).length > 0 ? { bad } : {}),
    ...(unclear ? { unclear } : {}),
    ...(typeof raw.goneSince === "number" ? { goneSince: raw.goneSince } : {}),
    ...(pause ? { pause } : {}),
  };
}

const KEEP_BAD_VERSIONS = 10;

export function rememberBad(
  bad: AgentCliState["bad"],
  version: string,
  reason: string,
): Readonly<Record<string, string>> {
  const newest = Object.entries({ ...bad, [version]: reason })
    .toSorted(([a], [b]) => compareCliVersions(b, a))
    .slice(0, KEEP_BAD_VERSIONS);
  return Object.fromEntries(newest);
}

/** One rename, so a reader sees the old state or the new one; nothing is written when nothing changed. */
export function writeAgentCliState(dir: string, next: AgentCliState): void {
  if (JSON.stringify(readAgentCliState(dir)) === JSON.stringify(next)) return;
  fs.mkdirSync(dir, { recursive: true });
  const temp = nodePath.join(dir, `state.json.${randomUUID()}`);
  try {
    fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, nodePath.join(dir, "state.json"));
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/* ------------------------------------------------------------------ *
 * Our copy
 * ------------------------------------------------------------------ */

export interface AgentCliBinary {
  readonly version: string;
  readonly path: string;
}

/** A version on disk, whole and not known to be bad. */
export function usableOwnVersion(
  kind: AgentCliKind,
  dir: string,
  record: AgentCliVersionRecord | undefined,
  bad: AgentCliState["bad"],
): AgentCliBinary | null {
  if (!record || bad?.[record.version] !== undefined) return null;
  const path = findPackageExecutable(kind, agentCliVersionDir(dir, record.version));
  if (path === null || fs.statSync(path, { throwIfNoEntry: false })?.size !== record.size) {
    return null;
  }
  return { version: record.version, path };
}

/** The version launches use now: the active one, or the previous one when it is damaged. */
export function activeOwnCli(
  kind: AgentCliKind,
  dir: string = agentCliDir(kind),
  state: AgentCliState = readAgentCliState(dir),
): AgentCliBinary | null {
  return (
    usableOwnVersion(kind, dir, state.active, state.bad) ??
    usableOwnVersion(kind, dir, state.previous, state.bad)
  );
}

/* ------------------------------------------------------------------ *
 * The person's own install
 * ------------------------------------------------------------------ */

export function askCliVersion(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = VERSION_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      executable,
      ["--version"],
      { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve(error ? null : extractNumericCliVersion(String(stdout))),
    );
  });
}

function findOnPath(command: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? "").split(nodePath.delimiter)) {
    if (dir && isExecutableFile(nodePath.join(dir, command))) return nodePath.join(dir, command);
  }
  return null;
}

/** Path, inode, size and times of the real file: a new install changes it. */
function fileStamp(path: string): string | null {
  try {
    const real = fs.realpathSync(path);
    const info = fs.statSync(real);
    return [real, info.ino, info.size, info.mtimeMs, info.ctimeMs].join("|");
  } catch {
    return null;
  }
}

const installedVersions = new Map<
  string,
  { readonly version: Promise<string | null>; until: number }
>();
const installedLastSeen = new Map<AgentCliKind, number>();

export function resetInstalledCliCacheForTest(): void {
  installedVersions.clear();
  installedLastSeen.clear();
}

/** What the person has on PATH. `version` is null when it doesn't run (or is being replaced). */
export async function installedAgentCli(
  kind: AgentCliKind,
  env: NodeJS.ProcessEnv,
  now: number = Date.now(),
): Promise<{ readonly path: string; readonly version: string | null } | null> {
  const path = findOnPath(kind, env);
  const stamp = path === null ? null : fileStamp(path);
  if (path === null || stamp === null) return null;
  installedLastSeen.set(kind, now);
  let cached = installedVersions.get(stamp);
  if (!cached || cached.until <= now) {
    const entry = { version: askCliVersion(path, env), until: now + INSTALLED_VERSION_TTL_MS };
    void entry.version.then((version) => {
      if (version === null) entry.until = Date.now() + INSTALLED_FAILURE_TTL_MS;
    });
    installedVersions.set(stamp, entry);
    cached = entry;
  }
  return { path, version: await cached.version };
}

/* ------------------------------------------------------------------ *
 * Which one runs
 * ------------------------------------------------------------------ */

let ownClisEnabled = true;

/**
 * Settings → About → "Keep Claude and Codex up to date", told by
 * serverSettings.ts whenever it reads or changes the settings: before the
 * first launch, and in time for the next one after the person flips it.
 */
export function setOwnAgentClisEnabled(enabled: boolean): void {
  ownClisEnabled = enabled;
}

export function ownAgentClisEnabled(): boolean {
  return ownClisEnabled;
}

/** Settings → AI left at its default ("claude" / "codex"), not a path the person chose. */
export function isDefaultAgentCli(kind: AgentCliKind, binaryPath: string | undefined): boolean {
  const configured = binaryPath?.trim() ?? "";
  return configured === "" || configured === kind;
}

/**
 * The executable to start for this binary setting, right now. Never fails:
 * with any doubt it answers the setting itself, which is what ran before.
 * Costs a few file reads; `--version` of the person's CLI runs only when
 * that file changed (or every 10 minutes).
 */
export async function resolveAgentCli(
  kind: AgentCliKind,
  binaryPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  options: { readonly root?: string; readonly now?: number } = {},
): Promise<string> {
  const configured = binaryPath?.trim() ? binaryPath : kind;
  if (!agentCliSupported() || !isDefaultAgentCli(kind, binaryPath)) return configured;
  try {
    const dir = agentCliDir(kind, options.root);
    const state = readAgentCliState(dir);
    const own = activeOwnCli(kind, dir, state);
    if (own === null) return configured;
    const now = options.now ?? Date.now();
    if (!ownClisEnabled) {
      // Theirs, whatever it is; ours only where there is nothing else to run.
      return findOnPath(kind, env) === null ? own.path : configured;
    }
    const installed = await installedAgentCli(kind, env, now);
    if (installed === null) {
      // Gone a moment ago: an npm update is replacing it. Gone for good: the
      // person removed the CLI, and our copy doesn't bring it back.
      const seen = installedLastSeen.get(kind);
      return seen !== undefined && now - seen < INSTALLED_GONE_GRACE_MS ? own.path : configured;
    }
    if (
      installed.version === null ||
      state.bad?.[installed.version] !== undefined ||
      compareCliVersions(own.version, installed.version) > 0
    ) {
      return own.path;
    }
    return configured;
  } catch {
    return configured;
  }
}

/* ------------------------------------------------------------------ *
 * The "Update" hint
 * ------------------------------------------------------------------ */

/** Failing for this long, this many times: the updater isn't going to manage by itself. */
const GIVES_UP_AFTER_MS = 24 * 60 * 60_000;
const GIVES_UP_AFTER_FAILURES = 4;

/**
 * Uno Work keeps this CLI current without anybody: no "Update" light, no
 * "too old" line. False for a custom path, on Windows, with the switch off,
 * and when it has been failing for a day — then the button is the way out.
 */
export function agentCliUpdatesItself(input: {
  readonly kind: AgentCliKind;
  readonly binaryPath: string | undefined;
  readonly enabled: boolean;
  readonly platform?: NodeJS.Platform;
  readonly root?: string;
  readonly now?: number;
}): boolean {
  if (!input.enabled || !agentCliSupported(input.platform)) return false;
  if (!isDefaultAgentCli(input.kind, input.binaryPath)) return false;
  const { pause } = readAgentCliState(agentCliDir(input.kind, input.root));
  return !(
    pause &&
    pause.failures >= GIVES_UP_AFTER_FAILURES &&
    (input.now ?? Date.now()) - pause.since > GIVES_UP_AFTER_MS
  );
}
