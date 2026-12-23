/**
 * Without an effective Screen Recording grant macOS still lists the windows of other apps, but
 * without their titles (our own keep theirs). Two or more nameless windows and not one named
 * foreign window: the grant doesn't work.
 */
export function looksLikeStaleScreenGrant(
  sources: readonly { readonly id: string; readonly name: string }[],
  ownTitlePrefix: string,
): boolean {
  const names = sources
    .filter((source) => source.id.startsWith("window:"))
    .map((source) => source.name.trim().toLowerCase())
    .filter((name) => !name || !(name.startsWith(ownTitlePrefix) || name.includes("quick bar")));
  return names.length >= 2 && names.every((name) => !name);
}
