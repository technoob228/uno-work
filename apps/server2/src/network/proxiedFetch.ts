/**
 * Outbound `fetch` for daemon-initiated downloads (CLI installers, managed
 * Node.js, npm version checks) that must follow Uno Work's active proxy /
 * per-connection network exit instead of leaking the host's datacenter IP.
 *
 * Node only reads `NODE_USE_ENV_PROXY` at startup, and the daemon intentionally
 * starts without it so Uno's own control-plane traffic stays direct
 * (`proxyEnv.ts`). Any daemon-side request to third-party hosts therefore uses
 * {@link createProxiedFetch}, which reads proxy variables dynamically from the
 * supplied environment (`process.env` by default) and tunnels through
 * `proxyDial.ts` (HTTP CONNECT, HTTPS proxy, or SOCKS5).
 *
 * Fail-closed: if a proxy is configured for the URL and cannot be parsed or
 * reached (including a `"blocked"` local bridge), the request rejects — it
 * never silently falls back to a direct connection.
 */
import * as Http from "node:http";
import * as Https from "node:https";
import * as Net from "node:net";
import { Readable } from "node:stream";
import * as Tls from "node:tls";

import { basicProxyAuthorization, dialThroughProxy, type UpstreamProxy } from "./proxyDial.ts";

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** Parse `http://`, `https://`, `socks5://` or `socks5h://` proxy URL. */
export function parseProxyUrl(raw: string): UpstreamProxy {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid proxy URL in environment.");
  }
  let scheme: UpstreamProxy["scheme"];
  let defaultPort: number;
  switch (parsed.protocol) {
    case "http:":
      scheme = "http";
      defaultPort = 80;
      break;
    case "https:":
      scheme = "https";
      defaultPort = 443;
      break;
    case "socks5:":
    case "socks5h:":
      scheme = "socks5";
      defaultPort = 1080;
      break;
    default:
      throw new Error(`Unsupported proxy protocol "${parsed.protocol}".`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host) {
    throw new Error("Proxy URL is missing a host.");
  }
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Proxy URL has an invalid port.");
  }
  return {
    scheme,
    host,
    port,
    username: parsed.username ? decodeURIComponent(parsed.username) : null,
    password: parsed.password ? decodeURIComponent(parsed.password) : null,
  };
}

function ipv4ToInt(address: string): number | null {
  if (Net.isIP(address) !== 4) return null;
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return null;
  }
  return (
    ((parts[0]! << 24) >>> 0) + ((parts[1]! << 16) >>> 0) + ((parts[2]! << 8) >>> 0) + parts[3]!
  );
}

function matchesIpv4Cidr(hostIp: number, entry: string): boolean {
  const slash = entry.indexOf("/");
  if (slash < 0) return false;
  const base = ipv4ToInt(entry.slice(0, slash));
  const bits = Number(entry.slice(slash + 1));
  if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffff_ffff << (32 - bits)) >>> 0;
  return (hostIp & mask) === (base & mask);
}

function splitEntryHostPort(raw: string): { readonly host: string; readonly port: string | null } {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end > 0) {
      const host = trimmed.slice(1, end);
      const rest = trimmed.slice(end + 1);
      const port = rest.startsWith(":") ? rest.slice(1) : null;
      return { host, port };
    }
  }
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon > 0 && firstColon === lastColon) {
    return { host: trimmed.slice(0, firstColon), port: trimmed.slice(firstColon + 1) };
  }
  return { host: trimmed, port: null };
}

/** True when `url` matches an entry in `NO_PROXY`. */
export function shouldBypassProxy(url: URL, noProxy: string | undefined): boolean {
  if (!noProxy) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const hostIp = ipv4ToInt(host);
  for (const token of noProxy.split(/[,\s]+/)) {
    const entry = token.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    if (hostIp !== null && entry.includes("/") && matchesIpv4Cidr(hostIp, entry)) return true;
    const { host: entryHost, port: entryPort } = splitEntryHostPort(entry);
    if (entryPort && entryPort !== port) continue;
    const bare = entryHost.startsWith(".") ? entryHost.slice(1) : entryHost;
    if (!bare) continue;
    if (host === bare) return true;
    if (Net.isIP(host) === 0 && host.endsWith(`.${bare}`)) return true;
  }
  return false;
}

/**
 * The proxy `url` must use according to `env`, or `null` when it should go
 * direct. Throws if a proxy variable is set for `url` but cannot be parsed.
 */
export function resolveProxyForUrl(url: URL, env: NodeJS.ProcessEnv): UpstreamProxy | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (shouldBypassProxy(url, env.NO_PROXY ?? env.no_proxy)) return null;
  const raw =
    url.protocol === "https:"
      ? (env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy)
      : (env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY ?? env.all_proxy);
  if (!raw || raw.trim() === "") return null;
  return parseProxyUrl(raw);
}

export interface ProxiedFetchOptions {
  /** Extra TLS options (primarily for tests using a local self-signed CA). */
  readonly tlsOptions?: Pick<Tls.ConnectionOptions, "ca" | "rejectUnauthorized">;
  /** Fallback direct fetch when no proxy applies (defaults to `globalThis.fetch`). */
  readonly directFetch?: typeof globalThis.fetch;
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException(
    typeof reason === "string" ? reason : "The operation was aborted.",
    "AbortError",
  );
}

/**
 * `promise`, or the abort, whichever comes first. A socket that arrives after
 * the abort has no owner and no 'error' listener: `disposeLate` closes it, or a
 * later reset of that socket would crash the daemon.
 */
function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
  onAbort?: () => void,
  disposeLate?: (value: T) => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbort?.();
    promise.then(disposeLate, () => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let aborted = false;
    const handleAbort = () => {
      aborted = true;
      onAbort?.();
      reject(abortError(signal));
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort);
        if (aborted) {
          disposeLate?.(value);
          return;
        }
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", handleAbort);
        reject(error);
      },
    );
  });
}

function headersToOutgoing(headers: Headers): Http.OutgoingHttpHeaders {
  const out: Http.OutgoingHttpHeaders = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function incomingToHeaders(incoming: Http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

async function normalizeBody(body: RequestInit["body"]): Promise<Buffer | null> {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  const arrayBuffer = await new Response(body).arrayBuffer();
  return Buffer.from(arrayBuffer);
}

function openTlsOverSocket(
  rawSocket: Net.Socket,
  host: string,
  tlsOptions?: ProxiedFetchOptions["tlsOptions"],
): Promise<Tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const tlsSocket = Tls.connect({
      socket: rawSocket,
      host,
      servername: Net.isIP(host) === 0 ? host : undefined,
      ...tlsOptions,
    });
    const onError = (error: Error) => {
      tlsSocket.destroy();
      reject(error);
    };
    tlsSocket.once("error", onError);
    tlsSocket.once("secureConnect", () => {
      tlsSocket.off("error", onError);
      resolve(tlsSocket);
    });
  });
}

async function sendOnceThroughProxy(input: {
  readonly url: URL;
  readonly proxy: UpstreamProxy;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Buffer | null;
  readonly signal: AbortSignal | null | undefined;
  readonly tlsOptions?: ProxiedFetchOptions["tlsOptions"];
}): Promise<Http.IncomingMessage> {
  const { url, proxy, method, headers, body, signal, tlsOptions } = input;
  if (signal?.aborted) throw abortError(signal);

  const targetHost = url.hostname.replace(/^\[|\]$/g, "");
  const targetPort = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  const outgoingHeaders = headersToOutgoing(headers);
  if (!outgoingHeaders["host"]) outgoingHeaders["host"] = url.host;
  if (body !== null && !outgoingHeaders["content-length"]) {
    outgoingHeaders["content-length"] = String(body.byteLength);
  }

  // Plain HTTP over an HTTP(S) proxy uses absolute-URI forwarding; HTTPS (or any
  // traffic over SOCKS5) tunnels via proxyDial first.
  const useTunnel = url.protocol === "https:" || proxy.scheme === "socks5";
  let tunnelSocket: Net.Socket | null = null;
  if (useTunnel) {
    const rawSocket = await raceWithAbort(
      dialThroughProxy(proxy, targetHost, targetPort),
      signal,
      undefined,
      (late) => late.destroy(),
    );
    if (signal?.aborted) {
      rawSocket.destroy();
      throw abortError(signal);
    }
    if (url.protocol === "https:") {
      try {
        tunnelSocket = await raceWithAbort(
          openTlsOverSocket(rawSocket, targetHost, tlsOptions),
          signal,
          () => rawSocket.destroy(),
          (late) => late.destroy(),
        );
      } catch (error) {
        rawSocket.destroy();
        throw error;
      }
    } else {
      tunnelSocket = rawSocket;
    }
  }

  return new Promise<Http.IncomingMessage>((resolve, reject) => {
    let settled = false;
    let req: Http.ClientRequest;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      tunnelSocket?.destroy();
      reject(error);
    };

    const onAbort = () => {
      const error = signal ? abortError(signal) : new Error("Aborted");
      req?.destroy(error);
      fail(error);
    };

    if (useTunnel && tunnelSocket) {
      const activeSocket = tunnelSocket;
      req = Http.request(
        {
          host: targetHost,
          port: targetPort,
          method,
          path: `${url.pathname}${url.search}`,
          headers: outgoingHeaders,
          createConnection: () => activeSocket,
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(res);
        },
      );
    } else {
      const auth = basicProxyAuthorization(proxy);
      const proxyHeaders: Http.OutgoingHttpHeaders = auth
        ? { ...outgoingHeaders, "proxy-authorization": auth }
        : outgoingHeaders;
      const requestFn = proxy.scheme === "https" ? Https.request : Http.request;
      req = requestFn(
        {
          host: proxy.host,
          port: proxy.port,
          method,
          path: url.href,
          headers: proxyHeaders,
          agent: false,
          ...(proxy.scheme === "https" && Net.isIP(proxy.host) === 0
            ? { servername: proxy.host }
            : {}),
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(res);
        },
      );
    }

    req.once("error", fail);
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (body !== null) req.write(body);
    req.end();
  });
}

function incomingToResponse(
  res: Http.IncomingMessage,
  method: string,
  signal: AbortSignal | null | undefined,
): Response {
  const status = res.statusCode ?? 502;
  const statusText = res.statusMessage ?? "";
  const headers = incomingToHeaders(res.headers);
  if (method.toUpperCase() === "HEAD" || NULL_BODY_STATUSES.has(status)) {
    res.resume();
    return new Response(null, { status, statusText, headers });
  }
  if (signal) {
    const onAbort = () => {
      res.destroy(abortError(signal));
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
      const detach = () => signal.removeEventListener("abort", onAbort);
      res.once("end", detach);
      res.once("close", detach);
      res.once("error", detach);
    }
  }
  const webBody = Readable.toWeb(res) as ReadableStream<Uint8Array>;
  return new Response(webBody, { status, statusText, headers });
}

/**
 * Returns a `fetch`-compatible function that reads proxy settings from
 * `getEnv()` on each call (and each redirect hop) and routes matching traffic
 * through the proxy instead of going direct.
 */
export function createProxiedFetch(
  getEnv: () => NodeJS.ProcessEnv = () => process.env,
  options: ProxiedFetchOptions = {},
): typeof globalThis.fetch {
  const directFetch = options.directFetch ?? globalThis.fetch;

  const proxiedFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const initialUrl = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const initialMethod = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const initialHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => initialHeaders.set(key, value));
    }
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const redirectMode = init?.redirect ?? (input instanceof Request ? input.redirect : "follow");

    const env = getEnv();
    const firstProxy = resolveProxyForUrl(initialUrl, env);
    if (!firstProxy) {
      return directFetch(input, init);
    }

    let currentUrl = initialUrl;
    let currentMethod = initialMethod;
    let currentHeaders = initialHeaders;
    let currentBody = await normalizeBody(
      init?.body ??
        (input instanceof Request && input.body ? await input.clone().arrayBuffer() : null),
    );

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const proxy = hop === 0 ? firstProxy : resolveProxyForUrl(currentUrl, getEnv());
      if (!proxy) {
        return directFetch(currentUrl, {
          method: currentMethod,
          headers: currentHeaders,
          ...(currentBody !== null ? { body: new Uint8Array(currentBody) } : {}),
          redirect: redirectMode,
          ...(signal ? { signal } : {}),
        });
      }

      const incoming = await sendOnceThroughProxy({
        url: currentUrl,
        proxy,
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        signal,
        ...(options.tlsOptions ? { tlsOptions: options.tlsOptions } : {}),
      });
      const status = incoming.statusCode ?? 502;
      const location = incoming.headers.location;
      if (REDIRECT_STATUSES.has(status) && location) {
        if (redirectMode === "error") {
          incoming.destroy();
          throw new TypeError("fetch failed: redirect mode is set to error");
        }
        if (redirectMode === "manual") {
          return incomingToResponse(incoming, currentMethod, signal);
        }
        incoming.resume();
        if (hop === MAX_REDIRECTS) {
          throw new TypeError("fetch failed: too many redirects");
        }
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.origin !== currentUrl.origin) {
          currentHeaders.delete("authorization");
          currentHeaders.delete("cookie");
        }
        if (status === 303 || ((status === 301 || status === 302) && currentMethod === "POST")) {
          currentMethod = "GET";
          currentBody = null;
          currentHeaders.delete("content-length");
          currentHeaders.delete("content-type");
        }
        currentUrl = nextUrl;
        continue;
      }

      return incomingToResponse(incoming, currentMethod, signal);
    }

    throw new TypeError("fetch failed: too many redirects");
  };

  return proxiedFetch as typeof globalThis.fetch;
}
