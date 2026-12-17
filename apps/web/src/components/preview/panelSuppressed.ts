/**
 * Screens without the right panel: Settings everywhere; in Work 2.0 also Home
 * (15.12: a file's context stays in the conversation it was opened from) and
 * the full-screen Files. Something opened "in the panel" there would land in
 * a panel nobody sees, so openers pick the screen's own way instead.
 *
 * @module components/preview/panelSuppressed
 */
export function isPanelSuppressedAt(pathname: string, unoWorkV2: boolean): boolean {
  if (pathname.startsWith("/settings")) return true;
  if (!unoWorkV2) return false;
  return (
    pathname === "/" ||
    pathname === "/computer" ||
    pathname === "/files" ||
    pathname.startsWith("/files/")
  );
}
