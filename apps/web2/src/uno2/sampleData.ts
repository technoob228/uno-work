/**
 * When made-up bots, tasks and AI accounts may be on the screen at all.
 *
 * In the built app only for someone who asked for them with `?demo=1`. Without
 * an Uno account (the computer's own address, localhost, an own domain) the
 * screens say "Sign in to Uno": sample bots there read as the person's own.
 * The dev server and the mock builds (`VITE_DEMO`) keep the samples.
 *
 * @module uno2/sampleData
 */
import { DEMO } from "../demo/demoFlag";

/** `?demo=1` in the address bar. */
export function isDemoModeRequested(search?: string): boolean {
  const rawSearch =
    search !== undefined ? search : typeof window !== "undefined" ? window.location?.search : "";
  if (!rawSearch) return false;
  try {
    return new URLSearchParams(rawSearch).get("demo") === "1";
  } catch {
    return false;
  }
}

/** As the page opened: going from screen to screen drops the query. */
const askedAtStart = isDemoModeRequested();

export function samplesAllowed(
  input: { readonly devServer?: boolean; readonly search?: string } = {},
): boolean {
  if (DEMO || (input.devServer ?? import.meta.env.DEV)) return true;
  return input.search === undefined
    ? askedAtStart || isDemoModeRequested()
    : isDemoModeRequested(input.search);
}
