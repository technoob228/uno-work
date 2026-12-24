/**
 * useDictation - Live word-by-word voice input for Quick Bar, chat, and Home composers.
 *
 * Primary path: captures 16 kHz mono PCM via `startPcmDictationCapture` (0 ms start,
 * zero duplicate `getUserMedia` streams) and streams chunks through the local backend
 * (`server.streamTranscribeAudio`) to `elevenlabs/scribe-v3-live` (via Uno Gateway or
 * OpenRouter Realtime WS). Words appear live via `onLiveUpdate` as the person speaks,
 * and stopping finalizes cleanly without a redundant Whisper wait.
 *
 * Seamless fallback & Retry: if live streaming is unavailable or busy before
 * any words land, recording continues uninterrupted and stopping ships the
 * captured PCM as a WAV file through `onAudioClip` (if provided) or batch
 * `server.transcribeAudio`; if that fails too, the recording stays in memory
 * so the Retry chip can resend it.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
  type UnoTranscribeStreamEvent,
} from "@t3tools/contracts";
import { joinHeardPhrases } from "@t3tools/shared/heardPhrases";

import { readLocalApi } from "../localApi";
import { holdCapturing } from "../screenRecording/capturing";
import { rememberDictationLanguage, resolveDictationLanguageHint } from "./dictationLanguage";
import { retryWithoutLanguageHint } from "./dictationRetry";
import { stripPhantomLines } from "./dictationPhantoms";
import {
  MIC_DENIED_MESSAGE,
  PART_HEARD_MESSAGE,
  type DictationDraft,
  dictationErrorMessage,
  isNothingHeard,
  tidyDictationText,
} from "./dictationDraft";
import {
  bytesToBase64,
  encodeWavFromPcm16,
  hasSpeechEnergy,
  isPcmCaptureSupported,
  type PcmCaptureResult,
  type PcmDictationCapture,
  startPcmDictationCapture,
} from "./pcmCapture";

export type DictationState = "idle" | "recording" | "transcribing";

/** Safari records audio/mp4; everything else prefers opus-in-webm. */
const RECORDER_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];
/** Clean voice quality (~960 KB/min) suitable for both STT and editing/voiceover takes. */
const RAW_VOICE_AUDIO_BPS = 128_000;
const MAX_PENDING_CHUNKS = 45;
const STOP_STREAM_SAFETY_TIMEOUT_MS = 6_000;

const pickRecorderMimeType = (): string | undefined =>
  RECORDER_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate));

function createAudioRecorder(stream: MediaStream, mimeType: string | undefined): MediaRecorder {
  try {
    return new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      audioBitsPerSecond: RAW_VOICE_AUDIO_BPS,
    });
  } catch {
    return new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  }
}

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read recorded audio."));
    reader.onload = () => {
      const dataUrl = String(reader.result ?? "");
      const commaIndex = dataUrl.indexOf(",");
      resolve(commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : "");
    };
    reader.readAsDataURL(blob);
  });

const isMediaRecorderSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.mediaDevices?.getUserMedia === "function" &&
  typeof MediaRecorder !== "undefined";

export const isDictationSupported = (): boolean =>
  isPcmCaptureSupported() || isMediaRecorderSupported();

const createSessionId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `dict-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/** Raw recorded voice clip metadata + bytes exposed on stop. */
export interface RecordedAudioClip {
  readonly audioBase64: string;
  readonly mimeType: string;
  readonly fileName: string;
  readonly blob: Blob;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationMs: number;
}

/**
 * What became of a recording: its words were heard, there were none, or it
 * failed on the way and can be sent again.
 */
export type ClipOutcome = "words" | "nothing" | "failed";

/** A recording that failed to turn into text, kept for Retry. */
interface FailedClip extends RecordedAudioClip {
  readonly captured: DictationDraft | null;
}

interface ActiveLiveTake {
  readonly sessionId: string;
  readonly seq: number;
  readonly capture: PcmDictationCapture;
  readonly startedAtIso: string;
  readonly capturedAtStart: DictationDraft | null;
  streamReady: boolean;
  fallbackToBatch: boolean;
  stopping: boolean;
  /** The words are known and wait a moment for the sound. */
  finishing: boolean;
  cancelled: boolean;
  settled: boolean;
  doneReceived: boolean;
  fatalError: string | null;
  readonly committed: string[];
  partial: string;
  readonly pendingChunks: Uint8Array[];
  streamPromise: Promise<void> | null;
}

function classifyMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return MIC_DENIED_MESSAGE;
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone found — check input device in System Settings.";
  }
  return "Microphone is busy in another app — try again.";
}

async function buildWavClipFromPcm(
  capture: PcmCaptureResult,
  startedAtIso: string,
): Promise<RecordedAudioClip> {
  const endedAtIso = new Date().toISOString();
  const blob = encodeWavFromPcm16(capture.pcmChunks, capture.sampleRate);
  const audioBase64 = await blobToBase64(blob);
  return {
    audioBase64,
    mimeType: "audio/wav",
    fileName: "dictation.wav",
    blob,
    startedAtIso,
    endedAtIso,
    durationMs: capture.durationMs,
  };
}

export function useDictation(callbacks: {
  /** `captured`: the box as it was when the recording started/stopped (see `resolveDictationInsert`). */
  readonly onTranscript: (text: string, captured: DictationDraft | null) => void;
  /**
   * `retry`: the recording is kept and can be sent again (null: nothing to resend).
   * `heard`: the live words before they stopped halfway, when only those are known.
   */
  readonly onError: (message: string, retry: (() => void) | null, heard?: string) => void;
  /** The box right now — read when recording starts/stops. */
  readonly captureDraft?: () => DictationDraft | null;
  /** Called right when live recording begins so the composer can anchor the provisional range. */
  readonly onLiveStart?: (captured: DictationDraft | null) => void;
  /** Called repeatedly with combined committed + partial words while speaking. */
  readonly onLiveUpdate?: (liveText: string) => void;
  /**
   * The same live words, split: segments the stream has committed (after its
   * own silence) and the words still being heard. Document dictation needs the
   * split to tell a finished phrase from one in progress.
   */
  readonly onSegments?: (committed: readonly string[], partial: string) => void;
  /** Called when a live take is cancelled or ends empty so provisional text rolls back. */
  readonly onLiveCancel?: () => void;
  /**
   * Optional direct-audio fallback handler (only invoked when streaming STT did
   * not already transcribe the take). Return `true` if handled directly.
   */
  readonly onAudioClip?: (clip: RecordedAudioClip) => Promise<boolean>;
  /** Called once right after a non-empty clip stops recording, before its words are known. */
  readonly onRecordedClip?: (clip: RecordedAudioClip) => void;
  /** What became of that clip; right before `onTranscript` or `onError`, and after each Retry. */
  readonly onClipSettled?: (clip: RecordedAudioClip, outcome: ClipOutcome) => void;
  /** Optional live normalized 0..1 microphone RMS level callback. */
  readonly onLevel?: (level: number) => void;
  /** ISO-639-1 hint; omitted = the hint from recent takes / locale (`resolveDictationLanguageHint`). */
  readonly language?: string | undefined;
  /** Known macOS microphone permission status for synchronous 0ms deny detection. */
  readonly micPermissionStatus?:
    | "granted"
    | "denied"
    | "restricted"
    | "not-determined"
    | "unknown"
    | undefined;
}): {
  readonly state: DictationState;
  readonly start: () => Promise<void>;
  readonly stop: () => void;
  readonly cancel: () => void;
  /** Live microphone RMS level (0..1) updated from the active capture stream (zero extra getUserMedia). */
  readonly audioLevelRef: RefObject<number>;
  /** The last recording failed and is kept: `retry` sends it again. */
  readonly canRetry: boolean;
  readonly retry: () => void;
  /** Sends a recording again that this composer kept itself (the last one or an earlier one). */
  readonly resend: (clip: RecordedAudioClip) => void;
  /** Forget the kept recording. */
  readonly discardRetry: () => void;
} {
  const [state, setState] = useState<DictationState>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const liveTakeRef = useRef<ActiveLiveTake | null>(null);
  const startingRef = useRef(false);
  const startSeqRef = useRef(0);
  const discardRef = useRef(false);
  const audioLevelRef = useRef(0);
  /** This take had any sound at all. Without access macOS gives pure zeros. */
  const heardSoundRef = useRef(false);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  // A failed clip is kept (08.12: a gateway 502 used to lose the dictation).
  const failedRef = useRef<FailedClip | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const busyRef = useRef(false);
  const retryRef = useRef<() => void>(() => undefined);
  // The voice is only in this page until its words are in the box: no reload meanwhile.
  const holdsVoice = state !== "idle" || canRetry;
  useEffect(() => (holdsVoice ? holdCapturing() : undefined), [holdsVoice]);

  const keepFailed = useCallback((clip: FailedClip | null) => {
    failedRef.current = clip;
    setCanRetry(clip !== null);
  }, []);

  const notifyRecordedClipFromPcm = useCallback(
    async (capture: PcmCaptureResult, startedAtIso: string): Promise<RecordedAudioClip | null> => {
      if (capture.pcmChunks.length === 0) return null;
      return buildWavClipFromPcm(capture, startedAtIso)
        .then((clip) => {
          try {
            callbacksRef.current.onRecordedClip?.(clip);
          } catch {
            // Never block transcription if raw persistence hook throws synchronously.
          }
          return clip;
        })
        .catch(() => null);
    },
    [],
  );

  const transcribe = useCallback(
    async (clip: FailedClip, heardLive = "") => {
      busyRef.current = true;
      setState("transcribing");
      try {
        const api = readLocalApi();
        if (!api) {
          throw new Error("Local backend API is unavailable.");
        }
        const language = callbacksRef.current.language?.trim() || resolveDictationLanguageHint();
        const result = await api.server.transcribeAudio({
          audioBase64: clip.audioBase64,
          mimeType: clip.mimeType,
          fileName: clip.fileName,
          ...(language ? { language } : {}),
        });
        let text = stripPhantomLines(tidyDictationText(result.text)).trim();
        // Heard nothing with the language hint, though there was a voice: an English phrase
        // after Russian takes. Only then, once more without the hint, silently.
        if (text.length === 0 && language) {
          text = await retryWithoutLanguageHint(api, clip);
        }
        if (text.length === 0) {
          throw new Error("No speech was recognized.");
        }
        rememberDictationLanguage(text);
        keepFailed(null);
        callbacksRef.current.onClipSettled?.(clip, "words");
        callbacksRef.current.onTranscript(text, clip.captured);
      } catch (error) {
        // Words without their end are not a transcript: nothing sends itself on them.
        const heard = stripPhantomLines(heardLive).trim();
        const raw = error instanceof Error ? error.message : String(error);
        // A silent clip is not worth sending again.
        const kept = heard.length > 0 || !isNothingHeard(raw);
        keepFailed(kept ? clip : null);
        callbacksRef.current.onClipSettled?.(clip, kept ? "failed" : "nothing");
        callbacksRef.current.onError(
          heard.length > 0
            ? PART_HEARD_MESSAGE
            : dictationErrorMessage(raw, { kept, sound: heardSoundRef.current }),
          kept ? () => retryRef.current() : null,
          heard,
        );
      } finally {
        busyRef.current = false;
        setState("idle");
      }
    },
    [keepFailed],
  );

  const finishLiveTake = useCallback(
    async (take: ActiveLiveTake, text: string, capture: PcmCaptureResult) => {
      if (take.settled || take.cancelled || take.finishing) return;
      take.finishing = true;
      // The sound first: words that send themselves (a shortcut, the Quick Bar) must find it
      // there, or it stays behind and goes with the next message.
      const clip = callbacksRef.current.onRecordedClip
        ? await notifyRecordedClipFromPcm(capture, take.startedAtIso)
        : null;
      if (take.cancelled) return;
      take.settled = true;
      if (liveTakeRef.current === take) {
        liveTakeRef.current = null;
      }
      audioLevelRef.current = 0;
      busyRef.current = false;
      setState("idle");

      const cleaned = stripPhantomLines(text).trim();
      if (clip) {
        callbacksRef.current.onClipSettled?.(clip, cleaned.length === 0 ? "nothing" : "words");
      }
      if (cleaned.length === 0) {
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(
          dictationErrorMessage("No speech was recognized.", { sound: heardSoundRef.current }),
          null,
        );
        return;
      }
      keepFailed(null);
      rememberDictationLanguage(cleaned);
      callbacksRef.current.onTranscript(cleaned, take.capturedAtStart);
    },
    [keepFailed, notifyRecordedClipFromPcm],
  );

  /** Live words ended with an error for good: what was said is kept, for Retry. */
  const failLiveTake = useCallback(
    async (take: ActiveLiveTake, message: string, capture: PcmCaptureResult) => {
      take.settled = true;
      if (liveTakeRef.current === take) liveTakeRef.current = null;
      audioLevelRef.current = 0;
      const clip = hasSpeechEnergy(capture.maxPeak)
        ? await notifyRecordedClipFromPcm(capture, take.startedAtIso)
        : null;
      busyRef.current = false;
      setState("idle");
      if (take.cancelled) return;
      if (clip) {
        keepFailed({ ...clip, captured: take.capturedAtStart });
        callbacksRef.current.onClipSettled?.(clip, "failed");
      }
      callbacksRef.current.onLiveCancel?.();
      callbacksRef.current.onError(
        dictationErrorMessage(message, { kept: clip !== null, sound: heardSoundRef.current }),
        clip ? () => retryRef.current() : null,
      );
    },
    [keepFailed, notifyRecordedClipFromPcm],
  );

  const stopLiveTake = useCallback(
    async (take: ActiveLiveTake) => {
      if (take.stopping || take.cancelled || take.settled) return;
      take.stopping = true;
      busyRef.current = true;
      audioLevelRef.current = 0;
      setState("transcribing");
      const capture = take.capture.stop();
      const api = readLocalApi();

      if (!take.fallbackToBatch && take.streamPromise) {
        if (take.streamReady && api) {
          void api.server
            .stopTranscribeAudioStream({ sessionId: take.sessionId, cancel: false })
            .catch(() => {});
        }
        await Promise.race([
          take.streamPromise,
          new Promise<void>((resolve) => {
            window.setTimeout(resolve, STOP_STREAM_SAFETY_TIMEOUT_MS);
          }),
        ]);
      }

      if (take.cancelled || take.settled || take.finishing) return;

      // No "done" came: the end of the phrase may be missing. The recording is heard whole,
      // the live words are only a reserve.
      const accumulated = joinHeardPhrases(take.committed, take.partial);
      if (accumulated.length > 0 && capture.pcmChunks.length === 0) {
        void finishLiveTake(take, accumulated, capture);
        return;
      }

      if (accumulated.length === 0 && !take.fallbackToBatch && take.fatalError !== null) {
        await failLiveTake(take, take.fatalError, capture);
        return;
      }

      // Seamless WAV batch fallback (e.g. OpenRouter 5-stream alpha limit or older gateway).
      if (liveTakeRef.current === take) liveTakeRef.current = null;
      take.settled = true;

      if (
        accumulated.length === 0 &&
        (!hasSpeechEnergy(capture.maxPeak) || capture.pcmChunks.length === 0)
      ) {
        busyRef.current = false;
        setState("idle");
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(
          dictationErrorMessage("No speech was recognized.", { sound: heardSoundRef.current }),
          null,
        );
        return;
      }

      try {
        const rawClip = await buildWavClipFromPcm(capture, take.startedAtIso);
        if (take.cancelled || startSeqRef.current !== take.seq) {
          busyRef.current = false;
          setState("idle");
          return;
        }
        try {
          callbacksRef.current.onRecordedClip?.(rawClip);
        } catch {
          // Never block transcription if raw persistence hook throws.
        }
        if (callbacksRef.current.onAudioClip) {
          try {
            const handledDirectly = await callbacksRef.current.onAudioClip(rawClip);
            if (handledDirectly) {
              busyRef.current = false;
              setState("idle");
              return;
            }
          } catch {
            // Fall through to batch STT fallback.
          }
        }
        if (take.cancelled || startSeqRef.current !== take.seq) {
          busyRef.current = false;
          setState("idle");
          return;
        }
        await transcribe({ ...rawClip, captured: take.capturedAtStart }, accumulated);
      } catch (error) {
        busyRef.current = false;
        setState("idle");
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(
          dictationErrorMessage(error instanceof Error ? error.message : String(error), {
            sound: heardSoundRef.current,
          }),
          null,
        );
      }
    },
    [failLiveTake, finishLiveTake, transcribe],
  );

  const start = useCallback(async () => {
    if (recorderRef.current || liveTakeRef.current || startingRef.current || busyRef.current) {
      return;
    }
    if (!isDictationSupported()) {
      callbacksRef.current.onError(
        typeof window !== "undefined" && window.isSecureContext === false
          ? "Microphone access requires a secure (https) connection."
          : "Microphone recording is not supported in this browser.",
        null,
      );
      return;
    }

    // Synchronous 0ms macOS permission pre-check when status is already known.
    const knownMic = callbacksRef.current.micPermissionStatus;
    if (knownMic === "denied" || knownMic === "restricted") {
      callbacksRef.current.onError(MIC_DENIED_MESSAGE, null);
      return;
    }

    const mySeq = ++startSeqRef.current;
    startingRef.current = true;
    discardRef.current = false;

    // Non-blocking background macOS permission check if status wasn't supplied synchronously.
    if (knownMic === undefined) {
      const desktopSummon =
        typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
      if (desktopSummon?.getState) {
        void desktopSummon
          .getState()
          .then((st) => {
            if (startSeqRef.current !== mySeq) return;
            if (
              st.permissions.microphone === "denied" ||
              st.permissions.microphone === "restricted"
            ) {
              startSeqRef.current += 1;
              startingRef.current = false;
              discardRef.current = true;
              const active = liveTakeRef.current;
              if (active && active.seq === mySeq) {
                active.cancelled = true;
                active.settled = true;
                liveTakeRef.current = null;
                active.capture.cancel();
                setState("idle");
              }
              callbacksRef.current.onError(MIC_DENIED_MESSAGE, null);
            }
          })
          .catch(() => {});
      }
    }

    heardSoundRef.current = false;
    const api = readLocalApi();
    if (isPcmCaptureSupported() && api) {
      const sessionId = createSessionId();
      let liveTake: ActiveLiveTake | null = null;
      let capture: PcmDictationCapture;
      try {
        capture = await startPcmDictationCapture({
          sampleRate: UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
          onLevel: (level) => {
            audioLevelRef.current = level;
            if (level > 0) heardSoundRef.current = true;
            callbacksRef.current.onLevel?.(level);
          },
          onChunk: (pcmBytes) => {
            const take = liveTake;
            if (!take || take.cancelled || take.stopping || take.fallbackToBatch) return;
            if (!take.streamReady) {
              if (take.pendingChunks.length < MAX_PENDING_CHUNKS) {
                take.pendingChunks.push(pcmBytes);
              }
              return;
            }
            void api.server
              .sendTranscribeAudioChunk({
                sessionId: take.sessionId,
                audioBase64: bytesToBase64(pcmBytes),
              })
              .catch(() => {});
          },
        });
      } catch (err) {
        startingRef.current = false;
        audioLevelRef.current = 0;
        if (startSeqRef.current !== mySeq || discardRef.current) return;
        callbacksRef.current.onError(classifyMicError(err), null);
        return;
      }

      startingRef.current = false;
      // If Esc, cancel, or quick abort arrived while getUserMedia was opening, drop immediately.
      if (startSeqRef.current !== mySeq || discardRef.current) {
        capture.cancel();
        audioLevelRef.current = 0;
        return;
      }

      const capturedAtStart = callbacksRef.current.captureDraft?.() ?? null;
      const take: ActiveLiveTake = {
        sessionId,
        seq: mySeq,
        capture,
        startedAtIso: new Date(capture.startedAt).toISOString(),
        capturedAtStart,
        streamReady: false,
        fallbackToBatch: false,
        stopping: false,
        finishing: false,
        cancelled: false,
        settled: false,
        doneReceived: false,
        fatalError: null,
        committed: [],
        partial: "",
        pendingChunks: [],
        streamPromise: null,
      };
      liveTake = take;
      liveTakeRef.current = take;
      keepFailed(null);
      setState("recording");
      callbacksRef.current.onLiveStart?.(capturedAtStart);

      const handleEvent = (event: UnoTranscribeStreamEvent) => {
        if (take.cancelled || take.settled) return;
        switch (event.type) {
          case "ready": {
            take.streamReady = true;
            const pending = take.pendingChunks.splice(0, take.pendingChunks.length);
            for (const chunk of pending) {
              void api.server
                .sendTranscribeAudioChunk({
                  sessionId: take.sessionId,
                  audioBase64: bytesToBase64(chunk),
                })
                .catch(() => {});
            }
            if (take.stopping) {
              void api.server
                .stopTranscribeAudioStream({ sessionId: take.sessionId, cancel: false })
                .catch(() => {});
            }
            break;
          }
          case "partial": {
            // A stock line the model invents on silence never shows while nothing else was heard.
            const partial = tidyDictationText(event.text);
            take.partial = take.committed.length === 0 ? stripPhantomLines(partial) : partial;
            callbacksRef.current.onLiveUpdate?.(joinHeardPhrases(take.committed, take.partial));
            callbacksRef.current.onSegments?.(take.committed, take.partial);
            break;
          }
          case "committed": {
            // Segments stay as heard; only a take that is wholly a stock line is dropped at the end.
            const segment = tidyDictationText(event.text).trim();
            if (segment.length > 0) {
              take.committed.push(segment);
            }
            take.partial = "";
            callbacksRef.current.onLiveUpdate?.(joinHeardPhrases(take.committed, ""));
            callbacksRef.current.onSegments?.(take.committed, "");
            break;
          }
          case "done": {
            take.doneReceived = true;
            void finishLiveTake(take, tidyDictationText(event.text), take.capture.stop());
            break;
          }
          case "error": {
            if (event.fallbackToBatch) {
              take.fallbackToBatch = true;
              take.pendingChunks.length = 0;
              return;
            }
            take.fatalError = event.message;
            if (!take.stopping) {
              busyRef.current = true;
              void failLiveTake(take, event.message, take.capture.stop());
            }
            break;
          }
        }
      };

      // A language hint helps short phrases; without one the model detects.
      const language = callbacksRef.current.language?.trim() || resolveDictationLanguageHint();
      take.streamPromise = api.server
        .streamTranscribeAudio(
          {
            sessionId,
            sampleRate: UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
            ...(language ? { language } : {}),
          },
          handleEvent,
        )
        .catch((error) => {
          if (take.cancelled || take.settled || take.doneReceived) return;
          const isMissingKey =
            typeof error === "object" &&
            error !== null &&
            "reason" in error &&
            (error as { reason?: unknown }).reason === "missing-api-key";
          if (isMissingKey) {
            const msg = error instanceof Error ? error.message : String(error);
            take.fatalError = msg;
            if (!take.stopping) {
              busyRef.current = true;
              void failLiveTake(take, msg, take.capture.stop());
            }
            return;
          }
          take.fallbackToBatch = true;
          take.pendingChunks.length = 0;
        });
      return;
    }

    // Legacy MediaRecorder path when AudioContext is unavailable.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      startingRef.current = false;
      if (startSeqRef.current !== mySeq || discardRef.current) return;
      callbacksRef.current.onError(classifyMicError(err), null);
      return;
    }
    startingRef.current = false;
    if (startSeqRef.current !== mySeq || discardRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const mimeType = pickRecorderMimeType();
    const recorder = createAudioRecorder(stream, mimeType);
    const chunks: Blob[] = [];
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    discardRef.current = false;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    });
    recorder.addEventListener("stop", () => {
      const endedAtMs = Date.now();
      const endedAtIso = new Date(endedAtMs).toISOString();
      const durationMs = Math.max(0, endedAtMs - startedAtMs);
      for (const track of recorder.stream.getTracks()) {
        track.stop();
      }
      recorderRef.current = null;
      if (discardRef.current || startSeqRef.current !== mySeq) {
        setState("idle");
        return;
      }
      setState("transcribing");
      busyRef.current = true;
      const captured = callbacksRef.current.captureDraft?.() ?? null;
      void (async () => {
        let clip: FailedClip;
        try {
          const type = recorder.mimeType || mimeType || "audio/webm";
          const baseType = type.split(";")[0] ?? type;
          const blob = new Blob(chunks, { type: baseType });
          if (blob.size === 0) {
            throw new Error("Nothing was recorded.");
          }
          const extension = baseType.includes("mp4")
            ? "mp4"
            : baseType.includes("ogg")
              ? "ogg"
              : "webm";
          clip = {
            audioBase64: await blobToBase64(blob),
            mimeType: baseType,
            fileName: `dictation.${extension}`,
            blob,
            startedAtIso,
            endedAtIso,
            durationMs,
            captured,
          };
        } catch (error) {
          busyRef.current = false;
          setState("idle");
          if (discardRef.current || startSeqRef.current !== mySeq) return;
          callbacksRef.current.onError(
            dictationErrorMessage(error instanceof Error ? error.message : String(error), {
              sound: heardSoundRef.current,
            }),
            null,
          );
          return;
        }
        if (discardRef.current || startSeqRef.current !== mySeq) {
          busyRef.current = false;
          setState("idle");
          return;
        }
        try {
          callbacksRef.current.onRecordedClip?.(clip);
        } catch {
          // Never block transcription if raw persistence hook throws synchronously.
        }
        if (callbacksRef.current.onAudioClip) {
          try {
            const handledDirectly = await callbacksRef.current.onAudioClip(clip);
            if (handledDirectly) {
              busyRef.current = false;
              setState("idle");
              return;
            }
          } catch {
            // Fall through to batch STT fallback.
          }
        }
        if (discardRef.current || startSeqRef.current !== mySeq) {
          busyRef.current = false;
          setState("idle");
          return;
        }
        await transcribe(clip);
      })();
    });
    recorderRef.current = recorder;
    recorder.start(1000);
    setState("recording");
  }, [failLiveTake, finishLiveTake, keepFailed, transcribe]);

  const stop = useCallback(() => {
    if (startingRef.current && !liveTakeRef.current && !recorderRef.current) {
      startSeqRef.current += 1;
      startingRef.current = false;
      discardRef.current = true;
      audioLevelRef.current = 0;
      setState("idle");
      return;
    }
    const liveTake = liveTakeRef.current;
    if (liveTake) {
      void stopLiveTake(liveTake);
      return;
    }
    recorderRef.current?.stop();
  }, [stopLiveTake]);

  const cancel = useCallback(() => {
    startSeqRef.current += 1;
    startingRef.current = false;
    discardRef.current = true;
    audioLevelRef.current = 0;
    const liveTake = liveTakeRef.current;
    if (liveTake) {
      liveTake.cancelled = true;
      liveTake.settled = true;
      liveTakeRef.current = null;
      liveTake.capture.cancel();
      const api = readLocalApi();
      if (api) {
        void api.server
          .stopTranscribeAudioStream({ sessionId: liveTake.sessionId, cancel: true })
          .catch(() => {});
      }
      busyRef.current = false;
      setState("idle");
      callbacksRef.current.onLiveCancel?.();
      return;
    }
    if (!recorderRef.current) {
      setState("idle");
      return;
    }
    recorderRef.current.stop();
  }, []);

  const resend = useCallback(
    (clip: RecordedAudioClip) => {
      if (recorderRef.current || liveTakeRef.current || busyRef.current) return;
      const failed = failedRef.current;
      void transcribe(
        failed?.blob === clip.blob
          ? failed
          : { ...clip, captured: callbacksRef.current.captureDraft?.() ?? null },
      );
    },
    [transcribe],
  );

  const retry = useCallback(() => {
    if (failedRef.current) resend(failedRef.current);
  }, [resend]);

  retryRef.current = retry;

  const discardRetry = useCallback(() => keepFailed(null), [keepFailed]);

  useEffect(
    () => () => {
      const liveTake = liveTakeRef.current;
      if (!liveTake) return;
      liveTake.cancelled = true;
      liveTake.capture.cancel();
      const api = readLocalApi();
      if (api) {
        void api.server
          .stopTranscribeAudioStream({ sessionId: liveTake.sessionId, cancel: true })
          .catch(() => {});
      }
    },
    [],
  );

  return { state, start, stop, cancel, audioLevelRef, canRetry, retry, resend, discardRetry };
}
