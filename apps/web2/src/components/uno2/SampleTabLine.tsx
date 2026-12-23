/**
 * The line under every screen of a tab opened with `?demo=1`: the bots, tasks
 * and AI accounts in it are made up. It stays through the whole tab (going from
 * screen to screen drops the query), Home included, and can't be hidden: without
 * it a sample reads as the person's own.
 *
 * It takes its height from the window (`data-sample-tab` in index.css), so it
 * covers nothing a screen keeps at its bottom edge, a composer above all.
 */
import { useLayoutEffect } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import { samplesOnly } from "../../uno2/sampleData";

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

function leaveSamples(): void {
  window.history.replaceState(null, "", addressWithoutSamples(window.location.href, isElectron));
  // The address alone changes nothing: the samples last until the page loads anew.
  window.location.reload();
}

export function SampleTabLine({ onLeave = leaveSamples }: { readonly onLeave?: () => void }) {
  useLayoutEffect(() => {
    const page = document.documentElement;
    page.dataset.sampleTab = "";
    return () => {
      delete page.dataset.sampleTab;
    };
  }, []);

  return createPortal(
    <aside
      aria-label="Samples"
      className="fixed inset-x-0 bottom-0 flex h-(--sample-line) items-center justify-center gap-2 border-t border-border bg-muted px-3 pb-[env(safe-area-inset-bottom)] text-xs text-muted-foreground"
      data-testid="sample-tab-line"
    >
      <p className="truncate">
        Bots, tasks and AI here are samples
        <span className="max-sm:hidden">: nothing you do with them is saved</span>
      </p>
      <button
        type="button"
        className="h-full shrink-0 cursor-pointer px-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
        onClick={onLeave}
      >
        Leave samples
      </button>
    </aside>,
    document.body,
  );
}

/** Drawn once, beside the router: every screen has it, sign-in and setup too. */
export function SampleTabLineWhenAsked() {
  return samplesOnly() ? <SampleTabLine /> : null;
}
