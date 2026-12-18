/**
 * A chat's title as the sidebar shows it. A chat that came from the cloud
 * before it got a name is titled by its ids ("19a92dd5-…:f3e21f60-…", night
 * QA 18.12) — a person can't tell such rows apart, and ids are not words.
 *
 * @module components/sidebar/threadDisplayTitle
 */

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IDS_ONLY = new RegExp(`^${UUID}(?::${UUID})*$`, "i");

export const UNTITLED_CHAT = "Untitled chat";

export function threadDisplayTitle(title: string | null | undefined): string {
  const trimmed = title?.trim() ?? "";
  return trimmed.length === 0 || IDS_ONLY.test(trimmed) ? UNTITLED_CHAT : trimmed;
}
