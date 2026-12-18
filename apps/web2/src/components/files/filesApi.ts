/**
 * Talking to the daemon for the Files app: react-query keys, reading a file's
 * bytes (HTTP, Range-capable, falls back to the WS reader), saving atomically
 * (fast PUT /api/files/raw with staged WS fallback), uploading, and targeted
 * cache invalidation.
 *
 * Writes never replace a file in place: the server handles atomic writes on
 * PUT /api/files/raw, and the WS fallback writes to a hidden temp name next to
 * the target before atomic rename(2).
 */
import {
  FILES_RAW_ROUTE_PATH,
  type EnvironmentId,
  type FilesConflictPolicy,
  type FilesEntry,
  type FilesListResult,
} from "@t3tools/contracts";
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { ensureEnvironmentApi, readEnvironmentApi } from "../../environmentApi";
import {
  EnvironmentHttpError,
  environmentFetchResponse,
  isEnvironmentHttpError,
  isPrimaryEnvironmentId,
  resolveEnvironmentHttpTarget,
  type EnvironmentHttpTarget,
} from "../../environments/http/target";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime/catalog";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import {
  PROJECT_UPLOAD_CHUNK_BYTES,
  computerUploadDeps,
  uploadFilesIntoDirectory,
  type ProjectUploadFile,
  type ProjectUploadProgress,
} from "../../projectUpload";
import { basename, dirname, joinPath } from "./fileTypes";

export const FLUSH_DOCUMENT_BUFFERS_EVENT = "uno:flush-document-buffers";
export const FILE_PATH_CHANGED_EVENT = "uno:file-path-changed";

/**
 * Ask mounted editors / document buffers to capture and flush unsaved edits
 * synchronously before switching files, navigating, closing, or downloading.
 */
export function dispatchFlushDocumentBuffers(path?: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(FLUSH_DOCUMENT_BUFFERS_EVENT, {
      detail: { path: path ?? null },
    }),
  );
}

/**
 * Notify open preview tabs and document buffers that a file or folder moved/renamed,
 * so open tabs & unsaved drafts repoint seamlessly without losing state.
 */
export function dispatchFilePathChanged(input: {
  readonly environmentId: EnvironmentId | null;
  readonly oldPath: string;
  readonly newPath: string;
}): void {
  if (
    typeof window === "undefined" ||
    input.environmentId === null ||
    input.oldPath === input.newPath
  )
    return;
  window.dispatchEvent(
    new CustomEvent(FILE_PATH_CHANGED_EVENT, {
      detail: {
        environmentId: input.environmentId,
        oldPath: input.oldPath,
        newPath: input.newPath,
      },
    }),
  );
}

export const filesQueryKeys = {
  all: ["files"] as const,
  list: (environmentId: EnvironmentId | null, path: string | null, showHidden: boolean) =>
    ["files", "list", environmentId, path, showHidden] as const,
  search: (environmentId: EnvironmentId | null, path: string | null, query: string) =>
    ["files", "search", environmentId, path, query] as const,
  stat: (environmentId: EnvironmentId | null, path: string) =>
    ["files", "stat", environmentId, path] as const,
  bytes: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "bytes", environmentId, path, modifiedAt] as const,
  viewBytes: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "view-bytes", environmentId, path, modifiedAt] as const,
  viewText: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "view-text", environmentId, path, modifiedAt] as const,
  workbook: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "workbook", environmentId, path, modifiedAt] as const,
  docx: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "docx", environmentId, path, modifiedAt] as const,
  pptx: (environmentId: EnvironmentId | null, path: string, modifiedAt: string) =>
    ["files", "pptx", environmentId, path, modifiedAt] as const,
  recent: (environmentId: EnvironmentId | null) => ["files", "recent", environmentId] as const,
  shares: (environmentId: EnvironmentId | null, path: string | null) =>
    ["files", "shares", environmentId, path] as const,
  cloudState: (environmentId: EnvironmentId | null) =>
    ["files", "cloud", "state", environmentId] as const,
  cloudList: (environmentId: EnvironmentId | null, bucketId: number, prefix: string) =>
    ["files", "cloud", "list", environmentId, bucketId, prefix] as const,
};

/**
 * Targeted cache invalidation after a file or folder mutation: refreshes only
 * the affected parent directories, file stats/bytes/parsed views, and search
 * results on that environment instead of wiping every folder/computer cache.
 */
export async function invalidateFileMutation(
  queryClient: QueryClient,
  input: {
    readonly environmentId: EnvironmentId | null;
    readonly paths?: ReadonlyArray<string>;
    readonly directories?: ReadonlyArray<string>;
    readonly includeRecent?: boolean;
    readonly includeShares?: boolean;
  },
): Promise<void> {
  const { environmentId } = input;
  if (environmentId === null) return;
  const affectedPaths = new Set(input.paths ?? []);
  const affectedDirs = new Set(input.directories ?? []);
  for (const path of affectedPaths) {
    affectedDirs.add(dirname(path));
  }

  const tasks: Array<Promise<unknown>> = [];

  if (affectedDirs.size > 0) {
    tasks.push(
      queryClient.invalidateQueries({
        queryKey: ["files", "list", environmentId],
        predicate: (query) => {
          const queryPath = query.queryKey[3] as string | null | undefined;
          if (typeof queryPath === "string" && affectedDirs.has(queryPath)) return true;
          const data = query.state.data as FilesListResult | undefined;
          if (data && affectedDirs.has(data.path)) return true;
          // Home-folder queries use `null` as key[3]; invalidate if home wasn't loaded yet.
          if (queryPath === null && !data) return true;
          return false;
        },
      }),
    );
  }

  for (const path of affectedPaths) {
    tasks.push(
      queryClient.invalidateQueries({ queryKey: filesQueryKeys.stat(environmentId, path) }),
    );
    tasks.push(
      queryClient.invalidateQueries({ queryKey: ["files", "bytes", environmentId, path] }),
    );
    tasks.push(
      queryClient.invalidateQueries({ queryKey: ["files", "view-bytes", environmentId, path] }),
    );
    tasks.push(
      queryClient.invalidateQueries({ queryKey: ["files", "view-text", environmentId, path] }),
    );
    tasks.push(
      queryClient.invalidateQueries({ queryKey: ["files", "workbook", environmentId, path] }),
    );
    tasks.push(queryClient.invalidateQueries({ queryKey: ["files", "docx", environmentId, path] }));
    tasks.push(queryClient.invalidateQueries({ queryKey: ["files", "pptx", environmentId, path] }));
    tasks.push(
      queryClient.invalidateQueries({ queryKey: ["files2", "preview", environmentId, path] }),
    );
  }

  if (affectedPaths.size > 0 || affectedDirs.size > 0) {
    tasks.push(queryClient.invalidateQueries({ queryKey: ["files", "search", environmentId] }));
  }

  if (input.includeRecent) {
    tasks.push(queryClient.invalidateQueries({ queryKey: filesQueryKeys.recent(environmentId) }));
  }
  if (input.includeShares) {
    tasks.push(queryClient.invalidateQueries({ queryKey: ["files", "shares", environmentId] }));
  }

  await Promise.all(tasks);
}

export function cloudStateQueryOptions(environmentId: EnvironmentId | null) {
  return queryOptions({
    queryKey: filesQueryKeys.cloudState(environmentId),
    queryFn: () => filesApi(environmentId).cloudState(),
    enabled: environmentId !== null,
    staleTime: 30_000,
    retry: 1,
  });
}

export function cloudListQueryOptions(
  environmentId: EnvironmentId | null,
  bucketId: number,
  prefix: string,
) {
  return queryOptions({
    queryKey: filesQueryKeys.cloudList(environmentId, bucketId, prefix),
    queryFn: () => filesApi(environmentId).cloudList({ bucketId, prefix }),
    enabled: environmentId !== null,
    staleTime: 10_000,
    retry: 1,
  });
}

const FILES_RPC_TIMEOUT_MS = 12_000;
const COMPUTER_OFFLINE_MESSAGE = "Computer is offline or unreachable.";

export function isFilesEnvironmentOffline(environmentId: EnvironmentId | null): boolean {
  if (environmentId === null) return true;
  if (isPrimaryEnvironmentId(environmentId)) return false;
  if (readEnvironmentApi(environmentId) === null) return true;
  const runtime = useSavedEnvironmentRuntimeStore.getState().byId[environmentId];
  return runtime?.connectionState === "disconnected" || runtime?.connectionState === "error";
}

function withFilesRpcTimeout<T>(promise: Promise<T>, timeoutMs = FILES_RPC_TIMEOUT_MS): Promise<T> {
  if (typeof window === "undefined") return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(COMPUTER_OFFLINE_MESSAGE)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function filesApi(environmentId: EnvironmentId | null) {
  if (environmentId === null) throw new Error("The computer isn't connected.");
  return ensureEnvironmentApi(environmentId).files;
}

export function filesListQueryOptions(
  environmentId: EnvironmentId | null,
  path: string | null,
  showHidden: boolean,
) {
  return queryOptions({
    queryKey: filesQueryKeys.list(environmentId, path, showHidden),
    queryFn: () => {
      if (isFilesEnvironmentOffline(environmentId)) {
        return Promise.reject(new Error(COMPUTER_OFFLINE_MESSAGE));
      }
      return withFilesRpcTimeout(
        filesApi(environmentId).list({ ...(path ? { path } : {}), showHidden }),
      );
    },
    enabled: environmentId !== null,
    staleTime: 5_000,
    retry: (failureCount, error) => {
      if (failureCount >= 1) return false;
      const msg = error instanceof Error ? error.message : String(error ?? "");
      return !/offline|unreachable|not connected|connection lost/i.test(msg);
    },
    refetchOnWindowFocus: true,
  });
}

export function filesSearchQueryOptions(
  environmentId: EnvironmentId | null,
  path: string | null,
  query: string,
) {
  return queryOptions({
    queryKey: filesQueryKeys.search(environmentId, path, query),
    queryFn: () => {
      if (isFilesEnvironmentOffline(environmentId)) {
        return Promise.reject(new Error(COMPUTER_OFFLINE_MESSAGE));
      }
      return withFilesRpcTimeout(
        filesApi(environmentId).search({ ...(path ? { path } : {}), query }),
      );
    },
    enabled: environmentId !== null && query.trim().length > 0,
    staleTime: 10_000,
  });
}

export function filesStatQueryOptions(environmentId: EnvironmentId | null, path: string) {
  return queryOptions({
    queryKey: filesQueryKeys.stat(environmentId, path),
    queryFn: () => {
      if (isFilesEnvironmentOffline(environmentId)) {
        return Promise.reject(new Error(COMPUTER_OFFLINE_MESSAGE));
      }
      return withFilesRpcTimeout(filesApi(environmentId).stat({ path }));
    },
    enabled: environmentId !== null,
    staleTime: 2_000,
    retry: (failureCount, error) => {
      if (failureCount >= 1) return false;
      const msg = error instanceof Error ? error.message : String(error ?? "");
      return !/offline|unreachable|not connected|connection lost/i.test(msg);
    },
  });
}

/** Files → Recent: opened here + changed by agents, kept by the computer. */
export function filesRecentQueryOptions(environmentId: EnvironmentId | null) {
  return queryOptions({
    queryKey: filesQueryKeys.recent(environmentId),
    queryFn: () => filesApi(environmentId).recentList({}),
    enabled: environmentId !== null,
    staleTime: 10_000,
    retry: 1,
    refetchOnWindowFocus: true,
  });
}

/** The same file opened again within this window is not recorded again. */
const RECORD_OPEN_WINDOW_MS = 30_000;
const lastRecordedAt = new Map<string, number>();

/**
 * The person opened a file (Files, the right panel, a pin): the computer
 * puts it on top of Files → Recent. Best effort — a failure changes nothing
 * the person sees. The Recent list is not refetched here on purpose: a row
 * clicked in Recent must not jump to the top under the cursor; the list
 * catches up the next time it is shown (staleTime).
 */
export function recordFileOpened(
  environmentId: EnvironmentId | null | undefined,
  path: string,
): void {
  if (!environmentId || !path.startsWith("/")) return;
  const key = `${environmentId}\u0000${path}`;
  const now = Date.now();
  if (now - (lastRecordedAt.get(key) ?? 0) < RECORD_OPEN_WINDOW_MS) return;
  lastRecordedAt.set(key, now);
  const api = readEnvironmentApi(environmentId);
  if (!api) return;
  void api.files.recentRecord({ path }).catch(() => lastRecordedAt.delete(key));
}

export function filesSharesQueryOptions(environmentId: EnvironmentId | null, path: string | null) {
  return queryOptions({
    queryKey: filesQueryKeys.shares(environmentId, path),
    queryFn: () => filesApi(environmentId).listShares(path ? { path } : {}),
    enabled: environmentId !== null,
    staleTime: 5_000,
  });
}

// ── Raw HTTP URLs & Bytes ──────────────────────────────────────────────────

/**
 * Build a properly encoded `/api/files/raw` URL for the primary environment,
 * preserving Russian filenames, spaces, `#`, `?`, `%`, and `+` via URLSearchParams.
 */
export function buildPrimaryRawFileUrl(
  path: string,
  extra?: Readonly<Record<string, string>>,
): string {
  return resolvePrimaryEnvironmentHttpUrl(FILES_RAW_ROUTE_PATH, {
    path,
    ...extra,
  });
}

/** Build a properly encoded `/api/files/raw` URL for any resolved HTTP target. */
export function buildRawFileUrlForTarget(
  target: EnvironmentHttpTarget,
  path: string,
  extra?: Readonly<Record<string, string>>,
): string {
  const params: Record<string, string> = { path, ...extra };
  if (target.kind === "primary") {
    return resolvePrimaryEnvironmentHttpUrl(FILES_RAW_ROUTE_PATH, params);
  }
  const url = new URL(target.httpBaseUrl);
  url.pathname = FILES_RAW_ROUTE_PATH;
  url.search = new URLSearchParams(params).toString();
  url.hash = "";
  return url.toString();
}

/** Largest file the browser reads whole (viewers); bigger ones are download-only. */
export const FILES_VIEW_MAX_BYTES = 200 * 1024 * 1024;
/** The WS reader's hard ceiling, used only when HTTP isn't reachable. */
const WS_READ_MAX_BYTES = 25 * 1024 * 1024;

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

/** Whether an HTTP error should NOT fall back to WS (e.g. genuine 401/403/404 from daemon). */
function isTerminalHttpFileError(error: unknown): boolean {
  return isEnvironmentHttpError(error) && error.status >= 400 && error.status < 500;
}

/** The whole file, as bytes. */
export async function readFileBytes(
  environmentId: EnvironmentId,
  path: string,
): Promise<ArrayBuffer> {
  try {
    const response = await environmentFetchResponse({
      environmentId,
      pathname: FILES_RAW_ROUTE_PATH,
      searchParams: { path },
    });
    return await response.arrayBuffer();
  } catch (httpError) {
    // A clean 401/403/404 from the daemon means the file isn't readable/present:
    // don't make a doomed second WS round-trip that leaks raw ENOENT text.
    if (isTerminalHttpFileError(httpError)) throw httpError;
    // Opened through a proxy that doesn't pass HTTP through: the WS reader
    // still works for anything up to its 25 MB ceiling.
    const api = readEnvironmentApi(environmentId);
    if (!api) throw httpError;
    const result = await api.filesystem.readFile({ path, maxBytes: WS_READ_MAX_BYTES });
    if (result.truncated) {
      throw new Error("This file is too big to open here. Download it instead.", {
        cause: httpError,
      });
    }
    const bytes =
      result.encoding === "base64"
        ? base64ToBytes(result.content)
        : new TextEncoder().encode(result.content);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
}

/**
 * Read only the leading `maxBytes` of a file using HTTP Range (`bytes=0-N`),
 * falling back to `readFileBytes` if the HTTP layer isn't reachable.
 * Returns an empty ArrayBuffer for 0-byte files (including HTTP 416).
 */
export async function readFileBytesRange(
  environmentId: EnvironmentId,
  path: string,
  maxBytes: number,
): Promise<ArrayBuffer> {
  if (maxBytes <= 0) return new ArrayBuffer(0);
  try {
    const target = await resolveEnvironmentHttpTarget(environmentId);
    const requestUrl = buildRawFileUrlForTarget(target, path);
    const headers: Record<string, string> = {
      range: `bytes=0-${maxBytes - 1}`,
    };
    const init: RequestInit =
      target.kind === "primary"
        ? { method: "GET", credentials: "include", headers }
        : {
            method: "GET",
            credentials: "omit",
            headers: { ...headers, authorization: `Bearer ${target.bearerToken}` },
          };
    const response = await fetch(requestUrl, init);
    if (response.status === 416) return new ArrayBuffer(0);
    if (response.ok) {
      const buffer = await response.arrayBuffer();
      return buffer.byteLength > maxBytes ? buffer.slice(0, maxBytes) : buffer;
    }
    const errorText = await response.text().catch(() => "");
    throw new EnvironmentHttpError(
      response.status,
      errorText || `Request failed with status ${response.status}.`,
      environmentId,
    );
  } catch (httpError) {
    if (isTerminalHttpFileError(httpError)) throw httpError;
    const full = await readFileBytes(environmentId, path);
    return full.byteLength > maxBytes ? full.slice(0, maxBytes) : full;
  }
}

export async function readFileText(environmentId: EnvironmentId, path: string): Promise<string> {
  return new TextDecoder("utf-8").decode(await readFileBytes(environmentId, path));
}

/**
 * Save a file in the browser's downloads. On the machine serving this page a
 * plain link streams straight from the daemon; elsewhere the bytes come
 * through the authenticated fetch first.
 */
export async function downloadFile(environmentId: EnvironmentId, path: string): Promise<void> {
  const name = basename(path);
  if (isPrimaryEnvironmentId(environmentId)) {
    const url = buildPrimaryRawFileUrl(path, { download: "1" });
    clickDownload(url, name);
    return;
  }
  const bytes = await readFileBytes(environmentId, path);
  const url = URL.createObjectURL(new Blob([bytes]));
  clickDownload(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function clickDownload(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

// ── Writes ─────────────────────────────────────────────────────────────────

/** Environments whose daemon returned 404/405 for PUT /api/files/raw (older server). */
const putRawUnsupported = new Set<string>();

/** Reset cached PUT capability (for tests). */
export function resetPutRawSupportCache(): void {
  putRawUnsupported.clear();
}

function tempName(name: string, purpose: "saving" | "upload"): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `.${name}.uno-${purpose}-${random}`;
}

/** Write `contents` to a hidden temp file in `directory`; returns its path. */
async function writeStaged(
  environmentId: EnvironmentId,
  directory: string,
  name: string,
  contents: Uint8Array,
): Promise<string> {
  const api = ensureEnvironmentApi(environmentId);
  const staged = tempName(name, "saving");
  if (contents.byteLength === 0) {
    await api.projects.writeFile({
      cwd: directory,
      relativePath: staged,
      contents: "",
      encoding: "base64",
    });
  }
  for (let offset = 0; offset < contents.byteLength; offset += PROJECT_UPLOAD_CHUNK_BYTES) {
    await api.projects.writeFile({
      cwd: directory,
      relativePath: staged,
      contents: bytesToBase64(contents.subarray(offset, offset + PROJECT_UPLOAD_CHUNK_BYTES)),
      encoding: "base64",
      ...(offset === 0 ? {} : { mode: "append" as const }),
    });
  }
  return joinPath(directory, staged);
}

export interface PutFileRawMetadata {
  readonly entry: FilesEntry;
  readonly sha256?: string;
  readonly mtimeMs?: number;
  readonly etag?: string;
}

/**
 * Fast HTTP save path (`PUT /api/files/raw?path=...`). Returns the updated
 * entry & CAS metadata when supported, or `null` when the server doesn't expose
 * PUT yet (404/405 or HTTP unavailable) so the caller falls back to staged WS save.
 */
export async function tryPutFileRawWithMetadata(
  environmentId: EnvironmentId,
  path: string,
  bytes: Uint8Array,
  options?: { readonly expectedSha256?: string | null },
): Promise<PutFileRawMetadata | null> {
  if (putRawUnsupported.has(environmentId)) return null;
  let target: EnvironmentHttpTarget;
  try {
    target = await resolveEnvironmentHttpTarget(environmentId);
  } catch {
    return null;
  }
  const requestUrl = buildRawFileUrlForTarget(target, path);
  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    ...(options?.expectedSha256 ? { "x-expected-sha256": options.expectedSha256 } : {}),
  };
  const init: RequestInit =
    target.kind === "primary"
      ? { method: "PUT", credentials: "include", headers, body }
      : {
          method: "PUT",
          credentials: "omit",
          headers: { ...headers, authorization: `Bearer ${target.bearerToken}` },
          body,
        };
  let response: Response;
  try {
    response = await fetch(requestUrl, init);
  } catch {
    // Network / proxy unavailable — fall back to WS.
    return null;
  }
  if (response.status === 404 || response.status === 405) {
    putRawUnsupported.add(environmentId);
    return null;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = text || `Request failed with status ${response.status}.`;
    let code: string | undefined;
    let conflict:
      | {
          readonly currentSha256?: string;
          readonly currentMtimeMs?: number;
          readonly size?: number;
        }
      | undefined;
    try {
      const parsed = JSON.parse(text) as {
        readonly error?: string;
        readonly code?: string;
        readonly conflict?: {
          readonly currentSha256?: string;
          readonly currentMtimeMs?: number;
          readonly size?: number;
        };
      };
      if (typeof parsed.error === "string" && parsed.error.length > 0) message = parsed.error;
      if (typeof parsed.code === "string" && parsed.code.length > 0) code = parsed.code;
      if (parsed.conflict && typeof parsed.conflict === "object") conflict = parsed.conflict;
    } catch {
      // Plain text error body.
    }
    const err = new EnvironmentHttpError(response.status, message, environmentId);
    if (code || conflict) {
      Object.assign(err, {
        ...(code ? { code } : {}),
        ...(conflict ? { conflict } : {}),
      });
    }
    throw err;
  }
  const parsed = await response.json().catch(() => null);
  if (parsed && typeof parsed === "object") {
    const record = parsed as {
      readonly path?: unknown;
      readonly entry?: unknown;
      readonly sha256?: unknown;
      readonly mtimeMs?: unknown;
      readonly etag?: unknown;
    };
    if (typeof record.path === "string") {
      return { entry: record as unknown as FilesEntry };
    }
    if (
      record.entry &&
      typeof record.entry === "object" &&
      typeof (record.entry as { path?: unknown }).path === "string"
    ) {
      return {
        entry: record.entry as FilesEntry,
        ...(typeof record.sha256 === "string" ? { sha256: record.sha256 } : {}),
        ...(typeof record.mtimeMs === "number" ? { mtimeMs: record.mtimeMs } : {}),
        ...(typeof record.etag === "string" ? { etag: record.etag } : {}),
      };
    }
  }
  return { entry: await filesApi(environmentId).stat({ path }) };
}

async function tryPutFileRaw(
  environmentId: EnvironmentId,
  path: string,
  bytes: Uint8Array,
): Promise<FilesEntry | null> {
  const result = await tryPutFileRawWithMetadata(environmentId, path, bytes);
  return result ? result.entry : null;
}

/**
 * Replace a file's contents atomically: tries fast `PUT /api/files/raw` first
 * (single binary HTTP request, no base64 overhead), falling back cleanly to
 * staged WS `projects.writeFile` + atomic `files.rename` when the daemon does
 * not expose `PUT /api/files/raw`.
 */
export async function saveFile(
  environmentId: EnvironmentId,
  path: string,
  contents: string | Uint8Array | ArrayBuffer,
): Promise<FilesEntry> {
  const bytes =
    typeof contents === "string"
      ? new TextEncoder().encode(contents)
      : contents instanceof Uint8Array
        ? contents
        : new Uint8Array(contents);
  const fastEntry = await tryPutFileRaw(environmentId, path, bytes);
  if (fastEntry !== null) return fastEntry;

  const directory = dirname(path);
  const name = basename(path);
  const staged = await writeStaged(environmentId, directory, name, bytes);
  const api = ensureEnvironmentApi(environmentId);
  try {
    return await api.files.rename({ path: staged, newName: name, onConflict: "replace" });
  } catch (error) {
    await api.files.delete({ paths: [staged] }).catch(() => undefined);
    throw error;
  }
}

/** Create a new file (never overwrites: a taken name gets " (2)"). */
export async function createFile(
  environmentId: EnvironmentId,
  directory: string,
  name: string,
  contents: string | Uint8Array,
): Promise<FilesEntry> {
  const bytes = typeof contents === "string" ? new TextEncoder().encode(contents) : contents;
  const staged = await writeStaged(environmentId, directory, name, bytes);
  const api = ensureEnvironmentApi(environmentId);
  try {
    return await api.files.rename({
      path: staged,
      newName: name,
      onConflict: "keepBoth",
    });
  } catch (error) {
    await api.files.delete({ paths: [staged] }).catch(() => undefined);
    throw error;
  }
}

export interface FilesUploadOptions {
  readonly environmentId: EnvironmentId;
  readonly targetDir: string;
  readonly files: ReadonlyArray<ProjectUploadFile>;
  /** `keepBoth` for new uploads; `replace` for "upload a new version". */
  readonly onConflict: FilesConflictPolicy;
  readonly onProgress?: (progress: ProjectUploadProgress) => void;
  readonly signal?: AbortSignal;
}

/**
 * Upload files (folders keep their structure) into `targetDir`, 3 MB at a
 * time over the daemon connection. Each file appears under its real name
 * only once all of it has arrived.
 */
export async function uploadIntoFolder(options: FilesUploadOptions) {
  const api = ensureEnvironmentApi(options.environmentId);
  const staged = new Map<string, string>();
  const stagedPathFor = (relativePath: string) => {
    const slash = relativePath.lastIndexOf("/");
    const folder = slash === -1 ? "" : relativePath.slice(0, slash + 1);
    const name = relativePath.slice(slash + 1);
    const path = `${folder}${tempName(name, "upload")}`;
    staged.set(relativePath, path);
    return path;
  };
  try {
    return await uploadFilesIntoDirectory(computerUploadDeps(api), {
      targetDir: options.targetDir,
      files: options.files,
      filterIgnored: false,
      stagedPathFor,
      onFileWritten: async ({ relativePath, stagedRelativePath }) => {
        await api.files.rename({
          path: joinPath(options.targetDir, stagedRelativePath),
          newName: basename(relativePath),
          onConflict: options.onConflict,
        });
        staged.delete(relativePath);
      },
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    // Leave nothing half-uploaded behind.
    for (const path of staged.values()) {
      await api.files.delete({ paths: [joinPath(options.targetDir, path)] }).catch(() => undefined);
    }
    throw error;
  }
}
