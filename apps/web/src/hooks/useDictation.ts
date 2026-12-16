/**
 * useDictation - Voice input for the chat composer.
 *
 * Records with MediaRecorder, ships the clip to the local backend
 * (`server.transcribeAudio`), which forwards it to the Uno Gateway's
 * `/audio/transcriptions`; the account API key never reaches the browser.
 */

import { useCallback, useRef, useState } from "react";

import { readLocalApi } from "../localApi";
import { type DictationDraft, dictationErrorMessage, isNothingHeard } from "./dictationDraft";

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

export const isDictationSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.mediaDevices?.getUserMedia === "function" &&
  typeof MediaRecorder !== "undefined";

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

/** A recording that failed to turn into text, kept for Retry. */
interface FailedClip extends RecordedAudioClip {
  readonly captured: DictationDraft | null;
}

export function useDictation(callbacks: {
  /** `captured`: the box as it was when the recording stopped (see `resolveDictationInsert`). */
  readonly onTranscript: (text: string, captured: DictationDraft | null) => void;
  /** `retry`: the recording is kept and can be sent again (null: nothing to resend). */
  readonly onError: (message: string, retry: (() => void) | null) => void;
  /** The box right now — read when the recording stops, before transcription. */
  readonly captureDraft?: () => DictationDraft | null;
  /**
   * Optional direct-audio handler (Quick Bar native multimodal input).
   * Return `true` if handled directly; `false` falls back to Whisper STT.
   */
  readonly onAudioClip?: (clip: RecordedAudioClip) => Promise<boolean>;
  /**
   * Called once right after a non-empty clip stops recording so composers can
   * persist the raw voice audio locally / to Uno Drive without blocking STT.
   */
  readonly onRecordedClip?: (clip: RecordedAudioClip) => void;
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
  const startingRef = useRef(false);
  const startSeqRef = useRef(0);
  const discardRef = useRef(false);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  // A failed clip is kept (08.12: a gateway 502 used to lose the dictation).
  const failedRef = useRef<FailedClip | null>(null);
  const [canRetry, setCanRetry] = useState(false);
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
        const text = result.text.trim();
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

  const start = useCallback(async () => {
    if (recorderRef.current || startingRef.current || busyRef.current) {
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
    const mySeq = ++startSeqRef.current;
    startingRef.current = true;
    discardRef.current = false;
    // If running in desktop app and macOS explicitly reports microphone denied/restricted,
    // fail immediately instead of pretending to start listening.
    const desktopSummon =
      typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
    if (desktopSummon?.getState) {
      try {
        const st = await desktopSummon.getState();
        if (startSeqRef.current !== mySeq) {
          startingRef.current = false;
          return;
        }
        if (st.permissions.microphone === "denied" || st.permissions.microphone === "restricted") {
          startingRef.current = false;
          callbacksRef.current.onError("Microphone access was denied.", null);
          return;
        }
      } catch {
        // continue to getUserMedia
      }
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (firstErr) {
      const name = firstErr instanceof Error ? firstErr.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        startingRef.current = false;
        callbacksRef.current.onError("Microphone access was denied.", null);
        return;
      }
      if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        startingRef.current = false;
        callbacksRef.current.onError(
          "No microphone found — check input device in System Settings.",
          null,
        );
        return;
      }
      // Retry once without audio DSP constraints (helps when macOS screen recording or Continuity mic is active).
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch (retryErr) {
        startingRef.current = false;
        const retryName = retryErr instanceof Error ? retryErr.name : "";
        if (retryName === "NotAllowedError" || retryName === "PermissionDeniedError") {
          callbacksRef.current.onError("Microphone access was denied.", null);
        } else {
          callbacksRef.current.onError("Microphone is busy in another app — try again.", null);
        }
        return;
      }
    }
    startingRef.current = false;
    // If Esc or key-up arrived while getUserMedia was opening, drop the stream immediately!
    if (startSeqRef.current !== mySeq || discardRef.current) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }
    const mimeType = pickRecorderMimeType();
    const recorder = createAudioRecorder(stream, mimeType);
    const chunks: Blob[] = [];
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    discardRef.current = false;
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    recorder.onstop = () => {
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
            dictationErrorMessage(error instanceof Error ? error.message : String(error)),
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
          callbacksRef.current.onRecordedClip?.({
            audioBase64: clip.audioBase64,
            mimeType: clip.mimeType,
            fileName: clip.fileName,
            blob: clip.blob,
            startedAtIso: clip.startedAtIso,
            endedAtIso: clip.endedAtIso,
            durationMs: clip.durationMs,
          });
        } catch {
          // Never block transcription if raw persistence hook throws synchronously.
        }
        if (callbacksRef.current.onAudioClip) {
          try {
            const handledDirectly = await callbacksRef.current.onAudioClip({
              audioBase64: clip.audioBase64,
              mimeType: clip.mimeType,
              fileName: clip.fileName,
              blob: clip.blob,
              startedAtIso: clip.startedAtIso,
              endedAtIso: clip.endedAtIso,
              durationMs: clip.durationMs,
            });
            if (handledDirectly) {
              busyRef.current = false;
              setState("idle");
              return;
            }
          } catch {
            // Fall through to standard STT fallback.
          }
        }
        if (discardRef.current || startSeqRef.current !== mySeq) {
          busyRef.current = false;
          setState("idle");
          return;
        }
        await transcribe(clip);
      })();
    };
    recorderRef.current = recorder;
    recorder.start(1000);
    setState("recording");
  }, [transcribe]);

  const stop = useCallback(() => {
    // If key-up / stop arrives before getUserMedia even opened, abort cleanly
    // instead of starting a background recording after release!
    if (startingRef.current && !recorderRef.current) {
      startSeqRef.current += 1;
      startingRef.current = false;
      discardRef.current = true;
      setState("idle");
      return;
    }
    recorderRef.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    startSeqRef.current += 1;
    startingRef.current = false;
    discardRef.current = true;
    if (!recorderRef.current) {
      setState("idle");
      return;
    }
    recorderRef.current.stop();
  }, []);

  const retry = useCallback(() => {
    const clip = failedRef.current;
    if (clip === null || recorderRef.current || busyRef.current) return;
    void transcribe(clip);
  }, [transcribe]);

  retryRef.current = retry;

  const discardRetry = useCallback(() => keepFailed(null), [keepFailed]);

  return { state, start, stop, cancel, canRetry, retry, discardRetry };
}
