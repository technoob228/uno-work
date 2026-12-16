/**
 * Pure logic for raw voice recordings attached to chat messages:
 * file naming, `<voice_recording ...>` metadata block formatting for agents
 * (including the co-director handoff), and clean extraction back for chat UI
 * and prompt history recall.
 *
 * @module mediaCapture/voiceRecording
 */
import { formatClock } from "../screenRecording/recordingLogic";

export const VOICE_RECORDING_OPEN = "<voice_recording";
export const VOICE_RECORDING_CLOSE = "</voice_recording>";

export const VOICE_CO_DIRECTOR_HINT =
  "Raw original voice audio is saved above. If the person is recording voiceover takes or mixing editing instructions with spoken takes, react immediately as a co-director (note what landed well, what to re-record, suggest exact cuts/timestamps) and use this raw audio file directly for editing/rendering.";

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Best file extension for raw audio matching the recorder's MIME type. */
export function extensionForAudioMime(mimeType: string): "webm" | "m4a" | "mp4" | "ogg" {
  const base = (mimeType.split(";")[0] ?? mimeType).trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/m4a") return "m4a";
  if (base === "video/mp4") return "mp4";
  if (base.includes("ogg")) return "ogg";
  return "webm";
}

/** Shell-safe timestamped filename, e.g. `voice-2026-12-16-20-15-05.webm`. */
export function voiceRecordingFileName(date: Date, mimeType: string): string {
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const time = `${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}`;
  return `voice-${day}-${time}.${extensionForAudioMime(mimeType)}`;
}

export interface VoiceRecordingForAgent {
  readonly name: string;
  readonly durationMs: number;
  readonly startedAtIso: string;
  readonly localPath: string | null;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
}

export interface ParsedVoiceRecording {
  readonly name: string;
  readonly duration: string;
  readonly timestamp: string | null;
  readonly localPath: string | null;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** Formats one `<voice_recording ...>` metadata block for the agent. */
export function buildVoiceRecordingBlock(recording: VoiceRecordingForAgent): string {
  const attrs = [
    `name="${escapeAttr(recording.name)}"`,
    `duration="${formatClock(recording.durationMs)}"`,
    recording.startedAtIso ? `timestamp="${escapeAttr(recording.startedAtIso)}"` : null,
    recording.localPath ? `path="${escapeAttr(recording.localPath)}"` : null,
    recording.driveKey ? `drive_key="${escapeAttr(recording.driveKey)}"` : null,
    recording.shareUrl ? `link="${escapeAttr(recording.shareUrl)}"` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return [`${VOICE_RECORDING_OPEN} ${attrs}>`, VOICE_CO_DIRECTOR_HINT, VOICE_RECORDING_CLOSE].join(
    "\n",
  );
}

/** Appends one or more `<voice_recording>` blocks after the user's message text. */
export function appendVoiceRecordingsToPrompt(
  prompt: string,
  recordings: ReadonlyArray<VoiceRecordingForAgent>,
): string {
  if (recordings.length === 0) return prompt;
  const blocks = recordings.map(buildVoiceRecordingBlock).join("\n\n");
  const trimmed = prompt.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${blocks}` : blocks;
}

/**
 * Strips all `<voice_recording ...>...</voice_recording>` blocks from a user
 * message so chat bubbles and prompt history only show the person's clean text
 * while rendering each voice recording as a compact pill.
 */
export function extractVoiceRecordingBlocks(text: string): {
  readonly text: string;
  readonly recordings: ReadonlyArray<ParsedVoiceRecording>;
} {
  if (!text.includes(`${VOICE_RECORDING_OPEN} `)) {
    return { text, recordings: [] };
  }
  const recordings: ParsedVoiceRecording[] = [];
  const kept: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const start = text.indexOf(`${VOICE_RECORDING_OPEN} `, cursor);
    if (start === -1) {
      kept.push(text.slice(cursor));
      break;
    }
    const end = text.indexOf(VOICE_RECORDING_CLOSE, start);
    if (end === -1) {
      kept.push(text.slice(cursor));
      break;
    }
    const headerEnd = text.indexOf(">", start);
    if (headerEnd === -1 || headerEnd > end) {
      kept.push(text.slice(cursor));
      break;
    }
    kept.push(text.slice(cursor, start));
    const header = text.slice(start + VOICE_RECORDING_OPEN.length, headerEnd);
    const read = (key: string): string | null => {
      const match = new RegExp(`(?:^|\\s)${key}="([^"]*)"`).exec(header);
      return match ? unescapeAttr(match[1] ?? "") : null;
    };
    recordings.push({
      name: read("name") ?? "Voice recording",
      duration: read("duration") ?? "",
      timestamp: read("timestamp"),
      localPath: read("path"),
      driveKey: read("drive_key"),
      shareUrl: read("link"),
    });
    cursor = end + VOICE_RECORDING_CLOSE.length;
  }

  if (recordings.length === 0) return { text, recordings: [] };

  const cleaned = kept
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("\n\n");

  return { text: cleaned, recordings };
}
