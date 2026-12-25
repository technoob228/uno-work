/**
 * Ordinary chats with the agent on another computer.
 *
 * Today the agent (Claude Code, Codex) runs here, next to the person's files,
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
 * @module harnessHost/harnessHost
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type HostedHarness = "claude" | "codex";

export interface HarnessHostPlan {
  readonly linkPath: string;
  readonly url: string;
  readonly tokenFile: string;
}

const ALL_AGENTS: ReadonlyArray<HostedHarness> = ["claude", "codex"];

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
  return { linkPath, url, tokenFile };
}

function runsOnKey(harness: HostedHarness, env: Env, args: ReadonlyArray<string>): boolean {
  if (harness === "claude") {
    return ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"].some((name) =>
      set(env, name),
    );
  }
  return (
    set(env, "OPENAI_API_KEY") !== undefined || args.some((arg) => arg.includes("model_provider"))
  );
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
