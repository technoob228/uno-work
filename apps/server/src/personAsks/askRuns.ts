/**
 * Which allowed calls were run (`<stateDir>/person-ask-runs.log`, owner-only):
 * one line before a call runs, one when it is over. Kept apart from the
 * requests' own file on purpose: that one is rewritten all the time, and a
 * copy of it from before the run (a full disk, a restored file) must not make
 * an Allow that was already used run the call again.
 *
 * @module personAsks/askRuns
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as nodePath from "node:path";

export const PERSON_ASK_RUNS_FILE = "person-ask-runs.log";

/** An allowed call that runs (or ran): a restart must not run it a second time. */
export interface AskRun {
  /** The request's id at the console. */
  readonly requestId: string;
  readonly key: string;
  readonly threadId: string;
  readonly title: string;
}

export interface AskRunsState {
  /** Started and never finished: the daemon died in the middle. */
  readonly unfinished: ReadonlyArray<AskRun>;
  /** Every request whose call ever started here. */
  readonly started: ReadonlySet<string>;
}

export interface AskRuns {
  readonly load: () => Promise<AskRunsState>;
  /** False: not written, so a restart would not know about the run. */
  readonly start: (run: AskRun) => Promise<boolean>;
  readonly finish: (requestId: string) => Promise<void>;
}

type Line =
  | ({ readonly type: "started"; readonly atMs: number } & AskRun)
  | { readonly type: "finished"; readonly atMs: number; readonly requestId: string };

/** Longer than a request is remembered (askStore.ts). */
const KEEP_MS = 30 * 24 * 3_600_000;

function parseLine(text: string): Line | null {
  try {
    const raw = JSON.parse(text) as Partial<Record<string, unknown>> | null;
    if (typeof raw?.["requestId"] !== "string" || typeof raw["atMs"] !== "number") return null;
    if (raw["type"] === "finished") return raw as unknown as Line;
    return raw["type"] === "started" &&
      typeof raw["key"] === "string" &&
      typeof raw["threadId"] === "string" &&
      typeof raw["title"] === "string"
      ? (raw as unknown as Line)
      : null;
  } catch {
    // The daemon died while writing it.
    return null;
  }
}

export function makeFileAskRuns(stateDir: string, now: () => number = Date.now): AskRuns {
  const file = nodePath.join(stateDir, PERSON_ASK_RUNS_FILE);
  const append = async (line: Line): Promise<boolean> => {
    try {
      await fs.mkdir(stateDir, { recursive: true });
      // A line of its own even after a half-written one.
      await fs.appendFile(file, `\n${JSON.stringify(line)}`, { mode: 0o600, flush: true });
      return true;
    } catch {
      return false;
    }
  };
  return {
    load: async () => {
      const text = await fs.readFile(file, "utf8").catch(() => "");
      const all = text.split("\n").flatMap((one) => parseLine(one) ?? []);
      const lines = all.filter((line) => now() - line.atMs < KEEP_MS);
      if (lines.length < all.length) {
        const temp = `${file}.${randomUUID()}.tmp`;
        await fs
          .writeFile(temp, lines.map((line) => `\n${JSON.stringify(line)}`).join(""), {
            mode: 0o600,
          })
          .then(() => fs.rename(temp, file))
          .catch(() => fs.rm(temp, { force: true }).catch(() => undefined));
      }
      const started = new Map<string, AskRun>();
      const finished = new Set<string>();
      for (const line of lines) {
        if (line.type === "finished") finished.add(line.requestId);
        else {
          const { requestId, key, threadId, title } = line;
          started.set(requestId, { requestId, key, threadId, title });
        }
      }
      return {
        unfinished: [...started.values()].filter((run) => !finished.has(run.requestId)),
        started: new Set(started.keys()),
      };
    },
    start: (run) => append({ type: "started", atMs: now(), ...run }),
    finish: async (requestId) => {
      await append({ type: "finished", atMs: now(), requestId });
    },
  };
}
