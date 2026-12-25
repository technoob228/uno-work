/**
 * Ordinary chats with the agent on another computer.
 *
 * Today the agent (Claude Code, Codex, Antigravity) runs here, next to the person's files,
 * and so does its sign-in. With a harness host the agent and the sign-in live
 * on a separate computer; files, commands, git, the terminal and previews stay
 * here. Only the program Uno Work starts changes: `uno-chat-link` instead of
 * the agent's CLI. It speaks the agent's own stdio, so the adapters above it
 * don't know the difference.
 *
 * Off unless all three variables are set (a prototype flag, no setting yet):
 *
 * - `UNO_WORK_HARNESS_LINK`: the `uno-chat-link` binary;
 * - `UNO_WORK_HARNESS_HOST_URL`: the host's address (`wss://…`);
 * - `UNO_WORK_HARNESS_HOST_TOKEN_FILE`: a file with the key to it.
 *
 * `UNO_WORK_HARNESS_HOST_AGENTS` narrows it to some agents (`claude,codex`).
 *
 * With the host on, everything that needs the sign-in goes there: chats, chat
 * titles and commit messages, signing in, "who is signed in" and the plan's
 * limits. A second account (a sign-in folder of its own) stays here: the host
 * keeps one sign-in per agent.
 *
 * @module harnessHost/harnessHost
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

export type HostedHarness = "claude" | "codex" | "antigravity";

export interface HarnessHostPlan {
  readonly linkPath: string;
  readonly url: string;
  readonly tokenFile: string;
}

const ALL_AGENTS: ReadonlyArray<HostedHarness> = ["claude", "codex", "antigravity"];

type Env = Readonly<Record<string, string | undefined>>;

const set = (env: Env, name: string) => {
  const value = env[name]?.trim();
  return value ? value : undefined;
};

/**
 * The host for this agent, or null when it runs here. An agent on a key
 * instead of a sign-in (Uno AI, the person's own API key) has nothing to keep
 * on the host and stays here.
 */
export function harnessHostPlan(
  harness: HostedHarness,
  agentEnv: Env,
  agentArgs: ReadonlyArray<string> = [],
  daemonEnv: Env = process.env,
): HarnessHostPlan | null {
  const linkPath = set(daemonEnv, "UNO_WORK_HARNESS_LINK");
  const url = set(daemonEnv, "UNO_WORK_HARNESS_HOST_URL");
  const tokenFile = set(daemonEnv, "UNO_WORK_HARNESS_HOST_TOKEN_FILE");
  if (!linkPath || !url || !tokenFile) return null;
  const agents = set(daemonEnv, "UNO_WORK_HARNESS_HOST_AGENTS")?.split(",") ?? ALL_AGENTS;
  if (!agents.some((agent) => agent.trim() === harness)) return null;
  if (runsOnKey(harness, agentEnv, agentArgs)) return null;
  if (hasOwnSignInFolder(harness, agentEnv, daemonEnv)) return null;
  return { linkPath, url, tokenFile };
}

function runsOnKey(harness: HostedHarness, env: Env, args: ReadonlyArray<string>): boolean {
  if (harness === "claude") {
    return ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"].some((name) =>
      set(env, name),
    );
  }
  if (harness === "antigravity") {
    return [
      "ANTIGRAVITY_GEMINI_API_KEY",
      "ANTIGRAVITY_GCP_PROJECT",
      "ANTIGRAVITY_AUTH_METHOD",
    ].some((name) => set(env, name));
  }
  return (
    set(env, "OPENAI_API_KEY") !== undefined || args.some((arg) => arg.includes("model_provider"))
  );
}

/** A second account, or an agent sent to another folder: not the sign-in the host keeps. */
function hasOwnSignInFolder(harness: HostedHarness, env: Env, daemonEnv: Env): boolean {
  if (harness === "antigravity") {
    return ["ANTIGRAVITY_PROFILE_DIR", "GEMINI_HOME"].some(
      (name) => set(env, name) !== set(daemonEnv, name),
    );
  }
  const home = set(daemonEnv, "HOME") ?? os.homedir();
  const [name, folder] =
    harness === "claude"
      ? (["CLAUDE_CONFIG_DIR", ".claude"] as const)
      : (["CODEX_HOME", ".codex"] as const);
  const usual = set(daemonEnv, name) ?? nodePath.join(home, folder);
  const own = set(env, name);
  if (own !== undefined && nodePath.resolve(own) !== nodePath.resolve(usual)) return true;
  const ownHome = set(env, "HOME");
  return ownHome !== undefined && nodePath.resolve(ownHome) !== nodePath.resolve(home);
}

/** The command that starts the agent on its host. */
export function hostedCommand(
  plan: HarnessHostPlan,
  harness: HostedHarness,
  args: ReadonlyArray<string>,
  cwd: string | undefined,
): { readonly command: string; readonly args: ReadonlyArray<string> } {
  return {
    command: plan.linkPath,
    args: [
      "--host",
      plan.url,
      "--token-file",
      plan.tokenFile,
      "--harness",
      harness,
      ...(cwd ? ["--cwd", cwd] : []),
      "--",
      ...args,
    ],
  };
}

/** The agent's command: on its host when there is one for it, else as given. */
export function hostedOr(
  harness: HostedHarness,
  local: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: Env;
    readonly cwd?: string | undefined;
  },
): { readonly command: string; readonly args: ReadonlyArray<string> } {
  const plan = harnessHostPlan(harness, local.env, local.args);
  return plan
    ? hostedCommand(plan, harness, local.args, local.cwd)
    : { command: local.command, args: local.args };
}

/** What the host says about the sign-in it keeps. Never the sign-in itself. */
export interface HostSignIn {
  readonly signedIn: boolean;
  readonly email?: string;
  readonly subscriptionType?: string;
  readonly rateLimitTier?: string;
  readonly planType?: string;
}

/** The provider's own usage answer, or the host's word for why there is none. */
export interface HostLimits {
  readonly problem?: string;
  readonly usage?: unknown;
}

const HOST_ANSWER_TIMEOUT_MS = 15_000;

async function askHost<T>(
  plan: HarnessHostPlan,
  question: "signin" | "limits",
  harness: HostedHarness,
): Promise<T | null> {
  try {
    const url = new URL(`/v1/${question}?agent=${harness}`, plan.url.replace(/^ws/, "http"));
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${(await readFile(plan.tokenFile, "utf8")).trim()}` },
      redirect: "error",
      signal: AbortSignal.timeout(HOST_ANSWER_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Null when the host didn't answer: that says nothing about the sign-in. */
export const readHostSignIn = (plan: HarnessHostPlan, harness: HostedHarness) =>
  askHost<HostSignIn>(plan, "signin", harness);

export const readHostLimits = (plan: HarnessHostPlan, harness: HostedHarness) =>
  askHost<HostLimits>(plan, "limits", harness);

/** The last bytes of the link's stderr, for the log when a chat fails to start. */
const STDERR_TAIL_BYTES = 4_096;

/** The Claude Agent SDK's `spawnClaudeCodeProcess` for a hosted chat. */
export function spawnHostedClaude(
  plan: HarnessHostPlan,
  options: {
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string | undefined;
    readonly env: Env;
    readonly signal?: AbortSignal | undefined;
    readonly onExit?: (code: number | null, stderrTail: string) => void;
  },
): ChildProcessWithoutNullStreams {
  const hosted = hostedCommand(plan, "claude", options.args, options.cwd);
  const child = spawn(hosted.command, [...hosted.args], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    ...(options.signal ? { signal: options.signal } : {}),
    windowsHide: true,
  }) as ChildProcessWithoutNullStreams;
  let tail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    tail = (tail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
  });
  child.on("exit", (code) => options.onExit?.(code, tail));
  return child;
}
