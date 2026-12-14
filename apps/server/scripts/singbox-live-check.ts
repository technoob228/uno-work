/**
 * Live check of share-link exits (VLESS Reality, Hysteria2, Shadowsocks,
 * Trojan) on a throwaway Linux / macOS computer — never on a person's one.
 *
 * Downloads the pinned sing-box the way the daemon does (SHA-256 checked),
 * starts a sing-box *server* with the four inbounds on loopback (own keys,
 * generated here), then drives the daemon's real NetworkService: import each
 * link, wait for "on", fetch through the bridge a child of Uno Work would
 * use, "Check" (sites see), pin it for an AI connection, kill the server
 * (requests must fail, never go direct), bring it back, remove the exit.
 *
 *   bun build apps/server/scripts/singbox-live-check.ts --target=node --outfile=/tmp/live.mjs
 *   node /tmp/live.mjs            # exits 1 on any failed step
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as Path from "node:path";

import { Effect, Exit, Scope } from "effect";

import { ServerSecretStore } from "../src/auth/Services/ServerSecretStore.ts";
import { checkProxy } from "../src/network/exitTrace.ts";
import { type NetworkComputerInfo, makeNetworkService } from "../src/network/NetworkService.ts";
import { parseProxyUrl } from "../src/network/proxiedFetch.ts";
import { ensureSingBox } from "../src/network/singBox.ts";

const COMPUTER: NetworkComputerInfo = { id: "live", name: "live", kind: "cloud" };
const results: Array<{ step: string; ok: boolean; detail: string }> = [];
const record = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${step}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const work = mkdtempSync(Path.join(tmpdir(), "uno-singbox-live-"));
const engines = Path.join(work, "engines");

function memoryStore() {
  const memory = new Map<string, Uint8Array>();
  return {
    get: (name: string) => Effect.succeed(memory.get(name) ?? null),
    set: (name: string, value: Uint8Array) => Effect.sync(() => void memory.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name: string) => Effect.sync(() => void memory.delete(name)),
  };
}

function engineProcesses(binary: string): number[] {
  const out = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter(
      (line) => line.includes(binary) && line.includes(" run ") && !line.includes("server.json"),
    )
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

async function main() {
  const t0 = Date.now();
  const binary = await ensureSingBox({ dir: engines, env: {} });
  record("download pinned sing-box, SHA-256 checked", true, `${binary} in ${Date.now() - t0} ms`);
  console.log(execFileSync(binary, ["version"], { encoding: "utf8" }).split("\n")[0]);

  // Server keys, generated here.
  const gen = (...args: string[]) =>
    execFileSync(binary, ["generate", ...args], { encoding: "utf8" }).trim();
  const reality = gen("reality-keypair");
  const privateKey = /PrivateKey:\s*(\S+)/.exec(reality)?.[1] ?? "";
  const publicKey = /PublicKey:\s*(\S+)/.exec(reality)?.[1] ?? "";
  const uuid = gen("uuid");
  const tls = gen("tls-keypair", "exit.test");
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/.exec(tls)?.[0] ?? "";
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(tls)?.[0] ?? "";
  writeFileSync(Path.join(work, "key.pem"), `${key}\n`, { mode: 0o600 });
  writeFileSync(Path.join(work, "cert.pem"), `${cert}\n`);
  const ssKey = gen("rand", "--base64", "16");
  const hyPass = gen("rand", "--hex", "12");
  const obfs = gen("rand", "--hex", "8");
  const trojanPass = gen("rand", "--hex", "12");
  const sid = "6ba85179";
  const port = { vless: 24_431, hy2: 24_432, ss: 24_433, trojan: 24_434 };
  const tlsFiles = {
    enabled: true,
    certificate_path: Path.join(work, "cert.pem"),
    key_path: Path.join(work, "key.pem"),
  };
  const serverConfig = {
    log: { level: "info", timestamp: false },
    inbounds: [
      {
        type: "vless",
        tag: "vless-in",
        listen: "127.0.0.1",
        listen_port: port.vless,
        users: [{ uuid, flow: "xtls-rprx-vision" }],
        tls: {
          enabled: true,
          server_name: "www.apple.com",
          reality: {
            enabled: true,
            handshake: { server: "www.apple.com", server_port: 443 },
            private_key: privateKey,
            short_id: [sid],
          },
        },
      },
      {
        type: "hysteria2",
        tag: "hy2-in",
        listen: "127.0.0.1",
        listen_port: port.hy2,
        users: [{ password: hyPass }],
        obfs: { type: "salamander", password: obfs },
        tls: tlsFiles,
      },
      {
        type: "shadowsocks",
        tag: "ss-in",
        listen: "127.0.0.1",
        listen_port: port.ss,
        method: "2022-blake3-aes-128-gcm",
        password: ssKey,
      },
      {
        type: "trojan",
        tag: "trojan-in",
        listen: "127.0.0.1",
        listen_port: port.trojan,
        users: [{ password: trojanPass }],
        tls: tlsFiles,
      },
    ],
    outbounds: [{ type: "direct", tag: "direct" }],
  };
  const serverPath = Path.join(work, "server.json");
  writeFileSync(serverPath, JSON.stringify(serverConfig), { mode: 0o600 });
  let serverLog = "";
  let server: ChildProcess | null = null;
  const startServer = async () => {
    server = spawn(binary, ["run", "-c", serverPath, "--disable-color"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    server.stderr?.on("data", (chunk: Buffer) => (serverLog += chunk.toString("utf8")));
    await sleep(1_500);
  };
  const stopServer = async () => {
    const current = server;
    server = null;
    if (!current) return;
    current.kill("SIGKILL");
    await new Promise((resolve) => current.once("exit", resolve));
  };
  await startServer();

  const links = {
    vless:
      `vless://${uuid}@127.0.0.1:${port.vless}?encryption=none&flow=xtls-rprx-vision&security=reality` +
      `&sni=www.apple.com&fp=chrome&pbk=${publicKey}&sid=${sid}&type=tcp#Live%20Reality`,
    hysteria2: `hy2://${hyPass}@127.0.0.1:${port.hy2}/?sni=exit.test&insecure=1&obfs=salamander&obfs-password=${obfs}#Live%20Hy2`,
    shadowsocks: `ss://2022-blake3-aes-128-gcm:${encodeURIComponent(ssKey)}@127.0.0.1:${port.ss}#Live%20SS`,
    trojan: `trojan://${trojanPass}@127.0.0.1:${port.trojan}?security=tls&sni=exit.test&allowInsecure=1#Live%20Trojan`,
  } as const;
  const inboundTag = {
    vless: "vless-in",
    hysteria2: "hy2-in",
    shadowsocks: "ss-in",
    trojan: "trojan-in",
  };

  const env: Record<string, string | undefined> = { PATH: process.env["PATH"] ?? "" };
  const scope = Effect.runSync(Scope.make());
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* makeNetworkService({
        env,
        recheckMs: 0,
        accountRefreshMs: 0,
        engineBinary: null,
        singBox: { dir: engines, env: {} },
      });
      const waitStatus = (want: string, timeoutMs: number) =>
        Effect.promise(async () => {
          const deadline = Date.now() + timeoutMs;
          let state = await Effect.runPromise(service.state(COMPUTER));
          while (state.status !== want && Date.now() < deadline) {
            await sleep(250);
            state = await Effect.runPromise(service.state(COMPUTER));
          }
          return state;
        });
      const throughBridge = (proxyUrl: string | undefined) =>
        Effect.promise(() =>
          proxyUrl
            ? checkProxy(parseProxyUrl(proxyUrl))
            : Promise.resolve({ status: "failed" as const, reason: "no proxy in env", at: "" }),
        );

      for (const [protocol, link] of Object.entries(links) as Array<[keyof typeof links, string]>) {
        const before = serverLog.split(inboundTag[protocol]).length;
        const started = Date.now();
        const imported = yield* service.change({ importConfig: { conf: link } }, COMPUTER).pipe(
          Effect.catch((error) => {
            record(`${protocol}: import`, false, error.message);
            return Effect.succeed(null);
          }),
        );
        if (!imported) continue;
        const on = yield* waitStatus("on", 30_000);
        record(
          `${protocol}: import → on`,
          on.status === "on",
          `${on.status} in ${Date.now() - started} ms${on.reason ? `, ${on.reason}` : ""}`,
        );
        const tries: string[] = [];
        let tryAt = Date.now();
        let seen = yield* throughBridge(env["HTTPS_PROXY"]);
        for (let i = 0; i < 3; i++) {
          tries.push(`${seen.status === "ok" ? "ok" : seen.reason} (${Date.now() - tryAt} ms)`);
          if (seen.status === "ok") break;
          yield* Effect.promise(() => sleep(1_000));
          tryAt = Date.now();
          seen = yield* throughBridge(env["HTTPS_PROXY"]);
        }
        if (tries.length > 1) console.log(`  bridge tries: ${tries.join(" | ")}`);
        if (on.status !== "on") {
          console.log(
            serverLog
              .split("\n")
              .filter((l) => l.includes(inboundTag[protocol]))
              .slice(-6)
              .join("\n"),
          );
        }
        const via = serverLog.split(inboundTag[protocol]).length - before;
        record(
          `${protocol}: a child's HTTPS through the bridge`,
          seen.status === "ok" && via > 0,
          seen.status === "ok"
            ? `sites see ${seen.ip} (${seen.country}), ${seen.latencyMs} ms; server saw ${via} connection(s)`
            : seen.reason,
        );
        const check = yield* service
          .check({ exitId: imported.exitId ?? "" })
          .pipe(Effect.orElseSucceed(() => null));
        record(
          `${protocol}: Check (sites see)`,
          check?.status === "ok",
          JSON.stringify(check && { ...check, at: undefined }),
        );
        const shown = (yield* service.state(COMPUTER)).exits.find((e) => e.id === imported.exitId);
        record(
          `${protocol}: exit row`,
          Boolean(shown?.address),
          `${shown?.label} · ${shown?.protocols.join(",")} · ${shown?.address} ${shown?.country}`,
        );
        const answer = JSON.stringify(yield* service.state(COMPUTER));
        const secret =
          protocol === "vless"
            ? uuid
            : protocol === "hysteria2"
              ? hyPass
              : protocol === "shadowsocks"
                ? ssKey
                : trojanPass;
        record(`${protocol}: no secret in the answer`, !answer.includes(secret));
        const removed = yield* service.change({ removeExitId: imported.exitId ?? "" }, COMPUTER);
        yield* Effect.promise(() => sleep(500));
        record(
          `${protocol}: remove → off, engine gone`,
          removed.status === "off" && engineProcesses(binary).length === 0,
          `engines left: ${engineProcesses(binary).length}`,
        );
      }

      // Fail-closed: the server dies → nothing goes out (never direct), status down; back → on.
      const live = yield* service.change({ importConfig: { conf: links.vless } }, COMPUTER);
      yield* waitStatus("on", 30_000);
      yield* Effect.promise(() => stopServer());
      const whileDown = yield* throughBridge(env["HTTPS_PROXY"]);
      record(
        "server killed: a child's HTTPS fails (no direct)",
        whileDown.status === "failed",
        whileDown.status === "failed" ? whileDown.reason : `LEAK: ${JSON.stringify(whileDown)}`,
      );
      const downAt = Date.now();
      const down = yield* waitStatus("down", 40_000);
      record(
        "server killed: exit shows down",
        down.status === "down",
        `${Date.now() - downAt} ms; reason: ${down.reason}`,
      );
      const stillBlocked = yield* throughBridge(env["HTTPS_PROXY"]);
      record(
        "while down: still no direct",
        stillBlocked.status === "failed",
        stillBlocked.status === "failed" ? stillBlocked.reason : "LEAK",
      );
      yield* Effect.promise(() => startServer());
      const backAt = Date.now();
      const back = yield* waitStatus("on", 30_000);
      record("server back: exit on again", back.status === "on", `${Date.now() - backAt} ms`);

      // Engine crash: the runtime restarts it.
      const [pid] = engineProcesses(binary);
      if (pid) process.kill(pid, "SIGKILL");
      yield* Effect.promise(() => sleep(300));
      const restarted = yield* waitStatus("on", 30_000);
      const after = engineProcesses(binary);
      record(
        "engine killed: restarted, back on",
        restarted.status === "on" && after.length === 1 && after[0] !== pid,
        `old ${pid}, new ${after.join(",")}`,
      );
      yield* service.change({ removeExitId: live.exitId ?? "" }, COMPUTER);

      // Pinned for an AI connection (networkExitId) while the computer stays on its own connection.
      const saved = yield* service.change(
        { importConfig: { conf: links.trojan, activate: false } },
        COMPUTER,
      );
      const exitId = saved.exits.find((e) => e.label === "Live Trojan")?.id ?? "";
      record(
        "saved without switching (activate: false)",
        saved.status === "off" && env["HTTPS_PROXY"] === undefined,
      );
      const aiScope = yield* Scope.make();
      const overlay = yield* service
        .acquireExitEnvironment(exitId)
        .pipe(Effect.provideService(Scope.Scope, aiScope));
      yield* Effect.promise(() => sleep(1_500));
      const ai = yield* throughBridge(overlay.set["HTTPS_PROXY"]);
      record(
        "AI connection pinned to the exit goes through it",
        ai.status === "ok",
        ai.status === "ok" ? `sites see ${ai.ip}` : ai.reason,
      );
      yield* Scope.close(aiScope, Exit.void);
      yield* Effect.promise(() => sleep(500));
      record("AI connection closed → its engine stopped", engineProcesses(binary).length === 0);
    }).pipe(
      Effect.provideService(ServerSecretStore, memoryStore()),
      Effect.provideService(Scope.Scope, scope),
    ),
  );
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await sleep(500);
  record("service closed → no engine left", engineProcesses(binary).length === 0);
  await stopServer();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("FATAL", error);
  process.exit(2);
});
