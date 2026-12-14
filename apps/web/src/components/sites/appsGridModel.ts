/**
 * The search of the Apps tab (Apps & sites): like Launchpad on a Mac — type
 * and only the apps whose name has those letters stay. A word matches the
 * start of any word of the name, the product name or the caption ("note"
 * finds "Notetaker", "files" finds "Files & documents · Nextcloud"), any case.
 */
export interface AppsGridEntry {
  readonly name: string;
  readonly product?: string | null | undefined;
  readonly caption?: string | null | undefined;
}

function words(text: string): string[] {
  return text
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function matchesAppSearch(entry: AppsGridEntry, query: string): boolean {
  const wanted = words(query);
  if (wanted.length === 0) return true;
  const haystack = words([entry.name, entry.product ?? "", entry.caption ?? ""].join(" "));
  return wanted.every((part) => haystack.some((word) => word.startsWith(part)));
}

export function filterAppsBySearch<T extends AppsGridEntry>(
  entries: ReadonlyArray<T>,
  query: string,
): T[] {
  return entries.filter((entry) => matchesAppSearch(entry, query));
}

/**
 * What Enter in the search opens: the first match a click can do something
 * with — built-ins first, as they stand in the grid, then the person's apps.
 */
export function firstToOpen<B extends { readonly disabled?: boolean }, T>(
  builtIns: ReadonlyArray<B>,
  tiles: ReadonlyArray<T>,
  isTileDisabled: (tile: T) => boolean,
): { readonly builtIn: B } | { readonly tile: T } | null {
  const builtIn = builtIns.find((entry) => entry.disabled !== true);
  if (builtIn) return { builtIn };
  const tile = tiles.find((entry) => !isTileDisabled(entry));
  return tile === undefined ? null : { tile };
}

/**
 * An installed terminal app (the store's web terminal, a "Terminal" of the
 * person's): with one there, the built-in Terminal tile is not shown twice.
 */
export function isTerminalApp(tile: {
  readonly key: string;
  readonly name: string;
  readonly templateId?: string | null | undefined;
}): boolean {
  const ids = [tile.key, tile.templateId ?? ""].map((id) => id.toLowerCase());
  return (
    ids.some((id) => /(^|[:/_-])(web-)?terminal($|[:/_-])/.test(id)) ||
    tile.name.trim().toLowerCase() === "terminal"
  );
}

/**
 * A Notetaker installed some other way than the built-in tile knows (its own
 * manifest id, a store template named differently, "Uno Notetaker" by name):
 * still the Notetaker, so the built-in "Coming soon" tile steps aside (QA 14.12).
 */
export function looksLikeNotetakerApp(tile: {
  readonly key: string;
  readonly name: string;
  readonly templateId?: string | null | undefined;
}): boolean {
  const ids = [tile.key, tile.templateId ?? ""].map((id) => id.toLowerCase());
  const name = tile.name.trim().toLowerCase();
  return (
    ids.some((id) => /(^|[:/_-])(uno-)?notetaker($|[:/_-])/.test(id)) ||
    name === "notetaker" ||
    name === "uno notetaker"
  );
}

/** Which built-in tiles step aside because the real app is installed (here or elsewhere). */
export function builtInsToHide(input: {
  readonly notetakerInstalledHere: boolean;
  readonly notetakerElsewhere: boolean;
  /** This computer has a Notetaker tile of its own (one the built-in tile didn't pick up). */
  readonly notetakerTileHere?: boolean;
  readonly terminalInstalled: boolean;
}): ReadonlySet<"notetaker" | "terminal"> {
  const hide = new Set<"notetaker" | "terminal">();
  // Installed on any computer of the account (this one too): its own tile is
  // there; no "Coming soon" placeholder beside it.
  if (
    !input.notetakerInstalledHere &&
    (input.notetakerElsewhere || input.notetakerTileHere === true)
  ) {
    hide.add("notetaker");
  }
  if (input.terminalInstalled) hide.add("terminal");
  return hide;
}
