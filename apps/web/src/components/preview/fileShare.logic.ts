/**
 * What ↗ on a file in the panel does (w0138, point 8, Misha 16.10):
 *
 * - Desktop app: a small menu — "Open in <editor>" (as before) and
 *   "Share with a link…".
 * - Work on a cloud computer: ↗ is the Share button itself.
 *
 * And how the link is made: a file on a computer with a public address (a
 * cloud computer) gets a link from that computer — it wakes up for the
 * visitor. A file on the laptop can't be reached from the internet, so Share
 * first uploads a copy to Cloud storage and shares that.
 */

import { SHARED_COPIES_FOLDER } from "@t3tools/shared/sharedCopy";

export type FileShareRoute = "computer-link" | "cloud-copy";

export interface FileActionPlan {
  /** ↗ opens a menu with "Open in <editor>" (desktop) or is the Share button (cloud). */
  readonly menu: boolean;
  readonly share: FileShareRoute;
}

export function planFileActions(input: {
  readonly desktop: boolean;
  /** The file lives on the computer this app runs on (the laptop). */
  readonly onThisLaptop: boolean;
}): FileActionPlan {
  return {
    menu: input.desktop,
    share: input.desktop && input.onThisLaptop ? "cloud-copy" : "computer-link",
  };
}

/** Why a link goes to a copy. Only a computer known to be out of reach is called that. */
export function cloudCopyReason(computerName: string, reachable: boolean | null): string {
  const place = `Cloud storage → ${SHARED_COPIES_FOLDER}/`;
  return reachable === false
    ? `${computerName} can't be reached from the internet, so Uno puts a copy in ${place} and links to it.`
    : `Uno puts a copy in ${place} and links to it. The link opens even when the computer is off.`;
}
