/**
 * Dictation into the open document (spec §4.9). Owns the microphone while
 * dictation is on; words land at the document's cursor as operations (grey
 * while still heard, black once final), exact commands run when a phrase ends
 * with a pause, and "Uno, …" goes to the bot's brain with the paragraph.
 *
 * A long dictation outlives one speech-to-text session: when a take ends while
 * dictation is still wanted, the next one starts.
 *
 * @module appCommands/DocumentDictationHost
 */
import { appCommandSpec } from "@t3tools/shared/appCommands";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { showCommandToast } from "./commandToast";
import {
  activeLiveDocument,
  caretContext,
  insertFinalText,
  liveDocumentHasFocus,
  type LiveDocument,
  setDraftWords,
} from "../documentBuffer/liveDocumentEditor";
import { useDictation } from "../hooks/useDictation";
import { workDictationStore } from "../uno2/workHotkeys";
import { sendToBrain } from "./brainBridge";
import { COMMAND_PAUSE_MS } from "./commandGrammar";
import { currentAppCommandBot, registerStopParticipant, runAppCommand } from "./commandBus";
import { type DictationAction, DictationPlanner } from "./dictationPlanner";
import { useDocumentDictationStore } from "./documentDictationStore";
import { currentGrammarContext } from "./spokenPhrase";
import { median, recordVoiceMetric } from "./voiceMetrics";

const SPEECH_LEVEL = 0.1;
/** Words unchanged this long after the voice stopped: the stream has caught up. */
const WORDS_SETTLED_MS = 300;
const MAX_RESTARTS_WITHOUT_WORDS = 2;

/** The last 400 events, no words kept elsewhere: live checks read `window.__unoDictationTrace`. */
function trace(entry: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  const holder = window as unknown as { __unoDictationTrace?: unknown[] };
  const list = (holder.__unoDictationTrace ??= []);
  list.push({ t: Math.round(performance.now()), ...entry });
  if (list.length > 400) list.splice(0, list.length - 400);
}

function now(): number {
  return performance.now();
}

interface TakeStats {
  startedAt: number;
  firstSpeechAt: number | null;
  firstWordAt: number | null;
  words: number;
  paintLags: number[];
}

export function DocumentDictationHost() {
  const wanted = useDocumentDictationStore((state) => state.wanted);
  const plannerRef = useRef<DictationPlanner | null>(null);
  const pauseTimerRef = useRef<number | null>(null);
  const lastWordAtRef = useRef<number | null>(null);
  const lastVoiceAtRef = useRef<number | null>(null);
  const maxLevelRef = useRef(0);
  const lastSegmentsRef = useRef("");
  const statsRef = useRef<TakeStats | null>(null);
  const restartsRef = useRef(0);
  const docRef = useRef<LiveDocument | null>(null);

  const targetDoc = (): LiveDocument | null => {
    const doc = docRef.current?.root.isConnected ? docRef.current : activeLiveDocument();
    docRef.current = doc;
    return doc;
  };

  const run = (actions: readonly DictationAction[], updateAt: number) => {
    trace({ actions: actions.filter((action) => action.type !== "draft") });
    const doc = targetDoc();
    if (!doc) {
      if (actions.some((action) => action.type !== "draft")) {
        useDocumentDictationStore.getState().setWanted(false);
        showCommandToast({
          title: "Dictation stopped: the document closed",
          tone: "info",
          action: null,
          timeoutMs: 5000,
        });
      }
      return;
    }
    for (const action of actions) {
      switch (action.type) {
        case "draft":
          setDraftWords(doc, action.text);
          useDocumentDictationStore.getState().setDraft(action.text);
          break;
        case "text":
          insertFinalText(doc, action.text);
          trace({ caret: caretContext(doc) });
          break;
        case "command": {
          const { id, args } = action.command;
          const lastWordAt = lastWordAtRef.current ?? updateAt;
          void runAppCommand(id, args, {
            source: "dictation",
            phrase: action.phrase,
            phraseAt: lastWordAt,
            lastWordAt,
            insertAsText: (text) => {
              const target = targetDoc();
              if (target) insertFinalText(target, text);
            },
          });
          break;
        }
        case "rollback":
          // The words went on: it was not a command. Its words come back as text.
          recordVoiceMetric({
            kind: "draft-rollback",
            commandId: action.commandId,
            source: "dictation",
          });
          if (action.undo) void runAppCommand("app.undo", {}, { source: "dictation", quiet: true });
          break;
        case "brain": {
          const botId = action.botId ?? currentAppCommandBot();
          recordVoiceMetric({ kind: "to-brain", source: "dictation" });
          if (botId) {
            const paragraph = (
              doc.caret?.startContainer.parentElement?.closest("p,li,h1,h2,h3")?.textContent ?? ""
            ).slice(0, 2_000);
            void sendToBrain(botId, {
              text: action.text,
              activePanel: {
                source: doc.docId?.startsWith("botdoc") ? "bot_doc" : "file",
                title: doc.title.replace(/^Contents of /, ""),
                content_excerpt: `The person is dictating into this document; the paragraph at the cursor:\n${paragraph}`,
              },
            });
          }
          break;
        }
      }
    }
    // Words → on screen: the work above is synchronous DOM; the paint is next frame.
    const stats = statsRef.current;
    if (stats && actions.some((action) => action.type === "draft" || action.type === "text")) {
      requestAnimationFrame(() => stats.paintLags.push(now() - updateAt));
    }
  };

  /**
   * Rule (а): a pause is 0.4 s with no new words AND no voice in the
   * microphone — the stream's own gaps between updates are not pauses.
   */
  const schedulePause = (delay: number) => {
    clearPauseTimer();
    pauseTimerRef.current = window.setTimeout(() => {
      pauseTimerRef.current = null;
      // Speech-to-text lags the voice by ~0.2–0.3 s: the words must also have settled.
      const at = now();
      const voiceAgo = at - (lastVoiceAtRef.current ?? 0);
      const wordsAgo = at - (lastWordAtRef.current ?? 0);
      const wait = Math.max(COMMAND_PAUSE_MS - voiceAgo, WORDS_SETTLED_MS - wordsAgo);
      if (wait > 0) {
        schedulePause(wait + 10);
        return;
      }
      const current = plannerRef.current;
      trace({
        pause: true,
        voiceAgo: Math.round(voiceAgo),
        wordsAgo: Math.round(wordsAgo),
        maxLevel: Math.round(maxLevelRef.current * 100) / 100,
      });
      maxLevelRef.current = 0;
      if (current) run(current.pause(), now());
    }, delay);
  };

  const clearPauseTimer = () => {
    if (pauseTimerRef.current !== null) window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = null;
  };

  const finishStats = () => {
    const stats = statsRef.current;
    statsRef.current = null;
    if (!stats || stats.words === 0) return;
    recordVoiceMetric({
      kind: "dictation",
      source: "dictation",
      firstWordLagMs:
        stats.firstSpeechAt !== null && stats.firstWordAt !== null
          ? Math.round(stats.firstWordAt - stats.firstSpeechAt)
          : null,
      paintLagMedianMs: (() => {
        const value = median(stats.paintLags);
        return value === null ? null : Math.round(value);
      })(),
      words: stats.words,
    });
  };

  const dictation = useDictation({
    onLiveStart: () => {
      lastSegmentsRef.current = "";
      plannerRef.current = new DictationPlanner({
        undoable: (id) => appCommandSpec(id).undoable,
        context: currentGrammarContext,
        takeNextToBrain: () => {
          const store = useDocumentDictationStore.getState();
          if (!store.nextPhraseToBrain) return false;
          store.setNextPhraseToBrain(false);
          return true;
        },
      });
      statsRef.current = {
        startedAt: now(),
        firstSpeechAt: null,
        firstWordAt: null,
        words: 0,
        paintLags: [],
      };
      useDocumentDictationStore.getState().setPhase("listening");
    },
    onLevel: (level) => {
      if (level > maxLevelRef.current) maxLevelRef.current = level;
      if (level < SPEECH_LEVEL) return;
      const at = now();
      lastVoiceAtRef.current = at;
      const stats = statsRef.current;
      if (stats && stats.firstSpeechAt === null) stats.firstSpeechAt = at;
    },
    onSegments: (committed, partial) => {
      const planner = plannerRef.current;
      if (!planner) return;
      const at = now();
      // The stream repeats unchanged words while it listens: only new words restart the pause.
      const key = `${committed.join(" ")}|${partial}`;
      if (key === lastSegmentsRef.current) return;
      lastSegmentsRef.current = key;
      trace({ committed: committed.length, partial });
      const stats = statsRef.current;
      if (stats) {
        if (stats.firstWordAt === null && (partial.trim() || committed.length > 0))
          stats.firstWordAt = at;
        stats.words = (committed.join(" ") + " " + partial).split(/\s+/).filter(Boolean).length;
      }
      lastWordAtRef.current = at;
      restartsRef.current = 0;
      run(planner.update(committed, partial), at);
      schedulePause(COMMAND_PAUSE_MS);
    },
    onTranscript: (text) => {
      clearPauseTimer();
      const planner = plannerRef.current;
      plannerRef.current = null;
      if (planner) run(planner.finish(text), now());
      else {
        // The batch path (no live words): one phrase.
        const fallback = new DictationPlanner({
          context: currentGrammarContext,
          takeNextToBrain: () => false,
        });
        run(fallback.finish(text), now());
      }
      finishStats();
    },
    onLiveCancel: () => {
      clearPauseTimer();
      const doc = targetDoc();
      if (doc) setDraftWords(doc, "");
      plannerRef.current = null;
      finishStats();
    },
    onError: (error, _retry, heard) => {
      clearPauseTimer();
      // What was heard is already on its way into the document, and there is no Retry here:
      // a second hearing would write it twice.
      if (heard && plannerRef.current) run(plannerRef.current.finish(heard), now());
      if (heard) dictationRef.current.discardRetry();
      const message = heard ? "only part of it was heard, say the end again" : error;
      plannerRef.current = null;
      finishStats();
      // Silence is not an error while dictating: listen again (a few times).
      if (/no speech|nothing/i.test(message) && restartsRef.current < MAX_RESTARTS_WITHOUT_WORDS) {
        restartsRef.current += 1;
        return;
      }
      useDocumentDictationStore.getState().setWanted(false);
      useDocumentDictationStore.getState().setError(message);
      showCommandToast({
        title: `Dictation stopped: ${message}`,
        tone: "error",
        action: null,
        timeoutMs: 5000,
      });
    },
  });

  const dictationRef = useRef(dictation);
  dictationRef.current = dictation;

  // Wanted ↔ the microphone.
  useEffect(() => {
    const current = dictationRef.current;
    const store = useDocumentDictationStore.getState();
    if (wanted && current.state === "idle") {
      docRef.current = activeLiveDocument();
      store.setPhase("starting");
      void current.start();
    } else if (!wanted && current.state === "recording") {
      store.setPhase("finishing");
      if (store.discardTake) {
        // Cancelled: the words still being heard are dropped, nothing is written.
        useDocumentDictationStore.setState({ discardTake: false });
        current.cancel();
      } else {
        current.stop();
      }
    } else if (!wanted && current.state === "idle") {
      store.setPhase("off");
      store.setDraft("");
    }
  }, [wanted, dictation.state]);

  // "стоп" stops dictation like everything else.
  useEffect(
    () =>
      registerStopParticipant(() => {
        useDocumentDictationStore.getState().setWanted(false);
      }),
    [],
  );

  // Holding the bot hotkey while the document has focus dictates into it.
  const signal = useSyncExternalStore(
    workDictationStore.subscribe,
    workDictationStore.get,
    () => null,
  );
  const ownedHotkeyRef = useRef(false);
  const handledSeqRef = useRef(0);
  useEffect(() => {
    if (!signal || signal.seq <= handledSeqRef.current) return;
    handledSeqRef.current = signal.seq;
    const store = useDocumentDictationStore.getState();
    if ((signal.action === "start" || signal.action === "retarget") && liveDocumentHasFocus()) {
      ownedHotkeyRef.current = true;
      store.setWanted(true);
    } else if (signal.action === "send" && ownedHotkeyRef.current) {
      ownedHotkeyRef.current = false;
      store.setWanted(false);
    } else if (signal.action === "cancel" && ownedHotkeyRef.current) {
      ownedHotkeyRef.current = false;
      store.cancelTake();
    }
  }, [signal]);

  // Esc in the document while dictating: cancel the take, write nothing of it. Only there,
  // and the key still reaches everything else (⌘K, a dialog close on the same press).
  useEffect(() => {
    if (!wanted) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !liveDocumentHasFocus()) return;
      useDocumentDictationStore.getState().cancelTake();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wanted]);

  return null;
}
