import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireAgentCliLock, LOCK_STALE_MS } from "./agentCliLock.ts";
import type { AgentCliVerdict } from "./agentCliProbe.ts";
import {
  activeOwnCli,
  agentCliRoot,
  agentCliUpdatesItself,
  readAgentCliState,
  resetInstalledCliCacheForTest,
  resolveAgentCli,
  setOwnAgentClisEnabled,
  writeAgentCliState,
} from "./agentCliStore.ts";
import {
  type AgentCliUpdaterDeps,
  defaultVersionInUse,
  machineArch,
  npmRegistry,
  pauseAfter,
  platformPackage,
  runsFrom,
  updateAgentCli,
} from "./agentCliUpdater.ts";

const REGISTRY = "https://registry.test";
const MINUTE = 60_000;

let base: string;
let root: string;
let bin: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  resetInstalledCliCacheForTest();
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "agent-cli-test-"));
  root = nodePath.join(base, "agent-cli");
  bin = nodePath.join(base, "bin");
  fs.mkdirSync(bin);
  env = { ...process.env, PATH: `${bin}${nodePath.delimiter}/usr/bin${nodePath.delimiter}/bin` };
});

afterEach(() => {
  setOwnAgentClisEnabled(true);
  fs.rmSync(base, { recursive: true, force: true });
});

const script = (version: string) => `#!/bin/sh\necho "${version} (Claude Code)"\n`;

function install(version: string, name = "claude"): string {
  const file = nodePath.join(bin, name);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, script(version), { mode: 0o755 });
  return file;
}

const dir = () => nodePath.join(root, "claude");
const ownPath = (version: string) => nodePath.join(dir(), "versions", version, "claude");

/** A package tarball as npm serves it, for one fake version. */
function archive(version: string, files: Record<string, string> = { claude: script(version) }) {
  const work = fs.mkdtempSync(nodePath.join(base, "pack-"));
  for (const [name, content] of Object.entries(files)) {
    const file = nodePath.join(work, "package", name);
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, { mode: 0o755 });
  }
  return execFileSync("tar", ["-czf", "-", "-C", work, "package"]);
}

interface FakeNpm {
  latest: string;
  body?: Buffer;
  integrity?: string;
  offline?: boolean;
  downloads: number;
}

const npm = (latest: string, extra: Partial<FakeNpm> = {}): FakeNpm => ({
  latest,
  downloads: 0,
  ...extra,
});

function deps(
  fake: FakeNpm,
  verdict: AgentCliVerdict | (() => AgentCliVerdict) = { kind: "ok" },
  extra: Partial<AgentCliUpdaterDeps> = {},
): AgentCliUpdaterDeps {
  return {
    root,
    env,
    registry: REGISTRY,
    platform: "linux",
    arch: "x64",
    musl: false,
    freeBytes: async () => 100 * 1024 ** 3,
    probe: async () => (typeof verdict === "function" ? verdict() : verdict),
    fetch: async (url) => {
      if (fake.offline) throw new Error("offline");
      if (url.endsWith("/latest")) return Response.json({ version: fake.latest });
      const body = fake.body ?? archive(fake.latest);
      if (url.endsWith(".tgz")) {
        fake.downloads += 1;
        return new Response(new Uint8Array(body));
      }
      return Response.json({
        dist: {
          tarball: `${REGISTRY}/${fake.latest}.tgz`,
          integrity:
            fake.integrity ?? `sha512-${createHash("sha512").update(body).digest("base64")}`,
          unpackedSize: 100,
        },
      });
    },
    ...extra,
  };
}

// Same bytes for the metadata and the download: tar stamps the time.
const npmWithBody = (latest: string) => npm(latest, { body: archive(latest) });

describe("resolveAgentCli", () => {
  it("runs what Settings says until Work has a newer copy of its own", async () => {
    install("2.1.0");
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe("claude");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe(ownPath("2.2.0"));
    expect(await resolveAgentCli("claude", undefined, env, { root })).toBe(ownPath("2.2.0"));
  });

  it("never replaces a path the person chose", async () => {
    install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    expect(await resolveAgentCli("claude", "/opt/claude", env, { root })).toBe("/opt/claude");
  });

  it("goes back to the person's CLI once that one is as new", async () => {
    install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    install("2.2.0");
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe("claude");
  });

  it("covers the moment npm takes the person's CLI away, not its removal", async () => {
    const file = install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    const now = Date.now();
    await resolveAgentCli("claude", "claude", env, { root, now });
    fs.rmSync(file);
    const at = (minutes: number) =>
      resolveAgentCli("claude", "claude", env, { root, now: now + minutes * MINUTE });
    expect(await at(1)).toBe(ownPath("2.2.0"));
    expect(await at(20)).toBe("claude");
  });

  it("runs the person's CLI while the switch is off, and the copy again once it is on", async () => {
    const file = install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    setOwnAgentClisEnabled(false);
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe("claude");
    // Also a version Work itself wouldn't take: off means theirs.
    writeAgentCliState(dir(), { ...readAgentCliState(dir()), bad: { "2.1.0": "no models" } });
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe("claude");
    // With no CLI of their own the copy is better than nothing, however long it is gone.
    fs.rmSync(file);
    resetInstalledCliCacheForTest();
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe(ownPath("2.2.0"));
    install("2.1.0");
    setOwnAgentClisEnabled(true);
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe(ownPath("2.2.0"));
  });

  it("does not run a copy that was cut short, and falls back to the previous one", async () => {
    install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    await updateAgentCli("claude", deps(npmWithBody("2.3.0")));
    fs.writeFileSync(ownPath("2.3.0"), "#!/bin/sh\n");
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe(ownPath("2.2.0"));
  });
});

describe("updateAgentCli", () => {
  it("leaves the person's install alone and has nothing to do the second time", async () => {
    const file = install("2.1.0");
    const before = fs.readFileSync(file, "utf8");
    const fake = npmWithBody("2.2.0");
    expect(await updateAgentCli("claude", deps(fake))).toEqual({
      outcome: "updated",
      version: "2.2.0",
      from: "2.1.0",
    });
    expect(await updateAgentCli("claude", deps(fake))).toEqual({
      outcome: "current",
      version: "2.2.0",
    });
    expect(fake.downloads).toBe(1);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(fs.readdirSync(dir()).toSorted()).toEqual(["state.json", "versions"]);
  });

  it("brings no CLI to a person who has none", async () => {
    expect(await updateAgentCli("claude", deps(npmWithBody("2.2.0")))).toEqual({
      outcome: "not-installed",
    });
  });

  it("stays on the working version when a build fails its check, and never fetches it again", async () => {
    install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    const broken = npmWithBody("2.3.0");
    const bad = { kind: "bad", reason: "it lists no models" } as const;
    expect(await updateAgentCli("claude", deps(broken, bad))).toMatchObject({
      outcome: "rejected",
      version: "2.3.0",
    });
    expect(await resolveAgentCli("claude", "claude", env, { root })).toBe(ownPath("2.2.0"));
    expect(await updateAgentCli("claude", deps(broken))).toMatchObject({ outcome: "current" });
    expect(broken.downloads).toBe(1);
    // The next release is not held back by it.
    expect(await updateAgentCli("claude", deps(npmWithBody("2.3.1")))).toMatchObject({
      outcome: "updated",
      version: "2.3.1",
    });
  });

  it("puts a version off, not away, when the network, the disk or the checksum fails", async () => {
    install("2.1.0");
    let now = 1_000_000_000_000;
    const clock = { now: () => now };
    const fake = npmWithBody("2.2.0");
    const ok = { kind: "ok" } as const;
    const failures: ReadonlyArray<AgentCliUpdaterDeps> = [
      deps({ ...fake, offline: true }, ok, clock),
      deps(fake, ok, { ...clock, freeBytes: async () => 10 * 1024 * 1024 }),
      deps({ ...fake, integrity: "sha512-AAAA" }, ok, clock),
    ];
    for (const failing of failures) {
      expect(await updateAgentCli("claude", failing)).toMatchObject({ outcome: "failed" });
      expect(await updateAgentCli("claude", deps(fake, ok, clock))).toEqual({ outcome: "paused" });
      now += 7 * 60 * MINUTE;
    }
    expect(readAgentCliState(dir())).toMatchObject({ pause: { failures: 3 } });
    expect(readAgentCliState(dir()).bad).toBeUndefined();
    expect(await updateAgentCli("claude", deps(fake, ok, clock))).toMatchObject({
      outcome: "updated",
    });
    expect(readAgentCliState(dir()).pause).toBeUndefined();
  });

  it("never turns a version down for a check without an answer: after three, once a day", async () => {
    install("2.1.0");
    let now = 1_000_000_000_000;
    const fake = npmWithBody("2.2.0");
    const unclear = { kind: "unclear", reason: "ended by SIGKILL" } as const;
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await updateAgentCli("claude", deps(fake, unclear, { now: () => now }));
      outcomes.push(result.outcome);
      now += 7 * 60 * MINUTE;
    }
    expect(outcomes).toEqual(["failed", "failed", "failed", "current", "current"]);
    expect(fake.downloads).toBe(3);
    expect(readAgentCliState(dir()).bad).toBeUndefined();
    // A newer release doesn't wait for it, and the day over, neither does this one.
    now += 24 * 60 * MINUTE;
    expect(
      await updateAgentCli("claude", deps(fake, { kind: "ok" }, { now: () => now })),
    ).toMatchObject({ outcome: "updated", version: "2.2.0" });
    expect(readAgentCliState(dir()).unclear).toBeUndefined();
  });

  it("removes the copies a day after the person removed their CLI, but not one in use", async () => {
    const file = install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    const fake = npmWithBody("2.3.0");
    await updateAgentCli("claude", deps(fake));
    const start = Date.now();
    let busy = true;
    const at = (hours: number) =>
      updateAgentCli(
        "claude",
        deps(
          fake,
          { kind: "ok" },
          {
            now: () => start + hours * 60 * MINUTE,
            versionInUse: async (path) => busy && path.endsWith("2.3.0"),
          },
        ),
      );
    const versions = () => fs.readdirSync(nodePath.join(dir(), "versions")).toSorted();
    fs.rmSync(file);
    expect(await at(0)).toEqual({ outcome: "not-installed" });
    // Back in between: the count starts over.
    install("2.1.0");
    await at(20);
    fs.rmSync(file);
    await at(21);
    await at(44);
    expect(versions()).toEqual(["2.2.0", "2.3.0"]);
    await at(46);
    expect(versions()).toEqual(["2.3.0"]);
    expect(activeOwnCli("claude", dir())).toBeNull();
    busy = false;
    await at(47);
    expect(versions()).toEqual([]);
    expect(readAgentCliState(dir())).toEqual({});
  });

  it("recovers from a daemon killed anywhere in the middle", async () => {
    install("2.1.0");
    // A dead owner's lock, its half-downloaded folder, and a version put in place but not switched to.
    fs.mkdirSync(nodePath.join(dir(), "tmp-dead"), { recursive: true });
    fs.mkdirSync(nodePath.join(dir(), "versions", "2.2.0"), { recursive: true });
    fs.writeFileSync(ownPath("2.2.0"), "half");
    fs.writeFileSync(
      nodePath.join(dir(), "lock"),
      JSON.stringify({ token: "dead", pid: 2 ** 22 + 1 }),
    );
    expect(await updateAgentCli("claude", deps(npmWithBody("2.2.0")))).toMatchObject({
      outcome: "updated",
    });
    expect(activeOwnCli("claude", dir())?.path).toBe(ownPath("2.2.0"));
    expect(fs.readdirSync(dir()).toSorted()).toEqual(["state.json", "versions"]);
  });

  it("fetches a copy again when it stopped working on disk", async () => {
    install("2.1.0");
    await updateAgentCli("claude", deps(npmWithBody("2.2.0")));
    fs.writeFileSync(ownPath("2.2.0"), "exit 1");
    expect(await updateAgentCli("claude", deps(npmWithBody("2.2.0")))).toMatchObject({
      outcome: "updated",
      version: "2.2.0",
    });
  });

  it("keeps the active, the previous and any version still running", async () => {
    install("2.1.0");
    const inUse = { versionInUse: async (path: string) => path.endsWith("2.2.0") };
    for (const version of ["2.2.0", "2.3.0", "2.4.0", "2.5.0"]) {
      await updateAgentCli("claude", deps(npmWithBody(version), { kind: "ok" }, inUse));
    }
    expect(fs.readdirSync(nodePath.join(dir(), "versions")).toSorted()).toEqual([
      "2.2.0",
      "2.4.0",
      "2.5.0",
    ]);
  });

  it.runIf(process.platform === "linux")("sees a running process of a version", async () => {
    const version = nodePath.join(base, "versions", "2.2.0");
    fs.mkdirSync(version, { recursive: true });
    fs.copyFileSync("/bin/sleep", nodePath.join(version, "claude"));
    const chat = spawn(nodePath.join(version, "claude"), ["60"]);
    await new Promise((resolve) => chat.once("spawn", resolve));
    expect(await defaultVersionInUse(version)).toBe(true);
    chat.kill("SIGKILL");
    await new Promise((resolve) => chat.once("exit", resolve));
    expect(await defaultVersionInUse(version)).toBe(false);
  });

  it("takes a process that won't say what it runs for one that runs it", () => {
    const proc = nodePath.join(base, "proc");
    const process_ = (pid: string, cmdline: string) => {
      fs.mkdirSync(nodePath.join(proc, pid), { recursive: true });
      // Not a link: reading it fails, as it does when access is denied.
      fs.writeFileSync(nodePath.join(proc, pid, "exe"), "");
      fs.writeFileSync(nodePath.join(proc, pid, "cmdline"), cmdline);
    };
    const me = fs.statSync(base).uid;
    expect(runsFrom("/own/2.2.0/", proc, me)).toBe(true); // no /proc at all
    // Plainly something else: every login has a few of these for good.
    process_("10", "/usr/lib/systemd/systemd\0--user");
    expect(runsFrom("/own/2.2.0/", proc, me)).toBe(false);
    for (const silent of ["", "claude"]) {
      process_("11", silent);
      expect(runsFrom("/own/2.2.0/", proc, me)).toBe(true);
      expect(runsFrom("/own/2.2.0/", proc, me + 1)).toBe(false);
    }
    process_("11", "/own/2.2.0/claude\0-p");
    expect(runsFrom("/own/2.2.0/", proc, me + 1)).toBe(true);
  });

  it("downloads once when two daemons look at the same moment", async () => {
    install("2.1.0");
    const fake = npmWithBody("2.2.0");
    const results = await Promise.all([
      updateAgentCli("claude", deps(fake)),
      updateAgentCli("claude", deps(fake)),
    ]);
    expect(results.map((result) => result.outcome).toSorted()).toEqual(["busy", "updated"]);
    expect(fake.downloads).toBe(1);
  });
});

describe("the lock", () => {
  it("belongs to one owner until it is released", () => {
    const lock = acquireAgentCliLock(dir())!;
    expect(acquireAgentCliLock(dir())).toBeNull();
    lock.release();
    const next = acquireAgentCliLock(dir())!;
    // A late release by the old owner doesn't take the new one's lock away.
    lock.release();
    expect(next.held()).toBe(true);
    next.release();
  });

  it("is not taken from a live process of another user (EPERM), only from a silent one", () => {
    // pid 1 exists and, for a normal user, answers EPERM.
    const lock = acquireAgentCliLock(dir(), { pid: 1 })!;
    expect(acquireAgentCliLock(dir())).toBeNull();
    const later = acquireAgentCliLock(dir(), { now: Date.now() + LOCK_STALE_MS + 1_000 });
    expect(later).not.toBeNull();
    expect(lock.held()).toBe(false);
    lock.release();
    expect(later!.held()).toBe(true);
    later!.release();
  });
});

describe("the state file", () => {
  it("is read as empty when it can't be read, and not written when nothing changed", () => {
    fs.mkdirSync(dir(), { recursive: true });
    const file = nodePath.join(dir(), "state.json");
    fs.writeFileSync(file, '{"active": {"ver');
    expect(readAgentCliState(dir())).toEqual({});
    writeAgentCliState(dir(), { active: { version: "2.2.0", size: 5 } });
    const { ino } = fs.statSync(file);
    writeAgentCliState(dir(), { active: { version: "2.2.0", size: 5 } });
    expect(fs.statSync(file).ino).toBe(ino);
  });
});

describe("agentCliUpdatesItself", () => {
  const hint = (extra: Partial<Parameters<typeof agentCliUpdatesItself>[0]> = {}) =>
    agentCliUpdatesItself({
      kind: "claude",
      binaryPath: "claude",
      enabled: true,
      platform: "linux",
      root,
      ...extra,
    });

  it("is true by default, also right after a build was turned down", () => {
    expect(hint()).toBe(true);
    writeAgentCliState(dir(), { bad: { "2.3.0": "no models" } });
    expect(hint()).toBe(true);
  });

  it("is false where a person has to do it", () => {
    expect(hint({ enabled: false })).toBe(false);
    expect(hint({ platform: "win32" })).toBe(false);
    expect(hint({ binaryPath: "/opt/claude" })).toBe(false);
    const now = Date.now();
    writeAgentCliState(dir(), {
      pause: { until: now, failures: 6, since: now - 25 * 60 * MINUTE, reason: "offline" },
    });
    expect(hint({ now })).toBe(false);
  });
});

describe("where the package comes from", () => {
  it("is the native build npm has for this computer", () => {
    const at = (platform: NodeJS.Platform, arch: string, musl = false) =>
      (["claude", "codex"] as const).map((kind) => {
        const found = platformPackage(kind, "1.2.3", { platform, arch, musl });
        return found && `${found.name}@${found.version}`;
      });
    expect(at("darwin", "arm64")).toEqual([
      "@anthropic-ai/claude-code-darwin-arm64@1.2.3",
      "@openai/codex@1.2.3-darwin-arm64",
    ]);
    expect(at("linux", "x64", true)).toEqual([
      "@anthropic-ai/claude-code-linux-x64-musl@1.2.3",
      "@openai/codex@1.2.3-linux-x64",
    ]);
    expect(at("win32", "x64")).toEqual([null, null]);
    expect(at("linux", "arm")).toEqual([null, null]);
  });

  it("is the arm64 build on Apple Silicon also when Work itself is the x64 one", () => {
    expect(machineArch("darwin", "x64", () => "1\n")).toBe("arm64");
    expect(machineArch("darwin", "x64", () => "0\n")).toBe("x64");
    expect(machineArch("darwin", "x64", () => "")).toBe("x64");
    const none = () => {
      throw new Error("not asked");
    };
    expect(machineArch("darwin", "x64", none)).toBe("x64");
    expect(machineArch("darwin", "arm64", none)).toBe("arm64");
    expect(machineArch("linux", "x64", none)).toBe("x64");
  });

  it("is kept under XDG_DATA_HOME when that is a full path", () => {
    expect(agentCliRoot({ XDG_DATA_HOME: "/data" }, "/home/me")).toBe("/data/uno-work/agent-cli");
    for (const env of [{}, { XDG_DATA_HOME: "data" }]) {
      expect(agentCliRoot(env, "/home/me")).toBe("/home/me/.local/share/uno-work/agent-cli");
    }
  });

  it("is npm, or a mirror over https or on this computer", () => {
    const from = (value: string) => npmRegistry({ UNO_WORK_NPM_REGISTRY: value });
    expect(from("https://npm.example.com/")).toBe("https://npm.example.com");
    expect(from("http://127.0.0.1:4873")).toBe("http://127.0.0.1:4873");
    expect(from("http://npm.example.com")).toBe("https://registry.npmjs.org");
    expect(npmRegistry({})).toBe("https://registry.npmjs.org");
  });

  it("waits longer after each failure, six hours at most", () => {
    expect([1, 2, 3, 9].map((failures) => pauseAfter(failures) / MINUTE)).toEqual([
      10, 20, 40, 360,
    ]);
  });
});
