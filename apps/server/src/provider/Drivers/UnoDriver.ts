/**
 * UnoDriver — first-party Uno harness driver.
 *
 * Talks to the same `uno-code` runtime as `OpenCodeDriver` (a rebrand fork of
 * sst/opencode lives in ~/uno-project/uno-code/), so it reuses
 * `OpenCodeAdapter`, `OpenCodeProvider` and `OpenCodeRuntime` — the only
 * differences are:
 *
 *   - `driverKind = "uno"` and `displayName = "Uno"` so the provider shows up
 *     as a separate entry in the picker alongside Codex / Claude / Cursor /
 *     OpenCode;
 *   - the binary path defaults to the bundled stock opencode
 *     `~/.unowork/opencode/bin/opencode` when it is installed, else to the
 *     legacy fork `~/.unowork/uno-code/bin/uno-code` (`.exe` on Windows),
 *     when the instance config leaves `binaryPath` blank. A user can still
 *     point at a custom binary via Settings. Stock opencode runs with its XDG
 *     directories under `~/.unowork/opencode-home/` (`unoHarnessIsolation.ts`);
 *   - the Uno LLM Gateway provider (`provider.uno` pointing at
 *     `UNO_GATEWAY_BASE_URL` with `apiKey={env:UNO_API_KEY}`) is injected via
 *     `OPENCODE_CONFIG_CONTENT`, and `UNO_API_KEY` is set from the stored
 *     `uno.apiKey` server setting. The fork resolves XDG to
 *     `~/.config/uno-code/`, stock opencode gets private XDG directories, so
 *     this config does NOT merge with the user's personal opencode config.
 *
 * @module provider/Drivers/UnoDriver
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";

import {
  OpenCodeSettings,
  ProviderDriverKind,
  UNO_CODE_MINIMUM_VERSION,
  UNO_FAST_GATEWAY_MODEL,
  UNO_GATEWAY_BASE_URL,
  UNO_PERSONAL_AI_BASE_URL,
  UNO_SMART_GATEWAY_MODEL,
  type ModelCapabilitiesMetadata,
  type PersonalAiModel,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  customMcpServersGetter,
  sessionMcpServers,
  withOpenCodeMcpServers,
  type McpServerEntry,
} from "../../mcp/customMcpServers.ts";
import { Duration, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import { makeOpenCodeTextGeneration } from "../../textGeneration/OpenCodeTextGeneration.ts";
import { BrowserBridge } from "../../browserBridge.ts";
import { UnoAgentAccess } from "../../unoAgentAccess.ts";
import { UnoGatewayKey } from "../../unoGatewayKey.ts";
import { withAppLabelHeaders, withGatewayHeaders } from "../../appSdk/appTaskLabel.ts";
import { GATEWAY_THREAD_HEADER } from "../opencodeSessionEnv.ts";
import {
  UNO_PERSONAL_PROVIDER_ID,
  UNO_PERSONAL_WARMUP_HEADERS,
  fetchPersonalAiModels,
} from "../../unoPersonalAi.ts";
import { writeUnoWorkBriefFile } from "../../agentContext/unoWorkBrief.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeOpenCodeAdapter } from "../Layers/OpenCodeAdapter.ts";
import {
  checkOpenCodeProviderStatus,
  makePendingOpenCodeProvider,
  type ProviderPresentation,
} from "../Layers/OpenCodeProvider.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { knownModelsFile } from "../openCodeKnownModels.ts";
import { OpenCodeRuntime } from "../opencodeRuntime.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { withOpenCodeSessionEnvPlugin } from "../opencodeSessionEnv.ts";
import {
  ensureUnoShellEnvRestorePlugin,
  resolveUnoHarnessBinary,
  unoUpstreamIsolationEnvironment,
} from "../unoHarnessIsolation.ts";
import { currentHarnessBudget } from "../harnessBudget.ts";
import { resolveUnoHarnessRoot, unoHarnessPaths } from "../unoHarnessDir.ts";
import {
  UNO_LEGACY_HARNESS_MODEL_IDS,
  curatedModelRank,
  formatUnderlyingModel,
  parseUnoCatalogGroup,
  resolveUnoDefaultSlug,
  type UnoCatalogGroup,
} from "./unoCuratedModels.ts";

const DRIVER_KIND = ProviderDriverKind.make("uno");
/**
 * A few file checks while nothing here has changed; otherwise, and once a
 * day, a whole `serve` process (see `OpenCodeDriver`).
 */
export const SNAPSHOT_REFRESH_INTERVAL = Duration.minutes(30);

const UNO_PRESENTATION: ProviderPresentation = {
  displayName: "Uno",
  binaryCommand: "uno-code",
  minimumVersion: UNO_CODE_MINIMUM_VERSION,
  showInteractionModeToggle: true,
} as const;

export type UnoDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | OpenCodeRuntime
  | Path.Path
  | ProviderEventLoggers
  | BrowserBridge
  | UnoAgentAccess
  | UnoGatewayKey
  | ServerConfig
  | ServerSettingsService;

const UNO_PROVIDER_ID = "uno";
const UNO_RUSSIA_PROVIDER_ID = "uno-russia";
const UNO_RUSSIA_GATEWAY_BASE_URL = `${UNO_GATEWAY_BASE_URL}/russia`;
const UNO_IMAGE_GENERATION_AGENT_ID = "uno-image-generation";

// Legacy fork (technoob228/uno-code), installed by the desktop shell; stock
// opencode (npm `opencode-ai`), preferred when installed, isolated from the
// user's own opencode by `unoHarnessIsolation.ts`. Under `~/.unowork`, or
// `UNO_WORK_HARNESS_DIR` (Uno Work Stage's own daemon): unoHarnessDir.ts.
const {
  forkPath: UNO_BINARY_PATH,
  upstreamPath: UNO_UPSTREAM_BINARY_PATH,
  upstreamHome: UNO_UPSTREAM_HOME,
} = unoHarnessPaths(resolveUnoHarnessRoot(homedir()));

export type UnoModelTier = "frontier" | "strong" | "cheap";
export type UnoModelRoute = "default" | "russia";

const TIER_RANK: Record<UnoModelTier, number> = {
  frontier: 0,
  strong: 1,
  cheap: 2,
};

// Headline models pinned to the top of the picker in this exact order,
// regardless of tier. Update when the Gateway ships a new flagship from
// any of these vendors so the user keeps seeing the latest by default.
const PINNED_MODEL_IDS = [
  "anthropic/claude-opus-4.7",
  "openai/gpt-5.5",
  "google/gemini-3.1-pro-preview",
  "moonshotai/kimi-k2.6",
  "deepseek/deepseek-v4-pro",
] as const;

const PINNED_RANK = new Map<string, number>(PINNED_MODEL_IDS.map((id, idx) => [id, idx]));

export interface UnoCatalogModel {
  readonly name: string;
  readonly tier: UnoModelTier;
  readonly modelId: string;
  readonly route: UnoModelRoute;
  readonly availableRoutes: ReadonlyArray<UnoModelRoute>;
  readonly provider: string;
  readonly contextLength: number | undefined;
  readonly supportsStreaming: boolean | undefined;
  readonly supportsTools: boolean | undefined;
  readonly supportsVision: boolean | undefined;
  readonly supportsImageOutput: boolean | undefined;
  readonly inputModalities: ReadonlyArray<string> | undefined;
  readonly outputModalities: ReadonlyArray<string> | undefined;
  readonly pricingKnown: boolean | undefined;
  /** AI hours: `included` / `premium`; undefined on a gateway without hours. */
  readonly group?: UnoCatalogGroup | undefined;
  /** Included models: the real model behind "Smart" / "Fast" (display form). */
  readonly underlyingModel?: string | undefined;
  readonly description?: string | undefined;
  readonly pricing: {
    readonly promptPer1MUsd: number | undefined;
    readonly completionPer1MUsd: number | undefined;
    readonly blendedPer1MUsd: number | undefined;
    readonly estimatedSeriousTaskUsd: number | undefined;
  };
}

type UnoCatalog = Record<string, UnoCatalogModel>;

// No per-model `options` on purpose. Until 0.0.88 every model outside a
// hand-kept list got `reasoningEffort: "none"`, and that broke two ways
// (checked on real gateway requests, 25.09.2026, opencode 1.14.48 and 1.18.32):
//   - reasoning-mandatory models (Grok 4.7, GLM-5.3, MiniMax M2.x, Step 3.5,
//     Qwen3 thinking) answer HTTP 400 "Reasoning is mandatory for this endpoint
//     and cannot be disabled" — the list never caught up with new models;
//   - with reasoning switched off, Fast (DeepSeek V4.1 Flash) narrates its
//     plan in English in the visible answer ("I'll look at the files first.")
//     — the "reasoning leaks into the chat" complaint.
// With the provider default the gateway streams reasoning in `delta.reasoning`
// and opencode's @ai-sdk/openai-compatible (2.0.41) turns it into a separate
// reasoning part, so nothing leaks into the answer text.
type UnoOpenCodeModelConfig = {
  readonly name: string;
  readonly limit?: UnoOpenCodeModelLimit;
};

type UnoOpenCodeModelLimit = {
  readonly context: number;
  readonly input?: number;
  readonly output: number;
};

// opencode only auto-compacts a chat when it knows the model's window: with no
// `limit` it treats the window as 0 (never compact) and reserves its default
// 32k for the answer. On Private GPU Qwen (120k window) that meant every long
// chat died at ~88k input with "maximum context length" instead of compacting.
const OPENCODE_DEFAULT_OUTPUT_TOKENS = 32_000;
// Qwen on Private GPU never spent more than ~15k tokens (answer + thinking) on
// one step on 30.09; 16k leaves the rest of the window to the conversation.
const UNO_PERSONAL_OUTPUT_TOKENS = 16_384;

function gatewayModelLimit(contextTokens: number | undefined): UnoOpenCodeModelLimit | undefined {
  if (contextTokens === undefined || contextTokens <= 0) return undefined;
  return {
    context: contextTokens,
    output: Math.min(OPENCODE_DEFAULT_OUTPUT_TOKENS, Math.floor(contextTokens / 4)),
  };
}

/**
 * The prompt is capped at window − answer, so prompt + answer always fits the
 * GPU server. opencode compacts once a step's total crosses input − answer,
 * which leaves one answer's worth of room for the next tool output.
 */
export function personalModelLimit(
  contextTokens: number | undefined,
): UnoOpenCodeModelLimit | undefined {
  if (contextTokens === undefined || contextTokens <= 0) return undefined;
  const output = Math.min(UNO_PERSONAL_OUTPUT_TOKENS, Math.floor(contextTokens / 6));
  return { context: contextTokens, input: contextTokens - output, output };
}

function withLimit(name: string, limit: UnoOpenCodeModelLimit | undefined): UnoOpenCodeModelConfig {
  return limit ? { name, limit } : { name };
}

export interface UnoGatewayModelResponse {
  readonly id?: unknown;
  readonly display_name?: unknown;
  readonly owned_by?: unknown;
  readonly tier?: unknown;
  readonly context_length?: unknown;
  readonly supports_streaming?: unknown;
  readonly supports_tools?: unknown;
  readonly supports_vision?: unknown;
  readonly supports_image_input?: unknown;
  readonly supports_image_output?: unknown;
  readonly supports_image_generation?: unknown;
  readonly supports_images?: unknown;
  readonly supports_attachments?: unknown;
  readonly input_modalities?: unknown;
  readonly output_modalities?: unknown;
  readonly inputModalities?: unknown;
  readonly outputModalities?: unknown;
  readonly modalities?: unknown;
  readonly pricing_known?: unknown;
  readonly pricing?: unknown;
  readonly uno_group?: unknown;
  readonly underlying_model?: unknown;
  readonly description?: unknown;
}

function parsePricePer1M(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed * 1_000_000;
}

function extractProvider(modelId: string, ownedBy: unknown): string {
  if (modelId.includes("/")) {
    return modelId.split("/")[0] ?? "unknown";
  }
  return typeof ownedBy === "string" && ownedBy.trim().length > 0 ? ownedBy.trim() : "unknown";
}

function parseGatewayBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return undefined;
}

function parseFirstGatewayBoolean(...values: ReadonlyArray<unknown>): boolean | undefined {
  for (const value of values) {
    const parsed = parseGatewayBoolean(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function normalizeGatewayModality(value: string): string | null {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
  if (!normalized) return null;
  if (
    normalized === "images" ||
    normalized === "image-url" ||
    normalized === "input-image" ||
    normalized === "output-image" ||
    normalized === "vision"
  ) {
    return "image";
  }
  if (normalized === "input-text" || normalized === "output-text") return "text";
  return normalized;
}

function parseGatewayModalityList(value: unknown): ReadonlyArray<string> | undefined {
  const rawValues =
    typeof value === "string"
      ? value.includes(",")
        ? value.split(",")
        : [value]
      : Array.isArray(value)
        ? value
        : [];
  const modalities = new Set<string>();
  for (const rawValue of rawValues) {
    if (typeof rawValue !== "string") continue;
    const normalized = normalizeGatewayModality(rawValue);
    if (normalized) modalities.add(normalized);
  }
  return modalities.size > 0 ? [...modalities] : undefined;
}

function parseGatewayModalities(entry: UnoGatewayModelResponse): {
  readonly input: ReadonlyArray<string> | undefined;
  readonly output: ReadonlyArray<string> | undefined;
} {
  const nested =
    entry.modalities && typeof entry.modalities === "object" && !Array.isArray(entry.modalities)
      ? (entry.modalities as Record<string, unknown>)
      : undefined;
  return {
    input:
      parseGatewayModalityList(entry.input_modalities) ??
      parseGatewayModalityList(entry.inputModalities) ??
      parseGatewayModalityList(nested?.input) ??
      parseGatewayModalityList(nested?.input_modalities) ??
      parseGatewayModalityList(nested?.inputModalities),
    output:
      parseGatewayModalityList(entry.output_modalities) ??
      parseGatewayModalityList(entry.outputModalities) ??
      parseGatewayModalityList(nested?.output) ??
      parseGatewayModalityList(nested?.output_modalities) ??
      parseGatewayModalityList(nested?.outputModalities),
  };
}

function modalitiesIncludeImage(values: ReadonlyArray<string> | undefined): boolean {
  return values?.some((value) => value.toLowerCase() === "image") === true;
}

function inferKnownImageInputSupport(
  modelId: string,
  name: string,
  provider: string,
): boolean | undefined {
  const haystack = `${modelId} ${name} ${provider}`.toLowerCase();
  if (
    /\b(?:gpt-4o|gpt-5|o3|o4|gemini|claude|llava|pixtral)\b/.test(haystack) ||
    /(?:^|[/:_-])(?:vl|vision)(?:$|[/:_-])/.test(haystack) ||
    /qwen.*(?:vl|vision)/.test(haystack)
  ) {
    return true;
  }
  return undefined;
}

function inferKnownImageOutputSupport(
  modelId: string,
  name: string,
  provider: string,
): boolean | undefined {
  const haystack = `${modelId} ${name} ${provider}`.toLowerCase();
  if (
    /(?:gpt-image|gpt-[\w.]+[-_ ]image|dall[-_ ]?e|imagen|gemini.*image|nano[-_ ]?banana|flux|stable[-_ ]?diffusion|sdxl|recraft|ideogram|seedream|image[-_ ]?gen|image[-_ ]?generation|image[-_ ]?preview)/.test(
      haystack,
    )
  ) {
    return true;
  }
  return undefined;
}

export function normalizeUnoCatalogEntry(
  route: UnoModelRoute,
  entry: UnoGatewayModelResponse,
): UnoCatalogModel | undefined {
  if (typeof entry.id !== "string" || entry.id.length === 0) return undefined;
  const name =
    typeof entry.display_name === "string" && entry.display_name.length > 0
      ? entry.display_name
      : entry.id;
  const tier: UnoModelTier =
    entry.tier === "frontier" || entry.tier === "strong" ? entry.tier : "cheap";
  const provider = extractProvider(entry.id, entry.owned_by);
  const modalities = parseGatewayModalities(entry);
  const explicitImageInput = parseFirstGatewayBoolean(
    entry.supports_vision,
    entry.supports_image_input,
    entry.supports_images,
    entry.supports_attachments,
  );
  const supportsImageInput = modalitiesIncludeImage(modalities.input)
    ? true
    : (explicitImageInput ?? inferKnownImageInputSupport(entry.id, name, provider));
  const explicitImageOutput = parseFirstGatewayBoolean(
    entry.supports_image_output,
    entry.supports_image_generation,
  );
  const supportsImageOutput = modalitiesIncludeImage(modalities.output)
    ? true
    : (explicitImageOutput ?? inferKnownImageOutputSupport(entry.id, name, provider));
  const inputModalities =
    modalities.input ?? (supportsImageInput === true ? ["text", "image"] : undefined);
  const outputModalities =
    modalities.output ?? (supportsImageOutput === true ? ["text", "image"] : undefined);
  const pricing = entry.pricing && typeof entry.pricing === "object" ? entry.pricing : {};
  const promptPer1MUsd = parsePricePer1M((pricing as { readonly prompt?: unknown }).prompt);
  const completionPer1MUsd = parsePricePer1M(
    (pricing as { readonly completion?: unknown }).completion,
  );
  const blendedPer1MUsd =
    promptPer1MUsd !== undefined && completionPer1MUsd !== undefined
      ? promptPer1MUsd * 0.85 + completionPer1MUsd * 0.15
      : undefined;
  const estimatedSeriousTaskUsd =
    promptPer1MUsd !== undefined && completionPer1MUsd !== undefined
      ? (promptPer1MUsd / 1_000_000) * 120_000 + (completionPer1MUsd / 1_000_000) * 8_000
      : undefined;
  return {
    name,
    tier,
    modelId: entry.id,
    route,
    availableRoutes: [route],
    provider,
    contextLength:
      typeof entry.context_length === "number" && Number.isFinite(entry.context_length)
        ? entry.context_length
        : undefined,
    supportsStreaming: parseGatewayBoolean(entry.supports_streaming),
    supportsTools: parseGatewayBoolean(entry.supports_tools),
    supportsVision: supportsImageInput,
    supportsImageOutput,
    inputModalities,
    outputModalities,
    pricingKnown: typeof entry.pricing_known === "boolean" ? entry.pricing_known : undefined,
    ...parseCuratedFields(entry),
    pricing: {
      promptPer1MUsd,
      completionPer1MUsd,
      blendedPer1MUsd,
      estimatedSeriousTaskUsd,
    },
  };
}

function parseCuratedFields(
  entry: UnoGatewayModelResponse,
): Pick<UnoCatalogModel, "group" | "underlyingModel" | "description"> {
  const group = parseUnoCatalogGroup(entry.uno_group);
  if (!group) return {};
  const underlyingModel = formatUnderlyingModel(entry.underlying_model);
  const description =
    typeof entry.description === "string" && entry.description.trim().length > 0
      ? entry.description.trim()
      : undefined;
  return {
    group,
    ...(underlyingModel ? { underlyingModel } : {}),
    ...(description ? { description } : {}),
  };
}

/** The gateway has AI hours: it marks its short model list with `uno_group`. */
export function isCuratedUnoCatalog(catalog: UnoCatalog): boolean {
  return Object.values(catalog).some((model) => model.group !== undefined);
}

function catalogKey(route: UnoModelRoute, modelId: string): string {
  return `${route === "russia" ? UNO_RUSSIA_PROVIDER_ID : UNO_PROVIDER_ID}/${modelId}`;
}

async function fetchUnoRouteModels(input: {
  readonly unoApiKey: string;
  readonly route: UnoModelRoute;
  readonly url: string;
}): Promise<UnoCatalog> {
  const response = await fetch(`${input.url}/models`, {
    headers: { Authorization: `Bearer ${input.unoApiKey}` },
    signal: AbortSignal.timeout(UNO_CATALOG_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as unknown;
  const rows: ReadonlyArray<UnoGatewayModelResponse> = Array.isArray(payload)
    ? (payload as ReadonlyArray<UnoGatewayModelResponse>)
    : payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data)
      ? (payload.data as ReadonlyArray<UnoGatewayModelResponse>)
      : [];
  const catalog: Record<string, UnoCatalogModel> = {};
  for (const entry of rows) {
    const normalized = normalizeUnoCatalogEntry(input.route, entry);
    if (!normalized) continue;
    catalog[catalogKey(input.route, normalized.modelId)] = normalized;
  }
  return catalog;
}

/** One catalog request may not hang the provider's creation. */
const UNO_CATALOG_FETCH_TIMEOUT_MS = 6_000;
/**
 * Pauses before each catalog attempt. On a fresh Work box the console writes
 * the gateway key ~10 s after boot and the first outbound requests right then
 * fail; one failed attempt used to leave the provider with an empty catalog
 * for the machine's whole life ("No models found", first chat falls through to
 * a logged-out Claude). ~40 s of retries, then give up loudly.
 */
export const UNO_CATALOG_RETRY_DELAYS_MS = [0, 3_000, 6_000, 12_000, 20_000] as const;

/**
 * The gateway catalog with bounded retries. The default route is the one that
 * matters: it is retried until it answers; the russia route is best-effort.
 */
export async function fetchUnoModelsCatalogWithRetry(
  unoApiKey: string,
  options: {
    readonly delaysMs?: ReadonlyArray<number>;
    readonly fetchCatalog?: (key: string) => Promise<UnoCatalog>;
    readonly onAttemptFailed?: (attempt: number, cause: unknown) => void;
  } = {},
): Promise<UnoCatalog> {
  if (unoApiKey.length === 0) return {};
  const delays = options.delaysMs ?? UNO_CATALOG_RETRY_DELAYS_MS;
  const fetchCatalog = options.fetchCatalog ?? fetchUnoModelsCatalog;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    const delay = delays[attempt] ?? 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const catalog = await fetchCatalog(unoApiKey);
      if (Object.keys(catalog).length > 0) return catalog;
      options.onAttemptFailed?.(attempt + 1, new Error("empty catalog"));
    } catch (cause) {
      options.onAttemptFailed?.(attempt + 1, cause);
    }
  }
  return {};
}

async function fetchUnoModelsCatalog(unoApiKey: string): Promise<UnoCatalog> {
  if (unoApiKey.length === 0) return {};
  const [defaultCatalog, russiaCatalog] = await Promise.all([
    // The default route failing is a failed attempt (retried by the caller).
    fetchUnoRouteModels({ unoApiKey, route: "default", url: UNO_GATEWAY_BASE_URL }),
    fetchUnoRouteModels({ unoApiKey, route: "russia", url: UNO_RUSSIA_GATEWAY_BASE_URL }).catch(
      () => ({}),
    ),
  ]);
  const availableRoutesByModel = new Map<string, UnoModelRoute[]>();
  for (const model of [...Object.values(defaultCatalog), ...Object.values(russiaCatalog)]) {
    const routes = availableRoutesByModel.get(model.modelId) ?? [];
    if (!routes.includes(model.route)) routes.push(model.route);
    availableRoutesByModel.set(model.modelId, routes);
  }
  const merged = { ...defaultCatalog, ...russiaCatalog };
  for (const [key, model] of Object.entries(merged)) {
    merged[key] = {
      ...model,
      availableRoutes: availableRoutesByModel.get(model.modelId) ?? [model.route],
    };
  }
  return merged;
}

interface UnoSearchBridge {
  readonly nodeBin: string;
  readonly scriptPath: string;
}

function resolveUnoSearchBridge(): UnoSearchBridge | undefined {
  const scriptPath = process.env.UNO_MCP_SEARCH_SCRIPT?.trim();
  const nodeBin = process.env.UNO_MCP_NODE_BIN?.trim() || process.execPath;
  if (!scriptPath || !existsSync(scriptPath)) return undefined;
  return { nodeBin, scriptPath };
}

/**
 * Stream timeouts for the gateway providers (stock opencode only: the fork
 * predates `chunkTimeout`). In the harness benchmark of 27.09.2026 requests to
 * the model hung for 4–28 minutes; now a silent stream is aborted and the
 * adapter retries the turn once (OpenCodeAdapter `retryStalledTurn`). Models
 * that think stream their reasoning, so two silent minutes mean a dead stream.
 */
export const UNO_GATEWAY_STREAM_TIMEOUTS = {
  headerTimeout: 120_000,
  chunkTimeout: 120_000,
} as const;

/** Smart first, then Fast: OpenCode's Uno AI when the gateway's list didn't come. */
const UNO_INCLUDED_OPENCODE_FALLBACK: ReadonlyArray<readonly [string, string]> = [
  [UNO_SMART_GATEWAY_MODEL, "Smart"],
  [UNO_FAST_GATEWAY_MODEL, "Fast"],
];
/**
 * Their window when the gateway didn't say: smaller than either real one
 * (MiMo / DeepSeek / GLM behind them are 200k+), so a long chat compacts a
 * little early instead of overflowing.
 */
const UNO_INCLUDED_FALLBACK_CONTEXT_TOKENS = 128_000;

/**
 * The Uno AI gateway as a provider of plain OpenCode (Misha 13.10: OpenCode
 * works on Uno AI as soon as it is installed, no key of its own). The same
 * provider id and key variable as Uno Code's, so a chat's calls are labelled
 * and billed the same way; the person's own providers stay next to it.
 * Null when the gateway listed no models: an empty provider only confuses.
 *
 * `includedWhenEmpty`: nothing came at all (the list is asked for once, when
 * OpenCode starts — a key minted a second earlier or a slow gateway answers
 * nothing) → Smart and Fast anyway, every Uno AI plan has them. Without them
 * OpenCode came up with no Uno AI: its own free models on top of the picker,
 * the Smart of an earlier start left at the bottom (walk 29.10).
 */
export function unoGatewayProviderForOpenCode(
  catalog: UnoCatalog,
  options: { readonly includedWhenEmpty?: boolean } = {},
): Record<string, unknown> | null {
  const models: Record<string, UnoOpenCodeModelConfig> = {};
  for (const model of Object.values(catalog)) {
    if (model.route === "russia") continue;
    models[model.modelId] = withLimit(model.name, gatewayModelLimit(model.contextLength));
  }
  if (options.includedWhenEmpty === true && Object.keys(catalog).length === 0) {
    for (const [modelId, name] of UNO_INCLUDED_OPENCODE_FALLBACK) {
      models[modelId] = withLimit(name, gatewayModelLimit(UNO_INCLUDED_FALLBACK_CONTEXT_TOKENS));
    }
  }
  if (Object.keys(models).length === 0) return null;
  return {
    npm: "@ai-sdk/openai-compatible",
    name: "Uno AI",
    options: {
      baseURL: UNO_GATEWAY_BASE_URL,
      apiKey: "{env:UNO_API_KEY}",
      ...UNO_GATEWAY_STREAM_TIMEOUTS,
    },
    models,
  };
}

/**
 * Add a provider to an `OPENCODE_CONFIG_CONTENT` value. A provider of that id
 * already in the content (the person's own instance environment) wins.
 */
export function withOpenCodeProvider(
  configContent: string | undefined,
  providerId: string,
  provider: Record<string, unknown>,
): string {
  let config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (configContent !== undefined && configContent.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(configContent);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        config = parsed as Record<string, unknown>;
      }
    } catch {
      // Not JSON we can extend: leave the person's content alone.
      return configContent;
    }
  }
  const existing =
    config.provider !== null && typeof config.provider === "object"
      ? (config.provider as Record<string, unknown>)
      : {};
  if (providerId in existing) return configContent ?? JSON.stringify(config);
  return JSON.stringify({ ...config, provider: { ...existing, [providerId]: provider } });
}

/** The Uno gateway's provider id inside an OpenCode config. */
export const UNO_GATEWAY_OPENCODE_PROVIDER_ID = UNO_PROVIDER_ID;

function buildUnoConfigContent(
  unoApiKey: string,
  models: UnoCatalog,
  instructionsFilePath?: string,
  personalModels: ReadonlyArray<PersonalAiModel> = [],
  options: {
    readonly streamTimeouts?: boolean;
    /**
     * Models the gateway listed earlier in this run but no longer does (a
     * premium family moved to a newer version). Chats saved on them must keep
     * running — the harness accepts them, the picker does not list them.
     */
    readonly retainedModels?: ReadonlyArray<UnoCatalogModel>;
  } = {},
): string {
  const streamTimeouts = options.streamTimeouts === true ? UNO_GATEWAY_STREAM_TIMEOUTS : {};
  // opencode's config schema only accepts its own model fields (`name`,
  // `limit`, …); strip the local tier metadata before injecting via
  // OPENCODE_CONFIG_CONTENT.
  const opencodeModelsByProvider: Record<
    typeof UNO_PROVIDER_ID | typeof UNO_RUSSIA_PROVIDER_ID,
    Record<string, UnoOpenCodeModelConfig>
  > = {
    [UNO_PROVIDER_ID]: {},
    [UNO_RUSSIA_PROVIDER_ID]: {},
  };
  for (const model of Object.values(models)) {
    const providerId = model.route === "russia" ? UNO_RUSSIA_PROVIDER_ID : UNO_PROVIDER_ID;
    opencodeModelsByProvider[providerId][model.modelId] = withLimit(
      model.name,
      gatewayModelLimit(model.contextLength),
    );
  }
  // AI hours hide the old defaults from `/v1/models`, but chats saved on them
  // must keep running (the gateway remaps them to Smart / Fast). Kept in the
  // harness config only — the picker never lists them.
  if (isCuratedUnoCatalog(models)) {
    for (const legacy of UNO_LEGACY_HARNESS_MODEL_IDS) {
      opencodeModelsByProvider[UNO_PROVIDER_ID][legacy.id] ??= { name: legacy.name };
    }
  }
  for (const model of options.retainedModels ?? []) {
    const providerId = model.route === "russia" ? UNO_RUSSIA_PROVIDER_ID : UNO_PROVIDER_ID;
    opencodeModelsByProvider[providerId][model.modelId] ??= withLimit(
      model.name,
      gatewayModelLimit(model.contextLength),
    );
  }
  const config: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
    // Only the Uno providers: no models.dev catalog (OpenCode Zen and ~100
    // others) in provider.list, no personal opencode provider sneaking in.
    enabled_providers: [
      UNO_PROVIDER_ID,
      UNO_RUSSIA_PROVIDER_ID,
      ...(personalModels.length > 0 ? [UNO_PERSONAL_PROVIDER_ID] : []),
    ],
    autoupdate: false,
    share: "disabled",
    // Compact before the window is full and drop old tool outputs first, so
    // long agent runs keep going instead of failing on the context limit.
    compaction: { auto: true, prune: true },
    agent: {
      [UNO_IMAGE_GENERATION_AGENT_ID]: {
        description: "Generate images without exposing coding tools to image-generation models.",
        mode: "primary",
        hidden: true,
        permission: {
          "*": "deny",
        },
      },
    },
    provider: {
      [UNO_PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Uno Global",
        options: {
          baseURL: UNO_GATEWAY_BASE_URL,
          apiKey: "{env:UNO_API_KEY}",
          ...streamTimeouts,
        },
        models: opencodeModelsByProvider[UNO_PROVIDER_ID],
      },
      [UNO_RUSSIA_PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Uno Russia",
        options: {
          baseURL: UNO_RUSSIA_GATEWAY_BASE_URL,
          apiKey: "{env:UNO_API_KEY}",
          ...streamTimeouts,
        },
        models: opencodeModelsByProvider[UNO_RUSSIA_PROVIDER_ID],
      },
      // Personal AI — модели на личном GPU аккаунта. Только когда аккаунту
      // они доступны (флаг gpu): иначе группы в выборе модели нет вовсе.
      ...(personalModels.length > 0
        ? {
            [UNO_PERSONAL_PROVIDER_ID]: {
              npm: "@ai-sdk/openai-compatible",
              name: UNO_PERSONAL_SUBPROVIDER,
              options: {
                baseURL: `${UNO_PERSONAL_AI_BASE_URL}/v1`,
                apiKey: "{env:UNO_API_KEY}",
                headers: { ...UNO_PERSONAL_WARMUP_HEADERS },
              },
              models: Object.fromEntries(
                personalModels.map((model) => [
                  model.id,
                  withLimit(model.name, personalModelLimit(model.contextTokens)),
                ]),
              ),
            },
          }
        : {}),
    },
    // Инструкции про встроенный браузер (путь к файлу). opencode дописывает
    // их к собственным инструкциям проекта.
    ...(instructionsFilePath ? { instructions: [instructionsFilePath] } : {}),
  };

  // Bundled Uno web-search MCP bridge — only enabled when the user is
  // signed in (apiKey present) and the desktop shell pointed us at the
  // bundled script via env. The bridge process inherits UNO_API_KEY and
  // UNO_GATEWAY_BASE_URL so `/v1/search` calls are authenticated against
  // the user's Uno LLM balance.
  const searchBridge = resolveUnoSearchBridge();
  if (unoApiKey.length > 0 && searchBridge) {
    config.mcp = {
      "uno-search": {
        type: "local",
        command: [searchBridge.nodeBin, searchBridge.scriptPath],
        environment: {
          UNO_API_KEY: unoApiKey,
          UNO_GATEWAY_BASE_URL,
          // Reuse Electron's binary as a Node interpreter for the bundled
          // `.mjs` script. Without this flag Electron spawns a windowed
          // GUI instance instead of the MCP server.
          ELECTRON_RUN_AS_NODE: "1",
        },
        enabled: true,
      },
    };
  }

  return JSON.stringify(config);
}

/**
 * Per-session env of a Uno thread. A thread that is an app's task (Uno App
 * SDK) gets the app label on its gateway calls (`appSdk/appTaskLabel.ts`),
 * so the gateway counts what it spends against the app's limit.
 */
export function unoSessionEnvironment(input: {
  readonly bridge: Record<string, string>;
  readonly configContent: string | undefined;
  readonly appId: string | null;
  /**
   * The chat's id for its gateway calls (`X-Uno-Thread`), when this chat
   * gets its own OpenCode server. A shared server must keep one config for
   * all chats: there the session-env plugin adds the header instead.
   */
  readonly threadLabel?: string | null | undefined;
  /** This chat's MCP servers (built-in uno-work + settings.mcpServers). */
  readonly mcpServers?: ReadonlyArray<McpServerEntry>;
}): Record<string, string> {
  const withMcp = withOpenCodeMcpServers(input.configContent, input.mcpServers ?? []);
  const appLabelled =
    input.appId === null
      ? withMcp
      : withAppLabelHeaders(withMcp, input.appId, [UNO_PROVIDER_ID, UNO_RUSSIA_PROVIDER_ID]);
  const labelled =
    input.threadLabel && /^[A-Za-z0-9_-]+$/.test(input.threadLabel)
      ? withGatewayHeaders(appLabelled, { [GATEWAY_THREAD_HEADER]: input.threadLabel }, [
          UNO_PROVIDER_ID,
          UNO_RUSSIA_PROVIDER_ID,
        ])
      : appLabelled;
  return labelled === undefined || labelled === input.configContent
    ? input.bridge
    : { ...input.bridge, OPENCODE_CONFIG_CONTENT: labelled };
}

const UNO_DEFAULT_DISPLAY_NAME = "Uno";

function isUnoModelSlug(slug: string): boolean {
  return (
    slug.startsWith(`${UNO_PROVIDER_ID}/`) ||
    slug.startsWith(`${UNO_RUSSIA_PROVIDER_ID}/`) ||
    slug.startsWith(`${UNO_PERSONAL_PROVIDER_ID}/`)
  );
}

/** Подпись группы в выборе модели (фильтр «провайдер»). */
const UNO_PERSONAL_SUBPROVIDER = "Personal AI";

type PersonalCatalog = Record<string, PersonalAiModel>;

function personalCatalogBySlug(models: ReadonlyArray<PersonalAiModel>): PersonalCatalog {
  return Object.fromEntries(
    models.map((model) => [`${UNO_PERSONAL_PROVIDER_ID}/${model.id}`, model]),
  );
}

export function metadataForPersonalModel(model: PersonalAiModel): ModelCapabilitiesMetadata {
  return {
    // The person's own upload is a "Custom model"; the rest is Uno's GPU catalog.
    unoGroup: model.catalog === false ? "custom" : "personal",
    ...(model.contextTokens !== undefined ? { contextLength: model.contextTokens } : {}),
    supports: { streaming: true, tools: true },
    pricing: { perHourUsd: model.priceUsdPerHour },
    personal: { idleSleepS: model.idleSleepS, size: model.size },
    modalities: { input: ["text"], output: ["text"] },
  };
}

export function metadataForCatalogModel(model: UnoCatalogModel): ModelCapabilitiesMetadata {
  const inputModalities =
    model.inputModalities ?? (model.supportsVision ? ["text", "image"] : ["text"]);
  const outputModalities =
    model.outputModalities ?? (model.supportsImageOutput ? ["text", "image"] : ["text"]);
  const supportsVision = modalitiesIncludeImage(inputModalities) ? true : model.supportsVision;

  return {
    tier: model.tier,
    routes: [...model.availableRoutes],
    defaultRoute: model.route,
    ...(model.contextLength !== undefined ? { contextLength: model.contextLength } : {}),
    supports: {
      ...(model.supportsStreaming !== undefined ? { streaming: model.supportsStreaming } : {}),
      ...(model.supportsTools !== undefined ? { tools: model.supportsTools } : {}),
      ...(supportsVision !== undefined
        ? { vision: supportsVision, attachments: supportsVision }
        : {}),
    },
    pricing: {
      ...(model.pricing.promptPer1MUsd !== undefined
        ? { promptPer1MUsd: model.pricing.promptPer1MUsd }
        : {}),
      ...(model.pricing.completionPer1MUsd !== undefined
        ? { completionPer1MUsd: model.pricing.completionPer1MUsd }
        : {}),
      ...(model.pricing.blendedPer1MUsd !== undefined
        ? { blendedPer1MUsd: model.pricing.blendedPer1MUsd }
        : {}),
      ...(model.pricing.estimatedSeriousTaskUsd !== undefined
        ? { estimatedSeriousTaskUsd: model.pricing.estimatedSeriousTaskUsd }
        : {}),
    },
    modalities: {
      input: inputModalities,
      output: outputModalities,
    },
    ...(model.group ? { unoGroup: model.group } : {}),
    ...(model.underlyingModel ? { underlyingModel: model.underlyingModel } : {}),
    ...(model.description ? { description: model.description } : {}),
  };
}

const filterUnoModels = (snapshot: ServerProviderDraft): ServerProviderDraft => ({
  ...snapshot,
  models: snapshot.models.filter((model) => isUnoModelSlug(model.slug)),
});

/**
 * AI hours: only the gateway's marked models (and the private GPU) reach the
 * picker; the harness-only legacy ids and anything unmarked stay hidden.
 */
const filterCuratedUnoModels =
  (catalog: UnoCatalog) =>
  (snapshot: ServerProviderDraft): ServerProviderDraft =>
    isCuratedUnoCatalog(catalog)
      ? {
          ...snapshot,
          models: snapshot.models.filter(
            (model) =>
              model.slug.startsWith(`${UNO_PERSONAL_PROVIDER_ID}/`) ||
              catalog[model.slug]?.group !== undefined,
          ),
        }
      : snapshot;

const stripUnoPrefix = (slug: string): string => {
  if (slug.startsWith(`${UNO_RUSSIA_PROVIDER_ID}/`)) {
    return slug.slice(UNO_RUSSIA_PROVIDER_ID.length + 1);
  }
  return slug.startsWith(`${UNO_PROVIDER_ID}/`) ? slug.slice(UNO_PROVIDER_ID.length + 1) : slug;
};

const withCatalogMetadata =
  (catalog: UnoCatalog, personal: PersonalCatalog = {}) =>
  (snapshot: ServerProviderDraft): ServerProviderDraft => ({
    ...snapshot,
    models: snapshot.models.map(({ subProvider: _drop, ...model }) => {
      const personalModel = personal[model.slug];
      if (personalModel) {
        return {
          ...model,
          name: personalModel.name,
          subProvider: UNO_PERSONAL_SUBPROVIDER,
          capabilities: {
            ...model.capabilities,
            metadata: metadataForPersonalModel(personalModel),
          },
        };
      }
      const catalogModel = catalog[model.slug];
      const metadata = catalogModel
        ? metadataForCatalogModel(catalogModel)
        : model.capabilities?.metadata;
      return {
        ...model,
        name: catalogModel?.name ?? model.name,
        // Curated models read as "Smart" / "Claude Opus 5.5" on their own;
        // a vendor prefix ("uno · Smart") would only add noise.
        ...(catalogModel?.provider && catalogModel.group === undefined
          ? { subProvider: catalogModel.provider }
          : {}),
        capabilities: {
          ...model.capabilities,
          ...(metadata ? { metadata } : {}),
        },
      };
    }),
  });

const sortUnoModels = (catalog: UnoCatalog) => {
  // The gateway's own order of `/v1/models` (default route first).
  const gatewayIndex = new Map(Object.keys(catalog).map((key, index) => [key, index]));
  return (snapshot: ServerProviderDraft): ServerProviderDraft => ({
    ...snapshot,
    models: snapshot.models.toSorted((a, b) => {
      // Personal AI — отдельной группой в конце: это «своя машина», а не
      // очередная модель по токенам, и выбирают её осознанно.
      const aPersonal = a.slug.startsWith(`${UNO_PERSONAL_PROVIDER_ID}/`);
      const bPersonal = b.slug.startsWith(`${UNO_PERSONAL_PROVIDER_ID}/`);
      if (aPersonal !== bPersonal) return aPersonal ? 1 : -1;
      if (aPersonal) return a.slug.localeCompare(b.slug);

      const aId = stripUnoPrefix(a.slug);
      const bId = stripUnoPrefix(b.slug);

      // AI hours: Smart, Fast, then premium in the gateway's order.
      const aGroup = catalog[a.slug]?.group;
      const bGroup = catalog[b.slug]?.group;
      if (aGroup !== undefined || bGroup !== undefined) {
        if (aGroup === undefined) return 1;
        if (bGroup === undefined) return -1;
        const rankDiff =
          curatedModelRank(aId, aGroup, gatewayIndex.get(a.slug)) -
          curatedModelRank(bId, bGroup, gatewayIndex.get(b.slug));
        if (rankDiff !== 0) return rankDiff;
        return aId.localeCompare(bId);
      }

      const aPinned = PINNED_RANK.get(aId);
      const bPinned = PINNED_RANK.get(bId);
      if (aPinned !== undefined && bPinned !== undefined) return aPinned - bPinned;
      if (aPinned !== undefined) return -1;
      if (bPinned !== undefined) return 1;

      const aTier = catalog[a.slug]?.tier ?? "cheap";
      const bTier = catalog[b.slug]?.tier ?? "cheap";
      const tierDiff = TIER_RANK[aTier] - TIER_RANK[bTier];
      if (tierDiff !== 0) return tierDiff;

      const aRoute = catalog[a.slug]?.route ?? "default";
      const bRoute = catalog[b.slug]?.route ?? "default";
      if (aRoute !== bRoute) return aRoute === "default" ? -1 : 1;

      return aId.localeCompare(bId);
    }),
  });
};

/**
 * How often the gateway's model list is read again while the app runs. The
 * premium list follows OpenRouter (a new Claude replaces the old one on the
 * gateway without a client release); reading `/v1/models` is one small
 * request, and the costly harness re-probe only runs when the list changed.
 */
export const UNO_CATALOG_REFRESH_INTERVAL = Duration.minutes(10);

/** What of the catalog the picker and the harness config depend on. */
export function unoCatalogSignature(catalog: UnoCatalog): string {
  return JSON.stringify(
    Object.entries(catalog).map(([key, model]) => [
      key,
      model.name,
      model.group ?? null,
      model.underlyingModel ?? null,
      model.description ?? null,
      model.availableRoutes,
    ]),
  );
}

/**
 * Models of `previous` that `next` no longer lists, plus those already
 * retained: kept in the harness config so chats on them keep working.
 */
export function retainDroppedUnoModels(
  previous: UnoCatalog,
  next: UnoCatalog,
  retained: ReadonlyMap<string, UnoCatalogModel>,
): Map<string, UnoCatalogModel> {
  const result = new Map<string, UnoCatalogModel>();
  for (const [key, model] of [...retained.entries(), ...Object.entries(previous)]) {
    if (next[key] === undefined) result.set(key, model);
  }
  return result;
}

export const __unoDriverTest = {
  buildUnoConfigContent,
  filterCuratedUnoModels,
  catalogKey,
  fetchUnoModelsCatalog,
  metadataForCatalogModel,
  metadataForPersonalModel,
  normalizeUnoCatalogEntry,
  personalCatalogBySlug,
  sortUnoModels,
  withCatalogMetadata,
} as const;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    displayName: input.displayName?.trim() || UNO_DEFAULT_DISPLAY_NAME,
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

export const UnoDriver: ProviderDriver<OpenCodeSettings, UnoDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Uno",
    supportsMultipleInstances: false,
  },
  configSchema: OpenCodeSettings,
  defaultConfig: (): OpenCodeSettings => Schema.decodeSync(OpenCodeSettings)({}),
  create: ({
    instanceId,
    displayName,
    accentColor,
    environment,
    networkEnvironment,
    enabled,
    config,
  }) =>
    Effect.gen(function* () {
      const openCodeRuntime = yield* OpenCodeRuntime;
      const serverConfig = yield* ServerConfig;
      const serverSettingsService = yield* ServerSettingsService;
      const eventLoggers = yield* ProviderEventLoggers;
      const serverSettings = yield* serverSettingsService.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      // Только ключ шлюза: ключ аккаунта в процесс харнесса не уходит.
      const gatewayKey = yield* UnoGatewayKey;
      const unoApiKey = yield* gatewayKey.harnessKey();
      const catalogFailures: string[] = [];
      const unoCatalog = yield* Effect.promise(() =>
        fetchUnoModelsCatalogWithRetry(unoApiKey, {
          onAttemptFailed: (attempt, cause) =>
            catalogFailures.push(
              `#${attempt}: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
        }),
      );
      if (catalogFailures.length > 0) {
        const got = Object.keys(unoCatalog).length;
        yield* (got > 0 ? Effect.logInfo : Effect.logWarning)("uno.catalog.fetch", {
          models: got,
          failedAttempts: catalogFailures,
        });
      }
      // Personal AI: список моделей личного GPU. Нет доступа или нет сети —
      // пустой список, харнесс работает как раньше.
      const personalModels = yield* Effect.promise(() =>
        fetchPersonalAiModels(unoApiKey)
          .then((result) => result.models)
          .catch(() => [] as ReadonlyArray<PersonalAiModel>),
      );
      const personalCatalog = personalCatalogBySlug(personalModels);
      const browserBridge = yield* BrowserBridge;
      // One brief for every harness (agentContext/unoWorkBrief.md); the long
      // contracts are served on demand by the uno-work MCP server.
      const instructionsFilePath = writeUnoWorkBriefFile(serverConfig.stateDir);
      const unoAgentEnv = yield* (yield* UnoAgentAccess).environment();
      const baseProcessEnv = browserBridge.applyEnvironment(
        mergeProviderInstanceEnvironment(environment, undefined, networkEnvironment),
      );
      const harness = resolveUnoHarnessBinary({
        configured: config.binaryPath,
        forkPath: UNO_BINARY_PATH,
        upstreamPath: UNO_UPSTREAM_BINARY_PATH,
        exists: existsSync,
      });
      const shellEnvRestorePlugin =
        harness.kind === "upstream"
          ? ensureUnoShellEnvRestorePlugin(serverConfig.stateDir)
          : undefined;
      const harnessConfigContent = (
        catalog: UnoCatalog,
        retainedModels: ReadonlyArray<UnoCatalogModel>,
      ): string => {
        const content = buildUnoConfigContent(
          unoApiKey,
          catalog,
          instructionsFilePath,
          personalModels,
          { streamTimeouts: harness.kind === "upstream", retainedModels },
        );
        return shellEnvRestorePlugin !== undefined
          ? (withOpenCodeSessionEnvPlugin(content, shellEnvRestorePlugin) ?? content)
          : content;
      };
      const processEnv: NodeJS.ProcessEnv = {
        ...unoAgentEnv,
        ...baseProcessEnv,
        ...(harness.kind === "upstream"
          ? unoUpstreamIsolationEnvironment(UNO_UPSTREAM_HOME, baseProcessEnv)
          : {}),
        OPENCODE_CONFIG_CONTENT: harnessConfigContent(unoCatalog, []),
        ...(unoApiKey.length > 0 ? { UNO_API_KEY: unoApiKey } : {}),
      };
      // The gateway's list is read again every UNO_CATALOG_REFRESH_INTERVAL
      // (see below). New chats get the current list (a changed config starts
      // its own shared harness server); running chats keep theirs.
      const catalogState: {
        catalog: UnoCatalog;
        signature: string;
        retained: Map<string, UnoCatalogModel>;
        configContent: string | undefined;
      } = {
        catalog: unoCatalog,
        signature: unoCatalogSignature(unoCatalog),
        retained: new Map(),
        configContent: processEnv.OPENCODE_CONFIG_CONTENT,
      };
      const currentProcessEnv = (): NodeJS.ProcessEnv =>
        catalogState.configContent === processEnv.OPENCODE_CONFIG_CONTENT
          ? processEnv
          : { ...processEnv, OPENCODE_CONFIG_CONTENT: catalogState.configContent };
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      // Blank / schema-fallback / stale `binaryPath` → the bundled binary;
      // see `resolveUnoHarnessBinary`.
      const effectiveBinary = harness.binaryPath;
      const effectiveConfig = {
        ...config,
        binaryPath: effectiveBinary,
        enabled,
      } satisfies OpenCodeSettings;

      const customMcpServers = yield* customMcpServersGetter;
      const sharesOpenCodeServer = currentHarnessBudget().shareOpenCodeServer;
      const adapter = yield* makeOpenCodeAdapter(effectiveConfig, {
        instanceId,
        environment: processEnv,
        bridgeEnvironment: (context) => {
          const bridge = browserBridge.scopedEnvironment(context);
          const env = unoSessionEnvironment({
            bridge,
            configContent: catalogState.configContent,
            appId: gatewayKey.appOfThread(context.threadId),
            // A shared server gets the chat label from its plugin instead.
            threadLabel: sharesOpenCodeServer ? null : context.threadId,
            // Built-in uno-work (per-thread token) + the owner's own servers.
            mcpServers: sessionMcpServers({
              bridgeEnvironment: bridge,
              custom: customMcpServers({ threadId: context.threadId }),
            }),
          });
          // A refreshed catalog: the chat's config differs from the one the
          // adapter was built with even without MCP servers or an app label.
          return env.OPENCODE_CONFIG_CONTENT === undefined &&
            catalogState.configContent !== undefined &&
            catalogState.configContent !== processEnv.OPENCODE_CONFIG_CONTENT
            ? { ...env, OPENCODE_CONFIG_CONTENT: catalogState.configContent }
            : env;
        },
        // uno-code's per-directory `/event` stream is silent (only
        // `server.connected`); session events only reach `/global/event`.
        // Without this the turn finishes on the server and the UI shows
        // "Working…" forever. See OpenCodeAdapterLiveOptions.eventSource.
        eventSource: "global",
        // One uno-code server for all threads (per distinct config): a Bun
        // process is 200–400 MB, a server per chat ran 2 GB boxes out of RAM.
        shareServer: sharesOpenCodeServer,
        sharedMcpToken: browserBridge.sharedMcpToken,
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
      });
      // Titles use "Fast"; a gateway without AI hours does not list it yet.
      const listedSlugs = new Set(Object.keys(unoCatalog));
      const textGeneration = yield* makeOpenCodeTextGeneration(effectiveConfig, processEnv, {
        resolveModelSlug: (slug) =>
          listedSlugs.size === 0
            ? slug
            : resolveUnoDefaultSlug(slug, (candidate) => listedSlugs.has(candidate)),
      });

      const sortByCatalog = sortUnoModels(unoCatalog);

      const checkProvider = (reuse: boolean) =>
        Effect.suspend(() => {
          const catalog = catalogState.catalog;
          return checkOpenCodeProviderStatus(
            effectiveConfig,
            serverConfig.cwd,
            currentProcessEnv(),
            UNO_PRESENTATION,
            { file: knownModelsFile(serverConfig.providerStatusCacheDir, instanceId), reuse },
          ).pipe(
            Effect.map(filterUnoModels),
            Effect.map(filterCuratedUnoModels(catalog)),
            Effect.map(withCatalogMetadata(catalog, personalCatalog)),
            Effect.map(sortUnoModels(catalog)),
            Effect.map(stampIdentity),
          );
        }).pipe(Effect.provideService(OpenCodeRuntime, openCodeRuntime));

      const snapshot = yield* makeManagedServerProvider<OpenCodeSettings>({
        getSettings: Effect.succeed(effectiveConfig),
        streamSettings: Stream.never,
        haveSettingsChanged: () => false,
        initialSnapshot: (settings) =>
          stampIdentity(
            sortByCatalog(
              withCatalogMetadata(
                unoCatalog,
                personalCatalog,
              )(
                filterCuratedUnoModels(unoCatalog)(
                  filterUnoModels(makePendingOpenCodeProvider(settings, UNO_PRESENTATION)),
                ),
              ),
            ),
          ),
        checkProvider: checkProvider(false),
        checkProviderUnasked: checkProvider(true),
        refreshInterval: SNAPSHOT_REFRESH_INTERVAL,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build Uno snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      // New premium models (a newer Claude) reach the picker without a
      // restart: read the list again, and re-probe only when it changed.
      if (unoApiKey.length > 0) {
        const refreshCatalog = Effect.gen(function* () {
          const next = yield* Effect.tryPromise(() => fetchUnoModelsCatalog(unoApiKey)).pipe(
            Effect.orElseSucceed((): UnoCatalog => ({})),
          );
          if (Object.keys(next).length === 0) return;
          const signature = unoCatalogSignature(next);
          if (signature === catalogState.signature) return;
          const retained = retainDroppedUnoModels(
            catalogState.catalog,
            next,
            catalogState.retained,
          );
          catalogState.catalog = next;
          catalogState.signature = signature;
          catalogState.retained = retained;
          catalogState.configContent = harnessConfigContent(next, [...retained.values()]);
          yield* Effect.logInfo("uno.catalog.refreshed", {
            models: Object.keys(next).length,
            retained: retained.size,
          });
          yield* snapshot.refresh;
        });
        yield* Effect.sleep(UNO_CATALOG_REFRESH_INTERVAL).pipe(
          Effect.andThen(refreshCatalog),
          Effect.catchCause((cause) => Effect.logWarning("uno.catalog.refresh-failed", cause)),
          Effect.forever,
          Effect.forkScoped,
        );
      }

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        adapter,
        textGeneration,
      } satisfies ProviderInstance;
    }),
};
