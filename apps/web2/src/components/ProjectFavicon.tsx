import type { EnvironmentId } from "@t3tools/contracts";
import { FolderIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  environmentFetchResponse,
  isEnvironmentHttpError,
  isPrimaryEnvironmentId,
} from "../environments/http/target";
import { getSavedEnvironmentRecord, resolveEnvironmentHttpUrl } from "../environments/runtime";
import { deriveProjectIdentity } from "../projectIdentity";
import { ProjectMonogram } from "./ProjectMonogram";

// `v`: skip cached 404s or old stand-in folders from earlier servers.
const FAVICON_URL_VERSION = "3";
const REMOTE_FAVICON_HIT_TTL_MS = 60 * 60_000;
const REMOTE_FAVICON_MISS_TTL_MS = 5 * 60_000;
const REMOTE_FAVICON_ERROR_TTL_MS = 15_000;

interface RemoteFaviconCacheEntry {
  readonly dataUrl: string | null;
  readonly expiresAt: number;
}

const loadedProjectFaviconKeys = new Set<string>();
const remoteFaviconCache = new Map<string, RemoteFaviconCacheEntry>();
const remoteFaviconInFlight = new Map<string, Promise<string | null>>();

function arrayBufferToDataUrl(buffer: ArrayBuffer, contentType: string | null): string | null {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength === 0) return null;
  const mime = contentType?.split(";")[0]?.trim() || "application/octet-stream";
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function readCachedRemoteFavicon(cacheKey: string, now = Date.now()): string | null | undefined {
  const cached = remoteFaviconCache.get(cacheKey);
  if (!cached) return undefined;
  if (cached.expiresAt <= now) {
    remoteFaviconCache.delete(cacheKey);
    return undefined;
  }
  return cached.dataUrl;
}

/**
 * Fetches a project's favicon from a remote (saved) environment using its
 * bearer session: plain `<img src>` cannot send `Authorization` headers across
 * origins, so remote environments would otherwise answer 401.
 */
export async function loadRemoteProjectFavicon(
  environmentId: EnvironmentId,
  cwd: string,
): Promise<string | null> {
  const cacheKey = `${environmentId}\0${cwd}`;
  const cached = readCachedRemoteFavicon(cacheKey);
  if (cached !== undefined) return cached;

  const existing = remoteFaviconInFlight.get(cacheKey);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const response = await environmentFetchResponse({
        environmentId,
        pathname: "/api/project-favicon",
        searchParams: { cwd, v: FAVICON_URL_VERSION },
      });
      if (response.status === 204) {
        remoteFaviconCache.set(cacheKey, {
          dataUrl: null,
          expiresAt: Date.now() + REMOTE_FAVICON_MISS_TTL_MS,
        });
        return null;
      }
      const dataUrl = arrayBufferToDataUrl(
        await response.arrayBuffer(),
        response.headers.get("content-type"),
      );
      remoteFaviconCache.set(cacheKey, {
        dataUrl,
        expiresAt: Date.now() + (dataUrl ? REMOTE_FAVICON_HIT_TTL_MS : REMOTE_FAVICON_MISS_TTL_MS),
      });
      return dataUrl;
    } catch (cause) {
      const ttl =
        isEnvironmentHttpError(cause) && cause.status === 404
          ? REMOTE_FAVICON_MISS_TTL_MS
          : REMOTE_FAVICON_ERROR_TTL_MS;
      remoteFaviconCache.set(cacheKey, {
        dataUrl: null,
        expiresAt: Date.now() + ttl,
      });
      return null;
    } finally {
      remoteFaviconInFlight.delete(cacheKey);
    }
  })();

  remoteFaviconInFlight.set(cacheKey, promise);
  return promise;
}

export function resetProjectFaviconCacheForTests(): void {
  loadedProjectFaviconKeys.clear();
  remoteFaviconCache.clear();
  remoteFaviconInFlight.clear();
}

/**
 * The project's own icon (favicon / logo found in its folder); until it loads,
 * or when it has none, two letters of `name` in a color of their own (as in
 * upstream T3 Code), or a folder when no name is given.
 */
export function ProjectFavicon(input: {
  environmentId: EnvironmentId;
  cwd: string;
  name?: string | undefined;
  className?: string;
}) {
  const isSavedRemote =
    !isPrimaryEnvironmentId(input.environmentId) &&
    getSavedEnvironmentRecord(input.environmentId) !== null;
  const remoteCacheKey = isSavedRemote ? `${input.environmentId}\0${input.cwd}` : null;
  const cachedRemoteSrc = remoteCacheKey ? readCachedRemoteFavicon(remoteCacheKey) : undefined;

  const directSrc = isSavedRemote
    ? null
    : (() => {
        try {
          return resolveEnvironmentHttpUrl({
            environmentId: input.environmentId,
            pathname: "/api/project-favicon",
            searchParams: { cwd: input.cwd, v: FAVICON_URL_VERSION },
          });
        } catch {
          return null;
        }
      })();

  const [remoteState, setRemoteState] = useState<{
    readonly key: string | null;
    readonly dataUrl: string | null;
  }>(() => ({
    key: remoteCacheKey,
    dataUrl: cachedRemoteSrc ?? null,
  }));

  useEffect(() => {
    if (!remoteCacheKey) return;
    const hit = readCachedRemoteFavicon(remoteCacheKey);
    if (hit !== undefined) {
      setRemoteState({ key: remoteCacheKey, dataUrl: hit });
      return;
    }
    let cancelled = false;
    void loadRemoteProjectFavicon(input.environmentId, input.cwd).then((dataUrl) => {
      if (!cancelled) {
        setRemoteState({ key: remoteCacheKey, dataUrl });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [input.environmentId, input.cwd, remoteCacheKey]);

  const src = isSavedRemote
    ? cachedRemoteSrc !== undefined
      ? cachedRemoteSrc
      : remoteState.key === remoteCacheKey
        ? remoteState.dataUrl
        : null
    : directSrc;
  const loadedKey = remoteCacheKey ?? directSrc;

  const [loadState, setLoadState] = useState<{
    readonly key: string | null;
    readonly status: "loading" | "loaded" | "error";
  }>(() => ({
    key: loadedKey,
    status: loadedKey && loadedProjectFaviconKeys.has(loadedKey) ? "loaded" : "loading",
  }));

  const status: "loading" | "loaded" | "error" =
    src === null || loadedKey === null
      ? "loading"
      : loadState.key === loadedKey
        ? loadState.status
        : loadedProjectFaviconKeys.has(loadedKey)
          ? "loaded"
          : "loading";

  const fallback = (() => {
    if (input.name !== undefined && input.name.trim().length > 0) {
      const identity = deriveProjectIdentity(input.name);
      return (
        <ProjectMonogram
          text={identity.monogram}
          color={identity.color}
          className={`size-3.5 ${input.className ?? ""}`}
        />
      );
    }
    return (
      <FolderIcon
        className={`size-3.5 shrink-0 text-muted-foreground/50 ${input.className ?? ""}`}
      />
    );
  })();

  if (!src || !loadedKey) return fallback;

  return (
    <>
      {status !== "loaded" ? fallback : null}
      <img
        key={loadedKey}
        src={src}
        alt=""
        className={`size-3.5 shrink-0 rounded-sm object-contain ${status === "loaded" ? "" : "hidden"} ${input.className ?? ""}`}
        onLoad={() => {
          loadedProjectFaviconKeys.add(loadedKey);
          setLoadState({ key: loadedKey, status: "loaded" });
        }}
        onError={() => setLoadState({ key: loadedKey, status: "error" })}
      />
    </>
  );
}
