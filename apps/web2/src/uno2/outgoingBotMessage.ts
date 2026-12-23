/**
 * A message on its way out of a composer.
 *
 * Pictures and voice clips are saved on a computer before the bot can be told
 * where they are. The person's line must not wait for that: it shows as
 * `preview` in the frame Send was pressed, and `text` arrives when the files do.
 *
 * @module uno2/outgoingBotMessage
 */
import type { BotActivePanelContext } from "./types";

export interface PendingBotMessage {
  /** What the person's line says until the files are saved. */
  readonly preview: string;
  /** The words alone: kept through a reload while the files are being saved. */
  readonly typed?: string | undefined;
  /** The message as the bot gets it; null when nothing was left to send. */
  readonly text: Promise<string | null>;
  /** What was on the person's screen and camera while they spoke. */
  readonly seen?: Promise<BotActivePanelContext | undefined> | undefined;
}

export type OutgoingBotMessage = string | PendingBotMessage;

export function outgoingPreview(message: OutgoingBotMessage): string {
  return (typeof message === "string" ? message : message.preview).trim();
}

/** The line shown while files are being saved: the text, then what goes with it. */
export function previewWithFiles(
  text: string,
  files: {
    readonly saving: readonly { readonly name: string; readonly kind?: "chat" | "file" | undefined }[];
    readonly voiceClips: number;
  },
): string {
  const lines = files.saving.map((file) => `**${file.name}** (${file.kind ?? "image"})`);
  // A dictated message already says its words; a clip alone needs a line of its own.
  if (files.voiceClips > 0 && !text.trim() && lines.length === 0) lines.push("Voice message");
  return [text.trim(), ...lines].filter(Boolean).join("\n\n");
}

/**
 * Keeps messages in the order they were sent: a plain follow-up never overtakes
 * the one before it that still waits for its picture.
 */
export function createSendQueue() {
  let last: Promise<unknown> | null = null;
  return {
    get waiting(): boolean {
      return last !== null;
    },
    add<T>(prepare: () => Promise<T>): Promise<T> {
      const before = last;
      const run = (async () => {
        if (before) await before.catch(() => undefined);
        return prepare();
      })();
      last = run;
      const clear = () => {
        if (last === run) last = null;
      };
      run.then(clear, clear);
      return run;
    },
  };
}
