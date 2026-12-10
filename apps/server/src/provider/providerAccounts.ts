/**
 * A second Claude / ChatGPT account on one computer (Settings → AI → "Use more
 * than one account", off by default; upstream 560ddb14d9 + their provider
 * docs). An account is a provider instance with a sign-in folder of its own:
 *
 * - Claude: `CLAUDE_CONFIG_DIR=<folder>`, HOME untouched — changing HOME hides
 *   the Mac's Keychain; with this variable Claude Code keeps a Keychain item
 *   per folder ("Claude Code-credentials-<hash>"), `.credentials.json` in the
 *   folder elsewhere. Chats of one account can't resume on the other (the
 *   CLI's transcripts stay in the folder): "Continue with <account>" starts
 *   the other account fresh and carries the visible history over.
 * - ChatGPT: a shadow `CODEX_HOME` — `auth.json` in the folder, everything else
 *   linked to `~/.codex`, so the same chat goes on with its history.
 *
 * Tokens stay in the folder (or that Keychain item): settings hold only its
 * path, nothing about them reaches logs or the database.
 *
 * @module provider/providerAccounts
 */
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, rm, symlink } from "node:fs/promises";
import nodePath from "node:path";

import {
  type ProviderConnectionAuthPreset,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironment,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts";

import {
  ANTIGRAVITY_AUTH_METHOD_AGENT_PLATFORM,
  ANTIGRAVITY_AUTH_METHOD_ENV,
  ANTIGRAVITY_PROFILE_DIR_ENV,
} from "./acp/AntigravityAcpSupport.ts";

export const CLAUDE_CONFIG_DIR_ENV = "CLAUDE_CONFIG_DIR";
export const GEMINI_CLI_HOME_ENV = "GEMINI_CLI_HOME";
export const GROK_HOME_ENV = "GROK_HOME";
export { ANTIGRAVITY_PROFILE_DIR_ENV };
const ACCOUNTS_DIR_NAME = ".uno-accounts";
const PROVIDER_NAME: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "ChatGPT",
  gemini: "Gemini",
  grok: "Grok",
  antigravity: "Antigravity",
  cursor: "Cursor",
  opencode: "OpenCode",
  hermes: "Hermes",
  uno: "Uno AI",
};

/** Drivers that only support a single connection per computer. */
const SINGLE_INSTANCE_DRIVERS = new Set<string>(["uno"]);

export function supportsMultipleConnections(driver: ProviderDriverKind | string): boolean {
  return !SINGLE_INSTANCE_DRIVERS.has(driver);
}

/** Drivers that isolate separate sign-in folders under `~/.uno-accounts/`. */
export function usesAccountFolder(driver: ProviderDriverKind | string): boolean {
  return (
    driver === "claudeAgent" ||
    driver === "codex" ||
    driver === "antigravity" ||
    driver === "gemini" ||
    driver === "grok"
  );
}

/**
 * What a second Claude account shares with the first: the person's skills,
 * commands and preferences. Never `.credentials.json` / `.claude.json` (who is
 * signed in) or `projects` (the transcripts, tied to the account's signatures).
 */
const CLAUDE_SHARED_ENTRIES = [
  "skills",
  "commands",
  "agents",
  "plugins",
  "hooks",
  "settings.json",
  "CLAUDE.md",
] as const;

/**
 * What an additional Antigravity profile shares with `~/.gemini`: global rules,
 * skills and MCP config. Never `antigravity-cli` (tokens, transcripts, cache).
 */
const ANTIGRAVITY_SHARED_ENTRIES: ReadonlyArray<ReadonlyArray<string>> = [
  ["AGENTS.md"],
  ["GEMINI.md"],
  ["skills"],
  ["antigravity", "skills"],
  ["config", "skills.json"],
  ["config", "mcp_config.json"],
];

export function accountsRoot(home: string): string {
  return nodePath.join(home, ACCOUNTS_DIR_NAME);
}

export function accountFolder(home: string, instanceId: ProviderInstanceId): string {
  return nodePath.join(accountsRoot(home), instanceId);
}

/** Only a direct child of the accounts folder is ever removed. */
export function isAccountFolder(home: string, folder: string): boolean {
  const relative = nodePath.relative(accountsRoot(home), nodePath.resolve(folder));
  return relative.length > 0 && !relative.includes(nodePath.sep) && !relative.startsWith("..");
}

export function newAccountInstanceId(driver: ProviderDriverKind | string): ProviderInstanceId {
  return ProviderInstanceId.make(`${driver}_account_${randomBytes(4).toString("hex")}`);
}

export function accountDisplayName(driver: ProviderDriverKind | string, name: string): string {
  const providerLabel = PROVIDER_NAME[driver] ?? driver;
  return `${providerLabel} · ${name.trim()}`;
}

const instanceEnvValue = (
  environment: ProviderInstanceConfig["environment"],
  name: string,
): string | null => {
  const value = environment?.find((entry) => entry.name === name)?.value.trim();
  return value ? value : null;
};

/** The instance's own `CLAUDE_CONFIG_DIR`: the one set on it, not the daemon's. */
export function instanceClaudeConfigDir(
  environment: ProviderInstanceConfig["environment"],
): string | null {
  return instanceEnvValue(environment, CLAUDE_CONFIG_DIR_ENV);
}

/** The sign-in folder of a provider instance that has one of its own. */
export function accountFolderOf(instance: ProviderInstanceConfig): string | null {
  if (instance.driver === "claudeAgent") return instanceClaudeConfigDir(instance.environment);
  if (instance.driver === "antigravity") {
    return instanceEnvValue(instance.environment, ANTIGRAVITY_PROFILE_DIR_ENV);
  }
  if (instance.driver === "gemini")
    return instanceEnvValue(instance.environment, GEMINI_CLI_HOME_ENV);
  if (instance.driver === "grok") return instanceEnvValue(instance.environment, GROK_HOME_ENV);
  if (instance.driver === "codex") {
    const shadow = (instance.config as { readonly shadowHomePath?: unknown } | undefined)
      ?.shadowHomePath;
    return typeof shadow === "string" && shadow.trim().length > 0 ? shadow.trim() : null;
  }
  return null;
}

function mergeEnvEntries(
  base: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  overrides: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
): Array<ProviderInstanceEnvironmentVariable> {
  const byName = new Map<string, ProviderInstanceEnvironmentVariable>();
  for (const entry of base) byName.set(entry.name, entry);
  for (const entry of overrides ?? []) byName.set(entry.name, entry);
  return [...byName.values()];
}

function presetEnvironmentDefaults(
  driver: ProviderDriverKind | string,
  preset: ProviderConnectionAuthPreset | undefined,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  if (driver === "claudeAgent" && preset === "bedrock") {
    return [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false }];
  }
  if (driver === "claudeAgent" && preset === "vertex") {
    return [{ name: "CLAUDE_CODE_USE_VERTEX", value: "1", sensitive: false }];
  }
  if (driver === "antigravity" && preset === "vertex") {
    return [
      {
        name: ANTIGRAVITY_AUTH_METHOD_ENV,
        value: ANTIGRAVITY_AUTH_METHOD_AGENT_PLATFORM,
        sensitive: false,
      },
    ];
  }
  return [];
}

export function accountInstanceConfig(input: {
  readonly driver: ProviderDriverKind | string;
  readonly name: string;
  readonly folder?: string | undefined;
  readonly accentColor?: string | undefined;
  readonly networkExitId?: string | undefined;
  readonly environment?: ProviderInstanceEnvironment | undefined;
  readonly preset?: ProviderConnectionAuthPreset | undefined;
}): ProviderInstanceConfig {
  const driver = ProviderDriverKind.make(input.driver);
  const base = {
    driver,
    displayName: accountDisplayName(driver, input.name),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    ...(input.networkExitId ? { networkExitId: input.networkExitId } : {}),
    enabled: true,
  };
  const presetEnv = presetEnvironmentDefaults(driver, input.preset);
  const folderEnvVar =
    driver === "claudeAgent"
      ? CLAUDE_CONFIG_DIR_ENV
      : driver === "antigravity"
        ? ANTIGRAVITY_PROFILE_DIR_ENV
        : driver === "gemini"
          ? GEMINI_CLI_HOME_ENV
          : driver === "grok"
            ? GROK_HOME_ENV
            : null;
  if (folderEnvVar) {
    const folderEnv: ReadonlyArray<ProviderInstanceEnvironmentVariable> = input.folder
      ? [{ name: folderEnvVar, value: input.folder, sensitive: false }]
      : [];
    const environment = mergeEnvEntries([...folderEnv, ...presetEnv], input.environment);
    return {
      ...base,
      ...(environment.length > 0 ? { environment } : {}),
      config: {},
    };
  }
  const environment = mergeEnvEntries(presetEnv, input.environment);
  if (driver === "codex" && input.folder) {
    return {
      ...base,
      ...(environment.length > 0 ? { environment } : {}),
      config: { shadowHomePath: input.folder },
    };
  }
  return {
    ...base,
    ...(environment.length > 0 ? { environment } : {}),
    config: {},
  };
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** The folder, private to the daemon's user; shared skills/rules linked in. */
export async function prepareAccountFolder(input: {
  readonly driver: ProviderDriverKind | string;
  readonly home: string;
  readonly folder: string;
  /** `~/.claude`: what a second Claude account shares with the first. */
  readonly claudeDir: string;
  /** `~/.gemini`: what an additional Antigravity profile shares with the default one. */
  readonly geminiDir?: string;
}): Promise<void> {
  await mkdir(accountsRoot(input.home), { recursive: true, mode: 0o700 });
  await chmod(accountsRoot(input.home), 0o700);
  await mkdir(input.folder, { recursive: true, mode: 0o700 });
  await chmod(input.folder, 0o700);
  if (input.driver === "claudeAgent") {
    for (const entry of CLAUDE_SHARED_ENTRIES) {
      const source = nodePath.join(input.claudeDir, entry);
      const target = nodePath.join(input.folder, entry);
      if ((await exists(source)) && !(await exists(target))) await symlink(source, target);
    }
    return;
  }
  if (input.driver === "antigravity") {
    const geminiDir = input.geminiDir ?? nodePath.join(input.home, ".gemini");
    for (const segments of ANTIGRAVITY_SHARED_ENTRIES) {
      const source = nodePath.join(geminiDir, ...segments);
      const target = nodePath.join(input.folder, ...segments);
      if (!(await exists(source)) || (await exists(target))) continue;
      await mkdir(nodePath.dirname(target), { recursive: true, mode: 0o700 });
      await symlink(source, target);
    }
  }
}

/** Refuses anything but a folder this module made. Links inside aren't followed. */
export async function removeAccountFolder(home: string, folder: string): Promise<boolean> {
  if (!isAccountFolder(home, folder)) return false;
  await rm(nodePath.resolve(folder), { recursive: true, force: true });
  return true;
}
