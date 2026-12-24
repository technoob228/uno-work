/**
 * Dictations that gave only words: the sound stays in this page until the
 * person saves it or the words leave the box. Nothing is written anywhere and
 * nothing goes to the agent before "Save voice".
 *
 * @module mediaCapture/heldVoice
 */
import { create } from "zustand";

import type { ClipOutcome, RecordedAudioClip } from "../hooks/useDictation";
import { ensureVoiceRecordingRuntime, useVoiceRecordingStore } from "./voiceRecordingStore";

export interface HeldVoice {
  readonly clip: RecordedAudioClip;
  /** `pending`: still being turned into words. */
  readonly heard: "pending" | ClipOutcome;
}

/** Where a saved recording goes: the box that sends it, and the folder it is written to. */
export interface VoiceSaveTarget {
  readonly threadKey: string;
  readonly environmentId: string | null;
  readonly projectCwd: string | null;
}

export const NO_HELD_VOICE: ReadonlyArray<HeldVoice> = [];

interface HeldVoiceState {
  /** By box: a chat's id, `bot:<id>`, Home. */
  readonly boxes: Readonly<Record<string, ReadonlyArray<HeldVoice>>>;
  readonly hold: (box: string, clip: RecordedAudioClip, heard: HeldVoice["heard"]) => void;
  readonly settle: (clip: RecordedAudioClip, heard: HeldVoice["heard"]) => void;
  /** Forgets the box's recordings; with `which`, only those it picks. */
  readonly drop: (box: string, which?: (held: HeldVoice) => boolean) => void;
}

export const useHeldVoice = create<HeldVoiceState>((set) => ({
  boxes: {},
  hold: (box, clip, heard) =>
    set(({ boxes }) => ({ boxes: { ...boxes, [box]: [...(boxes[box] ?? []), { clip, heard }] } })),
  // The recording itself is its id: Retry passes a copy around the same sound.
  settle: (clip, heard) =>
    set((state) => {
      const box = Object.keys(state.boxes).find((key) =>
        state.boxes[key]!.some((held) => held.clip.blob === clip.blob),
      );
      if (box === undefined) return state;
      const next = state.boxes[box]!.map((held) =>
        held.clip.blob === clip.blob ? { ...held, heard } : held,
      );
      return { boxes: { ...state.boxes, [box]: next } };
    }),
  drop: (box, which = () => true) =>
    set((state) => {
      const all = state.boxes[box];
      if (!all?.some(which)) return state;
      const left = all.filter((held) => !which(held));
      const { [box]: _gone, ...others } = state.boxes;
      return { boxes: left.length > 0 ? { ...others, [box]: left } : others };
    }),
}));

/** Speech with no words in the box to show for it: only the recording has it. */
export const isUnheard = (held: HeldVoice): boolean =>
  held.heard === "failed" || held.heard === "nothing";
/** The words are where they belong, or there were none: the recording is a spare. */
export const isSpare = (held: HeldVoice): boolean =>
  held.heard === "words" || held.heard === "nothing";

export const heldVoiceOf = (box: string): ReadonlyArray<HeldVoice> =>
  useHeldVoice.getState().boxes[box] ?? NO_HELD_VOICE;

/** "Save voice": the box's recordings are saved and go with its next message. */
export function saveHeldVoice(
  box: string,
  target: VoiceSaveTarget,
  which: (held: HeldVoice) => boolean = (held) => held.heard !== "pending",
): void {
  const picked = heldVoiceOf(box).filter(which);
  if (picked.length === 0) return;
  ensureVoiceRecordingRuntime();
  useHeldVoice.getState().drop(box, which);
  for (const { clip } of picked) {
    void useVoiceRecordingStore.getState().recordClip({ ...target, clip });
  }
}

/** How many recordings Send takes from a box with no words in it: a voice message. */
export const voiceMessageClips = (text: string, held: ReadonlyArray<HeldVoice>): number =>
  text.trim() === "" ? held.filter(isUnheard).length : 0;

/**
 * Send pressed on speech that never became words: the recording is the message.
 * With words in the box nothing is taken.
 */
export function saveVoiceMessage(box: string, text: string, target: VoiceSaveTarget): void {
  if (voiceMessageClips(text, heldVoiceOf(box)) > 0) saveHeldVoice(box, target, isUnheard);
}
