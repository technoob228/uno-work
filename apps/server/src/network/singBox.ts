/**
 * sing-box, the engine of share-link exits (VLESS / Reality, Hysteria2,
 * Shadowsocks, Trojan), as the daemon runs it. GPL-3.0, so a separate
 * process, never linked in.
 *
 * - The binary: the official release of a pinned version, downloaded on
 *   first use and checked by SHA-256 before it's unpacked (same version and
 *   hash as on Uno's nodes, `fishcode back/deploy/box-egress-proxy`). The
 *   download follows the computer's current exit (`createProxiedFetch`), so
 *   it never leaks around a chosen one. `UNO_SINGBOX_BIN` overrides it.
 * - The process: one per exit, `sing-box run` with a config whose only
 *   inbound is a SOCKS5 on loopback with a random token and whose only
 *   outbound is the exit — there is no direct route, so while the server
 *   doesn't answer, requests fail; they never go around it. Names are
 *   resolved by the exit's server (the bridge passes host names).
 * - The config file holds the link's secrets: written 0600 into a 0700
 *   directory, removed as soon as sing-box has read it.
 * - No orphans: the daemon kills its engines when it exits; one that
 *   outlived a killed daemon is found by its pid file and stopped next start.
 *
 * Fits `TunnelEngine` (`tunnelRuntime.ts`): the same runtime restarts it when
 * it dies and stops it when nothing wants it, like uno-net.
 *
 * @module network/singBox
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as Net from "node:net";
import * as Path from "node:path";
import { createInterface } from "node:readline";

import type { NetworkLinkProtocol, NetworkProxyCheck } from "@t3tools/contracts";

import { checkProxy } from "./exitTrace.ts";
import type { SingBoxOutbound } from "./exitLinks.ts";
import { createProxiedFetch } from "./proxiedFetch.ts";
import type { UpstreamProxy } from "./proxyDial.ts";
import type { TunnelEngine, TunnelEngineStatus } from "./tunnelRuntime.ts";

/** Same as Uno's nodes (`box-egress-proxy/install.sh`). */
export const SING_BOX_VERSION = "1.13.21";

/** SHA-256 of `sing-box-<version>-<target>.tar.gz` from the official release. */
export const SING_BOX_ARCHIVE_SHA256: Readonly<Record<string, string>> = {
  "darwin-arm64": "62bca85bf08b9145288729cf010c98ea9877b8086f7369cde9e127012d509424",
  "darwin-amd64": "61093d79211a6ae7b707d30f07be35b1167ca8366bf0dbc06ee5fb35c90dc9e8",
  "linux-amd64": "24f9ef8e7234e13e71e74c3598a4164c5fe07b7b67ccc6e96cf68b54789f72cd",
  "linux-arm64": "3e30b876c9a93c19e503e2a2d6249cf05e6a26766553d4b61e1daf48223f304f",
};

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const READY_TIMEOUT_MS = 15_000;
const PROBE_EVERY_MS = 15_000;
const PROBE_EVERY_DOWN_MS = 5_000;
/** Failed probes in a row before the exit is "down" (one blip isn't). */
const PROBE_FAILURES_DOWN = 2;
export const SOCKS_USER = "work";

export class SingBoxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SingBoxUnavailableError";
  }
}

/** `darwin-arm64` and the like; null — no official build Uno uses for this computer. */
export function singBoxTarget(
  platform: string = process.platform,
  arch: string = process.arch,
): string | null {
  const goArch = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
  if (!goArch || (platform !== "darwin" && platform !== "linux")) return null;
  const target = `${platform}-${goArch}`;
  return SING_BOX_ARCHIVE_SHA256[target] ? target : null;
}

export function singBoxArchiveUrl(target: string, version: string = SING_BOX_VERSION): string {
  return `https://github.com/SagerNet/sing-box/releases/download/v${version}/sing-box-${version}-${target}.tar.gz`;
}

export interface SingBoxInstallOptions {
  /** Where engines live: `<stateDir>/engines`. */
  readonly dir: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: string;
  readonly arch?: string;
  /** Tests: other hashes. */
  readonly hashes?: Readonly<Record<string, string>>;
  readonly version?: string;
}

const installing = new Map<string, Promise<string>>();

/**
 * The path of sing-box on this computer, downloading the pinned release the
 * first time. Throws {@link SingBoxUnavailableError} with a sentence for the
 * person.
 */
export function ensureSingBox(options: SingBoxInstallOptions): Promise<string> {
  const env = options.env ?? process.env;
  const override = env["UNO_SINGBOX_BIN"]?.trim();
  if (override) {
    return existsSync(override)
      ? Promise.resolve(override)
      : Promise.reject(new SingBoxUnavailableError("UNO_SINGBOX_BIN points at nothing."));
  }
  const target = singBoxTarget(options.platform, options.arch);
  if (!target) {
    return Promise.reject(
      new SingBoxUnavailableError("This kind of exit doesn't run on this computer yet."),
    );
  }
  const version = options.version ?? SING_BOX_VERSION;
  const binary = Path.join(options.dir, `sing-box-${version}-${target}`, "sing-box");
  if (existsSync(binary)) return Promise.resolve(binary);
  const running = installing.get(binary);
  if (running) return running;
  const job = install(options, target, version, binary).finally(() => installing.delete(binary));
  installing.set(binary, job);
  return job;
}

async function install(
  options: SingBoxInstallOptions,
  target: string,
  version: string,
  binary: string,
): Promise<string> {
  const expected = (options.hashes ?? SING_BOX_ARCHIVE_SHA256)[target];
  if (!expected)
    throw new SingBoxUnavailableError("This kind of exit doesn't run on this computer yet.");
  const fetchImpl = options.fetch ?? createProxiedFetch();
  await mkdir(options.dir, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(Path.join(options.dir, ".download-"));
  try {
    let bytes: Buffer;
    try {
      const response = await fetchImpl(singBoxArchiveUrl(target, version), {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const length = Number(response.headers.get("content-length") ?? 0);
      if (length > MAX_ARCHIVE_BYTES) throw new Error("too big");
      bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error("too big");
    } catch {
      throw new SingBoxUnavailableError(
        "Uno Work couldn't download the engine this exit needs. Check the internet connection and try again.",
      );
    }
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected) {
      throw new SingBoxUnavailableError(
        "The engine this exit needs didn't pass Uno's check, so it wasn't installed.",
      );
    }
    const archive = Path.join(work, "sing-box.tar.gz");
    await writeFile(archive, bytes, { mode: 0o600 });
    const unpacked = Path.join(work, "x");
    await mkdir(unpacked);
    const inner = `sing-box-${version}-${target}/sing-box`;
    await new Promise<void>((resolve, reject) => {
      execFile("tar", ["-xzf", archive, "-C", unpacked, inner], { timeout: 60_000 }, (error) =>
        error ? reject(error) : resolve(),
      );
    }).catch(() => {
      throw new SingBoxUnavailableError("Uno Work couldn't unpack the engine this exit needs.");
    });
    const extracted = Path.join(unpacked, inner);
    await chmod(extracted, 0o755);
    await mkdir(Path.dirname(binary), { recursive: true, mode: 0o700 });
    await rename(extracted, binary);
    return binary;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The whole sing-box config: SOCKS on loopback with the token in, the exit out, nothing else. */
export function singBoxConfig(input: {
  readonly outbound: SingBoxOutbound;
  readonly port: number;
  readonly token: string;
}): Record<string, unknown> {
  return {
    log: { level: "warn", timestamp: false },
    dns: { servers: [{ type: "local", tag: "local" }] },
    inbounds: [
      {
        type: "socks",
        tag: "in",
        listen: "127.0.0.1",
        listen_port: input.port,
        users: [{ username: SOCKS_USER, password: input.token }],
      },
    ],
    outbounds: [{ ...input.outbound, tag: "exit" }],
    route: { final: "exit", default_domain_resolver: "local" },
  };
}

/** sing-box's last words → a sentence: no paths, no long tokens, short. */
export function singBoxError(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .find((l) => /FATAL|ERROR|error|failed/i.test(l)) ??
    text.split("\n").find((l) => l.trim()) ??
    "";
  const cleaned = line
    .replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "")
    .replace(/^(?:FATAL|ERROR|WARN)\[\d+\]\s*/i, "")
    .replace(/^(?:FATAL|ERROR|WARN)\s*/i, "")
    .replace(/(?:\/[^\s:]+)+\.json/g, "config")
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, "…")
    .trim();
  const short = cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned;
  return short ? `the engine said: ${short}` : "the engine refused it";
}

async function writePrivate(dir: string, name: string, text: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const path = Path.join(dir, name);
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

/** `sing-box check`: does this outbound make a config sing-box takes? */
export async function checkSingBoxOutbound(input: {
  readonly binary: string;
  readonly dir: string;
  readonly outbound: SingBoxOutbound;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const runDir = Path.join(input.dir, "run");
  const config = singBoxConfig({ outbound: input.outbound, port: 1, token: "check" });
  const path = await writePrivate(
    runDir,
    `check-${randomBytes(6).toString("hex")}.json`,
    JSON.stringify(config),
  );
  try {
    return await new Promise((resolve) => {
      execFile(
        input.binary,
        ["check", "-c", path, "--disable-color"],
        { timeout: 15_000, env: { PATH: process.env["PATH"] ?? "" } },
        (error, _stdout, stderr) => {
          if (!error) resolve({ ok: true });
          else resolve({ ok: false, reason: singBoxError(String(stderr || error.message)) });
        },
      );
    });
  } finally {
    await rm(path, { force: true });
  }
}

/** A free port on loopback (sing-box binds it right after; the race is narrow and fails loudly). */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("no port"))));
    });
  });
}

function waitForPort(port: number, timeoutMs: number, gone: () => string | null): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const exited = gone();
      if (exited !== null) {
        reject(new Error(exited));
        return;
      }
      const socket = Net.connect({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error("the engine didn't start in time"));
        else setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Our engines that outlived a daemon killed hard: stop them (only ones of our binary). */
export async function reapOrphanedSingBox(dir: string): Promise<number> {
  const runDir = Path.join(dir, "run");
  let names: string[];
  try {
    names = await readdir(runDir);
  } catch {
    return 0;
  }
  let reaped = 0;
  for (const name of names) {
    const file = Path.join(runDir, name);
    if (name.startsWith("check-") || (name.endsWith(".json") && !name.startsWith("pid-"))) {
      // A config left by a crash: holds secrets, never needed again.
      await rm(file, { force: true });
      continue;
    }
    if (!name.startsWith("pid-")) continue;
    try {
      const record = JSON.parse(await readFile(file, "utf8")) as {
        pid?: number;
        daemon?: number;
        binary?: string;
      };
      if (
        typeof record.daemon === "number" &&
        record.daemon !== process.pid &&
        isAlive(record.daemon)
      ) {
        continue; // another daemon's live engine
      }
      if (typeof record.pid === "number" && isAlive(record.pid) && record.binary) {
        const command = await new Promise<string>((resolve) => {
          execFile("ps", ["-o", "command=", "-p", String(record.pid)], (error, stdout) =>
            resolve(error ? "" : stdout),
          );
        });
        if (command.includes(record.binary)) {
          process.kill(record.pid, "SIGKILL");
          reaped += 1;
        }
      }
    } catch {}
    await rm(file, { force: true });
  }
  return reaped;
}

/** Engines alive in this process, killed if the daemon exits without stopping them. */
const liveChildren = new Set<ChildProcess>();
let exitHookInstalled = false;
function trackChild(child: ChildProcess) {
  liveChildren.add(child);
  child.once("exit", () => liveChildren.delete(child));
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const each of liveChildren) each.kill("SIGKILL");
  });
}

let reapedOnce = false;

export interface SingBoxEngineOptions {
  readonly binary: string;
  readonly dir: string;
  readonly protocol?: NetworkLinkProtocol;
  readonly onLog?: (line: string) => void;
  /** "Sites see" through the engine (tests pass a fake). */
  readonly probe?: (upstream: UpstreamProxy) => Promise<NetworkProxyCheck>;
  readonly probeEveryMs?: number;
}

/**
 * Start the engine for share-link exits. Nothing runs until `apply` gives
 * it the outbound; `apply` again restarts sing-box with the new one.
 */
export async function startSingBox(options: SingBoxEngineOptions): Promise<
  TunnelEngine<SingBoxOutbound> & {
    /** The last "Sites see" through it; null before the first. */
    readonly lastCheck: () => NetworkProxyCheck | null;
  }
> {
  if (!reapedOnce) {
    reapedOnce = true;
    await reapOrphanedSingBox(options.dir).catch(() => 0);
  }
  const socksToken = randomBytes(24).toString("hex");
  const port = await freeLoopbackPort();
  const runDir = Path.join(options.dir, "run");
  const probe = options.probe ?? checkProxy;
  const probeEvery = options.probeEveryMs ?? PROBE_EVERY_MS;
  const probeEveryDown = Math.min(probeEvery, PROBE_EVERY_DOWN_MS);
  const upstream: UpstreamProxy = {
    scheme: "socks5",
    host: "127.0.0.1",
    port,
    username: SOCKS_USER,
    password: socksToken,
  };

  let child: ChildProcess | null = null;
  let childExit: string | null = null;
  let pidFile: string | null = null;
  let protocol: NetworkLinkProtocol | undefined = options.protocol;
  let stopped = false;
  let exited: string | null = null;
  const exitListeners: Array<(reason: string) => void> = [];
  const gone = (reason: string) => {
    if (exited !== null) return;
    exited = reason;
    for (const listener of exitListeners) listener(reason);
  };

  let state: "connecting" | "on" | "down" = "connecting";
  let failures = 0;
  let lastCheck: NetworkProxyCheck | null = null;
  let since: string | null = null;
  let error: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const runProbe = async (gen: number) => {
    const result = await probe(upstream).catch(
      (): NetworkProxyCheck => ({
        status: "failed",
        reason: "The exit doesn't answer.",
        at: new Date().toISOString(),
      }),
    );
    if (gen !== generation || stopped) return;
    lastCheck = result;
    if (result.status === "ok") {
      failures = 0;
      if (state !== "on") since = new Date().toISOString();
      state = "on";
      error = null;
    } else {
      failures += 1;
      // One blip isn't "down"; requests fail meanwhile all the same (no direct route).
      if (failures >= PROBE_FAILURES_DOWN) {
        state = "down";
        since = null;
        error = "The exit's server doesn't answer. Nothing goes out until it's back.";
      }
    }
    timer = setTimeout(
      () => void runProbe(gen),
      state === "on" && failures === 0 ? probeEvery : probeEveryDown,
    );
    timer.unref?.();
  };

  const killChild = async () => {
    const current = child;
    child = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (pidFile) {
      await rm(pidFile, { force: true });
      pidFile = null;
    }
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      current.once("exit", () => resolve());
      current.kill("SIGTERM");
      setTimeout(() => current.kill("SIGKILL"), 3_000).unref();
    });
  };

  const status = (): TunnelEngineStatus => ({
    status: child ? state : "off",
    configured: child !== null,
    ...(protocol ? { activeProtocol: protocol } : {}),
    ...(since ? { since } : {}),
    ...(lastCheck?.status === "ok" && state === "on" ? { latencyMs: lastCheck.latencyMs } : {}),
    ...(state === "down" && error ? { error } : {}),
  });

  const apply = async (outbound: SingBoxOutbound): Promise<TunnelEngineStatus> => {
    if (stopped) throw new Error("the engine is stopped");
    generation += 1;
    const gen = generation;
    await killChild();
    protocol = outbound.type === "shadowsocks" ? "shadowsocks" : outbound.type;
    state = "connecting";
    failures = 0;
    since = null;
    error = null;
    lastCheck = null;
    const name = `${randomBytes(8).toString("hex")}.json`;
    const configPath = await writePrivate(
      runDir,
      name,
      JSON.stringify(singBoxConfig({ outbound, port, token: socksToken })),
    );
    let stderrTail = "";
    childExit = null;
    const started = spawn(
      options.binary,
      ["run", "-c", configPath, "-D", runDir, "--disable-color"],
      {
        // Its own minimal environment: no proxy variables, no Uno secrets.
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      },
    );
    child = started;
    trackChild(started);
    started.once("error", (cause) => {
      childExit = cause.message;
    });
    if (started.stderr) {
      createInterface({ input: started.stderr }).on("line", (line) => {
        stderrTail = `${stderrTail}\n${line}`.slice(-2_000);
        options.onLog?.(line);
      });
    }
    started.once("exit", (code, signal) => {
      childExit = signal ? `stopped (${signal})` : `exited (${code})`;
      if (child !== started) return; // replaced or stopped on purpose
      child = null;
      void rm(configPath, { force: true });
      if (pidFile) void rm(pidFile, { force: true });
      gone(`sing-box ${childExit}`);
    });
    try {
      await waitForPort(port, READY_TIMEOUT_MS, () => childExit);
    } catch (cause) {
      await rm(configPath, { force: true });
      if (child === started) {
        child = null;
        started.kill("SIGKILL");
      }
      throw new Error(
        stderrTail.trim()
          ? singBoxError(stderrTail)
          : cause instanceof Error
            ? cause.message
            : String(cause),
        { cause },
      );
    }
    // Read once at start: the secrets leave the disk now.
    await rm(configPath, { force: true });
    if (started.pid) {
      pidFile = await writePrivate(
        runDir,
        `pid-${started.pid}`,
        JSON.stringify({ pid: started.pid, daemon: process.pid, binary: options.binary }),
      );
    }
    void runProbe(gen);
    return status();
  };

  return {
    socks: { host: "127.0.0.1", port },
    socksToken,
    version: SING_BOX_VERSION,
    status: async () => status(),
    apply,
    clear: async () => {
      generation += 1;
      await killChild();
    },
    onExit: (listener) => {
      if (exited !== null) listener(exited);
      else exitListeners.push(listener);
    },
    stop: async () => {
      stopped = true;
      generation += 1;
      await killChild();
      gone("stopped");
    },
    lastCheck: () => lastCheck,
  };
}
