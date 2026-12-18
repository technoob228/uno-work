/**
 * unoPerceive — Direct native audio + screen perception for Quick Bar.
 *
 * Sends raw voice audio (`input_audio`) and/or a captured screen frame
 * (`image_url`) directly to a native multimodal model on the Uno AI Gateway
 * (`POST /v1/chat/completions`) in ONE call — no intermediate Whisper STT or
 * separate screenshot-summary round-trip when supported.
 *
 * When the gateway or model cannot accept native audio/video, callers fall
 * back cleanly to `uno.transcribeAudio` + `uno.describeScreen`.
 */
import {
  type UnoPerceiveMultimodalInput,
  type UnoPerceiveMultimodalResult,
  UnoPerceiveMultimodalError,
} from "@t3tools/contracts";
import { Effect, Schema } from "effect";

import { readGatewayErrorMessage } from "./manager/telegramTranscription.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { extractVisionContent, normalizeScreenMimeType } from "./unoScreenDescribe.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

export type PerceiveFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Fast multimodal model already verified on Uno AI Gateway (~1.7s, ~$0.002-0.003/min). */
export const DEFAULT_NATIVE_PERCEIVE_MODEL = "google/gemini-3.1-flash-lite";

const PERCEIVE_TIMEOUT_MS = 25_000;
const MAX_SUMMARY_CHARS = 5_000;

const NATIVE_MULTIMODAL_PATTERNS = [/gemini/i, /neon/i, /gpt-6\.3-astra/i, /astra/i, /qwen.*omni/i];

/** True when a model identifier natively accepts audio + vision in one turn. */
export function supportsNativeAudioVision(model: string | undefined): boolean {
  const clean = model?.trim() ?? "";
  if (!clean) return false;
  return NATIVE_MULTIMODAL_PATTERNS.some((pattern) => pattern.test(clean));
}

export function audioFormatFromMime(mimeType: string | undefined): string {
  const base = (mimeType?.split(";")[0] ?? "").trim().toLowerCase();
  if (base.includes("wav")) return "wav";
  if (base.includes("mp3") || base.includes("mpeg")) return "mp3";
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac")) return "mp4";
  if (base.includes("ogg") || base.includes("opus")) return "ogg";
  return "webm";
}

const SYSTEM_PROMPT = `You are the fast perception front-end of Uno Work's Quick Bar.
You hear the user's voice directly and/or see their current screen.
Respond with JSON only:
{
  "transcript": "verbatim words the user spoke (empty string if no audio)",
  "reply": "short, helpful direct answer if this is a quick question you can answer immediately from speech + screen; otherwise a brief 1-sentence acknowledgement",
  "screen_summary": "concise factual description of the visible app, text, errors, or UI state relevant to the request (empty string if no screen attached)",
  "needs_bot_work": true or false
}
Rules:
- Set needs_bot_work = false ONLY for quick, self-contained questions answered directly from what was said or shown on screen (e.g. explaining an error, translating, reading a screen, quick advice).
- Set needs_bot_work = true whenever the user asks to edit files, run commands, search projects/memory/inbox, schedule reminders, send messages, or do multi-step work.
- Always write transcript and reply in the user's language.`;

export function parsePerceiveJson(
  raw: string,
  fallbackModel: string,
): UnoPerceiveMultimodalResult | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) {
    const clean = raw.trim();
    if (!clean) return null;
    return {
      mode: "native",
      model: fallbackModel,
      transcript: "",
      reply: clean.slice(0, MAX_SUMMARY_CHARS),
      screenSummary: "",
      needsBotWork: false,
    };
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const str = (key: string) =>
      typeof parsed[key] === "string"
        ? (parsed[key] as string).trim().slice(0, MAX_SUMMARY_CHARS)
        : "";
    const transcript = str("transcript");
    const reply = str("reply");
    const screenSummary = str("screen_summary") || str("screenSummary");
    const needsBotWork = parsed["needs_bot_work"] === true || parsed["needsBotWork"] === true;
    if (!transcript && !reply && !screenSummary) return null;
    return {
      mode: "native",
      model: fallbackModel,
      transcript,
      reply,
      screenSummary,
      needsBotWork,
    };
  } catch {
    return null;
  }
}

export async function postPerceiveMultimodal(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly text?: string | undefined;
  readonly audioBase64?: string | undefined;
  readonly audioMimeType?: string | undefined;
  readonly imageBase64?: string | undefined;
  readonly imageMimeType?: string | undefined;
  readonly sourceTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly fetchImpl?: PerceiveFetch | undefined;
}): Promise<UnoPerceiveMultimodalResult> {
  const chosenModel =
    input.model && supportsNativeAudioVision(input.model)
      ? input.model.trim()
      : DEFAULT_NATIVE_PERCEIVE_MODEL;

  const contentParts: Array<Record<string, unknown>> = [];
  const promptLines: string[] = [];
  if (input.sourceTitle?.trim()) {
    promptLines.push(`Visible source: ${input.sourceTitle.trim()}`);
  }
  if (input.text?.trim()) {
    promptLines.push(`User typed: ${input.text.trim()}`);
  }
  if (!input.text?.trim() && input.audioBase64) {
    promptLines.push("Listen to the attached voice audio and respond per the JSON format.");
  } else if (!input.text?.trim() && input.imageBase64) {
    promptLines.push("Inspect the attached screen and respond per the JSON format.");
  }
  contentParts.push({
    type: "text",
    text: promptLines.join("\n") || "Inspect the attached media and respond as JSON.",
  });

  if (input.audioBase64) {
    const cleanAudio = input.audioBase64.replace(/\s+/g, "");
    if (!cleanAudio) {
      throw new UnoPerceiveMultimodalError({
        message: "Recorded audio clip is empty.",
        reason: "invalid-media",
      });
    }
    contentParts.push({
      type: "input_audio",
      input_audio: {
        data: cleanAudio,
        format: audioFormatFromMime(input.audioMimeType),
      },
    });
  }

  if (input.imageBase64) {
    const mime = normalizeScreenMimeType(input.imageMimeType ?? "image/jpeg");
    const cleanImage = input.imageBase64.replace(/\s+/g, "");
    if (!mime || !cleanImage) {
      throw new UnoPerceiveMultimodalError({
        message: "Captured screen image is invalid.",
        reason: "invalid-media",
      });
    }
    contentParts.push({
      type: "image_url",
      image_url: {
        url: `data:${mime};base64,${cleanImage}`,
        detail: "high",
      },
    });
  }

  if (!input.audioBase64 && !input.imageBase64 && !input.text?.trim()) {
    throw new UnoPerceiveMultimodalError({
      message: "Nothing to send to perception.",
      reason: "invalid-media",
    });
  }

  const response = await (input.fetchImpl ?? fetch)(
    `${input.baseUrl.replace(/\/$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: chosenModel,
        temperature: 0.1,
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: contentParts },
        ],
      }),
      signal: AbortSignal.timeout(PERCEIVE_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    const errorBody: unknown = await response.json().catch(() => null);
    const said = readGatewayErrorMessage(errorBody);
    const unsupported =
      response.status === 400 || response.status === 404 || response.status === 422;
    throw new UnoPerceiveMultimodalError({
      message: said ?? `Direct multimodal perception failed (HTTP ${response.status}).`,
      reason: unsupported ? "unsupported-model" : "gateway",
    });
  }

  const content = extractVisionContent(await response.json().catch(() => null));
  const parsed = content ? parsePerceiveJson(content, chosenModel) : null;
  if (!parsed) {
    throw new UnoPerceiveMultimodalError({
      message: "Direct multimodal perception returned an empty response.",
      reason: "gateway",
    });
  }
  return parsed;
}

export const perceiveUnoMultimodal = (
  input: UnoPerceiveMultimodalInput,
  options: { readonly fetchImpl?: PerceiveFetch } = {},
): Effect.Effect<UnoPerceiveMultimodalResult, UnoPerceiveMultimodalError, ServerSettingsService> =>
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () =>
          new UnoPerceiveMultimodalError({
            message: "Unable to read Uno settings.",
            reason: "missing-api-key",
          }),
      ),
    );
    const creds = resolveUnoGatewayCredentials(settings.uno.apiKey);
    if (!creds) {
      return yield* new UnoPerceiveMultimodalError({
        message: "Sign in to Uno to use direct voice & screen input.",
        reason: "missing-api-key",
      });
    }

    return yield* Effect.tryPromise({
      try: () =>
        postPerceiveMultimodal({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          text: input.text,
          audioBase64: input.audioBase64,
          audioMimeType: input.audioMimeType,
          imageBase64: input.imageBase64,
          imageMimeType: input.imageMimeType,
          sourceTitle: input.sourceTitle,
          model: input.model,
          fetchImpl: options.fetchImpl,
        }),
      catch: (cause) =>
        Schema.is(UnoPerceiveMultimodalError)(cause)
          ? cause
          : new UnoPerceiveMultimodalError({
              message: `Direct perception failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              reason: "gateway",
            }),
    });
  });
