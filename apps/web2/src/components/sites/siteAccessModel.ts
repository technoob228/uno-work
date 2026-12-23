/**
 * The decisions of a site's "Who can open" dialog, pure for tests: when Save
 * may send anything (the console signs every guest out on each change, so an
 * unchanged list sends nothing), when opening a site to everyone needs a
 * second click, what a switch warns about, and what the "Ask Uno" prompts say.
 */
import type { SharePeople, ShareAccessMode } from "@t3tools/shared/sharePeople";

import type { SiteRow } from "./sitesModel";

/** What the console said the site has now; null while unknown or when reading it failed. */
export interface LoadedSiteAccess extends SharePeople {
  readonly mode: ShareAccessMode;
}

export const SITE_OPEN_TO_EVERYONE_CONFIRM =
  "Anyone with the link will be able to open it. The listed people's sign-in stops mattering.";

export const SITE_PASSWORD_TO_PEOPLE_WARNING =
  "Its password and links that opened it without the password stop working.";

export const SITE_ACCESS_UNKNOWN = "Uno didn't say who can open this site. Try again in a moment.";

/**
 * Why the dialog can't show the site's access: the request failed, the
 * console refused, or it didn't say a mode. null while loading or when fine.
 */
export function siteAccessLoadFailure(input: {
  readonly loading: boolean;
  readonly error: unknown;
  readonly view: {
    readonly ok: boolean;
    readonly mode: ShareAccessMode | null;
    readonly message: string | null;
  } | null;
}): string | null {
  if (input.loading) return null;
  if (input.error) {
    return input.error instanceof Error && input.error.message
      ? input.error.message
      : SITE_ACCESS_UNKNOWN;
  }
  if (input.view === null) return null;
  if (!input.view.ok) return input.view.message ?? SITE_ACCESS_UNKNOWN;
  return input.view.mode === null ? SITE_ACCESS_UNKNOWN : null;
}

function normalizedList(list: ReadonlyArray<string>): string[] {
  return [...new Set(list.map((entry) => entry.trim().toLowerCase().replace(/^@/, "")))].toSorted();
}

/**
 * Only people added to the site's list, nobody taken off: those added (sent
 * as a change that keeps the guests already signed in). null: the list lost
 * someone, the site has no list yet, or nothing was added — the whole list
 * goes then (review 18.12).
 */
export function sitePeopleAddedOnly(
  loaded: LoadedSiteAccess | null,
  next: SharePeople,
): SharePeople | null {
  if (loaded?.mode !== "people") return null;
  const had = { emails: normalizedList(loaded.emails), domains: normalizedList(loaded.domains) };
  const now = { emails: normalizedList(next.emails), domains: normalizedList(next.domains) };
  const lost =
    had.emails.some((email) => !now.emails.includes(email)) ||
    had.domains.some((domain) => !now.domains.includes(domain));
  if (lost) return null;
  const added = {
    emails: now.emails.filter((email) => !had.emails.includes(email)),
    domains: now.domains.filter((domain) => !had.domains.includes(domain)),
  };
  return added.emails.length + added.domains.length > 0 ? added : null;
}

/** Same addresses and domains, whatever the case and order. */
export function sameSharePeople(a: SharePeople, b: SharePeople): boolean {
  const same = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) => {
    const nx = normalizedList(x);
    const ny = normalizedList(y);
    return nx.length === ny.length && nx.every((entry, index) => entry === ny[index]);
  };
  return same(a.emails, b.emails) && same(a.domains, b.domains);
}

export interface SiteAccessDecision {
  /** Save sends a request. */
  readonly canSave: boolean;
  /** Save first asks "are you sure" inside the dialog (widens who can open it). */
  readonly needsConfirm: boolean;
  /** One line under the choice: what stops working. */
  readonly warning: string | null;
}

const NOTHING: SiteAccessDecision = { canSave: false, needsConfirm: false, warning: null };

export function siteAccessDecision(input: {
  /** null: still loading, or reading the site's access failed — nothing can be saved. */
  readonly loaded: LoadedSiteAccess | null;
  /** The picked choice; null = none (nothing loaded yet). */
  readonly mode: ShareAccessMode | null;
  readonly people: SharePeople;
  /** The people field holds a valid list (no half-typed entry). */
  readonly peopleReady: boolean;
  readonly saving: boolean;
}): SiteAccessDecision {
  const { loaded, mode } = input;
  if (loaded === null || mode === null) return NOTHING;
  switch (mode) {
    case "people": {
      const unchanged = loaded.mode === "people" && sameSharePeople(loaded, input.people);
      return {
        canSave: !input.saving && input.peopleReady && !unchanged,
        needsConfirm: false,
        warning: loaded.mode === "password" ? SITE_PASSWORD_TO_PEOPLE_WARNING : null,
      };
    }
    case "public":
      // Only people → everyone is a save here (a password is removed by Uno).
      return loaded.mode === "people"
        ? { canSave: !input.saving, needsConfirm: true, warning: null }
        : NOTHING;
    case "password":
      // A password is set by Uno in a chat, not by Save.
      return NOTHING;
  }
}

/**
 * The console's answer to a save → the dialog's verdict. "Only these people"
 * is said only when the console answers `mode: "people"`.
 */
export function siteAccessSaveOutcome(
  asked: "people" | "public",
  result: {
    readonly ok: boolean;
    readonly mode: ShareAccessMode | null;
    readonly message: string | null;
  },
):
  | { readonly ok: true; readonly mode: ShareAccessMode }
  | { readonly ok: false; readonly message: string } {
  if (!result.ok)
    return { ok: false, message: result.message ?? "Couldn't change who can open it." };
  if (asked === "people" && result.mode !== "people") {
    return {
      ok: false,
      message: "Uno couldn't limit this site to the people you listed. Check it and try again.",
    };
  }
  if (result.mode === null) return { ok: false, message: SITE_ACCESS_UNKNOWN };
  return { ok: true, mode: result.mode };
}

/**
 * What "Set with Uno" asks the chat. A site open to listed people switches to
 * a password only when asked in so many words: the agent's `site_set_password`
 * then replaces the list (`replacePeople`, the person Allows it).
 */
export function sitePasswordPrompt(
  row: Pick<SiteRow, "slug" | "url">,
  was: ShareAccessMode | null = null,
): string {
  return was === "people"
    ? `Switch my site ${row.url} (slug ${row.slug}) from its list of people to a password — replace the list of people with a password — and give me the link that opens it.`
    : `Protect my site ${row.url} (slug ${row.slug}) with a password and give me the link that opens it.`;
}

/** What "Remove the password with Uno" asks the chat (it asks the person to Allow). */
export function siteOpenPrompt(row: Pick<SiteRow, "slug" | "url">): string {
  return `Remove the password from my site ${row.url} (slug ${row.slug}) so anyone with the link can open it.`;
}
