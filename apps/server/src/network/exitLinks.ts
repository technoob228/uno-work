/**
 * Share links of proxy protocols (`vless://`, `hysteria2://` / `hy2://`,
 * `ss://`, `trojan://`) → a sing-box outbound (Misha 14.12: "any config, up
 * to Amnezia, Hysteria, VLESS Reality — we just need to connect"). Pure: no
 * I/O, no logging. The outbound runs in sing-box, a separate process
 * (`singBox.ts`); sing-box is GPL-3.0, so it's never linked in.
 *
 * A link Uno can't use gets one sentence for the person and nothing is kept.
 * A sentence never quotes the link back: it holds a key or a password.
 *
 * @module network/exitLinks
 */
import { NETWORK_LABEL_MAX_CHARS, type NetworkLinkProtocol } from "@t3tools/contracts";

/** TLS as sing-box takes it (`tls` of an outbound). */
export interface SingBoxTls {
  readonly enabled: true;
  readonly server_name?: string;
  readonly insecure?: boolean;
  readonly alpn?: ReadonlyArray<string>;
  readonly utls?: { readonly enabled: true; readonly fingerprint: string };
  readonly reality?: {
    readonly enabled: true;
    readonly public_key: string;
    readonly short_id?: string;
  };
}

export type SingBoxTransport =
  | {
      readonly type: "ws";
      readonly path?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly max_early_data?: number;
      readonly early_data_header_name?: string;
    }
  | { readonly type: "grpc"; readonly service_name?: string }
  | { readonly type: "http"; readonly host?: ReadonlyArray<string>; readonly path?: string }
  | { readonly type: "httpupgrade"; readonly host?: string; readonly path?: string }
  | { readonly type: "quic" };

/** One sing-box outbound; `tag` is set by the config builder. */
export type SingBoxOutbound =
  | {
      readonly type: "vless";
      readonly server: string;
      readonly server_port: number;
      readonly uuid: string;
      readonly flow?: string;
      readonly packet_encoding?: string;
      readonly tls?: SingBoxTls;
      readonly transport?: SingBoxTransport;
    }
  | {
      readonly type: "trojan";
      readonly server: string;
      readonly server_port: number;
      readonly password: string;
      readonly tls?: SingBoxTls;
      readonly transport?: SingBoxTransport;
    }
  | {
      readonly type: "hysteria2";
      readonly server: string;
      readonly server_port?: number;
      readonly server_ports?: ReadonlyArray<string>;
      readonly password?: string;
      readonly obfs?: { readonly type: "salamander"; readonly password: string };
      readonly tls: SingBoxTls;
    }
  | {
      readonly type: "shadowsocks";
      readonly server: string;
      readonly server_port: number;
      readonly method: string;
      readonly password: string;
      readonly plugin?: string;
      readonly plugin_opts?: string;
    };

export interface ExitLink {
  readonly protocol: NetworkLinkProtocol;
  /** From the link's `#name`, else the server's host. */
  readonly label: string;
  readonly server: string;
  readonly outbound: SingBoxOutbound;
  /** Keys and passwords in it, for the log redaction. */
  readonly secrets: ReadonlyArray<string>;
}

export type ExitLinkResult =
  | { readonly ok: true; readonly link: ExitLink }
  | { readonly ok: false; readonly reason: string };

const SCHEME_PROTOCOL: Record<string, NetworkLinkProtocol> = {
  vless: "vless",
  hysteria2: "hysteria2",
  hy2: "hysteria2",
  ss: "shadowsocks",
  trojan: "trojan",
};

export const LINK_PROTOCOL_LABEL: Record<NetworkLinkProtocol, string> = {
  vless: "VLESS",
  hysteria2: "Hysteria2",
  shadowsocks: "Shadowsocks",
  trojan: "Trojan",
};

/** Other share links people paste, named for the "can't use yet" sentence. */
const KNOWN_UNSUPPORTED: Record<string, string> = {
  vmess: "VMess",
  tuic: "TUIC",
  hysteria: "Hysteria (v1)",
  ssr: "ShadowsocksR",
  wireguard: "WireGuard links",
  wg: "WireGuard links",
  awg: "AmneziaWG links",
  vpn: "Amnezia (vpn://) links",
  anytls: "AnyTLS",
};

/** Shadowsocks ciphers sing-box speaks. */
const SS_METHODS = new Set([
  "2022-blake3-aes-128-gcm",
  "2022-blake3-aes-256-gcm",
  "2022-blake3-chacha20-poly1305",
  "none",
  "aes-128-gcm",
  "aes-192-gcm",
  "aes-256-gcm",
  "chacha20-ietf-poly1305",
  "xchacha20-ietf-poly1305",
  "aes-128-ctr",
  "aes-192-ctr",
  "aes-256-ctr",
  "aes-128-cfb",
  "aes-192-cfb",
  "aes-256-cfb",
  "rc4-md5",
  "chacha20-ietf",
  "xchacha20",
]);

const UTLS_FINGERPRINTS = new Set([
  "chrome",
  "firefox",
  "edge",
  "safari",
  "360",
  "qq",
  "ios",
  "android",
  "random",
  "randomized",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?)$/;

/** The protocol of a pasted share link this computer can run; null — not one of them. */
export function exitLinkProtocolOf(text: string): NetworkLinkProtocol | null {
  const scheme = /^\s*([a-z0-9+.-]+):\/\//i.exec(text)?.[1]?.toLowerCase();
  return scheme ? (SCHEME_PROTOCOL[scheme] ?? null) : null;
}

/**
 * A pasted share link of a kind Uno can't run: the sentence to show; null —
 * it isn't a link (a wg-quick text, say) or Uno can run it.
 */
export function unsupportedLinkReason(text: string): string | null {
  const scheme = /^\s*([a-z0-9+.-]+):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (!scheme || SCHEME_PROTOCOL[scheme]) return null;
  // Proxies (`socks5://`, `http://`) have their own form.
  if (/^(?:https?|socks[45]?h?)$/.test(scheme)) return null;
  const name = KNOWN_UNSUPPORTED[scheme];
  return name
    ? `Uno can't use ${name} yet.`
    : `Uno can't use ${scheme}:// links. It takes VLESS, Hysteria2, Shadowsocks and Trojan links, and WireGuard / AmneziaWG configs.`;
}

const fail = (reason: string): ExitLinkResult => ({ ok: false, reason });

function decodeComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

const isControl = (code: number) => code < 0x20 || code === 0x7f;

/** Control characters other than tab and line breaks. */
function hasControlChars(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (isControl(code) && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
  }
  return false;
}

function withoutControlChars(text: string): string {
  return Array.from(text, (char) => (isControl(char.charCodeAt(0)) ? " " : char)).join("");
}

/** base64 or base64url, padded or not → text; null when it isn't. */
export function decodeBase64Loose(value: string): string | null {
  const normal = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normal) || normal.length === 0) return null;
  const padded = normal.padEnd(normal.length + ((4 - (normal.length % 4)) % 4), "=");
  const bytes = Buffer.from(padded, "base64");
  const text = bytes.toString("utf8");
  // Not text (a password that only looked like base64): reject.
  if (text.includes("�") || hasControlChars(text)) return null;
  return text;
}

interface Authority {
  readonly userinfo: string | null;
  readonly host: string;
  /** As written: "443", or for Hysteria2 port hopping "443,20000-30000". */
  readonly portText: string;
}

interface SplitLink {
  readonly scheme: string;
  readonly body: string;
  readonly query: URLSearchParams;
  readonly fragment: string | null;
}

/** `scheme://body?query#fragment`, split by hand: ports like `443,2000-3000` break `new URL`. */
function splitLink(text: string): SplitLink | null {
  const match = /^([a-z0-9+.-]+):\/\/([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is.exec(text);
  if (!match?.[1] || match[2] === undefined) return null;
  return {
    scheme: match[1].toLowerCase(),
    body: match[2].replace(/\/+$/, ""),
    query: new URLSearchParams(match[3] ?? ""),
    fragment: match[4] !== undefined ? decodeComponent(match[4]) : null,
  };
}

function splitAuthority(body: string): Authority | null {
  const at = body.lastIndexOf("@");
  const userinfo = at >= 0 ? body.slice(0, at) : null;
  const hostPort = at >= 0 ? body.slice(at + 1) : body;
  const match = /^(\[[0-9a-fA-F:.]+\]|[^:[\]/]+):([0-9,-]+)$/.exec(hostPort);
  if (!match?.[1] || !match[2]) {
    const bare = /^(\[[0-9a-fA-F:.]+\]|[^:[\]/]+)$/.exec(hostPort);
    if (bare?.[1]) return { userinfo, host: bare[1], portText: "" };
    return null;
  }
  return { userinfo, host: match[1], portText: match[2] };
}

function hostOf(raw: string): string | null {
  if (!HOST.test(raw)) return null;
  return raw.replace(/^\[|\]$/g, "");
}

function portOf(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65_535 ? port : null;
}

function labelOf(fragment: string | null, host: string): string {
  const name = withoutControlChars(fragment ?? "").trim();
  const label = name || host;
  return label.length > NETWORK_LABEL_MAX_CHARS
    ? `${label.slice(0, NETWORK_LABEL_MAX_CHARS - 1)}…`
    : label;
}

const truthy = (value: string | null) =>
  value !== null && ["1", "true", "yes"].includes(value.trim().toLowerCase());

function list(value: string | null): ReadonlyArray<string> | undefined {
  const items = (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/** TLS / Reality of a VLESS or Trojan link (`security`, `sni`, `fp`, `pbk`, `sid`, `alpn`, `allowInsecure`). */
function tlsOf(
  query: URLSearchParams,
  host: string,
  name: string,
  defaultSecurity: "none" | "tls",
): { ok: true; tls: SingBoxTls | undefined } | { ok: false; reason: string } {
  const security = (query.get("security") ?? defaultSecurity).trim().toLowerCase() || "none";
  if (security === "none") return { ok: true, tls: undefined };
  if (security !== "tls" && security !== "reality" && security !== "xtls") {
    return {
      ok: false,
      reason: `This ${name} link asks for "${security}" security, which Uno can't use.`,
    };
  }
  const sni = (query.get("sni") ?? query.get("peer") ?? "").trim();
  const fp = (query.get("fp") ?? "").trim().toLowerCase();
  if (fp && !UTLS_FINGERPRINTS.has(fp)) {
    return {
      ok: false,
      reason: `This ${name} link asks for the "${fp}" browser fingerprint, which Uno doesn't know.`,
    };
  }
  const alpn = list(query.get("alpn"));
  const insecure = truthy(query.get("allowInsecure")) || truthy(query.get("insecure"));
  if (security === "reality") {
    const publicKey = (query.get("pbk") ?? query.get("publicKey") ?? "").trim();
    if (!/^[A-Za-z0-9_-]{43}=?$/.test(publicKey)) {
      return { ok: false, reason: `This ${name} link has no valid Reality key (pbk).` };
    }
    const shortId = (query.get("sid") ?? query.get("shortId") ?? "").trim();
    if (shortId && !/^[0-9a-f]{1,16}$/i.test(shortId)) {
      return { ok: false, reason: `This ${name} link has a broken Reality short id (sid).` };
    }
    if (!sni) {
      return { ok: false, reason: `This ${name} link has no server name (sni) for Reality.` };
    }
    return {
      ok: true,
      tls: {
        enabled: true,
        server_name: sni,
        // Reality needs a browser's TLS handshake.
        utls: { enabled: true, fingerprint: fp || "chrome" },
        reality: {
          enabled: true,
          public_key: publicKey,
          ...(shortId ? { short_id: shortId } : {}),
        },
      },
    };
  }
  return {
    ok: true,
    tls: {
      enabled: true,
      server_name: sni || host,
      ...(insecure ? { insecure: true } : {}),
      ...(alpn ? { alpn } : {}),
      ...(fp ? { utls: { enabled: true, fingerprint: fp } } : {}),
    },
  };
}

/** The V2Ray transport of a VLESS or Trojan link (`type`, `path`, `host`, `serviceName`). */
function transportOf(
  query: URLSearchParams,
  name: string,
): { ok: true; transport: SingBoxTransport | undefined } | { ok: false; reason: string } {
  const type = (query.get("type") ?? "tcp").trim().toLowerCase() || "tcp";
  const path = query.get("path")?.trim() || undefined;
  const host = query.get("host")?.trim() || undefined;
  switch (type) {
    case "tcp":
    case "raw": {
      const header = (query.get("headerType") ?? "none").toLowerCase();
      if (header === "http") {
        return {
          ok: true,
          transport: {
            type: "http",
            ...(host ? { host: list(host) ?? [] } : {}),
            ...(path ? { path } : {}),
          },
        };
      }
      return { ok: true, transport: undefined };
    }
    case "ws": {
      // `/path?ed=2048`: early data, as Xray writes it.
      const [wsPath, wsQuery] = (path ?? "/").split("?", 2);
      const ed = Number(new URLSearchParams(wsQuery ?? "").get("ed") ?? query.get("ed") ?? 0);
      return {
        ok: true,
        transport: {
          type: "ws",
          path: wsPath || "/",
          ...(host ? { headers: { Host: host } } : {}),
          ...(ed > 0
            ? { max_early_data: ed, early_data_header_name: "Sec-WebSocket-Protocol" }
            : {}),
        },
      };
    }
    case "grpc": {
      const service = query.get("serviceName")?.trim();
      return {
        ok: true,
        transport: { type: "grpc", ...(service ? { service_name: service } : {}) },
      };
    }
    case "http":
    case "h2":
      return {
        ok: true,
        transport: {
          type: "http",
          ...(host ? { host: list(host) ?? [] } : {}),
          ...(path ? { path } : {}),
        },
      };
    case "httpupgrade":
      return {
        ok: true,
        transport: { type: "httpupgrade", ...(host ? { host } : {}), ...(path ? { path } : {}) },
      };
    case "quic":
      return { ok: true, transport: { type: "quic" } };
    case "xhttp":
    case "splithttp":
      return { ok: false, reason: `This ${name} link uses XHTTP, which Uno can't use yet.` };
    default:
      return {
        ok: false,
        reason: `This ${name} link uses the "${type}" transport, which Uno can't use.`,
      };
  }
}

function parseVless(link: SplitLink): ExitLinkResult {
  const authority = splitAuthority(link.body);
  const uuid = decodeComponent(authority?.userinfo ?? "")?.trim() ?? "";
  if (!authority || !authority.userinfo) return fail("This VLESS link has no user id.");
  if (!UUID.test(uuid)) return fail("This VLESS link's user id isn't a UUID.");
  const host = hostOf(authority.host);
  if (!host) return fail("This VLESS link has no valid server address.");
  const port = portOf(authority.portText);
  if (port === null) return fail("This VLESS link has no valid port.");
  const encryption = (link.query.get("encryption") ?? "none").trim().toLowerCase();
  if (encryption && encryption !== "none") {
    return fail("This VLESS link uses VLESS encryption, which Uno can't use yet.");
  }
  const tls = tlsOf(link.query, host, "VLESS", "none");
  if (!tls.ok) return fail(tls.reason);
  const transport = transportOf(link.query, "VLESS");
  if (!transport.ok) return fail(transport.reason);
  const flow = (link.query.get("flow") ?? "").trim();
  if (flow && flow !== "xtls-rprx-vision" && flow !== "xtls-rprx-vision-udp443") {
    return fail(`This VLESS link asks for the "${flow}" flow, which Uno can't use.`);
  }
  if (flow && transport.transport) {
    return fail("This VLESS link mixes Vision flow with a transport; the server can't take that.");
  }
  return {
    ok: true,
    link: {
      protocol: "vless",
      label: labelOf(link.fragment, host),
      server: host,
      outbound: {
        type: "vless",
        server: host,
        server_port: port,
        uuid,
        ...(flow ? { flow: "xtls-rprx-vision" } : {}),
        packet_encoding: "xudp",
        ...(tls.tls ? { tls: tls.tls } : {}),
        ...(transport.transport ? { transport: transport.transport } : {}),
      },
      secrets: [uuid, ...(tls.tls?.reality?.short_id ? [tls.tls.reality.short_id] : [])],
    },
  };
}

function parseTrojan(link: SplitLink): ExitLinkResult {
  const authority = splitAuthority(link.body);
  const password = decodeComponent(authority?.userinfo ?? "") ?? "";
  if (!authority || !password) return fail("This Trojan link has no password.");
  const host = hostOf(authority.host);
  if (!host) return fail("This Trojan link has no valid server address.");
  const port = authority.portText === "" ? 443 : portOf(authority.portText);
  if (port === null) return fail("This Trojan link has no valid port.");
  const tls = tlsOf(link.query, host, "Trojan", "tls");
  if (!tls.ok) return fail(tls.reason);
  const transport = transportOf(link.query, "Trojan");
  if (!transport.ok) return fail(transport.reason);
  return {
    ok: true,
    link: {
      protocol: "trojan",
      label: labelOf(link.fragment, host),
      server: host,
      outbound: {
        type: "trojan",
        server: host,
        server_port: port,
        password,
        ...(tls.tls ? { tls: tls.tls } : {}),
        ...(transport.transport ? { transport: transport.transport } : {}),
      },
      secrets: [password],
    },
  };
}

function parseHysteria2(link: SplitLink): ExitLinkResult {
  const authority = splitAuthority(link.body);
  if (!authority) return fail("This Hysteria2 link has no valid server address.");
  const host = hostOf(authority.host);
  if (!host) return fail("This Hysteria2 link has no valid server address.");
  const password = decodeComponent(authority.userinfo ?? "") ?? "";
  // Port hopping: `443,20000-30000` in the address, or `mport=`.
  const portText = authority.portText || "443";
  const hops = [portText, link.query.get("mport") ?? ""].join(",").split(",").filter(Boolean);
  let port: number | null = null;
  const ranges: string[] = [];
  for (const hop of hops) {
    const range = /^(\d{1,5})-(\d{1,5})$/.exec(hop);
    if (range?.[1] && range[2]) {
      const from = portOf(range[1]);
      const to = portOf(range[2]);
      if (from === null || to === null || from > to)
        return fail("This Hysteria2 link has a broken port range.");
      ranges.push(`${from}:${to}`);
      continue;
    }
    const single = portOf(hop);
    if (single === null) return fail("This Hysteria2 link has no valid port.");
    if (port === null) port = single;
    else ranges.push(`${single}:${single}`);
  }
  const obfsType = (link.query.get("obfs") ?? "").trim().toLowerCase();
  const obfsPassword = link.query.get("obfs-password") ?? link.query.get("obfsParam") ?? "";
  if (obfsType && obfsType !== "salamander" && obfsType !== "none") {
    return fail(`This Hysteria2 link asks for "${obfsType}" obfuscation, which Uno can't use.`);
  }
  if (obfsType === "salamander" && !obfsPassword) {
    return fail("This Hysteria2 link turns on obfuscation but has no obfuscation password.");
  }
  const sni = (link.query.get("sni") ?? link.query.get("peer") ?? "").trim();
  const pinned = (link.query.get("pinSHA256") ?? "").trim();
  // A pinned certificate Uno can't check: verify it the normal way instead of trusting anything.
  const insecure = !pinned && truthy(link.query.get("insecure"));
  const alpn = list(link.query.get("alpn"));
  return {
    ok: true,
    link: {
      protocol: "hysteria2",
      label: labelOf(link.fragment, host),
      server: host,
      outbound: {
        type: "hysteria2",
        server: host,
        ...(ranges.length > 0
          ? { server_ports: [...(port !== null ? [`${port}:${port}`] : []), ...ranges] }
          : { server_port: port ?? 443 }),
        ...(password ? { password } : {}),
        ...(obfsType === "salamander"
          ? { obfs: { type: "salamander" as const, password: obfsPassword } }
          : {}),
        tls: {
          enabled: true,
          server_name: sni || host,
          ...(insecure ? { insecure: true } : {}),
          ...(alpn ? { alpn } : {}),
        },
      },
      secrets: [password, obfsPassword].filter(Boolean),
    },
  };
}

function parseShadowsocks(link: SplitLink): ExitLinkResult {
  let body = link.body;
  let query = link.query;
  // Old form: everything but the name is base64 — `ss://BASE64(method:pass@host:port)#name`.
  if (!body.includes("@")) {
    const decoded = decodeBase64Loose(decodeComponent(body) ?? "");
    if (!decoded || !decoded.includes("@")) {
      return fail("This Shadowsocks link can't be read.");
    }
    const [inner, innerQuery] = decoded.split("?", 2);
    body = (inner ?? "").replace(/\/+$/, "");
    if (innerQuery) query = new URLSearchParams(innerQuery);
  }
  const authority = splitAuthority(body);
  if (!authority?.userinfo) return fail("This Shadowsocks link has no cipher and password.");
  const host = hostOf(authority.host);
  if (!host) return fail("This Shadowsocks link has no valid server address.");
  const port = portOf(authority.portText);
  if (port === null) return fail("This Shadowsocks link has no valid port.");
  // SIP002: base64url(method:password), or plain percent-encoded (2022 ciphers).
  const raw = decodeComponent(authority.userinfo) ?? "";
  const plain = raw.includes(":") ? raw : null;
  const userinfo = plain ?? decodeBase64Loose(authority.userinfo);
  const colon = userinfo?.indexOf(":") ?? -1;
  if (!userinfo || colon <= 0) return fail("This Shadowsocks link has no cipher and password.");
  const method = userinfo.slice(0, colon).trim().toLowerCase();
  const password = userinfo.slice(colon + 1);
  if (!SS_METHODS.has(method)) {
    return fail(`This Shadowsocks link uses the "${method}" cipher, which Uno can't use.`);
  }
  if (!password && method !== "none") return fail("This Shadowsocks link has no password.");
  let plugin: { plugin: string; plugin_opts?: string } | null = null;
  const pluginText = query.get("plugin");
  if (pluginText) {
    const [name, ...opts] = pluginText.split(";");
    const pluginName = (name ?? "").trim();
    const normalized = pluginName === "simple-obfs" ? "obfs-local" : pluginName;
    if (normalized !== "obfs-local" && normalized !== "v2ray-plugin") {
      return fail(`This Shadowsocks link needs the "${pluginName}" plugin, which Uno can't use.`);
    }
    plugin = { plugin: normalized, ...(opts.length > 0 ? { plugin_opts: opts.join(";") } : {}) };
  }
  return {
    ok: true,
    link: {
      protocol: "shadowsocks",
      label: labelOf(link.fragment, host),
      server: host,
      outbound: {
        type: "shadowsocks",
        server: host,
        server_port: port,
        method,
        password,
        ...plugin,
      },
      secrets: password ? [password] : [],
    },
  };
}

/** A pasted share link → what sing-box needs, or the sentence why not. */
export function parseExitLink(input: string): ExitLinkResult {
  const text = input.trim();
  if (/\s/.test(text)) {
    return fail(
      text.split(/\s+/).filter((part) => /^[a-z0-9+.-]+:\/\//i.test(part)).length > 1
        ? "Paste one link at a time."
        : "This link has spaces or line breaks in it. Paste the link alone.",
    );
  }
  const protocol = exitLinkProtocolOf(text);
  if (!protocol) {
    return fail(unsupportedLinkReason(text) ?? "This isn't a link Uno can use.");
  }
  const split = splitLink(text);
  if (!split) return fail(`This ${LINK_PROTOCOL_LABEL[protocol]} link can't be read.`);
  const result = (() => {
    switch (protocol) {
      case "vless":
        return parseVless(split);
      case "trojan":
        return parseTrojan(split);
      case "hysteria2":
        return parseHysteria2(split);
      case "shadowsocks":
        return parseShadowsocks(split);
    }
  })();
  if (!result.ok) return result;
  return {
    ok: true,
    link: { ...result.link, secrets: [...new Set([text, ...result.link.secrets])] },
  };
}
