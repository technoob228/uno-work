/**
 * The program that sees and drives app windows: Cua Driver (MIT,
 * https://github.com/trycua/cua), one pinned release.
 *
 * It is downloaded into Uno Work's own folder the first time an agent needs
 * the screen. Size and SHA-256 are checked before anything is unpacked, and
 * the version's folder appears by one rename, so a half-finished install is
 * never run. To move to a newer release, copy the sizes and sums of its assets.
 *
 * @module screenControl/driverInstall
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, promises as fsp } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SCREEN_DRIVER_VERSION = "0.73.6";
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const EXECUTABLE = "cua-driver";

export interface ScreenDriverRelease {
  readonly archive: string;
  readonly bytes: number;
  readonly sha256: string;
}

const MAC: ScreenDriverRelease = {
  archive: `cua-driver-rs-${SCREEN_DRIVER_VERSION}-darwin-universal-binary.tar.gz`,
  bytes: 45_076_613,
  sha256: "4502c57342d0ebf5529a84c8efd00165e14acdf9f082a86f2161e6f404ccdc63",
};

/** The release for a system, or null where agents don't get the screen yet. */
export function screenDriverRelease(platform: NodeJS.Platform): ScreenDriverRelease | null {
  return platform === "darwin" ? MAC : null;
}

export class ScreenDriverInstallError extends Error {
  override readonly name = "ScreenDriverInstallError";
}

/** A tar entry that stays inside the folder it is unpacked into. */
export function isSafeArchiveEntry(entry: string): boolean {
  const parts = entry.replace(/\/$/, "").split("/");
  return (
    entry.length > 0 &&
    !entry.startsWith("/") &&
    !entry.includes("\\") &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}

async function download(release: ScreenDriverRelease, target: string, doFetch: typeof fetch) {
  const url = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${SCREEN_DRIVER_VERSION}/${release.archive}`;
  const response = await doFetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || response.body === null) {
    throw new ScreenDriverInstallError(`The download answered ${response.status}.`);
  }
  const hash = createHash("sha256");
  let bytes = 0;
  await pipeline(
    Readable.fromWeb(response.body as unknown as ReadableStream),
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.byteLength;
        if (bytes > release.bytes) {
          done(new ScreenDriverInstallError("The download is larger than the pinned release."));
          return;
        }
        hash.update(chunk);
        done(null, chunk);
      },
    }),
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
  );
  if (bytes !== release.bytes || hash.digest("hex") !== release.sha256) {
    throw new ScreenDriverInstallError("The download failed its checksum; nothing was installed.");
  }
}

async function unpack(archive: string, folder: string) {
  const list = async (flag: string) =>
    (await execFileAsync("tar", [flag, archive])).stdout.trim().split("\n");
  const names = await list("-tzf");
  const kinds = await list("-tvzf");
  if (
    names.length !== kinds.length ||
    !names.every(isSafeArchiveEntry) ||
    // Plain files and folders only: a link could point outside.
    !kinds.every((line) => line.startsWith("-") || line.startsWith("d"))
  ) {
    throw new ScreenDriverInstallError("The archive holds an unexpected entry.");
  }
  await fsp.mkdir(folder);
  await execFileAsync("tar", ["-xzf", archive, "-C", folder]);
}

const exists = (file: string) =>
  fsp.access(file).then(
    () => true,
    () => false,
  );

/** Path of the driver, installing the pinned release first when it is missing. */
export async function ensureScreenDriver(input: {
  readonly root: string;
  readonly platform?: NodeJS.Platform;
  readonly release?: ScreenDriverRelease;
  readonly fetch?: typeof fetch;
}): Promise<string> {
  const release = input.release ?? screenDriverRelease(input.platform ?? process.platform);
  if (release === null) {
    throw new ScreenDriverInstallError("Agents can use the screen only on a Mac for now.");
  }
  const home = path.join(input.root, SCREEN_DRIVER_VERSION);
  const executable = path.join(home, EXECUTABLE);
  if (await exists(executable)) return executable;
  await fsp.mkdir(input.root, { recursive: true });
  const staging = await fsp.mkdtemp(path.join(input.root, ".install-"));
  try {
    const archive = path.join(staging, "driver.tar.gz");
    const unpacked = path.join(staging, "driver");
    await download(release, archive, input.fetch ?? fetch);
    await unpack(archive, unpacked);
    if (!(await exists(path.join(unpacked, EXECUTABLE)))) {
      throw new ScreenDriverInstallError("The archive has no driver in it.");
    }
    await fsp.rm(home, { recursive: true, force: true });
    await fsp.rename(unpacked, home);
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }
  return executable;
}
