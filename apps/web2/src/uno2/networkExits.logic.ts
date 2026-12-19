/**
 * Settings → Network in Work 2.0 (Misha 14.12: "везде, где есть менеджмент
 * network, он сделан странно — там машины, а не сеть"): the account's exits
 * to the internet as ONE list, whatever they are inside — Uno addresses
 * (clean), the Uno data center, the person's own proxies and WireGuard /
 * AmneziaWG configs, a cloud computer used as an exit. Everything is on
 * Automatic until somebody picks otherwise; one sentence says where things go
 * out. Spec: `strategy/uno-2.0/NETWORK_ACCOUNT_EXITS_SPEC.md`.
 *
 * Kept free of React: the screen, the Home widget line and the tests read the
 * same model.
 *
 * Sources:
 * - this computer's daemon (`/api/manager/network`, `NetworkState`) — stage
 *   1a: Uno addresses as the console reports them, cloud computers set up as
 *   exits, and this computer's own proxy and configs;
 * - the console's `/exit-ip` and `/proxies` (`AccountNetworkSnapshot`) —
 *   stage 1b: live addresses with who is on them, the account's proxies,
 *   which exit each cloud computer uses. `null` while the console refuses
 *   (its allowlist not opened yet): the screen is 1a then; when present it
 *   replaces the daemon's Uno addresses.
 *
 * Also here: recognising what the person pasted or dropped into Add exit.
 *
 * @module uno2/networkExits.logic
 */
import {
  NETWORK_EXTRA_PROXY_EXIT_PREFIX,
  NETWORK_PROXY_EXIT_ID,
  type NetworkAddressType,
  type NetworkChangeInput,
  type NetworkComputer,
  type NetworkExit,
  type NetworkLinkProtocol,
  type NetworkProxyInput,
  type NetworkProxyScheme,
  type NetworkState,
} from "@t3tools/contracts";

import type {
  AccountExitComputer,
  AccountNetworkSnapshot,
  AccountProxy,
} from "./accountNetworkClient";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type ExitKind = "uno_clean" | "uno_datacenter" | "own_proxy" | "own_tunnel" | "computer";
export type ExitState = "ready" | "setting_up" | "down" | "asleep";
/** What carries it, for the details only. */
export type ExitType = NetworkProxyScheme | "wireguard" | "amneziawg" | NetworkLinkProtocol;
/** What a pasted config or share link is: what the daemon's `importConfig` takes. */
export type ConfigType = "wireguard" | "amneziawg" | NetworkLinkProtocol;

const LINK_TYPES: ReadonlySet<string> = new Set(["vless", "hysteria2", "shadowsocks", "trojan"]);

/** A share link (VLESS, Hysteria2, Shadowsocks, Trojan), not a wg-quick config. */
export function isLinkType(type: string | null | undefined): type is NetworkLinkProtocol {
  return type != null && LINK_TYPES.has(type);
}

export interface ExitUser {
  readonly id: string;
  readonly name: string;
}

export interface ExitCheck {
  readonly ok: boolean;
  readonly ip: string | null;
  readonly country: string | null;
  readonly latencyMs: number | null;
  readonly reason: string | null;
  readonly at: string | null;
}

/** How to act on an exit: which source owns it. */
export type ExitRef =
  /** One of this computer's daemon (`local` — its own proxy or config). */
  | { readonly source: "daemon"; readonly daemonExitId: string; readonly local: boolean }
  /** 1b: one of the account's Uno addresses. */
  | { readonly source: "account-address"; readonly addressId: number; readonly country: string }
  /** 1b: one of the account's own proxies. */
  | { readonly source: "account-proxy"; readonly proxyId: number }
  | { readonly source: "datacenter" };

export interface NetworkExitView {
  readonly id: string;
  readonly kind: ExitKind;
  readonly label: string;
  readonly country: string | null;
  readonly city: string | null;
  readonly ip: string | null;
  /** Who owns the address, for sites ("AS3320 Deutsche Telekom"); 1b. */
  readonly network: string | null;
  readonly addressType: NetworkAddressType;
  readonly state: ExitState;
  /** null — the whole account; a name — it lives on that computer only. */
  readonly onlyOn: string | null;
  /**
   * This computer's daemon checks it on demand, used or not (configs and share
   * links; a daemon that takes links does). Proxies are always checkable.
   */
  readonly checkable?: boolean;
  /** Who goes out through it now; null — not known yet (1a, Uno addresses). */
  readonly usedBy: ReadonlyArray<ExitUser> | null;
  /** Computers offline because it stopped (fail-closed). */
  readonly offline: ReadonlyArray<ExitUser>;
  readonly type: ExitType | null;
  readonly latencyMs: number | null;
  readonly check: ExitCheck | null;
  /** One sentence worth saying in the details ("Needs an update of Uno Work"). */
  readonly note: string | null;
  /** 1b: Change country / New IP. */
  readonly change: { readonly allowed: boolean; readonly nextAt: string | null } | null;
  readonly ref: ExitRef;
  /** The data center when nothing else is listed: everything goes out through it. */
  readonly usedByEverything?: boolean;
}

export interface ExitOption {
  readonly value: string;
  readonly label: string;
}

/** "Who uses what": a computer (later bots and AI connections) and its exit. */
export interface NetworkAssignment {
  readonly id: string;
  readonly name: string;
  readonly kind: NetworkComputer["kind"];
  /** The computer this screen talks to. */
  readonly current: boolean;
  /** A cloud computer the console can switch (stage 1b); null — not one. */
  readonly boxId: number | null;
  /** An exit id, or `AUTOMATIC`. */
  readonly value: string;
  readonly valueLabel: string;
  /** null — can't be changed from here yet (shown, not picked). */
  readonly options: ReadonlyArray<ExitOption> | null;
  readonly note: string | null;
}

export interface NetworkAlert {
  readonly exitId: string;
  readonly label: string;
  readonly offline: number;
  /** The screen's headline: "Germany isn't answering. …" */
  readonly headline: string;
  /** Home's Resources line: "Germany exit is down · 2 computers offline". */
  readonly widgetLine: string;
}

export interface NetworkModel {
  /** This computer's Uno Work can manage its network (the daemon has the route). */
  readonly available: boolean;
  readonly exits: ReadonlyArray<NetworkExitView>;
  readonly headline: string;
  readonly alert: NetworkAlert | null;
  readonly assignments: ReadonlyArray<NetworkAssignment>;
  /** How many things don't use Automatic. */
  readonly overrides: number;
  /** Add exit can take a proxy / a WireGuard config on this computer. */
  readonly canAddProxy: boolean;
  readonly canAddConfig: boolean;
  /** Add exit can take VLESS / Hysteria2 / Shadowsocks / Trojan links (this computer's daemon says which). */
  readonly canAddLinks: boolean;
  /** This computer's name, for "Works on … only". */
  readonly thisComputer: string;
  /** The daemon keeps one proxy: a new one replaces it. */
  readonly savedProxy: string | null;
  /** Stage 1b is open: proxies are saved to the account, computers can be switched. */
  readonly accountOpen: boolean;
  /** Countries an address can move to (1b). */
  readonly countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  /**
   * The account answered, has no Uno addresses and its plan includes none:
   * say once that clean ones come with paid plans. Never when the answer
   * didn't come (`loadIssue`).
   */
  readonly offerClean: boolean;
  /**
   * The account's part didn't load (refused, failed, signed out): "addresses"
   * — and no Uno address is known from this computer either; "proxies" — the
   * addresses are known, the account's proxies aren't. null — nothing missing
   * (or still loading).
   */
  readonly loadIssue: "addresses" | "proxies" | null;
}

/** How the account's part (stage 1b) went. */
export type AccountLoad = "ok" | "loading" | "failed";

export const AUTOMATIC = "automatic";
export const DATACENTER_EXIT_ID = "dc";
const CONFIG_PREFIX = "config-";
/** The daemon's id of this computer's primary proxy (`NETWORK_PROXY_EXIT_ID`). */
const DAEMON_PROXY_ID = NETWORK_PROXY_EXIT_ID;
const EXTRA_PROXY_PREFIX = NETWORK_EXTRA_PROXY_EXIT_PREFIX;

const regionNames =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

/** "Germany" from "DE"; title-cases non-ISO names like "US VIRGINIA"; null when empty. */
export function countryLabel(code: string | null | undefined): string | null {
  const trimmed = code?.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    try {
      return regionNames?.of(trimmed.toUpperCase()) ?? trimmed.toUpperCase();
    } catch {
      return trimmed.toUpperCase();
    }
  }
  if (trimmed === trimmed.toUpperCase()) {
    return trimmed
      .toLowerCase()
      .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
      .replace(/\bUs\b/g, "US")
      .replace(/\bUk\b/g, "UK");
  }
  return trimmed;
}

export function isLocalDaemonExit(id: string | null | undefined): boolean {
  return (
    id === DAEMON_PROXY_ID ||
    (id?.startsWith(EXTRA_PROXY_PREFIX) ?? false) ||
    (id?.startsWith(CONFIG_PREFIX) ?? false)
  );
}

/** What `POST /api/manager/network` change removes a local daemon exit, or null if not local. */
export function daemonRemoveChange(exit: NetworkExitView): NetworkChangeInput | null {
  if (exit.ref.source !== "daemon" || !exit.ref.local) return null;
  if (exit.kind === "own_proxy" && exit.id === DAEMON_PROXY_ID) {
    return { proxy: null };
  }
  return { removeExitId: exit.id };
}

/** Which `exitId` to pass to `POST /api/manager/network/check` for a daemon exit, or null. */
export function daemonCheckExitId(exit: NetworkExitView): string | null {
  if (exit.ref.source !== "daemon") return null;
  if (exit.kind === "own_proxy") return exit.id;
  if (exit.kind === "own_tunnel" && exit.checkable) return exit.id;
  return null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "uno-work" / "2 computers": who is offline — by name, never "this computer" (a browser has none). */
function offlineWords(users: ReadonlyArray<ExitUser>): string {
  if (users.length === 1) return users[0]!.name;
  return plural(users.length, "computer", "computers");
}

/** The exit this computer goes out through now (its own, or the account's), or null. */
function effectiveDaemonExit(daemon: NetworkState | null): string | null {
  if (!daemon?.available || !daemon.enabled) return null;
  return daemon.exitId;
}

function daemonCheck(daemon: NetworkState): ExitCheck | null {
  const check = daemon.proxy?.check;
  if (!check) return null;
  return check.status === "ok"
    ? {
        ok: true,
        ip: check.ip,
        country: check.country,
        latencyMs: check.latencyMs,
        reason: null,
        at: check.at,
      }
    : { ok: false, ip: null, country: null, latencyMs: null, reason: check.reason, at: check.at };
}

function accountExitState(exit: NetworkExit): ExitState {
  const note = exit.note ?? "";
  if (/asleep|waking/i.test(note)) return "asleep";
  if (/setting it up|sets it up/i.test(note)) return "setting_up";
  return exit.online ? "ready" : "down";
}

/** The daemon's exits, as the account's list. */
function daemonExits(
  daemon: NetworkState,
  thisComputer: ExitUser,
  replaceUno: boolean,
): NetworkExitView[] {
  const effective = effectiveDaemonExit(daemon);
  const out: NetworkExitView[] = [];
  for (const exit of daemon.exits) {
    const inUse = exit.id === effective;
    const offline: ExitUser[] =
      inUse && daemon.status === "down"
        ? exit.kind === "proxy" || exit.kind === "config"
          ? [thisComputer]
          : daemon.computers
              .filter((c) => c.status === "down")
              .map((c) => ({ id: c.id, name: c.current ? thisComputer.name : c.name }))
        : [];
    const usersOfAccountExit = (): ExitUser[] =>
      daemon.computers
        .filter((c) => c.status === "on" || c.status === "connecting" || c.status === "down")
        .map((c) => ({ id: c.id, name: c.current ? thisComputer.name : c.name }));
    const base = {
      id: exit.id,
      label: exit.label,
      country: exit.country,
      city: exit.city,
      ip: exit.address,
      network: null,
      addressType: exit.addressType,
      latencyMs: exit.latencyMs,
      change: null,
      offline,
      ref: { source: "daemon", daemonExitId: exit.id, local: isLocalDaemonExit(exit.id) },
    } as const;
    switch (exit.kind) {
      case "uno": {
        // The console lists them but can't switch to them yet ("Coming soon"):
        // shown as the account's addresses, never with a "soon" badge.
        if (replaceUno) break;
        out.push({
          ...base,
          kind: "uno_clean",
          addressType: "clean",
          state: inUse && daemon.status === "down" ? "down" : exit.address ? "ready" : "setting_up",
          onlyOn: null,
          usedBy: inUse ? usersOfAccountExit() : null,
          type: null,
          check: null,
          note: null,
        });
        break;
      }
      case "computer":
      case "server": {
        // Every cloud computer can become an exit; only those that are one show.
        if (!inUse && !exit.address) break;
        out.push({
          ...base,
          kind: "computer",
          state: inUse
            ? daemon.status === "down"
              ? "down"
              : daemon.status === "connecting"
                ? "setting_up"
                : "ready"
            : accountExitState(exit),
          onlyOn: null,
          usedBy: inUse ? usersOfAccountExit() : [],
          type: null,
          check: null,
          note: exit.online ? null : (exit.note ?? null),
        });
        break;
      }
      case "config": {
        const carrier = exit.linkProtocol ?? exit.protocols[0];
        const type: ExitType =
          carrier === "amneziawg" || isLinkType(carrier) ? carrier : "wireguard";
        // The daemon keeps each config's last check (its own, used or not).
        const failed = !inUse && !exit.online;
        out.push({
          ...base,
          kind: "own_tunnel",
          state: inUse
            ? daemon.status === "down"
              ? "down"
              : daemon.status === "connecting"
                ? "setting_up"
                : "ready"
            : failed
              ? "down"
              : "ready",
          onlyOn: thisComputer.name,
          usedBy: inUse ? [thisComputer] : [],
          type,
          checkable: (daemon.linkProtocols?.length ?? 0) > 0,
          check: exit.address
            ? {
                ok: true,
                ip: exit.address,
                country: exit.country,
                latencyMs: exit.latencyMs,
                reason: null,
                at: null,
              }
            : failed
              ? {
                  ok: false,
                  ip: null,
                  country: null,
                  latencyMs: null,
                  reason: "Didn't answer the last check.",
                  at: null,
                }
              : null,
          note: exit.note ? `Needs an update of Uno Work on ${thisComputer.name}` : null,
        });
        break;
      }
      case "proxy": {
        const isPrimaryProxy = exit.id === DAEMON_PROXY_ID;
        const check: ExitCheck | null = isPrimaryProxy
          ? daemonCheck(daemon)
          : exit.address
            ? {
                ok: true,
                ip: exit.address,
                country: exit.country,
                latencyMs: exit.latencyMs,
                reason: null,
                at: null,
              }
            : !exit.online
              ? {
                  ok: false,
                  ip: null,
                  country: null,
                  latencyMs: null,
                  reason: "Didn't answer the last check.",
                  at: null,
                }
              : null;
        const type: ExitType | null =
          exit.proxyScheme ?? (isPrimaryProxy ? (daemon.proxy?.scheme ?? null) : null);
        out.push({
          ...base,
          kind: "own_proxy",
          state:
            inUse && daemon.status === "connecting"
              ? "setting_up"
              : (inUse && daemon.status === "down") || (check && !check.ok) || !exit.online
                ? "down"
                : "ready",
          onlyOn: thisComputer.name,
          usedBy: inUse ? [thisComputer] : [],
          type,
          check,
          note: null,
        });
        break;
      }
    }
  }
  return out;
}

/** 1b: the console's live addresses and the account's proxies. */
function accountExits(snapshot: AccountNetworkSnapshot): NetworkExitView[] {
  const out: NetworkExitView[] = [];
  for (const address of snapshot.exitIp?.addresses ?? []) {
    const users = address.computers.map((c) => ({ id: `box-${c.id}`, name: c.name }));
    const down = address.state === "down";
    out.push({
      id: `uno-${address.id}`,
      kind: "uno_clean",
      label: address.countryName || countryLabel(address.country) || "Uno address",
      country: address.country || null,
      city: address.city || null,
      ip: address.ip || null,
      network: address.network || null,
      addressType: "clean",
      state: down ? "down" : address.state === "ordering" || !address.ip ? "setting_up" : "ready",
      onlyOn: null,
      usedBy: users,
      offline: down ? users : [],
      type: null,
      latencyMs: null,
      check: null,
      note: address.pendingCountry
        ? `Moving to ${countryLabel(address.pendingCountry) ?? address.pendingCountry}…`
        : null,
      change: { allowed: address.changeAllowed, nextAt: address.nextChangeAt },
      ref: { source: "account-address", addressId: address.id, country: address.country },
    });
  }
  for (const proxy of snapshot.proxies) out.push(accountProxyExit(proxy, snapshot));
  return out;
}

function accountProxyExit(proxy: AccountProxy, snapshot: AccountNetworkSnapshot): NetworkExitView {
  const users = (snapshot.exitIp?.computers ?? [])
    .filter((c) => c.currentExit === "custom" && c.proxyId === proxy.id)
    .map((c) => ({ id: `box-${c.id}`, name: c.name }));
  const failed = proxy.checkOk === false;
  return {
    id: `proxy:${proxy.id}`,
    kind: "own_proxy",
    label: exitDisplayName(proxy.name) || `${proxy.host}:${proxy.port}`,
    country: proxy.country || null,
    city: null,
    ip: proxy.exitIp || null,
    network: null,
    addressType: "unknown",
    state: failed ? "down" : "ready",
    onlyOn: null,
    usedBy: users,
    offline: failed ? users : [],
    type: proxy.kind === "socks5" ? "socks5" : proxy.kind === "https" ? "https" : "http",
    latencyMs: null,
    check:
      proxy.checkOk === null
        ? null
        : {
            ok: proxy.checkOk,
            ip: proxy.exitIp || null,
            country: proxy.country || null,
            latencyMs: null,
            reason: proxy.checkError || null,
            at: proxy.checkedAt,
          },
    note: null,
    change: null,
    ref: { source: "account-proxy", proxyId: proxy.id },
  };
}

/** The Uno data center: what a cloud computer uses without a Uno address. */
function datacenterExit(snapshot: AccountNetworkSnapshot | null): NetworkExitView {
  const users = snapshot?.exitIp
    ? snapshot.exitIp.computers
        .filter((c) => c.addressId === 0 && c.currentExit !== "custom")
        .map((c) => ({ id: `box-${c.id}`, name: c.name }))
    : null;
  return {
    id: DATACENTER_EXIT_ID,
    kind: "uno_datacenter",
    label: "Uno data center",
    country: null,
    city: null,
    ip: null,
    network: null,
    addressType: "datacenter",
    state: "ready",
    onlyOn: null,
    usedBy: users,
    offline: [],
    type: null,
    latencyMs: null,
    check: null,
    note: null,
    change: null,
    ref: { source: "datacenter" },
  };
}

const EXIT_ORDER: Record<ExitKind, number> = {
  uno_clean: 0,
  uno_datacenter: 1,
  own_tunnel: 2,
  own_proxy: 3,
  computer: 4,
};

function thisComputerOf(daemon: NetworkState | null): ExitUser {
  const current = daemon?.computers.find((c) => c.current);
  return { id: current?.id ?? "this", name: current?.name ?? "your computer" };
}

/** The sentence on top of the screen. */
export function automaticHeadline(
  exits: ReadonlyArray<NetworkExitView>,
  overrides: number,
): string {
  const uno = exits.filter((exit) => exit.kind === "uno_clean");
  let base: string;
  // Says whose way online it is from the first words (Misha 14.12: "Exit — exit of what?").
  const who = "Your computers, bots and AI go online through";
  if (uno.length === 0) {
    base = `${who} the Uno data center.`;
  } else if (uno.length === 1) {
    const clean = uno[0]!;
    const cleanUnused =
      !clean.usedByEverything && clean.usedBy !== null && clean.usedBy.length === 0;
    const dcUsed = exits.some(
      (exit) => exit.kind === "uno_datacenter" && (exit.usedBy?.length ?? 0) > 0,
    );
    // As it is now (night QA 18.12): "Germany is ready to use" beside a
    // Germany row that says "Not used" read like a contradiction.
    base = cleanUnused && dcUsed ? `${who} the Uno data center.` : `${who} ${clean.label}.`;
  } else {
    const busiest = uno
      .filter((exit) => (exit.usedBy?.length ?? 0) > 0)
      .toSorted((a, b) => (b.usedBy?.length ?? 0) - (a.usedBy?.length ?? 0))[0];
    base = busiest ? `${who} Uno addresses, mostly ${busiest.label}.` : `${who} Uno addresses.`;
  }
  if (overrides === 0) return base;
  return `${base} ${overrides === 1 ? "1 thing uses another exit." : `${overrides} things use other exits.`}`;
}

/** The exit that stopped with something on it, worst first. */
function alertOf(exits: ReadonlyArray<NetworkExitView>): NetworkAlert | null {
  const down = exits
    .filter((exit) => exit.state === "down" && exit.offline.length > 0)
    .toSorted((a, b) => b.offline.length - a.offline.length)[0];
  if (!down) return null;
  const who = offlineWords(down.offline);
  const one = down.offline.length === 1;
  const other = exits.find(
    (exit) => exit.kind === "uno_clean" && exit.id !== down.id && exit.state === "ready",
  );
  return {
    exitId: down.id,
    label: down.label,
    offline: down.offline.length,
    headline:
      `${down.label} isn't answering. ${one ? `${who} is` : "Computers on it are"} offline until it's back.` +
      (other && down.ref.source === "account-address"
        ? ` You can move them to ${other.label}.`
        : ""),
    widgetLine: `${down.label} exit is down · ${who} offline`,
  };
}

export function exitStatusWords(exit: NetworkExitView): string {
  switch (exit.state) {
    case "down":
      return exit.offline.length > 0
        ? `Not answering · ${plural(exit.offline.length, "computer", "computers")} offline`
        : "Not answering";
    case "setting_up":
      return "Setting up…";
    case "asleep":
      return "Asleep";
    default:
      return usageWords(exit);
  }
}

/** "3 computers" / "uno-work" / "Not used"; "" when not known yet. Names, never "this computer". */
export function usageWords(exit: NetworkExitView): string {
  if (exit.usedByEverything) return "Used by everything";
  if (exit.usedBy === null) return "";
  if (exit.usedBy.length === 0) return "Not used";
  if (exit.usedBy.length === 1) return exit.usedBy[0]!.name;
  return plural(exit.usedBy.length, "computer", "computers");
}

/** The middle column: the address sites see, or where it lives. */
export function exitWhereWords(exit: NetworkExitView): string {
  if (exit.kind === "uno_datacenter") return "Per computer";
  if (exit.onlyOn) return exit.ip ?? `On ${exit.onlyOn}`;
  return exit.ip ?? exit.city ?? "";
}

/**
 * The badge next to an exit's name: "Clean" / "Datacenter"; for an address
 * Uno can't classify, its state now: "Not answering" while it is down (QA
 * 14.12: never "Working" next to a red "Not answering"), "Working" (and its
 * country) once a check passed, else "Not checked".
 */
export function addressBadgeWords(exit: NetworkExitView): string {
  if (badgeSaysDown(exit)) return "Not answering";
  if (exit.addressType !== "unknown" || !exit.check?.ok) return ADDRESS_BADGE[exit.addressType];
  const country = countryLabel(exit.check.country ?? exit.country);
  const named = country !== null && exit.label.toLowerCase().includes(country.toLowerCase());
  // An exit nothing uses has no "Working" to report (night QA 18.12): no badge,
  // or just the country when the name doesn't say it.
  if (isUnusedExit(exit)) return named || !country ? "" : country;
  if (named) return "Working";
  return country ? `Working · ${country}` : "Working";
}

function isUnusedExit(exit: NetworkExitView): boolean {
  return !exit.usedByEverything && exit.usedBy !== null && exit.usedBy.length === 0;
}

/**
 * A proxy's name as the person sees it: the provider's "(ISP #6)" numbering is
 * for their dashboard, not for us ("Germany (ISP #6)" → "Germany").
 */
export function exitDisplayName(name: string): string {
  return name.replace(/\s*\(?\bISP\s*#\s*\d+\)?/gi, "").replace(/\s{2,}/g, " ").trim();
}

/** The badge itself carries the outage: an unclassified address that is down now. */
export function badgeSaysDown(exit: NetworkExitView): boolean {
  return exit.addressType === "unknown" && exit.state === "down";
}

/** Next to a "Not answering" badge: the country it was in, as plain words; else "". */
export function addressBadgeCaption(exit: NetworkExitView): string {
  if (!badgeSaysDown(exit)) return "";
  return countryLabel(exit.check?.country ?? exit.country) ?? "";
}

/**
 * The status column of the exits list: as `exitStatusWords`, but when the
 * badge already says "Not answering" only what it means ("1 computer
 * offline") — one "Not answering" per row.
 */
export function exitRowStatusWords(exit: NetworkExitView): string {
  if (!badgeSaysDown(exit)) return exitStatusWords(exit);
  return exit.offline.length > 0
    ? `${plural(exit.offline.length, "computer", "computers")} offline`
    : "";
}

/** "Clean" / "Datacenter" / "Not checked". */
export const ADDRESS_BADGE: Record<NetworkAddressType, string> = {
  clean: "Clean",
  datacenter: "Datacenter",
  unknown: "Not checked",
};

export const EXIT_TYPE_LABEL: Record<ExitType, string> = {
  socks5: "SOCKS5",
  http: "HTTP",
  https: "HTTPS",
  wireguard: "WireGuard",
  amneziawg: "AmneziaWG",
  vless: "VLESS",
  hysteria2: "Hysteria2",
  shadowsocks: "Shadowsocks",
  trojan: "Trojan",
};

/** A cloud computer's exit in the console's terms (1b): `uno-<address>`, `proxy:<id>` or `dc`. */
function boxValue(computer: AccountExitComputer): string {
  if (computer.currentExit === "custom") {
    return computer.proxyId !== null ? `proxy:${computer.proxyId}` : "custom";
  }
  return computer.addressId > 0 ? `uno-${computer.addressId}` : DATACENTER_EXIT_ID;
}

/** What a cloud computer can be switched to from here (1b). */
function boxOptions(exits: ReadonlyArray<NetworkExitView>): ExitOption[] {
  const uno = exits.filter((exit) => exit.ref.source === "account-address");
  const sameName = (label: string) => uno.filter((exit) => exit.label === label).length > 1;
  return [
    ...uno.map((exit) => ({
      value: exit.id,
      label: sameName(exit.label) && exit.ip ? `${exit.label} · ${exit.ip}` : exit.label,
    })),
    { value: DATACENTER_EXIT_ID, label: "Uno data center" },
    ...exits
      .filter((exit) => exit.ref.source === "account-proxy")
      .map((exit) => ({ value: exit.id, label: exit.label })),
  ];
}

function labelOf(options: ReadonlyArray<ExitOption>, value: string): string {
  if (value === "custom") return "Your proxy";
  return options.find((option) => option.value === value)?.label ?? "Automatic";
}

function assignmentsOf(
  daemon: NetworkState | null,
  account: AccountNetworkSnapshot | null,
  exits: ReadonlyArray<NetworkExitView>,
  thisComputer: ExitUser,
): NetworkAssignment[] {
  const boxes = account?.exitIp?.computers ?? [];
  const fromBoxes = boxes.length > 0 ? boxOptions(exits) : [];
  const out: NetworkAssignment[] = [];
  const effective = effectiveDaemonExit(daemon);
  const effectiveExit = effective ? exits.find((exit) => exit.id === effective) : undefined;
  const local = exits.filter((exit) => exit.ref.source === "daemon" && exit.ref.local);
  const localOptions = local.map((exit) => ({ value: exit.id, label: exit.label }));
  const matched = new Set<number>();

  for (const computer of daemon?.computers ?? []) {
    const box = boxes.find(
      (b) => b.name === (computer.current ? thisComputer.name : computer.name),
    );
    if (box && computer.kind === "cloud") matched.add(box.id);
    const note =
      computer.status === "down"
        ? "Offline until its exit answers"
        : computer.status === "asleep"
          ? "Asleep"
          : null;
    if (computer.current) {
      if (box && computer.kind === "cloud") {
        // A cloud computer: the console's exits, plus its own proxy / configs.
        const options = [...fromBoxes, ...localOptions];
        const value = isLocalDaemonExit(effective) ? effective! : boxValue(box);
        out.push({
          id: computer.id,
          name: thisComputer.name,
          kind: computer.kind,
          current: true,
          boxId: box.id,
          value,
          valueLabel: labelOf(options, value),
          options,
          note,
        });
        continue;
      }
      const options: ExitOption[] = [{ value: AUTOMATIC, label: "Automatic" }, ...localOptions];
      // The account's exit on now (a cloud computer as an exit): shown as chosen, not offered.
      if (effectiveExit && !isLocalDaemonExit(effective)) {
        options.push({ value: effectiveExit.id, label: effectiveExit.label });
      }
      const value = effective && effectiveExit ? effective : AUTOMATIC;
      out.push({
        id: computer.id,
        name: thisComputer.name,
        kind: computer.kind,
        current: true,
        boxId: null,
        value,
        valueLabel: labelOf(options, value),
        options: options.length > 1 ? options : null,
        note: computer.status === "down" ? "Offline until its exit answers" : null,
      });
      continue;
    }
    if (box && computer.kind === "cloud") continue; // listed below, from the console
    out.push({
      id: computer.id,
      name: computer.name,
      kind: computer.kind,
      current: false,
      boxId: null,
      value: AUTOMATIC,
      valueLabel: "Automatic",
      options: null,
      note,
    });
  }
  for (const box of boxes) {
    if (matched.has(box.id) && out.some((a) => a.boxId === box.id)) continue;
    const value = boxValue(box);
    out.push({
      id: `box-${box.id}`,
      name: box.name,
      kind: "cloud",
      current: false,
      boxId: box.id,
      value,
      valueLabel: labelOf(fromBoxes, value),
      options: fromBoxes,
      note: null,
    });
  }
  return out;
}

/** Not the account's usual way out: its own proxy, a config, a cloud computer as an exit. */
function isOverride(assignment: NetworkAssignment): boolean {
  if (assignment.value === AUTOMATIC) return false;
  if (assignment.boxId === null) return true;
  return !assignment.value.startsWith("uno-") && assignment.value !== DATACENTER_EXIT_ID;
}

/** One step to switch something's exit, in order. */
export type AssignStep =
  | {
      readonly kind: "daemon";
      readonly change: { readonly exitId: string } | { readonly enabled: false };
    }
  /** `country: null` — the data center (the address is let go). */
  | { readonly kind: "box-address"; readonly boxId: number; readonly country: string | null }
  | { readonly kind: "box-proxy"; readonly boxId: number; readonly proxyId: number | null };

/**
 * What it takes to put `assignment` on `value`: this computer's own exit via
 * its daemon; a cloud computer's via the console (1b), its own proxy taken off
 * before an address, the address let go before a proxy.
 */
export function planAssignment(
  assignment: NetworkAssignment,
  value: string,
  context: {
    readonly daemon: NetworkState | null;
    readonly exits: ReadonlyArray<NetworkExitView>;
  },
): ReadonlyArray<AssignStep> {
  if (value === assignment.value) return [];
  const daemon = context.daemon;
  if (isLocalDaemonExit(value) || value === AUTOMATIC) {
    if (!assignment.current || !daemon) return [];
    const change = daemonChangeFor(daemon, value);
    return change ? [{ kind: "daemon", change }] : [];
  }
  const boxId = assignment.boxId;
  if (boxId === null) return [];
  const steps: AssignStep[] = [];
  if (assignment.current && daemon && isLocalDaemonExit(effectiveDaemonExit(daemon))) {
    steps.push({ kind: "daemon", change: { enabled: false } });
  }
  const onProxy = assignment.value.startsWith("proxy:") || assignment.value === "custom";
  const onAddress = assignment.value.startsWith("uno-");
  if (value.startsWith("proxy:")) {
    if (onAddress) steps.push({ kind: "box-address", boxId, country: null });
    steps.push({ kind: "box-proxy", boxId, proxyId: Number(value.slice("proxy:".length)) });
    return steps;
  }
  if (onProxy) steps.push({ kind: "box-proxy", boxId, proxyId: null });
  if (value === DATACENTER_EXIT_ID) {
    steps.push({ kind: "box-address", boxId, country: null });
    return steps;
  }
  const exit = context.exits.find((e) => e.id === value);
  if (exit?.ref.source !== "account-address") return [];
  steps.push({ kind: "box-address", boxId, country: exit.ref.country });
  return steps;
}

export function buildNetworkModel(input: {
  readonly daemon: NetworkState | null;
  readonly account: AccountNetworkSnapshot | null;
  /** Without a snapshot: "loading" while the query runs, else (default) "failed". */
  readonly accountLoad?: AccountLoad;
}): NetworkModel {
  // No snapshot is never "ok": a refusal reads as "not known", not as "none".
  const accountLoad: AccountLoad =
    input.account !== null ? "ok" : input.accountLoad === "loading" ? "loading" : "failed";
  const daemon = input.daemon?.available ? input.daemon : null;
  const thisComputer = thisComputerOf(daemon);
  const fromAccount = input.account ? accountExits(input.account) : [];
  const fromDaemon = daemon ? daemonExits(daemon, thisComputer, input.account !== null) : [];
  const listed = [...fromAccount, ...fromDaemon];
  const hasUno = listed.some((exit) => exit.kind === "uno_clean");
  // The data center is always there; listed on its own when it's all there is,
  // or (1b) when we know computers are on it.
  const dcBase = datacenterExit(input.account);
  const showDc = !hasUno || (dcBase.usedBy?.length ?? 0) > 0;
  // Nothing else to go out through, and the account said so: it's what everything uses.
  const dc: NetworkExitView =
    listed.length === 0 && accountLoad === "ok" && !input.account?.proxiesFailed
      ? { ...dcBase, usedByEverything: true }
      : dcBase;
  const exits = (showDc ? [...listed, dc] : listed).toSorted(
    (a, b) => EXIT_ORDER[a.kind] - EXIT_ORDER[b.kind],
  );
  const assignments = assignmentsOf(daemon, input.account, exits, thisComputer);
  const overrides = assignments.filter(isOverride).length;
  const alert = alertOf(exits);
  const loadIssue =
    accountLoad !== "failed" && !input.account?.proxiesFailed
      ? null
      : accountLoad === "failed" && !hasUno
        ? "addresses"
        : "proxies";
  const planHasNone = (input.account?.exitIp?.included ?? 0) === 0;
  return {
    available: daemon !== null,
    exits,
    headline:
      alert?.headline ??
      (loadIssue === "addresses"
        ? "Your exits to the internet."
        : automaticHeadline(exits, overrides)),
    alert,
    assignments,
    overrides,
    canAddProxy: daemon !== null || input.account !== null,
    canAddConfig: daemon?.canImport === true,
    canAddLinks: (daemon?.linkProtocols?.length ?? 0) > 0,
    thisComputer: thisComputer.name,
    savedProxy: daemon?.proxy ? `${daemon.proxy.host}:${daemon.proxy.port}` : null,
    offerClean: accountLoad === "ok" && !hasUno && planHasNone,
    loadIssue,
    accountOpen: input.account !== null,
    countries: (input.account?.exitIp?.countries ?? [])
      .filter((country) => country.available)
      .map((country) => ({ code: country.code, name: country.name || country.code })),
  };
}

/**
 * What to send the daemon so this computer uses `value` (an exit id or
 * Automatic). `null` — nothing to change.
 */
export function daemonChangeFor(
  daemon: NetworkState,
  value: string,
): { readonly exitId: string } | { readonly enabled: false } | null {
  const effective = effectiveDaemonExit(daemon);
  if (value === AUTOMATIC) {
    // Only this computer's own exit is turned off: the account's stays as it is.
    return isLocalDaemonExit(effective) ? { enabled: false } : null;
  }
  if (value === effective) return null;
  return isLocalDaemonExit(value) ? { exitId: value } : null;
}

/**
 * Adding an exit must not move anything. A daemon that takes `activate: false`
 * keeps this computer where it was; an older one switches to the config the
 * moment it is imported, and this puts it back. With `after` — null when
 * nothing moved.
 */
export function restoreAfterImport(
  before: NetworkState,
  after?: NetworkState,
): { readonly exitId: string } | { readonly enabled: false } | null {
  const effective = effectiveDaemonExit(before);
  if (after && effectiveDaemonExit(after) === effective) return null;
  return effective && isLocalDaemonExit(effective) ? { exitId: effective } : { enabled: false };
}

// ---------------------------------------------------------------------------
// Add exit: what was pasted or dropped
// ---------------------------------------------------------------------------

export type PastedExit =
  | { readonly kind: "empty" }
  | {
      readonly kind: "proxy";
      readonly proxy: NetworkProxyInput;
      /** No scheme in the text: HTTP was assumed; the person may switch to SOCKS5. */
      readonly guessed: boolean;
    }
  | {
      readonly kind: "config";
      /** A wg-quick config, or a share link (`vless://`, …) the daemon runs in sing-box. */
      readonly type: ConfigType;
      readonly conf: string;
      readonly label: string | null;
    }
  /** Recognised, coming later (Misha 14.12: "оставь на потом, добавь coming soon"): nothing is saved. */
  | { readonly kind: "unsupported"; readonly message: string }
  /** Not something Uno recognises, or broken. */
  | { readonly kind: "invalid"; readonly message: string };

const NOTHING_SAVED = "Nothing was saved.";

/** "VLESS Reality is coming soon. Nothing was saved." — one calm line. */
function unsupported(what: string): PastedExit {
  return { kind: "unsupported", message: `${what} is coming soon. ${NOTHING_SAVED}` };
}

/** Add exit's quiet line about going out through the person's own Mac. */
export const MAC_EXIT_SOON = "Going out through your Mac is coming soon.";

/** Share links this computer's daemon can run (its `linkProtocols` says which). */
const EXIT_LINKS: Record<string, NetworkLinkProtocol> = {
  vless: "vless",
  hysteria2: "hysteria2",
  hy2: "hysteria2",
  ss: "shadowsocks",
  trojan: "trojan",
};

/** Recognised, not run yet. */
const LINK_KINDS: Record<string, string> = {
  vmess: "VMess",
  ssr: "ShadowsocksR",
  hysteria: "Hysteria",
  tuic: "TUIC",
  anytls: "AnyTLS",
  wireguard: "A WireGuard link",
  wg: "A WireGuard link",
  vpn: "An Amnezia link",
  socks4: "SOCKS4",
  socks4a: "SOCKS4",
  ssh: "SSH",
};

const PROXY_SCHEMES: Record<string, NetworkProxyScheme> = {
  socks5: "socks5",
  socks5h: "socks5",
  socks: "socks5",
  http: "http",
  https: "https",
};

const DEFAULT_PORT: Record<NetworkProxyScheme, number> = { http: 80, https: 443, socks5: 1080 };

const AWG_KEYS = /^\s*(Jc|Jmin|Jmax|S1|S2|S3|S4|H1|H2|H3|H4|I1|I2|I3|I4|I5)\s*=/im;

/** The wg-quick name from a file name ("office.conf" → "office"). */
function labelFromFile(fileName: string | undefined): string | null {
  if (!fileName) return null;
  const base = fileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[a-z0-9]+$/i, "")
    .trim();
  return base ? base.slice(0, 64) : null;
}

function decode(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function validPort(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,5}$/.test(raw)) return null;
  const port = Number(raw);
  return port >= 1 && port <= 65_535 ? port : null;
}

function validHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(host);
}

function proxyOf(
  scheme: NetworkProxyScheme,
  host: string,
  port: number,
  username: string | undefined,
  password: string | undefined,
): NetworkProxyInput {
  const bare = host.replace(/^\[|\]$/g, "");
  return {
    scheme,
    host: bare,
    port,
    ...(username ? { username: username.slice(0, 255) } : {}),
    ...(username || password ? { password: (password ?? "").slice(0, 255) } : {}),
  };
}

const URL_RE =
  /^([a-z][a-z0-9+.-]*):\/\/(?:([^:@/\s]*)(?::([^@/\s]*))?@)?(\[[^\]]+\]|[^:/?#\s]+)(?::(\d+))?([/?#]\S*)?$/i;

function parseProxyLine(line: string): PastedExit | null {
  const url = URL_RE.exec(line);
  if (url) {
    const scheme = url[1]!.toLowerCase();
    const known = PROXY_SCHEMES[scheme];
    if (!known) return null;
    const rest = url[6] ?? "";
    // https://provider/sub/abc — a page or a subscription, not a proxy.
    if (rest && rest !== "/") return unsupported("A subscription link");
    const host = url[4]!;
    if (!validHost(host)) return { kind: "invalid", message: "This address has no valid host." };
    const port = url[5] === undefined ? DEFAULT_PORT[known] : validPort(url[5]);
    if (port === null) return { kind: "invalid", message: "The port must be 1–65535." };
    return {
      kind: "proxy",
      proxy: proxyOf(known, host, port, decode(url[2]), decode(url[3])),
      guessed: false,
    };
  }
  // user:pass@host:port
  const at = /^([^:@\s]+):([^@\s]*)@([^:@\s]+):(\d+)$/.exec(line);
  if (at && validHost(at[3]!) && validPort(at[4])) {
    return {
      kind: "proxy",
      proxy: proxyOf("http", at[3]!, validPort(at[4])!, at[1], at[2]),
      guessed: true,
    };
  }
  // host:port or host:port:user:pass (how proxy shops hand them out)
  const parts = line.split(":");
  if ((parts.length === 2 || parts.length === 4) && validHost(parts[0]!) && validPort(parts[1])) {
    return {
      kind: "proxy",
      proxy: proxyOf("http", parts[0]!, validPort(parts[1])!, parts[2], parts[3]),
      guessed: true,
    };
  }
  return null;
}

/**
 * What the person pasted (or the text of the file they dropped): a proxy, a
 * WireGuard / AmneziaWG config, something Uno recognises but can't use yet,
 * or nothing Uno knows.
 */
export function recognizeExit(raw: string, fileName?: string): PastedExit {
  const text = raw.replace(/^﻿/, "").trim();
  const file = fileName?.toLowerCase() ?? "";
  if (!text) return file.endsWith(".ovpn") ? unsupported("OpenVPN") : { kind: "empty" };

  if (/^\s*\[Interface\]/im.test(text)) {
    if (!/^\s*\[Peer\]/im.test(text)) {
      return {
        kind: "invalid",
        message: "This WireGuard config has no [Peer] part. Paste the whole file.",
      };
    }
    if (!/^\s*PrivateKey\s*=/im.test(text)) {
      return { kind: "invalid", message: "This WireGuard config has no PrivateKey." };
    }
    return {
      kind: "config",
      type: AWG_KEYS.test(text) ? "amneziawg" : "wireguard",
      conf: text,
      label: labelFromFile(fileName),
    };
  }
  if (
    file.endsWith(".ovpn") ||
    (/^\s*remote\s+\S+/im.test(text) && /^\s*(client|dev\s+tun|dev\s+tap|<ca>)/im.test(text))
  ) {
    return unsupported("OpenVPN");
  }
  if (text.startsWith("{") && /"(outbounds|inbounds)"/.test(text)) {
    return unsupported("A sing-box or Xray config");
  }
  if (/^\s*proxies\s*:/m.test(text) || /^\s*proxy-groups\s*:/m.test(text)) {
    return unsupported("A Clash config");
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(lines[0]!)?.[1]?.toLowerCase();
  const link = scheme ? EXIT_LINKS[scheme] : undefined;
  if (link) {
    if (lines.length > 1) {
      return { kind: "invalid", message: `Paste one link at a time. ${NOTHING_SAVED}` };
    }
    return { kind: "config", type: link, conf: lines[0]!, label: linkName(lines[0]!) };
  }
  if (scheme && LINK_KINDS[scheme]) return unsupported(LINK_KINDS[scheme]);

  const first = parseProxyLine(lines[0]!);
  if (first) {
    if (first.kind === "proxy" && lines.length > 1) {
      return {
        kind: "invalid",
        message: `That's ${lines.length} lines. Paste one proxy at a time. ${NOTHING_SAVED}`,
      };
    }
    return first;
  }
  return {
    kind: "invalid",
    message: `Uno doesn't recognise this. Paste a proxy address (socks5://…) or a WireGuard config. ${NOTHING_SAVED}`,
  };
}

/** The name a share link carries after `#` ("vless://…#Frankfurt" → "Frankfurt"), or null. */
function linkName(link: string): string | null {
  const hash = link.indexOf("#");
  if (hash < 0) return null;
  const name = (decode(link.slice(hash + 1)) ?? "").trim();
  return name ? name.slice(0, 64) : null;
}

/** "SOCKS5 · 203.0.113.9:1080" for the confirmation line. */
export function describePastedProxy(proxy: NetworkProxyInput): string {
  return `${EXIT_TYPE_LABEL[proxy.scheme]} · ${proxy.host}:${proxy.port}${proxy.username ? " · with login" : ""}`;
}

/** Files bigger than this are not configs: nothing is read. */
export const ADD_EXIT_FILE_MAX_BYTES = 64 * 1024;
