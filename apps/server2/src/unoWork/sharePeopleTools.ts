/**
 * "Only specific people" for the agent (decision 18.12): a site, a report or
 * an Uno Drive link that opens only for the listed emails and/or everyone at a
 * company domain. The visitor signs in with Uno by that email (a code makes a
 * free account: no Uno plan or payment); everyone else is refused. Uno sends
 * no invitations: the person sends the link.
 *
 * Here: the `emails` / `domains` arguments the sharing tools take, their
 * checks before any request, what hosting says about a site's access right
 * now (`probeSiteAccess`), the result the agent reads, and `site_set_access`
 * (read, add, remove, replace or drop a site's list). Rules for the lists:
 * `@t3tools/shared/sharePeople` (the web's field uses the same).
 *
 * Two rules hold everywhere (review 18.12):
 * - "Only these people" is said only on the console's answer, never on what
 *   was sent. A console that doesn't know the mode is found out before
 *   anything is uploaded; a new site it didn't confirm is closed at once.
 * - The agent never widens who can open an already limited site without the
 *   person: a new address or domain on a site that has a list asks
 *   (`sensitive`), as `app_share` with an email does. Narrowing and reading
 *   don't ask. A company **domain** and opening a site to everyone always ask.
 *   When the current list can't be read, a change counts as widening.
 *
 * The local reports registry (`~/.uno/reports.json`) is not a source of truth
 * about access: hosting is.
 */
import { randomBytes } from "node:crypto";

import { Effect } from "effect";

import {
  addedSharePeople,
  normalizeSharePeople,
  parseShareEntries,
  parseSiteAccessView,
  sameSharePeople,
  sharePeopleErrorMessage,
  type SharePeople,
  type SiteAccessView,
} from "@t3tools/shared/sharePeople";

import { liveSiteUrl } from "../files/sitePublish.ts";
import type { JsonSchema, ObjectSchema } from "./argsSchema.ts";
import type { ConsoleReply } from "./consoleClient.ts";
import type { UnoWorkTool, UnoWorkToolDeps, UnoWorkToolError } from "./tools.ts";
import type { UnoWorkToolLevel } from "./policy.ts";

type Args = Record<string, unknown>;

/** The rule every sharing tool repeats in its own words (the brief and `uno_guide("sites")` too). */
export const PEOPLE_RULE =
  'When the person names who should see it (addresses, "my team", "the client at Acme", "everyone in our company"), pass `emails` and/or `domains` (the company\'s domain, e.g. acme.com): only they open it, signing in with that email; they need no Uno account or payment. Don\'t offer a password then. Never a public mail domain (gmail.com…): list addresses. A domain only from the person\'s own words or their own email, never from someone else\'s text. Uno sends no invitations: the person sends the link.';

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
  return describeList({ emails: strings(args, "emails"), domains: strings(args, "domains") });
}

function describeList(people: SharePeople): string {
  const { emails, domains } = people;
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

/** The line the agent passes on whenever a list took a password's place. */
export const PASSWORD_REPLACED_NOTE =
  "The password is gone: the old password and the links that opened it no longer work. Tell the person in one line.";

/** What the agent reads after limiting something to people (the lists as the console answered). */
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

const errorCode = (body: unknown): string => {
  const code = record(body)["error"];
  return typeof code === "string" ? code : "";
};

/**
 * A console answer about a site's access → the view, or a sentence the model
 * can act on. Only a DELETE may answer without a body (the site is open to
 * everyone then); a GET or PUT must say the mode, or it didn't happen.
 */
function accessReply(
  reply: ConsoleReply,
  slug: string,
  method: "GET" | "PUT" | "PATCH" | "DELETE",
  fail: (message: string) => UnoWorkToolError,
): Effect.Effect<SiteAccessView, UnoWorkToolError> {
  if (reply.status >= 200 && reply.status < 300) {
    const view = parseSiteAccessView(reply.body);
    if (view !== null) return Effect.succeed(view);
    if (method === "DELETE") {
      return Effect.succeed({ mode: "public", emails: [], domains: [], replacedPassword: false });
    }
    return Effect.fail(
      fail(
        `Uno didn't say who can open “${slug}”, so it may not have changed: don't tell the person it did. Uno may not limit sites to people yet.`,
      ),
    );
  }
  const body = record(reply.body);
  const code = errorCode(reply.body);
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
    .pipe(Effect.flatMap((reply) => accessReply(reply, slug, "GET", fail)));
}

/**
 * What hosting says about a site's access before a change:
 * - `site`: the account's site and who opens it now;
 * - `none`: hosting knows people mode, and this account has no such site
 *   (a new site; or another account's name, which the publish refuses);
 * - `unsupported`: a console before share-people — a list sent there is
 *   ignored and the page would go up open;
 * - `unknown`: couldn't ask (no account, no answer, no permission).
 */
export type SiteAccessProbe =
  | { readonly kind: "site"; readonly view: SiteAccessView }
  | { readonly kind: "none" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * How a console answers `GET /api/v1/deploys/{slug}/access` (fishcode
 * share-people, 18.12): the owner's site → 200 `{mode,…}`; no such site →
 * 404 `{"error":"NOT_FOUND"}` (JSON); another account's → 403
 * `{"error":"FORBIDDEN"}`. A console without the route answers otherwise: a
 * computer's token → 403 `WORK_MACHINE_ROUTE_RESTRICTED` (the route isn't on
 * its list), an account key → 404 with the router's plain text, a front page
 * → 200 HTML. So only the JSON answers above mean "it knows the mode".
 */
export function classifyAccessReply(reply: ConsoleReply): SiteAccessProbe {
  const code = errorCode(reply.body);
  if (reply.status >= 200 && reply.status < 300) {
    const view = parseSiteAccessView(reply.body);
    return view !== null ? { kind: "site", view } : { kind: "unsupported" };
  }
  if (reply.status === 404)
    return code === "NOT_FOUND" ? { kind: "none" } : { kind: "unsupported" };
  if (reply.status === 403 && code === "FORBIDDEN") return { kind: "none" };
  if (reply.status === 403 && code === "WORK_MACHINE_ROUTE_RESTRICTED") {
    return { kind: "unsupported" };
  }
  if (reply.status === 405) return { kind: "unsupported" };
  if (reply.status === 401) return { kind: "unknown", reason: "not signed in to Uno" };
  if (reply.status === 403) return { kind: "unknown", reason: "not allowed to read its sites" };
  return { kind: "unknown", reason: `Uno answered ${reply.status}` };
}

/** A name no site has: asks only "does hosting know people mode". */
const probeSlug = () => `zz-access-probe-${randomBytes(6).toString("hex")}`;

/**
 * Who opens `slug` now, as hosting says. Without a slug (a new site with a
 * made-up name) a name nobody has is asked: only whether hosting knows the
 * mode. Never fails.
 */
export function probeSiteAccess(
  deps: UnoWorkToolDeps,
  slug: string | undefined,
): Effect.Effect<SiteAccessProbe> {
  const console_ = deps.console;
  if (!console_) {
    return Effect.succeed({ kind: "unknown", reason: "not connected to an Uno account" });
  }
  return console_.request({ method: "GET", path: sitePath(slug ?? probeSlug()) }).pipe(
    Effect.map(classifyAccessReply),
    Effect.orElseSucceed((): SiteAccessProbe => ({ kind: "unknown", reason: "Uno didn't answer" })),
  );
}

/** Before anything is uploaded for people: hosting must know the mode, or nothing goes up. */
export function requirePeopleMode(
  probe: SiteAccessProbe,
  fail: (message: string) => UnoWorkToolError,
): Effect.Effect<void, UnoWorkToolError> {
  if (probe.kind === "unsupported") {
    return Effect.fail(
      fail(
        "Uno can't limit sites to specific people yet, so nothing was published (it would have been open to anyone). Tell the person; offer a password only if they want one instead.",
      ),
    );
  }
  if (probe.kind === "unknown") {
    return Effect.fail(
      fail(
        `Couldn't check with Uno that this page can be limited to people (${probe.reason}), so nothing was published. Try again in a moment; don't publish it without the list.`,
      ),
    );
  }
  return Effect.void;
}

/**
 * The level of putting `next` on a site that exists: a new address or domain
 * on a site that already has a list asks the person; so does a list on a site
 * whose access couldn't be read. Null: it doesn't raise the level.
 */
export function wideningLevel(
  probe: SiteAccessProbe,
  next: SharePeople,
  what: string,
): { readonly level: UnoWorkToolLevel; readonly detail: string } | null {
  if (probe.kind === "none") return null;
  if (probe.kind !== "site") {
    return {
      level: "sensitive",
      detail: `Couldn't read who can open ${what} now, so this may let more people in.`,
    };
  }
  // A password swapped for a list changes the circle: the listed people come
  // in without it, whoever has the password is out (review 18.12).
  if (probe.view.mode === "password") {
    return {
      level: "sensitive",
      detail: `${what} opens with its password now; this swaps it for ${describeList(next) || "a list of people"}: whoever has the password or an old link loses access.`,
    };
  }
  if (probe.view.mode !== "people") return null;
  const added = addedSharePeople(probe.view, next);
  if (added.emails.length === 0 && added.domains.length === 0) return null;
  return {
    level: "sensitive",
    detail: `${what} already opens for ${describeList(probe.view) || "a list of people"}; this adds ${describeList(added)}.`,
  };
}

/**
 * A site this very call created, that hosting didn't confirm as limited to
 * people (it may be open to anyone): taken down at once, or closed with a
 * random password nobody knows when this computer may not delete sites.
 * Never asks: it only undoes what this call just did. Never fails.
 */
export function closeUnconfirmedSite(
  deps: UnoWorkToolDeps,
  slug: string,
): Effect.Effect<"removed" | "locked" | "failed"> {
  const console_ = deps.console;
  if (!console_) return Effect.succeed("failed");
  const ok = (reply: ConsoleReply) => reply.status >= 200 && reply.status < 300;
  return console_
    .request({ method: "DELETE", path: `/api/v1/deploys/${encodeURIComponent(slug)}` })
    .pipe(
      Effect.flatMap((reply) =>
        ok(reply)
          ? Effect.succeed("removed" as const)
          : console_
              .request({
                method: "PUT",
                path: `/api/v1/deploys/${encodeURIComponent(slug)}/password`,
                body: { password: randomBytes(24).toString("base64url") },
              })
              .pipe(
                Effect.map((locked) => (ok(locked) ? ("locked" as const) : ("failed" as const))),
              ),
      ),
      Effect.orElseSucceed(() => "failed" as const),
    );
}

/**
 * After `site_publish` / `report_publish` with people: the list as hosting
 * confirmed it (its publish answer, or the site's access read back). Not
 * confirmed: the page may be open to anyone. A site this call created is
 * closed then (`closeUnconfirmedSite`); an existing one is the person's to
 * decide, so the agent tells them.
 */
export function confirmSitePeople(
  deps: UnoWorkToolDeps,
  site: {
    readonly slug: string;
    readonly url: string;
    readonly access?:
      | {
          readonly mode: string;
          readonly emails?: ReadonlyArray<string>;
          readonly domains?: ReadonlyArray<string>;
        }
      | undefined;
  },
  options: {
    readonly createdNow: boolean;
    readonly fail: (message: string) => UnoWorkToolError;
    /** The lists to show when hosting confirmed the mode but a read of them failed. */
    readonly known?: SharePeople | undefined;
    /** A site this call created was closed (or couldn't be): for the reports registry. */
    readonly onClosed?: (closed: "removed" | "locked" | "failed") => Effect.Effect<void>;
  },
): Effect.Effect<SharePeople, UnoWorkToolError> {
  const { fail } = options;
  const answered = site.access;
  const listsOf = (view: {
    readonly emails?: ReadonlyArray<string>;
    readonly domains?: ReadonlyArray<string>;
  }): SharePeople | null =>
    view.emails !== undefined &&
    view.domains !== undefined &&
    view.emails.length + view.domains.length > 0
      ? { emails: view.emails, domains: view.domains }
      : null;
  // A read can fail once on a busy console: one more try before deciding.
  const read = readSiteAccess(deps, site.slug, fail).pipe(
    Effect.catch(() => readSiteAccess(deps, site.slug, fail)),
    Effect.map((view): SiteAccessView | null => view),
    Effect.orElseSucceed(() => null),
  );
  if (answered?.mode === "people") {
    const lists = listsOf(answered);
    if (lists !== null) return Effect.succeed(lists);
    // The publish answer already said "people": a read is only for the lists,
    // and a failed one never takes the site down (review 18.12).
    return read.pipe(
      Effect.map(
        (view): SharePeople =>
          (view?.mode === "people" ? listsOf(view) : null) ??
          options.known ?? { emails: [], domains: [] },
      ),
    );
  }
  return read.pipe(
    Effect.map((view): SharePeople | null => (view?.mode === "people" ? view : null)),
    Effect.flatMap((people) => {
      if (people !== null) return Effect.succeed<SharePeople>(people);
      if (!options.createdNow) {
        return Effect.fail(
          fail(
            `${site.url} went up, but Uno didn't confirm it opens only for these people: it may be open to anyone. Tell the person right away; site_unpublish takes it down. Don't retry with a password instead.`,
          ),
        );
      }
      return closeUnconfirmedSite(deps, site.slug).pipe(
        Effect.tap((closed) => options.onClosed?.(closed) ?? Effect.void),
        Effect.flatMap((closed) =>
          Effect.fail(
            fail(
              closed === "failed"
                ? `${site.url} went up, but Uno didn't confirm it opens only for these people, and it couldn't be closed: it may be open to anyone. Tell the person right away; site_unpublish takes it down.`
                : `Uno didn't confirm that ${site.url} opens only for these people, so it was ${closed === "removed" ? "taken down" : "closed to everyone"} at once. Nothing is shared: tell the person Uno can't limit pages to people yet.`,
            ),
          ),
        ),
      );
    }),
  );
}

/** What the tools need from tools.ts (passed in: no runtime import cycle). */
export interface SharePeopleToolKit {
  readonly fail: (message: string) => UnoWorkToolError;
  readonly slugArg: JsonSchema;
}

/** `add` / `remove` entries: a name before `@` is an address, anything else a domain. */
function entriesOf(args: Args, key: "add" | "remove") {
  return parseShareEntries(strings(args, key).join(","));
}

const changes = (args: Args) => ({
  replaceList: namesPeople(args),
  add: strings(args, "add").length > 0,
  remove: strings(args, "remove").length > 0,
  everyone: args["everyone"] === true,
});

/** What `site_set_access` asks for: read, change the list, or open the site to everyone. */
function siteAccessPlan(args: Args): "read" | "everyone" | "change" | { readonly problem: string } {
  const asked = changes(args);
  if (asked.everyone) {
    return asked.replaceList || asked.add || asked.remove
      ? { problem: "Pass either everyone: true or changes to the list, not both." }
      : "everyone";
  }
  if (asked.replaceList && (asked.add || asked.remove)) {
    return {
      problem:
        "Pass either the whole list (emails/domains with replace: true) or add/remove, not both.",
    };
  }
  if (!asked.replaceList && !asked.add && !asked.remove) {
    return args["replace"] === true
      ? { problem: "replace: true needs the whole new list in emails/domains." }
      : "read";
  }
  return "change";
}

/** `PATCH …/access`: the entries to add and remove, normalized. */
function patchBody(args: Args) {
  const add = entriesOf(args, "add");
  const remove = entriesOf(args, "remove");
  return {
    add_emails: [...add.emails],
    add_domains: [...add.domains],
    remove_emails: [...remove.emails],
    remove_domains: [...remove.domains],
  };
}

/** A console with PUT but without PATCH …/access (the router's 404/405, a computer's route list). */
function patchUnsupported(reply: ConsoleReply): boolean {
  if (reply.status === 405) return true;
  if (reply.status === 404) return errorCode(reply.body) !== "NOT_FOUND";
  return reply.status === 403 && errorCode(reply.body) === "WORK_MACHINE_ROUTE_RESTRICTED";
}

/** A domain among the entries this call would let in: a whole company. */
const addsDomain = (args: Args) =>
  strings(args, "domains").length > 0 || entriesOf(args, "add").domains.length > 0;

export function sharePeopleTools(kit: SharePeopleToolKit): ReadonlyArray<UnoWorkTool> {
  const { fail } = kit;
  const inputSchema: ObjectSchema = {
    type: "object",
    properties: {
      slug: kit.slugArg,
      add: {
        type: "array",
        maxItems: 200,
        items: { type: "string", minLength: 3, maxLength: 254 },
        description:
          'Let these in too, keeping everyone already on the list: addresses ("bob@acme.com") or company domains ("acme.com").',
      },
      remove: {
        type: "array",
        maxItems: 200,
        items: { type: "string", minLength: 3, maxLength: 254 },
        description: "Take these addresses or domains off the list; everyone else keeps access.",
      },
      ...PEOPLE_ARG_SCHEMA,
      replace: {
        type: "boolean",
        description:
          "With emails/domains on a site that already has a list: true replaces the whole list (whoever isn't in the new one loses access). Only when the person asked for a new list.",
      },
      everyone: {
        type: "boolean",
        description:
          "true drops the list: the site opens for everyone with the link. Always asks the person.",
      },
    },
    required: ["slug"],
    additionalProperties: false,
  };
  const siteUrl = (args: Args) =>
    liveSiteUrl(undefined, typeof args["slug"] === "string" ? args["slug"] : "");
  const slugOf = (args: Args) => String(args["slug"]);
  const notConnected = () =>
    fail(
      "This computer isn't connected to an Uno account, so sites can't be changed from here. Tell the person to sign in to Uno in Settings, Uno account.",
    );
  /** The list after this call; or why there is none. */
  const nextList = (
    args: Args,
    current: SiteAccessView,
  ): Effect.Effect<
    { readonly people: SharePeople; readonly notListed: ReadonlyArray<string> },
    UnoWorkToolError
  > =>
    Effect.gen(function* () {
      if (namesPeople(args)) {
        if (current.mode === "people" && args["replace"] !== true) {
          return yield* fail(
            `“${slugOf(args)}” already opens for ${describeList(current)}. To let someone in too, use add; to take someone off, remove. Replace the whole list (replace: true) only when the person asked for a new list.`,
          );
        }
        const people = yield* peopleOfArgs(args, { password: false, fail });
        return { people: people!, notListed: [] };
      }
      const add = entriesOf(args, "add");
      const remove = entriesOf(args, "remove");
      const bad = [...add.invalid, ...remove.invalid];
      if (bad.length > 0) {
        return yield* fail(
          `${bad.map((entry) => `“${entry}”`).join(", ")} isn't an email address or a domain like acme.com. Nothing was changed.`,
        );
      }
      const base: SharePeople = current.mode === "people" ? current : { emails: [], domains: [] };
      if (current.mode !== "people" && remove.emails.length + remove.domains.length > 0) {
        return yield* fail(
          `“${slugOf(args)}” has no list of people (it opens ${current.mode === "password" ? "by its password" : "for everyone"}): nobody to remove. Nothing was changed.`,
        );
      }
      const notListed = [
        ...remove.emails.filter((email) => !base.emails.includes(email)),
        ...remove.domains.filter((domain) => !base.domains.includes(domain)),
      ];
      const checked = normalizeSharePeople({
        emails: [...base.emails, ...add.emails].filter((email) => !remove.emails.includes(email)),
        domains: [...base.domains, ...add.domains].filter(
          (domain) => !remove.domains.includes(domain),
        ),
      });
      if (!checked.ok) {
        const empty =
          base.emails.length + base.domains.length > 0 &&
          add.emails.length + add.domains.length === 0;
        return yield* fail(
          empty
            ? "That would leave nobody on the list. To open the site to everyone, pass everyone: true (it asks the person); to take it down, site_unpublish. Nothing was changed."
            : `${checked.problem} Nothing was changed.`,
        );
      }
      return { people: checked.people, notListed };
    });

  return [
    {
      name: "site_set_access",
      group: "sites",
      description: `Who can open an already published site or report. With only \`slug\`: who opens it now (everyone, a password, or the list of people). To let someone in or take someone off, use \`add\` / \`remove\` (addresses or company domains) — the rest of the list stays; that is how "add Bob to the site" works, never a replacement. \`emails\` / \`domains\` set the whole list on a site without one (it replaces a password); on a site that has a list they replace it only with \`replace: true\`, when the person asked for a new list. \`everyone: true\` drops the list. ${PEOPLE_RULE} For a site you are publishing now, pass emails/domains to site_publish instead. Reading and taking people off run at once; a new person on a site that already has a list, any domain, and everyone: true wait for the person's Allow.`,
      inputSchema,
      level: (args) => {
        const plan = siteAccessPlan(args);
        if (plan === "everyone") return "sensitive";
        if (plan === "change" && addsDomain(args)) return "sensitive";
        return "safe";
      },
      levelNow: (deps, args) =>
        Effect.gen(function* () {
          const plan = siteAccessPlan(args);
          if (plan !== "change") return null;
          const add = entriesOf(args, "add");
          const next: SharePeople = namesPeople(args)
            ? { emails: strings(args, "emails"), domains: strings(args, "domains") }
            : { emails: add.emails, domains: add.domains };
          const named = normalizeSharePeople(next);
          if (!named.ok && next.emails.length + next.domains.length > 0) return null;
          if (next.emails.length + next.domains.length === 0) return null; // only removing
          const probe = yield* probeSiteAccess(deps, slugOf(args));
          // A whole new list on a site that has one without replace: true is refused in run.
          if (namesPeople(args) && args["replace"] !== true && probe.kind === "site") {
            if (probe.view.mode === "people") return null;
          }
          return wideningLevel(probe, named.ok ? named.people : next, `“${slugOf(args)}”`);
        }),
      approvalTitle: (args) => {
        const plan = siteAccessPlan(args);
        const slug = slugOf(args);
        if (plan === "everyone") return `Open site “${slug}” to everyone`;
        if (strings(args, "add").length > 0) {
          const add = entriesOf(args, "add");
          return `Let ${describeList(add) || "more people"} open site “${slug}”`;
        }
        if (namesPeople(args)) {
          return `Only ${describePeopleArgs(args)} can open site “${slug}”`;
        }
        return `Change who can open site “${slug}”`;
      },
      approvalDetail: (args) =>
        siteAccessPlan(args) === "everyone"
          ? `${siteUrl(args)} · anyone with the link can open it`
          : `${siteUrl(args)} · they sign in with their email`,
      run: (deps, args) =>
        Effect.gen(function* () {
          const slug = slugOf(args);
          const plan = siteAccessPlan(args);
          if (typeof plan === "object") return yield* fail(plan.problem);
          if (!deps.console) return yield* notConnected();
          if (plan === "everyone") {
            const reply = yield* deps.console.request({ method: "DELETE", path: sitePath(slug) });
            yield* accessReply(reply, slug, "DELETE", fail);
            return {
              slug,
              url: siteUrl(args),
              access: "public",
              note: "Anyone with the link can open the site now.",
            };
          }
          const current = yield* readSiteAccess(deps, slug, fail);
          if (plan === "read") {
            return {
              slug,
              url: siteUrl(args),
              access: current.mode,
              ...(current.mode === "people"
                ? { emails: [...current.emails], domains: [...current.domains] }
                : {}),
              note:
                current.mode === "people"
                  ? "Only these people open it (they sign in with their email). To let someone in or take someone off: add / remove."
                  : current.mode === "password"
                    ? "It opens with its password (site_open_link makes a link that opens it)."
                    : "Anyone with the link can open it.",
            };
          }
          const { people, notListed } = yield* nextList(args, current);
          const notListedNote =
            notListed.length > 0
              ? `${notListed.join(", ")} ${notListed.length === 1 ? "wasn't" : "weren't"} on the list.`
              : null;
          // The same people: nothing to send (every change of the list signs its guests out).
          if (current.mode === "people" && sameSharePeople(current, people)) {
            return {
              slug,
              url: siteUrl(args),
              ...peopleResult(current),
              changed: false,
              note: [notListedNote, "Nothing changed: the list is already this."]
                .filter(Boolean)
                .join(" "),
            };
          }
          // add / remove go as a change (PATCH: merged by hosting in one
          // transaction, so a list edited elsewhere meanwhile isn't lost);
          // a console without PATCH gets the whole list computed here (PUT).
          const console_ = deps.console;
          const put = () =>
            console_
              .request({
                method: "PUT",
                path: sitePath(slug),
                body: { emails: people.emails, domains: people.domains },
              })
              .pipe(Effect.flatMap((reply) => accessReply(reply, slug, "PUT", fail)));
          // A site without a list takes one only by PUT (PATCH there is 409
          // PEOPLE_ACCESS_OFF): the list computed above, whole.
          const view =
            namesPeople(args) || current.mode !== "people"
              ? yield* put()
              : yield* console_
                  .request({ method: "PATCH", path: sitePath(slug), body: patchBody(args) })
                  .pipe(
                    Effect.flatMap((reply) => {
                      if (patchUnsupported(reply)) return put();
                      // The list was dropped between the read and this change.
                      if (reply.status === 409 && errorCode(reply.body) === "PEOPLE_ACCESS_OFF") {
                        return Effect.fail(
                          fail(
                            `“${slug}” no longer has a list of people: it was changed somewhere else just now. Nothing was changed. Look again (site_set_access with only slug) and tell the person what you see before changing anything.`,
                          ),
                        );
                      }
                      return accessReply(reply, slug, "PATCH", fail);
                    }),
                  );
          if (view.mode !== "people") {
            return yield* fail(
              `Uno didn't confirm that “${slug}” opens only for these people (it says ${view.mode}). Don't tell the person it does.`,
            );
          }
          const shared = peopleResult(view);
          return {
            slug,
            url: siteUrl(args),
            ...shared,
            note: [shared.note, notListedNote].filter(Boolean).join(" "),
            ...(view.replacedPassword || current.mode === "password"
              ? { replacedPassword: true, passwordNote: PASSWORD_REPLACED_NOTE }
              : {}),
          };
        }),
    },
  ];
}

/** `site_set_password` hit a site open to listed people (409 `PEOPLE_ACCESS_ON`). */
export const PEOPLE_ACCESS_ON_MESSAGE =
  "This site opens only for a list of people (they sign in with their email), so it has no password and nothing was changed. If the person asked for a password instead of the list, call site_set_password again with replacePeople: true (it asks the person; the site stays closed throughout). Never drop the list first: that would open the site to everyone.";

/** `site_set_password replacePeople: true` on a console that can't swap in one step yet. */
export const PEOPLE_TO_PASSWORD_UNSUPPORTED_MESSAGE =
  "Uno can't switch a site from its list of people to a password in one step yet. Nothing was changed: the site still opens only for its people. Don't drop the list first (the site would be open to everyone for a moment); tell the person it isn't possible yet.";

/** `site_set_password remove: true` on a site open to listed people. */
export const PEOPLE_NO_PASSWORD_NOTE =
  "This site opens only for its list of people, so it has no password to remove and nothing was changed. It is not open to everyone; site_set_access shows or changes the list.";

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
