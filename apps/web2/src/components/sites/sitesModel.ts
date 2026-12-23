/**
 * The Sites screen as data: the person's sites on Uno Hosting (read by the
 * computer's daemon, `uno.sites.list`), newest first, each with its address
 * spelled for a person. Pure, so it is tested directly.
 */
import type { UnoWorkSite } from "@t3tools/contracts";
import { describeSharePeople } from "@t3tools/shared/sharePeople";

export interface SiteRow {
  readonly slug: string;
  readonly url: string;
  /** `our-cafe-bot.uno4.me` — what the person reads. */
  readonly host: string;
  readonly hasPassword: boolean;
  /** Who can open it, when the console says (18.12); absent: by `hasPassword`. */
  readonly access?: UnoWorkSite["access"];
  /** "Updated 3 days ago"-ready ISO time; null = unknown. */
  readonly updatedAt: string | null;
  /** The chat on this computer that published it; null = made elsewhere. */
  readonly madeIn: { readonly threadId: string; readonly title: string } | null;
}

export function hostOfSite(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * The one name a site goes by everywhere (Apps & sites, My Uno, Home's
 * widget): its address host — `our-cafe-bot.uno4.me` or the own domain.
 */
export function siteLabel(site: { readonly url: string }): string {
  return hostOfSite(site.url);
}

export function siteRows(sites: ReadonlyArray<UnoWorkSite>): SiteRow[] {
  return sites
    .map((site) => ({
      slug: site.slug,
      url: site.url,
      host: siteLabel(site),
      hasPassword: site.hasPassword,
      ...(site.access ? { access: site.access } : {}),
      updatedAt: site.updatedAt,
      madeIn: site.madeIn ?? null,
    }))
    .toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

type SiteAccessOf = Pick<SiteRow, "hasPassword"> & { readonly access?: SiteRow["access"] };

/** Who can open a site: the console's `access`, or `hasPassword` from an older console. */
export function siteAccessMode(row: SiteAccessOf): "public" | "password" | "people" {
  return row.access?.mode ?? (row.hasPassword ? "password" : "public");
}

/**
 * The pill on a site's row. Every listed site is on the internet, so one
 * "Live" on each row said nothing: the pill tells who can open it — anyone
 * ("Live"), only people with the password ("Password") or only the listed
 * people ("People", 18.12).
 */
export function siteStatus(row: SiteAccessOf): {
  readonly label: "Live" | "Password" | "People";
  readonly locked: boolean;
} {
  switch (siteAccessMode(row)) {
    case "people":
      return { label: "People", locked: true };
    case "password":
      return { label: "Password", locked: true };
    case "public":
      return { label: "Live", locked: false };
  }
}

/** The status pill's tooltip: who can open the site ("3 people · acme.com"). */
export function siteStatusTitle(row: SiteAccessOf): string {
  switch (siteAccessMode(row)) {
    case "people": {
      const who = describeSharePeople({
        emailsCount: row.access?.emailsCount ?? 0,
        domains: row.access?.domains ?? [],
      });
      return who ? `Only ${who}` : "Only the listed people";
    }
    case "password":
      return "Opens only with its password";
    case "public":
      return "Anyone with the link can open it";
  }
}

/** "Who can open it" in a site's details: the same reading as the pill. */
export function siteWhoCanOpen(row: SiteAccessOf): string {
  switch (siteAccessMode(row)) {
    case "people": {
      const who = describeSharePeople({
        emailsCount: row.access?.emailsCount ?? 0,
        domains: row.access?.domains ?? [],
      });
      return who ? `Only listed people: ${who}` : "Only listed people";
    }
    case "password":
      return "People with the password";
    case "public":
      return "Anyone with the link";
  }
}

/**
 * The line under a site's name: when it changed. Who can open it is the
 * pill's job — the line used to repeat it ("Public · …" next to "Live").
 */
export function siteSubline(row: Pick<SiteRow, "updatedAt">, now = Date.now()): string | null {
  const ago = updatedAgo(row.updatedAt, now);
  return ago ? `Updated ${ago}` : null;
}

/** "2 hours ago", "3 days ago", "just now"; null when unknown. */
export function updatedAgo(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/**
 * The right-panel tabs that show a site: after Unpublish they would keep the
 * picture of a page that is no longer on the internet, so the caller closes
 * them. Only browser tabs count, matched by the site's host.
 */
export function tabsShowingSite(
  tabs: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly url?: string }>,
  siteUrl: string,
): string[] {
  const host = hostOfSite(siteUrl);
  if (host === "" || host === siteUrl) return [];
  return tabs
    .filter(
      (tab) =>
        (tab.kind === "browser" || tab.kind === "live-browser") &&
        typeof tab.url === "string" &&
        tab.url !== "" &&
        hostOfSite(tab.url) === host,
    )
    .map((tab) => tab.id);
}

/** What "Change with Uno" asks the chat. */
export function changeSitePrompt(row: Pick<SiteRow, "slug" | "url">): string {
  return `I want to change my site ${row.url} (slug ${row.slug}). Get its current code with curl, ask me what to change, then republish it under the same address.`;
}

export type AppsSitesTab = "apps" | "sites";

/** `/sites?tab=apps|sites` — Apps first; anything else reads as no tab. */
export function parseAppsSitesSearch(search: Record<string, unknown>): { tab?: AppsSitesTab } {
  return search.tab === "apps" || search.tab === "sites" ? { tab: search.tab } : {};
}

/** Work 2.0's `/apps`: the tab, plus `?store=1` (App Store) and `?app=<tile key>` (an app's ⚙) opened in place. */
export interface AppsRouteSearch {
  readonly tab?: AppsSitesTab;
  readonly store?: "1";
  readonly app?: string;
}

export function parseAppsRouteSearch(search: Record<string, unknown>): AppsRouteSearch {
  const app = typeof search.app === "string" && search.app.trim() ? search.app : null;
  return {
    ...parseAppsSitesSearch(search),
    ...(search.store === "1" || search.store === 1 ? { store: "1" as const } : {}),
    ...(app ? { app } : {}),
  };
}
