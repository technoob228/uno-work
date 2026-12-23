/**
 * unoTranscriptionStream - server half of live word-by-word dictation.
 *
 * Bridges the Uno Work RPC stream to either:
 * 1) Uno Gateway WebSocket (`GET /v1/audio/transcriptions/stream`), OR
 * 2) OpenRouter Realtime WebSocket (`wss://openrouter.ai/api/alpha/realtime?model=elevenlabs/scribe-v3-live`)
 *    when credentials resolve to OpenRouter (e.g. Work 2.0 stage gateway config),
 *    speaking the exact ElevenLabs Scribe v3 Live JSON frame protocol.
 *
 * Keeps all API keys strictly server-side while forwarding 16 kHz mono PCM
 * frames upstream and streaming `partial` / `committed` updates back to the
 * browser in real time.
 *
 * If the streaming route is unavailable or busy (e.g. OpenRouter alpha
 * 5-session cap) before any speech lands, emits an error with
 * `fallbackToBatch: true` so the client can transparently finish the take via
 * batch `uno.transcribeAudio` without losing the recording.
 */

import {
  UNO_GATEWAY_BASE_URL,
  UNO_TRANSCRIBE_STREAM_MODEL,
  UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
  type UnoTranscribeStreamAudioInput,
  type UnoTranscribeStreamEvent,
  type UnoTranscribeStreamSessionInput,
  type UnoTranscribeStreamStopInput,
  UnoTranscriptionError,
} from "@t3tools/contracts";
import { joinHeardPhrases } from "@t3tools/shared/heardPhrases";
import { Effect, Queue, Stream } from "effect";

import { ServerSettingsService, type ServerSettingsShape } from "./serverSettings.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";
import { stripTranscriptionHallucinations } from "./unoTranscription.ts";

const CONNECT_TIMEOUT_MS = 8_000;
const COMMIT_TIMEOUT_MS = 3_500;
/** 9 s of speech: longer than the wait for the connection. */
const MAX_PENDING_AUDIO_CHUNKS = 45;
const WS_OPEN = 1;
const DEFAULT_VAD_SILENCE_SECS = "1.00";

export interface TranscriptionWebSocketLike {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { readonly code?: number; readonly reason?: string }) => void,
  ): void;
}

export type TranscriptionWebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => TranscriptionWebSocketLike;

const defaultWebSocketFactory: TranscriptionWebSocketFactory = (url, headers) => {
  // Node 22+ (undici WebSocket) and Bun both accept `{ headers }` as the 2nd arg.
  const Ctor = globalThis.WebSocket as unknown as new (
    url: string,
    init?: { readonly headers?: Readonly<Record<string, string>> },
  ) => TranscriptionWebSocketLike;
  return new Ctor(url, { headers });
};

interface ActiveStreamSession {
  readonly sendAudio: (pcm: Uint8Array) => void;
  readonly stop: (cancel: boolean) => void;
}

const activeSessions = new Map<string, ActiveStreamSession>();

export function normalizeSttLanguageCode(raw: string | undefined): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s || s === "auto") return "";
  const primary = s.split(/[-_]/)[0] ?? "";
  if (primary.length < 2 || primary.length > 3) return "";
  return /^[a-z]+$/.test(primary) ? primary : "";
}

export function buildUnoTranscriptionStreamUrl(options: {
  readonly baseUrl?: string;
  readonly sampleRate: number;
  readonly language?: string | undefined;
}): string {
  const base = (options.baseUrl ?? UNO_GATEWAY_BASE_URL).replace(/\/$/, "");
  const wsBase = base.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
  const url = new URL(`${wsBase}/audio/transcriptions/stream`);
  url.searchParams.set(
    "sample_rate",
    String(options.sampleRate || UNO_TRANSCRIBE_STREAM_SAMPLE_RATE),
  );
  const lang = normalizeSttLanguageCode(options.language);
  if (lang) {
    url.searchParams.set("language", lang);
  }
  return url.toString();
}

/**
 * Builds the OpenRouter Realtime WebSocket URL for ElevenLabs Scribe v3 Live
 * (`wss://openrouter.ai/api/alpha/realtime?...`), matching fishcode `sttstream.go`.
 */
export function buildOpenRouterTranscriptionStreamUrl(options: {
  readonly baseUrl?: string;
  readonly sampleRate: number;
  readonly language?: string | undefined;
  readonly model?: string | undefined;
}): string {
  const rawBase = (options.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  const parsed = new URL(rawBase);
  if (parsed.protocol === "https:") {
    parsed.protocol = "wss:";
  } else if (parsed.protocol === "http:") {
    parsed.protocol = "ws:";
  }
  parsed.pathname = "/api/alpha/realtime";
  parsed.search = "";
  parsed.hash = "";

  const rate = options.sampleRate || UNO_TRANSCRIBE_STREAM_SAMPLE_RATE;
  parsed.searchParams.set("model", options.model?.trim() || UNO_TRANSCRIBE_STREAM_MODEL);
  parsed.searchParams.set("audio_format", `pcm_${rate}`);
  parsed.searchParams.set("commit_strategy", "vad");
  parsed.searchParams.set("vad_silence_threshold_secs", DEFAULT_VAD_SILENCE_SECS);
  parsed.searchParams.set("filter_background_audio", "true");
  const lang = normalizeSttLanguageCode(options.language);
  if (lang) {
    parsed.searchParams.set("language_code", lang);
  }
  return parsed.toString();
}

export function assembleStreamTranscript(
  committedSegments: readonly string[],
  trailingPartial: string,
): string {
  return joinHeardPhrases(
    committedSegments.map(stripTranscriptionHallucinations),
    stripTranscriptionHallucinations(trailingPartial),
  );
}

interface UpstreamStreamFrame {
  // Uno Gateway protocol fields
  readonly type?: string;
  readonly model?: string;
  readonly text?: string;
  readonly code?: string;
  readonly message?: string;
  readonly retryable?: boolean;
  // OpenRouter Realtime / ElevenLabs Scribe protocol fields
  readonly message_type?: string;
  readonly error?: string;
}

function parseUpstreamFrame(raw: unknown): UpstreamStreamFrame | null {
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Uint8Array
        ? new TextDecoder().decode(raw)
        : raw instanceof ArrayBuffer
          ? new TextDecoder().decode(new Uint8Array(raw))
          : null;
  if (text === null || text.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as UpstreamStreamFrame;
    }
  } catch {
    // Ignore malformed frames.
  }
  return null;
}

function isScribeErrorType(messageType: string): boolean {
  if (messageType.endsWith("_error") || messageType === "error") return true;
  switch (messageType) {
    case "rate_limited":
    case "quota_exceeded":
    case "chunk_size_exceeded":
    case "session_time_limit_exceeded":
    case "queue_overflow":
    case "resource_exhausted":
    case "unaccepted_terms":
      return true;
    default:
      return false;
  }
}

function isRetryableScribeError(messageType: string): boolean {
  switch (messageType) {
    case "rate_limited":
    case "queue_overflow":
    case "resource_exhausted":
    case "transcriber_error":
      return true;
    default:
      return false;
  }
}

export const runUnoTranscriptionStream = (options: {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly isOpenRouter?: boolean;
  readonly input: UnoTranscribeStreamSessionInput;
  readonly wsFactory?: TranscriptionWebSocketFactory;
}): Stream.Stream<UnoTranscribeStreamEvent, UnoTranscriptionError> =>
  Stream.callback<UnoTranscribeStreamEvent, UnoTranscriptionError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const { apiKey, input } = options;
        const isOpenRouter =
          options.isOpenRouter ??
          Boolean(options.baseUrl && /openrouter\.ai/i.test(options.baseUrl));
        const wsFactory = options.wsFactory ?? defaultWebSocketFactory;
        const sampleRate = input.sampleRate || UNO_TRANSCRIBE_STREAM_SAMPLE_RATE;

        let model = UNO_TRANSCRIBE_STREAM_MODEL;
        let ready = false;
        let stopping = false;
        let cancelled = false;
        let finished = false;
        let lastPartial = "";
        let lastCommit = { type: "", text: "" };
        const committedSegments: string[] = [];
        const pendingAudio: Uint8Array[] = [];

        let connectTimer: ReturnType<typeof setTimeout> | null = null;
        let commitTimer: ReturnType<typeof setTimeout> | null = null;

        const clearTimers = () => {
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          if (commitTimer !== null) {
            clearTimeout(commitTimer);
            commitTimer = null;
          }
        };

        const cleanupSession = () => {
          clearTimers();
          if (activeSessions.get(input.sessionId) === handle) {
            activeSessions.delete(input.sessionId);
          }
        };

        let ws: TranscriptionWebSocketLike | null = null;

        const closeSocket = () => {
          if (!ws) return;
          const sock = ws;
          ws = null;
          try {
            sock.close(1000, "done");
          } catch {
            // Already closed.
          }
        };

        const sendUpstreamPcm = (pcm: Uint8Array) => {
          if (!ws || ws.readyState !== WS_OPEN || pcm.byteLength === 0) return;
          if (isOpenRouter) {
            ws.send(
              JSON.stringify({
                message_type: "input_audio_chunk",
                audio_base_64: Buffer.from(pcm).toString("base64"),
                sample_rate: sampleRate,
                commit: false,
              }),
            );
          } else {
            ws.send(pcm);
          }
        };

        const sendUpstreamCommit = () => {
          if (!ws || ws.readyState !== WS_OPEN) return;
          if (isOpenRouter) {
            ws.send(
              JSON.stringify({
                message_type: "input_audio_chunk",
                audio_base_64: "",
                sample_rate: sampleRate,
                commit: true,
              }),
            );
          } else {
            ws.send(JSON.stringify({ type: "commit" }));
          }
        };

        const finishWithError = (message: string, fallbackToBatch: boolean) => {
          if (finished) return;
          finished = true;
          cleanupSession();
          closeSocket();
          Queue.offerUnsafe(queue, {
            type: "error",
            reason: "gateway",
            message,
            fallbackToBatch,
          });
          Queue.endUnsafe(queue);
        };

        const finishWithTranscript = () => {
          if (finished) return;
          finished = true;
          cleanupSession();
          closeSocket();
          const text = assembleStreamTranscript(committedSegments, lastPartial);
          Queue.offerUnsafe(queue, { type: "done", text, model });
          Queue.endUnsafe(queue);
        };

        const cancelSession = () => {
          if (finished) return;
          cancelled = true;
          finished = true;
          cleanupSession();
          if (!isOpenRouter && ws && ws.readyState === WS_OPEN) {
            try {
              ws.send(JSON.stringify({ type: "cancel" }));
            } catch {
              // Ignore send error on cancel.
            }
          }
          closeSocket();
          Queue.endUnsafe(queue);
        };

        const flushPendingAudio = () => {
          if (!ws || ws.readyState !== WS_OPEN) return;
          while (pendingAudio.length > 0) {
            const chunk = pendingAudio.shift();
            if (chunk) {
              try {
                sendUpstreamPcm(chunk);
              } catch {
                break;
              }
            }
          }
        };

        const markReady = (upstreamModel?: string) => {
          ready = true;
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          if (typeof upstreamModel === "string" && upstreamModel.trim().length > 0) {
            model = upstreamModel.trim();
          }
          Queue.offerUnsafe(queue, { type: "ready", model });
          flushPendingAudio();
        };

        const handle: ActiveStreamSession = {
          sendAudio: (pcm) => {
            if (finished || stopping || cancelled || pcm.byteLength === 0) return;
            if (!ready || !ws || ws.readyState !== WS_OPEN) {
              if (pendingAudio.length < MAX_PENDING_AUDIO_CHUNKS) {
                pendingAudio.push(pcm);
              }
              return;
            }
            try {
              sendUpstreamPcm(pcm);
            } catch {
              // Close handler settles the session.
            }
          },
          stop: (cancel) => {
            if (cancel) {
              cancelSession();
              return;
            }
            if (finished || stopping) return;
            stopping = true;
            if (!ready || !ws || ws.readyState !== WS_OPEN) {
              if (committedSegments.length > 0 || lastPartial.length > 0) {
                finishWithTranscript();
              } else {
                finishWithError("Live dictation was not ready yet.", true);
              }
              return;
            }
            try {
              sendUpstreamCommit();
            } catch {
              finishWithTranscript();
              return;
            }
            commitTimer = setTimeout(() => {
              // Late words are not silence, and a draft is only the start of a phrase: then the
              // kept recording is heard whole.
              if (committedSegments.length > 0 && lastPartial.length === 0) finishWithTranscript();
              else finishWithError("Live dictation didn't answer in time.", true);
            }, COMMIT_TIMEOUT_MS);
          },
        };

        activeSessions.get(input.sessionId)?.stop(true);
        activeSessions.set(input.sessionId, handle);

        const url = isOpenRouter
          ? buildOpenRouterTranscriptionStreamUrl({
              ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
              sampleRate,
              language: input.language,
            })
          : buildUnoTranscriptionStreamUrl({
              ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
              sampleRate,
              language: input.language,
            });

        try {
          ws = wsFactory(url, { Authorization: `Bearer ${apiKey}` });
        } catch (cause) {
          finishWithError(
            cause instanceof Error ? cause.message : "Unable to connect to live dictation.",
            true,
          );
          return cancelSession;
        }

        connectTimer = setTimeout(() => {
          if (!ready && !finished) {
            finishWithError("Live dictation timed out while connecting.", true);
          }
        }, CONNECT_TIMEOUT_MS);

        ws.addEventListener("message", (event) => {
          if (finished || cancelled) return;
          const msg = parseUpstreamFrame(event.data);
          if (!msg) return;

          if (isOpenRouter) {
            const msgType = typeof msg.message_type === "string" ? msg.message_type : "";
            switch (msgType) {
              case "session_started": {
                markReady(UNO_TRANSCRIBE_STREAM_MODEL);
                break;
              }
              case "partial_transcript": {
                const text = typeof msg.text === "string" ? msg.text.trim() : "";
                lastPartial = text;
                Queue.offerUnsafe(queue, { type: "partial", text });
                break;
              }
              case "committed_transcript":
              case "committed_transcript_with_timestamps": {
                const raw = typeof msg.text === "string" ? msg.text : "";
                const cleaned = stripTranscriptionHallucinations(raw);
                lastPartial = "";
                // The same phrase comes as two messages, plain and with timestamps.
                const twin = lastCommit.text === cleaned && lastCommit.type !== msgType;
                lastCommit = twin ? { type: "", text: "" } : { type: msgType, text: cleaned };
                if (cleaned.length > 0 && !twin) {
                  committedSegments.push(cleaned);
                  Queue.offerUnsafe(queue, { type: "committed", text: cleaned });
                }
                if (stopping) {
                  finishWithTranscript();
                }
                break;
              }
              case "commit_throttled":
              case "insufficient_audio_activity": {
                if (stopping) {
                  finishWithTranscript();
                }
                break;
              }
              case "openrouter.keepalive":
                break;
              default: {
                if (
                  isScribeErrorType(msgType) ||
                  (typeof msg.error === "string" && msg.error.trim())
                ) {
                  const detail =
                    (typeof msg.error === "string" && msg.error.trim()) ||
                    (typeof msg.message === "string" && msg.message.trim()) ||
                    msgType ||
                    "Live dictation error.";
                  const hasSpeech = committedSegments.length > 0 || lastPartial.length > 0;
                  if (hasSpeech) {
                    finishWithTranscript();
                  } else {
                    finishWithError(detail, !ready || isRetryableScribeError(msgType));
                  }
                }
                break;
              }
            }
            return;
          }

          if (!msg.type) return;
          switch (msg.type) {
            case "ready": {
              markReady(msg.model);
              break;
            }
            case "partial": {
              const text = typeof msg.text === "string" ? msg.text.trim() : "";
              lastPartial = text;
              Queue.offerUnsafe(queue, { type: "partial", text });
              break;
            }
            case "committed": {
              const raw = typeof msg.text === "string" ? msg.text : "";
              const cleaned = stripTranscriptionHallucinations(raw);
              lastPartial = "";
              if (cleaned.length > 0) {
                committedSegments.push(cleaned);
                Queue.offerUnsafe(queue, { type: "committed", text: cleaned });
              }
              break;
            }
            case "done": {
              finishWithTranscript();
              break;
            }
            case "error": {
              const detail =
                typeof msg.message === "string" && msg.message.trim().length > 0
                  ? msg.message.trim()
                  : "Live dictation error.";
              const hasSpeech = committedSegments.length > 0 || lastPartial.length > 0;
              if (hasSpeech) {
                finishWithTranscript();
              } else {
                finishWithError(detail, !ready || Boolean(msg.retryable));
              }
              break;
            }
          }
        });

        ws.addEventListener("error", () => {
          if (finished || cancelled) return;
          const hasSpeech = committedSegments.length > 0 || lastPartial.length > 0;
          if (!ready && !hasSpeech) {
            finishWithError("Live dictation connection failed.", true);
          }
        });

        ws.addEventListener("close", () => {
          if (finished || cancelled) return;
          const hasSpeech = committedSegments.length > 0 || lastPartial.length > 0;
          if (hasSpeech) {
            finishWithTranscript();
          } else {
            finishWithError("Live dictation closed unexpectedly.", true);
          }
        });

        return cancelSession;
      }),
      (teardown) => Effect.sync(teardown),
    ),
  );

export const streamUnoAudioWithSettings = (
  serverSettings: Pick<ServerSettingsShape, "getSettings">,
  input: UnoTranscribeStreamSessionInput,
): Stream.Stream<UnoTranscribeStreamEvent, UnoTranscriptionError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          () =>
            new UnoTranscriptionError({
              message: "Unable to read Uno settings.",
              reason: "missing-api-key",
            }),
        ),
      );
      const creds = resolveUnoGatewayCredentials(settings.uno.apiKey);
      if (!creds) {
        return yield* new UnoTranscriptionError({
          message: "Sign in to Uno to use dictation.",
          reason: "missing-api-key",
        });
      }
      return runUnoTranscriptionStream({
        apiKey: creds.apiKey,
        baseUrl: creds.baseUrl,
        isOpenRouter: creds.isOpenRouter,
        input,
      });
    }),
  );

export const streamUnoAudio = (
  input: UnoTranscribeStreamSessionInput,
): Stream.Stream<UnoTranscribeStreamEvent, UnoTranscriptionError, ServerSettingsService> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      return streamUnoAudioWithSettings(serverSettings, input);
    }),
  );

export const sendUnoAudioChunk = (
  input: UnoTranscribeStreamAudioInput,
): Effect.Effect<void, UnoTranscriptionError> =>
  Effect.sync(() => {
    const session = activeSessions.get(input.sessionId);
    if (!session || input.audioBase64.length === 0) return;
    const pcm = Uint8Array.from(Buffer.from(input.audioBase64, "base64"));
    session.sendAudio(pcm);
  });

export const stopUnoAudioStream = (
  input: UnoTranscribeStreamStopInput,
): Effect.Effect<void, UnoTranscriptionError> =>
  Effect.sync(() => {
    const session = activeSessions.get(input.sessionId);
    if (!session) return;
    session.stop(Boolean(input.cancel));
  });
