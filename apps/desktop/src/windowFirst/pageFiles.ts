/**
 * The interface's own files, answered by the shell while the server is away.
 * Same rules as the server's static route (`apps/server/src/http.ts`): a page
 * address gets index.html, a missing build file gets a plain 404, nothing
 * outside the bundle is ever read.
 */
import * as FS from "node:fs/promises";
import * as Path from "node:path";

import {
  isHashedStaticAsset,
  isMissingStaticAssetPath,
  isServerPath,
  STATIC_IMMUTABLE_CACHE,
  STATIC_REVALIDATE_CACHE,
} from "@t3tools/shared/appFiles";

export interface PageRequest {
  readonly method: string;
  /** Path and query as sent, e.g. `/settings?x=1`. */
  readonly target: string;
  /** What the browser wants it for (`sec-fetch-dest`), when it says. */
  readonly destination: string | undefined;
}

export interface PageAnswer {
  readonly status: 200 | 404;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const NOT_FOUND: PageAnswer = {
  status: 404,
  headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  body: Buffer.from("Not Found"),
};

async function readFileWithin(root: string, relative: string): Promise<Buffer | null> {
  const file = Path.resolve(root, relative);
  if (!file.startsWith(root + Path.sep)) return null;
  try {
    // A link inside the bundle must not lead out of it.
    const [realRoot, realFile] = await Promise.all([FS.realpath(root), FS.realpath(file)]);
    if (!realFile.startsWith(realRoot + Path.sep)) return null;
    return await FS.readFile(realFile);
  } catch {
    return null;
  }
}

/** The answer for a page or a file of the app; null when only the server can answer. */
export async function answerPageRequest(
  bundleDir: string,
  request: PageRequest,
): Promise<PageAnswer | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.target, "http://app.invalid").pathname);
  } catch {
    return null;
  }
  if (pathname.includes("\0") || isServerPath(pathname)) return null;

  const root = Path.resolve(bundleDir);
  const extension = Path.extname(pathname).toLowerCase();
  if (extension) {
    const body = await readFileWithin(root, pathname.replace(/^\/+/, ""));
    if (body) {
      return {
        status: 200,
        headers: {
          "Content-Type": TYPES[extension] ?? "application/octet-stream",
          "Cache-Control": isHashedStaticAsset(pathname)
            ? STATIC_IMMUTABLE_CACHE
            : STATIC_REVALIDATE_CACHE,
        },
        body,
      };
    }
    if (isMissingStaticAssetPath(pathname)) return NOT_FOUND;
  }
  // The app's page is for the window itself, never for a frame inside it.
  if (request.destination !== undefined && request.destination !== "document") return null;
  const index = await readFileWithin(root, "index.html");
  if (!index) return null;
  return {
    status: 200,
    headers: { "Content-Type": TYPES[".html"]!, "Cache-Control": STATIC_REVALIDATE_CACHE },
    body: index,
  };
}
