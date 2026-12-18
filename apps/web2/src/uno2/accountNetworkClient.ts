/**
 * The account's network in the Uno console (Network spec 14.12, stage 1b):
 * the account's Uno addresses (`GET /api/v1/exit-ip`), its own SOCKS5 / HTTP
 * proxies (`/api/v1/proxies`) and which exit each cloud computer uses
 * (`PUT /api/v1/boxes/{id}/exit-ip`, `PUT /api/v1/boxes/{id}/egress-proxy`).
 *
 Work reaches the console through `/_account`, and its allowlist (fishcode
 * `workInterfaceAllowed`) lets these routes through only once stage 1b's
 * backend change is out. Until then the console answers 403 NOT_ALLOWED: that
 * reads as "not open" — `null` — and Settings → Network shows what this
 * computer's daemon knows (stage 1a), never an error over the screen.
 * `ACCOUNT_NETWORK_ROUTES_OPEN` turns the whole thing off if ever needed.
 *
 * The console speaks snake_case; answers are read leniently (a field added
 * later is ignored, a missing one gets its empty value). Never a proxy's
 * login or password: the console does not return them.
 *
 * @module uno2/accountNetworkClient
 */
import {
  AccountHttpError,
  AccountSignInRequiredError,
  AccountUnavailableError,
  accountRequest,
} from "../account/unoAccount";

/** Ask the console at all (stage 1b). A refusal still falls back to 1a. */
export const ACCOUNT_NETWORK_ROUTES_OPEN = true;

/** One computer on an address (`addresses[].computers`). */
export interface AccountAddressComputer {
  readonly id: number;
  readonly name: string;
}

/** One of the account's Uno addresses. */
export interface AccountAddress {
  readonly id: number;
  readonly country: string;
  readonly countryName: string;
  readonly city: string;
  readonly ip: string;
  /** "AS3320 Deutsche Telekom" — who the address belongs to. */
  readonly network: string;
  /** on · down · ordering. */
  readonly state: string;
  readonly computers: ReadonlyArray<AccountAddressComputer>;
  readonly changeAllowed: boolean;
  readonly nextChangeAt: string | null;
  readonly pendingCountry: string;
}

/** One cloud computer's line: which exit it uses now. */
export interface AccountExitComputer {
  readonly id: number;
  readonly name: string;
  /** 0 — not on a Uno address. */
  readonly addressId: number;
  /** clean · datacenter · none · custom (one of the account's proxies). */
  readonly currentExit: string;
  readonly country: string;
  readonly ip: string;
  /** On `custom`: which proxy (read from `/boxes/{id}/egress-proxy`); null — unknown. */
  readonly proxyId: number | null;
}

export interface AccountCountry {
  readonly code: string;
  readonly name: string;
  readonly available: boolean;
}

/** `GET /api/v1/exit-ip`, the parts Settings → Network reads. */
export interface AccountExitIp {
  readonly enabled: boolean;
  readonly available: boolean;
  /** "account": addresses are shared by the account's computers; "computer": one each. */
  readonly model: string;
  /** "offline" — a computer whose exit stops goes offline, not around it. */
  readonly failMode: string;
  readonly included: number;
  readonly held: number;
  readonly addresses: ReadonlyArray<AccountAddress>;
  readonly computers: ReadonlyArray<AccountExitComputer>;
  readonly countries: ReadonlyArray<AccountCountry>;
}

/** One of the account's own proxies (`GET /api/v1/proxies`). */
export interface AccountProxy {
  readonly id: number;
  readonly name: string;
  /** socks5 · http */
  readonly kind: string;
  readonly host: string;
  readonly port: number;
  readonly country: string;
  readonly exitIp: string;
  readonly checkOk: boolean | null;
  readonly checkError: string;
  readonly checkedAt: string | null;
}

/** What 1b adds to the screen, read in one go. */
export interface AccountNetworkSnapshot {
  readonly exitIp: AccountExitIp | null;
  readonly proxies: ReadonlyArray<AccountProxy>;
  /** The proxies list didn't come (refused or failed): empty means "not known", not "none". */
  readonly proxiesFailed?: boolean;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const int = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const dateOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

export function parseAccountExitIp(raw: unknown): AccountExitIp {
  const r = record(raw);
  return {
    enabled: r["enabled"] === true,
    available: r["available"] === true,
    model: text(r["model"]),
    failMode: text(r["fail_mode"]),
    included: int(r["included"]),
    held: int(r["held"]),
    addresses: list(r["addresses"])
      .map((entry) => {
        const a = record(entry);
        return {
          id: int(a["id"]),
          country: text(a["country"]).toUpperCase(),
          countryName: text(a["country_name"]),
          city: text(a["city"]),
          ip: text(a["exit_ip"]),
          network: text(a["network"]),
          state: text(a["state"]),
          computers: list(a["computers"])
            .map((c) => ({ id: int(record(c)["id"]), name: text(record(c)["name"]) }))
            .filter((c) => c.id > 0),
          changeAllowed: a["change_allowed"] === true,
          nextChangeAt: dateOrNull(a["next_change_at"]),
          pendingCountry: text(a["pending_country"]),
        } satisfies AccountAddress;
      })
      .filter((a) => a.id > 0),
    computers: list(r["computers"])
      .map((entry) => {
        const c = record(entry);
        return {
          id: int(c["id"]),
          name: text(c["name"]),
          addressId: int(c["address_id"]),
          currentExit: text(c["current_exit"]),
          country: text(c["country"]).toUpperCase(),
          ip: text(c["exit_ip"]),
          proxyId: null,
        } satisfies AccountExitComputer;
      })
      .filter((c) => c.id > 0),
    countries: list(r["countries"])
      .map((entry) => {
        const c = record(entry);
        return {
          code: text(c["code"]).toUpperCase(),
          name: text(c["name"]),
          available: c["available"] === true,
        } satisfies AccountCountry;
      })
      .filter((c) => c.code.length > 0),
  };
}

export function parseAccountProxies(raw: unknown): ReadonlyArray<AccountProxy> {
  return list(record(raw)["proxies"])
    .map((entry) => {
      const p = record(entry);
      return {
        id: int(p["id"]),
        name: text(p["name"]),
        kind: text(p["kind"]),
        host: text(p["host"]),
        port: int(p["port"]),
        country: text(p["country"]).toUpperCase(),
        exitIp: text(p["exit_ip"]),
        checkOk: typeof p["check_ok"] === "boolean" ? p["check_ok"] : null,
        checkError: text(p["check_error"]),
        checkedAt: dateOrNull(p["checked_at"]),
      } satisfies AccountProxy;
    })
    .filter((p) => p.id > 0);
}

/** The allowlist (or the feature, or no sign-in) says no: not an error for the screen. */
function closed(error: unknown): boolean {
  if (error instanceof AccountSignInRequiredError || error instanceof AccountUnavailableError) {
    return true;
  }
  return error instanceof AccountHttpError && [403, 404, 405].includes(error.status);
}

/** Which of the account's proxies a computer on `custom` goes through. */
async function proxyIdOf(boxId: number): Promise<number | null> {
  try {
    const answer = record(await accountRequest("GET", `/api/v1/boxes/${boxId}/egress-proxy`));
    const id = int(record(answer["proxy"])["id"]);
    return id > 0 ? id : null;
  } catch {
    return null;
  }
}

/**
 * Everything 1b shows, or `null` while the routes are closed (1a) or the
 * console refuses them. Other failures throw. Either way the screen falls back
 * to what this computer knows and says the account's part didn't load — a
 * refusal is never read as "the account has no addresses".
 */
export async function loadAccountNetwork(): Promise<AccountNetworkSnapshot | null> {
  if (!ACCOUNT_NETWORK_ROUTES_OPEN) return null;
  try {
    let proxiesFailed = false;
    const [exitIp, proxies] = await Promise.all([
      accountRequest("GET", "/api/v1/exit-ip"),
      // The addresses can still be shown; the screen says the proxies didn't load.
      accountRequest("GET", "/api/v1/proxies").catch(() => {
        proxiesFailed = true;
        return { proxies: [] };
      }),
    ]);
    const parsed = parseAccountExitIp(exitIp);
    const computers = await Promise.all(
      parsed.computers.map(async (computer) =>
        computer.currentExit === "custom"
          ? { ...computer, proxyId: await proxyIdOf(computer.id) }
          : computer,
      ),
    );
    return {
      exitIp: { ...parsed, computers },
      proxies: parseAccountProxies(proxies),
      ...(proxiesFailed ? { proxiesFailed: true } : {}),
    };
  } catch (error) {
    if (closed(error)) return null;
    throw error;
  }
}

/** A cloud computer onto a Uno address in that country, or (`null`) the data center. */
export async function setComputerAddress(boxId: number, country: string | null): Promise<void> {
  await accountRequest(
    "PUT",
    `/api/v1/boxes/${boxId}/exit-ip`,
    country ? { enabled: true, country } : { enabled: false },
  );
}

/** A cloud computer onto one of the account's proxies, or (`null`) off it. */
export async function setComputerProxy(boxId: number, proxyId: number | null): Promise<void> {
  await accountRequest("PUT", `/api/v1/boxes/${boxId}/egress-proxy`, { proxy_id: proxyId });
}

/** Another country or a new IP for an address (once per 30 days). */
export async function replaceAddress(addressId: number, country?: string): Promise<void> {
  await accountRequest(
    "POST",
    `/api/v1/exit-ip/addresses/${addressId}/replace`,
    country ? { country } : {},
  );
}

export interface AccountProxyInput {
  /** The console requires one; Work sends "host:port". */
  readonly name: string;
  readonly kind: "socks5" | "http";
  readonly host: string;
  readonly port: number;
  readonly username?: string;
  readonly password?: string;
}

/** Save a proxy to the account (the console checks it at once). */
export async function addAccountProxy(input: AccountProxyInput): Promise<AccountProxy | null> {
  const answer = await accountRequest("POST", "/api/v1/proxies", input);
  return parseAccountProxies({ proxies: [record(answer)["proxy"] ?? answer] })[0] ?? null;
}

export async function removeAccountProxy(proxyId: number): Promise<void> {
  await accountRequest("DELETE", `/api/v1/proxies/${proxyId}`);
}

export async function checkAccountProxy(proxyId: number): Promise<AccountProxy | null> {
  const answer = await accountRequest("POST", `/api/v1/proxies/${proxyId}/check`);
  return parseAccountProxies({ proxies: [record(answer)["proxy"] ?? answer] })[0] ?? null;
}
