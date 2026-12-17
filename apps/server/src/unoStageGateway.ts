/**
 * Stage-only fallback for Uno AI Gateway credentials when the desktop daemon's
 * legacy `settings.uno.apiKey` is empty (Work 2.0 desktop stores sign-in in the
 * interface's Uno account rather than a machine API key).
 *
 * Reads a `0600` JSON file `{ baseUrl, apiKey }` pointed to by
 * `UNO_WORK_STAGE_GATEWAY_CONFIG_FILE` (outside the repo, never logged or
 * exposed to the renderer). When `baseUrl` is OpenRouter, dictation uses its
 * `/audio/transcriptions` (Whisper, JSON `input_audio`); there is no LLM
 * fallback — a failed take shows "Couldn't hear — retry".
 *
 * @module unoStageGateway
 */
import * as FS from "node:fs";
import { UNO_GATEWAY_BASE_URL } from "@t3tools/contracts";

export interface ResolvedUnoGatewayCredentials {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly isOpenRouter: boolean;
}

export function resolveUnoGatewayCredentials(
  settingsApiKey: string,
): ResolvedUnoGatewayCredentials | null {
  const trimmed = settingsApiKey.trim();
  if (trimmed.length > 0) {
    return {
      baseUrl: UNO_GATEWAY_BASE_URL,
      apiKey: trimmed,
      isOpenRouter: false,
    };
  }
  const configPath = process.env["UNO_WORK_STAGE_GATEWAY_CONFIG_FILE"]?.trim();
  if (configPath) {
    try {
      const parsed = JSON.parse(FS.readFileSync(configPath, "utf8")) as {
        baseUrl?: unknown;
        apiKey?: unknown;
      };
      const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "";
      if (apiKey) {
        const baseUrl = (
          typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
            ? parsed.baseUrl.trim()
            : UNO_GATEWAY_BASE_URL
        ).replace(/\/+$/, "");
        return {
          baseUrl,
          apiKey,
          isOpenRouter: /openrouter\.ai/i.test(baseUrl),
        };
      }
    } catch {
      // fall through to optional env credentials
    }
  }
  const envGatewayKey = process.env["UNO_GATEWAY_API_KEY"]?.trim();
  if (envGatewayKey) {
    const baseUrl = (process.env["UNO_GATEWAY_BASE_URL"]?.trim() || UNO_GATEWAY_BASE_URL).replace(
      /\/+$/,
      "",
    );
    return {
      baseUrl,
      apiKey: envGatewayKey,
      isOpenRouter: /openrouter\.ai/i.test(baseUrl),
    };
  }
  const openRouterKey = process.env["OPENROUTER_API_KEY"]?.trim();
  if (openRouterKey) {
    return {
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: openRouterKey,
      isOpenRouter: true,
    };
  }
  return null;
}
