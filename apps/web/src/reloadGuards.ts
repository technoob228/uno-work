/**
 * What the stores keep only in this page until it is sent: reasons not to load
 * the page again by itself. Imported once, by the root route. A component that
 * holds something itself says so with `useReloadHold`.
 */
import { useChatBoxFiles } from "./components/chat/chatBoxFiles";
import { useComposerDropStore } from "./components/chat/chatDrop";
import { useComposerFileHandoffStore } from "./components/computer/composerFileHandoffStore";
import { useComposerDraftStore } from "./composerDraftStore";
import { hasActiveProjectUpload } from "./projectUploadJobs";
import { guardReload, reloadLosesWork } from "./reloadHold";
import { useScreenRecordingStore } from "./screenRecording/recordingStore";

declare global {
  interface Window {
    /** The desktop shell asks it before it loads a new interface in an idle window. */
    __unoReloadLosesWork?: () => boolean;
  }
}

const holdsAny = (byKey: Readonly<Record<string, unknown>>) => Object.keys(byKey).length > 0;

// From the start of a recording until it's sent or removed: its card is only here.
guardReload(() => {
  const { session, items } = useScreenRecordingStore.getState();
  return session.phase !== "idle" || holdsAny(items);
});
guardReload(() => holdsAny(useChatBoxFiles.getState().boxes));
// On their way to a chat that isn't open yet: its box takes them when it opens.
guardReload(
  () =>
    holdsAny(useComposerDropStore.getState().pending) ||
    holdsAny(useComposerFileHandoffStore.getState().pending),
);
// A picture in a draft is kept in the browser, unless it didn't fit there (or not yet).
guardReload(() =>
  Object.values(useComposerDraftStore.getState().draftsByThreadKey).some((draft) =>
    draft.images.some((image) => !draft.persistedAttachments.some((kept) => kept.id === image.id)),
  ),
);
guardReload(hasActiveProjectUpload);

window.__unoReloadLosesWork = reloadLosesWork;
