import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NetworkProxyCheck } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vitest";

import type { SingBoxOutbound } from "./exitLinks.ts";
import {
  SING_BOX_ARCHIVE_SHA256,
  SingBoxUnavailableError,
  ensureSingBox,
  reapOrphanedSingBox,
  singBoxConfig,
  singBoxError,
  singBoxTarget,
  startSingBox,
} from "./singBox.ts";
import { makeTunnelRuntime } from "./tunnelRuntime.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "uno-singbox-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OUTBOUND: SingBoxOutbound = {
  type: "trojan",
  server: "t.example",
  server_port: 443,
  password: "trojan-secret-pw",
  tls: { enabled: true, server_name: "t.example" },
};

const OK: NetworkProxyCheck = {
  status: "ok",
  ip: "203.0.113.50",
  country: "NL",
  latencyMs: 42,
  at: "2026-12-14T00:00:00.000Z",
};

/** A tar.gz laid out like the official release, with `body` as its binary. */
function fakeArchive(target: string, body: string): Buffer {
  const root = tempDir();
  const inner = join(root, `sing-box-1.13.21-${target}`);
  mkdirSync(inner);
  writeFileSync(join(inner, "sing-box"), body, { mode: 0o755 });
  writeFileSync(join(inner, "LICENSE"), "GPL-3.0");
  const archive = join(root, "a.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", root, `sing-box-1.13.21-${target}`]);
  return readFileSync(archive);
}

function fakeFetch(bytes: Buffer, calls: string[]): typeof globalThis.fetch {
  return (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-length": String(bytes.length) },
    });
  }) as typeof globalThis.fetch;
}

/**
 * Stands in for sing-box: `run -c <config>` → records the config's mode and
 * the args, listens where the config says; `FAKE_CRASH` makes it exit.
 */
function fakeSingBox(dir: string): string {
  const path = join(dir, "fake-sing-box.mjs");
  writeFileSync(
    path,
    `#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
const args = process.argv.slice(2);
const config = args[args.indexOf("-c") + 1];
const text = readFileSync(config, "utf8");
const parsed = JSON.parse(text);
writeFileSync(${JSON.stringify(join(dir, "seen.json"))}, JSON.stringify({
  args, mode: (statSync(config).mode & 0o777).toString(8), config: parsed, env: process.env,
}));
if (parsed.outbounds[0].server === "crash.example") { console.error("FATAL[0000] start service: boom"); process.exit(1); }
const inbound = parsed.inbounds[0];
createServer((s) => s.destroy()).listen(inbound.listen_port, inbound.listen);
process.on("SIGTERM", () => process.exit(0));
`,
  );
  chmodSync(path, 0o755);
  return path;
}

describe("singBoxTarget", () => {
  it("maps to the official builds Uno pins", () => {
    expect(singBoxTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(singBoxTarget("darwin", "x64")).toBe("darwin-amd64");
    expect(singBoxTarget("linux", "x64")).toBe("linux-amd64");
    expect(singBoxTarget("linux", "arm64")).toBe("linux-arm64");
    expect(singBoxTarget("win32", "x64")).toBeNull();
    expect(singBoxTarget("linux", "ia32")).toBeNull();
    expect(Object.keys(SING_BOX_ARCHIVE_SHA256).toSorted()).toEqual([
      "darwin-amd64",
      "darwin-arm64",
      "linux-amd64",
      "linux-arm64",
    ]);
  });
});

describe("singBoxConfig", () => {
  it("has only a SOCKS on loopback with the token in and the exit out: no direct route", () => {
    const config = singBoxConfig({ outbound: OUTBOUND, port: 41_000, token: "tok" }) as {
      inbounds: Array<Record<string, unknown>>;
      outbounds: Array<Record<string, unknown>>;
      route: Record<string, unknown>;
    };
    expect(config.inbounds).toEqual([
      {
        type: "socks",
        tag: "in",
        listen: "127.0.0.1",
        listen_port: 41_000,
        users: [{ username: "work", password: "tok" }],
      },
    ]);
    expect(config.outbounds).toEqual([{ ...OUTBOUND, tag: "exit" }]);
    expect(config.outbounds.some((o) => o["type"] === "direct")).toBe(false);
    expect(config.route).toMatchObject({ final: "exit" });
  });
});

describe("singBoxError", () => {
  it("keeps one short line, without paths or key material", () => {
    const said = singBoxError(
      "FATAL[0000] decode config at /Users/x/.uno/engines/run/ab12.json: outbounds[0].uuid: " +
        "invalid uuid Xq3pT8vK2mN7wR4yB9cF1hJ6sL0dG5aE8uZ-iO_tPkM\n",
    );
    expect(said).toMatch(/^the engine said: decode config at config/);
    expect(said).not.toContain("/Users/");
    expect(said).not.toContain("Xq3pT8vK2mN7wR4yB9cF1hJ6sL0dG5aE8uZ");
  });
});

describe("ensureSingBox", () => {
  it("downloads the pinned release once, checks its hash and unpacks the binary", async () => {
    const dir = tempDir();
    const archive = fakeArchive("linux-amd64", "#!/bin/sh\necho fake\n");
    const calls: string[] = [];
    const options = {
      dir,
      env: {},
      platform: "linux",
      arch: "x64",
      fetch: fakeFetch(archive, calls),
      hashes: { "linux-amd64": createHash("sha256").update(archive).digest("hex") },
    };
    const binary = await ensureSingBox(options);
    expect(binary).toBe(join(dir, "sing-box-1.13.21-linux-amd64", "sing-box"));
    expect(readFileSync(binary, "utf8")).toContain("fake");
    expect(statSync(binary).mode & 0o777).toBe(0o755);
    expect(calls).toEqual([
      "https://github.com/SagerNet/sing-box/releases/download/v1.13.21/sing-box-1.13.21-linux-amd64.tar.gz",
    ]);
    // Cached: no second download; nothing left from the download.
    expect(await ensureSingBox(options)).toBe(binary);
    expect(calls).toHaveLength(1);
    expect(readdirSync(dir).filter((name) => name.startsWith(".download-"))).toEqual([]);
  });

  it("installs nothing when the hash doesn't match", async () => {
    const dir = tempDir();
    const archive = fakeArchive("darwin-arm64", "#!/bin/sh\necho evil\n");
    const error = await ensureSingBox({
      dir,
      env: {},
      platform: "darwin",
      arch: "arm64",
      fetch: fakeFetch(archive, []),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SingBoxUnavailableError);
    expect((error as Error).message).toMatch(/didn't pass Uno's check/);
    expect(existsSync(join(dir, "sing-box-1.13.21-darwin-arm64"))).toBe(false);
  });

  it("says so in a sentence when the download fails or the computer has no build", async () => {
    const failing = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof globalThis.fetch;
    await expect(
      ensureSingBox({ dir: tempDir(), env: {}, platform: "linux", arch: "x64", fetch: failing }),
    ).rejects.toThrow(/couldn't download the engine/);
    await expect(
      ensureSingBox({ dir: tempDir(), env: {}, platform: "win32", arch: "x64" }),
    ).rejects.toThrow(/doesn't run on this computer/);
  });

  it("uses UNO_SINGBOX_BIN when set", async () => {
    const dir = tempDir();
    const path = join(dir, "sb");
    writeFileSync(path, "");
    expect(await ensureSingBox({ dir, env: { UNO_SINGBOX_BIN: path } })).toBe(path);
  });
});

describe("startSingBox", () => {
  it("runs sing-box with a private config, removes it once read, probes through the token", async () => {
    const dir = tempDir();
    const binary = fakeSingBox(dir);
    const probed: string[] = [];
    const engine = await startSingBox({
      binary,
      dir: join(dir, "engines"),
      probe: async (upstream) => {
        probed.push(`${upstream.username}:${upstream.password}@${upstream.host}:${upstream.port}`);
        return OK;
      },
    });
    try {
      const status = await engine.apply(OUTBOUND);
      expect(status).toMatchObject({ configured: true, activeProtocol: "trojan" });
      const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as {
        args: string[];
        mode: string;
        config: { inbounds: Array<{ listen_port: number; users: Array<{ password: string }> }> };
        env: Record<string, string>;
      };
      expect(seen.mode).toBe("600");
      expect(seen.config.inbounds[0]?.listen_port).toBe(engine.socks.port);
      expect(seen.config.inbounds[0]?.users[0]?.password).toBe(engine.socksToken);
      // Its environment carries no proxy variables and nothing of the daemon's.
      expect(Object.keys(seen.env).filter((k) => /proxy|UNO_/i.test(k))).toEqual([]);
      // The config with the password is gone from the disk.
      const runDir = join(dir, "engines", "run");
      const leftovers = readdirSync(runDir).filter((name) => name.endsWith(".json"));
      expect(leftovers).toEqual([]);
      expect(statSync(runDir).mode & 0o777).toBe(0o700);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(probed[0]).toBe(`work:${engine.socksToken}@127.0.0.1:${engine.socks.port}`);
      expect(await engine.status()).toMatchObject({ status: "on", latencyMs: 42 });
    } finally {
      await engine.stop();
    }
    expect(readdirSync(join(dir, "engines", "run"))).toEqual([]);
  });

  it("goes down after failed probes (requests fail meanwhile, never direct)", async () => {
    const dir = tempDir();
    const engine = await startSingBox({
      binary: fakeSingBox(dir),
      dir: join(dir, "engines"),
      probeEveryMs: 10,
      probe: async () => ({ status: "failed", reason: "x", at: "" }),
    });
    try {
      await engine.apply(OUTBOUND);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await engine.status()).toMatchObject({
        status: "down",
        error: expect.stringMatching(/doesn't answer/),
      });
    } finally {
      await engine.stop();
    }
  }, 10_000);

  it("refuses with sing-box's own words when it won't start", async () => {
    const dir = tempDir();
    const engine = await startSingBox({ binary: fakeSingBox(dir), dir: join(dir, "engines") });
    try {
      await expect(engine.apply({ ...OUTBOUND, server: "crash.example" })).rejects.toThrow(
        /the engine said: start service: boom/,
      );
    } finally {
      await engine.stop();
    }
  });

  it("is restarted by the tunnel runtime when it dies, and stopped when nothing wants it", async () => {
    const dir = tempDir();
    const binary = fakeSingBox(dir);
    const pids: number[] = [];
    const runtime = makeTunnelRuntime<SingBoxOutbound>({
      binary: null,
      locate: async () => binary,
      pollMs: 20,
      start: (input) =>
        startSingBox({ ...input, dir: join(dir, "engines"), probe: async () => OK }),
    });
    try {
      await runtime.setDesired(OUTBOUND, "k1");
      await waitFor(() => runtime.snapshot().status === "on");
      const first = pidOf(dir);
      pids.push(first);
      process.kill(first, "SIGKILL");
      await waitFor(() => runtime.snapshot().status === "down", 3_000);
      await waitFor(() => runtime.snapshot().status === "on" && pidOf(dir) !== first, 5_000);
      pids.push(pidOf(dir));
      expect(runtime.socks()).not.toBeNull();
      await runtime.setDesired(null, null);
      expect(runtime.snapshot().status).toBe("off");
      expect(runtime.socks()).toBeNull();
    } finally {
      await runtime.close();
    }
    for (const pid of pids) expect(alive(pid)).toBe(false);
  }, 15_000);
});

describe("reapOrphanedSingBox", () => {
  it("stops an engine whose daemon is gone and clears leftover configs", async () => {
    const dir = tempDir();
    const binary = fakeSingBox(dir);
    const runDir = join(dir, "engines", "run");
    mkdirSync(runDir, { recursive: true });
    const config = join(runDir, "left.json");
    writeFileSync(
      config,
      JSON.stringify(singBoxConfig({ outbound: OUTBOUND, port: 41_999, token: "t" })),
    );
    const { spawn } = await import("node:child_process");
    const orphan = spawn(binary, ["run", "-c", config], { stdio: "ignore", detached: true });
    orphan.unref();
    await waitFor(() => existsSync(join(dir, "seen.json")));
    writeFileSync(
      join(runDir, `pid-${orphan.pid}`),
      JSON.stringify({ pid: orphan.pid, daemon: 999_999, binary }),
    );
    expect(await reapOrphanedSingBox(join(dir, "engines"))).toBe(1);
    await waitFor(() => !alive(orphan.pid as number));
    expect(readdirSync(runDir)).toEqual([]);
  });
});

function pidOf(dir: string): number {
  const name = readdirSync(join(dir, "engines", "run")).find((n) => n.startsWith("pid-"));
  return name ? Number(name.slice(4)) : 0;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
