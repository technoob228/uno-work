/**
 * Pictures in the bot composer (a screenshot dropped, pasted or picked).
 *
 * A bot message is text only, so a picture travels as a file: it is saved on
 * the chat's computer (`<project>/.uno/media/…` or `~/Recordings/…`, same as
 * voice clips) and copied to Uno Drive with a share link; the message carries
 * where to find it.
 *
 * @module components/uno2/botComposerImages
 */
import type { RawMediaWriterDeps } from "../../mediaCapture/rawMediaWriter";
import { saveRawMedia } from "../../mediaCapture/rawMediaWriter";
import { rememberLocalPicture } from "../../uno2/localPictures";

/** Big enough for a Retina full-screen screenshot, small enough to stay a chat attachment. */
export const MAX_IMAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "bmp",
  "tif",
  "tiff",
  "avif",
]);

export function isAttachableImageFile(file: {
  readonly name: string;
  readonly type: string;
}): boolean {
  const mime = file.type.toLowerCase().split(";")[0]?.trim() ?? "";
  // SVG is text the bot can read inline; it goes the text-file way.
  if (mime === "image/svg+xml") return false;
  if (mime.startsWith("image/")) return true;
  const base = (file.name.split(/[\\/]/).at(-1) ?? "").trim().toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return false;
  return IMAGE_EXTENSIONS.has(base.slice(dot + 1));
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/**
 * The name on disk: a timestamp first, so two pasted `image.png` never
 * overwrite each other, then the original name without path-hostile characters.
 */
export function botImageFileName(
  file: { readonly name: string; readonly type: string },
  date: Date,
): string {
  const stamp =
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}`;
  const raw = (file.name.split(/[\\/]/).at(-1) ?? "").trim();
  const cleaned = raw
    // oxlint-disable-next-line no-control-regex -- file names can't hold control characters.
    .replace(/[\u0000-\u001f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-120);
  const hasExtension = /\.[a-z0-9]{2,5}$/i.test(cleaned);
  // Only a picture gets an extension made up for it: `Makefile` stays `Makefile`.
  if (cleaned && !isAttachableImageFile(file)) return `${stamp} ${cleaned}`;
  const subtype = file.type.toLowerCase().split(";")[0]?.split("/")[1]?.trim() ?? "";
  const extension = subtype === "jpeg" ? "jpg" : subtype || "png";
  const name = cleaned ? (hasExtension ? cleaned : `${cleaned}.${extension}`) : `image.${extension}`;
  return `${stamp} ${name}`;
}

export interface SavedBotImage {
  /** Not a picture: another chat's transcript, or a file the bot opens itself. */
  readonly kind?: "chat" | "file";
  readonly name: string;
  readonly localPath: string;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
}

/** Saves a picture on the computer (then Uno Drive, best effort). Throws if the local save fails. */
export async function saveBotImage(
  deps: RawMediaWriterDeps,
  input: {
    readonly file: File;
    readonly projectCwd?: string | null | undefined;
    readonly date?: Date;
    readonly kind?: "chat" | "file";
  },
): Promise<SavedBotImage> {
  const date = input.date ?? new Date();
  const saved = await saveRawMedia(deps, {
    blob: input.file,
    fileName: botImageFileName(input.file, date),
    projectCwd: input.projectCwd,
    date,
    // A conversation or a document never gets a link anyone could open.
    createShareLink: input.kind === undefined,
  });
  if (input.kind === undefined) rememberLocalPicture(saved.localPath, input.file);
  return {
    ...(input.kind ? { kind: input.kind } : {}),
    name: input.file.name || "image",
    localPath: saved.localPath,
    driveKey: saved.driveKey,
    shareUrl: saved.shareUrl,
  };
}

/** Frames go to the computer a few at a time: a long recording has two dozen. */
const FRAMES_AT_ONCE = 4;

/**
 * A recording's key frames, saved like any picture, in their order. One that
 * couldn't be saved is left out: the recording's own text still goes.
 */
export async function saveRecordingFrames(
  deps: RawMediaWriterDeps,
  input: {
    readonly frames: readonly { readonly name: string; readonly blob: File }[];
    readonly projectCwd?: string | null | undefined;
  },
): Promise<SavedBotImage[]> {
  const saved: Array<SavedBotImage | null> = [];
  for (let from = 0; from < input.frames.length; from += FRAMES_AT_ONCE) {
    const batch = input.frames.slice(from, from + FRAMES_AT_ONCE).map((frame) =>
      saveBotImage(deps, { file: frame.blob, projectCwd: input.projectCwd }).catch(() => null),
    );
    saved.push(...(await Promise.all(batch)));
  }
  return saved.filter((image) => image !== null);
}

const KIND_LABELS = {
  image: "image",
  chat: "another chat's transcript, read it for context",
  file: "file",
} as const;

/** The message as sent: the text, then one short block per picture saying where it is. */
export function appendImagesToMessage(text: string, images: readonly SavedBotImage[]): string {
  if (images.length === 0) return text;
  const blocks = images.map((image) =>
    [
      `**${image.name}** (${KIND_LABELS[image.kind ?? "image"]})`,
      `- On the computer: \`${image.localPath}\``,
      image.driveKey ? `- Uno Drive: \`${image.driveKey}\`` : null,
      image.shareUrl ? `- Link: ${image.shareUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [text.trim(), ...blocks].filter(Boolean).join("\n\n");
}
