/**
 * unoTranscription - Dictation support for the web client.
 *
 * Audio recorded in the composer is shipped here as base64 and forwarded to
 * the Uno Gateway's OpenAI-compatible `POST /audio/transcriptions`, reusing
 * the same transport as the Telegram voice-message pipeline. The account API
 * key stays server-side (`settings.uno.apiKey`), never in the browser.
 */

import {
  type UnoTranscribeAudioInput,
  type UnoTranscribeAudioResult,
  UnoTranscriptionError,
} from "@t3tools/contracts";
import { Effect } from "effect";

import { transcribeTelegramAudio } from "./manager/telegramTranscription.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { audioFormatFromMime } from "./unoPerceive.ts";
import { extractVisionContent } from "./unoScreenDescribe.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

export const DICTATION_STT_MODEL = "openai/whisper-large-v3";
const MULTIMODAL_STT_MODEL = "google/gemini-3.1-flash-lite";

const decodeAudioBase64 = (audioBase64: string) =>
  Effect.try({
    try: () => {
      const bytes = Uint8Array.from(Buffer.from(audioBase64, "base64"));
      if (bytes.byteLength === 0) {
        throw new Error("decoded audio is empty");
      }
      return bytes;
    },
    catch: () =>
      new UnoTranscriptionError({
        message: "Recorded audio could not be decoded.",
        reason: "invalid-audio",
      }),
  });

export const transcribeUnoAudio = (
  input: UnoTranscribeAudioInput,
): Effect.Effect<UnoTranscribeAudioResult, UnoTranscriptionError, ServerSettingsService> =>
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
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

    const bytes = yield* decodeAudioBase64(input.audioBase64);

    if (creds.isOpenRouter) {
      const text = yield* Effect.tryPromise({
        try: async () => {
          const response = await fetch(`${creds.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${creds.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: MULTIMODAL_STT_MODEL,
              max_tokens: 512,
              temperature: 0,
              messages: [
                {
                  role: "system",
                  content:
                    "Transcribe the spoken audio verbatim in the speaker's language. Return ONLY the transcript text with no quotes, labels, or commentary.",
                },
                {
                  role: "user",
                  content: [
                    {
                      type: "input_audio",
                      input_audio: {
                        data: input.audioBase64,
                        format: audioFormatFromMime(input.mimeType),
                      },
                    },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(25_000),
          });
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          const payload: unknown = await response.json().catch(() => null);
          return (extractVisionContent(payload) ?? "").trim();
        },
        catch: (cause) =>
          new UnoTranscriptionError({
            message: `Transcription failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            reason: "gateway",
          }),
      });
      return { text };
    }

    const text = yield* transcribeTelegramAudio({
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      bytes,
      fileName: input.fileName ?? "dictation.webm",
      mimeType: input.mimeType,
      model: DICTATION_STT_MODEL,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new UnoTranscriptionError({
            // The gateway's own sentence (e.g. the daily free dictation limit)
            // already says what happened and what to do — not "status 429".
            message: cause.gatewayMessage ?? `Transcription failed: ${cause.message}`,
            reason: "gateway",
          }),
      ),
    );

    return { text };
  });
