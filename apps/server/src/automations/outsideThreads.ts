/**
 * Chats that hold a stranger's text: a site visitor's form or a webhook's body
 * that came in Ask mode. The text stays in the chat's context after the run,
 * so from then on the chat's `uno-work` tools ask first, except the few that
 * only read this computer or tell the person (`outsideTextAsks`,
 * `unoWork/policy.ts`) — whatever mode the chat is put back in.
 *
 * A file in the state dir: a restart in the middle of a run must not open the
 * gate. It fails closed: a file that can't be read gates every chat and is
 * left as it is until someone repairs it, and a mark that can't be written
 * stops the run. The console caps outside runs at 100 a day, so the last 50,000
 * chats are over a year of them.
 *
 * Only the person lifts a mark (`unmark`): "Trust this chat" in the chat,
 * through an owner-session route (`automations/http.ts`), never a tool or an
 * agent's token — the text the gate is for must not be able to open it. A
 * file that can't be read stays as it is: every chat keeps asking.
 *
 * A second, narrower mark sits beside it (Misha 23.12): the chat's agent has
 * read a letter someone sent. Only what goes out asks there (`letterAsks`,
 * `unoWork/policy.ts`); the rest works as the chat's mode allows. The mark goes
 * along when such a chat starts or messages another one, and the same "Trust
 * this chat" lifts it until the next letter.
 *
 * @module automations/outsideThreads
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";

import { Context, Effect, Layer } from "effect";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../config.ts";

export const OUTSIDE_THREADS_FILE = "automations-outside-threads.json";
export const OUTSIDE_THREADS_KEEP = 50_000;

export interface OutsideThreadsShape {
  readonly has: (threadId: string) => Effect.Effect<boolean>;
  readonly mark: (threadId: string) => Effect.Effect<void>;
  /** The same, for a chat where a group's members write ({@link OutsideMark}). */
  readonly markMembers: (threadId: string) => Effect.Effect<void>;
  /** The chat has read someone's letter: what goes out of it asks first. */
  readonly hasLetters: (threadId: string) => Effect.Effect<boolean>;
  readonly markLetters: (threadId: string) => Effect.Effect<void>;
  /** Some chat here has read someone's letter. Absent: none is known to. */
  readonly anyLetters?: Effect.Effect<boolean>;
  /**
   * The person trusts the chat again. Same write as `mark`; a write that
   * fails keeps the mark. Nothing changes while the file can't be read.
   */
  readonly unmark: (threadId: string) => Effect.Effect<void>;
}

export class OutsideThreads extends Context.Service<OutsideThreads, OutsideThreadsShape>()(
  "t3/automations/OutsideThreads",
) {}

/** Ids from the file (the last `keep`), or none. */
export function parseOutsideThreads(raw: unknown, keep = OUTSIDE_THREADS_KEEP): string[] {
  const ids =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["threads"] : null;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === "string" && id !== "").slice(-keep);
}

export const makeOutsideThreads = (file: string, keep = OUTSIDE_THREADS_KEEP) =>
  Effect.gen(function* () {
    const read = yield* Effect.promise(async () => {
      try {
        const raw: unknown = JSON.parse(await fs.readFile(file, "utf8"));
        const shaped = typeof raw === "object" && raw !== null && "threads" in raw;
        return { ids: parseOutsideThreads(raw, keep), unreadable: !shaped };
      } catch (error) {
        const missing = (error as { code?: string }).code === "ENOENT";
        return { ids: [] as string[], unreadable: !missing };
      }
    });
    const { ids } = read;
    const { unreadable } = read;
    if (unreadable) {
      yield* Effect.logError("outside threads file unreadable: every chat asks first").pipe(
        Effect.annotateLogs({ file }),
      );
    }
    const set = new Set(ids);
    const lock = yield* Semaphore.make(1);
    /** Writes `next` (tmp + rename), then takes it as the list. */
    const save = (next: string[]) =>
      Effect.gen(function* () {
        const snapshot = JSON.stringify({ threads: next });
        yield* Effect.promise(async () => {
          await fs.mkdir(path.dirname(file), { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          await fs.writeFile(tmp, snapshot, { mode: 0o600 });
          await fs.rename(tmp, file);
        });
        ids.splice(0, ids.length, ...next);
        set.clear();
        for (const id of next) set.add(id);
      });
    const add = (marks: ReadonlyArray<string>) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const missing = marks.filter((mark) => !set.has(mark));
          if (missing.length === 0 || unreadable) return;
          yield* save([...ids, ...missing].slice(-keep));
        }),
      );
    const shape: OutsideThreadsShape = {
      has: (threadId) => Effect.sync(() => unreadable || set.has(threadId)),
      mark: (threadId) => add([threadId]),
      markMembers: (threadId) => add([membersMark(threadId), threadId]),
      hasLetters: (threadId) => Effect.sync(() => unreadable || set.has(lettersMark(threadId))),
      markLetters: (threadId) => add([lettersMark(threadId)]),
      anyLetters: Effect.sync(() => unreadable || ids.some((id) => id.startsWith(lettersMark("")))),
      unmark: (threadId) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            const lifted = new Set([threadId, membersMark(threadId), lettersMark(threadId)]);
            if (unreadable || !ids.some((id) => lifted.has(id))) return;
            yield* save(ids.filter((id) => !lifted.has(id)));
          }),
        ),
    };
    return shape;
  });

/** Beside a chat's id in the list: people of a messenger group write in that chat. */
const membersMark = (threadId: string) => `members:${threadId}`;

/** Alone in the list (no plain id): an older daemon reads it as an unmarked chat. */
const lettersMark = (threadId: string) => `letters:${threadId}`;

/**
 * Work handed from one chat to another: a chat that read a letter passes its
 * mark on, or the letter could send its errand out through a fresh chat.
 */
export const carryLetters = (marks: OutsideThreadsShape, from: string, to: string) =>
  marks
    .hasLetters(from)
    .pipe(Effect.flatMap((held) => (held ? marks.markLetters(to) : Effect.void)));

/** Who else's words a chat holds: a group's members, some other outside text, nobody's. */
export type OutsideMark = "members" | "text" | null;

/**
 * The marks for code built below this service (the harness drivers): the file
 * as it is now. Fails closed like {@link makeOutsideThreads}.
 */
export async function readOutsideMark(stateDir: string, threadId: string): Promise<OutsideMark> {
  try {
    const raw: unknown = JSON.parse(
      await fs.readFile(path.join(stateDir, OUTSIDE_THREADS_FILE), "utf8"),
    );
    if (typeof raw !== "object" || raw === null || !("threads" in raw)) return "text";
    const ids = parseOutsideThreads(raw);
    if (ids.includes(membersMark(threadId))) return "members";
    return ids.includes(threadId) ? "text" : null;
  } catch (error) {
    return (error as { code?: string }).code === "ENOENT" ? null : "text";
  }
}

export const OutsideThreadsLive = Layer.effect(
  OutsideThreads,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return yield* makeOutsideThreads(path.join(config.stateDir, OUTSIDE_THREADS_FILE));
  }),
);
