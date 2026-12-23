/**
 * What a bot reads on the person's computer inside the open folders: documents
 * and source code, and Claude's chats by an action of their own. All else is
 * closed without guessing names; keys, `.env` files, sign-ins and `~/Library`
 * are closed once more by a list. The rules and the examples are in
 * `closed-to-bots.json`; the helper on the computer carries the same file
 * (byte for byte, both test suites hold its sum), so the two can't drift apart.
 *
 * Bots only. The person's own agents follow `trust/pathPolicy.ts`: they ask.
 *
 * @module myComputer/closedToBots
 */
import list from "./closed-to-bots.json" with { type: "json" };
import { isInside, normalizePosix } from "./trust/pathPolicy.ts";

const lower = (entries: ReadonlyArray<string>) => entries.map((entry) => entry.toLowerCase());
const ANYWHERE = lower(list.anywhere);
const HOME = lower(list.home);
const HOME_OPEN = lower(list.homeOpen);
const ABSOLUTE = lower(list.absolute);
const NAMES = list.names.map((pattern) => new RegExp(pattern));
const NAMES_OPEN = list.namesOpen.map((pattern) => new RegExp(pattern));
const compile = (patterns: ReadonlyArray<string>) => {
  const all = patterns.map((pattern) => new RegExp(pattern));
  return (name: string) => all.some((pattern) => pattern.test(name));
};
const DOCS = new Set(list.readable.docs);
const CODE = new Set(list.readable.code);
const docClosed = compile(list.readable.docsClosed);
const folderClosed = compile(list.readable.foldersClosed);
const codeClosed = compile(list.readable.codeClosed);
const openFile = compile(list.readable.files);
const openHidden = compile(list.readable.hidden);
const CHATS = `/${list.chats.folder}`;
const chatFile = compile([list.chats.file]);

/** Case never matters, and a Mac's disk takes `ſ` for `s`. */
const foldName = (path: string) =>
  normalizePosix(path).normalize("NFC").toLowerCase().replaceAll("ſ", "s");

/** What closes this path, or null: it may be read. Both paths absolute; best without links. */
export function closedToBots(path: string, home: string): string | null {
  const full = foldName(path);
  const root = foldName(home);
  if (!full.startsWith("/")) return "a path that could not be checked";
  const absolute = ABSOLUTE.find((entry) => isInside(full, entry));
  if (absolute !== undefined) return absolute;
  let rest = full;
  if (root !== "/" && isInside(full, root)) {
    rest = full.slice(root.length);
    if (!HOME_OPEN.some((entry) => isInside(rest, `/${entry}`))) {
      const entry = HOME.find((folder) => isInside(rest, `/${folder}`));
      if (entry !== undefined) return `~/${entry}`;
    }
  }
  const place = ANYWHERE.find((entry) => `${rest}/`.includes(`/${entry}/`));
  if (place !== undefined) return place;
  const name = rest
    .split("/")
    .find(
      (part) =>
        NAMES.some((pattern) => pattern.test(part)) &&
        !NAMES_OPEN.some((pattern) => pattern.test(part)),
    );
  return name ?? null;
}

/** `folder` and `file`: documents and code. `chat`, `chat-folder`: Claude's chats. */
export type BotReads = "folder" | "file" | "chat" | "chat-folder";

/** Why a bot can't read this, or null. The helper decides the same by the same file. */
export function notReadableByBots(what: BotReads, path: string, home: string): string | null {
  const closed = closedToBots(path, home);
  if (closed !== null) return closed;
  const full = foldName(path);
  const root = foldName(home);
  const atHome = root !== "/" && isInside(full, root);
  const rest = atHome ? full.slice(root.length) : full;
  const parts = rest.split("/").filter((part) => part !== "");
  const name = parts.at(-1) ?? "";
  if (what === "chat" || what === "chat-folder") {
    if (!atHome || !isInside(rest, CHATS)) return "everything but the chats of Claude";
    // Only <chats>/<project>/<session>.jsonl.
    const project = rest.split("/").slice(0, -2).join("/");
    if (what === "chat" && (project !== CHATS || !chatFile(name))) {
      return "a file that is not a chat of Claude";
    }
    return null;
  }
  const hidden = parts.find((part) => part.startsWith(".") && !openHidden(part));
  if (hidden !== undefined) return hidden;
  const folders = what === "folder" ? parts : parts.slice(0, -1);
  const closedFolder = folders.find(folderClosed);
  if (closedFolder !== undefined) return closedFolder;
  if (what === "folder" || openFile(name) || openHidden(name)) return null;
  const kind = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  if (CODE.has(kind)) return codeClosed(name) ? name : null;
  if (DOCS.has(kind)) return parts.some(docClosed) ? name : null;
  return "a file that is neither a document nor source code";
}
