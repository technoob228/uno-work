/**
 * unoScreenDescribe — Quick Bar screen vision: a single captured screen or
 * active window image is summarized server-side via the Uno Gateway's
 * OpenAI-compatible `/chat/completions` multimodal endpoint, so the account
 * API key never reaches the browser and bots see what is on screen.
 */
import {
  UNO_FAST_GATEWAY_MODEL,
  type UnoDescribeScreenInput,
  type UnoDescribeScreenResult,
  UnoDescribeScreenError,
} from "@t3tools/contracts";
import { Effect, Schema } from "effect";

import { readGatewayErrorMessage } from "./manager/telegramTranscription.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

export type ScreenDescribeFetch = (url: string, init?: RequestInit) => Promise<Response>;

const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SCREEN_DESCRIBE_TIMEOUT_MS = 25_000;
const MAX_DESCRIPTION_CHARS = 5_000;

const SYSTEM_PROMPT = `You describe a user's current macOS/desktop screen for their AI assistant.
Be concise, concrete, and accurate:
- Identify the active application, window title, page/file, and visible state.
- Transcribe verbatim any key text, error messages, terminal output, URLs, code snippets, numbers, or UI labels relevant to what the user is asking about.
- Do not invent text that is unreadable or cropped out.
- Write plain, compact Markdown under 4500 characters.`;

export function normalizeScreenMimeType(raw: string): string | null {
  const base = (raw.split(";")[0] ?? "").trim().toLowerCase();
  return ALLOWED_IMAGE_MIMES.has(base) ? base : null;
}

export function extractVisionContent(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed.slice(0, MAX_DESCRIPTION_CHARS) : null;
  }
  if (Array.isArray(content)) {
    const text = content
      .map((part) =>
        typeof part === "object" &&
        part !== null &&
        typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("\n")
      .trim();
    return text.length > 0 ? text.slice(0, MAX_DESCRIPTION_CHARS) : null;
  }
  return null;
}

export async function postDescribeScreen(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly imageBase64: string;
  readonly mimeType: string;
  readonly sourceTitle?: string | undefined;
  readonly promptHint?: string | undefined;
  readonly model?: string | undefined;
  readonly fetchImpl?: ScreenDescribeFetch | undefined;
}): Promise<UnoDescribeScreenResult> {
  const mimeType = normalizeScreenMimeType(input.mimeType);
  if (!mimeType) {
    throw new UnoDescribeScreenError({
      message: "Unsupported screen image format.",
      reason: "invalid-image",
    });
  }
  const cleanBase64 = input.imageBase64.replace(/\s+/g, "");
  if (cleanBase64.length === 0) {
    throw new UnoDescribeScreenError({
      message: "Captured screen image is empty.",
      reason: "invalid-image",
    });
  }

  const userLines: string[] = [];
  if (input.sourceTitle?.trim()) {
    userLines.push(`Captured source: ${input.sourceTitle.trim()}`);
  }
  if (input.promptHint?.trim()) {
    userLines.push(`User's question: ${input.promptHint.trim().slice(0, 600)}`);
  }
  userLines.push("Describe what is visible on this screen so the assistant can help.");

  const response = await (input.fetchImpl ?? fetch)(
    `${input.baseUrl.replace(/\/$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model ?? UNO_FAST_GATEWAY_MODEL,
        temperature: 0.1,
        max_tokens: 1200,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: userLines.join("\n") },
              {
                type: "image_url",
                image_url: {
                  url: `data:${mimeType};base64,${cleanBase64}`,
                  detail: "high",
                },
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(SCREEN_DESCRIBE_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    const errorBody: unknown = await response.json().catch(() => null);
    const said = readGatewayErrorMessage(errorBody);
    throw new UnoDescribeScreenError({
      message: said ?? `Reading the screen failed (HTTP ${response.status}).`,
      reason: "gateway",
    });
  }

  const description = extractVisionContent(await response.json().catch(() => null));
  if (!description) {
    throw new UnoDescribeScreenError({
      message: "The screen reader returned an empty description.",
      reason: "gateway",
    });
  }

  return { description };
}

export const describeUnoScreen = (
  input: UnoDescribeScreenInput,
  options: { readonly fetchImpl?: ScreenDescribeFetch } = {},
): Effect.Effect<UnoDescribeScreenResult, UnoDescribeScreenError, ServerSettingsService> =>
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () =>
          new UnoDescribeScreenError({
            message: "Unable to read Uno settings.",
            reason: "missing-api-key",
          }),
      ),
    );
    const creds = resolveUnoGatewayCredentials(settings.uno.apiKey);
    if (!creds) {
      return yield* new UnoDescribeScreenError({
        message: "Sign in to Uno so bots can see your screen.",
        reason: "missing-api-key",
      });
    }

    return yield* Effect.tryPromise({
      try: () =>
        postDescribeScreen({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          imageBase64: input.imageBase64,
          mimeType: input.mimeType,
          sourceTitle: input.sourceTitle,
          promptHint: input.promptHint,
          fetchImpl: options.fetchImpl,
        }),
      catch: (cause) =>
        Schema.is(UnoDescribeScreenError)(cause)
          ? cause
          : new UnoDescribeScreenError({
              message: `Reading the screen failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              reason: "gateway",
            }),
    });
  });
