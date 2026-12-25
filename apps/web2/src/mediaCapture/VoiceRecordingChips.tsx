/**
 * Calm, zero-clutter UI indicators for raw voice audio recordings:
 * - `VoiceRecordingChips`: removable chips in ChatComposer, BotComposer, and HomeComposer.
 * - `VoiceRecordingMessagePills`: compact pills (with optional inline playback) in sent bubbles.
 *
 * @module mediaCapture/VoiceRecordingChips
 */
import {
  CheckIcon,
  CopyIcon,
  HardDriveIcon,
  LoaderCircleIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatClock } from "../screenRecording/recordingLogic";
import type { ParsedVoiceRecording } from "./voiceRecording";
import {
  type VoiceRecordingDraft,
  localVoiceUrl,
  useVoiceRecordingStore,
} from "./voiceRecordingStore";

function clipStatusLabel(clip: VoiceRecordingDraft): string {
  if (clip.status === "saving-local") return "Saving voice…";
  if (clip.status === "failed") return "Audio not saved";
  return clip.inProject ? "Saved to project" : "Saved to Recordings";
}

function clipTooltip(clip: VoiceRecordingDraft): string {
  const parts: string[] = [clip.name];
  if (clip.localPath) parts.push(`Local: ${clip.localPath}`);
  if (clip.driveKey) parts.push(`Uno Drive: ${clip.driveKey}`);
  else if (clip.status === "syncing-drive") parts.push("Syncing to Uno Drive…");
  else if (clip.error) parts.push(clip.error);
  return parts.join("\n");
}

/** Several takes saved together are one chip: the least finished of them speaks for all. */
function asOneClip(clips: ReadonlyArray<VoiceRecordingDraft>): VoiceRecordingDraft {
  const first = clips[0]!;
  if (clips.length === 1) return first;
  const slowest = (["saving-local", "failed", "syncing-drive", "saved-local"] as const)
    .map((status) => clips.find((clip) => clip.status === status))
    .find((clip) => clip !== undefined);
  return {
    ...(slowest ?? first),
    name: `${clips.length} recordings`,
    durationMs: clips.reduce((sum, clip) => sum + clip.durationMs, 0),
  };
}

/** The calm removable chip shown in a composer when voice recordings go with the message. */
export function VoiceRecordingChips(props: {
  readonly threadKey: string;
  readonly clips: ReadonlyArray<VoiceRecordingDraft>;
}) {
  const remove = useVoiceRecordingStore((state) => state.remove);
  if (props.clips.length === 0) return null;
  const clip = asOneClip(props.clips);
  return (
    <span
      data-testid="voice-recording-chip"
      data-status={clip.status}
      title={clipTooltip(clip)}
      className="inline-flex h-7 max-w-80 items-center gap-1.5 rounded-lg border border-border/80 bg-background ps-2 pe-1 text-xs text-foreground"
    >
      {clip.status === "saving-local" ? (
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      ) : clip.status === "failed" ? (
        <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      ) : (
        <MicIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate font-medium">{clipStatusLabel(clip)}</span>
      {props.clips.length > 1 ? (
        <span className="shrink-0 text-muted-foreground">{clip.name}</span>
      ) : null}
      {clip.durationMs > 0 ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {formatClock(clip.durationMs)}
        </span>
      ) : null}
      {clip.status === "syncing-drive" ? (
        <LoaderCircleIcon
          aria-label="Syncing to Uno Drive"
          className="size-3 shrink-0 animate-spin text-muted-foreground/70"
        />
      ) : clip.status === "saved" ? (
        <CheckIcon
          aria-label="Synced to Uno Drive"
          className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      ) : null}
      <button
        type="button"
        aria-label={`Remove ${clip.name}`}
        title="Send without attaching raw audio"
        data-testid="voice-recording-chip-remove"
        onClick={() => {
          for (const { id } of props.clips) remove(props.threadKey, id);
        }}
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </span>
  );
}

function VoiceRecordingPill(props: { readonly recording: ParsedVoiceRecording }) {
  const { recording } = props;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);

  const localUrl = localVoiceUrl(recording.name);
  const audioSrc =
    localUrl ??
    (recording.shareUrl
      ? `${recording.shareUrl}${recording.shareUrl.includes("?") ? "&" : "?"}view=1`
      : null);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
    } else {
      void audio.play().catch(() => setPlaying(false));
    }
  };

  const locationHint = recording.localPath?.includes("/.uno/media/")
    ? "In project"
    : recording.localPath
      ? "Recordings"
      : recording.driveKey
        ? "Uno Drive"
        : null;

  const tooltip = [
    recording.name,
    recording.localPath ? `Local: ${recording.localPath}` : null,
    recording.driveKey ? `Uno Drive: ${recording.driveKey}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <div
      data-testid="voice-recording-pill"
      title={tooltip}
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/80 bg-background/70 px-2 py-1 text-xs text-foreground"
    >
      {audioSrc ? (
        <>
          <audio
            ref={audioRef}
            src={audioSrc}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? `Pause ${recording.name}` : `Play ${recording.name}`}
            data-testid="voice-recording-play"
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
          >
            {playing ? <PauseIcon className="size-3" /> : <PlayIcon className="size-3" />}
          </button>
        </>
      ) : (
        <MicIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 truncate font-medium text-foreground/85">{recording.name}</span>
      {recording.duration ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">{recording.duration}</span>
      ) : null}
      {locationHint ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
          <HardDriveIcon className="size-3" />
          {locationHint}
        </span>
      ) : null}
      {recording.shareUrl ? (
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(recording.shareUrl!).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
          aria-label="Copy voice recording link"
          data-testid="voice-recording-copy-link"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <CopyIcon className="size-3" />
          {copied ? "Copied" : "Link"}
        </button>
      ) : null}
    </div>
  );
}

/** Compact audio indicator pills rendered inside sent user chat bubbles. */
export function VoiceRecordingMessagePills(props: {
  readonly recordings: ReadonlyArray<ParsedVoiceRecording>;
}) {
  if (props.recordings.length === 0) return null;
  const seen = new Map<string, number>();
  const keyed = props.recordings.map((recording) => {
    const base = `${recording.name}|${recording.timestamp ?? ""}|${recording.localPath ?? ""}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}#${count}`, recording };
  });
  return (
    <div className="mb-2 flex flex-wrap gap-1.5" data-testid="voice-recording-pills">
      {keyed.map(({ key, recording }) => (
        <VoiceRecordingPill key={key} recording={recording} />
      ))}
    </div>
  );
}
