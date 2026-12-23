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
const OWN_FOLDER_IN_KEY = new RegExp(`^(${COPY_FOLDERS})/${OWN_FOLDER}/`);

/** A folder for one link: `Shared/<128 random bits>`, no slash at the end. */
export function newCopyFolder(parent: string = SHARED_COPIES_FOLDER): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const random = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${parent}/${random}`;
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
  linkKey?: string,
): Promise<string> {
  const folder =
    linkKey === undefined ? newCopyFolder() : linkKey.slice(0, linkKey.lastIndexOf("/"));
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
