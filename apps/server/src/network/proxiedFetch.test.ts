import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as Http from "node:http";
import * as Https from "node:https";
import * as Net from "node:net";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createProxiedFetch,
  parseProxyUrl,
  resolveProxyForUrl,
  shouldBypassProxy,
} from "./proxiedFetch.ts";
import { startProxyBridge, type ProxyBridge } from "./proxyBridge.ts";

function listen(server: Net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as Net.AddressInfo).port));
  });
}

function generateLocalhostCert(): { readonly key: string; readonly cert: string } {
  const dir = mkdtempSync(Path.join(Os.tmpdir(), "uno-proxied-fetch-tls-"));
  try {
    const keyPath = Path.join(dir, "key.pem");
    const certPath = Path.join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:localhost",
      ],
      { stdio: "ignore" },
    );
    return {
      key: readFileSync(keyPath, "utf8"),
      cert: readFileSync(certPath, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("parseProxyUrl & shouldBypassProxy", () => {
  it("parses http, https and socks5 URLs with encoded credentials", () => {
    expect(parseProxyUrl("http://uno:sec%3Aret@127.0.0.1:8123")).toEqual({
      scheme: "http",
      host: "127.0.0.1",
      port: 8123,
      username: "uno",
      password: "sec:ret",
    });
    expect(parseProxyUrl("socks5h://proxy.example")).toEqual({
      scheme: "socks5",
      host: "proxy.example",
      port: 1080,
      username: null,
      password: null,
    });
  });

  it("throws on invalid or unsupported proxy URLs instead of silently bypassing", () => {
    expect(() => parseProxyUrl("not-a-url")).toThrow();
    expect(() => parseProxyUrl("ftp://proxy.example:21")).toThrow();
  });

  it("matches NO_PROXY domains, suffixes, ports and IPv4 CIDRs", () => {
    const noProxy = "localhost,127.0.0.1,.uno.place,10.0.0.0/8,example.com:8443";
    expect(shouldBypassProxy(new URL("https://api.uno.place/v1"), noProxy)).toBe(true);
    expect(shouldBypassProxy(new URL("https://uno.place/"), noProxy)).toBe(true);
    expect(shouldBypassProxy(new URL("https://notuno.place/"), noProxy)).toBe(false);
    expect(shouldBypassProxy(new URL("http://10.42.0.5:8080/x"), noProxy)).toBe(true);
    expect(shouldBypassProxy(new URL("http://11.0.0.1/x"), noProxy)).toBe(false);
    expect(shouldBypassProxy(new URL("https://example.com:8443/a"), noProxy)).toBe(true);
    expect(shouldBypassProxy(new URL("https://example.com:443/a"), noProxy)).toBe(false);
    expect(shouldBypassProxy(new URL("https://any.host/"), "*")).toBe(true);
  });

  it("picks protocol-specific env vars and fails closed on bad proxy string", () => {
    expect(
      resolveProxyForUrl(new URL("https://storage.googleapis.com/a"), {
        HTTPS_PROXY: "http://uno:tok@127.0.0.1:9000",
        NO_PROXY: ".uno.place",
      }),
    ).toEqual({
      scheme: "http",
      host: "127.0.0.1",
      port: 9000,
      username: "uno",
      password: "tok",
    });
    expect(
      resolveProxyForUrl(new URL("https://console.uno.place/a"), {
        HTTPS_PROXY: "http://uno:tok@127.0.0.1:9000",
        NO_PROXY: ".uno.place",
      }),
    ).toBeNull();
    expect(() =>
      resolveProxyForUrl(new URL("https://nodejs.org/dist"), {
        HTTPS_PROXY: "://broken",
      }),
    ).toThrow();
  });
});

describe("createProxiedFetch", () => {
  const seen: string[] = [];
  let httpTarget: Http.Server;
  let httpTargetPort: number;
  let httpsTarget: Https.Server;
  let httpsTargetPort: number;
  let upstreamProxy: Http.Server;
  let upstreamProxyPort: number;
  let bridge: ProxyBridge;
  let tlsCert: string;

  beforeAll(async () => {
    const generated = generateLocalhostCert();
    tlsCert = generated.cert;

    httpTarget = Http.createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "/final" }).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, path: request.url }));
    });
    httpTargetPort = await listen(httpTarget);

    httpsTarget = Https.createServer(
      { key: generated.key, cert: generated.cert },
      (request, response) => {
        if (request.url === "/redirect") {
          response.writeHead(302, { location: "/final" }).end();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ tls: true, path: request.url }));
      },
    );
    httpsTargetPort = await listen(httpsTarget);

    upstreamProxy = Http.createServer((request, response) => {
      seen.push(`HTTP ${request.url}`);
      const url = new URL(request.url ?? "");
      const out = Http.request(
        {
          host: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          headers: { host: url.host },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      out.end();
    });
    upstreamProxy.on("connect", (request: Http.IncomingMessage, client: Net.Socket) => {
      seen.push(`CONNECT ${request.url}`);
      const [host, port] = (request.url ?? "").split(":");
      const remote = Net.connect(Number(port), host, () => {
        client.write("HTTP/1.1 200 OK\r\n\r\n");
        remote.pipe(client);
        client.pipe(remote);
      });
      remote.on("error", () => client.destroy());
    });
    upstreamProxyPort = await listen(upstreamProxy);

    bridge = await startProxyBridge({
      token: "test-bridge-token",
      port: 0,
      upstream: {
        scheme: "http",
        host: "127.0.0.1",
        port: upstreamProxyPort,
        username: null,
        password: null,
      },
    });
  });

  afterAll(async () => {
    await bridge.close();
    await new Promise<void>((resolve) => upstreamProxy.close(() => resolve()));
    await new Promise<void>((resolve) => httpTarget.close(() => resolve()));
    await new Promise<void>((resolve) => httpsTarget.close(() => resolve()));
  });

  it("routes HTTP and HTTPS requests through the active bridge and picks up env changes dynamically", async () => {
    seen.length = 0;
    const env: NodeJS.ProcessEnv = {};
    let directCalls = 0;
    const proxiedFetch = createProxiedFetch(() => env, {
      tlsOptions: { ca: tlsCert },
      directFetch: (async (...args: Parameters<typeof globalThis.fetch>) => {
        directCalls += 1;
        return globalThis.fetch(...args);
      }) as typeof globalThis.fetch,
    });

    // No proxy yet → goes direct.
    const directRes = await proxiedFetch(`http://127.0.0.1:${httpTargetPort}/before`);
    expect(await directRes.json()).toEqual({ ok: true, path: "/before" });
    expect(directCalls).toBe(1);
    expect(seen).toEqual([]);

    // Network turned on later → same fetch instance now tunnels through the bridge.
    env.HTTP_PROXY = bridge.url;
    env.HTTPS_PROXY = bridge.url;
    env.NO_PROXY = ".uno.place";

    const httpRes = await proxiedFetch(`http://127.0.0.1:${httpTargetPort}/after`);
    expect(await httpRes.json()).toEqual({ ok: true, path: "/after" });
    expect(directCalls).toBe(1);
    expect(seen).toContain(`HTTP http://127.0.0.1:${httpTargetPort}/after`);

    const httpsRes = await proxiedFetch(`https://127.0.0.1:${httpsTargetPort}/manifest.json`, {
      redirect: "error",
    });
    expect(await httpsRes.json()).toEqual({ tls: true, path: "/manifest.json" });
    expect(directCalls).toBe(1);
    expect(seen).toContain(`CONNECT 127.0.0.1:${httpsTargetPort}`);
  });

  it("handles redirect: follow and redirect: error through the proxy", async () => {
    const proxiedFetch = createProxiedFetch(
      () => ({ HTTP_PROXY: bridge.url, HTTPS_PROXY: bridge.url }),
      { tlsOptions: { ca: tlsCert } },
    );

    const followed = await proxiedFetch(`https://127.0.0.1:${httpsTargetPort}/redirect`);
    expect(await followed.json()).toEqual({ tls: true, path: "/final" });

    await expect(
      proxiedFetch(`https://127.0.0.1:${httpsTargetPort}/redirect`, { redirect: "error" }),
    ).rejects.toThrow(/redirect/i);
  });

  it("fails closed when the bridge is blocked and never falls back to direct", async () => {
    let directCalls = 0;
    const blockedBridge = await startProxyBridge({
      token: "blocked-token",
      port: 0,
      upstream: "blocked",
    });
    try {
      const proxiedFetch = createProxiedFetch(
        () => ({ HTTP_PROXY: blockedBridge.url, HTTPS_PROXY: blockedBridge.url }),
        {
          tlsOptions: { ca: tlsCert },
          directFetch: (async (...args: Parameters<typeof globalThis.fetch>) => {
            directCalls += 1;
            return globalThis.fetch(...args);
          }) as typeof globalThis.fetch,
        },
      );

      await expect(proxiedFetch(`https://127.0.0.1:${httpsTargetPort}/blocked`)).rejects.toThrow();
      const httpRes = await proxiedFetch(`http://127.0.0.1:${httpTargetPort}/blocked`);
      expect(httpRes.status).toBe(502);
      expect(directCalls).toBe(0);
    } finally {
      await blockedBridge.close();
    }
  });
});

describe("createProxiedFetch abort", () => {
  // A download aborted while the proxy was still answering CONNECT: the
  // tunnel that arrives afterwards has no owner and no 'error' listener, so a
  // later reset on it would have crashed the daemon. It must be closed.
  it("closes a tunnel that opens after the request was aborted", async () => {
    let proxySide: Net.Socket | undefined;
    const proxy = Net.createServer((socket) => {
      proxySide = socket;
      socket.on("error", () => undefined);
      socket.once("data", () => {
        setTimeout(() => socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"), 150);
      });
    });
    const proxyPort = await listen(proxy);
    try {
      const proxiedFetch = createProxiedFetch(() => ({
        HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
      }));
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("the computer woke up")), 30);
      await expect(
        proxiedFetch("https://downloads.example/file", { signal: controller.signal }),
      ).rejects.toThrow("the computer woke up");
      await vi.waitFor(() => expect(proxySide?.destroyed || proxySide?.readableEnded).toBe(true), {
        timeout: 2_000,
      });
    } finally {
      proxySide?.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  });
});
