/**
 * unoTranscriptionStream - server half of live word-by-word dictation.
 *
 * Bridges the Uno Work RPC stream to the Uno Gateway WebSocket
 * (`GET /v1/audio/transcriptions/stream`), keeping `settings.uno.apiKey`
 * server-side while forwarding binary 16 kHz mono PCM frames upstream and
 * streaming `partial` / `committed` updates back to the browser in real time.
 *
 * If the gateway streaming route is unavailable or busy (e.g. OpenRouter alpha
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
import { Effect, Queue, Stream } from "effect";

import { ServerSettingsService } from "./serverSettings.ts";
import { stripTranscriptionHallucinations } from "./unoTranscription.ts";

const CONNECT_TIMEOUT_MS = 8_000;
const COMMIT_TIMEOUT_MS = 4_000;
const MAX_PENDING_AUDIO_CHUNKS = 32;
const WS_OPEN = 1;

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
  const lang = options.language?.trim().toLowerCase();
  if (lang && lang !== "auto") {
    url.searchParams.set("language", lang);
  }
  return url.toString();
}

export function assembleStreamTranscript(
  committedSegments: readonly string[],
  trailingPartial: string,
): string {
  const parts: string[] = [];
  for (const seg of committedSegments) {
    const cleaned = stripTranscriptionHallucinations(seg);
    if (cleaned.length > 0) parts.push(cleaned);
  }
  const partialCleaned = stripTranscriptionHallucinations(trailingPartial);
  if (partialCleaned.length > 0) {
    const last = parts[parts.length - 1];
    if (last === undefined || !last.endsWith(partialCleaned)) {
      parts.push(partialCleaned);
    }
  }
  return parts.join(" ").trim();
}

interface GatewayStreamFrame {
  readonly type?: string;
  readonly model?: string;
  readonly text?: string;
  readonly code?: string;
  readonly message?: string;
  readonly retryable?: boolean;
}

function parseGatewayFrame(raw: unknown): GatewayStreamFrame | null {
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
      return parsed as GatewayStreamFrame;
    }
  } catch {
    // Ignore malformed frames.
  }
  return null;
}

export const runUnoTranscriptionStream = (options: {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly input: UnoTranscribeStreamSessionInput;
  readonly wsFactory?: TranscriptionWebSocketFactory;
}): Stream.Stream<UnoTranscribeStreamEvent, UnoTranscriptionError> =>
  Stream.callback<UnoTranscribeStreamEvent, UnoTranscriptionError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const { apiKey, input } = options;
        const wsFactory = options.wsFactory ?? defaultWebSocketFactory;
        const sampleRate = input.sampleRate || UNO_TRANSCRIBE_STREAM_SAMPLE_RATE;

        let model = UNO_TRANSCRIBE_STREAM_MODEL;
        let ready = false;
        let stopping = false;
        let cancelled = false;
        let finished = false;
        let lastPartial = "";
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
          if (ws && ws.readyState === WS_OPEN) {
            try {
              ws.send(JSON.stringify({ type: "cancel" }));
            } catch {
              // Ignore send error on cancel.
            }
          }
          closeSocket();
          Queue.endUnsafe(queue);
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
              ws.send(pcm);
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
              ws.send(JSON.stringify({ type: "commit" }));
            } catch {
              finishWithTranscript();
              return;
            }
            commitTimer = setTimeout(() => {
              finishWithTranscript();
            }, COMMIT_TIMEOUT_MS);
          },
        };

        activeSessions.get(input.sessionId)?.stop(true);
        activeSessions.set(input.sessionId, handle);

        const url = buildUnoTranscriptionStreamUrl({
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
          const msg = parseGatewayFrame(event.data);
          if (!msg || !msg.type) return;

          switch (msg.type) {
            case "ready": {
              ready = true;
              if (connectTimer !== null) {
                clearTimeout(connectTimer);
                connectTimer = null;
              }
              if (typeof msg.model === "string" && msg.model.trim().length > 0) {
                model = msg.model.trim();
              }
              Queue.offerUnsafe(queue, { type: "ready", model });
              if (ws && ws.readyState === WS_OPEN) {
                while (pendingAudio.length > 0) {
                  const chunk = pendingAudio.shift();
                  if (chunk) {
                    try {
                      ws.send(chunk);
                    } catch {
                      break;
                    }
                  }
                }
              }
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
          if (stopping || hasSpeech) {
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
  serverSettings: {
    readonly getSettings: Effect.Effect<{ readonly uno: { readonly apiKey: string } }, unknown>;
  },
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
      const apiKey = settings.uno.apiKey.trim();
      if (apiKey.length === 0) {
        return yield* new UnoTranscriptionError({
          message: "Connect your Uno account (Settings → Uno API key) to use dictation.",
          reason: "missing-api-key",
        });
      }
      return runUnoTranscriptionStream({ apiKey, input });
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
