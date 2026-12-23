/**
 * `drive_share_link` for a file of this computer: a copy in Uno Drive made
 * for that one link (its own folder, `@t3tools/shared/sharedCopy`), and what
 * to tell the person about links made earlier that open for more people.
 */
import * as fsp from "node:fs/promises";

import type {
  FilesCloudTransferResult,
  FilesDriveShare,
  FilesDriveShareList,
  FilesDriveState,
  FilesEntry,
} from "@t3tools/contracts";
import {
  copyKeyIn,
  linkOpensFor,
  newCopyFolder,
  olderLinksForOthers,
  withoutCopyFolder,
} from "@t3tools/shared/sharedCopy";
import type { SharePeople } from "@t3tools/shared/sharePeople";
import * as Effect from "effect/Effect";

import { isHiddenPath, resolveInsideRoot } from "../files/filesPaths.ts";

type Failure = { readonly message: string };

export interface DriveCopyDeps {
  readonly stat: (input: { readonly path: string }) => Effect.Effect<FilesEntry, Failure>;
  readonly driveState?: Effect.Effect<FilesDriveState, Failure>;
  readonly driveShareList?: Effect.Effect<FilesDriveShareList, Failure>;
  readonly cloudCopyToCloud?: (input: {
    readonly paths: ReadonlyArray<string>;
    readonly bucketId: number;
    readonly prefix?: string;
  }) => Effect.Effect<FilesCloudTransferResult, Failure>;
}

const fail = (message: string) => Effect.fail<Failure>({ message });

/** A copy of one file for one new link; its key. Hidden files stay on the computer, as in Files. */
export const copyForLink = (
  files: DriveCopyDeps,
  home: string,
  path: string,
  /** This computer's environment id: Share finds the link by it. */
  computer: string | null,
): Effect.Effect<string, Failure> =>
  Effect.gen(function* () {
    if (!files.driveState || !files.cloudCopyToCloud) {
      return yield* fail("Uno Drive isn't available in this Uno Work version.");
    }
    const target = yield* Effect.tryPromise({
      try: async () => {
        const root = await fsp.realpath(home);
        const real = await resolveInsideRoot(root, path);
        return { real, hidden: isHiddenPath(root, real) };
      },
      catch: (cause): Failure => ({
        message: cause instanceof Error ? cause.message : "Couldn't read this file.",
      }),
    });
    if (target.hidden) {
      return yield* fail("Hidden files and folders (names starting with a dot) can't be shared.");
    }
    const entry = yield* files.stat({ path: target.real });
    if (entry.kind !== "file") {
      return yield* fail("Only a file can be shared this way. Zip a folder first.");
    }
    const state = yield* files.driveState;
    if (!state.available || state.bucketId === null) {
      return yield* fail(state.message ?? "Uno Drive isn't available.");
    }
    const folder = newCopyFolder(target.real, { computer });
    const copied = yield* files.cloudCopyToCloud({
      paths: [target.real],
      bucketId: state.bucketId,
      prefix: `${folder}/`,
    });
    if (copied.files === 0) {
      const reason = copied.skipped[0]?.reason;
      return yield* fail(reason ? `Couldn't copy it: ${reason}.` : "Couldn't copy it.");
    }
    return copyKeyIn(folder, target.real);
  });

const describeLinks = (links: ReadonlyArray<FilesDriveShare>) =>
  links.slice(0, 10).map((link) => ({
    key: withoutCopyFolder(link.key),
    opensFor: linkOpensFor(link),
    madeAt: link.createdAt,
    expiresAt: link.expiresAt,
  }));

/**
 * A link only for some people closes nothing made before it: name the older
 * links that open the same file for others. `{}` when there are none.
 */
export const olderLinksNote = (
  files: Pick<DriveCopyDeps, "driveShareList">,
  made: {
    readonly id: number;
    readonly key: string;
    readonly name: string;
    readonly people: SharePeople | null;
  },
): Effect.Effect<Record<string, unknown>> => {
  const unknown = {
    olderLinksNote:
      "Couldn't check for older links to this file: if there are any, they still work. Tell the person; they turn them off in Uno Drive → Shared links.",
  };
  if (!files.driveShareList) return Effect.succeed(unknown);
  return files.driveShareList.pipe(
    Effect.map((list): Record<string, unknown> => {
      const older = olderLinksForOthers(list.shares, made);
      return older.length === 0
        ? {}
        : {
            olderLinks: describeLinks(older),
            olderLinksNote:
              "These older links to a file with this name still work and open for others. Tell the person in one line; they turn them off in Uno Drive → Shared links.",
          };
    }),
    Effect.catch(() => Effect.succeed(unknown)),
  );
};

/** Files `drive_save` replaced that people already open by a link: they now get the new one. */
export const replacedLinksNote = (
  files: Pick<DriveCopyDeps, "driveShareList">,
  replaced: ReadonlyArray<string>,
): Effect.Effect<Record<string, unknown>> => {
  if (!files.driveShareList || replaced.length === 0) return Effect.succeed({});
  return files.driveShareList.pipe(
    Effect.map((list): Record<string, unknown> => {
      const links = list.shares.filter((share) => replaced.includes(share.key));
      return links.length === 0
        ? {}
        : {
            linksToReplaced: describeLinks(links),
            linksToReplacedNote:
              "Links to the replaced files open the new ones now. If these people should not see the new file, tell the person at once: they turn a link off in Uno Drive → Shared links.",
          };
    }),
    Effect.catch(() => Effect.succeed({})),
  );
};
