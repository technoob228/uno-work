/**
 * Files waiting in a box that writes to a bot (the bot's chat, Home, the quick
 * bar): each is saved on the computer the moment it is dropped, pasted or
 * picked, and shows at once; Send only waits for the saving to finish.
 *
 * @module components/uno2/useBotAttachments
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { type SetStateAction, useCallback } from "react";

import { randomUUID } from "../../lib/utils";
import { realRawMediaWriterDeps } from "../../mediaCapture/rawMediaRuntime";
import { botErrorText } from "../../uno2/botErrorText";
import { localPictureUrl, rememberLocalPicture } from "../../uno2/localPictures";
import { pictureForBot } from "../../uno2/pictureForBot";
import { toastManager } from "../ui/toast";
import { useBoxFiles } from "./botBoxFiles";
import {
  isAttachableImageFile,
  MAX_IMAGE_ATTACHMENT_BYTES,
  type SavedBotImage,
  saveBotImage,
} from "./botComposerImages";

/** A file on its way to the computer; the message waits for it on Send. */
export interface BotAttachment {
  /** Not a picture: another chat's transcript, or a file the bot opens itself. */
  readonly kind?: "chat" | "file";
  readonly id: string;
  readonly name: string;
  /** A picture, drawn from the file itself. */
  readonly previewUrl?: string;
  readonly saved: Promise<SavedBotImage | null>;
}

export function useBotAttachments(target: {
  /** Which box: its files wait in it, open or not (botBoxFiles.ts). */
  readonly box: string;
  readonly environmentId: EnvironmentId | null;
  readonly projectCwd: string | null;
}): {
  readonly items: readonly BotAttachment[];
  readonly setItems: (next: SetStateAction<readonly BotAttachment[]>) => void;
  /** Files of any kind; false when there is no computer to save them on. */
  readonly add: (files: readonly File[]) => boolean;
  /** Another chat's transcript, under an id of its own: dropped twice, it is there once. */
  readonly addChat: (id: string, file: File) => void;
  readonly remove: (id: string) => void;
} {
  const { box, environmentId, projectCwd } = target;
  const [items, setItems] = useBoxFiles("saved", box);

  const remove = useCallback(
    (id: string) => setItems((prev) => prev.filter((item) => item.id !== id)),
    [setItems],
  );

  const start = useCallback(
    (file: File, id: string, kind?: "chat" | "file"): BotAttachment | null => {
      const name = file.name || "image";
      if (kind !== "chat" && file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
        toastManager.add({ type: "error", title: `${name} is larger than 50 MB` });
        return null;
      }
      if (!environmentId) {
        toastManager.add({
          type: "error",
          title: `Couldn't attach ${name}`,
          description: "Connect a computer first: the file is saved there for the bot.",
        });
        return null;
      }
      if (!kind) {
        // The thumbnail here, and the person's line while the picture is being saved.
        rememberLocalPicture(id, file);
        rememberLocalPicture(name, file);
      }
      const previewUrl = kind ? null : localPictureUrl(id);
      const saved = (async () =>
        saveBotImage(realRawMediaWriterDeps(environmentId), {
          file: kind ? file : await pictureForBot(file),
          projectCwd,
          ...(kind ? { kind } : {}),
        }))()
        .catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: `Couldn't attach ${name}`,
            description: botErrorText(error),
          });
          // It would not go with the message: don't leave it looking attached.
          remove(id);
          return null;
        });
      return { ...(kind ? { kind } : {}), ...(previewUrl ? { previewUrl } : {}), id, name, saved };
    },
    [environmentId, projectCwd, remove],
  );

  const add = useCallback(
    (files: readonly File[]) => {
      const added = files.flatMap(
        (file) =>
          start(file, randomUUID(), isAttachableImageFile(file) ? undefined : "file") ?? [],
      );
      if (added.length > 0) setItems((prev) => [...prev, ...added]);
      return added.length > 0;
    },
    [setItems, start],
  );

  const addChat = useCallback(
    (id: string, file: File) => {
      const added = start(file, id, "chat");
      if (added) setItems((prev) => [...prev.filter((item) => item.id !== id), added]);
    },
    [setItems, start],
  );

  return { items, setItems, add, addChat, remove };
}

/** What was saved of them, once all of them are. */
export async function savedAttachments(
  items: readonly BotAttachment[],
): Promise<readonly SavedBotImage[]> {
  const saved = await Promise.all(items.map((item) => item.saved));
  return saved.filter((item): item is SavedBotImage => item !== null);
}
