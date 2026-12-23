/**
 * Open requests to the person, kept across a daemon restart
 * (`<stateDir>/person-asks.json`, owner-only): which one the console knows
 * under which id, how far the console's decisions were read, and — for a tool
 * call whose turn already ended — what to run when the person allows it.
 *
 * @module personAsks/askStore
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as nodePath from "node:path";

import type { AskFinalStatus, AskKind, AskParent, AskTelegram } from "./consoleClient.ts";

export const PERSON_ASKS_FILE = "person-asks.json";

/** A tool call's arguments larger than this are not kept: such a call can't be run after a restart. */
export const MAX_REPLAY_ARGS_CHARS = 256 * 1024;

/** What the daemon needs to run an allowed `uno-work` call after a restart. */
export interface AskReplay {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly cwd: string | null;
}

/** A request of a `uno-work` tool: everything its card and Inbox row need again. */
export interface AskToolCall {
  readonly tool: string;
  readonly title: string;
  readonly detail: string | null;
  readonly sensitive: boolean;
  readonly askerName: string;
  readonly inboxItemId: string | null;
  readonly replay: AskReplay | null;
  /** The call already returned "waiting": its turn is over, the answer runs it. */
  readonly queued: boolean;
}

/** An allowed call that is running now: a restart must not run it a second time. */
export interface RunningCall {
  readonly key: string;
  readonly threadId: string;
  readonly title: string;
}

export interface AskRemote {
  readonly id: string;
  readonly consoleUrl: string | null;
  readonly telegram: AskTelegram;
  /** Which sign-in filed it: a laptop signed in again is another computer there. */
  readonly callerKey: string;
}

export interface AskRecord {
  /** The request's id on this computer (the bridge's or the harness's). */
  readonly key: string;
  readonly source: "tool" | "harness";
  /** `request_id` at the console: random, never reused for another text. */
  readonly requestId: string;
  readonly kind: AskKind;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly title: string;
  readonly detail: string;
  readonly openPath: string | null;
  readonly parent: AskParent | null;
  readonly sentByOwnBot: boolean;
  readonly lang: "ru" | "en";
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  /** A filing was tried: the console may know it even when no answer came back. */
  readonly tried: boolean;
  readonly remote: AskRemote | null;
  /** Answered elsewhere, not handed to the caller yet. */
  readonly decision: AskFinalStatus | null;
  /** Answered here; the console still has to hear it. */
  readonly settle: AskFinalStatus | null;
  readonly call: AskToolCall | null;
}

export interface AskStoreState {
  readonly rev: number;
  readonly asks: ReadonlyArray<AskRecord>;
  readonly running: ReadonlyArray<RunningCall>;
}

const EMPTY: AskStoreState = { rev: 0, asks: [], running: [] };

/** A restart after a long pause still tells the chat; anything older is dropped silently. */
const FORGET_AFTER_MS = 7 * 24 * 3_600_000;

const isRecord = (value: unknown): value is AskRecord => {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Partial<Record<keyof AskRecord, unknown>>;
  return (
    typeof raw.key === "string" &&
    (raw.source === "tool" || raw.source === "harness") &&
    typeof raw.requestId === "string" &&
    (raw.kind === "approval" || raw.kind === "question") &&
    typeof raw.threadId === "string" &&
    typeof raw.title === "string" &&
    typeof raw.createdAtMs === "number" &&
    typeof raw.expiresAtMs === "number"
  );
};

const isRunning = (value: unknown): value is RunningCall => {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Partial<Record<keyof RunningCall, unknown>>;
  return (
    typeof raw.key === "string" && typeof raw.threadId === "string" && typeof raw.title === "string"
  );
};

export function parseAskStore(raw: unknown, nowMs: number): AskStoreState {
  if (typeof raw !== "object" || raw === null) return EMPTY;
  const { rev, asks, running } = raw as Partial<Record<keyof AskStoreState, unknown>>;
  return {
    running: Array.isArray(running) ? running.filter(isRunning) : [],
    rev: typeof rev === "number" && Number.isFinite(rev) && rev >= 0 ? rev : 0,
    asks: Array.isArray(asks)
      ? asks.filter(isRecord).filter((ask) => nowMs - ask.expiresAtMs < FORGET_AFTER_MS)
      : [],
  };
}

export interface AskStore {
  readonly load: () => Promise<AskStoreState>;
  /** Writes are queued: the last state wins, a half-written file never does. */
  readonly save: (state: AskStoreState) => Promise<void>;
}

export function makeFileAskStore(stateDir: string, now: () => number = Date.now): AskStore {
  const file = nodePath.join(stateDir, PERSON_ASKS_FILE);
  let tail: Promise<void> = Promise.resolve();
  let hasFile = false;
  return {
    load: async () => {
      try {
        const state = parseAskStore(JSON.parse(await fs.readFile(file, "utf8")), now());
        hasFile = true;
        return state;
      } catch {
        return EMPTY;
      }
    },
    save: (state) => {
      tail = tail.then(async () => {
        // Nothing was ever asked here: no empty file for it.
        const empty = state.asks.length === 0 && state.running.length === 0;
        if (!hasFile && empty && state.rev === 0) return;
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          await fs.mkdir(stateDir, { recursive: true });
          await fs.writeFile(temp, JSON.stringify({ version: 1, ...state }), { mode: 0o600 });
          await fs.rename(temp, file);
          hasFile = true;
        } catch {
          // A full disk must not lose the request itself: it stays in memory.
          await fs.rm(temp, { force: true }).catch(() => undefined);
        }
      });
      return tail;
    },
  };
}
