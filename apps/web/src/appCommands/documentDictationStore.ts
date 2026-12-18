/**
 * Whether dictation into the open document is on. The host
 * (`DocumentDictationHost`) owns the microphone; the document's Dictate
 * button, the phrase "диктую" and the hotkey only flip this.
 *
 * @module appCommands/documentDictationStore
 */
import { create } from "zustand";

export type DocumentDictationPhase = "off" | "starting" | "listening" | "finishing";

interface DocumentDictationState {
  readonly wanted: boolean;
  readonly phase: DocumentDictationPhase;
  /** Words still being heard (grey in the document). */
  readonly draft: string;
  readonly error: string | null;
  /** The next phrase goes to the brain (rule в: the quick-bar key pressed once). */
  readonly nextPhraseToBrain: boolean;
  /** The next stop drops the words still being heard instead of writing them. */
  readonly discardTake: boolean;
  readonly setWanted: (wanted: boolean) => void;
  /** Cancel (hotkey cancel, Esc): stop and write nothing of the take in progress. */
  readonly cancelTake: () => void;
  readonly setPhase: (phase: DocumentDictationPhase) => void;
  readonly setDraft: (draft: string) => void;
  readonly setError: (error: string | null) => void;
  readonly setNextPhraseToBrain: (value: boolean) => void;
}

export const useDocumentDictationStore = create<DocumentDictationState>((set) => ({
  wanted: false,
  phase: "off",
  draft: "",
  error: null,
  nextPhraseToBrain: false,
  discardTake: false,
  setWanted: (wanted) =>
    set({ wanted, ...(wanted ? { error: null, discardTake: false } : {}) }),
  cancelTake: () => set({ wanted: false, discardTake: true }),
  setPhase: (phase) => set({ phase }),
  setDraft: (draft) => set({ draft }),
  setError: (error) => set({ error }),
  setNextPhraseToBrain: (nextPhraseToBrain) => set({ nextPhraseToBrain }),
}));

// Live checks read the state from the page.
if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>)["__unoDocumentDictation"] =
    useDocumentDictationStore;
}
