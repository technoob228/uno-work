/**
 * A bot reads on the person's computer: one job the console handed over for a
 * ticket (`ticketHttp.ts`), done with the helper's `look` and nothing else.
 * `run` is a command the helper locks in a sandbox of the system: the same
 * folders, no writing, no network. `work` runs nothing: it hands out the pass
 * with which the executor of the bot's task works there (`botHands.ts`).
 *
 * Who may ask was checked by the console (owner, bot, the switch, folders).
 * Here the job is checked once more against "Stop all agents" on this
 * computer and the folders from the console. The helper on the computer is the
 * third check, and the one that sees real paths: it names them, and they go
 * through the same list here before a word leaves.
 *
 * Being idle doesn't stop reading: bots have their own switch per computer.
 *
 * @module myComputer/botLook
 */
import { createSecretRedactor } from "../onboarding/secretRedactor.ts";
import { botPassesOf } from "./botPass.ts";
import { MAX_DATA_CHUNK_BYTES } from "./channel.ts";
import { claudeSessionId } from "./import/chatPaths.ts";
import {
  extractClaudeExcerpts,
  parseClaudeHistory,
  peekClaudeSession,
} from "./import/claudeSessions.ts";
import { PEEK_HEAD_BYTES, PEEK_TAIL_BYTES, type SessionPeek } from "./import/sessionText.ts";
import { mapPool } from "./import/chatScan.ts";
import {
  MyComputerFailure,
  type HelperAnswer,
  type LookInput,
  type MyComputerCore,
} from "./myComputerCore.ts";
import { notReadableByBots, type BotReads } from "./closedToBots.ts";
import { expandHome, isInside, normalizePosix } from "./trust/pathPolicy.ts";
import type { TrustStore } from "./trust/trustStore.ts";

export type LookAct = "list" | "read" | "chats" | "chat" | "run" | "work";

export interface LookJob {
  readonly computerId: string;
  readonly botId: string;
  readonly act: LookAct;
  readonly path: string;
  readonly folders: ReadonlyArray<string>;
  readonly offset: number;
  readonly limit: number;
  readonly since: number;
  /** `run`: the command and how long it may take, seconds (0: the usual). */
  readonly command?: string;
  readonly timeoutS?: number;
  /** `work`: how the person's cards call the bot. */
  readonly botName?: string;
}

export type LookOutcome =
  | { readonly result: Readonly<Record<string, unknown>> }
  | { readonly code: string; readonly message: string };

/** The console takes 256 KB; leave room for escapes and the envelope. */
const RESULT_MAX_BYTES = 200 * 1024;
const READ_FILE_MAX_BYTES = 2 * 1024 * 1024;
const READ_DEFAULT_BYTES = 48 * 1024;
const READ_MAX_BYTES = 128 * 1024;
const LIST_DEFAULT = 200;
const CHATS_DEFAULT = 20;
const CHATS_MAX = 40;
/** A chat file grows to tens of MB; its end is what people ask about. */
const CHAT_TAIL_BYTES = 4 * 1024 * 1024;
const CHAT_TEXT_BYTES = 48 * 1024;
const MESSAGE_MAX_CHARS = 4_000;
const PEEK_CONCURRENCY = 6;
const RUN_DEFAULT_S = 30;
const STDOUT_MAX_CHARS = 30_000;
const STDERR_MAX_CHARS = 8_000;

class LookRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** `asked`: the path as the bot wrote it. Answers name files that way: the console knows no home folder. */
type Work = LookJob & { readonly asked: string };

type Look = (input: Omit<LookInput, "computerId">) => Promise<HelperAnswer>;

const clip = (text: string | null, max: number) =>
  text === null || text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;

const clampLimit = (value: number, fallback: number, max: number) =>
  value > 0 ? Math.min(value, max) : fallback;

const numberOf = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Whole characters of a slice of a file; null: not text. */
export function wholeText(
  data: Buffer,
  offset: number,
  eof: boolean,
): { readonly text: string; readonly skipped: number; readonly used: number } | null {
  if (data.includes(0)) return null;
  let start = 0;
  if (offset > 0) {
    // Starts inside a character: the page before had it.
    while (start < Math.min(3, data.length) && (data[start]! & 0xc0) === 0x80) start += 1;
  }
  let end = data.length;
  if (!eof) {
    let back = 0;
    while (back < 3 && end - back - 1 >= start && (data[end - back - 1]! & 0xc0) === 0x80)
      back += 1;
    const lead = data[end - back - 1] ?? 0;
    const needs = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (needs > back + 1) end -= back + 1;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(start, end));
    return { text, skipped: start, used: end };
  } catch {
    return null;
  }
}

const cleanFolderRoot = (folder: string, home: string): string | null => {
  const trimmed = folder.trim();
  if (!trimmed || trimmed.split("/").includes("..")) return null;
  const full = expandHome(trimmed, home);
  if (full === null || !full.startsWith("/")) return null;
  const norm = normalizePosix(full).normalize("NFC");
  return norm === "/" ? null : norm;
};

const samePath = (a: string, b: string, caseInsensitive: boolean): boolean => {
  const na = normalizePosix(a).normalize("NFC");
  const nb = normalizePosix(b).normalize("NFC");
  return caseInsensitive ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};

/** Expand and normalize the console's folder list against the computer's real home. */
export function expandFolders(folders: ReadonlyArray<string>, home: string): Array<string> {
  const roots = new Set<string>();
  for (const folder of folders) {
    const norm = cleanFolderRoot(folder, home);
    if (norm !== null) roots.add(norm);
  }
  return [...roots];
}

/**
 * The folders allowed by both lists, narrowed where only a part of one is.
 * `home` is the real one: either list may write `~`.
 */
export function rootsHere(
  folders: ReadonlyArray<string>,
  allowedHere: ReadonlyArray<string>,
  home: string,
  caseInsensitive: boolean,
): Array<string> {
  const ours = allowedHere
    .map((folder) => cleanFolderRoot(folder, home))
    .filter((folder): folder is string => folder !== null);
  const roots = new Set<string>();
  for (const folder of folders.map((entry) => cleanFolderRoot(entry, home))) {
    if (folder === null) continue;
    if (ours.some((root) => isInside(folder, root, caseInsensitive))) roots.add(folder);
    else {
      for (const root of ours) if (isInside(root, folder, caseInsensitive)) roots.add(root);
    }
  }
  return [...roots];
}

/**
 * The helper on the computer never takes the whole home folder as a root.
 * Replace a whole-home root with the first-level folder under `home` that
 * holds `normTarget` (`~/Downloads/a/b.pdf` -> `~/Downloads`).
 * Returns null when `normTarget` is `home` itself or a file directly in `home`.
 */
export function helperRootsFor(
  roots: ReadonlyArray<string>,
  normTarget: string,
  act: LookAct,
  home: string,
  caseInsensitive: boolean,
): Array<string> | null {
  const normHome = normalizePosix(home).normalize("NFC");
  const out = new Set<string>();
  let hasWholeHome = false;
  for (const root of roots) {
    if (samePath(root, normHome, caseInsensitive)) {
      hasWholeHome = true;
      continue;
    }
    if (isInside(normTarget, root, caseInsensitive)) {
      out.add(root);
    }
  }
  if (hasWholeHome && isInside(normTarget, normHome, caseInsensitive)) {
    const rel = normTarget.slice(normHome.length).replace(/^\/+/, "");
    const parts = rel ? rel.split("/") : [];
    if (parts.length >= 2 || (parts.length === 1 && act !== "read" && act !== "chat")) {
      out.add(`${normHome}/${parts[0]}`);
    }
  }
  return out.size > 0 ? [...out] : null;
}

const NAME_A_FOLDER_MESSAGE =
  "Name a folder inside your home directory (for example ~/Downloads, ~/Documents, or ~/Desktop).";

const readsWhat = (chats: boolean, folder: boolean): BotReads =>
  chats ? (folder ? "chat-folder" : "chat") : folder ? "folder" : "file";

const CLOSED = (why: string) => new LookRefusal("always_closed", `Closed to bots: ${why}.`);

/**
 * The helper's answers, taken only when the place it really read is inside the
 * folders and not in the closed list; names of closed things drop out of lists.
 */
function checkedLook(
  look: Look,
  roots: ReadonlyArray<string>,
  home: string,
  caseInsensitive: boolean,
  chats: boolean,
): Look {
  const same = (path: string) => normalizePosix(path).normalize("NFC");
  return async (input) => {
    const answer = await look(chats ? { ...input, chats } : input);
    const { real, home: realHome } = answer;
    if (typeof real !== "string" || typeof realHome !== "string" || !real.startsWith("/")) {
      throw new LookRefusal(
        "helper_update_needed",
        "The helper on this computer is too old for reading by bots. The person updates it in Uno Work.",
      );
    }
    // The home folder itself may be reached through a link: compare in real paths.
    const sameHome = same(home);
    const sameRealHome = same(realHome);
    const places = roots.map((root) => {
      const sameRoot = same(root);
      return isInside(sameRoot, sameHome, caseInsensitive)
        ? `${sameRealHome}${sameRoot.slice(sameHome.length)}`
        : sameRoot;
    });
    if (!places.some((root) => isInside(same(real), root, caseInsensitive))) {
      throw new LookRefusal("folder_closed_here", "This leads outside the allowed folders.");
    }
    const closed = notReadableByBots(readsWhat(chats, input.act !== "read"), real, realHome);
    if (closed !== null) throw CLOSED(closed);
    if (input.act !== "list") return answer;
    const all = entriesOf(answer);
    const entries = all.filter(
      (entry) =>
        notReadableByBots(
          readsWhat(chats, entry.type === "dir"),
          `${real}/${entry.name}`,
          realHome,
        ) === null,
    );
    return {
      ...answer,
      entries,
      closed: numberOf(answer["closed"]) + all.length - entries.length,
    };
  };
}

async function readSlice(
  look: Look,
  roots: ReadonlyArray<string>,
  path: string,
  offset: number,
  bytes: number,
) {
  const pieces: Array<Buffer> = [];
  let total = 0;
  let size = 0;
  let eof = false;
  while (total < bytes && !eof) {
    const answer = await look({
      act: "read",
      roots,
      path,
      offset: offset + total,
      length: Math.min(MAX_DATA_CHUNK_BYTES, bytes - total),
    });
    const data = Buffer.from(typeof answer["data"] === "string" ? answer["data"] : "", "base64");
    pieces.push(data);
    total += data.length;
    size = numberOf(answer["size"]);
    eof = answer["eof"] === true || data.length === 0;
  }
  return { data: Buffer.concat(pieces), size, eof };
}

interface Entry {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly mtime: unknown;
}

function entriesOf(answer: HelperAnswer): Array<Entry> {
  const raw = Array.isArray(answer["entries"]) ? answer["entries"] : [];
  return raw.flatMap((item: unknown) => {
    const entry = item as Partial<Entry> | null;
    return typeof entry?.name === "string" && typeof entry.type === "string"
      ? [{ name: entry.name, type: entry.type, size: numberOf(entry.size), mtime: entry.mtime }]
      : [];
  });
}

/** Drops items from the end until the answer fits what the console takes. */
function fitting<T>(items: ReadonlyArray<T>): { readonly items: Array<T>; readonly cut: boolean } {
  const kept: Array<T> = [];
  let bytes = 0;
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > RESULT_MAX_BYTES) return { items: kept, cut: true };
    kept.push(item);
  }
  return { items: kept, cut: false };
}

async function recentChats(look: Look, roots: ReadonlyArray<string>, job: Work) {
  const answer = await look({ act: "list", roots, path: job.path, deep: true, since: job.since });
  const files = entriesOf(answer).filter(
    (entry) =>
      entry.type === "file" &&
      !entry.name.includes("/subagents/") &&
      claudeSessionId(entry.name.slice(entry.name.lastIndexOf("/") + 1)) !== null,
  );
  const limit = clampLimit(job.limit, CHATS_DEFAULT, CHATS_MAX);
  const picked = files.slice(0, limit);
  const redactor = createSecretRedactor();
  const say = (text: string | null, max: number) =>
    clip(text === null ? null : redactor.redact(text), max);
  const chats: Array<Record<string, unknown> | null> = picked.map(() => null);
  let unreadable = 0;
  await mapPool(
    picked.map((entry, index) => ({ entry, index })),
    PEEK_CONCURRENCY,
    async ({ entry, index }) => {
      const path = `${job.path.replace(/\/+$/, "")}/${entry.name}`;
      try {
        const head = await readSlice(look, roots, path, 0, PEEK_HEAD_BYTES);
        const tail = head.eof
          ? null
          : await readSlice(
              look,
              roots,
              path,
              Math.max(PEEK_HEAD_BYTES, head.size - PEEK_TAIL_BYTES),
              PEEK_TAIL_BYTES,
            );
        const peek: SessionPeek = {
          head: head.data.toString("utf8"),
          headCut: !head.eof,
          tail: tail?.data.toString("utf8") ?? null,
        };
        const chat = peekClaudeSession(peek);
        if (chat.kind !== "chat") {
          if (chat.kind !== "not-a-chat") unreadable += 1;
          return;
        }
        const words = extractClaudeExcerpts(peek);
        chats[index] = {
          path: `${job.asked.replace(/\/+$/, "")}/${entry.name}`,
          title: say(chat.title, 200),
          project: chat.cwd,
          startedAt: chat.startedAt,
          lastActiveAt: chat.lastActiveAt ?? entry.mtime,
          firstMessage: say(words.firstUserMessage, 400),
          lastAnswer: say(words.lastAssistantMessage, 600),
        };
      } catch (cause) {
        // One file that is closed or gone doesn't hide the others.
        if (cause instanceof LookRefusal) {
          unreadable += 1;
          return;
        }
        if (!(cause instanceof MyComputerFailure) || cause.kind !== "remote" || cause.code === null)
          throw cause;
        unreadable += 1;
      }
    },
  );
  const fit = fitting(chats.filter((chat) => chat !== null));
  return {
    chats: fit.items,
    more: fit.cut || files.length > picked.length || answer["truncated"] === true,
    unreadable,
  };
}

async function oneChat(look: Look, roots: ReadonlyArray<string>, job: Work) {
  if (claudeSessionId(job.path.slice(job.path.lastIndexOf("/") + 1)) === null) {
    throw new LookRefusal("not_a_chat", "This file is not a Claude chat.");
  }
  const probe = await readSlice(look, roots, job.path, 0, 1);
  const from = Math.max(0, probe.size - CHAT_TAIL_BYTES);
  const file = await readSlice(look, roots, job.path, from, CHAT_TAIL_BYTES);
  const redactor = createSecretRedactor();
  const all = parseClaudeHistory(file.data.toString("utf8")).filter(
    (message) => job.since === 0 || Date.parse(message.createdAt) >= job.since,
  );
  const max = clampLimit(job.limit, CHAT_TEXT_BYTES, RESULT_MAX_BYTES / 2);
  const messages: Array<{ who: string; at: string; text: string }> = [];
  let bytes = 0;
  let index = all.length - 1;
  for (; index >= 0; index -= 1) {
    const message = all[index]!;
    const text = clip(redactor.redact(message.text), MESSAGE_MAX_CHARS)!;
    bytes += Buffer.byteLength(JSON.stringify(text)) + 80;
    if (bytes > max && messages.length > 0) break;
    messages.unshift({
      who: message.role === "user" ? "person" : "agent",
      at: message.createdAt,
      text,
    });
  }
  return { path: job.asked, messages, earlierCut: index >= 0 || from > 0 };
}

async function readWholeFile(
  look: Look,
  roots: ReadonlyArray<string>,
  path: string,
): Promise<Buffer> {
  const pieces: Array<Buffer> = [];
  let total = 0;
  let eof = false;
  while (!eof) {
    const remaining = READ_FILE_MAX_BYTES - total;
    const slice = await readSlice(
      look,
      roots,
      path,
      total,
      Math.min(MAX_DATA_CHUNK_BYTES, remaining + 1),
    );
    if (slice.size > READ_FILE_MAX_BYTES || total + slice.data.length > READ_FILE_MAX_BYTES) {
      throw new LookRefusal("too_big", "This file is too big for a bot to read.");
    }
    pieces.push(slice.data);
    total += slice.data.length;
    eof = slice.eof || slice.data.length === 0;
  }
  return Buffer.concat(pieces);
}

async function doJob(
  core: MyComputerCore,
  look: Look,
  roots: ReadonlyArray<string>,
  job: Work,
  home: string,
  caseInsensitive: boolean,
): Promise<Record<string, unknown>> {
  switch (job.act) {
    case "work": {
      const current = await core.status();
      const bots = current.enabled ? core.meta()?.computers.get(job.computerId)?.bots : undefined;
      if (bots === undefined || !bots.on || bots.folders.length === 0) {
        throw new LookRefusal("bots_closed", "The person closed this computer to bots.");
      }
      const passRoots = rootsHere(roots, bots.folders, home, caseInsensitive);
      const normTarget = normalizePosix(job.path).normalize("NFC");
      const matching = passRoots.filter((root) => isInside(normTarget, root, caseInsensitive));
      if (passRoots.length === 0 || matching.length === 0) {
        throw new LookRefusal(
          "folder_closed_here",
          "This folder isn't open to bots on this computer.",
        );
      }
      // If the task starts in the home folder itself, skip `look` (the helper refuses home as a root).
      if (!samePath(normTarget, home, caseInsensitive)) {
        const lookRoots = helperRootsFor(matching, normTarget, "list", home, caseInsensitive);
        if (lookRoots === null) {
          throw new LookRefusal("name_a_folder", NAME_A_FOLDER_MESSAGE);
        }
        // The helper finds the folder there and judges where it really is.
        await look({ act: "list", roots: lookRoots, path: job.path });
      }
      const { pass, expiresAt } = await botPassesOf(core).make({
        botId: job.botId,
        botName: job.botName || job.botId,
        computerId: job.computerId,
        folders: passRoots,
        folder: normTarget,
      });
      return { pass, expiresAt, folder: normTarget, folders: passRoots };
    }
    case "list": {
      const answer = await look({ act: "list", roots, path: job.path, since: job.since });
      const found = entriesOf(answer);
      const fit = fitting(found.slice(0, clampLimit(job.limit, LIST_DEFAULT, 500)));
      return {
        entries: fit.items,
        // Settings, keys, hidden files: only how many, never their names.
        notShown: numberOf(answer["closed"]),
        truncated: answer["truncated"] === true || fit.items.length < found.length,
      };
    }
    case "read": {
      const raw = await readWholeFile(look, roots, job.path);
      const decoded = wholeText(raw, 0, true);
      if (decoded === null) throw new LookRefusal("not_text", "This file is not text.");
      const clean = Buffer.from(createSecretRedactor().redact(decoded.text), "utf8");
      const bytes = clampLimit(job.limit, READ_DEFAULT_BYTES, READ_MAX_BYTES);
      const start = Math.min(job.offset, clean.length);
      let end = Math.min(start + bytes, clean.length);
      let eof = end >= clean.length;
      let whole = wholeText(clean.subarray(start, end), start, eof);
      if (whole !== null && whole.used <= whole.skipped && !eof) {
        end = Math.min(start + whole.skipped + 4, clean.length);
        eof = end >= clean.length;
        whole = wholeText(clean.subarray(start, end), start, eof);
      }
      if (whole === null) throw new LookRefusal("not_text", "This file is not text.");
      if (Buffer.byteLength(JSON.stringify(whole.text)) > RESULT_MAX_BYTES) {
        throw new LookRefusal("not_text", "This part of the file is not plain text.");
      }
      return {
        text: whole.text,
        offset: start + whole.skipped,
        nextOffset: start + whole.used,
        size: clean.length,
        eof,
      };
    }
    case "chats":
      return recentChats(look, roots, job);
    case "chat":
      return oneChat(look, roots, job);
    case "run": {
      const answer = await look({
        act: "run",
        roots,
        path: job.path,
        cmd: job.command ?? "",
        timeoutMs: (job.timeoutS || RUN_DEFAULT_S) * 1000,
      });
      const redactor = createSecretRedactor();
      const said = (name: "stdout" | "stderr") =>
        redactor.redact(typeof answer[name] === "string" ? answer[name] : "");
      const [stdout, stderr] = [said("stdout"), said("stderr")];
      return {
        exitCode: numberOf(answer["code"]),
        stdout: clip(stdout, STDOUT_MAX_CHARS),
        stderr: clip(stderr, STDERR_MAX_CHARS),
        timedOut: answer["timedOut"] === true,
        // The helper stopped it: too much of the disk or of the memory.
        ...(answer["stopped"] === "disk" || answer["stopped"] === "memory"
          ? { stopped: answer["stopped"] }
          : {}),
        truncated:
          answer["stdoutTruncated"] === true ||
          answer["stderrTruncated"] === true ||
          stdout.length > STDOUT_MAX_CHARS ||
          stderr.length > STDERR_MAX_CHARS,
      };
    }
  }
}

const SUMMARY: Readonly<Record<LookAct, string>> = {
  list: "Looked through",
  read: "Read",
  chats: "Looked through the chats in",
  chat: "Read a chat:",
  run: "Ran a command in",
  work: "Began a task in",
};

/** The journal shows what ran: the person reads it, so without keys. */
const summaryOf = (job: LookJob) =>
  `${SUMMARY[job.act]} ${job.path}${
    job.act === "run"
      ? `: ${clip(
          createSecretRedactor()
            .redact(job.command ?? "")
            .replace(/\s+/g, " "),
          200,
        )}`
      : ""
  }`;

function outcomeOf(cause: unknown, signal: AbortSignal | undefined): LookOutcome {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (signal?.aborted) return { code: "cancelled", message: "Stopped before it finished." };
  if (cause instanceof LookRefusal) return { code: cause.code, message };
  if (cause instanceof MyComputerFailure) {
    if (cause.code !== null && /^[A-Za-z0-9_]{1,40}$/.test(cause.code)) {
      return { code: cause.code, message };
    }
    return {
      code: cause.kind === "cancelled" ? "cancelled" : cause.kind.replaceAll("-", "_"),
      message,
    };
  }
  return { code: "unreachable", message };
}

const stoppedByOwner = async (trust: Pick<TrustStore, "paused">) =>
  (await trust.paused())?.reason === "stopped";
const STOPPED = () =>
  new LookRefusal(
    "stopped_by_owner",
    "The person stopped all agents on their computers. They resume it in Uno Work: Settings → Computer.",
  );

/** Never throws: a refusal and a failure are answers too. */
export async function runLookJob(
  core: MyComputerCore,
  trust: Pick<TrustStore, "paused"> & { readonly settings?: TrustStore["settings"] },
  job: LookJob,
  signal?: AbortSignal,
): Promise<LookOutcome> {
  try {
    if (await stoppedByOwner(trust)) throw STOPPED();
    const info = await core.info(job.computerId, signal);
    const home = typeof info["home"] === "string" ? info["home"] : "";
    if (!home.startsWith("/") || home === "/") {
      return { code: "unsupported", message: "Reading for bots works on macOS and Linux." };
    }
    const normHome = normalizePosix(home).normalize("NFC");
    const caseInsensitive = info["os"] === "darwin";
    const roots = expandFolders(job.folders, normHome);
    const raw = expandHome(job.path, normHome);
    const target = raw === null || !raw.startsWith("/") ? null : raw;
    const normTarget = target === null ? null : normalizePosix(target).normalize("NFC");
    const allowed = roots.filter(
      (root) => normTarget !== null && isInside(normTarget, root, caseInsensitive),
    );
    if (target === null || normTarget === null || allowed.length === 0) {
      return {
        code: "folder_closed_here",
        message: "This folder isn't open to bots on this computer.",
      };
    }
    const chats = job.act === "chats" || job.act === "chat";
    const closed = notReadableByBots(
      readsWhat(chats, ["chats", "list", "run", "work"].includes(job.act)),
      target,
      normHome,
    );
    if (closed !== null) throw CLOSED(closed);
    const workAtHome = job.act === "work" && samePath(normTarget, normHome, caseInsensitive);
    const lookRoots = workAtHome
      ? allowed
      : helperRootsFor(allowed, normTarget, job.act, normHome, caseInsensitive);
    if (lookRoots === null) {
      return {
        code: "name_a_folder",
        message: NAME_A_FOLDER_MESSAGE,
      };
    }
    const result = await core.looking(
      {
        computerId: job.computerId,
        botId: job.botId,
        kind: job.act === "run" ? "run" : "read",
        summary: summaryOf(job),
      },
      // The path goes as asked: `..` and links are for the helper to judge.
      async (look) => {
        // "Stop all agents" may have come between the first check and here.
        if (await stoppedByOwner(trust)) throw STOPPED();
        const checked = checkedLook(look, allowed, normHome, caseInsensitive, chats);
        return doJob(
          core,
          checked,
          job.act === "work" ? roots : lookRoots,
          { ...job, path: target, asked: job.path },
          normHome,
          caseInsensitive,
        );
      },
      signal,
    );
    return { result };
  } catch (cause) {
    return outcomeOf(cause, signal);
  }
}
