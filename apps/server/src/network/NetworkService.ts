/**
 * Network on this computer's daemon (`/api/manager/network`, the sidebar's
 * shield). Three kinds of exits:
 *
 * - the person's own proxy (Misha, 26.11) — this computer's;
 * - an imported WireGuard / AmneziaWG config — this computer's;
 * - the account's exits from the console (Misha 12.11: one switch per
 *   account) — the person's cloud computers with Uno's gateway, later Uno's
 *   addresses. This device registers its own key at the exit; the private
 *   key never leaves the daemon.
 *
 * Tunnel exits run in uno-net (`tunnelRuntime.ts`), a child process; on a
 * Mac too, without the network extension (Misha 27.11: "now like this,
 * strict mode later"). Everything rides one local bridge
 * (`proxyBridge.ts`): every child started while Network is on gets it in its
 * environment (`proxyEnv.ts`), the bridge forwards to the proxy or to the
 * tunnel's SOCKS. Fail-closed at app level: the exit down → the bridge
 * answers 502, never direct. Apps that ignore proxy settings go direct
 * (`strict: false`) until the macOS extension / the node gateway.
 *
 * A local exit (proxy, config) on this computer wins over the account's
 * exit; off, this computer follows the account.
 *
 * Everything lives in the secret store as one record (0600, outside
 * settings.json): proxy login, configs, the device key, the bridge's token,
 * the last console state (so a restart with the console unreachable stays
 * in the tunnel — or offline — never direct). No secret reaches an answer,
 * a child's environment or a log (all registered with the log redaction).
 */
import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import * as OS from "node:os";
import { join } from "node:path";

import {
  NETWORK_EXTRA_PROXY_EXIT_PREFIX,
  NETWORK_LINK_PROTOCOLS,
  NETWORK_PROXY_EXIT_ID,
  PROVIDER_NETWORK_EXIT_DIRECT,
  PROVIDER_NETWORK_EXIT_INHERIT,
  type NetworkChangeInput,
  type NetworkComputer,
  type NetworkExit,
  type NetworkLinkProtocol,
  type NetworkProtocol,
  type NetworkProxyCheck,
  type NetworkProxyInput,
  type NetworkProxyScheme,
  type NetworkState,
  type NetworkStatus,
  type NetworkTransport,
} from "@t3tools/contracts";
import { Context, Effect, Layer, Scope } from "effect";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { registerKnownSecret } from "../secretRedaction.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";
import {
  type ConsoleNetworkClient,
  type ConsoleNetworkCredentials,
  ConsoleNetworkError,
  type ConsoleNetworkExit,
  type ConsoleNetworkState,
  makeConsoleNetworkClient,
  newDeviceKey,
  transportsFor,
} from "./consoleNetwork.ts";
import {
  type SingBoxOutbound,
  LINK_PROTOCOL_LABEL,
  exitLinkProtocolOf,
  parseExitLink,
  unsupportedLinkReason,
} from "./exitLinks.ts";
import { checkProxy } from "./exitTrace.ts";
import { type ProxyBridge, startProxyBridge } from "./proxyBridge.ts";
import type { UpstreamProxy } from "./proxyDial.ts";
import {
  alwaysDirectHosts,
  applyProxyEnvironment,
  type BrowserProxyFile,
  inheritedProxyEnvironment,
  browserProxyOf,
  normalizeSkipList,
  PROXY_ENV_NAMES,
  proxyEnvironment,
} from "./proxyEnv.ts";
import {
  type SingBoxInstallOptions,
  checkSingBoxOutbound,
  ensureSingBox,
  singBoxTarget,
  startSingBox,
} from "./singBox.ts";
import { TRANSPORT_LABEL, type TunnelRuntime, makeTunnelRuntime } from "./tunnelRuntime.ts";
import {
  type UnoNetConfig,
  type UnoNetTransport,
  findNativeBinary,
  parseConfWithUnoNet,
} from "./unoNet.ts";

export const NETWORK_SECRET_NAME = "network-proxy";
/**
 * In the state dir, for the desktop app's own browser panel (0.0.197): the
 * Electron sessions of the panel can't take the proxy from the environment,
 * so the desktop reads the bridge from here (`apps/desktop/src/browserProxy.ts`).
 * Present (0600) while the proxy is on; removed when off.
 */
export const BROWSER_PROXY_FILE = "browser-proxy.json";
/** While on, how often the exit is checked ("Sites see …"). */
export const NETWORK_RECHECK_MS = 3 * 60_000;
/** How often the account's Network is read from the console. */
export const NETWORK_ACCOUNT_REFRESH_MS = 60_000;
/** While an exit is being set up or wakes up, how often its key is offered again. */
export const NETWORK_PEER_RETRY_MS = 10_000;

/**
 * `NetworkLive.pending` values that mean "waiting for the exit", not a
 * refusal: Uno is setting it up, or the exit computer sleeps (the console
 * lets an exit sleep after 3 days without devices) and is waking up.
 */
export const PENDING_SETTING_UP = "setting up";
export const PENDING_WAKING = "waking";

/** A check of an exit this computer doesn't go out through: how long its engine may take to come up. */
const CHECK_ASIDE_TIMEOUT_MS = 25_000;

export const STRICT_MODE_NOTE =
  "Apps that ignore proxy settings go direct. Strict mode (everything or offline, incl. Docker) comes with the macOS extension.";

const CONFIG_EXIT_PREFIX = "config-";

interface StoredProxy {
  readonly scheme: NetworkProxyScheme;
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
  readonly password: string | null;
  readonly skip: ReadonlyArray<string>;
}

interface StoredExtraProxy {
  readonly id: string;
  readonly label: string;
  readonly proxy: StoredProxy;
  readonly check: NetworkProxyCheck | null;
}

interface StoredConfig {
  readonly id: string;
  readonly label: string;
  /**
   * The wg-quick text or the share link as the person gave it (holds its
   * private key / password).
   */
  readonly conf: string;
  /** WireGuard / AmneziaWG run in uno-net; share links in sing-box. */
  readonly protocol: "wireguard" | "amneziawg" | NetworkLinkProtocol;
  /** The last "Check" of it while this computer didn't go out through it. */
  readonly check?: NetworkProxyCheck | null;
}

const LINK_PROTOCOLS = new Set<string>(NETWORK_LINK_PROTOCOLS);
export const isLinkConfig = (config: Pick<StoredConfig, "protocol">): boolean =>
  LINK_PROTOCOLS.has(config.protocol);

/** The tunnel engines: uno-net for WireGuard / AmneziaWG, sing-box for share links. */
export type TunnelEngineKind = "uno-net" | "sing-box";

interface StoredPeer {
  readonly exitId: string;
  readonly publicKey: string;
  readonly transports: ReadonlyArray<UnoNetTransport>;
  readonly at: string;
}

interface StoredNetwork {
  readonly version: 2;
  /** A local exit (proxy, extra proxy, config) is on. */
  readonly enabled: boolean;
  /** Which local exit: "proxy", "proxy-…" or "config-…"; null — none chosen. */
  readonly exitId: string | null;
  readonly since: string | null;
  readonly proxy: StoredProxy | null;
  readonly check: NetworkProxyCheck | null;
  readonly proxies?: ReadonlyArray<StoredExtraProxy>;
  readonly bridge: { readonly token: string; readonly port: number };
  readonly configs: ReadonlyArray<StoredConfig>;
  readonly device: {
    readonly id: string;
    readonly privateKey: string;
    readonly publicKey: string;
  } | null;
  /** The account's Network as the console last said. */
  readonly account: ConsoleNetworkState | null;
  readonly peers: ReadonlyArray<StoredPeer>;
  /** "Sites see" through the tunnel, for the exit `tunnelCheckExit`. */
  readonly tunnelCheck: NetworkProxyCheck | null;
  readonly tunnelCheckExit: string | null;
}

interface StoredNetworkV1 {
  readonly version: 1;
  readonly enabled: boolean;
  readonly since: string | null;
  readonly proxy: StoredProxy | null;
  readonly check: NetworkProxyCheck | null;
  readonly bridge: { readonly token: string; readonly port: number };
}

export class NetworkInputError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "NetworkInputError";
  }
}

export interface NetworkComputerInfo {
  readonly id: string;
  readonly name: string;
  readonly kind: NetworkComputer["kind"];
}

/**
 * Per-connection proxy environment overlay returned by
 * {@link NetworkServiceShape.acquireExitEnvironment}.
 */
export interface NetworkExitEnvironment {
  /** Env vars to set on the child process (`HTTP_PROXY`, `HTTPS_PROXY`, …). */
  readonly set: Readonly<Record<string, string>>;
  /** Env var names to remove from the child process (e.g. `PROXY_ENV_NAMES` for `"direct"`). */
  readonly unset: ReadonlyArray<string>;
}

const EMPTY_EXIT_ENVIRONMENT: NetworkExitEnvironment = { set: {}, unset: [] };
const DIRECT_EXIT_ENVIRONMENT: NetworkExitEnvironment = { set: {}, unset: [...PROXY_ENV_NAMES] };

export interface NetworkServiceShape {
  readonly state: (computer: NetworkComputerInfo) => Effect.Effect<NetworkState>;
  readonly change: (
    input: NetworkChangeInput,
    computer: NetworkComputerInfo,
  ) => Effect.Effect<NetworkState, NetworkInputError>;
  /** The saved proxy, or one typed in the form (not saved; its password, else the saved one). */
  readonly check: (input: {
    readonly proxy?: NetworkProxyInput | undefined;
    /** A saved exit (proxy, config or link), on or not. */
    readonly exitId?: string | undefined;
  }) => Effect.Effect<NetworkProxyCheck, NetworkInputError>;
  /**
   * Acquire a scoped environment overlay for a provider connection's
   * `networkExitId` (`"inherit"` | `"direct"` | concrete Network exit id).
   *
   * Concrete exit ids pin traffic to a ref-counted local proxy bridge (and
   * tunnel runtime when needed), fail-closed (`502`) if the exit is unavailable.
   * Released automatically when the caller's `Scope` closes.
   */
  readonly acquireExitEnvironment: (
    exitId: string | undefined,
  ) => Effect.Effect<NetworkExitEnvironment, never, Scope.Scope>;
}

export class NetworkService extends Context.Service<NetworkService, NetworkServiceShape>()(
  "t3/network/NetworkService",
) {}

const HOST_PATTERN = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)$/;

/** The form's input as it will be stored; `saved` gives the password when the form left it out. */
export function normalizeProxyInput(
  input: NetworkProxyInput,
  saved: StoredProxy | null,
): StoredProxy {
  let host = input.host.trim();
  // "http://proxy.example:8080" pasted into the host field.
  const pasted = /^[a-z0-9]+:\/\/([^/]+?)(?::\d+)?\/?$/i.exec(host);
  if (pasted?.[1]) host = pasted[1];
  if (!HOST_PATTERN.test(host)) throw new NetworkInputError("Enter the proxy's host name or IP.");
  host = host.replace(/^\[|\]$/g, "");
  const skip = normalizeSkipList(input.skip ?? []);
  if ("invalid" in skip) {
    throw new NetworkInputError(`"${skip.invalid}" isn't a host, domain or IP range.`);
  }
  const username = input.username?.trim() ? input.username.trim() : null;
  const sameProxy =
    saved !== null &&
    saved.host === host &&
    saved.port === input.port &&
    saved.username === username;
  const password =
    input.password !== undefined
      ? input.password === ""
        ? null
        : input.password
      : sameProxy
        ? saved.password
        : null;
  return { scheme: input.scheme, host, port: input.port, username, password, skip: skip.skip };
}

const upstreamOf = (proxy: StoredProxy): UpstreamProxy => ({
  scheme: proxy.scheme,
  host: proxy.host,
  port: proxy.port,
  username: proxy.username,
  password: proxy.password,
});

/** Names a proxy exit for the bridge: changes when the proxy (or its login) does. */
function proxyKey(id: string, proxy: StoredProxy): string {
  return `proxy:${id}:${hashOf(JSON.stringify(proxy))}`;
}

function proxyLabel(proxy: StoredProxy): string {
  return proxy.host.includes(":") ? `[${proxy.host}]:${proxy.port}` : `${proxy.host}:${proxy.port}`;
}

/** Private keys inside a wg-quick text, or a share link's secrets (registered with the log redaction). */
export function confSecrets(conf: string): ReadonlyArray<string> {
  if (exitLinkProtocolOf(conf)) {
    const parsed = parseExitLink(conf);
    return parsed.ok ? parsed.link.secrets : [conf.trim()];
  }
  return [...conf.matchAll(/^\s*(?:PrivateKey|PresharedKey)\s*=\s*(\S+)\s*$/gim)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
}

/** What this computer goes out through right now. */
export type EffectiveExit =
  | { readonly kind: "proxy"; readonly id: string; readonly proxy: StoredProxy }
  | { readonly kind: "config"; readonly id: string; readonly config: StoredConfig }
  | {
      readonly kind: "account";
      readonly id: string;
      readonly exit: ConsoleNetworkExit | null;
    };

export function effectiveExit(stored: StoredNetwork): EffectiveExit | null {
  if (stored.enabled && stored.exitId === NETWORK_PROXY_EXIT_ID && stored.proxy) {
    return { kind: "proxy", id: NETWORK_PROXY_EXIT_ID, proxy: stored.proxy };
  }
  if (stored.enabled && stored.exitId?.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX)) {
    const extra = (stored.proxies ?? []).find((entry) => entry.id === stored.exitId);
    if (extra) return { kind: "proxy", id: extra.id, proxy: extra.proxy };
  }
  if (stored.enabled && stored.exitId?.startsWith(CONFIG_EXIT_PREFIX)) {
    const config = stored.configs.find((c) => c.id === stored.exitId);
    if (config) return { kind: "config", id: config.id, config };
  }
  const account = stored.account;
  if (account?.available && account.enabled && account.exitId) {
    const exit = account.exits.find((e) => e.id === account.exitId) ?? null;
    // A computer is never its own exit: it keeps its own connection.
    if (!exit?.self) return { kind: "account", id: account.exitId, exit };
  }
  return null;
}

/** Resolve any exit id (proxy, extra proxy, imported config, or account exit) regardless of global toggle. */
export function exitForId(stored: StoredNetwork, exitId: string): EffectiveExit | null {
  if (exitId === NETWORK_PROXY_EXIT_ID) {
    return stored.proxy ? { kind: "proxy", id: NETWORK_PROXY_EXIT_ID, proxy: stored.proxy } : null;
  }
  if (exitId.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX)) {
    const extra = (stored.proxies ?? []).find((entry) => entry.id === exitId);
    return extra ? { kind: "proxy", id: extra.id, proxy: extra.proxy } : null;
  }
  if (exitId.startsWith(CONFIG_EXIT_PREFIX)) {
    const config = stored.configs.find((c) => c.id === exitId);
    return config ? { kind: "config", id: config.id, config } : null;
  }
  const account = stored.account;
  const exit = account?.exits.find((e) => e.id === exitId) ?? null;
  if (exit) {
    // A computer is never its own exit.
    return exit.self ? null : { kind: "account", id: exit.id, exit };
  }
  if (stored.peers.some((p) => p.exitId === exitId)) {
    return { kind: "account", id: exitId, exit: null };
  }
  return null;
}

/** The account's exit this computer goes out through sleeps (as the console last said). */
export function chosenExitAsleep(stored: StoredNetwork): boolean {
  const effective = effectiveExit(stored);
  return effective?.kind === "account" && effective.exit?.state === "asleep";
}

export type TunnelPlan =
  | { readonly engine: "uno-net"; readonly config: UnoNetConfig; readonly key: string }
  | { readonly engine: "sing-box"; readonly config: SingBoxOutbound; readonly key: string };

/** The engine and its config for a tunnel exit; null with the sentence why it can't run. */
export function tunnelConfigFor(
  stored: StoredNetwork,
  effective: EffectiveExit,
): TunnelPlan | { readonly blocked: string } | null {
  if (effective.kind === "proxy") return null;
  if (effective.kind === "config") {
    const key = `${effective.id}:${effective.config.conf.length}:${hashOf(effective.config.conf)}`;
    if (isLinkConfig(effective.config)) {
      const parsed = parseExitLink(effective.config.conf);
      if (!parsed.ok) return { blocked: `This exit can't be used: ${parsed.reason}` };
      return { engine: "sing-box", config: parsed.link.outbound, key };
    }
    return { engine: "uno-net", config: { transports: [{ conf: effective.config.conf }] }, key };
  }
  const device = stored.device;
  const peer = device
    ? stored.peers.find((p) => p.exitId === effective.id && p.publicKey === device.publicKey)
    : undefined;
  if (!device || !peer) return { blocked: "pending" };
  const protocol = stored.account?.protocol ?? "auto";
  if (protocol === "openvpn") {
    return {
      blocked: "OpenVPN isn't available for this exit yet. Pick Auto, WireGuard or AmneziaWG.",
    };
  }
  const transports = transportsFor(peer.transports, protocol).map((t) => ({
    ...t,
    privateKey: device.privateKey,
  }));
  if (transports.length === 0) {
    return {
      blocked: `This exit doesn't carry ${protocol === "amneziawg" ? TRANSPORT_LABEL.amneziawg : TRANSPORT_LABEL.wireguard}. Pick Auto.`,
    };
  }
  return {
    engine: "uno-net",
    config: { transports },
    key: `${effective.id}:${protocol}:${hashOf(JSON.stringify(peer.transports))}`,
  };
}

function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function parseStored(bytes: Uint8Array | null): StoredNetwork | null {
  if (!bytes) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as StoredNetwork | StoredNetworkV1;
    if (!value?.bridge?.token) return null;
    if (value.version === 1) {
      return {
        ...emptyTunnelPart(),
        version: 2,
        enabled: value.enabled,
        exitId: value.proxy ? NETWORK_PROXY_EXIT_ID : null,
        since: value.since,
        proxy: value.proxy,
        check: value.check,
        bridge: value.bridge,
      };
    }
    if (value.version !== 2) return null;
    return { ...emptyTunnelPart(), ...value };
  } catch {
    return null;
  }
}

const emptyTunnelPart = () => ({
  proxies: [] as ReadonlyArray<StoredExtraProxy>,
  configs: [] as ReadonlyArray<StoredConfig>,
  device: null,
  account: null,
  peers: [] as ReadonlyArray<StoredPeer>,
  tunnelCheck: null,
  tunnelCheckExit: null,
});

/** The pieces of live state the answer needs besides the record. */
export interface NetworkLive {
  readonly checking: boolean;
  readonly direct: ReadonlyArray<string>;
  /** uno-net is installed here. */
  readonly engine: boolean;
  /** Share links this computer can run (sing-box has a build for it). */
  readonly linkProtocols?: ReadonlyArray<NetworkLinkProtocol>;
  readonly tunnel: {
    readonly status: NetworkStatus;
    readonly activeProtocol: NetworkTransport | null;
    readonly latencyMs: number | null;
    readonly since: string | null;
    readonly error: string | null;
  };
  /** Waiting for the exit (being set up) or refused: a sentence; null — nothing. */
  readonly pending: string | null;
}

function proxyCheckOf(stored: StoredNetwork, exitId: string): NetworkProxyCheck | null {
  if (exitId === NETWORK_PROXY_EXIT_ID) return stored.check;
  return (stored.proxies ?? []).find((entry) => entry.id === exitId)?.check ?? null;
}

function proxyStatus(stored: StoredNetwork, exitId: string, checking: boolean): NetworkStatus {
  const check = proxyCheckOf(stored, exitId);
  if (checking || !check) return "connecting";
  return check.status === "ok" ? "on" : "down";
}

function accountExitNote(exit: ConsoleNetworkExit): string | null {
  if (!exit.available)
    return exit.reason === "soon" ? "Coming soon" : (exit.reason ?? "Not available");
  switch (exit.state) {
    case "setting_up":
      return "Uno is setting it up…";
    case "failed":
      return exit.error ?? "Uno couldn't set it up";
    case "asleep":
      return "Asleep · wakes when picked";
    case "not_set_up":
      return "Uno sets it up when you pick it";
    default:
      return null;
  }
}

export function networkStateOf(
  stored: StoredNetwork,
  computer: NetworkComputerInfo,
  live: NetworkLive,
): NetworkState {
  const effective = effectiveExit(stored);
  const check = stored.check;
  const tunnelCheck =
    effective && effective.kind !== "proxy" && stored.tunnelCheckExit === effective.id
      ? stored.tunnelCheck
      : null;
  const exits: NetworkExit[] = [];
  const account = stored.account?.available ? stored.account : null;
  for (const exit of account?.exits ?? []) {
    if (exit.self) continue;
    const current = effective?.id === exit.id;
    const seen = current && tunnelCheck?.status === "ok" ? tunnelCheck : null;
    const wakingNow = current && exit.state === "asleep" && live.tunnel.status !== "on";
    exits.push({
      id: exit.id,
      kind: exit.kind,
      label: exit.label,
      country: seen?.country ?? exit.country,
      city: exit.city,
      address: seen?.ip ?? exit.address,
      latencyMs: current ? live.tunnel.latencyMs : null,
      online: exit.available && exit.state !== "failed",
      addressType: exit.addressType,
      protocols: exit.protocols,
      note: wakingNow ? "Waking up…" : accountExitNote(exit),
    });
  }
  for (const config of stored.configs) {
    const current = effective?.id === config.id;
    const own = config.check ?? null;
    const seen = current
      ? tunnelCheck?.status === "ok"
        ? tunnelCheck
        : null
      : own?.status === "ok"
        ? own
        : null;
    const link = isLinkConfig(config);
    const runs = link
      ? (live.linkProtocols ?? []).includes(config.protocol as NetworkLinkProtocol)
      : live.engine;
    exits.push({
      id: config.id,
      kind: "config",
      label: config.label,
      country: seen?.country ?? null,
      city: null,
      address: seen?.ip ?? null,
      latencyMs: current ? live.tunnel.latencyMs : seen ? seen.latencyMs : null,
      online: current ? true : own?.status !== "failed",
      addressType: "unknown",
      protocols: [config.protocol],
      note: runs
        ? null
        : link
          ? "This kind of exit doesn't run on this computer"
          : "Needs the tunnel engine (update Uno Work)",
      removable: true,
    });
  }
  if (stored.proxy) {
    exits.push({
      id: NETWORK_PROXY_EXIT_ID,
      kind: "proxy",
      label: proxyLabel(stored.proxy),
      country: check?.status === "ok" ? check.country : null,
      city: null,
      address: check?.status === "ok" ? check.ip : null,
      latencyMs: check?.status === "ok" ? check.latencyMs : null,
      online: check?.status !== "failed",
      addressType: "unknown",
      protocols: [],
    });
  }
  for (const entry of stored.proxies ?? []) {
    exits.push({
      id: entry.id,
      kind: "proxy",
      label: entry.label,
      country: entry.check?.status === "ok" ? entry.check.country : null,
      city: null,
      address: entry.check?.status === "ok" ? entry.check.ip : null,
      latencyMs: entry.check?.status === "ok" ? entry.check.latencyMs : null,
      online: entry.check?.status !== "failed",
      addressType: "unknown",
      protocols: [],
      removable: true,
    });
  }

  let status: NetworkStatus = "off";
  let reason: string | null = null;
  let since: string | null = null;
  if (effective?.kind === "proxy") {
    status = proxyStatus(stored, effective.id, live.checking);
    since = stored.since;
  } else if (effective) {
    const accountExit = effective.kind === "account" ? effective.exit : null;
    // Asleep: the device's own state request (or its key) wakes it; until the
    // tunnel is up that's a wait, not "the exit doesn't answer".
    const waking =
      live.pending === PENDING_WAKING ||
      (accountExit?.state === "asleep" &&
        live.tunnel.status !== "on" &&
        (live.pending === null || live.pending === PENDING_SETTING_UP));
    if (waking) {
      status = "connecting";
      reason = `${accountExit?.label ?? "The exit"} is waking up.`;
    } else if (live.pending) {
      status = live.pending === PENDING_SETTING_UP ? "connecting" : "down";
      reason =
        live.pending === PENDING_SETTING_UP
          ? `Uno is setting up ${accountExit ? accountExit.label : "the exit"}. Uno Work stays offline until it's ready.`
          : live.pending;
    } else {
      status = live.tunnel.status === "off" ? "connecting" : live.tunnel.status;
      reason = status === "down" ? (live.tunnel.error ?? "The exit doesn't answer.") : null;
    }
    since =
      effective.kind === "config" ? stored.since : (stored.account?.since ?? live.tunnel.since);
  }

  const protocol: NetworkProtocol =
    effective?.kind === "config" && !isLinkConfig(effective.config)
      ? (effective.config.protocol as NetworkProtocol)
      : (account?.protocol ?? "auto");
  const computers: NetworkComputer[] = [
    { id: computer.id, name: computer.name, current: true, kind: computer.kind, status },
  ];
  for (const other of account?.computers ?? []) {
    if (other.name === computer.name && other.kind === computer.kind) continue;
    computers.push({
      id: other.id,
      name: other.name,
      current: false,
      kind: other.kind,
      status:
        other.status === "on" || other.status === "asleep"
          ? other.status
          : other.status === "down"
            ? "down"
            : "off",
    });
  }

  return {
    available: true,
    tunnel: live.engine || (account?.exits.some((e) => !e.self) ?? false),
    enabled: effective !== null,
    status,
    exitId:
      effective?.id ??
      stored.exitId ??
      account?.exitId ??
      (stored.proxy ? NETWORK_PROXY_EXIT_ID : null),
    exits,
    protocol,
    activeProtocol: effective && effective.kind !== "proxy" ? live.tunnel.activeProtocol : null,
    computers,
    permission: "granted",
    otherVpn: null,
    since: status === "off" ? null : since,
    proxy: stored.proxy
      ? {
          scheme: stored.proxy.scheme,
          host: stored.proxy.host,
          port: stored.proxy.port,
          username: stored.proxy.username,
          hasPassword: stored.proxy.password !== null,
          skip: stored.proxy.skip,
          alwaysDirect: live.direct,
          check,
        }
      : null,
    strict: false,
    reason,
    canImport: live.engine,
    linkProtocols: [...(live.linkProtocols ?? [])],
  };
}

/** Which console credentials this computer has: its machine token, else the person's account key. */
export function consoleCredentialsFrom(
  uno:
    | {
        readonly boxToken?: string | undefined;
        readonly boxId?: number | null | undefined;
        readonly apiKey?: string | undefined;
      }
    | null
    | undefined,
  deviceId: string,
): ConsoleNetworkCredentials | null {
  const boxToken = uno?.boxToken?.trim() ?? "";
  const boxId = typeof uno?.boxId === "number" && uno.boxId > 0 ? uno.boxId : null;
  if (boxToken && boxId !== null) return { kind: "machine", boxToken, boxId };
  const accountKey = uno?.apiKey?.trim() ?? "";
  // A `unollm_` key only buys AI.
  if (accountKey && !accountKey.startsWith("unollm_")) {
    return { kind: "account", accountKey, deviceId };
  }
  return null;
}

export const makeNetworkService = (options?: {
  /** The env children inherit (tests pass their own). */
  readonly env?: Record<string, string | undefined>;
  readonly checkProxy?: typeof checkProxy;
  readonly recheckMs?: number;
  /** The console as this computer may speak to it; null — not linked. */
  readonly consoleClient?: (deviceId: string) => Effect.Effect<ConsoleNetworkClient | null>;
  readonly runtime?: TunnelRuntime;
  /** Factory for per-exit tunnel runtimes when an instance pins a tunnel different from the global one. */
  readonly makeSlotRuntime?: () => TunnelRuntime;
  /** uno-net's path; null — not installed (tests). */
  readonly engineBinary?: string | null;
  /**
   * sing-box for share-link exits: where it's kept (`<stateDir>/engines`);
   * null — share links aren't offered here (tests without it).
   */
  readonly singBox?: Pick<SingBoxInstallOptions, "dir" | "fetch" | "env"> | null;
  /** Tests: the share-link runtime and its per-exit factory. */
  readonly linkRuntime?: TunnelRuntime<SingBoxOutbound>;
  readonly makeLinkSlotRuntime?: () => TunnelRuntime<SingBoxOutbound>;
  /** Tests: sing-box's own check of an outbound (default: `sing-box check`). */
  readonly checkLinkOutbound?: (
    outbound: SingBoxOutbound,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  readonly accountRefreshMs?: number;
  readonly peerRetryMs?: number;
  readonly hostname?: string;
  /** Where the desktop's browser panel reads the proxy ({@link BROWSER_PROXY_FILE}); none on a server. */
  readonly browserProxyPath?: string | null;
}) =>
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore;
    const env = options?.env ?? process.env;
    const runCheck = options?.checkProxy ?? checkProxy;
    const engineBinary =
      options?.engineBinary !== undefined ? options.engineBinary : findNativeBinary("uno-net");
    const runtime = options?.runtime ?? makeLoggedRuntime(engineBinary);
    const createSlotRuntime = options?.makeSlotRuntime ?? (() => makeLoggedRuntime(engineBinary));
    const singBoxOptions = options?.singBox ?? null;
    const linkProtocols: ReadonlyArray<NetworkLinkProtocol> =
      singBoxOptions && (singBoxOptions.env?.["UNO_SINGBOX_BIN"] || singBoxTarget())
        ? NETWORK_LINK_PROTOCOLS
        : [];
    const locateSingBox = () => {
      if (!singBoxOptions) {
        return Promise.reject(new Error("This kind of exit doesn't run on this computer yet."));
      }
      return ensureSingBox(singBoxOptions);
    };
    const createLinkRuntime =
      options?.makeLinkSlotRuntime ??
      (() => makeLoggedLinkRuntime(locateSingBox, singBoxOptions?.dir ?? null));
    const linkRuntime = options?.linkRuntime ?? createLinkRuntime();
    const checkLinkOutbound =
      options?.checkLinkOutbound ??
      (async (outbound: SingBoxOutbound) => {
        const binary = await locateSingBox();
        return checkSingBoxOutbound({ binary, dir: singBoxOptions?.dir ?? "", outbound });
      });
    /** Which engine carries this computer's exit now. */
    let activeEngine: TunnelEngineKind = "uno-net";
    const activeRuntime = (): TunnelRuntime<unknown> =>
      (activeEngine === "sing-box" ? linkRuntime : runtime) as TunnelRuntime<unknown>;
    const consoleClient = options?.consoleClient ?? (() => Effect.succeed(null));
    const hostname = options?.hostname ?? OS.hostname();
    // The person's own proxy variables (a corporate proxy in their shell), restored when off.
    const inherited = inheritedProxyEnvironment(env);
    applyProxyEnvironment(env, null, inherited);
    const direct = alwaysDirectHosts(controlPlaneBaseUrl());
    const browserProxyPath = options?.browserProxyPath ?? null;
    /** The desktop's browser panel follows this file; a failed write is logged, never fatal. */
    const writeBrowserProxy = (value: BrowserProxyFile | null) =>
      browserProxyPath === null
        ? Effect.void
        : Effect.tryPromise(async () => {
            if (value === null) return rm(browserProxyPath, { force: true });
            const tmp = `${browserProxyPath}.${process.pid}.tmp`;
            await writeFile(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
            await rename(tmp, browserProxyPath);
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("network: proxy for the browser panel not written").pipe(
                Effect.annotateLogs({ cause: String(cause) }),
              ),
            ),
          );
    const lock = yield* Semaphore.make(1);

    const fresh = (): StoredNetwork => ({
      version: 2,
      enabled: false,
      exitId: null,
      since: null,
      proxy: null,
      check: null,
      bridge: { token: randomBytes(24).toString("hex"), port: 0 },
      ...emptyTunnelPart(),
    });
    let stored: StoredNetwork =
      parseStored(yield* secrets.get(NETWORK_SECRET_NAME).pipe(Effect.orElseSucceed(() => null))) ??
      fresh();
    let bridge: ProxyBridge | null = null;
    interface ExitSlot {
      readonly exitId: string;
      readonly bridge: ProxyBridge;
      runtime: TunnelRuntime<unknown> | null;
      /** Which engine `runtime` is. */
      engine: TunnelEngineKind | null;
      refCount: number;
    }
    const exitSlots = new Map<string, ExitSlot>();
    let checking = false;
    let pending: string | null = null;
    let lastComputerName: string | null = null;
    let accountReadAt = 0;
    let nextPeerTry = 0;

    const remember = (value: StoredNetwork) => {
      registerKnownSecret(value.bridge.token);
      registerKnownSecret(value.proxy?.password);
      if (value.proxy?.password) registerKnownSecret(encodeURIComponent(value.proxy.password));
      for (const entry of value.proxies ?? []) {
        registerKnownSecret(entry.proxy.password);
        if (entry.proxy.password) registerKnownSecret(encodeURIComponent(entry.proxy.password));
      }
      registerKnownSecret(value.device?.privateKey);
      for (const config of value.configs)
        for (const s of confSecrets(config.conf)) registerKnownSecret(s);
    };
    remember(stored);

    const persist = (value: StoredNetwork) =>
      secrets
        .set(NETWORK_SECRET_NAME, new TextEncoder().encode(JSON.stringify(value)))
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("network: settings not saved").pipe(
              Effect.annotateLogs({ cause: cause.message }),
            ),
          ),
        );

    const socksUpstreamOf = (targetRuntime: TunnelRuntime<unknown>): UpstreamProxy | "blocked" => {
      const socks = targetRuntime.socks();
      return socks
        ? {
            scheme: "socks5",
            host: socks.host,
            port: socks.port,
            username: "work",
            password: socks.token,
          }
        : "blocked";
    };

    const tunnelUpstream = (): UpstreamProxy | "blocked" => socksUpstreamOf(activeRuntime());

    /** A fresh runtime of the engine a plan needs. */
    const runtimeFor = (engine: TunnelEngineKind): TunnelRuntime<unknown> =>
      (engine === "sing-box" ? createLinkRuntime() : createSlotRuntime()) as TunnelRuntime<unknown>;

    /** Keep one per-exit bridge/tunnel in sync with `stored` (always fail-closed if unavailable). */
    const syncExitSlot = (slot: ExitSlot) =>
      Effect.gen(function* () {
        const target = exitForId(stored, slot.exitId);
        if (!target) {
          if (slot.runtime) {
            yield* Effect.promise(() => slot.runtime!.setDesired(null, null));
          }
          slot.bridge.setUpstream("blocked", "blocked");
          return;
        }
        if (target.kind === "proxy") {
          if (slot.runtime) {
            yield* Effect.promise(() => slot.runtime!.setDesired(null, null));
          }
          slot.bridge.setUpstream(upstreamOf(target.proxy), proxyKey(target.id, target.proxy));
          return;
        }
        // Reuse the global uno-net tunnel when it already carries this exact exit.
        const globalEffective = effectiveExit(stored);
        if (globalEffective && globalEffective.id === slot.exitId) {
          if (slot.runtime) {
            yield* Effect.promise(() => slot.runtime!.setDesired(null, null));
          }
          const globalTunnel = tunnelConfigFor(stored, globalEffective);
          if (globalTunnel && "config" in globalTunnel) {
            slot.bridge.setUpstream(tunnelUpstream, `tunnel:${globalTunnel.key}`);
          } else slot.bridge.setUpstream("blocked", "blocked");
          return;
        }
        const tunnel = tunnelConfigFor(stored, target);
        if (tunnel && "config" in tunnel) {
          if (slot.runtime && slot.engine !== tunnel.engine) {
            const old = slot.runtime;
            slot.runtime = null;
            yield* Effect.promise(() => old.close());
          }
          const slotRuntime = (slot.runtime ??= runtimeFor(tunnel.engine));
          slot.engine = tunnel.engine;
          yield* Effect.promise(() => slotRuntime.setDesired(tunnel.config, tunnel.key));
          slot.bridge.setUpstream(() => socksUpstreamOf(slotRuntime), `tunnel:${tunnel.key}`);
          return;
        }
        if (slot.runtime) {
          yield* Effect.promise(() => slot.runtime!.setDesired(null, null));
        }
        slot.bridge.setUpstream("blocked", "blocked");
      });

    /** Bridge, tunnel and the children's env as `stored` says. */
    const sync = Effect.gen(function* () {
      const effective = effectiveExit(stored);
      const needsBridge =
        stored.proxy !== null ||
        (stored.proxies?.length ?? 0) > 0 ||
        stored.configs.length > 0 ||
        effective !== null;
      if (needsBridge && !bridge) {
        const started = yield* Effect.tryPromise(() =>
          startProxyBridge({
            token: stored.bridge.token,
            port: stored.bridge.port,
            upstream: null,
          }),
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("network: local proxy didn't start").pipe(
              Effect.annotateLogs({ cause: String(cause) }),
              Effect.as(null),
            ),
          ),
        );
        bridge = started;
        if (started && started.port !== stored.bridge.port) {
          stored = { ...stored, bridge: { ...stored.bridge, port: started.port } };
          yield* persist(stored);
        }
      }

      // The tunnel: what uno-net should run.
      let tunnel: ReturnType<typeof tunnelConfigFor> = null;
      if (effective && effective.kind !== "proxy") tunnel = tunnelConfigFor(stored, effective);
      if (tunnel && "config" in tunnel) {
        pending = null;
        activeEngine = tunnel.engine;
        // One engine at a time carries this computer's exit.
        if (tunnel.engine === "sing-box") {
          yield* Effect.promise(() => runtime.setDesired(null, null));
          yield* Effect.promise(() => linkRuntime.setDesired(tunnel.config, tunnel.key));
        } else {
          yield* Effect.promise(() => linkRuntime.setDesired(null, null));
          yield* Effect.promise(() => runtime.setDesired(tunnel.config, tunnel.key));
        }
      } else {
        if (!tunnel) pending = null;
        else if (tunnel.blocked !== "pending") pending = tunnel.blocked;
        // Waiting for the exit; a refusal from the console (set by reconcileAccount) stays.
        else if (pending === null || pending === PENDING_SETTING_UP)
          pending = chosenExitAsleep(stored) ? PENDING_WAKING : PENDING_SETTING_UP;
        yield* Effect.promise(() => runtime.setDesired(null, null));
        yield* Effect.promise(() => linkRuntime.setDesired(null, null));
      }

      if (bridge) {
        // Keyed by the exit: a re-sync (every minute, every panel refresh)
        // must not cut a child's open streams; a switch does.
        if (!effective) bridge.setUpstream(null, "direct");
        else if (effective.kind === "proxy")
          bridge.setUpstream(upstreamOf(effective.proxy), proxyKey(effective.id, effective.proxy));
        else if (tunnel && "config" in tunnel)
          bridge.setUpstream(tunnelUpstream, `tunnel:${tunnel.key}`);
        // On, but nothing to carry it yet: fail-closed.
        else bridge.setUpstream("blocked", "blocked");
      }
      // The browser panel follows the same bridge, so a tunnel that is down closes it too.
      const on = effective !== null && bridge !== null;
      const bypass = [
        ...direct,
        ...(effective?.kind === "proxy" ? effective.proxy.skip : (stored.proxy?.skip ?? [])),
      ];
      applyProxyEnvironment(
        env,
        on && bridge ? proxyEnvironment({ bridgeUrl: bridge.url, direct: bypass }) : null,
        inherited,
      );
      yield* writeBrowserProxy(on && bridge ? browserProxyOf(bridge.url, bypass) : null);
      for (const slot of exitSlots.values()) {
        yield* syncExitSlot(slot);
      }
    });

    const recheckProxy = (exitId: string) =>
      Effect.gen(function* () {
        if (exitId === NETWORK_PROXY_EXIT_ID) {
          const proxy = stored.proxy;
          if (!proxy) return;
          checking = true;
          const result = yield* Effect.promise(() => runCheck(upstreamOf(proxy))).pipe(
            Effect.ensuring(Effect.sync(() => (checking = false))),
          );
          // Saved anew meanwhile: this answer is about the old one.
          if (stored.proxy !== proxy) return;
          stored = { ...stored, check: result };
          yield* persist(stored);
          return;
        }
        const entry = (stored.proxies ?? []).find((item) => item.id === exitId);
        if (!entry) return;
        checking = true;
        const result = yield* Effect.promise(() => runCheck(upstreamOf(entry.proxy))).pipe(
          Effect.ensuring(Effect.sync(() => (checking = false))),
        );
        if (
          !(stored.proxies ?? []).some((item) => item.id === exitId && item.proxy === entry.proxy)
        ) {
          return;
        }
        stored = {
          ...stored,
          proxies: (stored.proxies ?? []).map((item) =>
            item.id === exitId ? { ...item, check: result } : item,
          ),
        };
        yield* persist(stored);
      });

    const recheck = Effect.gen(function* () {
      const effective = effectiveExit(stored);
      const targetId = effective?.kind === "proxy" ? effective.id : NETWORK_PROXY_EXIT_ID;
      yield* recheckProxy(targetId);
    });

    /** "Sites see" through the tunnel, while it's on. */
    const recheckTunnel = Effect.gen(function* () {
      const effective = effectiveExit(stored);
      if (!effective || effective.kind === "proxy" || activeRuntime().snapshot().status !== "on")
        return;
      const upstream = tunnelUpstream();
      if (upstream === "blocked") return;
      const result = yield* Effect.promise(() => runCheck(upstream));
      if (effectiveExit(stored)?.id !== effective.id) return;
      stored = { ...stored, tunnelCheck: result, tunnelCheckExit: effective.id };
      yield* persist(stored);
    });

    const ensureDevice = () => {
      if (stored.device) return stored.device;
      const key = newDeviceKey();
      const device = { id: `dev-${randomBytes(8).toString("hex")}`, ...key };
      stored = { ...stored, device };
      remember(stored);
      return device;
    };

    /** The account's Network from the console, and this device's key at its exit. */
    const reconcileAccount = (force: boolean) =>
      Effect.gen(function* () {
        const device = ensureDevice();
        const client = yield* consoleClient(device.id);
        if (!client) {
          if (stored.account) {
            stored = { ...stored, account: null };
            yield* persist(stored);
          }
          return;
        }
        if (force || Date.now() - accountReadAt > 15_000) {
          const account = yield* Effect.tryPromise(() => client.state()).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("network: console unreachable, keeping the last state").pipe(
                Effect.annotateLogs({ cause: String(cause) }),
                Effect.as(null),
              ),
            ),
          );
          if (account) {
            accountReadAt = Date.now();
            if (JSON.stringify(account) !== JSON.stringify(stored.account)) {
              stored = { ...stored, account };
              yield* persist(stored);
            }
          }
        }
        const neededAccountExitIds = new Set<string>();
        const effective = effectiveExit(stored);
        if (effective?.kind === "account") neededAccountExitIds.add(effective.id);
        for (const slotExitId of exitSlots.keys()) {
          const target = exitForId(stored, slotExitId);
          if (target?.kind === "account") neededAccountExitIds.add(target.id);
        }
        if (neededAccountExitIds.size === 0) return;
        const missingExitIds = [...neededAccountExitIds].filter(
          (id) => !stored.peers.some((p) => p.exitId === id && p.publicKey === device.publicKey),
        );
        if (missingExitIds.length === 0 || (!force && Date.now() < nextPeerTry)) return;
        nextPeerTry = Date.now() + (options?.peerRetryMs ?? NETWORK_PEER_RETRY_MS);
        const label = lastComputerName ?? hostname;
        for (const targetExitId of missingExitIds) {
          const result = yield* Effect.tryPromise({
            try: () =>
              client.registerPeer({
                publicKey: device.publicKey,
                exitId: targetExitId,
                label,
              }),
            catch: (error) =>
              error instanceof ConsoleNetworkError
                ? error
                : new ConsoleNetworkError(
                    502,
                    "CONSOLE_UNREACHABLE",
                    "The Uno console didn't answer.",
                  ),
          }).pipe(Effect.result);
          if (result._tag === "Success") {
            const peer: StoredPeer = {
              exitId: result.success.exitId,
              publicKey: device.publicKey,
              transports: result.success.transports,
              at: new Date().toISOString(),
            };
            stored = {
              ...stored,
              peers: [...stored.peers.filter((p) => p.exitId !== peer.exitId), peer],
            };
            if (effective?.id === targetExitId) pending = null;
            yield* persist(stored);
            continue;
          }
          if (effective?.id !== targetExitId) continue;
          const error = result.failure;
          if (error instanceof ConsoleNetworkError && error.code === "NETWORK_EXIT_NOT_READY") {
            // The console woke the exit on this request; ask again soon.
            pending = error.state === "asleep" ? PENDING_WAKING : PENDING_SETTING_UP;
          } else {
            pending =
              error instanceof ConsoleNetworkError
                ? error.message
                : "Uno couldn't connect this computer to the exit.";
          }
        }
      });

    const reconcile = (force: boolean) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          yield* reconcileAccount(force);
          yield* sync;
        }),
      );

    yield* lock.withPermits(1)(sync);
    if (effectiveExit(stored)?.kind === "proxy") {
      yield* Effect.forkDetach(lock.withPermits(1)(recheck));
    }
    yield* Effect.forkDetach(reconcile(true).pipe(Effect.ignore));

    // The tunnel came up (or changed exits): see what sites see.
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    let lastTunnelStatus = activeRuntime().snapshot().status;
    const onTunnelChange = () => {
      const now = activeRuntime().snapshot().status;
      if (now === "on" && lastTunnelStatus !== "on") {
        runFork(lock.withPermits(1)(recheckTunnel).pipe(Effect.ignore));
      }
      lastTunnelStatus = now;
    };
    runtime.onChange(onTunnelChange);
    linkRuntime.onChange(onTunnelChange);

    const recheckMs = options?.recheckMs ?? NETWORK_RECHECK_MS;
    if (recheckMs > 0) {
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(recheckMs);
            const effective = effectiveExit(stored);
            if (effective?.kind === "proxy") {
              yield* lock.withPermits(1)(recheck).pipe(Effect.ignore);
            } else if (effective) {
              yield* lock.withPermits(1)(recheckTunnel).pipe(Effect.ignore);
            }
          }
        }),
      );
    }
    const accountRefreshMs = options?.accountRefreshMs ?? NETWORK_ACCOUNT_REFRESH_MS;
    /** Waiting for the exit to be set up or to wake: read the console every 10 s, not every minute. */
    const waitingForExit = () =>
      pending === PENDING_SETTING_UP ||
      pending === PENDING_WAKING ||
      (chosenExitAsleep(stored) && activeRuntime().snapshot().status !== "on");
    if (accountRefreshMs > 0) {
      // Ticks at the short pace so a wait that starts mid-minute (an exit
      // picked, a 409) speeds up at once; otherwise a refresh once a minute.
      const peerRetryMs = options?.peerRetryMs ?? NETWORK_PEER_RETRY_MS;
      const tickMs = peerRetryMs > 0 ? Math.min(peerRetryMs, accountRefreshMs) : accountRefreshMs;
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          let refreshedAt = Date.now();
          while (true) {
            yield* Effect.sleep(tickMs);
            const waiting = waitingForExit();
            if (!waiting && Date.now() - refreshedAt < accountRefreshMs) continue;
            refreshedAt = Date.now();
            yield* reconcile(waiting).pipe(Effect.ignore);
          }
        }),
      );
    }
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        applyProxyEnvironment(env, null, inherited);
        const slots = [...exitSlots.values()];
        exitSlots.clear();
        for (const slot of slots) {
          await slot.runtime?.close();
          await slot.bridge.close();
        }
        await runtime.close();
        await linkRuntime.close();
        await bridge?.close();
      }),
    );

    const live = (): NetworkLive => ({
      checking,
      direct,
      engine: engineBinary !== null,
      linkProtocols,
      tunnel: activeRuntime().snapshot(),
      pending,
    });

    const consoleChange = (input: {
      readonly enabled?: boolean;
      readonly exitId?: string;
      readonly protocol?: NetworkProtocol;
    }) =>
      Effect.gen(function* () {
        const device = ensureDevice();
        const client = yield* consoleClient(device.id);
        if (!client) {
          return yield* Effect.fail(
            new NetworkInputError("This computer isn't linked to the Uno console."),
          );
        }
        const account = yield* Effect.tryPromise({
          try: () => client.change(input),
          catch: (error) =>
            new NetworkInputError(
              error instanceof ConsoleNetworkError
                ? error.message
                : "The Uno console didn't answer.",
            ),
        });
        accountReadAt = Date.now();
        stored = { ...stored, account };
      });

    const change: NetworkServiceShape["change"] = (input, computer) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          lastComputerName = computer.name;
          let next = stored;
          let changedProxy = false;
          let addedExtraProxyId: string | null = null;
          let accountTouched = false;
          const assertNotSelfBridge = (proxy: StoredProxy) => {
            const isLocal = ["localhost", "127.0.0.1", "::1"].includes(proxy.host.toLowerCase());
            if (!isLocal) return Effect.void;
            const bridgePorts = new Set<number>();
            if (bridge) bridgePorts.add(bridge.port);
            for (const slot of exitSlots.values()) bridgePorts.add(slot.bridge.port);
            if (bridgePorts.has(proxy.port)) {
              return Effect.fail(
                new NetworkInputError(
                  "That's Uno Work's own local proxy. Enter your proxy's address.",
                ),
              );
            }
            return Effect.void;
          };
          if (input.proxy !== undefined) {
            if (input.proxy === null) {
              const wasOn = next.exitId === NETWORK_PROXY_EXIT_ID;
              next = {
                ...next,
                proxy: null,
                check: null,
                ...(wasOn ? { enabled: false, exitId: null, since: null } : {}),
              };
            } else {
              const proxy = yield* Effect.try({
                try: () => normalizeProxyInput(input.proxy as NetworkProxyInput, stored.proxy),
                catch: (error) =>
                  error instanceof NetworkInputError
                    ? error
                    : new NetworkInputError("This proxy can't be saved."),
              });
              const same = JSON.stringify(proxy) === JSON.stringify(stored.proxy);
              next = { ...next, proxy, check: same ? next.check : null };
            }
            changedProxy = next.proxy !== stored.proxy;
          }
          if (input.addProxy) {
            const proxy = yield* Effect.try({
              try: () => normalizeProxyInput(input.addProxy!.proxy, null),
              catch: (error) =>
                error instanceof NetworkInputError
                  ? error
                  : new NetworkInputError("This proxy can't be saved."),
            });
            yield* assertNotSelfBridge(proxy);
            const id = `${NETWORK_EXTRA_PROXY_EXIT_PREFIX}${randomBytes(4).toString("hex")}`;
            const label = input.addProxy.proxy.label?.trim() || proxyLabel(proxy);
            const extra: StoredExtraProxy = { id, label, proxy, check: null };
            addedExtraProxyId = id;
            next = {
              ...next,
              proxies: [...(next.proxies ?? []), extra],
              ...(input.addProxy.activate
                ? { enabled: true, exitId: id, since: new Date().toISOString() }
                : {}),
            };
          }
          const importedLink = input.importConfig
            ? exitLinkProtocolOf(input.importConfig.conf)
            : null;
          if (input.importConfig && !importedLink) {
            const notALink = unsupportedLinkReason(input.importConfig.conf);
            if (notALink) {
              return yield* Effect.fail(new NetworkInputError(`${notALink} Nothing was saved.`));
            }
          }
          if (input.importConfig && importedLink) {
            const raw = input.importConfig.conf.trim();
            const name = LINK_PROTOCOL_LABEL[importedLink];
            if (!linkProtocols.includes(importedLink)) {
              return yield* Effect.fail(
                new NetworkInputError(
                  `${name} exits don't run on this computer yet. Nothing was saved.`,
                ),
              );
            }
            const parsed = parseExitLink(raw);
            if (!parsed.ok) {
              return yield* Effect.fail(
                new NetworkInputError(`${parsed.reason} Nothing was saved.`),
              );
            }
            for (const secret of parsed.link.secrets) registerKnownSecret(secret);
            // The engine (downloaded the first time) must take it, or nothing is kept.
            const accepted = yield* Effect.promise(() =>
              checkLinkOutbound(parsed.link.outbound).catch((error: unknown) => ({
                ok: false as const,
                reason:
                  error instanceof Error && error.message
                    ? error.message.replace(/[.!]$/, "")
                    : "the engine for it couldn't be set up",
              })),
            );
            if (!accepted.ok) {
              return yield* Effect.fail(
                new NetworkInputError(
                  `This ${name} link can't be used: ${accepted.reason}. Nothing was saved.`,
                ),
              );
            }
            const activate = input.importConfig.activate !== false;
            const config: StoredConfig = {
              id: `${CONFIG_EXIT_PREFIX}${randomBytes(4).toString("hex")}`,
              label: input.importConfig.label?.trim() || parsed.link.label,
              conf: raw,
              protocol: parsed.link.protocol,
              check: null,
            };
            next = {
              ...next,
              configs: [...next.configs, config],
              ...(activate
                ? { enabled: true, exitId: config.id, since: new Date().toISOString() }
                : {}),
            };
          } else if (input.importConfig) {
            if (!engineBinary) {
              return yield* Effect.fail(
                new NetworkInputError(
                  "The tunnel engine isn't installed on this computer. Update Uno Work.",
                ),
              );
            }
            const conf = input.importConfig.conf.trim();
            const parsed = yield* Effect.promise(() => parseConfWithUnoNet(engineBinary, conf));
            if (!parsed.ok) return yield* Effect.fail(new NetworkInputError(parsed.reason));
            const endpointHost = parsed.transport.peer?.endpoint
              ?.replace(/:\d+$/, "")
              .replace(/^\[|\]$/g, "");
            const label = input.importConfig.label?.trim() || endpointHost || "Imported config";
            const config: StoredConfig = {
              id: `${CONFIG_EXIT_PREFIX}${randomBytes(4).toString("hex")}`,
              label,
              conf,
              protocol: parsed.transport.protocol === "amneziawg" ? "amneziawg" : "wireguard",
            };
            next = {
              ...next,
              configs: [...next.configs, config],
              ...(input.importConfig.activate !== false
                ? { enabled: true, exitId: config.id, since: new Date().toISOString() }
                : {}),
            };
          }
          if (input.removeExitId?.startsWith(CONFIG_EXIT_PREFIX)) {
            const wasOn = next.exitId === input.removeExitId;
            next = {
              ...next,
              configs: next.configs.filter((c) => c.id !== input.removeExitId),
              ...(wasOn ? { enabled: false, exitId: null, since: null } : {}),
            };
          }
          if (input.removeExitId?.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX)) {
            const wasOn = next.exitId === input.removeExitId;
            next = {
              ...next,
              proxies: (next.proxies ?? []).filter((p) => p.id !== input.removeExitId),
              ...(wasOn ? { enabled: false, exitId: null, since: null } : {}),
            };
          }

          const localExit = (id: string | undefined) =>
            id === NETWORK_PROXY_EXIT_ID ||
            (id?.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX) ?? false) ||
            (id?.startsWith(CONFIG_EXIT_PREFIX) ?? false);
          if (input.exitId !== undefined && !input.importConfig && !input.addProxy) {
            if (localExit(input.exitId)) {
              if (input.exitId === NETWORK_PROXY_EXIT_ID && !next.proxy) {
                return yield* Effect.fail(new NetworkInputError("Add a proxy first."));
              }
              if (
                input.exitId.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX) &&
                !(next.proxies ?? []).some((p) => p.id === input.exitId)
              ) {
                return yield* Effect.fail(new NetworkInputError("That proxy isn't here any more."));
              }
              if (
                input.exitId.startsWith(CONFIG_EXIT_PREFIX) &&
                !next.configs.some((c) => c.id === input.exitId)
              ) {
                return yield* Effect.fail(
                  new NetworkInputError("That config isn't here any more."),
                );
              }
              if (input.enabled !== false) {
                next = {
                  ...next,
                  enabled: true,
                  exitId: input.exitId,
                  since:
                    next.enabled && next.exitId === input.exitId
                      ? next.since
                      : new Date().toISOString(),
                };
              } else {
                next = { ...next, exitId: input.exitId };
              }
            } else {
              // The account's exit: one switch for every computer of the account.
              stored = next;
              yield* consoleChange({
                exitId: input.exitId,
                enabled: input.enabled ?? true,
                ...(input.protocol ? { protocol: input.protocol } : {}),
              });
              accountTouched = true;
              next = { ...stored, enabled: false, since: null };
            }
          } else if (input.enabled !== undefined && !input.importConfig && !input.addProxy) {
            const current = effectiveExit(next);
            if (input.enabled) {
              if (current) {
                // Already on.
              } else if (next.exitId && localExit(next.exitId)) {
                if (next.exitId === NETWORK_PROXY_EXIT_ID && !next.proxy) {
                  return yield* Effect.fail(new NetworkInputError("Add a proxy first."));
                }
                if (
                  next.exitId.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX) &&
                  !(next.proxies ?? []).some((p) => p.id === next.exitId)
                ) {
                  return yield* Effect.fail(
                    new NetworkInputError("That proxy isn't here any more."),
                  );
                }
                next = { ...next, enabled: true, since: new Date().toISOString() };
              } else if (next.account?.available && next.account.exitId) {
                stored = next;
                yield* consoleChange({ enabled: true });
                accountTouched = true;
                next = stored;
              } else if (next.proxy) {
                next = {
                  ...next,
                  enabled: true,
                  exitId: NETWORK_PROXY_EXIT_ID,
                  since: new Date().toISOString(),
                };
              } else if (next.proxies?.[0]) {
                next = {
                  ...next,
                  enabled: true,
                  exitId: next.proxies[0].id,
                  since: new Date().toISOString(),
                };
              } else if (next.configs[0]) {
                next = {
                  ...next,
                  enabled: true,
                  exitId: next.configs[0].id,
                  since: new Date().toISOString(),
                };
              } else {
                return yield* Effect.fail(
                  new NetworkInputError(
                    next.account?.available ? "Pick an exit first." : "Add a proxy first.",
                  ),
                );
              }
            } else if (current?.kind === "account") {
              stored = next;
              yield* consoleChange({ enabled: false });
              accountTouched = true;
              next = stored;
            } else {
              next = { ...next, enabled: false, since: null };
            }
          }
          if (input.protocol !== undefined && !accountTouched && next.account?.available) {
            stored = next;
            yield* consoleChange({ protocol: input.protocol });
            accountTouched = true;
            next = stored;
          }

          if (next.proxy) {
            yield* assertNotSelfBridge(next.proxy);
          }
          const nextEffective = effectiveExit(next);
          const prevEffective = effectiveExit(stored);
          const turnedOnProxy =
            nextEffective?.kind === "proxy" &&
            (prevEffective?.kind !== "proxy" || prevEffective.id !== nextEffective.id);
          stored = next;
          remember(stored);
          yield* persist(stored);
          if (accountTouched) {
            nextPeerTry = 0;
            yield* reconcileAccount(false);
          }
          yield* sync;
          // A new proxy, or turned on: the person sees at once whether it works.
          if (addedExtraProxyId) {
            yield* recheckProxy(addedExtraProxyId);
          } else if (nextEffective?.kind === "proxy" && turnedOnProxy) {
            yield* recheckProxy(nextEffective.id);
          } else if (stored.proxy && changedProxy) {
            yield* recheckProxy(NETWORK_PROXY_EXIT_ID);
          }
          return networkStateOf(stored, computer, live());
        }),
      );

    const failedCheck = (reason: string): NetworkProxyCheck => ({
      status: "failed",
      reason,
      at: new Date().toISOString(),
    });

    /** "Sites see" through a saved config or link this computer doesn't go out through: a short-lived engine of its own. */
    const checkConfigAside = (config: StoredConfig) =>
      Effect.promise(async (): Promise<NetworkProxyCheck> => {
        const plan = tunnelConfigFor(stored, { kind: "config", id: config.id, config });
        if (!plan || !("config" in plan)) {
          return failedCheck(plan?.blocked ?? "This exit can't be checked.");
        }
        const aside = runtimeFor(plan.engine);
        try {
          await aside.setDesired(plan.config, plan.key);
          const deadline = Date.now() + CHECK_ASIDE_TIMEOUT_MS;
          while (Date.now() < deadline) {
            const status = aside.snapshot().status;
            if (status === "on") return await runCheck(socksUpstreamOf(aside) as UpstreamProxy);
            if (status === "down" && aside.snapshot().error) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          return failedCheck(aside.snapshot().error ?? "The exit doesn't answer.");
        } catch {
          return failedCheck("The exit doesn't answer.");
        } finally {
          await aside.close();
        }
      });

    const checkExit = (exitId: string) =>
      Effect.gen(function* () {
        if (
          exitId === NETWORK_PROXY_EXIT_ID ||
          exitId.startsWith(NETWORK_EXTRA_PROXY_EXIT_PREFIX)
        ) {
          yield* lock.withPermits(1)(recheckProxy(exitId));
          const latest = proxyCheckOf(stored, exitId);
          if (!latest) {
            return yield* Effect.fail(new NetworkInputError("That proxy isn't here any more."));
          }
          return latest;
        }
        const config = stored.configs.find((c) => c.id === exitId);
        if (!config) {
          return yield* Effect.fail(new NetworkInputError("That exit isn't here any more."));
        }
        if (effectiveExit(stored)?.id === exitId) {
          const snapshot = activeRuntime().snapshot();
          if (snapshot.status !== "on") {
            return failedCheck(snapshot.error ?? "The exit doesn't answer yet.");
          }
          yield* lock.withPermits(1)(recheckTunnel);
          return stored.tunnelCheckExit === exitId && stored.tunnelCheck
            ? stored.tunnelCheck
            : failedCheck("The exit doesn't answer.");
        }
        const result = yield* checkConfigAside(config);
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (!stored.configs.some((c) => c.id === exitId && c.conf === config.conf)) return;
            stored = {
              ...stored,
              configs: stored.configs.map((c) => (c.id === exitId ? { ...c, check: result } : c)),
            };
            yield* persist(stored);
          }),
        );
        return result;
      });

    const check: NetworkServiceShape["check"] = (input) =>
      Effect.gen(function* () {
        if (input.exitId !== undefined && !input.proxy) return yield* checkExit(input.exitId);
        if (!input.proxy) {
          const effective = effectiveExit(stored);
          const targetId = effective?.kind === "proxy" ? effective.id : NETWORK_PROXY_EXIT_ID;
          if (targetId === NETWORK_PROXY_EXIT_ID && !stored.proxy) {
            return yield* Effect.fail(new NetworkInputError("Add a proxy first."));
          }
          yield* lock.withPermits(1)(recheckProxy(targetId));
          const latest = proxyCheckOf(stored, targetId);
          if (!latest) return yield* Effect.fail(new NetworkInputError("Add a proxy first."));
          return latest;
        }
        const typed = input.proxy;
        const proxy = yield* Effect.try({
          try: () => normalizeProxyInput(typed, stored.proxy),
          catch: (error) =>
            error instanceof NetworkInputError
              ? error
              : new NetworkInputError("This proxy can't be checked."),
        });
        return yield* Effect.promise(() => runCheck(upstreamOf(proxy)));
      });

    const acquireExitEnvironment: NetworkServiceShape["acquireExitEnvironment"] = (rawExitId) =>
      Effect.gen(function* () {
        const exitId = rawExitId?.trim();
        if (!exitId || exitId === PROVIDER_NETWORK_EXIT_INHERIT) {
          return EMPTY_EXIT_ENVIRONMENT;
        }
        if (exitId === PROVIDER_NETWORK_EXIT_DIRECT) {
          return DIRECT_EXIT_ENVIRONMENT;
        }
        const callerScope = yield* Scope.Scope;
        const acquired = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            let slot = exitSlots.get(exitId);
            if (!slot) {
              const token = randomBytes(24).toString("hex");
              registerKnownSecret(token);
              const started = yield* Effect.tryPromise(() =>
                startProxyBridge({
                  token,
                  port: 0,
                  upstream: "blocked",
                }),
              ).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("network: per-account local proxy didn't start").pipe(
                    Effect.annotateLogs({ exitId, cause: String(cause) }),
                    Effect.as(null),
                  ),
                ),
              );
              if (!started) return null;
              slot = { exitId, bridge: started, runtime: null, engine: null, refCount: 0 };
              exitSlots.set(exitId, slot);
            }
            slot.refCount += 1;
            yield* syncExitSlot(slot);
            const target = exitForId(stored, exitId);
            if (
              target?.kind === "account" &&
              (!stored.device ||
                !stored.peers.some(
                  (p) => p.exitId === exitId && p.publicKey === stored.device?.publicKey,
                ))
            ) {
              yield* Effect.forkDetach(reconcile(true).pipe(Effect.ignore));
            }
            return slot;
          }),
        );
        if (!acquired) {
          // Bridge could not bind; fail-closed by pointing at an unroutable loopback proxy
          // so traffic never leaks direct.
          return {
            set: proxyEnvironment({
              bridgeUrl: "http://127.0.0.1:1",
              direct: [...direct, ...(stored.proxy?.skip ?? [])],
            }),
            unset: [],
          };
        }
        yield* Scope.addFinalizer(
          callerScope,
          lock
            .withPermits(1)(
              Effect.gen(function* () {
                const current = exitSlots.get(exitId);
                if (!current || current !== acquired) return;
                current.refCount -= 1;
                if (current.refCount > 0) return;
                exitSlots.delete(exitId);
                yield* Effect.promise(async () => {
                  await current.runtime?.close();
                  await current.bridge.close();
                });
              }),
            )
            .pipe(Effect.ignore),
        );
        const target = exitForId(stored, exitId);
        const bypass = [
          ...direct,
          ...(target?.kind === "proxy" ? target.proxy.skip : (stored.proxy?.skip ?? [])),
        ];
        return {
          set: proxyEnvironment({ bridgeUrl: acquired.bridge.url, direct: bypass }),
          unset: [],
        };
      });

    return {
      state: (computer) =>
        Effect.gen(function* () {
          lastComputerName = computer.name;
          // Fresh enough for the panel without waiting on the console every time.
          if (Date.now() - accountReadAt > 15_000) {
            yield* Effect.forkDetach(reconcile(false).pipe(Effect.ignore));
          }
          return networkStateOf(stored, computer, live());
        }),
      change,
      check,
      acquireExitEnvironment,
    } satisfies NetworkServiceShape;
  });

function makeLoggedRuntime(binary: string | null): TunnelRuntime {
  return makeTunnelRuntime({
    binary,
    log: (message, fields) => {
      Effect.runFork(Effect.logWarning(message).pipe(Effect.annotateLogs(fields ?? {})));
    },
  });
}

function makeLoggedLinkRuntime(
  locate: () => Promise<string>,
  dir: string | null,
): TunnelRuntime<SingBoxOutbound> {
  return makeTunnelRuntime<SingBoxOutbound>({
    binary: null,
    locate,
    start: ({ binary, onLog }) =>
      startSingBox({ binary, dir: dir ?? "", ...(onLog ? { onLog } : {}) }),
    log: (message, fields) => {
      Effect.runFork(Effect.logWarning(message).pipe(Effect.annotateLogs(fields ?? {})));
    },
  });
}

export const NetworkServiceLive = Layer.effect(
  NetworkService,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const config = yield* ServerConfig;
    return yield* makeNetworkService({
      // Only the desktop app has a browser panel of its own (Electron).
      browserProxyPath:
        config.mode === "desktop" ? join(config.stateDir, BROWSER_PROXY_FILE) : null,
      // Share-link exits: sing-box, downloaded here on first use.
      singBox: { dir: join(config.stateDir, "engines") },
      consoleClient: (deviceId) =>
        settings.getSettings.pipe(
          Effect.map((current) => {
            const credentials = consoleCredentialsFrom(current.uno, deviceId);
            return credentials ? makeConsoleNetworkClient(credentials) : null;
          }),
          Effect.orElseSucceed(() => null),
        ),
    });
  }),
);
