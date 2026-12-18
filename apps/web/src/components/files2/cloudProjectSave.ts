/**
 * Files 2.0 — saving a text of a cloud project: every save is a new version in
 * the cloud at once (PROJECT_SYNC_SPEC §5, §7). Plugged into the document
 * buffer through its saver interface (`registerDocumentSaver`), never by
 * changing the buffer.
 *
 * - The save says which version it started from; the cloud merges edits of
 *   other places silently, and the merged text comes back into the editor.
 * - The same place changed elsewhere: the buffer gets a conflict with their
 *   text, and the person picks Compare / Keep mine / Take theirs.
 *   "Keep mine" is the buffer's forced save: it goes on top of their version
 *   with `expect_id` = their file, so nothing newer is overwritten unseen.
 * - A key in the text, or a path Uno never keeps: refused, with one calm line.
 *
 * @module components/files2/cloudProjectSave
 */
import { AccountSignInRequiredError } from "../../account/unoAccount";
import type { SaveDocContext, SaveDocResult } from "../../documentBuffer/documentBufferStore";
import {
  type CloudAuthor,
  readCloudFile,
  saveCloudChanges,
  type CloudAuthorKind,
  type CloudSaveResult,
} from "../../uno2/projectStoreClient";
import { cloudApiPath, keyRefusedLine } from "./cloudProjects";

/** The buffer id of a cloud project's file. */
export const cloudDocId = (ref: string, path: string) => `cloud:${ref}:${path}`;

interface CloudDocState {
  /** The version the text in the editor is based on. */
  version: string;
  /** The file's id in that version ("" — no file yet). */
  fileId: string;
  /** Set by a conflict: their version and their file, for "Keep mine". */
  theirs: {
    readonly version: string;
    readonly fileId: string;
    readonly by: CloudAuthor | null;
  } | null;
}

const docs = new Map<string, CloudDocState>();

/** The editor opened (or re-read) the file at this version. */
export function noteCloudBase(docId: string, version: string, fileId: string): void {
  const state = docs.get(docId);
  if (state) {
    state.version = version;
    state.fileId = fileId;
  } else docs.set(docId, { version, fileId, theirs: null });
}

/** "Take theirs": the editor now holds their text; later saves start from their version. */
export function takeCloudTheirs(docId: string): void {
  const state = docs.get(docId);
  if (!state?.theirs) return;
  state.version = state.theirs.version;
  state.fileId = state.theirs.fileId;
  state.theirs = null;
}

/** Who changed the place in a conflict; null — unknown. */
export function cloudConflictBy(docId: string): CloudAuthor | null {
  return docs.get(docId)?.theirs?.by ?? null;
}

export const PATH_REFUSED_TEXT =
  "Uno never keeps this file in the cloud (keys, .env, build folders).";

export interface CloudSaverDeps {
  readonly save: typeof saveCloudChanges;
  readonly read: typeof readCloudFile;
}

const realDeps: CloudSaverDeps = { save: saveCloudChanges, read: readCloudFile };

/** The saver of one cloud file, for `registerDocumentSaver`. */
export function makeCloudSaver(
  input: {
    readonly ref: string;
    readonly path: string;
    readonly author: { readonly kind: CloudAuthorKind; readonly name: string };
  },
  deps: CloudSaverDeps = realDeps,
): (ctx: SaveDocContext) => Promise<SaveDocResult> {
  const apiPath = cloudApiPath(input.path);
  return async (ctx) => {
    const state = docs.get(ctx.docId);
    if (!state) return { ok: false, kind: "error", message: "Open the file again to save it." };
    const keepMine = ctx.force && state.theirs !== null;
    const baseVersion = keepMine ? state.theirs!.version : state.version;
    let result: CloudSaveResult;
    try {
      result = await deps.save(input.ref, {
        baseVersion,
        message: input.author.name,
        author: input.author,
        changes: [
          {
            op: "put",
            path: apiPath,
            content: ctx.content,
            ...(keepMine ? { expectId: state.theirs!.fileId } : {}),
          },
        ],
      });
    } catch (error) {
      // Never the console's own words on the screen: the draft is kept, saving retries.
      return {
        ok: false,
        kind: "error",
        message:
          error instanceof AccountSignInRequiredError
            ? "Sign in with Uno to save it. Your text is kept."
            : "Couldn't save. Trying again soon.",
      };
    }
    if (result.ok) {
      state.version = result.version;
      state.theirs = null;
      if (result.merged.includes(apiPath)) {
        // Someone else's edits of other places were folded in: show the whole text.
        const merged = await deps.read(input.ref, apiPath, result.version).catch(() => null);
        if (merged?.content != null) {
          state.fileId = merged.id;
          return { ok: true, savedContent: merged.content, sha256: merged.id };
        }
      }
      return { ok: true };
    }
    if (result.kind === "conflict") {
      const mine = result.conflicts.find((conflict) => conflict.path === apiPath);
      const head = result.head;
      if (!head || !mine) {
        return { ok: false, kind: "error", message: "Couldn't save. Trying again soon." };
      }
      const theirs =
        mine.theirsId === ""
          ? { content: "", id: "" }
          : await deps.read(input.ref, apiPath, head.version).catch(() => null);
      if (!theirs || theirs.content == null) {
        return { ok: false, kind: "error", message: "Couldn't save. Trying again soon." };
      }
      state.theirs = { version: head.version, fileId: mine.theirsId, by: head.by };
      return {
        ok: false,
        kind: "conflict",
        externalContent: theirs.content,
        externalSha256: mine.theirsId,
      };
    }
    return {
      ok: false,
      kind: "error",
      message: result.kind === "key" ? keyRefusedLine(ctx.content) : PATH_REFUSED_TEXT,
    };
  };
}

/** Tests: forget every open cloud file. */
export function __resetCloudDocsForTests(): void {
  docs.clear();
}
