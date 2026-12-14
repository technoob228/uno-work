import type { NetworkProxyCheck } from "@t3tools/contracts";
import { Effect, Exit, Scope } from "effect";
import * as Net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { redactSecretsInText, resetKnownSecretsForTest } from "../secretRedaction.ts";
import type { SingBoxOutbound } from "./exitLinks.ts";
import { type NetworkComputerInfo, makeNetworkService } from "./NetworkService.ts";
import type { TunnelRuntime, TunnelSnapshot } from "./tunnelRuntime.ts";
import type { UnoNetConfig } from "./unoNet.ts";

const COMPUTER: NetworkComputerInfo = { id: "env-1", name: "MacBook", kind: "desktop" };
const UUID = "3f9a1c2e-7b4d-4e8a-9c61-2d5f8e0b7a13";
const PBK = "Xq3pT8vK2mN7wR4yB9cF1hJ6sL0dG5aE8uZ-iO_tPkM";
const REALITY =
  `vless://${UUID}@203.0.113.10:443?encryption=none&flow=xtls-rprx-vision&security=reality` +
  `&sni=www.microsoft.com&fp=chrome&pbk=${PBK}&sid=6ba85179&type=tcp#Reality%20DE`;
const HY2 = "hy2://hy-secret-pass@hy.example.net:443?sni=hy.example.net#Hy";

const OK: NetworkProxyCheck = {
  status: "ok",
  ip: "203.0.113.77",
  country: "DE",
  latencyMs: 80,
  at: "2026-12-14T00:00:00.000Z",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memoryStore() {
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

/** A runtime that records what it was asked to run; `socks` null → the bridge refuses. */
function fakeRuntime<C>(protocolOf: (config: C) => TunnelSnapshot["activeProtocol"]) {
  const applied: Array<C | null> = [];
  let up = true;
  let snapshot: TunnelSnapshot = {
    status: "off",
    activeProtocol: null,
    latencyMs: null,
    since: null,
    error: null,
  };
  const runtime: TunnelRuntime<C> = {
    setDesired: async (config) => {
      applied.push(config);
      snapshot = config
        ? up
          ? { ...snapshot, status: "on", activeProtocol: protocolOf(config), latencyMs: 9 }
          : { ...snapshot, status: "down", error: "The exit's server doesn't answer." }
        : { ...snapshot, status: "off", activeProtocol: null, error: null };
    },
    snapshot: () => snapshot,
    socks: () => null,
    onChange: () => {},
    close: async () => {},
  };
  return {
    runtime,
    applied,
    setUp: (value: boolean) => {
      up = value;
    },
  };
}

async function withService<A>(
  deps: {
    store?: ReturnType<typeof memoryStore>;
    env?: Record<string, string | undefined>;
    link?: ReturnType<typeof fakeRuntime<SingBoxOutbound>>;
    asideUp?: boolean;
    checkLink?: (o: SingBoxOutbound) => Promise<{ ok: true } | { ok: false; reason: string }>;
    linksHere?: boolean;
  },
  body: (
    service: Effect.Success<ReturnType<typeof makeNetworkService>>,
    parts: {
      readonly env: Record<string, string | undefined>;
      readonly wg: ReturnType<typeof fakeRuntime<UnoNetConfig>>;
      readonly link: ReturnType<typeof fakeRuntime<SingBoxOutbound>>;
    },
  ) => Effect.Effect<A, Error>,
): Promise<A> {
  const store = deps.store ?? memoryStore();
  const env = deps.env ?? { PATH: "/bin" };
  const dir = mkdtempSync(join(tmpdir(), "uno-net-links-"));
  dirs.push(dir);
  const wg = fakeRuntime<UnoNetConfig>(() => "wireguard");
  const link = deps.link ?? fakeRuntime<SingBoxOutbound>((o) => o.type);
  const scope = Effect.runSync(Scope.make());
  try {
    return await Effect.runPromise(
      makeNetworkService({
        env,
        recheckMs: 0,
        accountRefreshMs: 0,
        engineBinary: null,
        runtime: wg.runtime,
        linkRuntime: link.runtime,
        makeLinkSlotRuntime: () => {
          const aside = fakeRuntime<SingBoxOutbound>((o) => o.type);
          aside.setUp(deps.asideUp ?? true);
          return {
            ...aside.runtime,
            // A runtime of its own for "Check" aside: it has a SOCKS (fake).
            socks: () => ({ host: "127.0.0.1", port: 1, token: "aside-token" }),
          };
        },
        checkLinkOutbound: deps.checkLink ?? (async () => ({ ok: true })),
        checkProxy: async () => OK,
        singBox: deps.linksHere === false ? null : { dir, env: { UNO_SINGBOX_BIN: "/bin/true" } },
      }).pipe(
        Effect.flatMap((service) => body(service, { env, wg, link })),
        Effect.provideService(ServerSecretStore, store.service),
        Effect.provideService(Scope.Scope, scope),
      ),
    );
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

function connectStatus(proxyUrl: string): Promise<string> {
  const url = new URL(proxyUrl);
  const auth = Buffer.from(`uno:${decodeURIComponent(url.password)}`).toString("base64");
  return new Promise((resolve, reject) => {
    const socket = Net.connect({ host: url.hostname, port: Number(url.port) });
    socket.on("connect", () =>
      socket.write(
        `CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
      ),
    );
    socket.once("data", (chunk) => {
      socket.destroy();
      resolve(chunk.toString("utf8").split("\r\n")[0] ?? "");
    });
    socket.on("error", reject);
  });
}

describe("NetworkService: share-link exits", () => {
  it("says which links this computer takes", async () => {
    const state = await withService({}, (service) => service.state(COMPUTER));
    expect(state.linkProtocols).toEqual(["vless", "hysteria2", "shadowsocks", "trojan"]);
    const none = await withService({ linksHere: false }, (service) => service.state(COMPUTER));
    expect(none.linkProtocols).toEqual([]);
  });

  it("imports a VLESS Reality link, runs it in sing-box, and never answers with its secrets", async () => {
    resetKnownSecretsForTest();
    const store = memoryStore();
    await withService({ store }, (service, { env, wg, link }) =>
      Effect.gen(function* () {
        const state = yield* service.change({ importConfig: { conf: `  ${REALITY}\n` } }, COMPUTER);
        expect(state.enabled).toBe(true);
        expect(state.status).toBe("on");
        expect(state.activeProtocol).toBe("vless");
        expect(state.protocol).toBe("auto");
        const exit = state.exits.find((e) => e.id === state.exitId);
        expect(exit).toMatchObject({
          kind: "config",
          label: "Reality DE",
          protocols: ["vless"],
          removable: true,
          note: null,
        });
        // sing-box got the outbound; uno-net runs nothing.
        expect(link.applied.at(-1)).toMatchObject({ type: "vless", uuid: UUID });
        expect(wg.applied.at(-1) ?? null).toBeNull();
        // Children go through the bridge; the bridge refuses while there's no engine (fail-closed).
        expect(env["HTTP_PROXY"]).toMatch(/^http:\/\/uno:/);
        expect(yield* Effect.promise(() => connectStatus(env["HTTP_PROXY"] as string))).toMatch(
          / 502 /,
        );
        // The answer never holds the link's secrets; the log redaction knows them.
        const answer = JSON.stringify(state);
        expect(answer).not.toContain(UUID);
        expect(answer).not.toContain(PBK);
        expect(redactSecretsInText(`uuid ${UUID} link ${REALITY}`)).not.toContain(UUID);
      }),
    );
    // Kept in the secret store (0600, outside settings), like WireGuard configs.
    const saved = new TextDecoder().decode(store.memory.values().next().value as Uint8Array);
    expect(saved).toContain(UUID);
  });

  it("saves without switching when asked (activate: false), and switches later by id", async () => {
    await withService({}, (service, { link }) =>
      Effect.gen(function* () {
        const saved = yield* service.change(
          { importConfig: { conf: HY2, label: "Home Hy2", activate: false } },
          COMPUTER,
        );
        expect(saved.enabled).toBe(false);
        const exit = saved.exits.find((e) => e.label === "Home Hy2");
        expect(exit?.protocols).toEqual(["hysteria2"]);
        expect(link.applied.filter(Boolean)).toEqual([]);
        const on = yield* service.change({ exitId: exit!.id }, COMPUTER);
        expect(on).toMatchObject({ enabled: true, exitId: exit!.id, activeProtocol: "hysteria2" });
        expect(link.applied.at(-1)).toMatchObject({
          type: "hysteria2",
          password: "hy-secret-pass",
        });
      }),
    );
  });

  it("refuses a broken or unsupported link in one sentence and keeps nothing", async () => {
    await withService({}, (service) =>
      Effect.gen(function* () {
        const broken = yield* service
          .change({ importConfig: { conf: REALITY.replace(`pbk=${PBK}`, "pbk=") } }, COMPUTER)
          .pipe(Effect.flip, Effect.orDie);
        expect(broken.message).toBe(
          "This VLESS link has no valid Reality key (pbk). Nothing was saved.",
        );
        const vmess = yield* service
          .change({ importConfig: { conf: "vmess://eyJ2IjoiMiJ9" } }, COMPUTER)
          .pipe(Effect.flip, Effect.orDie);
        expect(vmess.message).toBe("Uno can't use VMess yet. Nothing was saved.");
        const state = yield* service.state(COMPUTER);
        expect(state.exits).toEqual([]);
        expect(state.enabled).toBe(false);
      }),
    );
  });

  it("keeps nothing when sing-box itself refuses the link or can't be downloaded", async () => {
    await withService(
      {
        checkLink: async () => {
          throw new Error(
            "Uno Work couldn't download the engine this exit needs. Check the internet connection and try again.",
          );
        },
      },
      (service) =>
        Effect.gen(function* () {
          const error = yield* service
            .change({ importConfig: { conf: HY2 } }, COMPUTER)
            .pipe(Effect.flip, Effect.orDie);
          expect(error.message).toBe(
            "This Hysteria2 link can't be used: Uno Work couldn't download the engine this exit needs. Check the internet connection and try again. Nothing was saved.",
          );
          expect((yield* service.state(COMPUTER)).exits).toEqual([]);
        }),
    );
    await withService(
      { checkLink: async () => ({ ok: false, reason: "the engine said: unknown cipher" }) },
      (service) =>
        Effect.gen(function* () {
          const error = yield* service
            .change({ importConfig: { conf: HY2 } }, COMPUTER)
            .pipe(Effect.flip, Effect.orDie);
          expect(error.message).toMatch(/^This Hysteria2 link can't be used: the engine said/);
        }),
    );
  });

  it("refuses links on a computer without sing-box", async () => {
    await withService({ linksHere: false }, (service) =>
      Effect.gen(function* () {
        const error = yield* service
          .change({ importConfig: { conf: REALITY } }, COMPUTER)
          .pipe(Effect.flip, Effect.orDie);
        expect(error.message).toBe(
          "VLESS exits don't run on this computer yet. Nothing was saved.",
        );
      }),
    );
  });

  it("shows a down server as down, with a reason, and stays on it (no fallback)", async () => {
    const link = fakeRuntime<SingBoxOutbound>((o) => o.type);
    link.setUp(false);
    await withService({ link }, (service, { env }) =>
      Effect.gen(function* () {
        const state = yield* service.change({ importConfig: { conf: REALITY } }, COMPUTER);
        expect(state).toMatchObject({
          enabled: true,
          status: "down",
          reason: "The exit's server doesn't answer.",
        });
        expect(env["HTTP_PROXY"]).toMatch(/^http:\/\/uno:/);
        expect(yield* Effect.promise(() => connectStatus(env["HTTP_PROXY"] as string))).toMatch(
          / 502 /,
        );
      }),
    );
  });

  it("checks an exit it doesn't go out through with an engine of its own, and remembers it", async () => {
    await withService({}, (service) =>
      Effect.gen(function* () {
        const saved = yield* service.change(
          { importConfig: { conf: HY2, activate: false } },
          COMPUTER,
        );
        const id = saved.exits[0]!.id;
        const result = yield* service.check({ exitId: id });
        expect(result).toEqual(OK);
        const state = yield* service.state(COMPUTER);
        expect(state.exits[0]).toMatchObject({ address: "203.0.113.77", country: "DE" });
        const missing = yield* service
          .check({ exitId: "config-nope" })
          .pipe(Effect.flip, Effect.orDie);
        expect(missing.message).toBe("That exit isn't here any more.");
      }),
    );
    await withService({ asideUp: false }, (service) =>
      Effect.gen(function* () {
        const saved = yield* service.change(
          { importConfig: { conf: HY2, activate: false } },
          COMPUTER,
        );
        const result = yield* service.check({ exitId: saved.exits[0]!.id });
        expect(result).toMatchObject({ status: "failed", reason: expect.any(String) });
        const state = yield* service.state(COMPUTER);
        expect(state.exits[0]?.online).toBe(false);
      }),
    );
  });

  it("removes the exit and stops its engine; the computer goes back to its own connection", async () => {
    await withService({}, (service, { env, link }) =>
      Effect.gen(function* () {
        const on = yield* service.change({ importConfig: { conf: REALITY } }, COMPUTER);
        const off = yield* service.change({ removeExitId: on.exitId! }, COMPUTER);
        expect(off).toMatchObject({ enabled: false, status: "off", exits: [] });
        expect(link.applied.at(-1)).toBeNull();
        expect(env["HTTP_PROXY"]).toBeUndefined();
      }),
    );
  });

  it("pins a share-link exit for an AI connection through its own bridge, fail-closed", async () => {
    await withService({}, (service) =>
      Effect.gen(function* () {
        const saved = yield* service.change(
          { importConfig: { conf: REALITY, activate: false } },
          COMPUTER,
        );
        const id = saved.exits[0]!.id;
        const scope = yield* Scope.make();
        const overlay = yield* service
          .acquireExitEnvironment(id)
          .pipe(Effect.provideService(Scope.Scope, scope));
        expect(overlay.set["HTTP_PROXY"]).toMatch(/^http:\/\/uno:/);
        // The fake aside engine has no real SOCKS behind it: the bridge can't reach it → refuses.
        const status = yield* Effect.promise(() =>
          connectStatus(overlay.set["HTTP_PROXY"] as string),
        );
        expect(status).toMatch(/ 50[23] /);
        yield* Scope.close(scope, Exit.void);
      }),
    );
  });
});
