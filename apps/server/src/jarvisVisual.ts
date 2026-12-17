/**
 * jarvisVisual — On-the-fly visual generation (`POST /api/uno/jarvis/visual`)
 * for Uno Work's Quick Bar & live Uno Work canvas handoff.
 *
 * Supports:
 * - `kind: "image"`: generates a crisp image via Uno Gateway `/v1/images/generations`
 *   (reusing `requestGatewayImage`) or OpenRouter multimodal image generation when
 *   stage credentials point at OpenRouter, returning a data URL or image URL.
 * - `kind: "html" | "diagram"`: returns inline HTML/SVG immediately or synthesizes
 *   a clean self-contained responsive HTML/SVG visual card/diagram via the fast model.
 *
 * @module jarvisVisual
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { avatarFormat, AVATAR_CONTENT_TYPE } from "./assistants/assistantAvatar.ts";
import { imageExtension, requestGatewayImage } from "./assistants/imageGenerate.ts";
import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { DEFAULT_JARVIS_MODEL } from "./jarvisStream.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { extractVisionContent } from "./unoScreenDescribe.ts";
import { resolveUnoGatewayCredentials } from "./unoStageGateway.ts";

export const JARVIS_VISUAL_PATH = "/api/uno/jarvis/visual";

const OPENROUTER_IMAGE_MODEL = "google/gemini-2.5-flash-image-preview";
const VISUAL_TIMEOUT_MS = 45_000;

export interface JarvisVisualRequestBody {
  readonly kind?: "image" | "html" | "diagram" | undefined;
  readonly title?: string | undefined;
  readonly prompt?: string | undefined;
  readonly html?: string | undefined;
}

export interface JarvisVisualResponse {
  readonly ok: true;
  readonly kind: "image" | "html" | "diagram";
  readonly title: string;
  readonly imageUrl?: string | undefined;
  readonly html?: string | undefined;
  readonly model?: string | undefined;
}

function extractOpenRouterImageUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const choices = Array.isArray(record.choices) ? record.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message =
    first && typeof first.message === "object" && first.message !== null
      ? (first.message as Record<string, unknown>)
      : null;
  if (!message) return null;

  // OpenRouter Gemini image output: `message.images: [{ type: "image_url", image_url: { url: "data:image/..." } }]`
  const images = Array.isArray(message.images) ? message.images : [];
  for (const item of images) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const imgObj =
      typeof rec.image_url === "object" && rec.image_url !== null
        ? (rec.image_url as Record<string, unknown>)
        : null;
    const candidate =
      (typeof imgObj?.url === "string" && imgObj.url.trim()) ||
      (typeof rec.url === "string" && rec.url.trim()) ||
      "";
    if (candidate.startsWith("data:image/") || /^https?:\/\//i.test(candidate)) {
      return candidate;
    }
  }

  // Fallback: content array with `{ type: "image_url", image_url: { url } }`
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (!part || typeof part !== "object") continue;
      const rec = part as Record<string, unknown>;
      const imgObj =
        typeof rec.image_url === "object" && rec.image_url !== null
          ? (rec.image_url as Record<string, unknown>)
          : null;
      const candidate = typeof imgObj?.url === "string" ? imgObj.url.trim() : "";
      if (candidate.startsWith("data:image/") || /^https?:\/\//i.test(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:html|svg|xml)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return (match?.[1] ?? trimmed).trim();
}

export async function generateJarvisVisual(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly isOpenRouter: boolean;
  readonly body: JarvisVisualRequestBody;
  readonly fetchImpl?: typeof fetch;
}): Promise<JarvisVisualResponse> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const kind =
    input.body.kind === "html" || input.body.kind === "diagram" ? input.body.kind : "image";
  const title = (input.body.title ?? "").trim().slice(0, 140) || "Live visual";
  const prompt = (input.body.prompt ?? "").trim().slice(0, 4_000);
  const inlineHtml = (input.body.html ?? "").trim();

  if (kind === "html" || kind === "diagram") {
    if (inlineHtml) {
      return { ok: true, kind, title, html: inlineHtml };
    }
    if (!prompt) {
      throw new Error("Visual prompt is empty.");
    }
    const response = await fetchImpl(`${input.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: DEFAULT_JARVIS_MODEL,
        temperature: 0.2,
        max_tokens: 1_800,
        messages: [
          {
            role: "system",
            content:
              kind === "diagram"
                ? "Generate a single clean, crisp, self-contained HTML snippet containing a responsive inline SVG diagram (clean dark/light compatible styling, legible labels, generous spacing). Return ONLY raw HTML/SVG without markdown fences or prose."
                : "Generate a single clean, self-contained responsive HTML snippet (inline styles, modern Apple-like typography, clean contrast, no external scripts or CDN links). Return ONLY raw HTML without markdown fences or prose.",
          },
          { role: "user", content: `Title: ${title}\n\nRequest: ${prompt}` },
        ],
      }),
      signal: AbortSignal.timeout(VISUAL_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Visual synthesis failed (HTTP ${response.status}).`);
    }
    const payload: unknown = await response.json().catch(() => null);
    const html = stripMarkdownFences(extractVisionContent(payload) ?? "");
    if (!html) {
      throw new Error("Visual synthesis returned empty HTML.");
    }
    return { ok: true, kind, title, html, model: DEFAULT_JARVIS_MODEL };
  }

  if (!prompt) {
    throw new Error("Image prompt is empty.");
  }

  if (!input.isOpenRouter) {
    const generated = await requestGatewayImage({
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      prompt,
      size: "1024x1024",
      model: "fast",
      fetchImpl,
    });
    const format = avatarFormat(generated.bytes);
    const mime = format
      ? AVATAR_CONTENT_TYPE[format]
      : `image/${imageExtension(generated.bytes) === "jpg" ? "jpeg" : imageExtension(generated.bytes)}`;
    const base64 = Buffer.from(generated.bytes).toString("base64");
    return {
      ok: true,
      kind: "image",
      title,
      imageUrl: `data:${mime};base64,${base64}`,
      ...(generated.model ? { model: generated.model } : {}),
    };
  }

  const response = await fetchImpl(`${input.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: OPENROUTER_IMAGE_MODEL,
      modalities: ["image", "text"],
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(VISUAL_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Image generation failed (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json().catch(() => null);
  const imageUrl = extractOpenRouterImageUrl(payload);
  if (!imageUrl) {
    throw new Error("Image model returned no image.");
  }
  return {
    ok: true,
    kind: "image",
    title,
    imageUrl,
    model: OPENROUTER_IMAGE_MODEL,
  };
}

export const jarvisVisualRouteLayer = HttpRouter.add(
  "POST",
  JARVIS_VISUAL_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const serverAuth = yield* ServerAuth;
    yield* serverAuth.authenticateHttpRequest(request);

    const serverSettings = yield* ServerSettingsService;
    const settings = yield* serverSettings.getSettings;
    const creds = resolveUnoGatewayCredentials(settings.uno.apiKey);
    if (!creds) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Sign in to Uno to generate visuals." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const body = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)));
    if (!body || typeof body !== "object") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Invalid visual request body." },
        { status: 400 },
      );
    }

    return yield* Effect.tryPromise({
      try: () =>
        generateJarvisVisual({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          isOpenRouter: creds.isOpenRouter,
          body: body as JarvisVisualRequestBody,
        }),
      catch: (cause) => ({
        _tag: "JarvisVisualError" as const,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    }).pipe(
      Effect.map((result) =>
        HttpServerResponse.jsonUnsafe(result, {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        }),
      ),
      Effect.catchTag("JarvisVisualError", (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: error.message },
            { status: 502, headers: { "Cache-Control": "no-store" } },
          ),
        ),
      ),
    );
  }).pipe(
    Effect.catchTag("AuthError", (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 401 }),
      ),
    ),
    Effect.catch((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: cause instanceof Error ? cause.message : String(cause) },
          { status: 500 },
        ),
      ),
    ),
  ),
);
