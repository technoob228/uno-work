/**
 * The person's sites on Uno Hosting, as this computer reads them from the
 * console (`GET /api/v1/work/sites`, the machine's own token — see
 * unoWork/consoleClient.ts). One parser for the `sites_list` tool and the
 * Sites screen (RPC `uno.sites.list`), so both show the same live addresses —
 * and the screen works on the computer's direct address, where the browser
 * has no account session.
 */
import type {
  ServerSettings,
  UnoWorkSite,
  UnoWorkSiteAccess,
  UnoWorkSiteUnpublishResult,
  UnoWorkSites,
} from "@t3tools/contracts";
import {
  normalizeSharePeople,
  parseSiteAccessSummary,
  parseSiteAccessView,
  sharePeopleErrorMessage,
} from "@t3tools/shared/sharePeople";

import { liveSiteUrl } from "../files/sitePublish.ts";
import { consoleRequest, consoleToken } from "../unoWork/consoleClient.ts";
import { isReportSlug } from "./reports.ts";
import { forgetSiteChat, readSiteChats, type SiteChats } from "./siteChats.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";

export const WORK_SITES_PATH = "/api/v1/work/sites";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** One site of the console's answer; null when it has no slug. */
export function parseWorkSite(raw: unknown): UnoWorkSite | null {
  const site = record(raw);
  const slug = strOrNull(site?.["slug"]);
  if (!site || !slug) return null;
  const customDomain = strOrNull(site["custom_domain"]);
  const access = parseSiteAccessSummary(site["access"]);
  return {
    slug,
    url: customDomain
      ? `https://${customDomain}/`
      : liveSiteUrl(strOrNull(site["url"]) ?? undefined, slug),
    customDomain,
    hasPassword: site["has_password"] === true,
    sizeBytes: numOrNull(site["size_bytes"]),
    updatedAt: strOrNull(site["updated_at"]) ?? strOrNull(site["created_at"]),
    ...(access ? { access: { ...access, domains: [...access.domains] } } : {}),
  };
}

/**
 * The console's `{deploys, storage_used_bytes, storage_limit_bytes}`. Reports
 * (`reports.ts`) are pages of a chat's result, not the person's sites: they
 * stay off Apps & sites and `sites_list` unless asked for.
 */
export function parseWorkSites(
  body: unknown,
  options: { readonly withReports?: boolean } = {},
): UnoWorkSites {
  const r = record(body) ?? {};
  const deploys = Array.isArray(r["deploys"]) ? r["deploys"] : [];
  return {
    availability: "ok",
    sites: deploys.flatMap((raw) => {
      const site = parseWorkSite(raw);
      return site && (options.withReports === true || !isReportSlug(site.slug)) ? [site] : [];
    }),
    storageUsedBytes: numOrNull(r["storage_used_bytes"]),
    storageLimitBytes: numOrNull(r["storage_limit_bytes"]),
    message: null,
  };
}

const empty = (availability: UnoWorkSites["availability"], message: string): UnoWorkSites => ({
  availability,
  sites: [],
  storageUsedBytes: null,
  storageLimitBytes: null,
  message,
});

/** Adds "Made in chat …" (this computer's record, `siteChats.ts`) to the console's list. */
export function withSiteChats(sites: UnoWorkSites, chats: SiteChats): UnoWorkSites {
  if (Object.keys(chats).length === 0) return sites;
  return {
    ...sites,
    sites: sites.sites.map((site) => {
      // Own keys only: a site may be called "constructor".
      const chat = Object.hasOwn(chats, site.slug) ? chats[site.slug] : undefined;
      return chat ? { ...site, madeIn: { threadId: chat.threadId, title: chat.title } } : site;
    }),
  };
}

/** Never throws: an unlinked computer or a silent console come back as `availability`. */
export async function listWorkSites(
  settings: Pick<ServerSettings, "uno">,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly baseUrl?: string;
    /** Home of this computer's person: where "Made in chat …" is kept. */
    readonly home?: string;
  } = {},
): Promise<UnoWorkSites> {
  const token = consoleToken(settings);
  if (token.length === 0) {
    return empty("not_linked", "Sign in to your Uno account to see your sites here.");
  }
  try {
    const reply = await consoleRequest({
      method: "GET",
      path: WORK_SITES_PATH,
      baseUrl: options.baseUrl ?? controlPlaneBaseUrl(),
      token,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    if (reply.status === 401 || reply.status === 403) {
      return empty(
        "not_linked",
        "This computer can't read your sites yet. Reopen it from the Uno console to refresh its access.",
      );
    }
    if (reply.status < 200 || reply.status >= 300) {
      return empty("unavailable", "Uno didn't answer. Try again in a moment.");
    }
    const sites = parseWorkSites(reply.body);
    return options.home ? withSiteChats(sites, await readSiteChats(options.home)) : sites;
  } catch {
    return empty("unavailable", "Uno didn't answer. Try again in a moment.");
  }
}

/**
 * "Unpublish" on the Sites screen where the app has no Uno session of the
 * person: `DELETE /api/v1/deploys/{slug}` with this computer's token (the
 * console refuses it by design — then the screen points to the console).
 * The agent's `site_unpublish` has its own path with an Allow. Never throws.
 */
export async function unpublishWorkSite(
  settings: Pick<ServerSettings, "uno">,
  slug: string,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly baseUrl?: string;
    readonly home?: string;
  } = {},
): Promise<UnoWorkSiteUnpublishResult> {
  const clean = slug.trim();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(clean)) {
    return { ok: false, message: "That isn't a site name." };
  }
  const token = consoleToken(settings);
  if (token.length === 0) {
    return { ok: false, message: "Sign in to your Uno account to change your sites here." };
  }
  try {
    const reply = await consoleRequest({
      method: "DELETE",
      path: `/api/v1/deploys/${encodeURIComponent(clean)}`,
      baseUrl: options.baseUrl ?? controlPlaneBaseUrl(),
      token,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    if ((reply.status >= 200 && reply.status < 300) || reply.status === 404) {
      if (options.home) await forgetSiteChat(options.home, clean);
      return { ok: true, message: null };
    }
    if (reply.status === 401 || reply.status === 403) {
      return {
        ok: false,
        message:
          "A computer may not delete your sites. Unpublish it on the Sites page of the Uno console.",
      };
    }
    return { ok: false, message: "Uno didn't answer. Try again in a moment." };
  } catch {
    return { ok: false, message: "Uno didn't answer. Try again in a moment." };
  }
}

const SITE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

const errorCode = (body: unknown): string => {
  const code = record(body)?.["error"];
  return typeof code === "string" ? code : "";
};

const PEOPLE_NOT_AVAILABLE = "Sharing with specific people isn't available on this server yet.";

/** The access route itself is missing (405, the router's plain 404, a computer's route list). */
const peopleRouteMissing = (status: number, code: string): boolean =>
  status === 405 ||
  (status === 404 && code !== "NOT_FOUND") ||
  (status === 403 && code === "WORK_MACHINE_ROUTE_RESTRICTED");

const accessFailure = (message: string): UnoWorkSiteAccess => ({
  ok: false,
  mode: null,
  emails: [],
  domains: [],
  replacedPassword: false,
  message,
});

/** A console answer about a site's access → the screen's view, in plain words when it failed. */
function accessReply(reply: {
  readonly status: number;
  readonly body: unknown;
}): UnoWorkSiteAccess {
  if (reply.status >= 200 && reply.status < 300) {
    const view = parseSiteAccessView(reply.body);
    if (view === null) return accessFailure("Uno didn't say who can open this site.");
    return {
      ok: true,
      mode: view.mode,
      emails: [...view.emails],
      domains: [...view.domains],
      replacedPassword: view.replacedPassword,
      message: null,
    };
  }
  const body = record(reply.body) ?? {};
  const code = typeof body["error"] === "string" ? body["error"] : "";
  const detail =
    typeof body["message"] === "string"
      ? body["message"]
      : typeof body["detail"] === "string"
        ? body["detail"]
        : "";
  const known = sharePeopleErrorMessage(code, detail);
  if (known !== null) return accessFailure(known);
  // A console before share-people: the route isn't on a computer's list, or
  // the router doesn't know it (review 18.12: not "reopen from the console").
  if (peopleRouteMissing(reply.status, code)) return accessFailure(PEOPLE_NOT_AVAILABLE);
  if (reply.status === 401 || reply.status === 403) {
    return accessFailure(
      "This computer can't change your sites yet. Reopen it from the Uno console to refresh its access.",
    );
  }
  if (reply.status === 404) {
    return accessFailure("Uno can't open sites to a list of people yet, or the site is gone.");
  }
  return accessFailure(detail || "Uno didn't answer. Try again in a moment.");
}

/**
 * "Who can open" on the Sites screen: read (`set` absent), set the listed
 * people, or remove them (the site opens to everyone). The machine's token,
 * like the list. Never throws.
 */
export async function workSiteAccess(
  settings: Pick<ServerSettings, "uno">,
  slug: string,
  set?: {
    readonly emails: ReadonlyArray<string>;
    readonly domains: ReadonlyArray<string>;
    readonly remove?: boolean | undefined;
    /** Only these were added (nobody off the list): a PATCH, guests stay signed in. */
    readonly add?:
      | { readonly emails: ReadonlyArray<string>; readonly domains: ReadonlyArray<string> }
      | undefined;
  },
  options: { readonly fetchImpl?: typeof fetch; readonly baseUrl?: string } = {},
): Promise<UnoWorkSiteAccess> {
  const clean = slug.trim();
  if (!SITE_SLUG.test(clean)) return accessFailure("That isn't a site name.");
  const token = consoleToken(settings);
  if (token.length === 0) {
    return accessFailure("Sign in to your Uno account to change your sites here.");
  }
  let body: unknown;
  if (set !== undefined && set.remove !== true) {
    const people = normalizeSharePeople(set);
    if (!people.ok) return accessFailure(people.problem);
    body = { emails: people.people.emails, domains: people.people.domains };
  }
  const added =
    set?.add !== undefined && set.remove !== true ? normalizeSharePeople(set.add) : null;
  try {
    const path = `/api/v1/deploys/${encodeURIComponent(clean)}/access`;
    const base = {
      baseUrl: options.baseUrl ?? controlPlaneBaseUrl(),
      token,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    };
    // Adding people to a list: a change hosting merges, without signing
    // out the guests already in (fishcode PATCH …/access). A console without
    // it gets the whole list (PUT) below.
    if (added?.ok) {
      const patched = await consoleRequest({
        method: "PATCH",
        path,
        body: { add_emails: added.people.emails, add_domains: added.people.domains },
        ...base,
      });
      if (!peopleRouteMissing(patched.status, errorCode(patched.body))) {
        return accessReply(patched);
      }
    }
    const reply = await consoleRequest({
      method: set === undefined ? "GET" : set.remove === true ? "DELETE" : "PUT",
      path,
      ...(body !== undefined ? { body } : {}),
      baseUrl: options.baseUrl ?? controlPlaneBaseUrl(),
      token,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    // DELETE may answer 204: the site is open to everyone now.
    if (set?.remove === true && reply.status >= 200 && reply.status < 300) {
      const view = accessReply(reply);
      return view.ok
        ? view
        : {
            ok: true,
            mode: "public",
            emails: [],
            domains: [],
            replacedPassword: false,
            message: null,
          };
    }
    return accessReply(reply);
  } catch {
    return accessFailure("Uno didn't answer. Try again in a moment.");
  }
}
