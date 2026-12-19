import { Schema } from "effect";

// ===============================
// Network (12.11.2026; proxy 26.11.2026)
// ===============================
//
// The sidebar's shield: from where Uno Work goes online. The daemon's
// `/api/manager/network` is the whole contract (`apps/server/src/network/`).
//
// Two kinds of exits:
// - a tunnel (Uno's addresses, the person's computers and servers, imported
//   configs) — WireGuard / AmneziaWG / OpenVPN; on a Mac it needs the app's
//   network extension. Not in this daemon yet: `tunnel: false`.
// - a proxy the person brings (HTTP, HTTPS or SOCKS5; Misha, 26.11: "add a
//   proxy, set up in the app's environment"). Everything Uno Work starts on
//   this computer — agents, terminals, the apps and dev servers it runs —
//   gets it in its environment (HTTP_PROXY / HTTPS_PROXY / ALL_PROXY /
//   NO_PROXY), pointing at a local bridge of the daemon: the proxy's password
//   stays in the daemon, never in a child's environment, a config or a log.
//
// Tunnel (27.11, Misha: "now like this, strict mode later"): the daemon runs
// uno-net and the same bridge forwards to its SOCKS, on a Mac too, without
// the network extension. App level: what honours proxy settings goes through
// the tunnel or nowhere; apps that ignore them go direct. `strict: false`
// says so; strict mode (everything or offline, incl. Docker) comes with the
// macOS extension / Uno's node gateway.

export const NETWORK_PROXY_EXIT_ID = "proxy";
export const NETWORK_EXTRA_PROXY_EXIT_PREFIX = "proxy-";
export const NETWORK_CONFIG_MAX_CHARS = 16_384;
export const NETWORK_LABEL_MAX_CHARS = 64;

/** How the person's proxy is spoken to. `https` — TLS to the proxy itself. */
export const NetworkProxyScheme = Schema.Literals(["http", "https", "socks5"]);
export type NetworkProxyScheme = typeof NetworkProxyScheme.Type;

export const NETWORK_PROXY_HOST_MAX_CHARS = 253;
export const NETWORK_PROXY_CREDENTIAL_MAX_CHARS = 255;
/** Hosts the person adds to "Skip for" (beyond localhost and Uno's own). */
export const NETWORK_PROXY_SKIP_MAX = 32;

/** What the person types in the proxy form. */
export const NetworkProxyInput = Schema.Struct({
  /** Optional display name (e.g. "Work US Proxy"). Defaults to host:port. */
  label: Schema.optional(Schema.String.check(Schema.isMaxLength(NETWORK_LABEL_MAX_CHARS))),
  scheme: NetworkProxyScheme,
  host: Schema.String.check(Schema.isMaxLength(NETWORK_PROXY_HOST_MAX_CHARS)),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
  /** Empty or absent: no login. */
  username: Schema.optional(
    Schema.String.check(Schema.isMaxLength(NETWORK_PROXY_CREDENTIAL_MAX_CHARS)),
  ),
  /**
   * Absent: keep the saved one (the form never gets it back). Empty string:
   * no password.
   */
  password: Schema.optional(
    Schema.String.check(Schema.isMaxLength(NETWORK_PROXY_CREDENTIAL_MAX_CHARS)),
  ),
  /** Extra hosts that go direct ("*.corp.example", "10.0.0.0/8"). */
  skip: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(NETWORK_PROXY_HOST_MAX_CHARS))).check(
      Schema.isMaxLength(NETWORK_PROXY_SKIP_MAX),
    ),
  ),
});
export type NetworkProxyInput = typeof NetworkProxyInput.Type;

/**
 * The last "Check": an address echo fetched through the proxy.
 * `failed.reason` is a sentence for the person.
 */
export const NetworkProxyCheck = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    /** The address sites see. */
    ip: Schema.String,
    /** ISO 3166 alpha-2, null when the echo didn't say. */
    country: Schema.NullOr(Schema.String),
    latencyMs: Schema.Number,
    at: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    reason: Schema.String,
    at: Schema.String,
  }),
]);
export type NetworkProxyCheck = typeof NetworkProxyCheck.Type;

/** The saved proxy as the form shows it: never the password. */
export const NetworkProxyInfo = Schema.Struct({
  scheme: NetworkProxyScheme,
  host: Schema.String,
  port: Schema.Number,
  username: Schema.NullOr(Schema.String),
  hasPassword: Schema.Boolean,
  skip: Schema.Array(Schema.String),
  /** Always direct, whatever the person adds: loopback and Uno's own hosts. */
  alwaysDirect: Schema.Array(Schema.String),
  check: Schema.NullOr(NetworkProxyCheck),
});
export type NetworkProxyInfo = typeof NetworkProxyInfo.Type;

export const NetworkExitKind = Schema.Literals(["uno", "computer", "server", "config", "proxy"]);
export type NetworkExitKind = typeof NetworkExitKind.Type;

/**
 * How the tunnel to the exit is carried. `auto` tries WireGuard, then
 * AmneziaWG where WireGuard is blocked, then OpenVPN over TCP 443.
 */
export const NetworkProtocol = Schema.Literals(["auto", "wireguard", "amneziawg", "openvpn"]);
export type NetworkProtocol = typeof NetworkProtocol.Type;
/**
 * Share-link exits (14.12): `vless://`, `hysteria2://` / `hy2://`, `ss://`,
 * `trojan://`, pasted into the same "import" as a wg-quick config. They run
 * in sing-box (a separate process the daemon downloads once, pinned and
 * checked by SHA-256) behind the same local bridge; this computer's only.
 */
export const NetworkLinkProtocol = Schema.Literals(["vless", "hysteria2", "shadowsocks", "trojan"]);
export type NetworkLinkProtocol = typeof NetworkLinkProtocol.Type;
export const NETWORK_LINK_PROTOCOLS: ReadonlyArray<NetworkLinkProtocol> = [
  "vless",
  "hysteria2",
  "shadowsocks",
  "trojan",
];

export const NetworkTransport = Schema.Literals(["wireguard", "amneziawg", "openvpn"]);
export type NetworkTransport = typeof NetworkTransport.Type;

/** Either a classic tunnel transport or a sing-box share-link protocol (Uno Work 2.0). */
export const NetworkAnyTransport = Schema.Union([NetworkTransport, NetworkLinkProtocol]);
export type NetworkAnyTransport = typeof NetworkAnyTransport.Type;

export const NetworkAddressType = Schema.Literals(["clean", "datacenter", "unknown"]);
export type NetworkAddressType = typeof NetworkAddressType.Type;

export const NetworkExit = Schema.Struct({
  id: Schema.String,
  kind: NetworkExitKind,
  /** "Germany", "uno-work", "VPS Amsterdam", "proxy.example.com". */
  label: Schema.String,
  /** ISO 3166 alpha-2 of where the address is ("DE"); null when unknown. */
  country: Schema.NullOr(Schema.String),
  city: Schema.NullOr(Schema.String),
  /** The public address sites see; null until known. */
  address: Schema.NullOr(Schema.String),
  /** Round trip from this computer, ms; null when not measured or unreachable. */
  latencyMs: Schema.NullOr(Schema.Number),
  online: Schema.Boolean,
  /**
   * Who the address belongs to, as sites see it: `clean` — a home internet
   * provider; `datacenter` — a hosting company; `unknown` — not checked.
   */
  addressType: NetworkAddressType,
  /** What it can carry. An imported config carries only its own; a proxy none. */
  protocols: Schema.Array(NetworkTransport),
  /**
   * Share-link protocol for sing-box exits (`vless` / `hysteria2` / `shadowsocks` /
   * `trojan`). Separate optional field so `protocols` stays strictly `NetworkTransport`
   * for release 1.x clients.
   */
  linkProtocol: Schema.optional(Schema.NullOr(NetworkLinkProtocol)),
  /**
   * Proxy scheme (`http` / `https` / `socks5`) for saved proxy exits, so additional
   * proxies carry their own type independently of the primary `NetworkState.proxy`.
   */
  proxyScheme: Schema.optional(Schema.NullOr(NetworkProxyScheme)),
  /** Why it can't be picked or used right now ("Setting up…", "Soon"); null — fine. */
  note: Schema.optional(Schema.NullOr(Schema.String)),
  /** The person may remove it here (an imported config). */
  removable: Schema.optional(Schema.Boolean),
});
export type NetworkExit = typeof NetworkExit.Type;

/**
 * off — the computer's own connection;
 * connecting — turned on, the tunnel (or the proxy check) is coming up;
 * on — what Uno Work starts goes out through the exit;
 * down — turned on but the exit doesn't answer: nothing goes out (no leak).
 */
export const NetworkStatus = Schema.Literals(["off", "connecting", "on", "down"]);
export type NetworkStatus = typeof NetworkStatus.Type;

export const NetworkComputer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The computer this daemon runs on. */
  current: Schema.Boolean,
  /** cloud — all its traffic goes through a tunnel exit; desktop — what Uno Work starts. */
  kind: Schema.Literals(["cloud", "desktop"]),
  /**
   * asleep — joins with Network as it is when it wakes;
   * permission — waits for the person to allow the network extension once.
   */
  status: Schema.Union([NetworkStatus, Schema.Literals(["asleep", "permission"])]),
});
export type NetworkComputer = typeof NetworkComputer.Type;

export const NetworkState = Schema.Struct({
  available: Schema.Boolean,
  /** The daemon can carry tunnel exits (WireGuard / AmneziaWG / OpenVPN). */
  tunnel: Schema.Boolean,
  enabled: Schema.Boolean,
  status: NetworkStatus,
  exitId: Schema.NullOr(Schema.String),
  exits: Schema.Array(NetworkExit),
  protocol: NetworkProtocol,
  /** What carries the tunnel right now (what `auto` picked); null while off or on a proxy. */
  activeProtocol: Schema.NullOr(NetworkTransport),
  /**
   * Active share-link protocol when routed through a sing-box share-link exit.
   * Separate optional field so `activeProtocol` stays strictly `NetworkTransport | null`
   * for release 1.x clients.
   */
  activeLinkProtocol: Schema.optional(Schema.NullOr(NetworkLinkProtocol)),
  computers: Schema.Array(NetworkComputer),
  /** needed — this computer's network extension isn't allowed yet. */
  permission: Schema.Literals(["granted", "needed"]),
  /** Another VPN already on this computer (corporate, personal); Uno goes through it. */
  otherVpn: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  /** Since when it has been on (ISO), for "on since". */
  since: Schema.NullOr(Schema.String),
  /** The person's proxy on this computer; null — none saved. */
  proxy: Schema.NullOr(NetworkProxyInfo),
  /**
   * true — everything goes through the exit or nowhere (network extension,
   * node gateway). false / absent — app level: what Uno Work starts and
   * honours proxy settings; apps that ignore them go direct.
   */
  strict: Schema.optional(Schema.Boolean),
  /** Why it's down or still connecting, a sentence for the person; null — nothing to say. */
  reason: Schema.optional(Schema.NullOr(Schema.String)),
  /** Can this computer import a WireGuard / AmneziaWG config (the engine is installed)? */
  canImport: Schema.optional(Schema.Boolean),
  /**
   * Share links this computer can take through `importConfig` (sing-box runs
   * here; downloaded on first use). Absent or empty — none (an older daemon,
   * or a platform without sing-box).
   */
  linkProtocols: Schema.optional(Schema.Array(NetworkLinkProtocol)),
});

/**
 * A wg-quick / AmneziaWG config the person pastes or opens, or a share link
 * (`vless://`, `hysteria2://`, `hy2://`, `ss://`, `trojan://`): the daemon
 * tells them apart.
 */
export const NetworkConfigImport = Schema.Struct({
  conf: Schema.String.check(Schema.isMaxLength(NETWORK_CONFIG_MAX_CHARS)),
  label: Schema.optional(Schema.String.check(Schema.isMaxLength(NETWORK_LABEL_MAX_CHARS))),
  /** false — save it as an exit without switching this computer to it. Default true. */
  activate: Schema.optional(Schema.Boolean),
});
export type NetworkConfigImport = typeof NetworkConfigImport.Type;
export type NetworkState = typeof NetworkState.Type;

/** `POST /api/manager/network`. */
export const NetworkChangeInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  exitId: Schema.optional(Schema.String),
  protocol: Schema.optional(NetworkProtocol),
  /** Ask the system to allow the network extension (macOS shows its own prompt). */
  askPermission: Schema.optional(Schema.Boolean),
  /** Save the default proxy (and check it); null — forget it (Network goes off if it was on it). */
  proxy: Schema.optional(Schema.NullOr(NetworkProxyInput)),
  /** Add an additional named proxy exit (`proxy-<id>`); keeps computer Network unchanged unless `activate: true`. */
  addProxy: Schema.optional(
    Schema.Struct({
      proxy: NetworkProxyInput,
      activate: Schema.optional(Schema.Boolean),
    }),
  ),
  /** Add an imported config as an exit (and switch to it). */
  importConfig: Schema.optional(NetworkConfigImport),
  /** Remove an imported config or additional proxy exit (Network goes off if it was on it). */
  removeExitId: Schema.optional(Schema.String),
});
export type NetworkChangeInput = typeof NetworkChangeInput.Type;

/** `POST /api/manager/network/check`: the saved proxy, or the one typed in the form (not saved). */
export const NetworkCheckInput = Schema.Struct({
  proxy: Schema.optional(NetworkProxyInput),
  /**
   * A saved exit of this computer to check (a proxy, a config or a link),
   * whether or not this computer goes out through it now.
   */
  exitId: Schema.optional(Schema.String),
});
export type NetworkCheckInput = typeof NetworkCheckInput.Type;
