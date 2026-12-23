/**
 * The way out of a tab opened with `?demo=1`: the line under every screen and
 * the places that would otherwise ask to sign in.
 *
 * @module uno2/leaveSamples
 */
import { isElectron } from "../env";

/** Home without the samples: a sample's own address means nothing outside them. */
export function addressWithoutSamples(href: string, hashRoutes: boolean): string {
  const url = new URL(href);
  url.searchParams.delete("demo");
  if (hashRoutes) url.hash = "#/";
  else {
    url.pathname = "/";
    url.hash = "";
  }
  return url.toString();
}

export function leaveSamples(): void {
  window.history.replaceState(null, "", addressWithoutSamples(window.location.href, isElectron));
  // The address alone changes nothing: the samples last until the page loads anew.
  window.location.reload();
}
