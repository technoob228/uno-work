import {
  NETWORK_PROXY_EXIT_ID,
  PROVIDER_NETWORK_EXIT_DIRECT,
  PROVIDER_NETWORK_EXIT_INHERIT,
  type NetworkProxyCheck,
} from "@t3tools/contracts";
import { Effect, Exit, Scope } from "effect";
import { mkdtempSync, readFileSync, statSync, existsSync } from "node:fs";
import * as Net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { redactSecretsInText, resetKnownSecretsForTest } from "../secretRedaction.ts";
import {
  NETWORK_SECRET_NAME,
  type NetworkComputerInfo,
  makeNetworkService,
  normalizeProxyInput,
} from "./NetworkService.ts";
import type { UpstreamProxy } from "./proxyDial.ts";

const COMPUTER: NetworkComputerInfo = { id: "env-1", name: "MacBook", kind: "desktop" };
const PASSWORD = "very-secret-proxy-password";

function makeStore() {
  const memory = new Map<string, Uint8Array>();
  return {
    memory,
    service: {
      get: (name: string) => Effect.succeed(memory.get(name) ?? null),
      set: (name: string, value: Uint8Array) => Effect.sync(() => void memory.set(name, value)),
      getOrCreateRandom: () => Effect.die("unused"),
      remove: (name: string) => Effect.sync(() => void memory.delete(name)),
    },
  };
}

const OK: NetworkProxyCheck = {
  status: "ok",
  ip: "203.0.113.9",
  country: "DE",
  latencyMs: 120,
  at: "2026-11-26T00:00:00.000Z",
};

async function withService<A>(
  options: {
    store?: ReturnType<typeof makeStore>;
    env?: Record<string, string | undefined>;
    check?: (proxy: UpstreamProxy) => Promise<NetworkProxyCheck>;
    browserProxyPath?: string;
  },
  body: (
    service: Effect.Success<ReturnType<typeof makeNetworkService>>,
    env: Record<string, string | undefined>,
  ) => Effect.Effect<A, Error>,
): Promise<A> {
  const store = options.store ?? makeStore();
  const env = options.env ?? { PATH: "/bin" };
  const scope = Effect.runSync(Scope.make());
  try {
    return await Effect.runPromise(
      makeNetworkService({
        env,
        recheckMs: 0,
        accountRefreshMs: 0,
        engineBinary: null,
        checkProxy: options.check ?? (async () => OK),
        ...(options.browserProxyPath ? { browserProxyPath: options.browserProxyPath } : {}),
      }).pipe(
        Effect.flatMap((service) => body(service, env)),
        Effect.provideService(ServerSecretStore, store.service),
        Effect.provideService(Scope.Scope, scope),
      ),
    );
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

const proxyInput = {
  scheme: "socks5" as const,
  host: "proxy.example",
  port: 1080,
  username: "alice",
  password: PASSWORD,
};

describe("NetworkService", () => {
  it("is available with no proxy and no tunnel yet", async () => {
    const state = await withService({}, (service) => service.state(COMPUTER));
    expect(state).toMatchObject({
      available: true,
      tunnel: false,
      enabled: false,
      status: "off",
      exits: [],
      proxy: null,
    });
  });

  it("saves, checks and turns the proxy on: children get the bridge, never the password", async () => {
    resetKnownSecretsForTest();
    const store = makeStore();
    const checked: UpstreamProxy[] = [];
    await withService(
      {
        store,
        check: async (proxy) => {
          checked.push(proxy);
          return OK;
        },
      },
      (service, env) =>
        Effect.gen(function* () {
          const saved = yield* service.change({ proxy: proxyInput }, COMPUTER);
          expect(saved.status).toBe("off");
          expect(saved.proxy).toMatchObject({ host: "proxy.example", hasPassword: true });
          expect(saved.exits[0]).toMatchObject({ kind: "proxy", address: "203.0.113.9" });
          expect(env.HTTPS_PROXY).toBeUndefined();

          const on = yield* service.change({ enabled: true }, COMPUTER);
          expect(on).toMatchObject({ enabled: true, status: "on", exitId: "proxy" });
          expect(env.HTTPS_PROXY).toMatch(/^http:\/\/uno:[0-9a-f]+@127\.0\.0\.1:\d+$/);
          expect(env.NO_PROXY).toContain("uno.place");
          expect(checked.at(-1)).toMatchObject({ scheme: "socks5", password: PASSWORD });

          // The password goes nowhere: not the answer, not the env; logs redact it.
          expect(JSON.stringify(on)).not.toContain(PASSWORD);
          expect(JSON.stringify(env)).not.toContain(PASSWORD);
          expect(redactSecretsInText(`proxy ${PASSWORD} failed`)).not.toContain(PASSWORD);

          const off = yield* service.change({ enabled: false }, COMPUTER);
          expect(off.status).toBe("off");
          expect(env.HTTPS_PROXY).toBeUndefined();
          expect(env).toEqual({ PATH: "/bin" });
        }),
    );
    const record = JSON.parse(new TextDecoder().decode(store.memory.get(NETWORK_SECRET_NAME)));
    expect(record.proxy.password).toBe(PASSWORD);
  });

  it("on the desktop, the browser panel's file holds the bridge and the direct list while on", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "net-browser-")), "browser-proxy.json");
    await withService({ browserProxyPath: path }, (service, env) =>
      Effect.gen(function* () {
        yield* service.change({ proxy: { ...proxyInput, skip: ["*.corp.example"] } }, COMPUTER);
        expect(existsSync(path)).toBe(false);

        yield* service.change({ enabled: true }, COMPUTER);
        const file = JSON.parse(readFileSync(path, "utf8"));
        const bridge = new URL(env.HTTPS_PROXY!);
        expect(file).toMatchObject({
          server: `http://127.0.0.1:${bridge.port}`,
          username: "uno",
          password: bridge.password,
        });
        expect(file.bypass).toEqual(
          expect.arrayContaining(["localhost", ".uno.place", ".corp.example"]),
        );
        // The bridge's login only, never the person's proxy password.
        expect(readFileSync(path, "utf8")).not.toContain(PASSWORD);
        if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);

        yield* service.change({ enabled: false }, COMPUTER);
        expect(existsSync(path)).toBe(false);
      }),
    );
  });

  it("comes back on after a restart with the same bridge port", async () => {
    const store = makeStore();
    const first = await withService({ store }, (service, env) =>
      service
        .change({ proxy: proxyInput, enabled: true }, COMPUTER)
        .pipe(Effect.map(() => env.HTTPS_PROXY)),
    );
    const second = await withService({ store }, (service, env) =>
      service.state(COMPUTER).pipe(Effect.map((state) => ({ state, url: env.HTTPS_PROXY }))),
    );
    expect(second.state.enabled).toBe(true);
    expect(second.url).toBe(first);
  });

  it("reads down when the proxy stops answering, and keeps children on it", async () => {
    const failed: NetworkProxyCheck = {
      status: "failed",
      reason: "The proxy doesn't answer at this address and port.",
      at: "2026-11-26T00:00:00.000Z",
    };
    await withService({ check: async () => failed }, (service, env) =>
      Effect.gen(function* () {
        const state = yield* service.change({ proxy: proxyInput, enabled: true }, COMPUTER);
        expect(state.status).toBe("down");
        expect(state.exits[0]?.online).toBe(false);
        expect(env.HTTPS_PROXY).toBeDefined();
      }),
    );
  });

  it("keeps the saved password when the form leaves it out, forgets it for another proxy", () => {
    const saved = normalizeProxyInput(proxyInput, null);
    const { password: _password, ...rest } = proxyInput;
    expect(normalizeProxyInput(rest, saved).password).toBe(PASSWORD);
    expect(normalizeProxyInput({ ...rest, host: "other.example" }, saved).password).toBeNull();
    expect(normalizeProxyInput({ ...rest, password: "" }, saved).password).toBeNull();
    expect(normalizeProxyInput({ ...rest, host: "http://p.example:8080/" }, null).host).toBe(
      "p.example",
    );
    expect(() => normalizeProxyInput({ ...rest, host: "bad host" }, null)).toThrow(/host/);
    expect(() => normalizeProxyInput({ ...rest, skip: ["bad_host!"] }, null)).toThrow(/bad_host/);
  });

  it("refuses to turn on without a proxy, and restores the person's own variables", async () => {
    await withService({ env: { HTTPS_PROXY: "http://corp:3128" } }, (service, env) =>
      Effect.gen(function* () {
        const refused = yield* service
          .change({ enabled: true }, COMPUTER)
          .pipe(
            Effect.match({ onFailure: (error) => error.message, onSuccess: () => "turned on" }),
          );
        expect(refused).toBe("Add a proxy first.");
        yield* service.change({ proxy: proxyInput, enabled: true }, COMPUTER);
        expect(env.HTTPS_PROXY).toContain("127.0.0.1");
        yield* service.change({ proxy: null }, COMPUTER);
        expect(env.HTTPS_PROXY).toBe("http://corp:3128");
      }),
    );
  });

  it("acquires per-connection exit environments: inherit, direct, pinned proxy (shared ref-count), and fail-closed 502", async () => {
    const sendConnect = (proxyUrl: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const parsed = new URL(proxyUrl);
        const auth = Buffer.from(`${parsed.username}:${parsed.password}`).toString("base64");
        const socket = Net.connect({ host: parsed.hostname, port: Number(parsed.port) }, () => {
          socket.write(
            `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
          );
        });
        let chunks = "";
        socket.on("data", (chunk) => {
          chunks += chunk.toString("utf8");
          if (chunks.includes("\r\n\r\n")) {
            socket.destroy();
            resolve(chunks.split("\r\n")[0] ?? "");
          }
        });
        socket.on("error", reject);
      });

    await withService({}, (service) =>
      Effect.scoped(
        Effect.gen(function* () {
          const inheritEnv = yield* service.acquireExitEnvironment(PROVIDER_NETWORK_EXIT_INHERIT);
          expect(inheritEnv).toEqual({ set: {}, unset: [] });

          const directEnv = yield* service.acquireExitEnvironment(PROVIDER_NETWORK_EXIT_DIRECT);
          expect(directEnv.set).toEqual({});
          expect(directEnv.unset).toContain("HTTPS_PROXY");
          expect(directEnv.unset).toContain("HTTP_PROXY");

          // Save a proxy without enabling global Network: a pinned connection still gets its own bridge.
          yield* service.change({ proxy: proxyInput }, COMPUTER);
          const scopeA = yield* Scope.make();
          const scopeB = yield* Scope.make();
          const envA = yield* service
            .acquireExitEnvironment(NETWORK_PROXY_EXIT_ID)
            .pipe(Effect.provideService(Scope.Scope, scopeA));
          const envB = yield* service
            .acquireExitEnvironment(NETWORK_PROXY_EXIT_ID)
            .pipe(Effect.provideService(Scope.Scope, scopeB));

          expect(envA.set.HTTPS_PROXY).toMatch(/^http:\/\/uno:[0-9a-f]+@127\.0\.0\.1:\d+$/);
          // Two connections pinned to the same exit share one local bridge.
          expect(envB.set.HTTPS_PROXY).toBe(envA.set.HTTPS_PROXY);

          // Removing the proxy switches the live bridge to fail-closed (502), never direct.
          yield* service.change({ proxy: null }, COMPUTER);
          const statusLine = yield* Effect.promise(() => sendConnect(envA.set.HTTPS_PROXY!));
          expect(statusLine).toContain("502");

          // Closing one scope keeps the shared bridge up; closing both tears it down.
          yield* Scope.close(scopeA, Exit.void);
          const stillBlocked = yield* Effect.promise(() => sendConnect(envB.set.HTTPS_PROXY!));
          expect(stillBlocked).toContain("502");
          yield* Scope.close(scopeB, Exit.void);
        }),
      ),
    );
  });

  it("adds multiple named custom proxies without flipping global Network, pins separate bridges, and removes fail-closed", async () => {
    const sendConnect = (proxyUrl: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const parsed = new URL(proxyUrl);
        const auth = Buffer.from(`${parsed.username}:${parsed.password}`).toString("base64");
        const socket = Net.connect({ host: parsed.hostname, port: Number(parsed.port) }, () => {
          socket.write(
            `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
          );
        });
        let chunks = "";
        socket.on("data", (chunk) => {
          chunks += chunk.toString("utf8");
          if (chunks.includes("\r\n\r\n")) {
            socket.destroy();
            resolve(chunks.split("\r\n")[0] ?? "");
          }
        });
        socket.on("error", reject);
      });

    await withService({}, (service, env) =>
      Effect.scoped(
        Effect.gen(function* () {
          const afterWork = yield* service.change(
            {
              addProxy: {
                proxy: {
                  ...proxyInput,
                  label: "Work US Proxy",
                  host: "work.proxy.example",
                  skip: ["*.work.internal"],
                },
                activate: false,
              },
            },
            COMPUTER,
          );
          // Global computer Network stays off when activate is false.
          expect(afterWork.enabled).toBe(false);
          expect(env.HTTPS_PROXY).toBeUndefined();
          const workExit = afterWork.exits.find((e) => e.label === "Work US Proxy");
          expect(workExit?.kind).toBe("proxy");
          expect(workExit?.removable).toBe(true);
          expect(workExit?.address).toBe("203.0.113.9");
          expect(workExit?.country).toBe("DE");

          const afterPersonal = yield* service.change(
            {
              addProxy: {
                proxy: {
                  ...proxyInput,
                  label: "Personal NL Proxy",
                  host: "nl.proxy.example",
                },
                activate: false,
              },
            },
            COMPUTER,
          );
          const personalExit = afterPersonal.exits.find((e) => e.label === "Personal NL Proxy");
          expect(personalExit?.id).not.toBe(workExit?.id);
          expect(afterPersonal.exits.filter((e) => e.kind === "proxy")).toHaveLength(2);

          const scopeWork = yield* Scope.make();
          const scopePersonal = yield* Scope.make();
          const workEnv = yield* service
            .acquireExitEnvironment(workExit!.id)
            .pipe(Effect.provideService(Scope.Scope, scopeWork));
          const personalEnv = yield* service
            .acquireExitEnvironment(personalExit!.id)
            .pipe(Effect.provideService(Scope.Scope, scopePersonal));
          expect(workEnv.set.HTTPS_PROXY).toMatch(/^http:\/\/uno:[0-9a-f]+@127\.0\.0\.1:\d+$/);
          expect(personalEnv.set.HTTPS_PROXY).not.toBe(workEnv.set.HTTPS_PROXY);
          expect(workEnv.set.NO_PROXY).toContain(".work.internal");

          // Removing workExit switches its live bridge to fail-closed (502) and removes it from exits.
          const afterRemove = yield* service.change({ removeExitId: workExit!.id }, COMPUTER);
          expect(afterRemove.exits.some((e) => e.id === workExit!.id)).toBe(false);
          expect(afterRemove.exits.some((e) => e.id === personalExit!.id)).toBe(true);
          const blockedStatus = yield* Effect.promise(() => sendConnect(workEnv.set.HTTPS_PROXY!));
          expect(blockedStatus).toContain("502");

          yield* Scope.close(scopeWork, Exit.void);
          yield* Scope.close(scopePersonal, Exit.void);
        }),
      ),
    );
  });

  it("keeps a child's open stream through the exit across Network re-syncs, cuts it on a switch", async () => {
    // A plain CONNECT proxy and an echo server behind it.
    const echo = Net.createServer((socket) => socket.pipe(socket));
    const proxy = Net.createServer((client) => {
      client.once("data", (chunk) => {
        const [host, port] = (/^CONNECT (\S+) /.exec(chunk.toString("utf8"))?.[1] ?? "").split(":");
        const remote = Net.connect({ host: host ?? "", port: Number(port) }, () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          remote.pipe(client);
          client.pipe(remote);
        });
        remote.on("error", () => client.destroy());
        client.on("error", () => remote.destroy());
      });
    });
    const listen = (server: Net.Server) =>
      new Promise<number>((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve((server.address() as Net.AddressInfo).port)),
      );
    const echoPort = await listen(echo);
    const proxyPort = await listen(proxy);
    try {
      await withService({}, (service, env) =>
        Effect.gen(function* () {
          yield* service.change(
            { proxy: { scheme: "http", host: "127.0.0.1", port: proxyPort }, enabled: true },
            COMPUTER,
          );
          const bridge = new URL(env["HTTPS_PROXY"] as string);
          const auth = Buffer.from(
            `${decodeURIComponent(bridge.username)}:${decodeURIComponent(bridge.password)}`,
          ).toString("base64");
          const socket = yield* Effect.promise(
            () =>
              new Promise<Net.Socket>((resolve, reject) => {
                const s = Net.connect({ host: bridge.hostname, port: Number(bridge.port) });
                s.once("error", reject);
                s.once("connect", () =>
                  s.write(
                    `CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
                  ),
                );
                s.once("data", (chunk) =>
                  chunk.toString("utf8").startsWith("HTTP/1.1 200") ? resolve(s) : reject(chunk),
                );
              }),
          );
          const roundTrip = (text: string) =>
            Effect.promise(
              () =>
                new Promise<string>((resolve) => {
                  socket.once("data", (chunk) => resolve(chunk.toString("utf8")));
                  socket.write(text);
                }),
            );
          expect(yield* roundTrip("one")).toBe("one");
          // The panel reads Network, the console refresh re-syncs it: same exit.
          for (let i = 0; i < 3; i++) {
            yield* service.state(COMPUTER);
            yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)));
          }
          yield* service.change({ enabled: true }, COMPUTER);
          expect(socket.destroyed).toBe(false);
          expect(yield* roundTrip("two")).toBe("two");
          // Turned off: the stream doesn't stay on the old exit, and closes at once.
          yield* service.change({ enabled: false }, COMPUTER);
          yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
          expect(socket.destroyed).toBe(true);
        }),
      );
    } finally {
      echo.close();
      proxy.close();
    }
  });
});
