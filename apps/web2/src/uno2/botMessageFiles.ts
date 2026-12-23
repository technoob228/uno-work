/**
 * What the person attached to a message to a bot, read back from its text.
 *
 * A bot message is text only: a picture, a file or another chat travels as a
 * short block saying where it is (`appendImagesToMessage`). The person never
 * sees that block: their line shows the picture itself, and files as chips.
 *
 * @module uno2/botMessageFiles
 */
export interface SentBotFile {
  readonly kind: "image" | "file" | "chat";
  readonly name: string;
  /** Where it was saved on a computer; null while it is still being saved. */
  readonly localPath: string | null;
  readonly shareUrl: string | null;
}

const BLOCK =
  /^\*\*([^\n]+?)\*\* \((image|file|chat|another chat's transcript, read it for context)\)((?:\n- (?:On the computer|Uno Drive|Link|Telegram): [^\n]*)*)$/gm;

const UNO_HOST = /(?:^|\.)(?:uno\.place|getuno\.xyz|uno4\.dev)$/;

/** Only a link of Uno Drive is loaded as a picture: a text can name any address. */
export function drivePictureUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const ours =
      url.protocol === "https:" &&
      UNO_HOST.test(url.hostname) &&
      /^\/api\/v1\/drive\/d\/[\w-]+$/.test(url.pathname);
    return ours ? url.toString() : null;
  } catch {
    return null;
  }
}

const field = (lines: string, label: string): string | null =>
  new RegExp(`^- ${label}: \`?([^\`\\n]+)\`?$`, "m").exec(lines)?.[1]?.trim() ?? null;

export function extractSentFiles(text: string): {
  readonly text: string;
  readonly files: readonly SentBotFile[];
} {
  if (!text.includes("** (")) return { text, files: [] };
  const files: SentBotFile[] = [];
  const rest = text.replace(BLOCK, (_block, name: string, kind: string, lines: string) => {
    files.push({
      kind: kind === "image" || kind === "file" ? kind : "chat",
      name: name.trim(),
      localPath: field(lines, "On the computer"),
      shareUrl: field(lines, "Link"),
    });
    return "";
  });
  if (files.length === 0) return { text, files };
  return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), files };
}

/** The message as text to copy: the words, then the names of what went with them. */
export function textWithFileNames(text: string, files: readonly SentBotFile[]): string {
  return [text, ...files.map((file) => file.name)].filter(Boolean).join("\n");
}
