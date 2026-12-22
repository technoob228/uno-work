/**
 * What no bot reads on the person's computer, whatever folders are open: keys,
 * `.env` files, sign-ins, `~/Library`. The rules and the examples are in
 * `closed-to-bots.json`; the helper on the computer carries the same file
 * (byte for byte, both test suites hold its sum), so the two can't drift apart.
 *
 * Bots only. The person's own agents follow `trust/pathPolicy.ts`: they ask.
 *
 * @module myComputer/closedToBots
 */
import list from "./closed-to-bots.json" with { type: "json" };
import { isInside, normalizePosix } from "./trust/pathPolicy.ts";

const lower = (entries: ReadonlyArray<string>) => entries.map((entry) => entry.toLowerCase());
const ANYWHERE = lower(list.anywhere);
const HOME = lower(list.home);
const HOME_OPEN = lower(list.homeOpen);
const ABSOLUTE = lower(list.absolute);
const NAMES = list.names.map((pattern) => new RegExp(pattern));
const NAMES_OPEN = list.namesOpen.map((pattern) => new RegExp(pattern));

/** Case never matters, and a Mac's disk takes `ſ` for `s`. */
const foldName = (path: string) => normalizePosix(path).toLowerCase().replaceAll("ſ", "s");

/** What closes this path, or null: it may be read. Both paths absolute; best without links. */
export function closedToBots(path: string, home: string): string | null {
  const full = foldName(path);
  const root = foldName(home);
  if (!full.startsWith("/")) return "a path that could not be checked";
  const absolute = ABSOLUTE.find((entry) => isInside(full, entry));
  if (absolute !== undefined) return absolute;
  let rest = full;
  if (root !== "/" && isInside(full, root)) {
    rest = full.slice(root.length);
    if (!HOME_OPEN.some((entry) => isInside(rest, `/${entry}`))) {
      const entry = HOME.find((folder) => isInside(rest, `/${folder}`));
      if (entry !== undefined) return `~/${entry}`;
    }
  }
  const place = ANYWHERE.find((entry) => `${rest}/`.includes(`/${entry}/`));
  if (place !== undefined) return place;
  const name = rest
    .split("/")
    .find(
      (part) =>
        NAMES.some((pattern) => pattern.test(part)) &&
        !NAMES_OPEN.some((pattern) => pattern.test(part)),
    );
  return name ?? null;
}
