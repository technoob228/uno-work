/**
 * `navigator.serviceWorker`, only where a page may have one. In a sandboxed
 * frame without `allow-same-origin` (Home's widgets of Work's own pages) the
 * origin is opaque and merely reading the property throws "Failed to read the
 * 'serviceWorker' property from 'Navigator'… sandboxed" — so look before
 * touching, and never let the read throw.
 *
 * @module lib/serviceWorkerAccess
 */
export function serviceWorkerContainer(
  win: (Window & typeof globalThis) | undefined = typeof window === "undefined"
    ? undefined
    : window,
): ServiceWorkerContainer | null {
  if (!win || !win.isSecureContext) return null;
  // An opaque origin ("null"): a sandboxed frame; service workers can't exist there.
  if (win.origin === "null") return null;
  try {
    return "serviceWorker" in win.navigator ? win.navigator.serviceWorker : null;
  } catch {
    return null;
  }
}
