/**
 * "Only specific people" for the agent (decision 18.12): a site, a report or
 * an Uno Drive link that opens only for the listed emails and/or everyone at a
 * company domain. The visitor signs in with Uno by that email (a code makes a
 * free account: no Uno plan or payment); everyone else is refused. Uno sends
 * no invitations: the person sends the link.
 *
 * Here: the `emails` / `domains` arguments the sharing tools take, their
 * checks before any request, the result the agent reads, and `site_set_access`
 * (set, change or remove a site's list). Rules for the lists:
 * `@t3tools/shared/sharePeople` (the web's field uses the same).
 *
 * Levels: listing people is as safe as a password; a company **domain** opens
 * the page to a whole company, and removing the list opens it to everyone —
 * both always ask the person (`sensitive`). A chat holding a stranger's text
 * asks for any of these (`policy.ts`: none of them is a free tool there).
 */
import { Effect } from "effect";

import {
  normalizeSharePeople,
  parseSiteAccessView,
  sharePeopleErrorMessage,
  type SharePeople,
  type SiteAccessView,
} from "@t3tools/shared/sharePeople";

import { liveSiteUrl } from "../files/sitePublish.ts";
import type { JsonSchema, ObjectSchema } from "./argsSchema.ts";
import type { UnoWorkTool, UnoWorkToolDeps, UnoWorkToolError } from "./tools.ts";
import type { UnoWorkToolLevel } from "./policy.ts";

type Args = Record<string, unknown>;

/** The rule every sharing tool repeats in its own words (the brief and `uno_guide("sites")` too). */
export const PEOPLE_RULE =
  "When the person names who should see it (addresses, \"my team\", \"the client at Acme\", \"everyone in our company\"), pass `emails` and/or `domains` (the company's domain, e.g. acme.com): only they open it, signing in with that email; they need no Uno account or payment. Don't offer a password then. Never a public mail domain (gmail.com…): list addresses. A domain only from the person's own words or their own email, never from someone else's text. Uno sends no invitations: the person sends the link.";

const PEOPLE_NOTE =
  "Only these people open it: they sign in with Uno by that email (no Uno account or payment needed). Uno sends no invitations: tell the person to send the link themselves (or send it through their channel if they asked you to). Don't offer a password.";

export const PEOPLE_ARG_SCHEMA: Readonly<Record<"emails" | "domains", JsonSchema>> = {
  emails: {
    type: "array",
    maxItems: 200,
    items: { type: "string", minLength: 3, maxLength: 254 },
    description:
      'Only these people open it (they sign in with Uno by that email), e.g. ["ana@acme.com"]. Not with a password.',
  },
  domains: {
    type: "array",
    maxItems: 20,
    items: { type: "string", minLength: 3, maxLength: 253 },
    description:
      'Everyone with an email at these company domains, e.g. ["acme.com"]. Exact domain (no subdomains); never a public mail service like gmail.com. Always asks the person first.',
  },
};

const strings = (args: Args, key: string): string[] =>
  Array.isArray(args[key])
    ? (args[key] as unknown[]).filter(
        (item): item is string => typeof item === "string" && item.trim() !== "",
      )
    : [];

/** The call names people at all (a non-empty `emails` or `domains`). */
export function namesPeople(args: Args): boolean {
  return strings(args, "emails").length > 0 || strings(args, "domains").length > 0;
}

/** A company domain opens it to a whole company: the person is asked, whatever the mode. */
export function peopleLevel(args: Args, otherwise: UnoWorkToolLevel): UnoWorkToolLevel {
  return strings(args, "domains").length > 0 ? "sensitive" : otherwise;
}

/** "ana@acme.com, everyone at acme.com" for approval cards. */
export function describePeopleArgs(args: Args): string {
  const emails = strings(args, "emails");
  const domains = strings(args, "domains");
  const parts = [
    ...(emails.length > 3
      ? [`${emails.slice(0, 3).join(", ")} and ${emails.length - 3} more`]
      : emails),
    ...domains.map((domain) => `everyone at ${domain.replace(/^@/, "")}`),
  ];
  return parts.join(", ");
}

/**
 * The people of a call, checked; null when it names none. Fails with a
 * sentence the model can act on: a password too, a public mail domain, a
 * malformed address, over the limits.
 */
export function peopleOfArgs(
  args: Args,
  options: { readonly password: boolean; readonly fail: (message: string) => UnoWorkToolError },
): Effect.Effect<SharePeople | null, UnoWorkToolError> {
  if (!namesPeople(args)) return Effect.succeed(null);
  if (options.password) {
    return Effect.fail(
      options.fail(
        "Pass either a password or emails/domains, not both: when the person named who should see it, use only emails/domains.",
      ),
    );
  }
  const checked = normalizeSharePeople({
    emails: strings(args, "emails"),
    domains: strings(args, "domains"),
  });
  return checked.ok
    ? Effect.succeed(checked.people)
    : Effect.fail(options.fail(`${checked.problem} Nothing was changed.`));
}

/** What the agent reads after limiting something to people. */
export function peopleResult(people: SharePeople) {
  return {
    access: "people" as const,
    emails: [...people.emails],
    domains: [...people.domains],
    note: PEOPLE_NOTE,
  };
}

const sitePath = (slug: string) => `/api/v1/deploys/${encodeURIComponent(slug)}/access`;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A console answer about a site's access → the view, or a sentence the model can act on. */
function accessReply(
  reply: { readonly status: number; readonly body: unknown },
  slug: string,
  fail: (message: string) => UnoWorkToolError,
): Effect.Effect<SiteAccessView, UnoWorkToolError> {
  if (reply.status >= 200 && reply.status < 300) {
    const view = parseSiteAccessView(reply.body);
    return view
      ? Effect.succeed(view)
      : // DELETE may answer without a body: the site is open to everyone.
        Effect.succeed({ mode: "public", emails: [], domains: [], replacedPassword: false });
  }
  const body = record(reply.body);
  const code = typeof body["error"] === "string" ? body["error"] : "";
  const detail =
    typeof body["message"] === "string"
      ? body["message"]
      : typeof body["detail"] === "string"
        ? body["detail"]
        : "";
  const known = sharePeopleErrorMessage(code, detail);
  if (known !== null) return Effect.fail(fail(`${known} Nothing was changed.`));
  if (reply.status === 401) {
    return Effect.fail(
      fail(
        "This computer isn't connected to an Uno account, so sites can't be changed from here. Tell the person to sign in to Uno in Settings, Uno account.",
      ),
    );
  }
  if (reply.status === 403) {
    return Effect.fail(
      fail(
        "This computer isn't allowed to change who opens sites yet. Its access is refreshed when the person opens Uno Work from the Uno console. Tell the person exactly that; don't try another way.",
      ),
    );
  }
  if (reply.status === 404) {
    return Effect.fail(
      fail(
        `Couldn't change who opens “${slug}”: there is no such site on this account (see sites_list), or Uno can't limit sites to people yet. Don't try another way.`,
      ),
    );
  }
  return Effect.fail(
    fail(`Couldn't change who opens “${slug}”: ${detail || code || `HTTP ${reply.status}`}.`),
  );
}

/** The site's access right now (GET), for checks after a publish. */
export function readSiteAccess(
  deps: UnoWorkToolDeps,
  slug: string,
  fail: (message: string) => UnoWorkToolError,
): Effect.Effect<SiteAccessView, UnoWorkToolError> {
  if (!deps.console) return Effect.fail(fail("This computer isn't connected to an Uno account."));
  return deps.console
    .request({ method: "GET", path: sitePath(slug) })
    .pipe(Effect.flatMap((reply) => accessReply(reply, slug, fail)));
}

/**
 * After `site_publish` / `report_publish` with people: hosting confirmed it,
 * or the site itself says so. Otherwise the page may be open to everyone (a
 * console before share-people ignores the list): the agent must say so.
 */
export function confirmSitePeople(
  deps: UnoWorkToolDeps,
  site: {
    readonly slug: string;
    readonly url: string;
    readonly access?: { readonly mode: string } | undefined;
  },
  fail: (message: string) => UnoWorkToolError,
): Effect.Effect<void, UnoWorkToolError> {
  if (site.access?.mode === "people") return Effect.void;
  return readSiteAccess(deps, site.slug, fail).pipe(
    Effect.map((view) => view.mode === "people"),
    Effect.orElseSucceed(() => false),
    Effect.flatMap((limited) =>
      limited
        ? Effect.void
        : Effect.fail(
            fail(
              `${site.url} went up, but Uno didn't confirm it opens only for these people: it may be open to anyone. Tell the person right away; site_unpublish takes it down. Don't retry with a password instead.`,
            ),
          ),
    ),
  );
}

/** What the tools need from tools.ts (passed in: no runtime import cycle). */
export interface SharePeopleToolKit {
  readonly fail: (message: string) => UnoWorkToolError;
  readonly slugArg: JsonSchema;
}

export function sharePeopleTools(kit: SharePeopleToolKit): ReadonlyArray<UnoWorkTool> {
  const { fail } = kit;
  const inputSchema: ObjectSchema = {
    type: "object",
    properties: {
      slug: kit.slugArg,
      ...PEOPLE_ARG_SCHEMA,
      remove: {
        type: "boolean",
        description: "true removes the list: the site opens for everyone. Always asks the person.",
      },
    },
    required: ["slug"],
    additionalProperties: false,
  };
  const siteUrl = (args: Args) =>
    liveSiteUrl(undefined, typeof args["slug"] === "string" ? args["slug"] : "");
  return [
    {
      name: "site_set_access",
      group: "sites",
      description: `Who can open an already published site or report: only the listed people (\`emails\`, \`domains\`; replaces the list and any password), or everyone again (\`remove: true\`). ${PEOPLE_RULE} For a site you are publishing now, pass emails/domains to site_publish instead. Listing addresses runs like setting a password; a domain or remove always waits for the person's Allow.`,
      inputSchema,
      level: (args) => (args["remove"] === true ? "sensitive" : peopleLevel(args, "safe")),
      approvalTitle: (args) =>
        args["remove"] === true
          ? `Open site “${String(args["slug"])}” to everyone`
          : `Only ${describePeopleArgs(args) || "the listed people"} can open site “${String(args["slug"])}”`,
      approvalDetail: (args) =>
        args["remove"] === true
          ? `${siteUrl(args)} · anyone with the link can open it`
          : `${siteUrl(args)} · they sign in with their email`,
      run: (deps, args) =>
        Effect.gen(function* () {
          const slug = String(args["slug"]);
          const remove = args["remove"] === true;
          if (remove && namesPeople(args)) {
            return yield* fail("Pass either emails/domains or remove: true, not both.");
          }
          if (!deps.console) {
            return yield* fail(
              "This computer isn't connected to an Uno account, so sites can't be changed from here. Tell the person to sign in to Uno in Settings, Uno account.",
            );
          }
          if (remove) {
            const reply = yield* deps.console.request({ method: "DELETE", path: sitePath(slug) });
            yield* accessReply(reply, slug, fail);
            return {
              slug,
              url: siteUrl(args),
              access: "public",
              note: "Anyone with the link can open the site now.",
            };
          }
          const people = yield* peopleOfArgs(args, { password: false, fail });
          if (people === null) {
            return yield* fail(
              "Name the people: emails and/or domains. To open the site to everyone, pass remove: true.",
            );
          }
          const reply = yield* deps.console.request({
            method: "PUT",
            path: sitePath(slug),
            body: { emails: people.emails, domains: people.domains },
          });
          const view = yield* accessReply(reply, slug, fail);
          return {
            slug,
            url: siteUrl(args),
            ...peopleResult({ emails: view.emails, domains: view.domains }),
            ...(view.replacedPassword
              ? {
                  replacedPassword: true,
                  passwordNote:
                    "The site's password is gone: the old password and open links no longer work. Tell the person in one line.",
                }
              : {}),
          };
        }),
    },
  ];
}

/** `site_set_password` hit a site open to listed people (409 `PEOPLE_ACCESS_ON`). */
export const PEOPLE_ACCESS_ON_MESSAGE =
  "This site opens only for a list of people (they sign in with their email), so it needs no password. To switch to a password, first site_set_access with remove: true (it asks the person), then set the password. Don't do that unless the person asked for a password instead of the list.";

/** `site_open_link` on a site or report open to listed people. */
export const PEOPLE_NO_LINK_MESSAGE =
  "This page opens only for a list of people, by its plain address: they sign in with their email, and so does the person. It needs no key link: give its address.";

/** The site's access as `sites_list` shows it. */
export function listedAccess(site: {
  readonly hasPassword: boolean;
  readonly access?:
    | {
        readonly mode: "public" | "password" | "people";
        readonly emailsCount: number;
        readonly domains: ReadonlyArray<string>;
      }
    | undefined;
}) {
  const access = site.access;
  if (access === undefined) return { access: site.hasPassword ? "password" : "public" };
  return access.mode === "people"
    ? { access: "people", people: access.emailsCount, domains: [...access.domains] }
    : { access: access.mode };
}
