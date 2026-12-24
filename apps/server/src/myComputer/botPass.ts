/**
 * What lets one bot's task work on the person's computer: a pass, made here
 * after the console said that this bot may (`act: "work"`, `botLook.ts`), and
 * shown by the executor with every command (`botHandsHttp.ts`).
 *
 * All bots' executors on this cloud computer run as one user, so who calls
 * can't be told from the connection: a task of a bot nobody let in must not get
 * there by naming another bot. The pass is random; here only its hash is kept
 * (0600, next to the journal: an update of Uno Work mid-task doesn't end it).
 *
 * It opens nothing by itself: the switch, the folders and "Stop all agents"
 * are read anew before every command.
 *
 * @module myComputer/botPass
 */
import { createHash, randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";

/** A task lives for hours at most; the bot gets a new pass with every start. */
export const PASS_TTL_MS = 6 * 60 * 60_000;
const MAX_PASSES = 200;
export const PASS = /^unomac_[A-Za-z0-9_-]{43}$/;

export interface BotPass {
  /** Names it in the chats' Allows and in the jobs; not a secret. */
  readonly id: string;
  readonly botId: string;
  readonly botName: string;
  readonly computerId: string;
  /** The folders the console named for this bot. */
  readonly folders: ReadonlyArray<string>;
  /** The task's own folder: its commands start there. */
  readonly folder?: string | undefined;
  readonly expiresAt: number;
}

export interface BotPasses {
  readonly make: (input: Omit<BotPass, "id" | "expiresAt">) => Promise<{
    readonly pass: string;
    readonly expiresAt: number;
  }>;
  /** Null: made up, over, or of another computer. */
  readonly read: (pass: string) => Promise<BotPass | null>;
}

const hashOf = (pass: string) => createHash("sha256").update(pass).digest("hex");

const isPass = (value: unknown): value is BotPass => {
  const pass = value as Partial<BotPass> | null;
  return (
    typeof pass === "object" &&
    pass !== null &&
    [pass.id, pass.botId, pass.botName, pass.computerId].every(
      (part) => typeof part === "string",
    ) &&
    Array.isArray(pass.folders) &&
    pass.folders.every((folder) => typeof folder === "string") &&
    (pass.folder === undefined || typeof pass.folder === "string") &&
    typeof pass.expiresAt === "number" &&
    Number.isFinite(pass.expiresAt)
  );
};

export function makeBotPasses(stateDir: string, now: () => number = Date.now): BotPasses {
  const dir = path.join(stateDir, "my-computer");
  const file = path.join(dir, "bot-passes.json");
  let loading: Promise<Map<string, BotPass>> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const load = () =>
    (loading ??= fsp.readFile(file, "utf8").then(
      (text) => {
        try {
          const raw: unknown = JSON.parse(text);
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return new Map<string, BotPass>();
          }
          return new Map(
            Object.entries(raw as Record<string, unknown>).filter(
              (entry): entry is [string, BotPass] => isPass(entry[1]),
            ),
          );
        } catch {
          return new Map<string, BotPass>();
        }
      },
      () => new Map<string, BotPass>(),
    ));

  const save = (passes: ReadonlyMap<string, BotPass>) => {
    const write = async () => {
      const text = `${JSON.stringify(Object.fromEntries(passes))}\n`;
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await fsp.chmod(dir, 0o700).catch(() => undefined);
      try {
        await fsp.writeFile(tmp, text, { mode: 0o600 });
        await fsp.chmod(tmp, 0o600).catch(() => undefined);
        await fsp.rename(tmp, file);
      } catch (cause) {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        throw cause;
      }
    };
    writing = writing.then(write, write);
    return writing;
  };

  return {
    make: async (input) => {
      const passes = await load();
      const at = now();
      for (const [hash, pass] of passes) if (pass.expiresAt <= at) passes.delete(hash);
      while (passes.size >= MAX_PASSES) passes.delete(passes.keys().next().value!);
      const pass = `unomac_${randomBytes(32).toString("base64url")}`;
      const expiresAt = at + PASS_TTL_MS;
      passes.set(hashOf(pass), {
        id: randomBytes(9).toString("base64url"),
        botId: input.botId,
        botName: input.botName,
        computerId: input.computerId,
        folders: [...input.folders],
        folder: input.folder,
        expiresAt,
      });
      await save(passes);
      return { pass, expiresAt };
    },
    read: async (pass) => {
      if (!PASS.test(pass)) return null;
      const found = (await load()).get(hashOf(pass));
      return found !== undefined && found.expiresAt > now() ? found : null;
    },
  };
}

const known = new WeakMap<object, BotPasses>();
/** One per daemon: the job that makes a pass and the command that shows it. */
export function botPassesOf(core: { readonly stateDir: string }): BotPasses {
  const passes = known.get(core) ?? makeBotPasses(core.stateDir);
  known.set(core, passes);
  return passes;
}
