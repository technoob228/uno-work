/**
 * Soak: an open stream through a Network exit must live through Network
 * re-syncs (the minute refresh, the panel reading state). Runs the daemon's
 * NetworkService with its real timers, a local CONNECT proxy as the exit and
 * an echo server behind it; one CONNECT through the bridge stays open for
 * SOAK_S seconds (default 240) and echoes a line every 2 s while the "panel"
 * reads Network every 5 s. Exit code 0 — the stream lived and every echo came
 * back; then a switch must cut it at once.
 *
 *   bun build apps/server/scripts/network-soak.ts --target=node --outfile=/tmp/soak.mjs && node /tmp/soak.mjs
 */
import * as Net from "node:net";

import { Effect, Exit, Scope } from "effect";

import { ServerSecretStore } from "../src/auth/Services/ServerSecretStore.ts";
import { type NetworkComputerInfo, makeNetworkService } from "../src/network/NetworkService.ts";

const SOAK_S = Number(process.env["SOAK_S"] ?? 240);
const COMPUTER: NetworkComputerInfo = { id: "soak", name: "soak", kind: "cloud" };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server: Net.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as Net.AddressInfo).port)),
  );

function memoryStore() {
  const memory = new Map<string, Uint8Array>();
  return {
    get: (name: string) => Effect.succeed(memory.get(name) ?? null),
    set: (name: string, value: Uint8Array) => Effect.sync(() => void memory.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name: string) => Effect.sync(() => void memory.delete(name)),
  };
}

async function main() {
  const echo = Net.createServer((socket) => socket.pipe(socket));
  let proxied = 0;
  const proxy = Net.createServer((client) => {
    client.once("data", (chunk) => {
      const target = /^CONNECT (\S+) /.exec(chunk.toString("utf8"))?.[1] ?? "";
      const cut = target.lastIndexOf(":");
      const port = Number(target.slice(cut + 1));
      if (cut < 0 || !Number.isInteger(port) || port < 1 || port > 65_535) {
        client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
        return;
      }
      const host = target.slice(0, cut).replace(/^\[|\]$/g, "");
      const remote = Net.connect({ host, port }, () => {
        proxied += 1;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        remote.pipe(client);
        client.pipe(remote);
      });
      remote.on("error", () => client.destroy());
      client.on("error", () => remote.destroy());
    });
  });
  const echoPort = await listen(echo);
  const proxyPort = await listen(proxy);
  const env: Record<string, string | undefined> = { PATH: process.env["PATH"] ?? "" };
  const scope = Effect.runSync(Scope.make());
  let ok = true;
  await Effect.runPromise(
    Effect.gen(function* () {
      // Real timers: account refresh every 60 s, exit re-check every 3 min.
      const service = yield* makeNetworkService({ env, engineBinary: null });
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
            s.once("data", (c) =>
              c.toString("utf8").startsWith("HTTP/1.1 200")
                ? resolve(s)
                : reject(new Error("refused")),
            );
          }),
      );
      let closedAt: number | null = null;
      socket.once("close", () => (closedAt = Date.now()));
      const started = Date.now();
      let echoes = 0;
      let reads = 0;
      const panel = setInterval(() => {
        reads += 1;
        void Effect.runPromise(service.state(COMPUTER));
      }, 5_000);
      while (Date.now() - started < SOAK_S * 1000 && closedAt === null) {
        const line = `ping ${echoes}\n`;
        const back = yield* Effect.promise(
          () =>
            new Promise<string>((resolve) => {
              const timer = setTimeout(() => resolve("TIMEOUT"), 5_000);
              socket.once("data", (c) => {
                clearTimeout(timer);
                resolve(c.toString("utf8"));
              });
              socket.write(line);
            }),
        );
        if (back !== line) {
          ok = false;
          console.log(
            `FAIL  echo ${echoes} at ${Math.round((Date.now() - started) / 1000)} s: ${back.trim()}`,
          );
          break;
        }
        echoes += 1;
        if (echoes % 30 === 0)
          console.log(
            `  ${Math.round((Date.now() - started) / 1000)} s: ${echoes} echoes, panel reads ${reads}, still open`,
          );
        yield* Effect.promise(() => sleep(2_000));
      }
      clearInterval(panel);
      const lived = Math.round((Date.now() - started) / 1000);
      if (closedAt !== null) ok = false;
      console.log(
        `${ok ? "PASS" : "FAIL"}  stream through the exit lived ${lived} s, ${echoes} echoes, ${reads} panel reads, closed: ${closedAt !== null}, proxy connections: ${proxied}`,
      );
      // A switch (Network off) must cut it at once.
      yield* service.change({ enabled: false }, COMPUTER);
      yield* Effect.promise(() => sleep(200));
      const cut = socket.destroyed;
      if (!cut) ok = false;
      console.log(`${cut ? "PASS" : "FAIL"}  switching the exit off cuts the stream at once`);
    }).pipe(
      Effect.provideService(ServerSecretStore, memoryStore()),
      Effect.provideService(Scope.Scope, scope),
    ),
  );
  await Effect.runPromise(Scope.close(scope, Exit.void));
  echo.close();
  proxy.close();
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error("FATAL", error);
  process.exit(2);
});
