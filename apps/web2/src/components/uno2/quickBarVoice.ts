/**
 * "Save" on a phrase the Quick Bar couldn't hear: its recording becomes a file
 * in the bot's project (or Recordings). The bar never does it by itself, and no
 * message carries it: what was said goes to the bot as words.
 *
 * @module components/uno2/quickBarVoice
 */
import type { RecordedAudioClip } from "../../hooks/useDictation";
import {
  ensureVoiceRecordingRuntime,
  useVoiceRecordingStore,
} from "../../mediaCapture/voiceRecordingStore";

const QUICK_BAR_VOICE_KEY = "quick-bar";
const SAVE_WAIT_MS = 30_000;

/** True once the file is on the disk; its copy in Uno Drive follows by itself. */
export async function saveQuickBarVoice(
  clip: RecordedAudioClip,
  environmentId: string,
  projectCwd: string | null,
): Promise<boolean> {
  ensureVoiceRecordingRuntime();
  const store = useVoiceRecordingStore.getState();
  const target = { threadKey: QUICK_BAR_VOICE_KEY, environmentId, projectCwd };
  const id = await store.recordClip({ ...target, clip });
  await store.waitForLocalSaves(QUICK_BAR_VOICE_KEY, SAVE_WAIT_MS);
  const items = useVoiceRecordingStore.getState().items[QUICK_BAR_VOICE_KEY] ?? [];
  const saved = items.some((item) => item.id === id && item.localPath !== null);
  store.remove(QUICK_BAR_VOICE_KEY, id);
  return saved;
}
