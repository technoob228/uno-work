/**
 * "Only specific people" (decision 18.12): a site, a report or an Uno Drive
 * link opens only for the listed emails and/or everyone with an email at a
 * company domain. The visitor signs in with Uno by that email (a code to the
 * inbox makes a free account: no Uno plan or payment needed); everyone else is
 * refused. Uno sends no invitations: the owner sends the link.
 *
 * One reading of the owner's list for the daemon (the agent's tools, the RPCs)
 * and the web (one field where `ana@acme.com, @acme.com` go together), so
 * both refuse the same entries before the console is asked. The console is
 * the judge (fishcode `feat/share-people-1218`); these checks only save a
 * round trip and say what to do in plain words.
 *
 * @module sharePeople
 */

/** Who can open a site: everyone, by its password, or the listed people. */
export type ShareAccessMode = "public" | "password" | "people";

/** At most this many addresses and domains per site or link (the console's limits). */
export const SHARE_PEOPLE_MAX_EMAILS = 200;
export const SHARE_PEOPLE_MAX_DOMAINS = 20;

export interface SharePeople {
  readonly emails: ReadonlyArray<string>;
  readonly domains: ReadonlyArray<string>;
}

/**
 * Domains of public mail services: a domain there is half the internet, so
 * it is refused as a domain (the console answers `PUBLIC_EMAIL_DOMAIN`);
 * single addresses on them are fine. Not exhaustive: the console's list wins.
 */
const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "web.de",
  "mail.com",
  "zoho.com",
  "yandex.ru",
  "yandex.com",
  "ya.ru",
  "mail.ru",
  "bk.ru",
  "list.ru",
  "inbox.ru",
  "rambler.ru",
  "qq.com",
  "163.com",
  "126.com",
  "tutanota.com",
  "fastmail.com",
  // Every Uno computer has a mailbox there (the agent's own): never a company.
  "uno4.me",
]);

/** After punycode: labels of a-z, 0-9 and inner hyphens, at least one dot. */
const DOMAIN_PATTERN =
  /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** What a domain may hold before punycode: letters of any script, digits, marks, dots, hyphens. */
const DOMAIN_INPUT = /^[\p{L}\p{N}\p{M}.-]+$/u;
/** The console refuses these in the part before `@` (fishcode `shareaccess.NormalizeEmail`). */
const EMAIL_LOCAL_FORBIDDEN = /[\s<>()[\],;:\\"]/u;

export function isPublicEmailDomain(domain: string): boolean {
  const normalized = normalizeShareDomain(domain);
  return PUBLIC_EMAIL_DOMAINS.has(normalized ?? domain.trim().toLowerCase().replace(/^@/, ""));
}

/** An internationalized domain → its punycode (`компания.рф` → `xn--….xn--p1ai`); null if it can't be one. */
function domainToAscii(domain: string): string | null {
  if ([...domain].every((char) => char.charCodeAt(0) < 128)) return domain;
  try {
    // The WHATWG URL parser applies IDNA (UTS #46), like the console's idna profile.
    return new URL(`http://${domain}/`).hostname;
  } catch {
    return null;
  }
}

/**
 * `@Acme.com` / `acme.com` → `acme.com`; `компания.рф` → its punycode; null
 * when it isn't a domain. The same rules as the console
 * (`shareaccess.NormalizeDomain`): lower case, IDN → punycode, at least one dot.
 */
export function normalizeShareDomain(raw: string): string | null {
  const domain = raw.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  if (domain === "" || domain.length > 253 || !DOMAIN_INPUT.test(domain)) return null;
  const ascii = domainToAscii(domain);
  return ascii !== null && DOMAIN_PATTERN.test(ascii) ? ascii : null;
}

/**
 * `Ana@Acme.com` → `ana@acme.com`; null when it isn't an email. As the
 * console (`shareaccess.NormalizeEmail`): exactly one `@`; the part before it
 * any script, up to 64 bytes, without spaces, brackets, commas, quotes or
 * dots at its ends; the domain as `normalizeShareDomain`.
 */
export function normalizeShareEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || email.split("@").length !== 2) return null;
  const at = email.indexOf("@");
  const local = email.slice(0, at);
  if (
    local === "" ||
    new TextEncoder().encode(local).length > 64 ||
    EMAIL_LOCAL_FORBIDDEN.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..")
  ) {
    return null;
  }
  const domain = normalizeShareDomain(email.slice(at + 1));
  return domain === null ? null : `${local}@${domain}`;
}

export interface ParsedShareEntries extends SharePeople {
  /** What was neither an email nor a domain, as typed. */
  readonly invalid: ReadonlyArray<string>;
}

/**
 * One field's text (`ana@acme.com, @acme.com; bob@x.io`) → addresses and
 * domains: an entry with a name before `@` is an email, `@acme.com` or a bare
 * `acme.com` a domain. Lowercased, without repeats.
 */
export function parseShareEntries(text: string): ParsedShareEntries {
  const emails: string[] = [];
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const entry = raw.trim().replace(/^<|>$/g, "");
    if (entry === "") continue;
    const at = entry.indexOf("@");
    if (at > 0) {
      const email = normalizeShareEmail(entry);
      if (email === null) invalid.push(raw.trim());
      else if (!emails.includes(email)) emails.push(email);
      continue;
    }
    const domain = normalizeShareDomain(entry);
    if (domain === null) invalid.push(raw.trim());
    else if (!domains.includes(domain)) domains.push(domain);
  }
  return { emails, domains, invalid };
}

/** Adds the entries of `text` to a list (the field's chips). */
export function addShareEntries(list: SharePeople, text: string): ParsedShareEntries {
  const parsed = parseShareEntries(text);
  return {
    emails: [...new Set([...list.emails, ...parsed.emails])],
    domains: [...new Set([...list.domains, ...parsed.domains])],
    invalid: parsed.invalid,
  };
}

/**
 * Lists given separately (the agent's `emails` and `domains`) → one clean
 * list, or what is wrong with it in words a person and a model can act on.
 */
export function normalizeSharePeople(input: {
  readonly emails?: ReadonlyArray<string>;
  readonly domains?: ReadonlyArray<string>;
}):
  | { readonly ok: true; readonly people: SharePeople }
  | { readonly ok: false; readonly problem: string } {
  const emails: string[] = [];
  const domains: string[] = [];
  for (const raw of input.emails ?? []) {
    const email = normalizeShareEmail(raw);
    if (email === null) return { ok: false, problem: `“${raw}” isn't an email address.` };
    if (!emails.includes(email)) emails.push(email);
  }
  for (const raw of input.domains ?? []) {
    if (raw.includes("@") && !raw.trim().startsWith("@")) {
      return {
        ok: false,
        problem: `“${raw}” is an address, not a domain: put it in emails.`,
      };
    }
    const domain = normalizeShareDomain(raw);
    if (domain === null) return { ok: false, problem: `“${raw}” isn't a domain like acme.com.` };
    if (!domains.includes(domain)) domains.push(domain);
  }
  const problem = sharePeopleProblem({ emails, domains });
  return problem === null ? { ok: true, people: { emails, domains } } : { ok: false, problem };
}

/**
 * Who `next` lets in that `current` didn't: addresses neither listed nor at
 * a listed domain, and new domains. Empty lists = it doesn't widen (the same
 * people or fewer). Both lists normalized. A wider circle on a resource that
 * is already limited to people always asks the person.
 */
export function addedSharePeople(current: SharePeople, next: SharePeople): SharePeople {
  const emails = new Set(current.emails);
  const domains = new Set(current.domains);
  return {
    emails: next.emails.filter(
      (email) => !emails.has(email) && !domains.has(email.slice(email.lastIndexOf("@") + 1)),
    ),
    domains: next.domains.filter((domain) => !domains.has(domain)),
  };
}

/** The same people in both lists, whatever the order (both normalized). */
export function sameSharePeople(a: SharePeople, b: SharePeople): boolean {
  const same = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) =>
    x.length === y.length && x.every((item) => y.includes(item));
  return same(a.emails, b.emails) && same(a.domains, b.domains);
}

/** Why the console would refuse this list; null when it is fine. */
export function sharePeopleProblem(people: SharePeople): string | null {
  if (people.emails.length === 0 && people.domains.length === 0) {
    return "Name at least one email address or company domain.";
  }
  if (people.emails.length > SHARE_PEOPLE_MAX_EMAILS) {
    return `At most ${SHARE_PEOPLE_MAX_EMAILS} addresses: use the company domain instead.`;
  }
  if (people.domains.length > SHARE_PEOPLE_MAX_DOMAINS) {
    return `At most ${SHARE_PEOPLE_MAX_DOMAINS} domains.`;
  }
  const open = people.domains.find(isPublicEmailDomain);
  if (open !== undefined) return publicDomainProblem(open);
  return null;
}

function publicDomainProblem(domain: string): string {
  return `${domain} is a public mail service, not a company: anyone can get an address there. List the people's addresses instead.`;
}

/** "3 people · acme.com", "ana@acme.com", "acme.com, beta.io" — who can open it. */
export function describeSharePeople(input: {
  readonly emailsCount: number;
  readonly emails?: ReadonlyArray<string>;
  readonly domains: ReadonlyArray<string>;
}): string {
  const parts: string[] = [];
  if (input.emailsCount === 1 && input.emails?.[0]) parts.push(input.emails[0]);
  else if (input.emailsCount > 0) {
    parts.push(`${input.emailsCount} ${input.emailsCount === 1 ? "person" : "people"}`);
  }
  if (input.domains.length > 0) {
    parts.push(
      input.domains.length <= 2
        ? input.domains.join(", ")
        : `${input.domains[0]} +${input.domains.length - 1}`,
    );
  }
  return parts.join(" · ");
}

/** The console's error code for a list → plain words with what to do; null: not one of these. */
export function sharePeopleErrorMessage(code: string, detail = ""): string | null {
  switch (code) {
    case "PUBLIC_EMAIL_DOMAIN": {
      const domain = /[a-z0-9.-]+\.[a-z]{2,}/i.exec(detail)?.[0];
      return domain
        ? publicDomainProblem(domain.toLowerCase())
        : "A public mail service (gmail.com, outlook.com…) can't be a domain: anyone can get an address there. List the people's addresses instead.";
    }
    case "EMPTY_ACCESS":
      return "Name at least one email address or company domain.";
    case "ACCESS_CONFLICT":
      return "A password and a list of people don't go together: pick one.";
    case "PEOPLE_ACCESS_ON":
      return "It opens only for a list of people now.";
    case "PEOPLE_ACCESS_OFF":
      return "It has no list of people right now (it was just changed somewhere else): look at who opens it and try again.";
    case "SHARE_PASSWORD_ON":
      return "This link has a password, so it can't get a list of people: make a new link for them.";
    case "TOO_MANY_EMAILS":
      return `At most ${SHARE_PEOPLE_MAX_EMAILS} addresses: use the company domain instead.`;
    case "TOO_MANY_DOMAINS":
      return `At most ${SHARE_PEOPLE_MAX_DOMAINS} domains.`;
    case "INVALID_EMAIL":
    case "INVALID_DOMAIN":
      return detail || "One of the addresses or domains isn't valid.";
  }
  return null;
}

/** The console's `{"mode","emails","domains"}` (GET/PUT …/access). */
export interface SiteAccessView extends SharePeople {
  readonly mode: ShareAccessMode;
  /** The PUT replaced the site's password. */
  readonly replacedPassword: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
}

export function parseShareAccessMode(value: unknown): ShareAccessMode | null {
  return value === "public" || value === "password" || value === "people" ? value : null;
}

export function parseSiteAccessView(raw: unknown): SiteAccessView | null {
  const body = record(raw);
  const mode = parseShareAccessMode(body["mode"]);
  if (mode === null) return null;
  return {
    mode,
    emails: stringList(body["emails"]),
    domains: stringList(body["domains"]),
    replacedPassword: body["replaced_password"] === true,
  };
}

/** `access` of a site in `GET /api/v1/work/sites`: `{mode, emails_count, domains}`. */
export function parseSiteAccessSummary(raw: unknown): {
  readonly mode: ShareAccessMode;
  readonly emailsCount: number;
  readonly domains: ReadonlyArray<string>;
} | null {
  const body = record(raw);
  const mode = parseShareAccessMode(body["mode"]);
  if (mode === null) return null;
  const count = body["emails_count"];
  return {
    mode,
    emailsCount: typeof count === "number" && Number.isFinite(count) ? Math.max(0, count) : 0,
    domains: stringList(body["domains"]),
  };
}
