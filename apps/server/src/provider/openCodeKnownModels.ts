/**
 * What OpenCode answered the last time it was asked for its models.
 *
 * The only way to get the list is to start a whole `opencode serve`: some
 * 800 MB and a few seconds of a full processor. It ran at every start of the
 * daemon and every half an hour after it, for each OpenCode-based agent, also
 * where nobody had used one for weeks (one computer: 15 000 starts since
 * August). The list only changes with the program, its settings or sign-ins,
 * all of which are files and variables we can look at for free, or upstream,
 * which a check once a day catches.
 *
 * The file holds model names and a hash, no keys.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

import { ServerProviderModel } from "@t3tools/contracts";
import { Schema } from "effect";

/** Older than this, the list is asked for again even when nothing changed here. */
export const KNOWN_MODELS_MAX_AGE_MS = 24 * 60 * 60_000;

/** Next to the instance's last status, which the registry keeps there too. */
export const knownModelsFile = (cacheDir: string, instanceId: string): string =>
  join(cacheDir, `${instanceId}.known-models.json`);

const KnownModels = Schema.Struct({
  key: Schema.String,
  askedAt: Schema.Number,
  version: Schema.String,
  connectedCount: Schema.Number,
  models: Schema.Array(ServerProviderModel),
});
export type KnownModels = typeof KnownModels.Type;

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(KnownModels));

type Environment = NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>;

/** Stock OpenCode and the older Uno fork keep their files under these names. */
const APP_DIRS = ["opencode", "uno-code"] as const;
const CONFIG_ENTRIES = [
  "config.json",
  "opencode.json",
  "opencode.jsonc",
  "agent",
  "agents",
  "plugin",
  "plugins",
] as const;
/** Variables that sign a provider in or point it elsewhere. Ours change at every start. */
const PROVIDER_VARIABLE = /KEY|TOKEN|SECRET|CREDENTIAL|BASE_URL|ENDPOINT|PROFILE|REGION|ACCOUNT/u;
const OWN_VARIABLE = /^(UNO_WORK_|UNO_MCP_|T3CODE|CLAUDE)/u;

function stamp(path: string): string {
  try {
    const stat = statSync(path);
    return `${path}\0${stat.size}\0${stat.mtimeMs}`;
  } catch {
    return `${path}\0-`;
  }
}

/** The program itself; `null` when it is not found, and then nothing is known. */
function installedBinary(binaryPath: string, env: Environment): string | null {
  const candidates = isAbsolute(binaryPath)
    ? [binaryPath]
    : /[\\/]/u.test(binaryPath) || process.platform === "win32"
      ? []
      : (env.PATH ?? "")
          .split(delimiter)
          .filter((folder) => isAbsolute(folder))
          .map((folder) => join(folder, binaryPath));
  for (const candidate of candidates) {
    try {
      const stat = statSync(candidate);
      if (stat.isFile()) return `${candidate}\0${stat.size}\0${stat.mtimeMs}`;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

/**
 * Changes whenever something that can change the model list changes.
 * `null`: the program was not found, so nothing can be known about it.
 */
export function knownModelsKey(input: {
  /** Path or bare name, as in the settings. */
  readonly binaryPath: string;
  /** Our own version: a new one may read the same answer differently. */
  readonly daemonVersion: string;
  readonly cwd: string;
  readonly environment: Environment;
}): string | null {
  const env = input.environment;
  const binary = installedBinary(input.binaryPath, env);
  if (binary === null) return null;
  const home = env.HOME || env.USERPROFILE || homedir();
  const data = env.XDG_DATA_HOME || join(home, ".local", "share");
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const files = [
    ...APP_DIRS.flatMap((app) => [
      join(data, app, "auth.json"),
      ...CONFIG_ENTRIES.map((entry) => join(config, app, entry)),
      ...CONFIG_ENTRIES.map((entry) => join(home, `.${app}`, entry)),
      ...CONFIG_ENTRIES.map((entry) => join(input.cwd, `.${app}`, entry)),
    ]),
    join(input.cwd, "opencode.json"),
    join(input.cwd, "opencode.jsonc"),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
  ];
  const variables = Object.keys(env)
    .filter(
      (name) =>
        name.startsWith("OPENCODE_") || (PROVIDER_VARIABLE.test(name) && !OWN_VARIABLE.test(name)),
    )
    .toSorted()
    .map((name) => `${name}=${env[name] ?? ""}`);
  return createHash("sha256")
    .update(JSON.stringify([binary, input.daemonVersion, input.cwd, files.map(stamp), variables]))
    .digest("hex");
}

/** The list for this key, if it is known and not older than a day. */
export function readKnownModels(file: string, key: string, now: number): KnownModels | null {
  try {
    const known = decode(readFileSync(file, "utf8"));
    const age = now - known.askedAt;
    return known.key === key && age >= 0 && age < KNOWN_MODELS_MAX_AGE_MS ? known : null;
  } catch {
    return null;
  }
}

/** Never throws: without the file the next check simply asks again. */
export function writeKnownModels(file: string, known: KnownModels): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(known), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    // A full or read-only disk.
  }
}
