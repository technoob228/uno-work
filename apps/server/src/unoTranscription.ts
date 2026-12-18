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
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

export const DICTATION_STT_MODEL = "openai/whisper-large-v3";
const STT_TIMEOUT_MS = 25_000;

/** Normalizes a language hint to ISO-639-1/3 ("ru-RU" → "ru"); "" = let the model detect. */
export function normalizeSttLanguage(raw: string | undefined): string {
  const clean = (raw ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return clean && clean !== "auto" && /^[a-z]{2,3}$/.test(clean) ? clean : "";
}

/**
 * Speech-to-text through the account's gateway with a real STT model
 * (Whisper) — never a chat model guessing words from audio. OpenRouter takes
 * JSON `input_audio`; the Uno gateway takes multipart like OpenAI.
 * Returns `null` when nothing could be heard or the gateway failed.
 */
export async function transcribeGatewayAudio(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly audioBase64: string;
  readonly mimeType?: string | undefined;
  readonly fileName?: string | undefined;
  readonly language?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<{ readonly text: string; readonly sttMs: number } | null> {
  const startedAt = Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const cleanAudio = input.audioBase64.replace(/\s+/g, "");
  if (!cleanAudio) return null;
  const base = input.baseUrl.replace(/\/+$/, "");
  const lang = normalizeSttLanguage(input.language);
  const format = audioFormatFromMime(input.mimeType);
  try {
    let response: Response;
    if (/openrouter\.ai/i.test(base)) {
      response = await fetchImpl(`${base}/audio/transcriptions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: JSON.stringify({
          model: DICTATION_STT_MODEL,
          ...(lang ? { language: lang } : {}),
          input_audio: { data: cleanAudio, format },
        }),
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      });
    } else {
      const bytes = Uint8Array.from(Buffer.from(cleanAudio, "base64"));
      if (bytes.byteLength === 0) return null;
      const form = new FormData();
      form.append(
        "file",
        new Blob([bytes], { type: input.mimeType || `audio/${format}` }),
        input.fileName ?? `voice.${format}`,
      );
      form.append("model", DICTATION_STT_MODEL);
      form.append("response_format", "json");
      if (lang) form.append("language", lang);
      response = await fetchImpl(`${base}/audio/transcriptions`, {
        method: "POST",
        headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      });
    }
    if (!response.ok) return null;
    const parsed = (await response.json().catch(() => null)) as { text?: unknown } | null;
    const text =
      typeof parsed?.text === "string" ? stripTranscriptionHallucinations(parsed.text.trim()) : "";
    if (!text) return null;
    return { text, sttMs: Date.now() - startedAt };
  } catch {
    return null;
  }
}

const TRAILING_SUBTITLE_CREDITS: readonly RegExp[] = [
  /(?:^|[\s.!?…—–-]\s*)субтитры\s+(?:сделал|создавал|делал|подготовил|добавил|сделаны)\s+(?:dima\s*torzok|дима\s+торжок)[.!?\s]*$/iu,
  // A credit is a capitalised name (one to three words) and nothing after it: "Субтитры сделал А. Егорова".
  // A free tail ("[^\n]{0,40}") swallowed real speech: "Корректор нашёл три ошибки…".
  /(?:^|[.!?…]\s+)[Сс]убтитры\s+(?:сделал|создавал|делал|подготовил|добавил|сделаны|перевёл|перевел)(?:\s+\p{Lu}[\p{L}\p{N}_.'-]*){1,3}[.!?\s]*$/u,
  /^субтитры\s*:\s*[^\n]{1,50}$/iu,
  /(?:^|[.!?…]\s+)[Рр]едактор\s+субтитров(?:\s+\p{Lu}[\p{L}\p{N}_.'-]*){1,3}[.!?\s]*$/u,
  /(?:^|[.!?…]\s+)[Кк]орректор(?:\s+\p{Lu}[\p{L}\p{N}_.'-]*){1,3}[.!?\s]*$/u,
  /(?:^|[\s.!?…—–-]\s*)dima\s*torzok[.!?\s]*$/iu,
  /(?:^|[.!?…]\s+)(?:[Ss]ubtitles|[Cc]aptions|[Tt]ranscribed)\s+by(?:\s+\p{Lu}[\p{L}\p{N}_.'-]*){1,3}[.!?\s]*$/u,
  /(?:^|[\s.!?…—–-]\s*)amara\.org\s+community[.!?\s]*$/iu,
];

const STANDALONE_HALLUCINATIONS: readonly RegExp[] = [
  /^продолжение\s+следует[\s.!…]*$/iu,
  /^спасибо\s+за\s+(?:просмотр|внимание)[\s.!…]*$/iu,
  /^подписывайтесь\s+на\s+(?:мой\s+|наш\s+)?канал[\s.!…]*$/iu,
  /^ставьте\s+лайк(?:и)?(?:\s+и\s+подписывайтесь(?:\s+на\s+канал)?)?[\s.!…]*$/iu,
  /^перевод\s*:\s*[^\n]{0,60}$/iu,
  /^(?:thanks?|thank\s+you)\s+for\s+watching[\s.!…]*$/iu,
  /^please\s+subscribe[\s.!…]*$/iu,
  /^subscribe\s+to\s+(?:my|our|the)\s+channel[\s.!…]*$/iu,
  /^you[.!?\s]*$/iu,
  /^[\s.…,!?—–-]+$/u,
];

/**
 * Strip known Whisper silence hallucinations (YouTube subtitle credits like
 * "Субтитры сделал DimaTorzok") without cutting real spoken text.
 */
export function stripTranscriptionHallucinations(input: string): string {
  let text = input.trim();
  if (text.length === 0) return "";

  for (;;) {
    const prev = text;
    for (const re of TRAILING_SUBTITLE_CREDITS) {
      const match = re.exec(text);
      if (!match) continue;
      let prefix = text.slice(0, match.index);
      const firstChar = match[0][0];
      if (match.index > 0 && firstChar !== undefined && ".!?…".includes(firstChar)) {
        prefix += firstChar;
      }
      text = prefix.trim();
    }
    if (text === prev || text.length === 0) break;
  }

  if (text.length === 0) return "";
  for (const re of STANDALONE_HALLUCINATIONS) {
    if (re.test(text)) return "";
  }
  return text;
}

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
      // Whisper through OpenRouter's speech-to-text route. No chat-model fallback:
      // a failed take stays in the composer for Retry instead of being guessed.
      const heard = yield* Effect.promise(() =>
        transcribeGatewayAudio({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          audioBase64: input.audioBase64,
          mimeType: input.mimeType,
          fileName: input.fileName,
          language: input.language,
        }),
      );
      if (!heard) {
        return yield* new UnoTranscriptionError({
          message: "Couldn't hear that",
          reason: "gateway",
        });
      }
      return { text: heard.text };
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

    return { text: stripTranscriptionHallucinations(text) };
  });
