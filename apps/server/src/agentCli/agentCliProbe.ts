/**
 * Does a freshly downloaded Claude Code or Codex work with this Uno Work?
 * Asked before any chat gets it, in an empty profile: no sign-in, no tokens,
 * no request to a model. What a chat does at its start is done here with the
 * same flags, so a flag that went away shows up now and not in a chat.
 *
 * Whether the person is signed in never matters: the profile is empty on
 * purpose, a CLI without a sign-in passes.
 *
 * Three answers: "ok"; "bad" — this build doesn't work, don't install it
 * again; "unclear" — the computer couldn't tell: too busy, out of memory or
 * disk, or something killed it. When in doubt it is "unclear": that costs a
 * later try, "bad" costs the version.
 *
 * @module agentCli/agentCliProbe
 */
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import * as readline from "node:readline";

import { query as claudeQuery, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { extractNumericCliVersion } from "@t3tools/contracts";

import { errorText, isComputerFault, isCrashSignal } from "./agentCliFaults.ts";
import type { AgentCliKind } from "./agentCliStore.ts";

export type AgentCliVerdict =
  | { readonly kind: "ok" }
  | { readonly kind: "bad" | "unclear"; readonly reason: string };

export type AgentCliProbe = (input: {
  readonly kind: AgentCliKind;
  readonly executable: string;
  readonly version: string;
  /** For PATH and the proxy variables only. */
  readonly env: NodeJS.ProcessEnv;
}) => Promise<AgentCliVerdict>;

const STEP_TIMEOUT_MS = 60_000;
/** With less than this in the temp folder, what a CLI answers proves nothing. */
const PROBE_FREE_BYTES = 50 * 1024 * 1024;

const PASSED_ENV = [
  "PATH",
  "LANG",
  "TMPDIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
] as const;

/** An empty profile: none of the person's sign-ins, keys or settings. */
export function probeEnvironment(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const name of PASSED_ENV) if (env[name] !== undefined) clean[name] = env[name];
  return {
    ...clean,
    HOME: home,
    CLAUDE_CONFIG_DIR: nodePath.join(home, "claude"),
    CODEX_HOME: nodePath.join(home, "codex"),
    // Signed out already; and even so there is nowhere to send a prompt to.
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

class Unclear extends Error {}

interface Finished {
  readonly code: number | null;
  readonly output: string;
}

function run(
  executable: string,
  args: ReadonlyArray<string>,
  options: { readonly env: NodeJS.ProcessEnv; readonly cwd: string; readonly input?: string },
): Promise<Finished> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      [...args],
      {
        env: options.env,
        cwd: options.cwd,
        timeout: STEP_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const output = `${String(stdout)}\n${String(stderr)}`;
        if (error === null) return resolve({ code: 0, output });
        const { code } = error as { readonly code?: unknown };
        if (error.signal) {
          // Our timeout, the out-of-memory killer, a shutdown — or its own crash.
          const reason = `ended by ${error.signal}`;
          return reject(isCrashSignal(error.signal) ? new Error(reason) : new Unclear(reason));
        }
        if (isComputerFault(output)) return reject(new Unclear(firstLine(output)));
        if (typeof code === "number") return resolve({ code, output });
        reject(error);
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input ?? "");
  });
}

const firstLine = (text: string) => text.trim().split("\n")[0]?.slice(0, 200) ?? "";

async function probeVersion(
  executable: string,
  version: string,
  home: string,
  env: NodeJS.ProcessEnv,
) {
  const { code, output } = await run(executable, ["--version"], { env, cwd: home });
  if (code !== 0) throw new Error(`--version exited with ${code}: ${firstLine(output)}`);
  const answered = extractNumericCliVersion(output);
  if (answered !== version) throw new Error(`it calls itself "${answered ?? firstLine(output)}"`);
}

/** The start of a chat (ClaudeAdapter.ts), up to the answer that lists the models. */
async function probeClaudeChat(executable: string, home: string, env: NodeJS.ProcessEnv) {
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, STEP_TIMEOUT_MS);
  try {
    const session = claudeQuery({
      // Never yields: nothing is ever asked.
      // oxlint-disable-next-line require-yield
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {
        await new Promise<void>((resolve) =>
          abort.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      })(),
      options: {
        cwd: home,
        env,
        pathToClaudeCodeExecutable: executable,
        abortController: abort,
        systemPrompt: { type: "preset", preset: "claude_code", append: "probe" },
        settingSources: ["user", "project", "local"],
        model: "claude-sonnet-5-6",
        effort: "high",
        permissionMode: "acceptEdits",
        allowDangerouslySkipPermissions: true,
        includePartialMessages: true,
        additionalDirectories: [home],
        settings: { alwaysThinkingEnabled: true },
        mcpServers: { probe: { type: "http", url: "http://127.0.0.1:9/" } },
        mcpServersDelivery: "argv",
        allowedTools: ["mcp__probe"],
        canUseTool: async () => ({ behavior: "deny", message: "probe" }),
        persistSession: false,
        stderr: () => undefined,
      },
    });
    const { models } = await session.initializationResult();
    if (!Array.isArray(models) || models.length === 0) throw new Error("it lists no models");
  } catch (error) {
    if (timedOut) throw new Unclear("the chat start timed out");
    throw error;
  } finally {
    clearTimeout(timer);
    if (!abort.signal.aborted) abort.abort();
  }
}

/** Titles, commit messages (ClaudeTextGeneration.ts): signed out, it stops before any request. */
async function probeClaudePrint(executable: string, home: string, env: NodeJS.ProcessEnv) {
  const { output } = await run(
    executable,
    [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      '{"type":"object"}',
      "--model",
      "claude-sonnet-5-6",
      "--effort",
      "low",
      "--settings",
      "{}",
      "--dangerously-skip-permissions",
    ],
    { env, cwd: home, input: "hi" },
  );
  // "Not logged in" is the expected answer; only a flag it doesn't know counts.
  const unknown = /error: unknown option[^\n]*/iu.exec(output);
  if (unknown) throw new Error(unknown[0]);
}

/** `codex app-server` over stdio, up to an open thread (CodexSessionRuntime.ts). */
function probeCodexAppServer(executable: string, home: string, env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ["app-server"], {
      cwd: home,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let nextId = 0;
    const waiting = new Map<number, (message: Record<string, unknown>) => void>();
    const finish = (error?: Error) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Unclear("app-server timed out")), STEP_TIMEOUT_MS);
    child.stdin.on("error", () => undefined);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2_000);
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code, signal) =>
      finish(
        signal !== null && !isCrashSignal(signal)
          ? new Unclear(`app-server was ended by ${signal}`)
          : isComputerFault(stderr)
            ? new Unclear(firstLine(stderr))
            : new Error(`app-server exited with ${signal ?? code}: ${firstLine(stderr)}`),
      ),
    );
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        if (typeof message.id === "number") waiting.get(message.id)?.(message);
      } catch {
        // Not a protocol line.
      }
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const request = (method: string, params: object) =>
      new Promise<Record<string, unknown>>((answer, refuse) => {
        const id = nextId++;
        waiting.set(id, (message) => {
          waiting.delete(id);
          if (message.error === undefined)
            answer((message.result ?? {}) as Record<string, unknown>);
          else refuse(new Error(`${method}: ${JSON.stringify(message.error).slice(0, 200)}`));
        });
        send({ id, method, params });
      });
    (async () => {
      await request("initialize", {
        clientInfo: { name: "t3code_desktop", title: "T3 Code Desktop", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      send({ method: "initialized" });
      await request("account/read", {});
      const { data } = await request("model/list", {});
      if (!Array.isArray(data) || data.length === 0) throw new Error("model/list is empty");
      await request("thread/start", {
        cwd: home,
        approvalPolicy: "never",
        sandbox: "danger-full-access",
      });
    })().then(
      () => finish(),
      (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

/** Titles, commit messages (CodexTextGeneration.ts): `--help` last, so the flags are read and nothing runs. */
async function probeCodexExec(executable: string, home: string, env: NodeJS.ProcessEnv) {
  const { code, output } = await run(
    executable,
    [
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "-s",
      "read-only",
      "--model",
      "probe",
      "--config",
      'model_reasoning_effort="low"',
      "--output-schema",
      "schema.json",
      "--output-last-message",
      "output.txt",
      "--image",
      "image.png",
      "--help",
    ],
    { env, cwd: home },
  );
  if (code !== 0) throw new Error(`exec: ${firstLine(output)}`);
}

async function outOfDisk(): Promise<boolean> {
  try {
    const { bavail, bsize } = await fs.promises.statfs(os.tmpdir());
    return bavail * bsize < PROBE_FREE_BYTES;
  } catch {
    return false;
  }
}

export const probeAgentCli: AgentCliProbe = async ({ kind, executable, version, env }) => {
  const attempt = async (): Promise<AgentCliVerdict> => {
    const home = fs.mkdtempSync(nodePath.join(os.tmpdir(), "uno-work-cli-probe-"));
    try {
      const probeEnv = probeEnvironment(env, home);
      fs.mkdirSync(probeEnv.CLAUDE_CONFIG_DIR!, { recursive: true });
      fs.mkdirSync(probeEnv.CODEX_HOME!, { recursive: true });
      await probeVersion(executable, version, home, probeEnv);
      if (kind === "claude") {
        await probeClaudeChat(executable, home, probeEnv);
        await probeClaudePrint(executable, home, probeEnv);
      } else {
        await probeCodexAppServer(executable, home, probeEnv);
        await probeCodexExec(executable, home, probeEnv);
      }
      return { kind: "ok" };
    } catch (error) {
      const unclear =
        error instanceof Unclear || isComputerFault(errorText(error)) || (await outOfDisk());
      return {
        kind: unclear ? "unclear" : "bad",
        reason: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      };
    } finally {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    }
  };
  // One stumble on a busy computer is not a bad build.
  const first = await attempt();
  return first.kind === "ok" ? first : await attempt();
};
