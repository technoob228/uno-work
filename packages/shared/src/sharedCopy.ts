/**
 * Copies made only to share a file with a link: Uno Drive → `Shared/<its own
 * folder>/<name>`. A link opens whatever lies at its key when it is opened,
 * so every link gets a folder of its own: another file with the same name,
 * shared later with other people, never lands under a link made before.
 *
 * Also: which links made earlier still open the same file for more people
 * than the link just made. Nothing is turned off without the person: the
 * screen (or the agent) says these links work and offers to turn them off.
 */
import type {
  FilesCloudListResult,
  FilesCloudTransferResult,
  FilesDriveShare,
  FilesDriveState,
} from "@t3tools/contracts";

import { describeSharePeople, type SharePeople } from "./sharePeople.ts";

/** Copies made to share from Files, the panel and the desktop app. */
export const SHARED_COPIES_FOLDER = "Shared";
/** Copies of files too big for a messenger (server's manager/largeFileLink.ts). */
export const SENT_COPIES_FOLDER = "sent-from-chats";

const COPY_FOLDERS = [SHARED_COPIES_FOLDER, SENT_COPIES_FOLDER].join("|");
const OWN_FOLDER = "[0-9a-f]{32}";
const COPY_KEY = new RegExp(`^(?:${COPY_FOLDERS})/(?:${OWN_FOLDER}/)?([^/]+)$`);
/** A copy made for one link, in its own folder: the only thing "Delete copy" may delete. */
const OWN_COPY_KEY = new RegExp(`^${SHARED_COPIES_FOLDER}/${OWN_FOLDER}/[^/]+$`);
const OWN_FOLDER_IN_KEY = new RegExp(`^(${COPY_FOLDERS})/${OWN_FOLDER}/`);

/** Eight hex digits that say what a copy's folder was made for (FNV-1a). */
function markOf(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text.normalize("NFC"))) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Marks one file: the same path on another computer is another file. */
function fileMark(path: string, computer: string): string {
  return markOf(`${computer}\n${path.replace(/[\\/]+$/, "")}`);
}

/**
 * A folder for one link to a copy of `path`, no slash at the end:
 * `Shared/<64 random bits><mark of the file><mark of its name>`. The first mark
 * tells later which file the copy is of; without `computer` (its environment
 * id) nobody can say, and random bits stand there. The second tells the copy
 * from a file the person has put into that folder.
 */
export function newCopyFolder(
  path: string,
  { parent = SHARED_COPIES_FOLDER, computer }: { parent?: string; computer?: string | null } = {},
): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const random = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const file = computer ? fileMark(path, computer) : random.slice(16);
  return `${parent}/${random.slice(0, 16)}${file}${markOf(fileNameOf(path))}`;
}

/** The name a copy gets: the file's name on disk (the upload uses the basename). */
export function fileNameOf(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path
  );
}

/** The folder a file lies in, with the slash at its end. */
export function folderOf(path: string): string {
  const file = path.replace(/[\\/]+$/, "");
  return file.slice(0, file.length - fileNameOf(file).length);
}

/** The key of the copy of `path` in `folder`; whoever downloads it gets the file's own name. */
export function copyKeyIn(folder: string, path: string): string {
  return `${folder}/${fileNameOf(path)}`;
}

/** A key as people read it: without the random folder. */
export function withoutCopyFolder(key: string): string {
  return key.replace(OWN_FOLDER_IN_KEY, "$1/");
}

export interface SharedCopyApi {
  readonly driveState: () => Promise<Pick<FilesDriveState, "available" | "bucketId" | "message">>;
  readonly cloudCopyToCloud: (input: {
    readonly paths: ReadonlyArray<string>;
    readonly bucketId: number;
    readonly prefix: string;
  }) => Promise<Pick<FilesCloudTransferResult, "files" | "skipped">>;
}

/**
 * Upload a copy of one file to share; the copy's key. Without `linkKey` it is
 * a new copy in a folder of its own. With it ("Update copy") the new bytes go
 * strictly to the key of that link and nowhere else.
 */
export async function uploadSharedCopy(
  api: SharedCopyApi,
  path: string,
  { computer, linkKey }: { readonly computer?: string | null; readonly linkKey?: string } = {},
): Promise<string> {
  const folder =
    linkKey === undefined
      ? newCopyFolder(path, { computer: computer ?? null })
      : linkKey.slice(0, linkKey.lastIndexOf("/"));
  const key = copyKeyIn(folder, path);
  if (linkKey !== undefined && key !== linkKey) {
    throw new Error("This link is to another file. Make a new link.");
  }
  const drive = await api.driveState();
  if (!drive.available || drive.bucketId === null) {
    throw new Error(drive.message ?? "Cloud storage isn't available on the computer.");
  }
  const result = await api.cloudCopyToCloud({
    paths: [path],
    bucketId: drive.bucketId,
    prefix: `${folder}/`,
  });
  if (result.files === 0) {
    // Too big, hidden, unreadable: no copy, so no link to it.
    const reason = result.skipped[0]?.reason;
    throw new Error(reason ? `Couldn't upload the copy: ${reason}.` : "Couldn't upload the copy.");
  }
  return key;
}

/** "Dec 30". */
export function linkDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "Dec 23, 7:07 AM": tells apart two links made to one file on the same day. */
export function linkTime(iso: string, now: Date = new Date()): string {
  const made = new Date(iso);
  return made.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    ...(made.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Who a link opens for, in a few words. */
export function linkOpensFor(
  share: Pick<FilesDriveShare, "access" | "hasPassword" | "emails" | "domains">,
): string {
  if (share.access === "people") {
    const emails = share.emails ?? [];
    return `Only ${describeSharePeople({ emailsCount: emails.length, emails, domains: share.domains ?? [] })}`;
  }
  return share.access === "password" || share.hasPassword
    ? "Anyone with the link and its password"
    : "Anyone with the link";
}

/** The file's name when the key is a copy made to share; null for any other file. */
function copyNameOf(key: string): string | null {
  const name = COPY_KEY.exec(key)?.[1];
  // "report (2).pdf" is how a second copy was named before copies had their own folders.
  return name === undefined ? null : name.replace(/ \(\d+\)(?=\.[^.]*$|$)/, "");
}

function opensForOthers(share: FilesDriveShare, people: SharePeople | null): boolean {
  if (share.access !== "people") return true;
  if (people === null) return false;
  const lower = (list: ReadonlyArray<string>) => new Set(list.map((item) => item.toLowerCase()));
  const emails = lower(people.emails);
  const domains = lower(people.domains);
  return (
    [...lower(share.emails ?? [])].some(
      (email) => !emails.has(email) && !domains.has(email.slice(email.lastIndexOf("@") + 1)),
    ) || [...lower(share.domains ?? [])].some((domain) => !domains.has(domain))
  );
}

/**
 * Links made before the one just made that open the same file for somebody
 * else. The same file: the same key, or for a copy a copy with the same name
 * (the console doesn't know where a copy came from).
 */
export function olderLinksForOthers(
  shares: ReadonlyArray<FilesDriveShare>,
  made: {
    /** The new link's id; null when unknown, then its key tells it apart. */
    readonly id: number | null;
    /** The new link's key in Uno Drive; null when the computer itself answers it. */
    readonly key: string | null;
    readonly name: string;
    /** Who the new link is for; null for a password link. */
    readonly people: SharePeople | null;
  },
): FilesDriveShare[] {
  const copy = copyNameOf(made.key ?? copyKeyIn(SHARED_COPIES_FOLDER, made.name));
  return shares.filter((share) => {
    if (made.id !== null ? share.id === made.id : share.key === made.key) return false;
    const same = share.key === made.key || (copy !== null && copyNameOf(share.key) === copy);
    return same && opensForOthers(share, made.people);
  });
}

/** The console lists no more live links than this: a list this long may miss some. */
export const LISTED_LINKS_MAX = 200;

/**
 * Live Uno Drive links to one file of a computer. `sure`: the copy is marked
 * with this very file. `maybe`: only the name is the same - a copy made before
 * copies were marked, from another folder or computer, or a file the person
 * put in the Drive. Never drop a `maybe`: it can be this file, open to anyone.
 * `beside`: marked with another name of the same kind in the same folder. When
 * the folder has no such file anymore, that may be this one before a rename.
 */
export function driveLinksToFile(
  shares: ReadonlyArray<FilesDriveShare>,
  file: { readonly path: string; readonly computer: string },
): {
  readonly sure: FilesDriveShare[];
  readonly maybe: FilesDriveShare[];
  readonly beside: FilesDriveShare[];
} {
  const name = fileNameOf(file.path).normalize("NFC");
  const folder = folderOf(file.path);
  const kindOf = (fileName: string) => /\.[^.]+$/.exec(fileName)?.[0].toLowerCase();
  const sure: FilesDriveShare[] = [];
  const maybe: FilesDriveShare[] = [];
  const beside: FilesDriveShare[] = [];
  for (const share of shares) {
    const at = share.key.lastIndexOf("/") + 1;
    const own = OWN_FOLDER_IN_KEY.test(share.key);
    const keyName = share.key.slice(at).normalize("NFC");
    const marks = `${fileMark(`${folder}${keyName}`, file.computer)}${markOf(keyName)}/`;
    const fromFolder = own && share.key.slice(0, at).endsWith(marks);
    if (fromFolder && keyName === name) sure.push(share);
    else if (fromFolder && kindOf(keyName) === kindOf(name)) beside.push(share);
    // "report (2).pdf" beside "report.pdf": a second copy, before copies had their own folders.
    else if (keyName === name || (!own && copyNameOf(share.key)?.normalize("NFC") === name)) {
      maybe.push(share);
    }
  }
  return { sure, maybe, beside };
}

/** The copy a turned off link leaves in Uno Drive, when the person may delete it. */
export interface CopyLeft {
  readonly key: string;
  /** Null when the Drive didn't say. */
  readonly size: number | null;
}

export interface LinkCopyApi {
  readonly driveShareRevoke: (input: { readonly id: number }) => Promise<unknown>;
  readonly driveShareList: () => Promise<{
    readonly shares: ReadonlyArray<Pick<FilesDriveShare, "key">>;
  }>;
  readonly driveState: SharedCopyApi["driveState"];
  readonly cloudList: (input: {
    readonly bucketId: number;
    readonly prefix: string;
  }) => Promise<Pick<FilesCloudListResult, "objects" | "truncated" | "listingSupported">>;
  readonly cloudDelete: (input: {
    readonly bucketId: number;
    readonly key: string;
  }) => Promise<unknown>;
}

/** Copies without a link read at a time: each one is a request of its own. */
const LEFT_COPIES_SHOWN = 20;
/** A younger copy may still be waiting for its link. */
const LINK_IS_MADE_WITHIN_MS = 10 * 60_000;
const OWN_FOLDER_PREFIX = new RegExp(`^${SHARED_COPIES_FOLDER}/${OWN_FOLDER}/$`);

/** A copy in Uno Drive that no link opens anymore. */
export interface CopyWithoutLink extends CopyLeft {
  readonly modifiedAt: string | null;
}

/**
 * The copy a link's folder holds, when that is certain. Deleting is for good,
 * so a folder is passed over when it has anything else in it, or a file of
 * another name, or one that is too new to say its link is off.
 */
function loneCopyIn(
  folder: string,
  listing: Omit<FilesCloudListResult, "bucket" | "prefix">,
  now: number,
): CopyWithoutLink | null {
  const [object, ...others] = listing.objects;
  if (!object || others.length > 0 || listing.folders.length > 0) return null;
  if (!listing.listingSupported || listing.truncated) return null;
  const { key, size, modifiedAt } = object;
  const name = key.slice(folder.length);
  if (!OWN_COPY_KEY.test(key) || !folder.endsWith(`${markOf(name)}/`)) return null;
  const age = modifiedAt === null ? Number.NaN : now - Date.parse(modifiedAt);
  return age >= LINK_IS_MADE_WITHIN_MS ? { key, size, modifiedAt } : null;
}

/**
 * Copies whose link was turned off or ran out, found in the Drive itself: the
 * same after a reload and on another computer. None when that can't be told.
 */
export async function copiesWithoutLink(
  api: Pick<LinkCopyApi, "driveState" | "driveShareList"> & {
    readonly cloudList: (input: {
      readonly bucketId: number;
      readonly prefix: string;
    }) => Promise<Omit<FilesCloudListResult, "bucket" | "prefix">>;
  },
  now: number = Date.now(),
): Promise<{ readonly copies: ReadonlyArray<CopyWithoutLink>; readonly more: number }> {
  const none = { copies: [], more: 0 };
  const drive = await api.driveState();
  if (!drive.available || drive.bucketId === null) return none;
  const { bucketId } = drive;
  const { folders } = await api.cloudList({ bucketId, prefix: `${SHARED_COPIES_FOLDER}/` });
  const own = folders.filter((folder) => OWN_FOLDER_PREFIX.test(folder.prefix));
  if (own.length === 0) return none;
  // After the folders, not before: a link made meanwhile must be on this list.
  const { shares } = await api.driveShareList();
  if (shares.length >= LISTED_LINKS_MAX) return none;
  const linked = new Set(shares.map(({ key }) => key.slice(0, key.lastIndexOf("/") + 1)));
  const left = own.filter((folder) => !linked.has(folder.prefix));
  const found = await Promise.all(
    left
      .slice(0, LEFT_COPIES_SHOWN)
      .map(async ({ prefix }) =>
        loneCopyIn(prefix, await api.cloudList({ bucketId, prefix }), now),
      ),
  );
  return {
    copies: found.filter((copy) => copy !== null),
    more: Math.max(0, left.length - LEFT_COPIES_SHOWN),
  };
}

/** The bucket, when the key is a link's own copy and a full, fresh list has no link to it. */
async function bucketOfUnusedCopy(api: LinkCopyApi, key: string): Promise<number | null> {
  if (!OWN_COPY_KEY.test(key)) return null;
  const { shares } = await api.driveShareList();
  if (shares.length >= LISTED_LINKS_MAX || shares.some((share) => share.key === key)) return null;
  const drive = await api.driveState();
  return drive.available ? drive.bucketId : null;
}

/**
 * Turn a link off. Nothing is deleted: the answer is the copy it leaves, or
 * null when there is none, another link opens it, or that can't be told.
 */
export async function turnOffLink(
  api: LinkCopyApi,
  share: Pick<FilesDriveShare, "id" | "key">,
): Promise<CopyLeft | null> {
  await api.driveShareRevoke({ id: share.id });
  const { key } = share;
  try {
    const bucketId = await bucketOfUnusedCopy(api, key);
    if (bucketId === null) return null;
    const folder = await api
      .cloudList({ bucketId, prefix: key.slice(0, key.lastIndexOf("/") + 1) })
      .catch(() => null);
    const copy = folder?.objects.find((object) => object.key === key);
    if (copy) return { key, size: copy.size };
    // A full list without it: the person has deleted the copy already.
    return folder?.listingSupported && !folder.truncated ? null : { key, size: null };
  } catch {
    // The link is off, that is what was asked; the copy stays.
    return null;
  }
}

/** "Delete copy": that one file, checked again, a link may have been made since. */
export async function deleteLinkCopy(api: LinkCopyApi, key: string): Promise<void> {
  const bucketId = await bucketOfUnusedCopy(api, key);
  if (bucketId === null) throw new Error("another link may open it.");
  await api.cloudDelete({ bucketId, key });
}
