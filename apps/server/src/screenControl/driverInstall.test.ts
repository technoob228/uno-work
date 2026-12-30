import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ensureScreenDriver,
  isSafeArchiveEntry,
  SCREEN_DRIVER_VERSION,
  screenDriverRelease,
} from "./driverInstall.ts";

let root: string;
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "screen-driver-"));
});
afterEach(() => fsp.rm(root, { recursive: true, force: true }));

async function archiveOf(file: string) {
  const source = path.join(root, "source");
  await fsp.mkdir(source);
  await fsp.writeFile(path.join(source, file), "#!/bin/sh\n", { mode: 0o755 });
  const archive = path.join(root, "made.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", source, file]);
  const data = await fsp.readFile(archive);
  return {
    data,
    release: {
      archive: "made.tar.gz",
      bytes: data.byteLength,
      sha256: createHash("sha256").update(data).digest("hex"),
    },
  };
}

const answering = (data: Buffer) => {
  const calls: Array<string> = [];
  const doFetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(new Uint8Array(data));
  }) as typeof fetch;
  return { calls, doFetch };
};

describe("ensureScreenDriver", () => {
  it("installs the pinned release once", async () => {
    const { data, release } = await archiveOf("cua-driver");
    const { calls, doFetch } = answering(data);
    const input = { root: path.join(root, "driver"), release, fetch: doFetch };
    const executable = await ensureScreenDriver(input);
    expect(executable).toBe(path.join(root, "driver", SCREEN_DRIVER_VERSION, "cua-driver"));
    expect(await ensureScreenDriver(input)).toBe(executable);
    expect(calls).toHaveLength(1);
    expect(await fsp.readdir(path.join(root, "driver"))).toEqual([SCREEN_DRIVER_VERSION]);
  });

  it("installs nothing when the checksum differs", async () => {
    const { data, release } = await archiveOf("cua-driver");
    await expect(
      ensureScreenDriver({
        root: path.join(root, "driver"),
        release: { ...release, sha256: "0".repeat(64) },
        fetch: answering(data).doFetch,
      }),
    ).rejects.toThrow(/checksum/);
    expect(await fsp.readdir(path.join(root, "driver"))).toEqual([]);
  });

  it("refuses an archive without the driver, and systems without a release", async () => {
    const { data, release } = await archiveOf("something-else");
    await expect(
      ensureScreenDriver({ root, release, fetch: answering(data).doFetch }),
    ).rejects.toThrow(/no driver/);
    expect(screenDriverRelease("linux")).toBeNull();
    await expect(ensureScreenDriver({ root, platform: "linux" })).rejects.toThrow(/only on a Mac/);
  });

  it("keeps archive entries inside the folder", () => {
    expect(isSafeArchiveEntry("wayland/ext.js")).toBe(true);
    for (const entry of ["/etc/x", "../x", "a/../../x", "a\\b", ""]) {
      expect(isSafeArchiveEntry(entry), entry).toBe(false);
    }
  });
});
