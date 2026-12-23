/**
 * How the interface's own files are answered. Two programs answer them and must
 * agree: the server (`apps/server/src/http.ts`), and the desktop shell while the
 * server is not up (`apps/desktop/src/windowFirst`).
 */
export const STATIC_IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
export const STATIC_REVALIDATE_CACHE = "no-cache";

/** Vite's hashed build output: safe to cache forever. */
export function isHashedStaticAsset(pathname: string): boolean {
  return /^\/assets2?\/[^/]+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/.test(pathname);
}

/**
 * Build output lives under `/assets/` or `/assets2/` only; no app route starts there. A file
 * that is not on disk is a stale chunk of an older bundle — answer 404, never
 * the SPA shell (HTML parsed as a module breaks the page, 0.0.117).
 */
export function isMissingStaticAssetPath(pathname: string): boolean {
  return pathname.startsWith("/assets/") || pathname.startsWith("/assets2/");
}

const SERVER_PATH_ROOTS = [
  "/api",
  "/attachments",
  "/office-engine",
  "/oauth",
  "/ws",
  "/.well-known",
  "/__uno",
];

/** Only the server can answer these; everything else is a page of the app or its file. */
export function isServerPath(pathname: string): boolean {
  return SERVER_PATH_ROOTS.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}
