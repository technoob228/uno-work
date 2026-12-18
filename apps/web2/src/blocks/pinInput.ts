/**
 * "Link or path" in the quick-pin popover: what the person typed → a pin.
 *
 * - `https://…` / `http://…` (or a bare `example.com`) → a site;
 * - `/…` or `~/…` ending in `/`, or without an extension → a folder;
 * - a path whose last part has an extension → a file.
 *
 * The person can override the guess (Site / Folder / File); the result goes
 * through the same rules as the service (`normalizePinnedItem`).
 *
 * @module blocks/pinInput
 */
import type { WorkspacePinItemOp } from "../uno2/types";
import { derivePinnedLabel, normalizePinnedItem } from "../uno2/workspaceUiModel";

export type PinInputKind = "auto" | "site" | "folder" | "file";
export type PinTargetKind = Exclude<PinInputKind, "auto">;

const BARE_DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]\S*)?$/i;

/** The kind the text looks like; null for empty or unrecognizable text. */
export function detectPinKind(raw: string): PinTargetKind | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return "site";
  if (text.startsWith("/") || text.startsWith("~")) {
    if (text.endsWith("/")) return "folder";
    const last = text.split("/").findLast(Boolean) ?? "";
    return /\.[A-Za-z0-9]{1,10}$/.test(last) && !last.startsWith(".") ? "file" : "folder";
  }
  return BARE_DOMAIN.test(text) ? "site" : null;
}

/** A site's address: a bare domain gets `https://`; anything else stays as typed. */
function siteUrl(text: string): string {
  return BARE_DOMAIN.test(text) && !/^https?:\/\//i.test(text) ? `https://${text}` : text;
}

export type PinInputResult =
  | { readonly ok: true; readonly op: WorkspacePinItemOp; readonly kind: PinTargetKind }
  | { readonly ok: false; readonly error: string | null };

/** The pin the form would make, or why it can't (null error — nothing typed yet). */
export function pinFromInput(raw: string, kind: PinInputKind, label = ""): PinInputResult {
  const text = raw.trim();
  if (!text) return { ok: false, error: null };
  const resolved = kind === "auto" ? detectPinKind(text) : kind;
  if (!resolved) {
    return { ok: false, error: "Enter an https:// address or a path like ~/projects/app" };
  }
  const cleanLabel = label.trim();
  const op: WorkspacePinItemOp =
    resolved === "site" ? { kind: "site", url: siteUrl(text) } : { kind: resolved, path: text };
  if (resolved === "site" && !/^(https?:\/\/|\/)/i.test(op.url ?? "")) {
    return { ok: false, error: "A site needs an https:// or http:// address" };
  }
  if (resolved !== "site" && /^[a-z][a-z0-9+.-]*:/i.test(text)) {
    return { ok: false, error: "A path starts with / or ~" };
  }
  const withLabel: WorkspacePinItemOp = cleanLabel ? { ...op, label: cleanLabel } : op;
  if (!normalizePinnedItem(withLabel)) {
    return {
      ok: false,
      error:
        resolved === "site"
          ? "That address can't be pinned (only https://, http:// or /…)"
          : "That path can't be pinned (too long or has control characters)",
    };
  }
  return { ok: true, op: withLabel, kind: resolved };
}

/** The label a pin gets when the person leaves it empty. */
export function pinInputDefaultLabel(raw: string, kind: PinInputKind): string {
  const result = pinFromInput(raw, kind);
  if (!result.ok) return "";
  return derivePinnedLabel(result.kind, {
    path: result.op.path,
    url: result.op.url,
  });
}
