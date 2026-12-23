/**
 * Authenticated cached loader for bot-generated artifact images (`/v1/artifacts/...`,
 * `/_bots/v1/artifacts/...`, or `${baseUrl}/v1/artifacts/...`).
 *
 * Browser `<img>` elements cannot send custom headers like `X-Uno-Account: 1`
 * (required by the `/_bots` proxy CSRF guard) or `Authorization: Bearer` (direct
 * Spark mode). This module detects bot artifact URLs, fetches them with the same
 * authenticated headers as `fluidBotsClient`, and caches the resulting Blob object
 * URLs in memory so inline images and the zoom lightbox share one fetch.
 *
 * @module uno2/botArtifactImage
 */
import { useEffect, useState } from "react";

import { accountRequest } from "../account/unoAccount";
import {
  buildFluidBotsAuthHeaders,
  DESKTOP_ACCOUNT_BOTS_BASE_URL,
  FLUID_BOTS_PROXY_PATH,
  getSharedFluidBotsClient,
  isDesktopAccountBotsBaseUrl,
  isProxyBotsBaseUrl,
} from "./fluidBotsClient";

const MAX_CACHED_OBJECT_URLS = 200;
const objectUrlCache = new Map<string, string>();
const inFlightFetches = new Map<string, Promise<string>>();

/**
 * Returns the authenticated fetch URL if `rawSrc` points at a bot artifact
 * endpoint, or `null` for ordinary public / data URLs that `<img>` loads directly.
 */
export function resolveBotArtifactFetchUrl(rawSrc: string, baseUrl: string | null): string | null {
  const src = rawSrc.trim();
  if (!src) return null;
  if (src.startsWith(`${FLUID_BOTS_PROXY_PATH}/v1/artifacts/`)) {
    return src;
  }
  if (src.startsWith("/v1/artifacts/")) {
    return baseUrl ? `${baseUrl}${src}` : null;
  }
  if (baseUrl && !isProxyBotsBaseUrl(baseUrl) && src.startsWith(`${baseUrl}/v1/artifacts/`)) {
    return src;
  }
  try {
    const parsed = new URL(src);
    if (parsed.pathname.startsWith(`${FLUID_BOTS_PROXY_PATH}/v1/artifacts/`)) {
      return `${parsed.pathname}${parsed.search}`;
    }
    if (parsed.pathname.startsWith("/v1/artifacts/") && baseUrl) {
      return `${baseUrl}${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // relative or invalid URL: not a bot artifact
  }
  return null;
}

/** True when `rawSrc` looks like a relative or proxied bot artifact image path. */
export function isBotArtifactImagePath(rawSrc: string | undefined): boolean {
  if (!rawSrc) return false;
  const trimmed = rawSrc.trim();
  return (
    trimmed.startsWith("/v1/artifacts/") ||
    trimmed.startsWith(`${FLUID_BOTS_PROXY_PATH}/v1/artifacts/`)
  );
}

function cacheKeyFor(fetchUrl: string, viaProxy: boolean, authMaterial: string | null): string {
  return `${viaProxy ? "proxy" : "direct"}:${authMaterial ?? ""}:${fetchUrl}`;
}

function setCachedObjectUrl(key: string, objectUrl: string): void {
  if (objectUrlCache.has(key)) {
    objectUrlCache.delete(key);
  } else if (objectUrlCache.size >= MAX_CACHED_OBJECT_URLS) {
    const oldest = objectUrlCache.entries().next().value;
    if (oldest) {
      objectUrlCache.delete(oldest[0]);
      try {
        URL.revokeObjectURL(oldest[1]);
      } catch {
        // ignore in non-browser environments
      }
    }
  }
  objectUrlCache.set(key, objectUrl);
}

/** Synchronous cache lookup (lets already-loaded images render with zero flicker). */
export function getCachedBotArtifactImageUrl(
  rawSrc: string,
  options?: {
    readonly baseUrl?: string | null | undefined;
    readonly apiKey?: string | null | undefined;
    readonly authToken?: string | null | undefined;
  },
): string | null {
  const client = getSharedFluidBotsClient();
  const baseUrl = options?.baseUrl !== undefined ? options.baseUrl : client.getBaseUrl();
  const fetchUrl = resolveBotArtifactFetchUrl(rawSrc, baseUrl);
  if (!fetchUrl) return null;
  const viaProxy = isProxyBotsBaseUrl(baseUrl) || fetchUrl.startsWith(`${FLUID_BOTS_PROXY_PATH}/`);
  const apiKey = viaProxy
    ? null
    : options?.apiKey !== undefined
      ? options.apiKey
      : client.getApiKey();
  const authMaterial = viaProxy ? null : (options?.authToken ?? apiKey ?? null);
  return objectUrlCache.get(cacheKeyFor(fetchUrl, viaProxy, authMaterial)) ?? null;
}

export interface FetchBotArtifactImageOptions {
  readonly baseUrl?: string | null | undefined;
  readonly apiKey?: string | null | undefined;
  readonly authToken?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

/**
 * Fetches a bot artifact image with the same auth headers as `fluidBotsClient`
 * (`X-Uno-Account: 1` behind `/_bots`, `Authorization: Bearer` + `X-Bot-Api-Key`
 * in direct mode, `credentials: "include"`), and caches the resulting Blob URL.
 */
export async function fetchBotArtifactImageUrl(
  rawSrc: string,
  options: FetchBotArtifactImageOptions = {},
): Promise<string> {
  const client = getSharedFluidBotsClient();
  const baseUrl = options.baseUrl !== undefined ? options.baseUrl : client.getBaseUrl();
  const fetchUrl = resolveBotArtifactFetchUrl(rawSrc, baseUrl);
  if (!fetchUrl) return rawSrc;

  const viaProxy = isProxyBotsBaseUrl(baseUrl) || fetchUrl.startsWith(`${FLUID_BOTS_PROXY_PATH}/`);
  const apiKey = viaProxy
    ? null
    : options.apiKey !== undefined
      ? options.apiKey
      : client.getApiKey();
  const authToken = viaProxy ? null : (options.authToken ?? apiKey ?? null);
  const key = cacheKeyFor(fetchUrl, viaProxy, authToken);

  const cached = objectUrlCache.get(key);
  if (cached) return cached;

  const existing = inFlightFetches.get(key);
  if (existing) return existing;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers = buildFluidBotsAuthHeaders({
    viaProxy,
    apiKey,
    authToken,
  });

  const promise = (async () => {
    if (
      isDesktopAccountBotsBaseUrl(baseUrl) &&
      fetchUrl.startsWith(`${DESKTOP_ACCOUNT_BOTS_BASE_URL}/`)
    ) {
      const payload = (await accountRequest("GET", fetchUrl)) as {
        readonly dataUrl?: unknown;
      } | null;
      if (
        typeof payload?.dataUrl !== "string" ||
        !/^data:(?:image|video)\//.test(payload.dataUrl)
      ) {
        throw new Error("Unexpected bot artifact image response");
      }
      setCachedObjectUrl(key, payload.dataUrl);
      return payload.dataUrl;
    }
    const response = await fetchImpl(fetchUrl, {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    setCachedObjectUrl(key, objectUrl);
    return objectUrl;
  })().finally(() => {
    inFlightFetches.delete(key);
  });

  inFlightFetches.set(key, promise);
  return promise;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const head = dataUrl.slice(5, comma);
  const body = dataUrl.slice(comma + 1);
  const bytes = head.endsWith(";base64")
    ? Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(body));
  return new Blob([bytes], { type: head.replace(/;base64$/, "") });
}

/** A stored file of a bot (a table, a note, a PDF), read with the bot service's access. */
export async function loadBotArtifactFile(rawSrc: string): Promise<Blob> {
  const client = getSharedFluidBotsClient();
  const baseUrl = client.getBaseUrl();
  const fetchUrl = resolveBotArtifactFetchUrl(rawSrc, baseUrl);
  if (!fetchUrl) throw new Error("Unknown file");
  if (isDesktopAccountBotsBaseUrl(baseUrl)) {
    const payload = (await accountRequest("GET", fetchUrl)) as {
      readonly dataUrl?: unknown;
    } | null;
    if (typeof payload?.dataUrl !== "string" || !payload.dataUrl.startsWith("data:")) {
      throw new Error("Unexpected bot file response");
    }
    return dataUrlToBlob(payload.dataUrl);
  }
  const viaProxy = isProxyBotsBaseUrl(baseUrl) || fetchUrl.startsWith(`${FLUID_BOTS_PROXY_PATH}/`);
  const apiKey = viaProxy ? null : client.getApiKey();
  const response = await fetch(fetchUrl, {
    headers: buildFluidBotsAuthHeaders({ viaProxy, apiKey, authToken: apiKey }),
    credentials: viaProxy ? "include" : "omit",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/** Saves a stored file of a bot to the person's computer. */
export async function saveBotArtifactFile(rawSrc: string, fileName: string): Promise<void> {
  const href = URL.createObjectURL(await loadBotArtifactFile(rawSrc));
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/** Clears cached blob object URLs (for tests). */
export function clearBotArtifactImageCache(): void {
  for (const url of objectUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore in non-browser environments
    }
  }
  objectUrlCache.clear();
  inFlightFetches.clear();
}

/**
 * Resolves an image `src` for display: public URLs pass through immediately,
 * bot artifact URLs are fetched with authenticated headers and cached.
 */
export function useBotArtifactImageSrc(rawSrc: string | undefined): {
  readonly src: string | null;
  readonly loading: boolean;
  readonly error: boolean;
} {
  const client = getSharedFluidBotsClient();
  const baseUrl = client.getBaseUrl();
  const fetchUrl = rawSrc ? resolveBotArtifactFetchUrl(rawSrc, baseUrl) : null;
  const initialCached = rawSrc && fetchUrl ? getCachedBotArtifactImageUrl(rawSrc) : null;

  const [resolved, setResolved] = useState<{
    readonly forSrc: string;
    readonly url: string | null;
    readonly error: boolean;
  } | null>(() =>
    rawSrc && initialCached ? { forSrc: rawSrc, url: initialCached, error: false } : null,
  );

  useEffect(() => {
    if (!rawSrc || !fetchUrl) return;
    const hit = getCachedBotArtifactImageUrl(rawSrc);
    if (hit) {
      setResolved({ forSrc: rawSrc, url: hit, error: false });
      return;
    }
    let cancelled = false;
    void fetchBotArtifactImageUrl(rawSrc).then(
      (url) => {
        if (!cancelled) setResolved({ forSrc: rawSrc, url, error: false });
      },
      () => {
        if (!cancelled) setResolved({ forSrc: rawSrc, url: null, error: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rawSrc, fetchUrl]);

  if (!rawSrc) return { src: null, loading: false, error: false };
  if (!fetchUrl) return { src: rawSrc, loading: false, error: false };
  if (initialCached) return { src: initialCached, loading: false, error: false };
  if (resolved && resolved.forSrc === rawSrc) {
    return { src: resolved.url, loading: false, error: resolved.error };
  }
  return { src: null, loading: true, error: false };
}
