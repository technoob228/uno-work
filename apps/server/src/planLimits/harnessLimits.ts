/**
 * "AI plan limits" for every harness signed in on this computer, not only
 * Claude Code and Codex: each harness's driver hands the daemon a
 * {@link HarnessLimitsReader} (`ProviderInstance.readLimits`), built here.
 *
 * | Harness      | How                                                              |
 * | ------------ | ---------------------------------------------------------------- |
 * | Antigravity  | `agy usage --json` (the CLI renews its own sign-in)              |
 * | Gemini CLI   | Code Assist `retrieveUserQuota` with `oauth_creds.json`'s token  |
 * | Cursor       | cursor.com `/api/usage-summary` with `cursor-agent`'s token      |
 * | Grok         | cli-chat-proxy.grok.com `/v1/billing` with `~/.grok/auth.json`   |
 * | Hermes       | `hermes usage --json` (the provider Hermes is signed in to)      |
 * | custom       | its limits hook: a command or a URL (docs/custom-harness.md)     |
 * | OpenCode     | none: it runs on the provider you pick                           |
 *
 * Safety, as for Claude and ChatGPT (planLimitsReader.ts):
 * - Tokens are read, never written and never refreshed (a refresh can rotate
 *   the CLI's refresh token and sign it out); a token past its expiry is not
 *   sent — the CLI renews it on its next run.
 * - A token goes only to its own service, with a timeout; it is never
 *   logged, cached, or put in an answer. A CLI's or hook's stderr is dropped.
 * - Commands are argv (no shell), cut after {@link COMMAND_TIMEOUT_MS}, output
 *   capped; the daemon reads each harness at most every 5 minutes.
 *
 * @module planLimits/harnessLimits
 */
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import type {
  PlanLimitsProblem,
  PlanLimitsUnavailableReason,
  PlanLimitsWindow,
} from "@t3tools/contracts";

import { hostedOr } from "../harnessHost/harnessHost.ts";
import {
  parseAntigravityUsage,
  parseCursorAgentAuth,
  parseCursorUsageSummary,
  parseGeminiLoadCodeAssist,
  parseGeminiOauthCreds,
  parseGeminiQuota,
  parseGrokAuth,
  parseGrokBilling,
  parseGrokPlan,
  parseLimitsJson,
} from "./harnessLimitsParse.ts";

export const COMMAND_TIMEOUT_MS = 20_000;
const HTTP_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 64 * 1024;

export type HarnessLimitsRead =
  | {
      readonly ok: true;
      readonly windows: ReadonlyArray<PlanLimitsWindow>;
      readonly plan?: string;
      readonly account?: string;
    }
  | { readonly ok: false; readonly problem: PlanLimitsProblem }
  | { readonly ok: false; readonly unavailable: PlanLimitsUnavailableReason };

/** One harness instance's limits, read now. Never rejects. */
export type HarnessLimitsReader = () => Promise<HarnessLimitsRead>;

const unavailable = (reason: PlanLimitsUnavailableReason): HarnessLimitsRead => ({
  ok: false,
  unavailable: reason,
});
const problem = (value: PlanLimitsProblem): HarnessLimitsRead => ({ ok: false, problem: value });

// --------------------------------------------------------------------- IO --

export interface HarnessLimitsIo {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly readText: (path: string) => Promise<string | null>;
  readonly run: (
    command: string,
    args: ReadonlyArray<string>,
    env: NodeJS.ProcessEnv,
  ) => Promise<CommandOutput>;
  readonly now: () => number;
}

export type CommandOutput =
  | { readonly ok: true; readonly stdout: string }
  | {
      readonly ok: false;
      readonly code: number | null;
      readonly stdout: string;
      /** Only to recognise the CLI's own words ("please sign in"); never logged. */
      readonly stderr: string;
      readonly timedOut: boolean;
      readonly missing: boolean;
    };

async function readSmallText(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const runCommand: HarnessLimitsIo["run"] = (command, args, env) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        env,
        cwd: os.homedir(),
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, stdout: String(stdout) });
        const failure = error as NodeJS.ErrnoException & { killed?: boolean; code?: unknown };
        resolve({
          ok: false,
          code: typeof failure.code === "number" ? failure.code : null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? "").slice(0, 4_000),
          timedOut: failure.killed === true,
          missing: failure.code === "ENOENT",
        });
      },
    );
  });

export const defaultHarnessLimitsIo: HarnessLimitsIo = {
  fetch: (url, init) => fetch(url, init),
  readText: readSmallText,
  run: runCommand,
  now: Date.now,
};

type JsonAnswer =
  | { readonly ok: true; readonly json: unknown; readonly text: string }
  | { readonly ok: false; readonly problem: PlanLimitsProblem; readonly status?: number };

async function requestJson(
  io: HarnessLimitsIo,
  url: string,
  init: {
    readonly method?: "GET" | "POST";
    readonly headers: Record<string, string>;
    readonly body?: string;
  },
): Promise<JsonAnswer> {
  let response: Response;
  try {
    response = await io.fetch(url, {
      method: init.method ?? "GET",
      headers: { Accept: "application/json", ...init.headers },
      ...(init.body !== undefined ? { body: init.body } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: "unreachable" };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, problem: "rejected", status: response.status };
  }
  if (response.status === 429) return { ok: false, problem: "busy", status: 429 };
  if (!response.ok) return { ok: false, problem: "unreachable", status: response.status };
  try {
    const text = await response.text();
    if (text.length > MAX_OUTPUT_BYTES) return { ok: false, problem: "unexpected" };
    return { ok: true, json: JSON.parse(text) as unknown, text };
  } catch {
    return { ok: false, problem: "unexpected" };
  }
}

const fresh = (expiresAt: number | null, now: number) => expiresAt === null || expiresAt > now;

// ------------------------------------------------------------- Antigravity --

export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

/** `agy usage --json`. `apiKey`: the instance runs on a Gemini API key (no plan). */
export function makeAntigravityLimitsReader(input: {
  /** The `agy` chats use and the environment they run it with (sign-in storage). */
  readonly launch: () => Promise<{ readonly path: string; readonly env: NodeJS.ProcessEnv } | null>;
  readonly apiKey: boolean;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    if (input.apiKey) return unavailable("apiKey");
    const launch = await input.launch().catch(() => null);
    if (!launch) return problem("unexpected");
    const { command, args } = hostedOr("antigravity", {
      command: launch.path,
      args: ["usage", "--json"],
      env: launch.env,
      cwd: os.homedir(),
    });
    const output = await io.run(command, args, launch.env);
    if (output.ok) {
      const data = parseAntigravityUsage(output.stdout);
      return data ? { ok: true, ...data } : problem("unexpected");
    }
    if (/please sign in|authentication required/i.test(output.stderr)) return problem("expired");
    // Older than 1.5.22: no `usage` subcommand.
    if (/unexpected argument ['"]?usage|unknown command ['"]?usage/i.test(output.stderr)) {
      return unavailable("update");
    }
    return problem(output.timedOut ? "unreachable" : "unexpected");
  };
}

// -------------------------------------------------------------- Gemini CLI --

export const CODE_ASSIST_URL = "https://cloudcode-pa.googleapis.com/v1internal";

/**
 * Gemini CLI signed in with Google: the same two calls the CLI makes for its
 * quota (`loadCodeAssist` for the project and tier, `retrieveUserQuota`).
 * Google answers 403 for personal accounts it no longer serves through the
 * CLI (individual / AI Pro since 18.06.2026, per CodexBar): read as
 * "unsupported", not as a broken sign-in.
 */
export function makeGeminiLimitsReader(input: {
  readonly configDir: string;
  readonly authType: () => Promise<string | undefined>;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    const type = await input.authType().catch(() => undefined);
    if (type === "gemini-api-key" || type === "vertex-ai") return unavailable("apiKey");
    if (type !== undefined && type !== "oauth-personal") return unavailable("unsupported");
    const creds = parseGeminiOauthCreds(
      await io.readText(nodePath.join(input.configDir, "oauth_creds.json")),
    );
    if (!creds) return unavailable("unsupported");
    if (!fresh(creds.expiresAt, io.now())) return problem("expired");
    const headers = {
      Authorization: `Bearer ${creds.accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "uno-work-plan-limits/1",
    };
    const load = await requestJson(io, `${CODE_ASSIST_URL}:loadCodeAssist`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        metadata: {
          ideType: "IDE_UNSPECIFIED",
          platform: "PLATFORM_UNSPECIFIED",
          pluginType: "GEMINI",
        },
      }),
    });
    if (!load.ok) return load.status === 403 ? unavailable("unsupported") : problem(load.problem);
    const assist = parseGeminiLoadCodeAssist(load.json);
    if (!assist?.project) return unavailable("unsupported");
    const quota = await requestJson(io, `${CODE_ASSIST_URL}:retrieveUserQuota`, {
      method: "POST",
      headers,
      body: JSON.stringify({ project: assist.project }),
    });
    if (!quota.ok)
      return quota.status === 403 ? unavailable("unsupported") : problem(quota.problem);
    const windows = parseGeminiQuota(quota.json);
    if (!windows) return problem("unexpected");
    return { ok: true, windows, ...(assist.plan ? { plan: assist.plan } : {}) };
  };
}

// ------------------------------------------------------------------ Cursor --

export const CURSOR_USAGE_URL = "https://cursor.com/api/usage-summary";

/** `cursor-agent login` keeps its token in `<config home>/cursor/auth.json`. */
export function cursorAgentAuthFile(env: NodeJS.ProcessEnv, home = os.homedir()): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && nodePath.isAbsolute(xdg) ? xdg : nodePath.join(home, ".config");
  return nodePath.join(base, "cursor", "auth.json");
}

/**
 * The plan's included usage this billing cycle. cursor.com takes the CLI's
 * token as its session cookie (`<user id>::<token>`); a Mac's `cursor-agent`
 * keeps the token in the Keychain, which is not read: "unsupported" there.
 */
export function makeCursorLimitsReader(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly email?: () => Promise<string | undefined>;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    const auth = parseCursorAgentAuth(await io.readText(cursorAgentAuthFile(input.env)));
    if (!auth) return unavailable("unsupported");
    if (!fresh(auth.expiresAt, io.now() + 60_000)) return problem("expired");
    const answer = await requestJson(io, CURSOR_USAGE_URL, {
      headers: {
        Cookie: `WorkosCursorSessionToken=${encodeURIComponent(`${auth.userId}::${auth.accessToken}`)}`,
        "User-Agent": "uno-work-plan-limits/1",
      },
    });
    if (!answer.ok) return problem(answer.problem);
    const data = parseCursorUsageSummary(answer.json);
    if (!data) return problem("unexpected");
    const email = await input.email?.().catch(() => undefined);
    return { ok: true, ...data, ...(email ? { account: email } : {}) };
  };
}

// -------------------------------------------------------------------- Grok --

export const GROK_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
export const GROK_SETTINGS_URL = "https://cli-chat-proxy.grok.com/v1/settings";

/** A SuperGrok sign-in's credit use this period; an xAI API key has no plan. */
export function makeGrokLimitsReader(input: {
  readonly authFile: string;
  readonly apiKey: boolean;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    // The API key wins in a chat (describeGrokAuth), so it is what is used.
    if (input.apiKey) return unavailable("apiKey");
    const auth = parseGrokAuth(await io.readText(input.authFile));
    if (!auth) return unavailable("unsupported");
    if (!fresh(auth.expiresAt, io.now())) return problem("expired");
    const headers = {
      Authorization: `Bearer ${auth.key}`,
      "x-xai-token-auth": "xai-grok-cli",
      "User-Agent": "uno-work-plan-limits/1",
    };
    const [billing, settings] = await Promise.all([
      requestJson(io, GROK_BILLING_URL, { headers }),
      requestJson(io, GROK_SETTINGS_URL, { headers }),
    ]);
    if (!billing.ok) return problem(billing.problem);
    const windows = parseGrokBilling(billing.json);
    if (!windows) return problem("unexpected");
    const plan = settings.ok ? parseGrokPlan(settings.json) : undefined;
    return {
      ok: true,
      windows,
      ...(plan ? { plan } : {}),
      ...(auth.email ? { account: auth.email } : {}),
    };
  };
}

// ---------------------------------------------------------- Hermes, hooks --

/** Output of a limits command (Hermes, a custom hook) → a read. */
function fromLimitsJson(text: string): HarnessLimitsRead {
  const parsed = parseLimitsJson(text);
  if (parsed.ok) return { ok: true, ...parsed.data };
  return parsed.reason === "unavailable" ? unavailable("unsupported") : problem("unexpected");
}

/**
 * `hermes usage --json`: the windows of the provider Hermes is signed in to
 * (Codex, Anthropic, OpenRouter credits, Nous Portal). Exit 1 means it has no
 * usage endpoint for its provider (the Uno gateway, an API key).
 */
export function makeHermesLimitsReader(input: {
  readonly binaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    const output = await io.run(input.binaryPath, ["usage", "--json"], input.env);
    if (output.ok) return fromLimitsJson(output.stdout);
    if (output.missing) return problem("unexpected");
    if (/invalid choice: ['"]?usage/i.test(output.stderr)) return unavailable("update");
    return output.code === 1 ? unavailable("unsupported") : problem("unexpected");
  };
}

/** Secret the limits URL is called with, as `Authorization: Bearer`. */
export const LIMITS_TOKEN_ENV = "UNO_LIMITS_TOKEN";

/**
 * A custom harness's limits hook: `limitsCommand` (argv, the harness's
 * environment) or `limitsUrl` (GET). Without either: "noHook".
 */
export function makeCustomHarnessLimitsReader(input: {
  readonly command: ReadonlyArray<string>;
  readonly url: string;
  readonly env: NodeJS.ProcessEnv;
  readonly resolveExecutable: (command: string) => Promise<string | null>;
  readonly io?: HarnessLimitsIo;
}): HarnessLimitsReader {
  const io = input.io ?? defaultHarnessLimitsIo;
  return async () => {
    if (input.command.length > 0) {
      const executable = await input.resolveExecutable(input.command[0]!).catch(() => null);
      if (!executable) return problem("unexpected");
      const output = await io.run(executable, input.command.slice(1), input.env);
      if (!output.ok) return problem(output.timedOut ? "unreachable" : "unexpected");
      return fromLimitsJson(output.stdout);
    }
    if (input.url) {
      const token = input.env[LIMITS_TOKEN_ENV]?.trim();
      const answer = await requestJson(io, input.url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      return answer.ok ? fromLimitsJson(answer.text) : problem(answer.problem);
    }
    return unavailable("noHook");
  };
}
