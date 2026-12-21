/**
 * What it means that Claude Code or Codex ended before it did anything: is
 * this build broken, or was it the computer, the person, the sign-in?
 *
 * Only two things speak against a build: it doesn't know an argument Work
 * starts it with, or the system can't run the file / it crashes by itself.
 * Memory, disk, a signal from outside, a limit, a lost sign-in and a model's
 * error say nothing about it.
 *
 * And what follows in real chats ({@link noteAgentCliLaunch}): the check
 * before a switch (agentCliProbe.ts) doesn't see everything, so when the first
 * starts of a new copy fail twice in a row, Work goes back to the version
 * before it and doesn't install that one again.
 *
 * @module agentCli/agentCliFaults
 */
import * as nodePath from "node:path";

import {
  agentCliDir,
  type AgentCliKind,
  type AgentCliState,
  agentCliVersionDir,
  readAgentCliState,
  rememberBad,
  writeAgentCliState,
} from "./agentCliStore.ts";

/** Out of memory, processes, files or disk. */
const COMPUTER_ERRORS =
  /no space left|disk (?:is )?full|disk quota|cannot allocate memory|out of memory|resource temporarily unavailable|too many open files|text file busy|\b(?:ENOSPC|EDQUOT|ENOMEM|EMFILE|ENFILE|EAGAIN|ETXTBSY)\b/iu;

/**
 * Signals a program only gets from its own mistake. Not SIGABRT, SIGTRAP and
 * SIGBUS: that is also how a runtime ends when memory or the disk ran out.
 */
const CRASH_SIGNALS: ReadonlySet<string> = new Set(["SIGSEGV", "SIGILL", "SIGFPE", "SIGSYS"]);

/** The Agent SDK's and Effect's words for a process that a signal ended. */
const ENDED_BY_SIGNAL = /signal:? ['"]?(SIG[A-Z0-9]+)/u;

const UNKNOWN_ARGUMENT =
  /error: (?:unknown option|unexpected argument|unrecognized subcommand|unknown command) ['"]([^'"]+)['"]/iu;

const CANNOT_RUN =
  /exec format error|\bENOEXEC\b|bad cpu type|error while loading shared libraries|GLIBC\S* not found|library not loaded|binary does not match/iu;

export function isCrashSignal(signal: string): boolean {
  return CRASH_SIGNALS.has(signal);
}

/** The computer stopped it, not the build: no memory, no disk, or killed from outside. */
export function isComputerFault(text: string): boolean {
  if (COMPUTER_ERRORS.test(text)) return true;
  const signal = ENDED_BY_SIGNAL.exec(text)?.[1];
  return signal !== undefined && !isCrashSignal(signal);
}

/** An error with everything it was caused by, as one text. */
export function errorText(error: unknown): string {
  const parts: string[] = [];
  let current = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current !== "object") {
      parts.push(String(current));
      break;
    }
    const { message, code, cause } = current as {
      readonly message?: unknown;
      readonly code?: unknown;
      readonly cause?: unknown;
    };
    if (typeof message === "string") parts.push(message);
    if (typeof code === "string") parts.push(code);
    current = cause;
  }
  return parts.join("\n");
}

/**
 * Why this build doesn't start, or null when the text says anything else.
 * `personFlags`: arguments the person added in Settings — not knowing those
 * is not the build's fault.
 */
export function buildFault(text: string, personFlags: ReadonlyArray<string> = []): string | null {
  if (isComputerFault(text)) return null;
  const unknown = UNKNOWN_ARGUMENT.exec(text);
  if (unknown) {
    const name = unknown[1]!.split("=")[0]!.replace(/^-+/u, "");
    return personFlags.some((flag) => flag.replace(/^-+/u, "") === name) ? null : unknown[0];
  }
  const signal = ENDED_BY_SIGNAL.exec(text)?.[1];
  if (signal !== undefined) return `crashed with ${signal}`;
  return CANNOT_RUN.exec(text)?.[0] ?? null;
}

/* ------------------------------------------------------------------ *
 * Real chats
 * ------------------------------------------------------------------ */

const FAULTS_TO_GO_BACK = 2;

/** Our own copy and the way it was started → how that went since this daemon runs. */
const launches = new Map<string, { started: boolean; faults: number }>();

export function resetAgentCliLaunchesForTest(): void {
  launches.clear();
}

/** The version, when `executable` is one of Work's own copies. */
export function ownVersionOf(
  kind: AgentCliKind,
  executable: string,
  root?: string,
): string | undefined {
  const versions = `${nodePath.dirname(agentCliVersionDir(agentCliDir(kind, root), "0"))}${nodePath.sep}`;
  return executable.startsWith(versions)
    ? executable.slice(versions.length).split(nodePath.sep)[0]
    : undefined;
}

/** Without `version`: the one before it becomes the active one. */
function goBackFrom(state: AgentCliState, version: string, reason: string): AgentCliState {
  const { active, previous, ...rest } = state;
  const [first, second] = [active, previous].filter(
    (record) => record !== undefined && record.version !== version,
  );
  return {
    ...rest,
    ...(first ? { active: first } : {}),
    ...(second ? { previous: second } : {}),
    bad: rememberBad(state.bad, version, reason),
  };
}

/**
 * How the start of a chat went: `fault` is {@link buildFault}'s answer, null
 * when the CLI came up. Answers the version Work went away from, if this was
 * the start that decided it.
 *
 * Once a version came up it is not judged here any more: whatever goes wrong
 * later is about that chat. The person's own CLI is never judged.
 *
 * `mode`: starts with different arguments are counted apart. A new chat that
 * fails is tried again as a continued one, and that working says nothing
 * about the arguments of a new one.
 */
export function noteAgentCliLaunch(
  kind: AgentCliKind,
  executable: string,
  fault: string | null,
  options: { readonly mode?: string; readonly root?: string } = {},
): string | null {
  const { mode = "", root } = options;
  const version = ownVersionOf(kind, executable, root);
  if (version === undefined) return null;
  const key = `${executable}\0${mode}`;
  const launch = launches.get(key) ?? { started: false, faults: 0 };
  launches.set(key, launch);
  if (fault === null) launch.started = true;
  if (launch.started) return null;
  launch.faults += 1;
  if (launch.faults < FAULTS_TO_GO_BACK) return null;
  const dir = agentCliDir(kind, root);
  // Read and written in one go, like the updater's own changes; it reads the
  // file again before each of them, so its lock is not needed here.
  try {
    writeAgentCliState(
      dir,
      goBackFrom(
        readAgentCliState(dir),
        version,
        `does not start in chats: ${fault}`.slice(0, 300),
      ),
    );
  } catch {
    // A full disk or no rights: the chat still has to end with its own error,
    // so nothing is thrown at it. The next failed start tries again.
    return null;
  }
  return version;
}
