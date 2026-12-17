/**
 * Тонкая обёртка над ONLYOFFICE DocsAPI из офлайн-пакета движка, который демон
 * раздаёт по `/office-engine/` (см. apps/server/src/officeEngine.ts).
 *
 * Как это работает без Document Server:
 *   - файл отдаём редактору как blob:-URL; пакет движка сам конвертирует его в
 *     свой формат через x2t (WebAssembly) прямо во вкладке;
 *   - при сохранении зовём `downloadAs(ext)`: движок конвертирует обратно и
 *     вызывает внутри своего iframe `AscCommon.DownloadFileFromBytes` — мы его
 *     перехватываем и забираем байты вместо скачивания.
 *
 * Движок всегда грузится с origin самой страницы Work: iframe редактора тогда
 * same-origin, и перехват работает независимо от того, с какой машины файл.
 */
import type { OfficeDocumentType } from "./officeFormats";
import {
  attachDocsShell,
  installDocsShellStyle,
  type DocsEngineWindow,
  type DocsShell,
} from "./officeDocsShell";

/** Root of every engine URL (versioned or not). */
export const OFFICE_ENGINE_BASE = "/office-engine/";

/** Response header with the installed engine version (daemon, officeEngineAssets.ts). */
export const OFFICE_ENGINE_VERSION_HEADER = "x-uno-office-engine-version";
const VERSION_PATTERN = /^[a-f0-9]{12}$/;

export type OfficeAccess = "view" | "comment" | "edit";

/**
 * DocsAPI config for an access level. "comment" is the engine's own
 * comment-only mode: edit mode with editing off and commenting on.
 *
 * Macros and plugins are always off: ONLYOFFICE macros are JavaScript stored
 * inside the document and would run on this page's origin — the same origin
 * as the owner's Work session — so a document edited by someone else could
 * act as the owner.
 */
export function officeAccessConfig(access: OfficeAccess): {
  mode: "view" | "edit";
  permissions: Record<string, boolean>;
} {
  return {
    mode: access === "view" ? "view" : "edit",
    permissions: {
      edit: access === "edit",
      comment: access !== "view",
      review: false,
      download: true,
      print: true,
      copy: true,
      modifyFilter: access === "edit",
      modifyContentControl: access === "edit",
      fillForms: access === "edit",
    },
  };
}
export const OFFICE_ENGINE_API_PATH = "vendor/web-apps/apps/api/documents/api.js";
export const OFFICE_ENGINE_PROBE_PATH = "probe.json";

type DownloadFn = (data: ArrayBuffer | Uint8Array, fileName: string, mime?: string) => void;

interface DocEditorInstance {
  downloadAs: (format?: string) => void;
  destroyEditor: () => void;
}

interface DocsApi {
  DocEditor: new (placeholderId: string, config: Record<string, unknown>) => DocEditorInstance;
}

declare global {
  interface Window {
    DocsAPI?: DocsApi;
  }
}

let apiPromise: Promise<DocsApi> | null = null;
let engineVersion: string | null = null;
let probePromise: Promise<OfficeEngineProbe> | null = null;

const PROBE_CACHE_STORAGE_KEY = "uno:office-engine-probe:v1";
const PROBE_CACHE_TTL_MS = 10 * 60 * 1000;

interface CachedProbe {
  readonly installed: boolean;
  readonly version: string | null;
  readonly checkedAt: number;
}

function readCachedProbe(): OfficeEngineProbe | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage?.getItem(PROBE_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedProbe> | null;
    if (
      !parsed ||
      typeof parsed.installed !== "boolean" ||
      typeof parsed.checkedAt !== "number" ||
      Date.now() - parsed.checkedAt > PROBE_CACHE_TTL_MS
    ) {
      return null;
    }
    const version =
      typeof parsed.version === "string" && VERSION_PATTERN.test(parsed.version)
        ? parsed.version
        : null;
    return { installed: parsed.installed, version };
  } catch {
    return null;
  }
}

function writeCachedProbe(probe: OfficeEngineProbe): void {
  if (typeof window === "undefined") return;
  try {
    const payload: CachedProbe = {
      installed: probe.installed,
      version: probe.version,
      checkedAt: Date.now(),
    };
    window.sessionStorage?.setItem(PROBE_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors (private browsing / disabled storage).
  }
}

/** Clear cached engine probe (e.g. immediately after Office installation finishes). */
export function clearOfficeEngineProbeCache(): void {
  probePromise = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.removeItem(PROBE_CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Where the engine is served from: `/office-engine/v/<version>/` once the
 * daemon told us the installed version (those URLs are cached for a year and
 * by the engine's service worker), otherwise the old unversioned path.
 */
export function officeEngineBase(version: string | null = engineVersion): string {
  return version ? `${OFFICE_ENGINE_BASE}v/${version}/` : OFFICE_ENGINE_BASE;
}

export function officeEngineApiUrl(version: string | null = engineVersion): string {
  return `${officeEngineBase(version)}${OFFICE_ENGINE_API_PATH}`;
}

export function officeEngineProbeUrl(): string {
  return `${OFFICE_ENGINE_BASE}${OFFICE_ENGINE_PROBE_PATH}`;
}

export interface OfficeEngineProbe {
  readonly installed: boolean;
  /** Null from an older daemon (no versioned URLs, no compression). */
  readonly version: string | null;
}

/**
 * Is the engine installed on this machine (the daemon serves api.js), and
 * which version. Remembers the version for every engine URL built after it
 * and caches the default probe in `sessionStorage` across navigations.
 */
export async function probeOfficeEngine(
  fetchImpl: typeof fetch = fetch,
): Promise<OfficeEngineProbe> {
  const useCache = fetchImpl === fetch;
  if (useCache) {
    const cached = readCachedProbe();
    if (cached) {
      if (cached.installed) engineVersion = cached.version;
      return cached;
    }
  }
  try {
    // Prefer the lightweight HTTP 200 JSON probe so missing optional Office
    // Engine packages never trigger noisy 404 console errors on every file view.
    const probeResponse = await fetchImpl(officeEngineProbeUrl(), {
      method: "GET",
      cache: "no-store",
    });
    const probeType = probeResponse.headers.get("content-type") ?? "";
    if (probeResponse.ok && probeType.includes("application/json")) {
      const payload = (await probeResponse.json().catch(() => null)) as {
        readonly installed?: unknown;
        readonly version?: unknown;
      } | null;
      if (payload && typeof payload.installed === "boolean") {
        const version =
          payload.installed &&
          typeof payload.version === "string" &&
          VERSION_PATTERN.test(payload.version)
            ? payload.version
            : null;
        if (payload.installed) engineVersion = version;
        const result: OfficeEngineProbe = { installed: payload.installed, version };
        if (useCache) writeCachedProbe(result);
        return result;
      }
    }
    // SPA fallback (desktop t3:// protocol, dev server without daemon) returns 200 text/html.
    if (probeResponse.ok && probeType.includes("text/html")) {
      const result: OfficeEngineProbe = { installed: false, version: null };
      if (useCache) writeCachedProbe(result);
      return result;
    }
    // Older daemon that does not serve `probe.json` yet: fall back to HEAD on api.js once.
    if (probeResponse.status === 404) {
      const response = await fetchImpl(officeEngineApiUrl(null), {
        method: "HEAD",
        cache: "no-store",
      });
      const type = response.headers.get("content-type") ?? "";
      const installed = response.ok && type.includes("javascript");
      const header = response.headers.get(OFFICE_ENGINE_VERSION_HEADER);
      const version = installed && header && VERSION_PATTERN.test(header) ? header : null;
      if (installed) engineVersion = version;
      const result: OfficeEngineProbe = { installed, version };
      if (useCache) writeCachedProbe(result);
      return result;
    }
    const result: OfficeEngineProbe = { installed: false, version: null };
    if (useCache) writeCachedProbe(result);
    return result;
  } catch {
    return { installed: false, version: null };
  }
}

/** Установлен ли пакет движка на этой машине (демон отдаёт api.js). */
export async function isOfficeEngineInstalled(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  return (await probeOfficeEngine(fetchImpl)).installed;
}

/** The version known on this page, probing the daemon once if needed. */
function ensureEngineVersion(): Promise<OfficeEngineProbe> {
  if (engineVersion) return Promise.resolve({ installed: true, version: engineVersion });
  probePromise ??= probeOfficeEngine().finally(() => {
    probePromise = null;
  });
  return probePromise;
}

/**
 * Loads the engine's api.js. Safe to call early (e.g. while the document is
 * still being read) — the editor then starts without waiting for it.
 */
export function loadDocsApi(): Promise<DocsApi> {
  if (window.DocsAPI) return Promise.resolve(window.DocsAPI);
  if (apiPromise) return apiPromise;
  apiPromise = ensureEngineVersion().then(
    () =>
      new Promise<DocsApi>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = officeEngineApiUrl();
        script.async = true;
        script.addEventListener("load", () => {
          if (window.DocsAPI) resolve(window.DocsAPI);
          else reject(new Error("The office editor loaded but did not start (no DocsAPI)"));
        });
        script.addEventListener("error", () => {
          apiPromise = null;
          script.remove();
          reject(new Error("Couldn't load the office editor"));
        });
        document.head.appendChild(script);
      }),
  );
  return apiPromise;
}

export interface OfficeEditorOptions {
  container: HTMLElement;
  bytes: Uint8Array;
  fileName: string;
  /** Расширение исходного файла (для открытия). */
  fileType: string;
  documentType: OfficeDocumentType;
  lang?: string;
  userName?: string;
  /** Stable per person, so comments keep their author. */
  userId?: string;
  readOnly?: boolean;
  /**
   * What the person may do, like Google Docs' Viewer/Commenter/Editor.
   * Defaults to "edit" (or "view" when `readOnly`).
   */
  access?: OfficeAccess;
  onReady?: () => void;
  /** The document itself is open and drawn (after `onReady`). */
  onDocumentReady?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onError?: (message: string) => void;
  /** Пользователь нажал Ctrl/Cmd+S или «Сохранить» внутри редактора. */
  onSaveRequest?: () => void;
  /**
   * Our own toolbar instead of the engine's ribbon (Word only, see
   * officeDocsShell.ts). `onShell` gets it once the document is open.
   */
  docsShell?: boolean;
  onShell?: (shell: DocsShell) => void;
}

export interface OfficeEditorHandle {
  /** Конвертирует текущий документ в `format` и возвращает байты файла. */
  exportBytes: (format: string) => Promise<Uint8Array>;
  /**
   * Tell the engine the document is saved, so the next edit fires
   * `onDirtyChange(true)` again (offline, the engine never clears it itself).
   */
  markSaved: () => void;
  /**
   * "Download as…": converts through the same export queue as saving (so a
   * PDF can never be taken for the bytes of an autosave) and hands the file
   * to the browser.
   */
  downloadAs: (format: string, fileName: string) => Promise<void>;
  destroy: () => void;
}

const EXPORT_TIMEOUT_MS = 120_000;
let editorSeq = 0;

export async function createOfficeEditor(
  options: OfficeEditorOptions,
): Promise<OfficeEditorHandle> {
  const api = await loadDocsApi();
  const mountId = `uno-office-editor-${++editorSeq}`;
  const mount = document.createElement("div");
  mount.id = mountId;
  mount.style.width = "100%";
  mount.style.height = "100%";
  options.container.replaceChildren(mount);

  const blobUrl = URL.createObjectURL(new Blob([options.bytes as BlobPart]));
  let pendingExport: {
    resolve: (bytes: Uint8Array) => void;
    reject: (error: Error) => void;
  } | null = null;
  let hookedWindow: Window | null = null;
  let exportChain: Promise<unknown> = Promise.resolve();
  let destroyed = false;
  let shell: DocsShell | null = null;

  const frameWindow = ():
    | (Window & { AscCommon?: { DownloadFileFromBytes?: DownloadFn } })
    | null => {
    const frame = options.container.querySelector("iframe");
    try {
      return (
        (frame?.contentWindow as Window & { AscCommon?: { DownloadFileFromBytes?: DownloadFn } }) ??
        null
      );
    } catch {
      return null;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      options.onSaveRequest?.();
    }
  };

  /** Вешает перехват внутри iframe редактора; идемпотентно. */
  const hookFrame = (): boolean => {
    const win = frameWindow();
    const common = win?.AscCommon;
    if (!win || !common || typeof common.DownloadFileFromBytes !== "function") return false;
    if (hookedWindow === win) return true;
    const original = common.DownloadFileFromBytes;
    common.DownloadFileFromBytes = function (data, fileName, mime) {
      if (pendingExport) {
        const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0));
        const done = pendingExport;
        pendingExport = null;
        done.resolve(bytes);
        return;
      }
      // Обычное «Скачать как…» из меню редактора — пусть скачивается.
      original.call(common, data, fileName, mime);
    };
    win.addEventListener("keydown", onKeyDown, true);
    hookedWindow = win;
    return true;
  };

  /** Hide the ribbon as soon as the iframe has a document, before it paints. */
  const styleFrame = (): boolean => {
    if (!options.docsShell) return true;
    try {
      const doc = frameWindow()?.document;
      // The iframe starts on about:blank; style the editor's own document.
      if (!doc || !doc.location.href.includes(OFFICE_ENGINE_BASE)) return false;
      return installDocsShellStyle(doc);
    } catch {
      return false;
    }
  };
  const attachShell = () => {
    if (!options.docsShell || shell || destroyed) return;
    const win = frameWindow();
    if (!win) return;
    shell = attachDocsShell(win as unknown as DocsEngineWindow);
    if (shell) options.onShell?.(shell);
  };

  let styled = false;
  const hookTimer = window.setInterval(() => {
    if (!styled) styled = styleFrame();
    if ((hookFrame() && styled) || destroyed) window.clearInterval(hookTimer);
  }, 50);
  window.addEventListener("keydown", onKeyDown, true);

  const access: OfficeAccess = options.access ?? (options.readOnly ? "view" : "edit");
  const accessConfig = officeAccessConfig(access);
  const editor = new api.DocEditor(mountId, {
    documentType: options.documentType,
    width: "100%",
    height: "100%",
    type: "desktop",
    document: {
      url: blobUrl,
      title: options.fileName,
      fileType: options.fileType,
      key: `uno-${Date.now()}-${editorSeq}`,
      permissions: accessConfig.permissions,
    },
    editorConfig: {
      mode: accessConfig.mode,
      lang: options.lang ?? "en",
      user: { id: options.userId ?? "uno-user", name: options.userName ?? "Uno" },
      customization: {
        // Автосохранение в офлайн-движке — это скачивание; сохраняем сами.
        autosave: false,
        forcesave: false,
        compactHeader: true,
        hideRightMenu: false,
        uiTheme: "theme-light",
        features: { featuresTips: false },
        macros: false,
        macrosMode: "disable",
        plugins: false,
      },
    },
    events: {
      onAppReady: () => options.onReady?.(),
      onDocumentReady: () => {
        hookFrame();
        attachShell();
        options.onDocumentReady?.();
      },
      onDocumentStateChange: (event: { data?: boolean }) =>
        options.onDirtyChange?.(Boolean(event?.data)),
      onError: (event: { data?: { errorDescription?: string } }) =>
        options.onError?.(event?.data?.errorDescription ?? "The office editor hit an error"),
      onRequestSaveAs: () => options.onSaveRequest?.(),
    },
  });

  const runExport = (format: string) =>
    new Promise<Uint8Array>((resolve, reject) => {
      if (destroyed) {
        reject(new Error("The editor is closed"));
        return;
      }
      if (!hookFrame()) {
        reject(new Error("The editor isn't ready yet"));
        return;
      }
      const timer = window.setTimeout(() => {
        pendingExport = null;
        reject(new Error("The editor didn't return the file within 2 minutes"));
      }, EXPORT_TIMEOUT_MS);
      pendingExport = {
        resolve: (bytes) => {
          window.clearTimeout(timer);
          resolve(bytes);
        },
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      };
      try {
        editor.downloadAs(format);
      } catch (error) {
        window.clearTimeout(timer);
        pendingExport = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  const exportBytes = (format: string) => {
    const result = exportChain.then(
      () => runExport(format),
      () => runExport(format),
    );
    exportChain = result.catch(() => undefined);
    return result;
  };

  return {
    markSaved() {
      const win = frameWindow() as
        | (Window & {
            editor?: { SetDocumentModified?: (value: boolean) => void };
            Asc?: { editor?: { SetDocumentModified?: (value: boolean) => void } };
          })
        | null;
      try {
        (win?.editor ?? win?.Asc?.editor)?.SetDocumentModified?.(false);
      } catch {
        /* older engine: autosave just waits for the next explicit save */
      }
    },
    async downloadAs(format, fileName) {
      const bytes = await exportBytes(format);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    },
    exportBytes,
    destroy() {
      destroyed = true;
      window.clearInterval(hookTimer);
      shell?.detach();
      shell = null;
      window.removeEventListener("keydown", onKeyDown, true);
      hookedWindow?.removeEventListener("keydown", onKeyDown, true);
      pendingExport?.reject(new Error("The editor is closed"));
      pendingExport = null;
      try {
        editor.destroyEditor();
      } catch {
        /* движок уже снят */
      }
      URL.revokeObjectURL(blobUrl);
      options.container.replaceChildren();
    },
  };
}
