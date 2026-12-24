// `uno` — Uno Work from a shell: this computer's resources and the person's
// Uno Drive (cloud storage) for agents (Codex, OpenCode, Claude Code via Bash)
// and scripts. Zero dependencies, Node >= 18.
//
// The Uno Work daemon keeps this file at ~/.uno/sdk/js/uno-cli.mjs and the
// `uno` launcher at ~/.uno/sdk/bin/uno (on PATH for agents). Every command is
// one call of the chat's `uno-work` MCP tools over the local bridge
// (UNO_WORK_BRIDGE_URL + UNO_WORK_BRIDGE_TOKEN, scoped to the chat): no cloud
// keys on the machine, and the person's Allow applies exactly as for the tools.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  accessSync,
  createReadStream,
  createWriteStream,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { constants as osConstants, homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  UnoGitError,
  addressOf,
  git,
  listProjects,
  openStorage,
  projectNameOf,
  readRemote,
  slugName,
} from "./git-remote-uno.mjs";
import { getProject, syncProject } from "./uno-sync.mjs";

export const MCP_PATH = "/api/uno-work/mcp";
export const GUIDE_PATH = "/api/uno-work/guide";

/** A plain call: 10 min covers a pending Allow (the daemon waits 5 min). */
export const CALL_TIMEOUT_MS = 10 * 60_000;
/** Copies to/from Uno Drive carry files of any size. */
export const TRANSFER_TIMEOUT_MS = 60 * 60_000;
/** After this long without an answer, say we may be waiting for the person. */
const WAITING_HINT_MS = 4_000;

export const USAGE = `uno — Uno Work from the shell (this computer and Uno Drive, the person's cloud storage)

  uno status [--json]                    CPU, memory, disk and what uses them; warnings
  uno cleanup [--apply] [--json]         Show what can be freed (build and package caches); --apply frees it
  uno drive ls [folder] [--json]         List a Uno Drive folder (default: the top)
  uno drive find [words...] [--json]     Find files by name (no words: the newest); --smart asks AI, -n N
  uno drive put <path...> [--to Folder/] Copy files or folders from this computer to Uno Drive
  uno drive get <key...> [--to ~/dir]    Copy Uno Drive files here (default ~/Uploads/YYYY-MM)
  uno drive link <key> [--days N]        A download link anyone can open (default 7 days, max 90)
  uno project sync [dir] [--name N]      Keep this folder in the Uno cloud (git or not; .env and keys never go)
  uno project get <name> [dir]           Get it on this computer (~/projects/<name>); again = sync
  uno project ls [--json]                Projects in the Uno cloud
  uno mac --pass P "<command>"           Run it on the person's own computer (a bot's task gets its pass with the work);
      [--cwd DIR] [--timeout SEC]        "-" reads the command from stdin; exit 75: not over yet
  uno mac --pass P --wait ID             Wait on for such a command; --stop ID stops it
  uno mac --pass P --get PATH [DEST]     Copy a file from that computer here (up to 50 MB; --force overwrites)
  uno mac --pass P --put FILE PATH       Copy a file from here to that computer (up to 50 MB; --force overwrites)
  uno guide [topic]                      How-to for Uno Work (storage, apps, app-sdk, ...)
  uno help

Keys are Uno Drive paths as "uno drive ls/find" prints them, e.g. Reports/q3.pdf.
Commands that change things may wait for the person's Allow in Uno Work.
Other commands go to the Uno API CLI when it is installed.`;

/** Where the Uno API CLI (`uno boxes|git|servers ...`) is documented. */
export const UNO_API_CLI_HINT =
  "Uno API commands (boxes, git, servers…) need the Uno CLI: see https://console.uno.place/llms.txt";
/** Set for a delegated run, so a wrapper that calls us back can't loop. */
const DELEGATED_ENV = "UNO_SDK_CLI_DELEGATED";
/** What our own launcher (~/.uno/sdk/bin/uno, sdkFiles.ts) contains. */
const LAUNCHER_MARKER = 'import("../js/uno-cli.mjs")';

const NO_URL = "Run this inside an Uno Work chat or app terminal (UNO_WORK_BRIDGE_URL is not set).";
const NO_TOKEN =
  "Run this inside an Uno Work chat or app terminal (UNO_WORK_BRIDGE_TOKEN is not set).";

// ── Parsing: argv → what to call (pure, no I/O) ─────────────────────────

/**
 * @typedef {{ name: string, value: boolean, short?: string }} FlagSpec
 *   value: true when the flag takes a value (`--to X` / `--to=X`).
 */

/**
 * Split argv into positionals and the flags `allowed` names.
 * @param {string[]} argv
 * @param {FlagSpec[]} allowed
 */
function splitArgs(argv, allowed) {
  /** @type {string[]} */
  const positionals = [];
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = /** @type {string} */ (argv[index]);
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }
    const [rawName, inline] = arg.startsWith("--")
      ? [
          arg.slice(2).split("=")[0] ?? "",
          arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined,
        ]
      : [arg.slice(1), undefined];
    const spec = allowed.find((flag) =>
      arg.startsWith("--") ? flag.name === rawName : flag.short === rawName,
    );
    if (!spec) throw new UsageError(`Unknown option ${arg}.`);
    if (!spec.value) {
      if (inline !== undefined) throw new UsageError(`--${spec.name} takes no value.`);
      flags[spec.name] = true;
      continue;
    }
    const value = inline ?? argv[index + 1];
    if (value === undefined || (inline === undefined && value.startsWith("--"))) {
      throw new UsageError(`--${spec.name} needs a value.`);
    }
    if (inline === undefined) index += 1;
    flags[spec.name] = value;
  }
  return { positionals, flags };
}

class UsageError extends Error {}

const JSON_FLAG = { name: "json", value: false };

/**
 * A path on this computer as the daemon needs it: absolute (the daemon's
 * own default folder is the chat's, not this shell's), `~` expanded.
 * @param {string} raw
 * @param {{ cwd: string, home: string }} where
 */
export function absolutePath(raw, where) {
  const value = raw.trim();
  if (value === "~") return where.home;
  if (value.startsWith("~/")) return path.join(where.home, value.slice(2));
  return path.resolve(where.cwd, value);
}

/** A Uno Drive key or folder as the person writes it: no leading "/". */
function driveKey(/** @type {string} */ raw) {
  return raw.trim().replace(/^\/+/, "");
}

function positiveInt(/** @type {string | true | undefined} */ raw, /** @type {string} */ flag) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new UsageError(`${flag} must be a whole number of 1 or more.`);
  }
  return value;
}

/**
 * @typedef {"status" | "cleanup" | "find" | "put" | "get" | "link" | "raw"} Render
 * @typedef {{ kind: "help" }
 *   | { kind: "usage-error", message: string }
 *   | { kind: "call", tool: string, args: Record<string, unknown>, json: boolean,
 *       render: Render, timeoutMs: number, mayAsk: boolean }
 *   | { kind: "drive-ls", folder: string, json: boolean }
 *   | { kind: "guide", topic: string }
 *   | { kind: "mac", stdin: boolean, body: Record<string, unknown> }
 *   | { kind: "mac-get", pass: string, remote: string, dest: string, destIsDirHint: boolean, force: boolean }
 *   | { kind: "mac-put", pass: string, local: string, remote: string, force: boolean }
 *   | { kind: "project-ls", json: boolean }
 *   | { kind: "project-sync", dir: string, name: string | null, json?: boolean }
 *   | { kind: "project-get", name: string, dir: string, json?: boolean }
 *   | { kind: "delegate", argv: string[] }} Plan
 */

/**
 * What `uno <argv>` does, without doing it.
 * @param {string[]} argv
 * @param {{ cwd: string, home: string }} where
 * @returns {Plan}
 */
export function planCommand(argv, where) {
  try {
    return plan(argv, where);
  } catch (error) {
    if (error instanceof UsageError) return { kind: "usage-error", message: error.message };
    throw error;
  }
}

/** First words this command answers itself; any other goes to the Uno API CLI. */
const OWN_COMMANDS = new Set(["status", "cleanup", "drive", "guide", "project", "mac"]);

/** @returns {Plan} */
function plan(/** @type {string[]} */ argv, /** @type {{ cwd: string, home: string }} */ where) {
  const [command, ...rest] = argv;
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    return { kind: "help" };
  }
  // Help flags inside our own commands only: `uno boxes create --help` is the API CLI's.
  if (OWN_COMMANDS.has(command) && (rest.includes("--help") || rest.includes("-h"))) {
    return { kind: "help" };
  }
  /** @param {Omit<Extract<Plan, { kind: "call" }>, "kind" | "timeoutMs" | "mayAsk"> & { timeoutMs?: number, mayAsk?: boolean }} call */
  const callPlan = (call) => /** @type {Plan} */ ({
    kind: "call",
    timeoutMs: CALL_TIMEOUT_MS,
    mayAsk: false,
    ...call,
  });

  switch (command) {
    case "status": {
      const { positionals, flags } = splitArgs(rest, [JSON_FLAG]);
      noPositionals(positionals, "uno status");
      return callPlan({ tool: "computer_status", args: {}, json: !!flags.json, render: "status" });
    }
    case "cleanup": {
      const { positionals, flags } = splitArgs(rest, [{ name: "apply", value: false }, JSON_FLAG]);
      noPositionals(positionals, "uno cleanup");
      return callPlan({
        tool: "computer_cleanup",
        args: flags.apply ? { apply: true } : {},
        json: !!flags.json,
        render: "cleanup",
        mayAsk: !!flags.apply,
      });
    }
    case "mac":
      return planMac(rest, where);
    case "guide": {
      const { positionals } = splitArgs(rest, []);
      if (positionals.length > 1) throw new UsageError("Usage: uno guide [topic]");
      return { kind: "guide", topic: positionals[0] ?? "overview" };
    }
    case "drive":
      return planDrive(rest, where, callPlan);
    case "project":
      return planProject(rest, where);
    default:
      // Not ours: the Uno API CLI's (`uno boxes list`, `uno git ...`), if installed.
      return { kind: "delegate", argv: [...argv] };
  }
}

/**
 * @param {string[]} argv
 * @param {{ cwd: string, home: string }} where
 * @param {(call: any) => Plan} callPlan
 * @returns {Plan}
 */
function planDrive(argv, where, callPlan) {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "ls":
    case "list": {
      const { positionals, flags } = splitArgs(rest, [JSON_FLAG]);
      if (positionals.length > 1) throw new UsageError("Usage: uno drive ls [folder]");
      const raw = driveKey(positionals[0] ?? "");
      return {
        kind: "drive-ls",
        folder: raw && !raw.endsWith("/") ? `${raw}/` : raw,
        json: !!flags.json,
      };
    }
    case "find": {
      const { positionals, flags } = splitArgs(rest, [
        { name: "smart", value: false },
        { name: "limit", value: true, short: "n" },
        JSON_FLAG,
      ]);
      const query = positionals.join(" ").trim();
      const limit = positiveInt(flags.limit, "-n");
      return callPlan({
        tool: "drive_find",
        args: {
          ...(query ? { query } : {}),
          ...(flags.smart ? { smart: true } : {}),
          ...(limit ? { limit: Math.min(limit, 200) } : {}),
        },
        json: !!flags.json,
        render: "find",
      });
    }
    case "put": {
      const { positionals, flags } = splitArgs(rest, [{ name: "to", value: true }, JSON_FLAG]);
      if (positionals.length === 0) {
        throw new UsageError("Usage: uno drive put <path...> [--to Folder/]");
      }
      const folder = typeof flags.to === "string" ? driveKey(flags.to) : "";
      return callPlan({
        tool: "drive_save",
        args: {
          paths: positionals.map((item) => absolutePath(item, where)),
          ...(folder ? { folder } : {}),
        },
        json: !!flags.json,
        render: "put",
        timeoutMs: TRANSFER_TIMEOUT_MS,
        mayAsk: true,
      });
    }
    case "get": {
      const { positionals, flags } = splitArgs(rest, [{ name: "to", value: true }, JSON_FLAG]);
      if (positionals.length === 0) {
        throw new UsageError("Usage: uno drive get <key...> [--to ~/dir]");
      }
      return callPlan({
        tool: "drive_get",
        args: {
          keys: positionals.map(driveKey),
          ...(typeof flags.to === "string" ? { folder: absolutePath(flags.to, where) } : {}),
        },
        json: !!flags.json,
        render: "get",
        timeoutMs: TRANSFER_TIMEOUT_MS,
        mayAsk: true,
      });
    }
    case "link":
    case "share": {
      const { positionals, flags } = splitArgs(rest, [{ name: "days", value: true }, JSON_FLAG]);
      if (positionals.length !== 1) throw new UsageError("Usage: uno drive link <key> [--days N]");
      const days = positiveInt(flags.days, "--days");
      if (days !== undefined && days > 90) throw new UsageError("--days can be at most 90.");
      return callPlan({
        tool: "drive_share_link",
        args: {
          key: driveKey(/** @type {string} */ (positionals[0])),
          ...(days ? { expiresInHours: days * 24 } : {}),
        },
        json: !!flags.json,
        render: "link",
        mayAsk: true,
      });
    }
    case undefined:
      throw new UsageError("Usage: uno drive ls|find|put|get|link ... (uno help)");
    default:
      throw new UsageError(`Unknown command "drive ${sub}". Run: uno help`);
  }
}

/**
 * `uno project ...`: git projects in the person's Uno cloud (git-remote-uno.mjs).
 * @param {string[]} argv
 * @param {{ cwd: string, home: string }} where
 * @returns {Plan}
 */
function planProject(argv, where) {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "ls":
    case "list": {
      const { positionals, flags } = splitArgs(rest, [JSON_FLAG]);
      noPositionals(positionals, "uno project ls");
      return { kind: "project-ls", json: !!flags.json };
    }
    case "sync":
    case "save": {
      const { positionals, flags } = splitArgs(rest, [{ name: "name", value: true }, JSON_FLAG]);
      if (positionals.length > 1) throw new UsageError("Usage: uno project sync [dir] [--name N]");
      const name = typeof flags.name === "string" ? projectName(flags.name) : null;
      return {
        kind: "project-sync",
        dir: absolutePath(positionals[0] ?? ".", where),
        name,
        ...(flags.json ? { json: true } : {}),
      };
    }
    case "get":
    case "clone": {
      const { positionals, flags } = splitArgs(rest, [JSON_FLAG]);
      if (positionals.length < 1 || positionals.length > 2) {
        throw new UsageError("Usage: uno project get <name> [dir]");
      }
      const name = projectName(/** @type {string} */ (positionals[0]));
      return {
        kind: "project-get",
        name,
        dir: absolutePath(positionals[1] ?? path.join(where.home, "projects", name), where),
        ...(flags.json ? { json: true } : {}),
      };
    }
    case undefined:
      throw new UsageError("Usage: uno project sync|get|ls ... (uno help)");
    default:
      throw new UsageError(`Unknown command "project ${sub}". Run: uno help`);
  }
}

function projectName(/** @type {string} */ raw) {
  const name = projectNameOf(raw);
  if (!name) {
    throw new UsageError(
      `"${raw}" can't be a project name: use a-z, 0-9, ".", "_", "-" (up to 64, starting with a letter or digit).`,
    );
  }
  return name;
}

function noPositionals(/** @type {string[]} */ positionals, /** @type {string} */ usage) {
  if (positionals.length > 0)
    throw new UsageError(`Usage: ${usage} (unexpected "${positionals[0]}")`);
}

// ── Bridge: one HTTP call to the Work daemon ────────────────────────────

/** A failure to print as is (exit 1). */
export class UnoCliError extends Error {}

/**
 * POST/GET over node:http — not fetch: undici gives up after 5 min without
 * response headers, and a call waiting for the person's Allow can take longer.
 * @param {{ url: string, method: "GET" | "POST", token: string, body?: unknown, timeoutMs: number }} input
 * @returns {Promise<{ status: number, text: string }>}
 */
function request(input) {
  const url = new URL(input.url);
  const transport = url.protocol === "https:" ? https : http;
  const payload = input.body === undefined ? undefined : JSON.stringify(input.body);
  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: input.method,
        headers: {
          ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
          accept: "application/json, text/plain, text/markdown",
          ...(payload === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(payload),
              }),
        },
      },
      (res) => {
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        res.on("error", reject);
      },
    );
    req.setTimeout(input.timeoutMs, () => {
      req.destroy(
        new UnoCliError(
          `Uno Work didn't answer in ${Math.round(input.timeoutMs / 60_000)} min. If it asked the person to Allow this, it may still be waiting.`,
        ),
      );
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * @param {string[]} rest
 * @param {{ cwd: string, home: string }} where
 * @returns {Plan}
 */
function planMac(rest, where) {
  const { flags, positionals } = splitArgs(rest, [
    { name: "pass", value: true },
    { name: "cwd", value: true },
    { name: "timeout", value: true },
    { name: "wait", value: true },
    { name: "stop", value: true },
    { name: "get", value: true },
    { name: "put", value: true },
    { name: "force", value: false },
  ]);
  const usage = new UsageError(
    'Usage: uno mac --pass P "<command>" [--cwd DIR] [--timeout SEC] | --wait ID | --stop ID | --get PATH [DEST] [--force] | --put FILE PATH [--force]',
  );
  if (typeof flags.pass !== "string" || !flags.pass.trim()) throw usage;
  const pass = flags.pass;
  const modes = [
    flags.wait !== undefined,
    flags.stop !== undefined,
    flags.get !== undefined,
    flags.put !== undefined,
  ].filter(Boolean).length;
  if (modes > 1) throw usage;
  if (flags.get !== undefined) {
    if (
      typeof flags.get !== "string" ||
      !flags.get.trim() ||
      flags.get.trim().endsWith("/") ||
      positionals.length > 1 ||
      flags.cwd !== undefined ||
      flags.timeout !== undefined
    ) {
      throw usage;
    }
    const remote = flags.get.trim();
    const base = path.posix.basename(remote);
    if (!base || base === "." || base === ".." || base === "~") throw usage;
    const rawDest = positionals[0];
    if (rawDest === undefined) {
      return {
        kind: "mac-get",
        pass,
        remote,
        dest: path.join(where.cwd, base),
        destIsDirHint: false,
        force: !!flags.force,
      };
    }
    const destIsDirHint = rawDest.endsWith("/") || rawDest.endsWith(path.sep);
    const resolvedDest = absolutePath(rawDest, where);
    return {
      kind: "mac-get",
      pass,
      remote,
      dest: destIsDirHint ? path.join(resolvedDest, base) : resolvedDest,
      destIsDirHint,
      force: !!flags.force,
    };
  }
  if (flags.put !== undefined) {
    if (
      typeof flags.put !== "string" ||
      !flags.put.trim() ||
      positionals.length !== 1 ||
      flags.cwd !== undefined ||
      flags.timeout !== undefined
    ) {
      throw usage;
    }
    const remote = /** @type {string} */ (positionals[0]).trim();
    if (!remote || remote.endsWith("/")) throw usage;
    return {
      kind: "mac-put",
      pass,
      local: absolutePath(flags.put, where),
      remote,
      force: !!flags.force,
    };
  }
  if (flags.force) throw usage;
  const back = flags.wait ?? flags.stop;
  if (back !== undefined) {
    if (
      typeof back !== "string" ||
      !back.trim() ||
      positionals.length > 0 ||
      flags.cwd !== undefined ||
      flags.timeout !== undefined
    ) {
      throw usage;
    }
    return {
      kind: "mac",
      stdin: false,
      body: { pass, ...(flags.wait === undefined ? { stop: back } : { wait: back }) },
    };
  }
  if (positionals.length !== 1) throw usage;
  const timeoutS = positiveInt(flags.timeout, "--timeout");
  return {
    kind: "mac",
    stdin: positionals[0] === "-",
    body: {
      pass,
      command: positionals[0],
      ...(typeof flags.cwd === "string" ? { cwd: flags.cwd } : {}),
      ...(timeoutS === undefined ? {} : { timeoutS }),
    },
  };
}

const MAC_PATH = "/api/internal/my-computer/bot";
const MAC_FILE_PATH = "/api/internal/my-computer/bot/file";
const MAC_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** As `timeout` says it: the command goes on, come back for its end. */
export const NOT_OVER = 75;

/** @param {{ env: NodeJS.ProcessEnv, home: string }} ctx */
function macDaemonUrl(ctx) {
  let url = ctx.env.UNO_WORK_BRIDGE_URL?.trim();
  if (!url) {
    // A bot's executor is no chat: Uno Work leaves its address here.
    try {
      url = JSON.parse(readFileSync(path.join(ctx.home, ".uno", "sdk", "daemon.json"), "utf8")).url;
    } catch {
      // Said below.
    }
  }
  if (typeof url !== "string" || !url) {
    throw new UnoCliError("Uno Work on this computer is too old for this, or isn't running.");
  }
  return url.replace(/\/+$/, "");
}

/** @param {Record<string, unknown>} body @param {{ env: NodeJS.ProcessEnv, home: string }} ctx */
async function onTheirComputer(body, ctx) {
  const url = macDaemonUrl(ctx);
  const reply = await request({
    url: `${url}${MAC_PATH}`,
    method: "POST",
    token: "",
    body,
    timeoutMs: 3 * 60_000,
  });
  try {
    return JSON.parse(reply.text);
  } catch {
    throw new UnoCliError(
      reply.status === 404
        ? "Uno Work on this computer is too old for this."
        : `Uno Work answered ${reply.status}.`,
    );
  }
}

/**
 * @param {Extract<Plan, { kind: "mac-get" }>} planned
 * @param {{ env: NodeJS.ProcessEnv, home: string }} ctx
 * @returns {Promise<{ out: string, err: string, code: number }>}
 */
async function macGetFile(planned, ctx) {
  let targetPath = planned.dest;
  if (!planned.destIsDirHint) {
    try {
      if (statSync(targetPath).isDirectory()) {
        targetPath = path.join(targetPath, path.posix.basename(planned.remote));
      }
    } catch {
      // Doesn't exist yet: targetPath is the destination file.
    }
  }
  let existing = null;
  try {
    existing = lstatSync(targetPath);
  } catch {
    // Not there yet.
  }
  if (existing !== null) {
    if (existing.isDirectory()) {
      throw new UnoCliError(`${targetPath} is a directory.`);
    }
    if (!planned.force) {
      throw new UnoCliError(`${targetPath} already exists (pass --force to overwrite).`);
    }
  }

  const baseUrl = macDaemonUrl(ctx);
  const url = new URL(`${baseUrl}${MAC_FILE_PATH}?path=${encodeURIComponent(planned.remote)}`);
  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${planned.pass}`,
          accept: "application/octet-stream, application/json",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.setEncoding("utf8");
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => {
            try {
              const parsed = JSON.parse(text);
              if (parsed && parsed.state === "refused") {
                resolve({
                  out: "",
                  err: `uno: ${parsed.message ?? "It didn't work."}\n`,
                  code: 126,
                });
                return;
              }
            } catch {
              // Not JSON.
            }
            reject(
              new UnoCliError(
                status === 404
                  ? "Uno Work on this computer is too old for this."
                  : `Uno Work answered ${status}.`,
              ),
            );
          });
          res.on("error", reject);
          return;
        }

        const dir = path.dirname(targetPath);
        try {
          mkdirSync(dir, { recursive: true });
        } catch (error) {
          res.destroy();
          reject(error);
          return;
        }
        const tmp = path.join(
          dir,
          `.uno-mac-get-${process.pid}-${randomBytes(6).toString("hex")}.tmp`,
        );
        const dropTmp = () => {
          try {
            unlinkSync(tmp);
          } catch {
            // Already removed.
          }
        };
        const ws = createWriteStream(tmp, { flags: "wx" });
        let bytes = 0;
        let settled = false;
        const fail = (/** @type {unknown} */ err) => {
          if (settled) return;
          settled = true;
          ws.destroy();
          res.destroy();
          dropTmp();
          reject(err);
        };
        const rawExpected = res.headers["content-length"];
        const expected =
          typeof rawExpected === "string" && /^\d+$/.test(rawExpected.trim())
            ? Number(rawExpected)
            : null;
        const redacted = res.headers["x-uno-redacted"] === "1";

        res.on("data", (/** @type {Buffer} */ chunk) => {
          bytes += chunk.length;
        });
        res.on("error", fail);
        ws.on("error", fail);
        res.pipe(ws);
        ws.on("finish", () => {
          if (settled) return;
          if (!res.complete || (expected !== null && bytes !== expected)) {
            fail(new UnoCliError("Transfer was interrupted before the file finished."));
            return;
          }
          try {
            if (planned.force) {
              renameSync(tmp, targetPath);
            } else {
              linkSync(tmp, targetPath);
              unlinkSync(tmp);
            }
          } catch (error) {
            dropTmp();
            const code = /** @type {{ code?: string }} */ (error)?.code;
            settled = true;
            if (code === "EEXIST") {
              reject(new UnoCliError(`${targetPath} already exists (pass --force to overwrite).`));
            } else {
              reject(error);
            }
            return;
          }
          settled = true;
          resolve({
            out: `${targetPath} (${formatBytes(bytes)})\n`,
            err: redacted ? "uno: secrets were redacted from this text file.\n" : "",
            code: 0,
          });
        });
      },
    );
    req.setTimeout(TRANSFER_TIMEOUT_MS, () => {
      req.destroy(new UnoCliError("File transfer timed out."));
    });
    req.on("error", reject);
    req.end();
  });
}

/**
 * @param {Extract<Plan, { kind: "mac-put" }>} planned
 * @param {{ env: NodeJS.ProcessEnv, home: string }} ctx
 * @returns {Promise<{ out: string, err: string, code: number }>}
 */
async function macPutFile(planned, ctx) {
  let st;
  try {
    st = statSync(planned.local);
  } catch {
    throw new UnoCliError(`No such file: ${planned.local}`);
  }
  if (!st.isFile()) {
    throw new UnoCliError(`${planned.local} is not a regular file.`);
  }
  if (st.size > MAC_MAX_FILE_BYTES) {
    throw new UnoCliError(
      `${planned.local} is ${formatBytes(st.size)}; up to 50 MB can be copied at once.`,
    );
  }

  const baseUrl = macDaemonUrl(ctx);
  const query = `path=${encodeURIComponent(planned.remote)}&force=${planned.force ? "1" : "0"}`;
  const url = new URL(`${baseUrl}${MAC_FILE_PATH}?${query}`);
  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    let responseStarted = false;
    /** @type {import("node:fs").ReadStream | null} */
    let rs = null;

    const req = transport.request(
      url,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${planned.pass}`,
          "content-type": "application/octet-stream",
          "content-length": String(st.size),
          accept: "application/json",
        },
      },
      (res) => {
        responseStarted = true;
        if (rs && !rs.destroyed) rs.destroy();
        const status = res.statusCode ?? 0;
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          try {
            const parsed = JSON.parse(text);
            if (status === 200 && parsed?.state === "done") {
              resolve({
                out: `${parsed.path ?? planned.remote} (${formatBytes(parsed.bytes ?? st.size)})\n`,
                err: "",
                code: 0,
              });
              return;
            }
            if (parsed?.state === "refused") {
              resolve({
                out: "",
                err: `uno: ${parsed.message ?? "It didn't work."}\n`,
                code: 126,
              });
              return;
            }
          } catch {
            // Not JSON.
          }
          reject(
            new UnoCliError(
              status === 404
                ? "Uno Work on this computer is too old for this."
                : `Uno Work answered ${status}.`,
            ),
          );
        });
        res.on("error", (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        });
      },
    );
    req.setTimeout(TRANSFER_TIMEOUT_MS, () => {
      if (rs && !rs.destroyed) rs.destroy();
      req.destroy(new UnoCliError("File transfer timed out."));
    });
    req.on("error", (err) => {
      if (rs && !rs.destroyed) rs.destroy();
      if (settled || responseStarted) return;
      settled = true;
      reject(err);
    });

    if (st.size === 0) {
      req.end();
      return;
    }
    rs = createReadStream(planned.local);
    rs.on("error", (err) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(err);
    });
    rs.pipe(req);
  });
}

/**
 * What the shell sees: the command's own output and exit code.
 * @param {any} answer
 * @returns {{ out: string, err: string, code: number }}
 */
export function macOutcome(answer) {
  if (answer?.state === "done") {
    const output = String(answer.output ?? "");
    const notes = [
      ...(answer.cutBytes > 0 ? [`uno: ${answer.cutBytes} bytes in the middle were cut.`] : []),
      ...(answer.timedOut
        ? ["uno: it ran out of time and was stopped (--timeout SEC, 1800 at most)."]
        : []),
    ];
    return {
      out: output === "" || output.endsWith("\n") ? output : `${output}\n`,
      err: notes.map((note) => `${note}\n`).join(""),
      code: answer.timedOut ? 124 : typeof answer.exitCode === "number" ? answer.exitCode : 1,
    };
  }
  if (answer?.state === "waiting") {
    return {
      out: "",
      err: `uno: it still runs there. Don't start it again: uno mac --pass <the same> --wait ${answer.id}\n`,
      code: NOT_OVER,
    };
  }
  if (answer?.state === "stopped") return { out: "Stopped.\n", err: "", code: 0 };
  return { out: "", err: `uno: ${answer?.message ?? "It didn't work."}\n`, code: 126 };
}

/** @param {NodeJS.ProcessEnv} env */
export function bridgeFromEnv(env) {
  const url = env.UNO_WORK_BRIDGE_URL?.trim();
  if (!url) throw new UnoCliError(NO_URL);
  const token = env.UNO_WORK_BRIDGE_TOKEN?.trim();
  if (!token) throw new UnoCliError(NO_TOKEN);
  return { url: url.replace(/\/+$/, ""), token };
}

/** @param {unknown} error */
function describeNetworkError(error, /** @type {string} */ url) {
  if (error instanceof UnoCliError) return error;
  const code = /** @type {{ code?: string }} */ (error)?.code;
  return new UnoCliError(
    `Can't reach Uno Work at ${url}${code ? ` (${code})` : ""}. Is Uno Work running?`,
  );
}

/**
 * Call one `uno-work` tool. Resolves with the tool's result (parsed JSON when
 * it is JSON), rejects with UnoCliError carrying the tool's own message.
 * @param {{ url: string, token: string }} bridge
 * @param {string} tool
 * @param {Record<string, unknown>} args
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<unknown>}
 */
export async function callTool(bridge, tool, args, options = {}) {
  const response = await request({
    url: `${bridge.url}${MCP_PATH}`,
    method: "POST",
    token: bridge.token,
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: args },
    },
    timeoutMs: options.timeoutMs ?? CALL_TIMEOUT_MS,
  }).catch((error) => {
    throw describeNetworkError(error, bridge.url);
  });
  /** @type {any} */
  let body = null;
  try {
    body = JSON.parse(response.text);
  } catch {
    // not JSON: reported below
  }
  if (response.status !== 200) {
    const message = body?.message ?? body?.error?.message ?? response.text.trim();
    throw new UnoCliError(message || `Uno Work answered HTTP ${response.status}.`);
  }
  if (body?.error) {
    const message = String(body.error.message ?? "Uno Work refused the call.");
    throw new UnoCliError(
      message.startsWith("Unknown tool:")
        ? `This Uno Work version has no ${tool} yet. Update Uno Work and try again.`
        : message,
    );
  }
  const result = body?.result;
  const text = Array.isArray(result?.content)
    ? result.content
        .filter((/** @type {any} */ part) => part?.type === "text")
        .map((/** @type {any} */ part) => String(part.text))
        .join("\n")
    : "";
  if (result?.isError) throw new UnoCliError(text || `${tool} failed.`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * @param {{ url: string, token: string }} bridge
 * @param {string} topic
 */
export async function fetchGuide(bridge, topic) {
  const response = await request({
    url: `${bridge.url}${GUIDE_PATH}/${encodeURIComponent(topic)}`,
    method: "GET",
    token: bridge.token,
    timeoutMs: 60_000,
  }).catch((error) => {
    throw describeNetworkError(error, bridge.url);
  });
  if (response.status !== 200) {
    throw new UnoCliError(response.text.trim() || `Uno Work answered HTTP ${response.status}.`);
  }
  return response.text;
}

// ── Output ──────────────────────────────────────────────────────────────

export function formatBytes(/** @type {unknown} */ bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value)) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

const gbOfMb = (/** @type {unknown} */ mb) => `${(Number(mb) / 1024).toFixed(1)} GB`;
const day = (/** @type {unknown} */ iso) => (typeof iso === "string" ? iso.slice(0, 10) : "");

/** @param {any} status */
export function renderStatus(status) {
  const lines = [];
  const box = status.unoCloudComputer;
  const head = [status.hostname, status.platform].filter(Boolean).join(" · ");
  lines.push(
    box
      ? `${head} · Uno cloud computer ${box.id} (${box.vcpu} vCPU, ${gbOfMb(box.ramMb)} RAM, ${box.diskGb} GB disk)`
      : head,
  );
  if (status.sleep?.note) lines.push(status.sleep.note);
  if (status.cpu) {
    lines.push(
      `CPU     ${status.cpu.usedPct ?? "?"}% of ${status.cpu.count} cores (load ${status.cpu.load1 ?? "?"})`,
    );
  }
  if (status.memoryMb) {
    const memory = status.memoryMb;
    lines.push(
      `Memory  ${gbOfMb(memory.used)} used of ${gbOfMb(memory.total)}, ${gbOfMb(memory.available)} available`,
    );
  }
  for (const disk of status.disks ?? []) {
    // usedPct comes from Uno Work (as df shows it); older versions don't send it.
    const used =
      typeof disk.usedPct === "number"
        ? disk.usedPct
        : disk.totalGb > 0
          ? Math.round((1 - disk.freeGb / disk.totalGb) * 100)
          : 0;
    lines.push(
      `Disk    ${disk.mount}: ${disk.freeGb} GB free of ${disk.totalGb} GB (${used}% used)`,
    );
  }
  const top = (status.topUsers ?? [])
    .slice(0, 5)
    .map((/** @type {any} */ user) => `${user.name} ${gbOfMb(user.memMb)}`);
  if (top.length > 0) lines.push(`Top     ${top.join(" · ")}`);
  if (status.apps) lines.push(`Apps    ${status.apps.total} (${status.apps.running} running)`);
  for (const note of status.notes ?? [])
    lines.push(`! ${typeof note === "string" ? note : JSON.stringify(note)}`);
  return lines.join("\n");
}

/** @param {any[]} files */
function renderFiles(files) {
  if (files.length === 0) return "(no files)";
  return files
    .map((file) => `${file.key}  ${formatBytes(file.size)}  ${day(file.modifiedAt)}`.trimEnd())
    .join("\n");
}

/** @param {any} listing a cloud_list folder listing */
export function renderListing(listing) {
  const lines = [
    ...(listing.folders ?? []).map((/** @type {any} */ folder) => folder.prefix),
    ...(listing.objects ?? []).map(
      (/** @type {any} */ file) =>
        `${file.key}  ${formatBytes(file.size)}  ${day(file.modifiedAt)}`,
    ),
  ];
  if (lines.length === 0) lines.push(`(empty: ${listing.prefix || "Uno Drive"})`);
  if (listing.truncated) lines.push("(more not shown)");
  return lines.join("\n");
}

/**
 * @param {Render} render
 * @param {any} result
 * @param {Record<string, any>} args the tool's arguments
 */
export function renderResult(render, result, args) {
  if (typeof result === "string") return result;
  switch (render) {
    case "status":
      return renderStatus(result);
    case "find":
      return renderFiles(result.files ?? []);
    case "put": {
      const folder = args.folder ? String(args.folder).replace(/\/?$/, "/") : "";
      const lines = [
        `Saved ${result.files} file(s), ${formatBytes(result.bytes)}, to Uno Drive ${folder || "/"}`,
        ...(args.paths ?? []).map(
          (/** @type {string} */ item) => `  ${folder}${path.basename(item)}`,
        ),
      ];
      for (const skip of result.skipped ?? []) lines.push(`skipped ${skip.name}: ${skip.reason}`);
      return lines.join("\n");
    }
    case "get": {
      const lines = [
        `Copied ${result.files} file(s), ${formatBytes(result.bytes)}, to ${result.folder}`,
      ];
      for (const landed of result.paths ?? []) lines.push(`  ${landed}`);
      for (const skip of result.skipped ?? []) lines.push(`skipped ${skip.name}: ${skip.reason}`);
      return lines.join("\n");
    }
    case "link":
      return `${result.url}\n(expires ${result.expiresAt ?? "?"})`;
    default:
      return JSON.stringify(result, null, 2);
  }
}

// ── The other `uno`: the Uno API CLI ────────────────────────────────────

/** @param {string} file */
function realOrNull(file) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

/** Our launcher, a copy of it, or this very file under another name. */
function isOurs(/** @type {string} */ file, /** @type {string | null} */ real) {
  if (real && real === realOrNull(fileURLToPath(import.meta.url))) return true;
  let fd;
  try {
    fd = openSync(file, "r");
    const head = Buffer.alloc(512);
    const read = readSync(fd, head, 0, head.length, 0);
    return head.subarray(0, read).toString("utf8").includes(LAUNCHER_MARKER);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The first executable `uno` on PATH that isn't this command: skips our bin
 * folders (compared by realpath) and any file that is our launcher.
 * @param {{ pathValue: string | undefined, skipDirs: string[] }} input
 * @returns {string | null}
 */
export function findOtherUno(input) {
  const skip = new Set(input.skipDirs.map(realOrNull).filter(Boolean));
  for (const dir of (input.pathValue ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const realDir = realOrNull(dir);
    if (!realDir || skip.has(realDir)) continue;
    const file = path.join(dir, "uno");
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, fsConstants.X_OK);
    } catch {
      continue;
    }
    if (isOurs(file, realOrNull(file))) continue;
    return file;
  }
  return null;
}

/**
 * Run the other `uno` with the same argv, stdio and env; resolves with its
 * exit code (a signal → 128 + its number).
 * @param {string} file
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<number>}
 */
export function runOtherUno(file, argv, env) {
  return new Promise((resolve) => {
    const child = spawn(file, argv, { stdio: "inherit", env: { ...env, [DELEGATED_ENV]: "1" } });
    /** @type {NodeJS.Signals[]} */
    const forwarded = ["SIGINT", "SIGTERM", "SIGHUP"];
    const forward = (/** @type {NodeJS.Signals} */ signal) => child.kill(signal);
    for (const signal of forwarded) process.on(signal, forward);
    const done = (/** @type {number} */ code) => {
      for (const signal of forwarded) process.off(signal, forward);
      resolve(code);
    };
    child.on("error", (error) => {
      process.stderr.write(`uno: couldn't run ${file}: ${error.message}\n`);
      done(127);
    });
    child.on("exit", (code, signal) =>
      done(signal ? 128 + (osConstants.signals[signal] ?? 0) : (code ?? 1)),
    );
  });
}

// ── Projects: git in the person's Uno cloud ─────────────────────────────

/** Where git-remote-uno sits next to us (~/.uno/sdk/bin), or null (a checkout). */
function helperBinDir() {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
  try {
    accessSync(path.join(dir, "git-remote-uno"), fsConstants.X_OK);
    return dir;
  } catch {
    return null;
  }
}

/** The environment git runs with: our helper findable even off agents' PATH. */
export function projectGitEnv(/** @type {NodeJS.ProcessEnv} */ env) {
  const dir = helperBinDir();
  const entries = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  if (!dir || entries.includes(dir)) return env;
  return { ...env, PATH: [dir, ...entries].join(path.delimiter) };
}

/**
 * git with the terminal: its own progress and messages go straight to the person.
 * @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv }} options
 * @returns {Promise<number>}
 */
function gitAloud(args, options) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd: options.cwd, env: options.env, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/** @param {string | null} iso */
function when(iso) {
  return iso ? iso.replace("T", " ").slice(0, 16) : "?";
}

/**
 * True when the cloud's history shares a commit with HEAD here. Only the
 * cloud's HEAD branch is looked at (one ref, bounded): when its tip isn't
 * here yet it is fetched into a scratch ref, always dropped after.
 * @param {string} name
 * @param {import("./git-remote-uno.mjs").RemoteState} state
 * @param {{ cwd: string, env: NodeJS.ProcessEnv }} at
 */
async function sharesHistory(name, state, at) {
  const run = (/** @type {string[]} */ args, input = "") => git(args, { ...at, input });
  const ref =
    (state.head && state.refs[state.head] ? state.head : null) ??
    Object.keys(state.refs).find((candidate) => candidate.startsWith("refs/heads/")) ??
    Object.keys(state.refs)[0];
  const tip = ref ? state.refs[ref] : undefined;
  if (!ref || !tip) return true;
  const here = await run(["cat-file", "-e", tip]);
  if (here.code === 0) return (await run(["merge-base", "HEAD", tip])).code === 0;
  const scratch = `refs/uno-check/${process.pid}`;
  try {
    const fetched = await run(["fetch", "--no-tags", "-q", `uno::${name}`, `+${ref}:${scratch}`]);
    if (fetched.code !== 0) {
      throw new UnoGitError(
        `Couldn't read "${name}" from your Uno cloud: ${fetched.stderr.trim()}`,
      );
    }
    return (await run(["merge-base", "HEAD", scratch])).code === 0;
  } finally {
    await run(["update-ref", "-d", scratch]);
  }
}

/**
 * @param {Extract<Plan, { kind: "project-sync" }>} planned
 * @param {{ env: NodeJS.ProcessEnv, home: string }} ctx
 */
async function projectSync(planned, ctx) {
  const env = projectGitEnv(ctx.env);
  const top = await git(["rev-parse", "--show-toplevel"], { cwd: planned.dir, env });
  // A folder without git, or a caller that wants the result (the daemon, an
  // agent): the sync engine — the same one "On all my computers" runs.
  if (top.code !== 0 || planned.json) {
    return syncOutcome(
      await syncProject({ dir: planned.dir, name: planned.name }, { home: ctx.home, env: ctx.env }),
      planned.json,
      (result) =>
        `Saved to your Uno cloud as ${result.name}. On another computer: uno project get ${result.name}`,
    );
  }
  const at = { cwd: top.stdout.trim(), env };
  const remote = await git(["remote", "get-url", "uno"], at);
  const hasRemote = remote.code === 0;
  /** @type {string | null} */
  let name;
  if (hasRemote) {
    const url = remote.stdout.trim();
    name = url.startsWith("uno::") ? (addressOf(url)?.name ?? null) : null;
    if (!name)
      throw new UnoCliError(`The git remote "uno" here points to ${url}, not to the Uno cloud.`);
    if (planned.name && planned.name !== name) {
      throw new UnoCliError(
        `This project already syncs as "${name}". To rename it: git remote set-url uno uno::${planned.name}`,
      );
    }
  } else {
    name = planned.name ?? slugName(path.basename(at.cwd));
    if (!name) throw new UnoCliError("Pick a name for it: uno project sync --name <name>");
  }
  if ((await git(["rev-parse", "--verify", "--quiet", "HEAD"], at)).code !== 0) {
    throw new UnoCliError(
      'Nothing to save yet: commit first (git add -A && git commit -m "First version").',
    );
  }
  const branch = (await git(["symbolic-ref", "--quiet", "--short", "HEAD"], at)).stdout.trim();
  if (!branch) throw new UnoCliError("Switch to a branch first (git switch -c main).");
  if (!hasRemote) {
    const state = await readRemote(openStorage({ home: ctx.home, env: ctx.env }), name);
    if (Object.keys(state.refs).length > 0 && !(await sharesHistory(name, state, at))) {
      throw new UnoCliError(
        `"${name}" in the Uno cloud is a different project. Save this one under another name: uno project sync --name ${name}-2`,
      );
    }
    const added = await git(["remote", "add", "uno", `uno::${name}`], at);
    if (added.code !== 0) throw new UnoCliError(`git remote add failed: ${added.stderr.trim()}`);
  }
  if ((await gitAloud(["push", "-u", "uno", branch], at)) !== 0) {
    throw new UnoCliError(
      `Not saved. If git says "rejected", the Uno cloud has newer changes (from another computer): git pull uno ${branch}, then uno project sync again.`,
    );
  }
  if ((await git(["tag", "--list"], at)).stdout.trim()) {
    if ((await gitAloud(["push", "uno", "--tags"], at)) !== 0) {
      throw new UnoCliError("The branch is saved, but some tags weren't (see above).");
    }
  }
  return `Saved to your Uno cloud as ${name}. On another computer: uno project get ${name}`;
}

/**
 * @param {Extract<Plan, { kind: "project-get" }>} planned
 * @param {{ env: NodeJS.ProcessEnv, home: string }} ctx
 */
async function projectGet(planned, ctx) {
  const existed = ((await readdir(planned.dir).catch(() => null)) ?? []).length > 0;
  return syncOutcome(
    await getProject({ name: planned.name, dir: planned.dir }, { home: ctx.home, env: ctx.env }),
    planned.json,
    (result) =>
      existed
        ? `${result.dir} is up to date with your Uno cloud.`
        : `Ready in ${result.dir}. Save changes back from there with: uno project sync`,
  );
}

/**
 * What a sync says: JSON as is (--json), else a line for the person; a
 * failure is thrown so the exit code says it too.
 * @param {import("./uno-sync.mjs").SyncResult} result
 * @param {boolean | undefined} json
 * @param {(result: import("./uno-sync.mjs").SyncResult) => string} done
 */
function syncOutcome(result, json, done) {
  if (json) {
    if (!result.ok) process.exitCode = 1;
    return JSON.stringify(result, null, 2);
  }
  if (!result.ok) throw new UnoCliError(result.message);
  if (result.state === "conflict" || result.state === "empty" || result.held.length > 0) {
    return result.message;
  }
  const extra = /stay on this computer until/.test(result.message) ? ` ${result.message}` : "";
  return `${done(result)}${extra}`;
}

/**
 * @param {Extract<Plan, { kind: "project-ls" }>} planned
 * @param {{ env: NodeJS.ProcessEnv, home: string }} ctx
 */
async function projectList(planned, ctx) {
  const projects = await listProjects(openStorage({ home: ctx.home, env: ctx.env }));
  if (planned.json) return JSON.stringify(projects, null, 2);
  if (projects.length === 0) return "(no projects yet: run uno project sync in a git project)";
  return projects
    .map((project) =>
      [
        project.name,
        `saved ${when(project.updatedAt)}`,
        project.updatedBy?.hostname ? `from ${project.updatedBy.hostname}` : "",
      ]
        .filter(Boolean)
        .join("  "),
    )
    .join("\n");
}

// ── Run ─────────────────────────────────────────────────────────────────

/**
 * `uno <argv>`: prints, sets process.exitCode (0 ok, 1 failed, 2 usage).
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, home?: string }} [options]
 */
export async function run(argv, options = {}) {
  const env = options.env ?? process.env;
  const planned = planCommand(argv, {
    cwd: options.cwd ?? process.cwd(),
    home: options.home ?? homedir(),
  });
  if (planned.kind === "help") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (planned.kind === "usage-error") {
    process.stderr.write(`uno: ${planned.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (planned.kind === "delegate") {
    const home = options.home ?? homedir();
    const other = env[DELEGATED_ENV]
      ? null
      : findOtherUno({
          pathValue: env.PATH,
          skipDirs: [
            path.join(home, ".uno", "sdk", "bin"),
            ...(process.argv[1] ? [path.dirname(process.argv[1])] : []),
          ],
        });
    if (!other) {
      process.stderr.write(
        `uno: Unknown command "${planned.argv[0]}". Run: uno help\n${UNO_API_CLI_HINT}\n`,
      );
      process.exitCode = 2;
      return;
    }
    process.exitCode = await runOtherUno(other, planned.argv, env);
    return;
  }
  if (
    planned.kind === "project-ls" ||
    planned.kind === "project-sync" ||
    planned.kind === "project-get"
  ) {
    const ctx = { env, home: options.home ?? homedir() };
    try {
      const out =
        planned.kind === "project-ls"
          ? await projectList(planned, ctx)
          : planned.kind === "project-sync"
            ? await projectSync(planned, ctx)
            : await projectGet(planned, ctx);
      process.stdout.write(`${out}\n`);
    } catch (error) {
      if (!(error instanceof UnoCliError || error instanceof UnoGitError)) throw error;
      process.stderr.write(`uno: ${error.message}\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (planned.kind === "mac" || planned.kind === "mac-get" || planned.kind === "mac-put") {
    try {
      const ctx = { env, home: options.home ?? homedir() };
      const said =
        planned.kind === "mac-get"
          ? await macGetFile(planned, ctx)
          : planned.kind === "mac-put"
            ? await macPutFile(planned, ctx)
            : macOutcome(
                await onTheirComputer(
                  planned.stdin
                    ? { ...planned.body, command: readFileSync(0, "utf8") }
                    : planned.body,
                  ctx,
                ),
              );
      process.stdout.write(said.out);
      process.stderr.write(said.err);
      process.exitCode = said.code;
    } catch (error) {
      process.stderr.write(`uno: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    return;
  }
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hint;
  try {
    const bridge = bridgeFromEnv(env);
    if (planned.kind === "guide") {
      process.stdout.write(await fetchGuide(bridge, planned.topic));
      return;
    }
    if (planned.kind === "drive-ls") {
      const drive = /** @type {any} */ (await callTool(bridge, "drive_find", { limit: 1 }));
      const listing = await callTool(bridge, "cloud_list", {
        bucketId: drive.bucketId,
        ...(planned.folder ? { prefix: planned.folder } : {}),
      });
      process.stdout.write(
        `${planned.json ? JSON.stringify(listing, null, 2) : renderListing(listing)}\n`,
      );
      return;
    }
    if (planned.mayAsk) {
      hint = setTimeout(() => {
        process.stderr.write(
          "Waiting for Uno Work (it may be asking the person to Allow this)...\n",
        );
      }, WAITING_HINT_MS);
    }
    const result = await callTool(bridge, planned.tool, planned.args, {
      timeoutMs: planned.timeoutMs,
    });
    const out = planned.json
      ? typeof result === "string"
        ? result
        : JSON.stringify(result, null, 2)
      : renderResult(planned.render, result, planned.args);
    process.stdout.write(`${out}\n`);
  } catch (error) {
    if (!(error instanceof UnoCliError)) throw error;
    process.stderr.write(`uno: ${error.message}\n`);
    process.exitCode = 1;
  } finally {
    if (hint) clearTimeout(hint);
  }
}

function invokedDirectly() {
  try {
    return (
      !!process.argv[1] &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) await run(process.argv.slice(2));
