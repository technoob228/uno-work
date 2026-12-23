/**
 * useDictation - Live word-by-word voice input for chat and Home composers.
 *
 * Primary path: captures 16 kHz mono PCM via `startPcmDictationCapture` and
 * streams chunks through the local backend (`server.streamTranscribeAudio`)
 * to the Uno Gateway WebSocket (`elevenlabs/scribe-v3-live`). Words appear
 * live in the composer via `onLiveUpdate` as the person speaks, and stopping
 * finalizes in ~0.4 s.
 *
 * Seamless fallback & Retry: if live streaming is unavailable or busy before
 * any words land, recording continues uninterrupted and stopping ships the
 * captured PCM as a WAV file through batch `server.transcribeAudio`; if that
 * fails too, the recording stays in memory so the Retry chip can resend it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
  type UnoTranscribeStreamEvent,
} from "@t3tools/contracts";
import { joinHeardPhrases } from "@t3tools/shared/heardPhrases";

import { readLocalApi } from "../localApi";
import { useReloadHold } from "../reloadHold";
import {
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
  type PcmDictationCapture,
  startPcmDictationCapture,
} from "./pcmCapture";

export type DictationState = "idle" | "recording" | "transcribing";

/** Safari records audio/mp4; everything else prefers opus-in-webm. */
const RECORDER_MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
const MAX_PENDING_CHUNKS = 45;
const STOP_STREAM_SAFETY_TIMEOUT_MS = 10_000;

const pickRecorderMimeType = (): string | undefined =>
  RECORDER_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate));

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

/** A recording that failed to turn into text, kept for Retry. */
interface FailedClip {
  readonly audioBase64: string;
  readonly mimeType: string;
  readonly fileName: string;
  readonly captured: DictationDraft | null;
}

interface ActiveLiveTake {
  readonly sessionId: string;
  readonly capture: PcmDictationCapture;
  readonly capturedAtStart: DictationDraft | null;
  streamReady: boolean;
  fallbackToBatch: boolean;
  stopping: boolean;
  cancelled: boolean;
  settled: boolean;
  doneReceived: boolean;
  fatalError: string | null;
  readonly committed: string[];
  partial: string;
  readonly pendingChunks: Uint8Array[];
  streamPromise: Promise<void> | null;
}

export function useDictation(callbacks: {
  /** `captured`: the box as it was when the recording started/stopped (see `resolveDictationInsert`). */
  readonly onTranscript: (text: string, captured: DictationDraft | null) => void;
  /** `retry`: the recording is kept and can be sent again (null: nothing to resend). */
  readonly onError: (message: string, retry: (() => void) | null) => void;
  /** The box right now — read when recording starts/stops. */
  readonly captureDraft?: () => DictationDraft | null;
  /** Called right when live recording begins so the composer can anchor the provisional range. */
  readonly onLiveStart?: (captured: DictationDraft | null) => void;
  /** Called repeatedly with combined committed + partial words while speaking. */
  readonly onLiveUpdate?: (liveText: string) => void;
  /** Called when a live take is cancelled or ends empty so provisional text rolls back. */
  readonly onLiveCancel?: () => void;
}): {
  readonly state: DictationState;
  readonly start: () => Promise<void>;
  readonly stop: () => void;
  readonly cancel: () => void;
  /** The last recording failed and is kept: `retry` sends it again. */
  readonly canRetry: boolean;
  readonly retry: () => void;
  /** Forget the kept recording. */
  readonly discardRetry: () => void;
} {
  const [state, setState] = useState<DictationState>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const liveTakeRef = useRef<ActiveLiveTake | null>(null);
  const discardRef = useRef(false);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  // A failed clip is kept (08.12: a gateway 502 used to lose the dictation).
  const failedRef = useRef<FailedClip | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  // The voice is only in this page until its words are in the box.
  useReloadHold(state !== "idle" || canRetry);
  const busyRef = useRef(false);
  const retryRef = useRef<() => void>(() => undefined);

  const keepFailed = useCallback((clip: FailedClip | null) => {
    failedRef.current = clip;
    setCanRetry(clip !== null);
  }, []);

  const transcribe = useCallback(
    async (clip: FailedClip) => {
      busyRef.current = true;
      setState("transcribing");
      try {
        const api = readLocalApi();
        if (!api) {
          throw new Error("Local backend API is unavailable.");
        }
        const result = await api.server.transcribeAudio({
          audioBase64: clip.audioBase64,
          mimeType: clip.mimeType,
          fileName: clip.fileName,
        });
        const text = tidyDictationText(result.text).trim();
        if (text.length === 0) {
          throw new Error("No speech was recognized.");
        }
        keepFailed(null);
        callbacksRef.current.onTranscript(text, clip.captured);
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        // A silent clip is not worth sending again.
        const kept = !isNothingHeard(raw);
        keepFailed(kept ? clip : null);
        callbacksRef.current.onError(
          dictationErrorMessage(raw, { kept }),
          kept ? () => retryRef.current() : null,
        );
      } finally {
        busyRef.current = false;
        setState("idle");
      }
    },
    [keepFailed],
  );

  const finishLiveTake = useCallback(
    (take: ActiveLiveTake, text: string) => {
      if (take.settled || take.cancelled) return;
      take.settled = true;
      if (liveTakeRef.current === take) {
        liveTakeRef.current = null;
      }
      busyRef.current = false;
      setState("idle");

      const cleaned = text.trim();
      if (cleaned.length === 0) {
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(dictationErrorMessage("No speech was recognized."), null);
        return;
      }
      keepFailed(null);
      callbacksRef.current.onTranscript(cleaned, take.capturedAtStart);
    },
    [keepFailed],
  );

  const stopLiveTake = useCallback(
    async (take: ActiveLiveTake) => {
      if (take.stopping || take.cancelled || take.settled) return;
      take.stopping = true;
      busyRef.current = true;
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

      if (take.cancelled || take.settled) return;

      const accumulated = joinHeardPhrases(take.committed, take.partial);
      if (accumulated.length > 0) {
        finishLiveTake(take, accumulated);
        return;
      }

      if (!take.fallbackToBatch && take.fatalError !== null) {
        take.settled = true;
        if (liveTakeRef.current === take) liveTakeRef.current = null;
        busyRef.current = false;
        setState("idle");
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(dictationErrorMessage(take.fatalError), null);
        return;
      }

      // Seamless WAV batch fallback (e.g. OpenRouter 5-stream alpha limit or older gateway).
      if (liveTakeRef.current === take) liveTakeRef.current = null;
      take.settled = true;

      if (!hasSpeechEnergy(capture.maxPeak) || capture.pcmChunks.length === 0) {
        busyRef.current = false;
        setState("idle");
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(dictationErrorMessage("No speech was recognized."), null);
        return;
      }

      try {
        const wavBlob = encodeWavFromPcm16(capture.pcmChunks, capture.sampleRate);
        const clip: FailedClip = {
          audioBase64: await blobToBase64(wavBlob),
          mimeType: "audio/wav",
          fileName: "dictation.wav",
          captured: take.capturedAtStart,
        };
        await transcribe(clip);
      } catch (error) {
        busyRef.current = false;
        setState("idle");
        callbacksRef.current.onLiveCancel?.();
        callbacksRef.current.onError(
          dictationErrorMessage(error instanceof Error ? error.message : String(error)),
          null,
        );
      }
    },
    [finishLiveTake, transcribe],
  );

  const start = useCallback(async () => {
    if (recorderRef.current || liveTakeRef.current || busyRef.current) {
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

    const api = readLocalApi();
    if (isPcmCaptureSupported() && api) {
      const sessionId = createSessionId();
      let liveTake: ActiveLiveTake | null = null;
      let capture: PcmDictationCapture;
      try {
        capture = await startPcmDictationCapture({
          sampleRate: UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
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
      } catch {
        callbacksRef.current.onError("Microphone access was denied.", null);
        return;
      }

      const capturedAtStart = callbacksRef.current.captureDraft?.() ?? null;
      const take: ActiveLiveTake = {
        sessionId,
        capture,
        capturedAtStart,
        streamReady: false,
        fallbackToBatch: false,
        stopping: false,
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
            take.partial = tidyDictationText(event.text);
            callbacksRef.current.onLiveUpdate?.(joinHeardPhrases(take.committed, take.partial));
            break;
          }
          case "committed": {
            const segment = tidyDictationText(event.text).trim();
            if (segment.length > 0) {
              take.committed.push(segment);
            }
            take.partial = "";
            callbacksRef.current.onLiveUpdate?.(joinHeardPhrases(take.committed, ""));
            break;
          }
          case "done": {
            take.doneReceived = true;
            take.capture.stop();
            finishLiveTake(take, tidyDictationText(event.text));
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
              take.settled = true;
              if (liveTakeRef.current === take) liveTakeRef.current = null;
              take.capture.cancel();
              busyRef.current = false;
              setState("idle");
              callbacksRef.current.onLiveCancel?.();
              callbacksRef.current.onError(dictationErrorMessage(event.message), null);
            }
            break;
          }
        }
      };

      take.streamPromise = api.server
        .streamTranscribeAudio(
          {
            sessionId,
            sampleRate: UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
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
              take.settled = true;
              if (liveTakeRef.current === take) liveTakeRef.current = null;
              take.capture.cancel();
              busyRef.current = false;
              setState("idle");
              callbacksRef.current.onLiveCancel?.();
              callbacksRef.current.onError(dictationErrorMessage(msg), null);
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
    } catch {
      callbacksRef.current.onError("Microphone access was denied.", null);
      return;
    }
    const mimeType = pickRecorderMimeType();
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    discardRef.current = false;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    });
    recorder.addEventListener("stop", () => {
      for (const track of recorder.stream.getTracks()) {
        track.stop();
      }
      recorderRef.current = null;
      if (discardRef.current) {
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
            captured,
          };
        } catch (error) {
          busyRef.current = false;
          setState("idle");
          callbacksRef.current.onError(
            dictationErrorMessage(error instanceof Error ? error.message : String(error)),
            null,
          );
          return;
        }
        await transcribe(clip);
      })();
    });
    recorderRef.current = recorder;
    recorder.start(1000);
    setState("recording");
  }, [finishLiveTake, keepFailed, transcribe]);

  const stop = useCallback(() => {
    const liveTake = liveTakeRef.current;
    if (liveTake) {
      void stopLiveTake(liveTake);
      return;
    }
    recorderRef.current?.stop();
  }, [stopLiveTake]);

  const cancel = useCallback(() => {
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
      return;
    }
    discardRef.current = true;
    recorderRef.current.stop();
  }, []);

  const retry = useCallback(() => {
    const clip = failedRef.current;
    if (clip === null || recorderRef.current || liveTakeRef.current || busyRef.current) return;
    void transcribe(clip);
  }, [transcribe]);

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

  return { state, start, stop, cancel, canRetry, retry, discardRetry };
}
