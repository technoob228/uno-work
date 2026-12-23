/**
 * The original sound of a phrase said to the Quick Bar.
 *
 * It is saved next to the chat's own dictations and travels with the words, so
 * the bot's chat shows a clip to play. One take is one clip: a new take, or a
 * phrase that went nowhere, leaves nothing for the next message.
 *
 * @module components/uno2/quickBarVoice
 */
import type { RecordedAudioClip } from "../../hooks/useDictation";
import type { VoiceRecordingForAgent } from "../../mediaCapture/voiceRecording";
import {
  ensureVoiceRecordingRuntime,
  useVoiceRecordingStore,
} from "../../mediaCapture/voiceRecordingStore";

const QUICK_BAR_VOICE_KEY = "quick-bar";
/** The file is on this computer's disk in a moment; the words don't wait longer for it. */
const SAVE_WAIT_MS = 1_500;

export function dropQuickBarVoice(): void {
  const store = useVoiceRecordingStore.getState();
  for (const item of store.items[QUICK_BAR_VOICE_KEY] ?? []) {
    store.remove(QUICK_BAR_VOICE_KEY, item.id);
  }
}

export function keepQuickBarVoice(
  clip: RecordedAudioClip,
  environmentId: string | null,
  projectCwd: string | null,
): void {
  dropQuickBarVoice();
  // Nowhere to save it: the words go without the sound.
  if (!environmentId) return;
  ensureVoiceRecordingRuntime();
  void useVoiceRecordingStore
    .getState()
    .recordClip({ threadKey: QUICK_BAR_VOICE_KEY, environmentId, projectCwd, clip });
}

/** The clip of this turn, given out once: to the first message that carries the person's words. */
export function takeQuickBarVoice(): () => Promise<readonly VoiceRecordingForAgent[]> {
  let left: Promise<readonly VoiceRecordingForAgent[]> | null = (async () => {
    const store = useVoiceRecordingStore.getState();
    await store.waitForLocalSaves(QUICK_BAR_VOICE_KEY, SAVE_WAIT_MS);
    return store.take(QUICK_BAR_VOICE_KEY).forAgent;
  })();
  return async () => {
    const clips = left;
    left = null;
    return clips ? await clips.catch(() => []) : [];
  };
}
